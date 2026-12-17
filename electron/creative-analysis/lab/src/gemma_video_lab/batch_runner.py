"""Long-run-safe batch runner for the Gemma Video Creative Analysis Lab.

Runs a manifest of URLs through the analysis CLI with durable state so that
crashes, Ctrl-C, or system shutdown never leave the queue corrupt. Every
state mutation lands via `atomic_write_json`; every job is wrapped in
try/finally with signal handling so a half-finished job is marked
`interrupted` rather than silently lost.

Design notes
------------
- **In-process CLI invocation**. Jobs call `gemma_video_lab.cli.main(argv)`
  directly rather than spawning subprocesses. This keeps mocks working for
  tests (`mock.patch('gemma_video_lab.cli.acquire_media_from_url', ...)`),
  matches how `speed_matrix.py` already invokes the CLI, and keeps Python-level
  exceptions observable so we can mark jobs `interrupted` on KeyboardInterrupt.
- **Stages we can observe**. The CLI runs download → extract → transcribe →
  analyze as a single call; we can't peek inside. We therefore mark the job
  `analyzing` for the whole CLI invocation, then `writing_outputs` while we
  record evidence, then `cleaning_up` while we verify temp removal. This still
  gives operators a useful picture and satisfies the required status set.
- **Cleanup is conservative**. We never delete user `--file` media, never
  delete anything outside the configured temp root, and require that the
  per-job temp path is a descendant of the batch temp root before unlinking.
- **Caffeinate on macOS**. `/usr/bin/caffeinate -dimsu -w <batch_pid>` runs as
  a child process for the lifetime of the batch. On non-macOS systems we log
  and continue. Closing the MacBook lid can still put the machine to sleep;
  the confirmation prompt warns the user.
- **Confirmation gate**. Before a long batch we print an estimate (pulled from
  prior telemetry when available, or a documented fallback of 4.4 min/run) and
  require `--yes` on non-TTY stdin. `--estimate-only` prints and exits.

This is a lab harness, not a scheduler. State is JSON on disk; the shape is
deliberately simple enough to port to SQLite later if needed.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import time
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import cli as lab_cli
from .atomic_io import atomic_write_json, safe_json_load
from .creative_tab import post_key_from_acquisition
from .media_acquisition import url_slug

# ---------------------------------------------------------------------------
# Constants and status machine
# ---------------------------------------------------------------------------

STATUSES = (
    "pending",
    "awaiting_user_confirmation",
    "downloading",
    "extracting",
    "transcribing",
    "analyzing",
    "writing_outputs",
    "cleaning_up",
    "complete",
    "failed",
    "skipped",
    "interrupted",
    "stale_recoverable",
)

IN_PROGRESS_STATUSES = {
    "downloading",
    "extracting",
    "transcribing",
    "analyzing",
    "writing_outputs",
    "cleaning_up",
}

# Fallback when no prior telemetry is available. Pulled from the brief.
DEFAULT_SECONDS_PER_RUN = 4.4 * 60.0  # 4.4 minutes


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Job state
# ---------------------------------------------------------------------------


@dataclass
class JobState:
    post_key: str
    source_url: str
    run_index: int
    status: str = "pending"
    attempts: int = 0
    started_at: Optional[str] = None
    updated_at: str = field(default_factory=utc_now)
    completed_at: Optional[str] = None
    last_error: Optional[str] = None
    active_temp_path: Optional[str] = None
    output_dir: Optional[str] = None
    expected_outputs: List[str] = field(default_factory=list)
    cleanup_complete: bool = False
    owning_pid: Optional[int] = None
    acquisition: Dict[str, Any] = field(default_factory=dict)
    provider: Optional[str] = None
    model: Optional[str] = None
    settings: Dict[str, Any] = field(default_factory=dict)
    prompt_version: Optional[str] = None
    schema_version: Optional[str] = None
    stage_timeline: List[Dict[str, str]] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "postKey": self.post_key,
            "sourceUrl": self.source_url,
            "runIndex": self.run_index,
            "status": self.status,
            "attempts": self.attempts,
            "startedAt": self.started_at,
            "updatedAt": self.updated_at,
            "completedAt": self.completed_at,
            "lastError": self.last_error,
            "activeTempPath": self.active_temp_path,
            "outputDir": self.output_dir,
            "expectedOutputs": list(self.expected_outputs),
            "cleanupComplete": self.cleanup_complete,
            "owningPid": self.owning_pid,
            "acquisition": dict(self.acquisition),
            "provider": self.provider,
            "model": self.model,
            "settings": dict(self.settings),
            "promptVersion": self.prompt_version,
            "schemaVersion": self.schema_version,
            "stageTimeline": list(self.stage_timeline),
        }

    @classmethod
    def from_dict(cls, payload: Dict[str, Any]) -> "JobState":
        return cls(
            post_key=payload.get("postKey") or "",
            source_url=payload.get("sourceUrl") or "",
            run_index=int(payload.get("runIndex") or 0),
            status=payload.get("status") or "pending",
            attempts=int(payload.get("attempts") or 0),
            started_at=payload.get("startedAt"),
            updated_at=payload.get("updatedAt") or utc_now(),
            completed_at=payload.get("completedAt"),
            last_error=payload.get("lastError"),
            active_temp_path=payload.get("activeTempPath"),
            output_dir=payload.get("outputDir"),
            expected_outputs=list(payload.get("expectedOutputs") or []),
            cleanup_complete=bool(payload.get("cleanupComplete") or False),
            owning_pid=payload.get("owningPid"),
            acquisition=dict(payload.get("acquisition") or {}),
            provider=payload.get("provider"),
            model=payload.get("model"),
            settings=dict(payload.get("settings") or {}),
            prompt_version=payload.get("promptVersion"),
            schema_version=payload.get("schemaVersion"),
            stage_timeline=list(payload.get("stageTimeline") or []),
        )

    def stamp_stage(self, stage: str) -> None:
        self.status = stage
        self.updated_at = utc_now()
        self.stage_timeline.append({"stage": stage, "at": self.updated_at})


# ---------------------------------------------------------------------------
# Manifest loading
# ---------------------------------------------------------------------------


@dataclass
class ManifestItem:
    name: str
    url: str
    runs: int
    args: List[str]


def load_manifest(path: Path) -> List[ManifestItem]:
    data = safe_json_load(path, default=None)
    if not isinstance(data, dict):
        raise ValueError(f"manifest {path} is not a JSON object or is unreadable")
    items: List[ManifestItem] = []
    for entry in data.get("videos", []) or []:
        url = (entry or {}).get("url")
        if not url:
            continue
        name = (entry or {}).get("name") or url_slug(url)
        runs = int((entry or {}).get("runs") or 1)
        args = list((entry or {}).get("args") or [])
        items.append(ManifestItem(name=name, url=url, runs=max(1, runs), args=args))
    return items


def post_key_for_url(url: str) -> str:
    acquisition = {"sourceUrl": url, "webpageUrl": url, "platform": None, "externalId": None}
    return post_key_from_acquisition(acquisition, url_slug(url))


# ---------------------------------------------------------------------------
# Runtime estimate
# ---------------------------------------------------------------------------


def estimate_seconds_per_run(history_paths: Sequence[Path]) -> float:
    """Average model-seconds from prior telemetry files.

    Looks for `efficiency-report.json` averages first; falls back to scanning
    `pipeline-evidence.json` `telemetry.calls[].duration_ms`. Returns
    `DEFAULT_SECONDS_PER_RUN` if no usable history is found.
    """
    samples: List[float] = []
    for path in history_paths:
        if not path.exists():
            continue
        if path.name == "efficiency-report.json":
            data = safe_json_load(path, default={}) or {}
            avg = data.get("averageSecondsPerRun") or data.get("averageSeconds") or data.get("meanSeconds")
            if isinstance(avg, (int, float)) and avg > 0:
                samples.append(float(avg))
        elif path.name == "pipeline-evidence.json":
            data = safe_json_load(path, default={}) or {}
            tel = data.get("telemetry") or {}
            calls = tel.get("calls") or []
            total_ms = 0
            counted = 0
            for call in calls:
                dur = call.get("duration_ms")
                if isinstance(dur, (int, float)) and dur > 0:
                    total_ms += float(dur)
                    counted += 1
            if counted:
                samples.append(total_ms / 1000.0)
    if not samples:
        return DEFAULT_SECONDS_PER_RUN
    return sum(samples) / len(samples)


def format_duration(seconds: float) -> str:
    if seconds < 60:
        return f"{int(round(seconds))}s"
    minutes, secs = divmod(int(round(seconds)), 60)
    if minutes < 60:
        return f"{minutes}m {secs:02d}s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h {minutes:02d}m"


def confirm_runtime(
    *,
    job_count: int,
    seconds_per_run: float,
    yes: bool,
    estimate_only: bool,
    caffeinate_enabled: bool,
    stream: io.TextIOBase,
    stdin: io.TextIOBase,
) -> bool:
    """Print the runtime estimate and return True iff we should proceed.

    Returns False if `estimate_only` was passed. Raises SystemExit(2) if
    stdin is not a TTY and `--yes` was not passed.
    """
    total_seconds = job_count * seconds_per_run
    print(
        f"[batch] plan: {job_count} analysis job(s); "
        f"estimate {format_duration(seconds_per_run)} per run; "
        f"total ~{format_duration(total_seconds)}.",
        file=stream,
    )
    if caffeinate_enabled and platform.system() == "Darwin":
        print(
            "[batch] caffeinate will prevent idle/display/disk sleep during the batch. "
            "IMPORTANT: closing the MacBook lid can still put the machine to sleep unless "
            "you are running in supported clamshell mode (external power + display + input). "
            "Keep the lid open.",
            file=stream,
        )
    else:
        print(
            "[batch] power management: caffeinate NOT active for this batch; "
            "the OS may sleep and interrupt the run.",
            file=stream,
        )
    if estimate_only:
        print("[batch] --estimate-only: exiting without running jobs.", file=stream)
        return False
    if yes:
        print("[batch] --yes: skipping confirmation prompt.", file=stream)
        return True
    if not stdin.isatty():
        print(
            "[batch] stdin is not a TTY and --yes was not passed. "
            "Re-run with --yes to confirm long-running execution.",
            file=stream,
        )
        raise SystemExit(2)
    print("[batch] Continue? [y/N]: ", end="", file=stream, flush=True)
    reply = stdin.readline().strip().lower()
    if reply in {"y", "yes"}:
        return True
    print("[batch] user declined; exiting without running jobs.", file=stream)
    return False


# ---------------------------------------------------------------------------
# Caffeinate (macOS)
# ---------------------------------------------------------------------------


class Caffeinator:
    """Context manager that holds a `caffeinate` child for the batch lifetime.

    On non-Darwin hosts, or when `/usr/bin/caffeinate` is missing, the wrapper
    logs a warning and is a no-op. The `-dimsu` flags block display, idle,
    system, and disk sleep. `-w <parent-pid>` ties caffeinate's lifetime to
    ours; we also explicitly terminate the child in `__exit__` as a belt.
    """

    def __init__(
        self,
        *,
        enabled: bool,
        include_display: bool,
        stream: io.TextIOBase,
        spawn: Optional[Callable[[List[str]], subprocess.Popen]] = None,
    ) -> None:
        self._enabled = enabled
        self._include_display = include_display
        self._stream = stream
        self._spawn = spawn or (lambda argv: subprocess.Popen(argv))
        self._child: Optional[subprocess.Popen] = None
        self._status: str = "disabled"
        self._pid: Optional[int] = None
        self._note: Optional[str] = None

    @property
    def status(self) -> str:
        return self._status

    @property
    def pid(self) -> Optional[int]:
        return self._pid

    def as_dict(self) -> Dict[str, Any]:
        return {
            "enabled": self._enabled,
            "status": self._status,
            "pid": self._pid,
            "includeDisplay": self._include_display,
            "note": self._note,
        }

    def __enter__(self) -> "Caffeinator":
        if not self._enabled:
            self._status = "disabled"
            self._note = "disabled via --no-caffeinate"
            print("[caffeinate] disabled via flag.", file=self._stream)
            return self
        if platform.system() != "Darwin":
            self._status = "unsupported_platform"
            self._note = f"platform={platform.system()}"
            print(
                f"[caffeinate] platform is {platform.system()}; skipping (macOS only).",
                file=self._stream,
            )
            return self
        binary = "/usr/bin/caffeinate"
        if not Path(binary).exists():
            self._status = "unavailable"
            self._note = "/usr/bin/caffeinate missing"
            print("[caffeinate] /usr/bin/caffeinate missing; continuing without power lock.", file=self._stream)
            return self
        flags = "-dimsu" if self._include_display else "-imsu"
        argv = [binary, flags, "-w", str(os.getpid())]
        try:
            self._child = self._spawn(argv)
            self._pid = getattr(self._child, "pid", None)
            self._status = "running"
            self._note = None
            print(
                f"[caffeinate] started pid={self._pid} flags={flags} (ties to batch pid={os.getpid()})",
                file=self._stream,
            )
        except Exception as exc:  # pragma: no cover - defensive
            self._status = "failed_to_start"
            self._note = f"{type(exc).__name__}: {exc}"
            print(f"[caffeinate] failed to start: {exc}; continuing.", file=self._stream)
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        child = self._child
        if child is None:
            return
        try:
            if child.poll() is None:
                try:
                    child.terminate()
                except Exception:
                    pass
                try:
                    child.wait(timeout=2.0)
                except Exception:
                    try:
                        child.kill()
                    except Exception:
                        pass
            print(f"[caffeinate] stopped pid={self._pid}", file=self._stream)
            self._status = "stopped"
        finally:
            self._child = None


# ---------------------------------------------------------------------------
# Signal handling
# ---------------------------------------------------------------------------


class InterruptFlag:
    """Thread-unsafe-but-single-threaded-ok signal flag.

    The batch runner is synchronous; we only need to notice a signal fired
    between job boundaries (or to let KeyboardInterrupt propagate mid-job).
    """

    def __init__(self) -> None:
        self.tripped: bool = False
        self.signal_name: Optional[str] = None

    def trip(self, name: str) -> None:
        self.tripped = True
        if self.signal_name is None:
            self.signal_name = name


def _install_signal_handlers(flag: InterruptFlag, stream: io.TextIOBase) -> List[Tuple[int, Any]]:
    """Install SIGINT+SIGTERM handlers that flip `flag`. Returns prior handlers."""
    priors: List[Tuple[int, Any]] = []
    names = {signal.SIGINT: "SIGINT"}
    # Windows doesn't define SIGTERM meaningfully for our purposes; guard.
    if hasattr(signal, "SIGTERM"):
        names[signal.SIGTERM] = "SIGTERM"

    def _handler(signum, frame):  # noqa: ARG001
        flag.trip(names.get(signum, str(signum)))
        print(f"[batch] caught {names.get(signum, signum)}; requesting graceful stop.", file=stream)
        if signum == signal.SIGINT:
            # Re-raise KeyboardInterrupt to unwind out of CLI call if we're
            # mid-job; the job-loop finally will mark the job interrupted.
            raise KeyboardInterrupt()

    for sig in names:
        try:
            prior = signal.signal(sig, _handler)
            priors.append((sig, prior))
        except (ValueError, OSError):
            # signal() can only be called from main thread; in tests or weird
            # embeddings we just skip the install.
            pass
    return priors


def _restore_signal_handlers(priors: Sequence[Tuple[int, Any]]) -> None:
    for sig, prior in priors:
        try:
            signal.signal(sig, prior)
        except (ValueError, OSError):
            pass


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


def _is_inside(child: Path, parent: Path) -> bool:
    """True iff `child` is a descendant of `parent` (after resolution)."""
    try:
        child_r = child.resolve()
        parent_r = parent.resolve()
    except (OSError, RuntimeError):
        return False
    try:
        child_r.relative_to(parent_r)
        return True
    except ValueError:
        return False


def safe_remove_temp(
    *,
    temp_path: Optional[Path],
    temp_root: Path,
    user_file: Optional[Path],
    keep_temp: bool,
) -> Dict[str, Any]:
    """Conservatively remove a per-job temp directory.

    Rules:
      - `--keep-temp` disables all deletion.
      - Never touch user-supplied `--file` media.
      - Only delete when `temp_path` is a descendant of `temp_root`.
    """
    result: Dict[str, Any] = {
        "attempted": False,
        "removed": False,
        "reason": None,
        "path": str(temp_path) if temp_path else None,
    }
    if keep_temp:
        result["reason"] = "keep_temp"
        return result
    if temp_path is None:
        result["reason"] = "no_temp_path"
        return result
    temp_path = Path(temp_path)
    if not temp_path.exists():
        result["reason"] = "missing"
        result["removed"] = True
        return result
    if user_file is not None and _is_inside(temp_path, user_file.parent) and temp_path == user_file:
        result["reason"] = "user_provided_file"
        return result
    if not _is_inside(temp_path, temp_root):
        result["reason"] = "outside_temp_root"
        return result
    result["attempted"] = True
    try:
        if temp_path.is_dir():
            shutil.rmtree(temp_path)
        else:
            temp_path.unlink()
        result["removed"] = not temp_path.exists()
        if not result["removed"]:
            result["reason"] = "leftover_after_rmtree"
    except OSError as exc:
        result["reason"] = f"{type(exc).__name__}: {exc}"
    return result


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------


@dataclass
class BatchConfig:
    manifest_path: Path
    output_root: Path
    temp_root: Path
    state_file: Path
    provider: str
    model: Optional[str]
    extra_args: List[str]
    runs_override: Optional[int]
    force: bool
    retry_failed: bool
    resume: bool
    keep_temp: bool
    caffeinate_enabled: bool
    caffeinate_include_display: bool
    yes: bool
    estimate_only: bool
    stop_after: Optional[int]
    timeout_minutes: Optional[float]
    no_contact_sheet: bool
    max_model_frames: Optional[int]
    analysis_preset: Optional[str] = None
    frame_evidence_mode: Optional[str] = None
    frame_cache_dir: Optional[Path] = None
    frame_cache_readonly: bool = False
    no_frame_cache: bool = False


def default_state_file(output_root: Path) -> Path:
    return output_root / "batch-state.json"


def load_state(state_file: Path) -> Dict[str, Any]:
    return safe_json_load(state_file, default={"jobs": {}, "batches": []}) or {"jobs": {}, "batches": []}


def save_state(state_file: Path, state: Dict[str, Any]) -> None:
    atomic_write_json(state_file, state)


def job_key(post_key: str, run_index: int) -> str:
    return f"{post_key}#r{run_index}"


def mark_stale_on_startup(state: Dict[str, Any], owning_pid: int) -> List[str]:
    """Mark in-progress jobs from a vanished prior process as `stale_recoverable`.

    Returns the list of job keys that were rewritten.
    """
    touched: List[str] = []
    for jk, payload in (state.get("jobs") or {}).items():
        if not isinstance(payload, dict):
            continue
        status = payload.get("status")
        if status not in IN_PROGRESS_STATUSES:
            continue
        prior_pid = payload.get("owningPid")
        if prior_pid == owning_pid:
            # Same process — unusual, but leave alone.
            continue
        if prior_pid and _process_alive(int(prior_pid)):
            continue
        payload["status"] = "stale_recoverable"
        payload["updatedAt"] = utc_now()
        payload.setdefault("stageTimeline", []).append({"stage": "stale_recoverable", "at": payload["updatedAt"]})
        touched.append(jk)
    return touched


def _process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # The process exists but belongs to another user; treat as alive.
        return True
    except OSError:
        return False
    return True


def build_job_plan(
    *,
    manifest_items: Sequence[ManifestItem],
    config: BatchConfig,
    state: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Decide per-job action given prior state.

    Decision values:
      - `run_new`          — never seen before
      - `skip_complete`    — prior run completed; respect unless --force
      - `forced_rerun`     — prior run completed and --force set
      - `retry_failed`     — prior run failed
      - `retry_interrupted`— prior run was interrupted or stale_recoverable
      - `skip_locked`      — prior process still alive; skip
    """
    jobs_state = state.get("jobs") or {}
    plan: List[Dict[str, Any]] = []
    for item in manifest_items:
        post_key = post_key_for_url(item.url)
        runs = config.runs_override or item.runs
        for run_index in range(1, runs + 1):
            jk = job_key(post_key, run_index)
            prior = jobs_state.get(jk)
            decision = "run_new"
            reason = "never_seen"
            if isinstance(prior, dict):
                status = prior.get("status")
                prior_pid = prior.get("owningPid")
                if status == "complete":
                    if config.force:
                        decision, reason = "forced_rerun", "force_flag"
                    else:
                        decision, reason = "skip_complete", "already_complete"
                elif status in IN_PROGRESS_STATUSES:
                    if prior_pid and _process_alive(int(prior_pid)):
                        decision, reason = "skip_locked", f"pid_{prior_pid}_alive"
                    else:
                        decision, reason = "retry_interrupted", f"was_{status}"
                elif status == "stale_recoverable":
                    decision, reason = "retry_interrupted", "stale_recoverable"
                elif status == "failed":
                    if config.retry_failed or config.resume:
                        decision, reason = "retry_failed", "retry_flag"
                    else:
                        decision, reason = "skip_failed", "prior_failure_no_retry_flag"
                elif status == "interrupted":
                    if config.resume or config.retry_failed:
                        decision, reason = "retry_interrupted", "prior_interrupted"
                    else:
                        decision, reason = "skip_interrupted", "prior_interrupted_no_resume_flag"
                elif status == "skipped":
                    decision, reason = "run_new", "prior_skipped"
            plan.append(
                {
                    "postKey": post_key,
                    "runIndex": run_index,
                    "jobKey": jk,
                    "sourceUrl": item.url,
                    "manifestName": item.name,
                    "manifestArgs": list(item.args),
                    "decision": decision,
                    "reason": reason,
                    "priorStatus": (prior or {}).get("status") if isinstance(prior, dict) else None,
                }
            )
    return plan


