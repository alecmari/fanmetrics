"""Speed matrix runner: URL x config benchmark harness.

Runs the lab pipeline across a fixed matrix of URLs and configs, collecting timing,
telemetry, validation, and quality notes. Writes a single report to
outputs/speed-matrix/speed-matrix-report.json (plus markdown when requested).

Usage:
    python -m gemma_video_lab.speed_matrix --provider ollama
    python -m gemma_video_lab.speed_matrix --provider mock --smoke

By default the URL set is the Elias Thorne 3-URL fixture used in the recommendation brief.
Override with --url (repeatable) if needed.

This script does NOT re-implement the pipeline; it invokes ``gemma_video_lab.cli.main``
directly so the matrix reflects real CLI behavior, including cache, cleanup, and schema
validation.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import cli as lab_cli


DEFAULT_URLS: List[str] = [
    "https://www.tiktok.com/@eliasthornemusic/video/7612781215751529250",
    "https://www.instagram.com/p/7q8-XDbne_w/",
    "https://www.facebook.com/reel/1792323260282086",
]


@dataclass
class ConfigSpec:
    name: str
    label: str
    cli_args: List[str] = field(default_factory=list)


def default_configs() -> List[ConfigSpec]:
    """Config matrix as defined in the improvement brief.

    A: two-pass baseline, no cache.
    B: two-pass with cache (same shape as A but cache enabled — measures cache win).
    C: balanced preset (batch + 4 frames + side 640).
    D: fast preset (batch + 3 frames + side 512).
    """
    return [
        ConfigSpec(
            name="A_baseline_two_pass_no_cache",
            label="two-pass, 5 frames, side 960, no cache (baseline)",
            cli_args=[
                "--pipeline",
                "two-pass",
                "--max-model-frames",
                "5",
                "--max-frame-side",
                "960",
                "--no-frame-cache",
            ],
        ),
        ConfigSpec(
            name="B_two_pass_cached",
            label="two-pass, 5 frames, side 960, cache on",
            cli_args=[
                "--pipeline",
                "two-pass",
                "--max-model-frames",
                "5",
                "--max-frame-side",
                "960",
            ],
        ),
        ConfigSpec(
            name="C_balanced_preset",
            label="balanced preset (batch, 4 frames, side 640, cache on)",
            cli_args=["--speed-preset", "balanced"],
        ),
        ConfigSpec(
            name="D_fast_preset",
            label="fast preset (batch, 3 frames, side 512, cache on)",
            cli_args=["--speed-preset", "fast"],
        ),
    ]


@dataclass
class RunOutcome:
    url: str
    config_name: str
    config_label: str
    exit_code: int
    elapsed_sec: float
    error: Optional[str] = None
    model_time_sec: Optional[float] = None
    vision_time_sec: Optional[float] = None
    fusion_time_sec: Optional[float] = None
    telemetry: Optional[Dict[str, Any]] = None
    final_validation: Optional[Dict[str, Any]] = None
    payload_summary: Optional[Dict[str, Any]] = None
    output_dir: Optional[str] = None

    def as_dict(self) -> Dict[str, Any]:
        data = {
            "url": self.url,
            "configName": self.config_name,
            "configLabel": self.config_label,
            "exitCode": self.exit_code,
            "elapsedSec": round(self.elapsed_sec, 3),
            "error": self.error,
            "modelTimeSec": self.model_time_sec,
            "visionTimeSec": self.vision_time_sec,
            "fusionTimeSec": self.fusion_time_sec,
            "telemetry": self.telemetry,
            "finalValidation": self.final_validation,
            "payloadSummary": self.payload_summary,
            "outputDir": self.output_dir,
        }
        return data


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="speed_matrix",
        description="Benchmark URL x config matrix for the creative-memory pipeline.",
    )
    parser.add_argument("--provider", choices=["ollama", "google-genai", "mock"], default="ollama")
    parser.add_argument(
        "--model", default=None, help="Model id override. Defaults to backend-specific default."
    )
    parser.add_argument(
        "--ollama-url", default="http://localhost:11434", help="Ollama base URL for ollama provider."
    )
    parser.add_argument(
        "--output-root",
        type=Path,
        default=Path("outputs/speed-matrix"),
        help="Where to write the matrix report plus per-cell creative-memory outputs.",
    )
    parser.add_argument(
        "--temp-root",
        type=Path,
        default=Path(".tmp/speed-matrix"),
        help="Temp dir used for downloads and frames per cell.",
    )
    parser.add_argument(
        "--frame-cache-dir",
        type=Path,
        default=Path(".cache/frame-evidence"),
        help="Shared frame-cache directory. A single cache is reused across configs so B/C/D can benefit from A.",
    )
    parser.add_argument(
        "--clear-cache-before",
        action="store_true",
        help="Clear the frame-cache directory once before starting (applied only before config A).",
    )
    parser.add_argument("--url", action="append", default=None, help="Add a URL (repeatable). Defaults to the 3-URL fixture.")
    parser.add_argument(
        "--config",
        choices=[c.name for c in default_configs()],
        action="append",
        default=None,
        help="Limit to specific config names (repeatable).",
    )
    parser.add_argument(
        "--smoke",
        action="store_true",
        help="Smoke mode: substitutes --file inputs listed in --smoke-file so no network is required. Requires at least one --smoke-file.",
    )
    parser.add_argument(
        "--smoke-file",
        type=Path,
        action="append",
        default=None,
        help="Local media file to use in smoke mode (repeatable; pairs with --url).",
    )
    parser.add_argument(
        "--write-markdown",
        action="store_true",
        help="Also write speed-matrix-report.md alongside the JSON report.",
    )
    parser.add_argument(
        "--max-cells",
        type=int,
        default=0,
        help="Stop after N URL x config cells (0 = all). Useful when running partial matrices.",
    )
    parser.add_argument(
        "--analyze-args",
        default="",
        help="Additional analyze args forwarded to every cell (space-separated).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)

    urls = args.url if args.url else list(DEFAULT_URLS)
    configs = default_configs()
    if args.config:
        wanted = set(args.config)
        configs = [c for c in configs if c.name in wanted]

    if args.smoke and not args.smoke_file:
        raise SystemExit("--smoke requires at least one --smoke-file.")

    if args.smoke:
        if len(args.smoke_file) != len(urls):
            # pad: re-use last smoke-file for remaining URLs
            while len(args.smoke_file) < len(urls):
                args.smoke_file.append(args.smoke_file[-1])

    output_root = args.output_root.resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    temp_root = args.temp_root.resolve()
    temp_root.mkdir(parents=True, exist_ok=True)
    cache_dir = args.frame_cache_dir.resolve()

    if args.clear_cache_before and cache_dir.exists():
        removed = 0
        for path in cache_dir.glob("*.json"):
            path.unlink(missing_ok=True)
            removed += 1
        print(f"[matrix] cleared {removed} cache entries at {cache_dir}")

    extra_args = args.analyze_args.split() if args.analyze_args.strip() else []

    results: List[RunOutcome] = []
    cell_budget = args.max_cells if args.max_cells > 0 else len(urls) * len(configs)
    cells_done = 0
    started_at = datetime.now(timezone.utc).isoformat()

    for config in configs:
        for idx, url in enumerate(urls):
            if cells_done >= cell_budget:
                break
            cell_id = f"{_url_slug(url)}__{config.name}"
            cell_output = output_root / "runs" / cell_id
            cell_temp = temp_root / cell_id
            cell_output.mkdir(parents=True, exist_ok=True)
            cell_temp.mkdir(parents=True, exist_ok=True)
            provider = args.provider
            cli_args = list(config.cli_args)
            cli_args += [
                "--provider",
                provider,
                "--output-dir",
                str(cell_output),
                "--temp-dir",
                str(cell_temp),
                "--frame-cache-dir",
                str(cache_dir),
                "--save-evidence",
                "--no-contact-sheet",
                "--print-json",  # no-op for runner, but surfaces errors clearly
            ]
            if provider == "ollama":
                cli_args += ["--ollama-url", args.ollama_url]
            if args.model:
                cli_args += ["--model", args.model]
            cli_args += extra_args

            if args.smoke:
                smoke_file = args.smoke_file[idx].resolve()
                cli_args = ["--file", str(smoke_file)] + cli_args
            else:
                cli_args = ["--url", url] + cli_args

            # Always strip --print-json's stdout spam by routing it: lab_cli prints the
            # creative-memory JSON to stdout when --print-json is set. Drop the flag for
            # cleanliness.
            cli_args = [a for a in cli_args if a != "--print-json"]

            print(
                f"[matrix] cell {cells_done + 1}/{cell_budget}: "
                f"config={config.name} url={url}"
            )
            outcome = _run_single_cell(url=url, config=config, cli_args=cli_args, output_dir=cell_output)
            results.append(outcome)
            cells_done += 1
            print(
                f"[matrix]   -> exit={outcome.exit_code} elapsed={outcome.elapsed_sec:.2f}s "
                f"model={outcome.model_time_sec} vision={outcome.vision_time_sec} "
                f"fusion={outcome.fusion_time_sec} error={outcome.error}"
            )

    finished_at = datetime.now(timezone.utc).isoformat()

    report = {
        "startedAt": started_at,
        "finishedAt": finished_at,
        "provider": args.provider,
        "modelOverride": args.model,
        "cacheDir": str(cache_dir),
        "urls": urls,
        "configs": [{"name": c.name, "label": c.label, "cliArgs": c.cli_args} for c in configs],
        "results": [r.as_dict() for r in results],
        "summary": _summarize(results, urls, configs),
    }
    report_path = output_root / "speed-matrix-report.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[matrix] wrote {report_path}")

    if args.write_markdown:
        md_path = output_root / "speed-matrix-report.md"
        md_path.write_text(_render_markdown(report), encoding="utf-8")
        print(f"[matrix] wrote {md_path}")

    return 0


def _run_single_cell(
    *, url: str, config: ConfigSpec, cli_args: List[str], output_dir: Path
) -> RunOutcome:
    start = time.monotonic()
    error: Optional[str] = None
    exit_code: int
    try:
        exit_code = lab_cli.main(cli_args)
    except SystemExit as exc:
        exit_code = int(exc.code) if isinstance(exc.code, int) else 1
        error = str(exc)
    except Exception as exc:  # noqa: BLE001
        exit_code = 99
        error = f"{exc.__class__.__name__}: {exc}\n{traceback.format_exc()}"
    elapsed = time.monotonic() - start

    telemetry, validation, payload_summary, model_time, vision_time, fusion_time = _load_cell_artifacts(
        output_dir
    )

    return RunOutcome(
        url=url,
        config_name=config.name,
        config_label=config.label,
        exit_code=exit_code,
        elapsed_sec=elapsed,
        error=error,
        model_time_sec=model_time,
        vision_time_sec=vision_time,
        fusion_time_sec=fusion_time,
        telemetry=telemetry,
        final_validation=validation,
        payload_summary=payload_summary,
        output_dir=str(output_dir),
    )


def _load_cell_artifacts(
    output_dir: Path,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]], Optional[Dict[str, Any]], Optional[float], Optional[float], Optional[float]]:
    evidence_matches = list(output_dir.glob("*/pipeline-evidence.json"))
    memory_matches = list(output_dir.glob("*/creative-memory.json"))
    telemetry: Optional[Dict[str, Any]] = None
    validation: Optional[Dict[str, Any]] = None
    payload_summary: Optional[Dict[str, Any]] = None
    vision_time_ms = 0
    fusion_time_ms = 0
    model_time_ms = 0

    if evidence_matches:
        try:
            evidence = json.loads(evidence_matches[0].read_text(encoding="utf-8"))
            telemetry = evidence.get("telemetry")
            validation = evidence.get("finalValidation")
            if telemetry and isinstance(telemetry.get("calls"), list):
                for call in telemetry["calls"]:
                    duration_ms = call.get("duration_ms") or 0
                    stage = call.get("stage") or ""
                    if not isinstance(duration_ms, (int, float)):
                        duration_ms = 0
                    model_time_ms += duration_ms
                    if stage.startswith("fusion"):
                        fusion_time_ms += duration_ms
                    else:
                        vision_time_ms += duration_ms
        except (OSError, json.JSONDecodeError):
            pass

    if memory_matches:
        try:
            memory = json.loads(memory_matches[0].read_text(encoding="utf-8"))
            payload_summary = _summarize_payload(memory)
        except (OSError, json.JSONDecodeError):
            pass

    def _to_sec(ms: int) -> Optional[float]:
        return round(ms / 1000.0, 3) if ms else None

    return telemetry, validation, payload_summary, _to_sec(model_time_ms), _to_sec(vision_time_ms), _to_sec(fusion_time_ms)


def _summarize_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    verdict = payload.get("creativeVerdict") or {}
    hook = verdict.get("hook") or {}
    audio = payload.get("audioIntelligence") or {}
    song = audio.get("songRecognition") or {}
    dna = payload.get("creativeDNA") or {}
    return {
        "format": verdict.get("format"),
        "hookAssessment": hook.get("assessment"),
        "repeatability": verdict.get("repeatability"),
        "momentCount": len(payload.get("momentMap") or []),
        "formatTags": (dna.get("formatTags") or [])[:5],
        "audioEnergy": audio.get("energy"),
        "payoffMomentSec": audio.get("payoffMomentSec"),
        "songStatus": song.get("status"),
        "extractedFrameCount": (payload.get("source") or {}).get("extractedFrameCount"),
        "frameCount": (payload.get("source") or {}).get("frameCount"),
        "mediaKind": ((payload.get("source") or {}).get("mediaKind") or {}).get("kind"),
    }


def _summarize(
    results: List[RunOutcome], urls: List[str], configs: List[ConfigSpec]
) -> Dict[str, Any]:
    by_config: Dict[str, List[RunOutcome]] = {c.name: [] for c in configs}
    for r in results:
        by_config.setdefault(r.config_name, []).append(r)

    out: Dict[str, Any] = {
        "perConfig": {},
        "perUrlRanking": {},
    }
    for config_name, runs in by_config.items():
        if not runs:
            continue
        elapsed = [r.elapsed_sec for r in runs if r.exit_code == 0]
        model_times = [r.model_time_sec for r in runs if r.exit_code == 0 and r.model_time_sec is not None]
        valid_count = sum(1 for r in runs if r.final_validation and r.final_validation.get("ok"))
        out["perConfig"][config_name] = {
            "cells": len(runs),
            "successCells": sum(1 for r in runs if r.exit_code == 0),
            "validCells": valid_count,
            "elapsedSec": {
                "min": min(elapsed) if elapsed else None,
                "max": max(elapsed) if elapsed else None,
                "avg": round(sum(elapsed) / len(elapsed), 3) if elapsed else None,
            },
            "modelTimeSec": {
                "min": min(model_times) if model_times else None,
                "max": max(model_times) if model_times else None,
                "avg": round(sum(model_times) / len(model_times), 3) if model_times else None,
            },
        }
    for url in urls:
        per_url = [r for r in results if r.url == url and r.exit_code == 0]
        per_url.sort(key=lambda r: r.elapsed_sec)
        out["perUrlRanking"][url] = [
            {"configName": r.config_name, "elapsedSec": round(r.elapsed_sec, 3), "modelTimeSec": r.model_time_sec}
            for r in per_url
        ]
    return out


def _render_markdown(report: Dict[str, Any]) -> str:
    lines: List[str] = []
    lines.append("# Speed Matrix Report")
    lines.append("")
    lines.append(f"- Provider: `{report['provider']}` Model override: `{report.get('modelOverride') or '(default)'}`")
    lines.append(f"- Started: {report['startedAt']}")
    lines.append(f"- Finished: {report['finishedAt']}")
    lines.append(f"- Cache dir: `{report['cacheDir']}`")
    lines.append("")
    lines.append("## Configs")
    for cfg in report["configs"]:
        lines.append(f"- **{cfg['name']}**: {cfg['label']}")
    lines.append("")
    lines.append("## Per-config summary")
    lines.append("")
    lines.append("| config | cells | ok | valid | elapsed avg | model avg |")
    lines.append("| --- | --- | --- | --- | --- | --- |")
    for config_name, summary in report["summary"]["perConfig"].items():
        elapsed = summary["elapsedSec"]
        model_time = summary["modelTimeSec"]
        lines.append(
            f"| {config_name} | {summary['cells']} | {summary['successCells']} | "
            f"{summary['validCells']} | {elapsed.get('avg')} | {model_time.get('avg')} |"
        )
    lines.append("")
    lines.append("## Per-URL ranking (fastest first)")
    for url, ranking in report["summary"]["perUrlRanking"].items():
        lines.append(f"\n### {url}")
        if not ranking:
            lines.append("_no successful runs_")
            continue
        for entry in ranking:
            lines.append(
                f"- {entry['configName']}: elapsed={entry['elapsedSec']}s model={entry['modelTimeSec']}s"
            )
    lines.append("")
    lines.append("## Raw results")
    lines.append("")
    for result in report["results"]:
        lines.append(
            f"- {result['configName']} | {result['url']} | exit={result['exitCode']} "
            f"| elapsed={result['elapsedSec']}s | model={result.get('modelTimeSec')}s "
            f"| vision={result.get('visionTimeSec')}s fusion={result.get('fusionTimeSec')}s"
        )
        summary = result.get("payloadSummary") or {}
        if summary:
            lines.append(
                f"  - format={summary.get('format')} hook={summary.get('hookAssessment')} "
                f"moments={summary.get('momentCount')} tags={summary.get('formatTags')} "
                f"energy={summary.get('audioEnergy')}"
            )
        if result.get("error"):
            lines.append(f"  - ERROR: {result['error'].splitlines()[0]}")
    return "\n".join(lines) + "\n"


def _url_slug(url: str) -> str:
    safe = []
    for ch in url:
        if ch.isalnum() or ch in {"-", "_", "."}:
            safe.append(ch)
        else:
            safe.append("-")
    slug = "".join(safe).strip("-._")
    return slug[:120] or "url"


if __name__ == "__main__":
    sys.exit(main())