def _build_cli_argv(
    *,
    item: ManifestItem,
    run_index: int,
    output_dir: Path,
    temp_dir: Path,
    config: BatchConfig,
) -> List[str]:
    argv: List[str] = ["--url", item.url]
    argv += ["--output-dir", str(output_dir)]
    argv += ["--temp-dir", str(temp_dir)]
    argv += ["--provider", config.provider]
    if config.model:
        argv += ["--model", config.model]
    if config.no_contact_sheet:
        argv += ["--no-contact-sheet"]
    if config.keep_temp:
        argv += ["--keep-temp"]
    if config.max_model_frames is not None:
        argv += ["--max-model-frames", str(config.max_model_frames)]
    if config.analysis_preset:
        argv += ["--analysis-preset", config.analysis_preset]
    if config.frame_evidence_mode:
        argv += ["--frame-evidence-mode", config.frame_evidence_mode]
    if config.no_frame_cache:
        argv += ["--no-frame-cache"]
    elif config.frame_cache_dir is not None:
        argv += ["--frame-cache-dir", str(config.frame_cache_dir)]
    if config.frame_cache_readonly:
        argv += ["--frame-cache-readonly"]
    argv += list(item.args)
    argv += list(config.extra_args)
    return argv


def _read_pipeline_evidence(output_dir: Path) -> Dict[str, Any]:
    matches = sorted(output_dir.glob("*/pipeline-evidence.json"))
    if not matches:
        return {}
    data = safe_json_load(matches[0], default={})
    return data if isinstance(data, dict) else {}


def _read_acquisition(output_dir: Path) -> Dict[str, Any]:
    matches = sorted(output_dir.glob("*/acquisition.json"))
    if not matches:
        return {}
    data = safe_json_load(matches[0], default={})
    return data if isinstance(data, dict) else {}


def run_single_job(
    *,
    plan_entry: Dict[str, Any],
    config: BatchConfig,
    state: Dict[str, Any],
    interrupt: InterruptFlag,
    cli_main: Callable[[Sequence[str]], int] = lab_cli.main,
    clock: Callable[[], float] = time.monotonic,
) -> Dict[str, Any]:
    """Run one job (one manifest URL × one run). Persists state at each stage.

    Returns the final JobState dict plus an `elapsedSec` key.
    """
    post_key = plan_entry["postKey"]
    run_index = plan_entry["runIndex"]
    jk = plan_entry["jobKey"]
    source_url = plan_entry["sourceUrl"]
    manifest_name = plan_entry["manifestName"]

    existing = state.get("jobs", {}).get(jk)
    job = (
        JobState.from_dict(existing)
        if isinstance(existing, dict)
        else JobState(post_key=post_key, source_url=source_url, run_index=run_index)
    )
    job.source_url = source_url
    job.post_key = post_key
    job.run_index = run_index
    job.owning_pid = os.getpid()
    job.attempts += 1
    job.started_at = job.started_at or utc_now()
    job.provider = config.provider
    job.model = config.model
    job.settings = {
        "manifestName": manifest_name,
        "manifestArgs": list(plan_entry.get("manifestArgs") or []),
        "extraArgs": list(config.extra_args),
        "maxModelFrames": config.max_model_frames,
        "keepTemp": config.keep_temp,
    }
    job.last_error = None
    job.completed_at = None
    job.cleanup_complete = False
    job.stamp_stage("pending")
    state.setdefault("jobs", {})[jk] = job.as_dict()
    save_state(config.state_file, state)

    output_dir = (config.output_root / manifest_name / f"run-{run_index:02d}").resolve()
    temp_dir = (config.temp_root / manifest_name / f"run-{run_index:02d}").resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir.mkdir(parents=True, exist_ok=True)
    job.output_dir = str(output_dir)
    job.active_temp_path = str(temp_dir)

    start = clock()
    cli_argv = _build_cli_argv(
        item=ManifestItem(
            name=manifest_name,
            url=source_url,
            runs=1,
            args=plan_entry.get("manifestArgs") or [],
        ),
        run_index=run_index,
        output_dir=output_dir,
        temp_dir=temp_dir,
        config=config,
    )

    status_final = "failed"
    error_text: Optional[str] = None
    exit_code: Optional[int] = None
    try:
        job.stamp_stage("downloading")
        state["jobs"][jk] = job.as_dict()
        save_state(config.state_file, state)

        job.stamp_stage("analyzing")
        state["jobs"][jk] = job.as_dict()
        save_state(config.state_file, state)

        exit_code = cli_main(cli_argv)
        if exit_code == 0:
            status_final = "complete"
        else:
            status_final = "failed"
            error_text = f"cli exit code {exit_code}"
    except KeyboardInterrupt:
        status_final = "interrupted"
        error_text = f"KeyboardInterrupt (signal={interrupt.signal_name or 'SIGINT'})"
        interrupt.trip(interrupt.signal_name or "SIGINT")
    except SystemExit as exc:
        code = int(exc.code) if isinstance(exc.code, int) else 1
        exit_code = code
        status_final = "complete" if code == 0 else "failed"
        if status_final == "failed":
            error_text = f"SystemExit({code})"
    except Exception as exc:
        status_final = "failed"
        error_text = f"{type(exc).__name__}: {exc}\n{traceback.format_exc()}"
    finally:
        elapsed = clock() - start

        # Writing-outputs stage: record telemetry + acquisition from artifacts.
        job.stamp_stage("writing_outputs")
        evidence = _read_pipeline_evidence(output_dir)
        acquisition = _read_acquisition(output_dir)
        if acquisition:
            job.acquisition = acquisition.get("acquisition") or acquisition
        tel = (evidence.get("telemetry") or {}) if isinstance(evidence, dict) else {}
        job.prompt_version = tel.get("fusionProfile") or job.prompt_version
        job.expected_outputs = sorted(
            str(p.relative_to(output_dir))
            for p in output_dir.rglob("*.json")
            if p.is_file()
        )
        state["jobs"][jk] = job.as_dict()
        save_state(config.state_file, state)

        # Cleanup stage: on success clean unless keep_temp; on failure/interrupt
        # also clean unless keep_temp (per brief "On failed acquisition, cleanup
        # temp download attempts").
        job.stamp_stage("cleaning_up")
        state["jobs"][jk] = job.as_dict()
        save_state(config.state_file, state)
        cleanup = safe_remove_temp(
            temp_path=temp_dir,
            temp_root=config.temp_root.resolve(),
            user_file=None,  # URL jobs only — no user --file path
            keep_temp=config.keep_temp,
        )
        job.cleanup_complete = bool(cleanup.get("removed"))
        job.status = status_final
        job.updated_at = utc_now()
        job.stage_timeline.append({"stage": status_final, "at": job.updated_at})
        job.completed_at = job.updated_at if status_final == "complete" else None
        job.last_error = error_text
        job.owning_pid = None
        payload = job.as_dict()
        payload["cleanup"] = cleanup
        payload["elapsedSec"] = round(elapsed, 3)
        payload["exitCode"] = exit_code
        state["jobs"][jk] = payload
        save_state(config.state_file, state)

    return state["jobs"][jk]


# ---------------------------------------------------------------------------
# Top-level batch driver
# ---------------------------------------------------------------------------


def run_batch(
    config: BatchConfig,
    *,
    cli_main: Callable[[Sequence[str]], int] = lab_cli.main,
    spawn_caffeinate: Optional[Callable[[List[str]], subprocess.Popen]] = None,
    stream: Optional[io.TextIOBase] = None,
    stdin: Optional[io.TextIOBase] = None,
    clock: Callable[[], float] = time.monotonic,
) -> Dict[str, Any]:
    """Execute `config` end-to-end. Returns the final batch report dict.

    Outputs under `output_root`:
      - batch-state.json  — live job state
      - batch-report.json — summary at end
      - cleanup-report.json — temp-cleanup outcomes
      - efficiency-report.json — averages for future estimates
    """
    stream = stream or sys.stderr
    stdin = stdin or sys.stdin

    config.output_root.mkdir(parents=True, exist_ok=True)
    config.temp_root.mkdir(parents=True, exist_ok=True)
    state_file = config.state_file

    # Resume-on-startup bookkeeping.
    state = load_state(state_file)
    stale_marked = mark_stale_on_startup(state, owning_pid=os.getpid())
    if stale_marked:
        print(
            f"[batch] marked {len(stale_marked)} prior in-progress job(s) stale_recoverable: "
            + ", ".join(stale_marked),
            file=stream,
        )
        save_state(state_file, state)

    manifest_items = load_manifest(config.manifest_path)
    plan = build_job_plan(manifest_items=manifest_items, config=config, state=state)
    runnable = [p for p in plan if p["decision"] not in {"skip_complete", "skip_failed", "skip_interrupted", "skip_locked"}]
    if config.stop_after is not None:
        runnable = runnable[: max(0, int(config.stop_after))]

    # Estimate runtime.
    history_paths = [config.output_root / "efficiency-report.json"]
    history_paths += sorted(config.output_root.rglob("pipeline-evidence.json"))[:5]
    seconds_per_run = estimate_seconds_per_run(history_paths)

    proceed = confirm_runtime(
        job_count=len(runnable),
        seconds_per_run=seconds_per_run,
        yes=config.yes,
        estimate_only=config.estimate_only,
        caffeinate_enabled=config.caffeinate_enabled,
        stream=stream,
        stdin=stdin,
    )

    batch_started = utc_now()
    batch_start_mono = clock()
    job_results: List[Dict[str, Any]] = []
    skipped_entries: List[Dict[str, Any]] = [
        p for p in plan if p["decision"] in {"skip_complete", "skip_failed", "skip_interrupted", "skip_locked"}
    ]

    interrupt = InterruptFlag()
    deadline = None
    if config.timeout_minutes:
        deadline = batch_start_mono + (float(config.timeout_minutes) * 60.0)

    summary: Dict[str, Any] = {
        "startedAt": batch_started,
        "manifestPath": str(config.manifest_path),
        "outputRoot": str(config.output_root),
        "tempRoot": str(config.temp_root),
        "stateFile": str(state_file),
        "planTotal": len(plan),
        "runnableTotal": len(runnable),
        "skipped": skipped_entries,
        "staleRecoveredAtStartup": stale_marked,
        "estimate": {
            "secondsPerRun": round(seconds_per_run, 2),
            "totalSeconds": round(seconds_per_run * len(runnable), 2),
        },
    }

    if not proceed:
        summary["status"] = "aborted_before_run"
        summary["finishedAt"] = utc_now()
        atomic_write_json(config.output_root / "batch-report.json", summary)
        return summary

    priors: List[Tuple[int, Any]] = []
    try:
        priors = _install_signal_handlers(interrupt, stream)
    except Exception as exc:  # pragma: no cover - defensive
        print(f"[batch] could not install signal handlers: {exc}", file=stream)

    caffeinator = Caffeinator(
        enabled=config.caffeinate_enabled,
        include_display=config.caffeinate_include_display,
        stream=stream,
        spawn=spawn_caffeinate,
    )
    try:
        with caffeinator:
            for entry in runnable:
                if interrupt.tripped:
                    print("[batch] interrupt tripped; skipping remaining jobs.", file=stream)
                    break
                if deadline is not None and clock() > deadline:
                    print(
                        f"[batch] timeout_minutes={config.timeout_minutes} exceeded; stopping.",
                        file=stream,
                    )
                    break
                print(
                    f"[batch] running {entry['jobKey']} (decision={entry['decision']}, reason={entry['reason']})",
                    file=stream,
                )
                try:
                    result = run_single_job(
                        plan_entry=entry,
                        config=config,
                        state=state,
                        interrupt=interrupt,
                        cli_main=cli_main,
                        clock=clock,
                    )
                except KeyboardInterrupt:
                    interrupt.trip(interrupt.signal_name or "SIGINT")
                    # run_single_job's finally clause already persisted interrupted state.
                    result = state.get("jobs", {}).get(entry["jobKey"], {})
                    print(
                        f"[batch] job {entry['jobKey']} interrupted; stopping batch.",
                        file=stream,
                    )
                    job_results.append(
                        {
                            "jobKey": entry["jobKey"],
                            "decision": entry["decision"],
                            "reason": entry["reason"],
                            "result": result,
                        }
                    )
                    break
                except Exception as exc:
                    result = state.get("jobs", {}).get(entry["jobKey"], {})
                    print(f"[batch] job {entry['jobKey']} errored: {exc}", file=stream)

                job_results.append(
                    {
                        "jobKey": entry["jobKey"],
                        "decision": entry["decision"],
                        "reason": entry["reason"],
                        "result": result,
                    }
                )
    finally:
        _restore_signal_handlers(priors)

    # Summary/report/efficiency.
    finished_at = utc_now()
    elapsed_total = clock() - batch_start_mono
    counts = {"complete": 0, "failed": 0, "interrupted": 0, "skipped": len(skipped_entries)}
    for jr in job_results:
        res = jr.get("result") or {}
        counts[res.get("status", "failed")] = counts.get(res.get("status", "failed"), 0) + 1

    cleanup_audit = _build_cleanup_report(state, config)
    efficiency = _build_efficiency_report(state, config)
    atomic_write_json(config.output_root / "cleanup-report.json", cleanup_audit)
    atomic_write_json(config.output_root / "efficiency-report.json", efficiency)

    summary.update(
        {
            "status": "interrupted" if interrupt.tripped else "complete",
            "finishedAt": finished_at,
            "elapsedSec": round(elapsed_total, 3),
            "counts": counts,
            "jobResults": job_results,
            "caffeinate": caffeinator.as_dict(),
            "cleanupReportPath": str(config.output_root / "cleanup-report.json"),
            "efficiencyReportPath": str(config.output_root / "efficiency-report.json"),
            "interrupt": {
                "tripped": interrupt.tripped,
                "signal": interrupt.signal_name,
            },
        }
    )
    atomic_write_json(config.output_root / "batch-report.json", summary)
    return summary


def _build_cleanup_report(state: Dict[str, Any], config: BatchConfig) -> Dict[str, Any]:
    entries: List[Dict[str, Any]] = []
    leftovers: List[str] = []
    for jk, payload in (state.get("jobs") or {}).items():
        if not isinstance(payload, dict):
            continue
        entries.append(
            {
                "jobKey": jk,
                "status": payload.get("status"),
                "cleanupComplete": bool(payload.get("cleanupComplete")),
                "cleanup": payload.get("cleanup") or {},
                "activeTempPath": payload.get("activeTempPath"),
            }
        )
    temp_root = config.temp_root.resolve()
    if temp_root.exists():
        for path in sorted(temp_root.rglob("*")):
            if path.is_file():
                leftovers.append(str(path))
    return {
        "tempRoot": str(temp_root),
        "entries": entries,
        "leftovers": leftovers,
    }


def _build_efficiency_report(state: Dict[str, Any], config: BatchConfig) -> Dict[str, Any]:
    from .creative_tab_report import build_efficiency_report as _build_per_run_efficiency

    elapsed_samples: List[float] = []
    for payload in (state.get("jobs") or {}).values():
        if not isinstance(payload, dict):
            continue
        if payload.get("status") != "complete":
            continue
        sample = payload.get("elapsedSec")
        if isinstance(sample, (int, float)) and sample > 0:
            elapsed_samples.append(float(sample))
    average = (sum(elapsed_samples) / len(elapsed_samples)) if elapsed_samples else 0.0

    per_run = _build_per_run_efficiency(config.output_root)

    return {
        "sampleCount": len(elapsed_samples),
        "averageSecondsPerRun": round(average, 3),
        "perRun": per_run,
        "frameEvidenceMode": config.frame_evidence_mode,
        "analysisPreset": config.analysis_preset,
        "frameCacheDir": str(config.frame_cache_dir) if config.frame_cache_dir else None,
        "frameCacheReadonly": bool(config.frame_cache_readonly),
        "noFrameCache": bool(config.no_frame_cache),
        "note": (
            "averageSecondsPerRun is wall-clock per completed job. `perRun` breaks "
            "down per-stage seconds and cache hits/misses from pipeline-evidence.json."
        ),
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def parse_args(argv: Optional[Sequence[str]] = None) -> BatchConfig:
    parser = argparse.ArgumentParser(prog="gemma-video-lab-batch-runner")
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output-root", type=Path, required=True)
    parser.add_argument("--temp-root", type=Path, default=None)
    parser.add_argument("--state-file", type=Path, default=None)
    parser.add_argument("--provider", choices=["mock", "ollama", "google-genai"], default="mock")
    parser.add_argument("--model", default=None)
    parser.add_argument("--runs", type=int, default=None, help="Override manifest per-item runs count.")
    parser.add_argument("--force", action="store_true", help="Re-run completed jobs.")
    parser.add_argument("--retry-failed", action="store_true", help="Retry jobs in status=failed.")
    parser.add_argument("--resume", action="store_true", help="Retry interrupted/stale_recoverable jobs.")
    parser.add_argument("--keep-temp", action="store_true", help="Skip temp cleanup (debug only).")
    parser.add_argument("--no-caffeinate", action="store_true", help="Disable macOS caffeinate wrapper.")
    parser.add_argument("--no-caffeinate-display", action="store_true", help="Allow display sleep during batch.")
    parser.add_argument("--yes", action="store_true", help="Skip the confirmation prompt.")
    parser.add_argument("--estimate-only", action="store_true", help="Print estimate and exit.")
    parser.add_argument("--stop-after", type=int, default=None, help="Run at most N jobs this invocation.")
    parser.add_argument("--timeout-minutes", type=float, default=None)
    parser.add_argument("--no-contact-sheet", action="store_true")
    parser.add_argument("--max-model-frames", type=int, default=None)
    parser.add_argument(
        "--analysis-preset",
        default=None,
        help="Forward a --analysis-preset choice (e.g. fast-creative-tab) to every job.",
    )
    parser.add_argument(
        "--frame-evidence-mode",
        default=None,
        choices=["per-frame", "batch"],
        help="Forward --frame-evidence-mode to every job (per-frame or batch).",
    )
    parser.add_argument(
        "--frame-cache-dir",
        type=Path,
        default=None,
        help="Shared frame-evidence cache directory used by every job.",
    )
    parser.add_argument(
        "--frame-cache-readonly",
        action="store_true",
        help="Serve from the frame cache without writing new entries.",
    )
    parser.add_argument(
        "--no-frame-cache",
        action="store_true",
        help="Disable the frame-evidence cache for every job.",
    )
    parser.add_argument(
        "--extra",
        nargs=argparse.REMAINDER,
        default=[],
        help="Pass remaining args through to the analysis CLI unchanged.",
    )
    args = parser.parse_args(argv)

    output_root = args.output_root.resolve()
    temp_root = (args.temp_root or (output_root / ".tmp")).resolve()
    state_file = (args.state_file or default_state_file(output_root)).resolve()
    return BatchConfig(
        manifest_path=args.manifest,
        output_root=output_root,
        temp_root=temp_root,
        state_file=state_file,
        provider=args.provider,
        model=args.model,
        extra_args=list(args.extra or []),
        runs_override=args.runs,
        force=args.force,
        retry_failed=args.retry_failed,
        resume=args.resume,
        keep_temp=args.keep_temp,
        caffeinate_enabled=not args.no_caffeinate,
        caffeinate_include_display=not args.no_caffeinate_display,
        yes=args.yes,
        estimate_only=args.estimate_only,
        stop_after=args.stop_after,
        timeout_minutes=args.timeout_minutes,
        no_contact_sheet=args.no_contact_sheet,
        max_model_frames=args.max_model_frames,
        analysis_preset=args.analysis_preset,
        frame_evidence_mode=args.frame_evidence_mode,
        frame_cache_dir=args.frame_cache_dir.resolve() if args.frame_cache_dir else None,
        frame_cache_readonly=args.frame_cache_readonly,
        no_frame_cache=args.no_frame_cache,
    )


def main(argv: Optional[Sequence[str]] = None) -> int:
    config = parse_args(argv)
    summary = run_batch(config)
    status = summary.get("status")
    if status == "aborted_before_run":
        return 0 if config.estimate_only else 1
    if status == "interrupted":
        return 130
    counts = summary.get("counts") or {}
    if counts.get("failed"):
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
