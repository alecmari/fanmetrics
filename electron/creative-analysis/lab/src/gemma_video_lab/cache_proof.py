"""Cache proof harness.

Runs the same input twice against the same preset and cache dir, then asserts that
the second run avoids vision calls entirely. If the invariants fail, exits non-zero.

Why: The cache's value in production is idempotent reruns. The claim that
`--speed-preset fast` → `--speed-preset balanced` retries get cache hits was false
(preset-specific max_frame_side changes frame bytes → SHA256 → cache key). The
claim that re-running the same post with the same preset is a no-op must be proven.

Usage:
    python -m gemma_video_lab.cache_proof --file path/to/media.mp4 \\
        --speed-preset fast --provider mock

    python -m gemma_video_lab.cache_proof --file path/to/media.mp4 \\
        --speed-preset fast --provider ollama --model gemma4:e4b

Writes a JSON summary to <output-root>/cache-proof.json describing both runs.
Exits 0 on success (second run = 0 actual vision calls), 2 on invariant failure.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import cli as lab_cli


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="cache_proof",
        description="Prove the frame-evidence cache makes identical reruns idempotent.",
    )
    parser.add_argument("--file", type=Path, default=None, help="Local media file (mutually exclusive with --url).")
    parser.add_argument("--url", default=None, help="Social post URL (mutually exclusive with --file).")
    parser.add_argument(
        "--speed-preset",
        choices=["deep", "balanced", "fast"],
        default="fast",
        help="Preset to run twice. Default fast.",
    )
    parser.add_argument(
        "--fusion-profile",
        choices=["full", "creative-tab"],
        default="full",
    )
    parser.add_argument("--provider", choices=["ollama", "google-genai", "mock"], default="mock")
    parser.add_argument("--model", default=None)
    parser.add_argument("--ollama-url", default="http://localhost:11434")
    parser.add_argument(
        "--output-root",
        type=Path,
        default=Path("outputs/cache-proof"),
        help="Root output directory for both runs and the proof JSON.",
    )
    parser.add_argument(
        "--temp-root",
        type=Path,
        default=Path(".tmp/cache-proof"),
        help="Temp root for both runs (separate subdirs per run).",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=None,
        help="Frame-evidence cache directory shared by both runs. Defaults to <output-root>/.cache.",
    )
    parser.add_argument(
        "--clear-before",
        action="store_true",
        help="Clear the cache dir before the first run (ensures a clean slate).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    if bool(args.file) == bool(args.url):
        raise SystemExit("Pass exactly one of --file or --url.")

    output_root = args.output_root.resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    temp_root = args.temp_root.resolve()
    temp_root.mkdir(parents=True, exist_ok=True)
    cache_dir = (args.cache_dir or (output_root / ".cache")).resolve()

    if args.clear_before and cache_dir.exists():
        removed = 0
        for path in cache_dir.glob("*.json"):
            path.unlink(missing_ok=True)
            removed += 1
        print(f"[cache-proof] cleared {removed} entries at {cache_dir}")
    cache_dir.mkdir(parents=True, exist_ok=True)

    run1 = _run_cell(
        args=args,
        label="run1",
        output_dir=output_root / "run1",
        temp_dir=temp_root / "run1",
        cache_dir=cache_dir,
    )
    run2 = _run_cell(
        args=args,
        label="run2",
        output_dir=output_root / "run2",
        temp_dir=temp_root / "run2",
        cache_dir=cache_dir,
    )

    proof = _evaluate(run1, run2)
    summary = {
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "preset": args.speed_preset,
        "provider": args.provider,
        "model": args.model,
        "cacheDir": str(cache_dir),
        "input": str(args.file) if args.file else args.url,
        "run1": run1,
        "run2": run2,
        "proof": proof,
    }
    proof_path = output_root / "cache-proof.json"
    proof_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[cache-proof] wrote {proof_path}")

    if not proof["ok"]:
        print("[cache-proof] FAILED: " + "; ".join(proof["violations"]))
        return 2
    print(
        f"[cache-proof] OK: run1 misses={run1['telemetry']['visionCacheMisses']} "
        f"run2 hits={run2['telemetry']['visionCacheHits']} actualCalls run2={run2['telemetry']['visionCallsActuallyMade']}"
    )
    return 0


def _run_cell(
    *, args: argparse.Namespace, label: str, output_dir: Path, temp_dir: Path, cache_dir: Path
) -> Dict[str, Any]:
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir.mkdir(parents=True, exist_ok=True)
    cli_args: List[str] = [
        "--speed-preset",
        args.speed_preset,
        "--fusion-profile",
        args.fusion_profile,
        "--provider",
        args.provider,
        "--output-dir",
        str(output_dir),
        "--temp-dir",
        str(temp_dir),
        "--frame-cache-dir",
        str(cache_dir),
        "--save-evidence",
        "--no-contact-sheet",
    ]
    if args.file:
        cli_args = ["--file", str(args.file.resolve())] + cli_args
    else:
        cli_args = ["--url", args.url] + cli_args
    if args.provider == "ollama":
        cli_args += ["--ollama-url", args.ollama_url]
    if args.model:
        cli_args += ["--model", args.model]

    start = time.monotonic()
    exit_code = lab_cli.main(cli_args)
    elapsed = time.monotonic() - start

    telemetry, validation, post_slug = _load_run_artifacts(output_dir)
    return {
        "label": label,
        "exitCode": exit_code,
        "elapsedSec": round(elapsed, 3),
        "telemetry": telemetry or {},
        "finalValidation": validation or {},
        "postSlug": post_slug,
    }


def _load_run_artifacts(output_dir: Path):
    evidence_matches = sorted(output_dir.glob("*/pipeline-evidence.json"))
    telemetry = None
    validation = None
    post_slug = None
    if evidence_matches:
        path = evidence_matches[0]
        post_slug = path.parent.name
        try:
            evidence = json.loads(path.read_text(encoding="utf-8"))
            telemetry = evidence.get("telemetry")
            validation = evidence.get("finalValidation")
        except (OSError, json.JSONDecodeError):
            pass
    return telemetry, validation, post_slug


def _evaluate(run1: Dict[str, Any], run2: Dict[str, Any]) -> Dict[str, Any]:
    violations: List[str] = []
    t1 = run1.get("telemetry") or {}
    t2 = run2.get("telemetry") or {}

    hits1 = int(t1.get("visionCacheHits") or 0)
    misses1 = int(t1.get("visionCacheMisses") or 0)
    calls1 = int(t1.get("visionCallsActuallyMade") or 0)
    hits2 = int(t2.get("visionCacheHits") or 0)
    misses2 = int(t2.get("visionCacheMisses") or 0)
    calls2 = int(t2.get("visionCallsActuallyMade") or 0)

    if hits1 != 0:
        violations.append(f"run1 had {hits1} cache hits; expected 0 on a cold cache")
    if misses1 <= 0:
        violations.append("run1 recorded no cache misses; cannot prove frames were seen")
    if hits2 != misses1:
        violations.append(
            f"run2 cache hits ({hits2}) must equal run1 cache misses ({misses1}) on identical input"
        )
    if misses2 != 0:
        violations.append(f"run2 had {misses2} cache misses; expected 0 on a warm cache")
    if calls2 > 0:
        violations.append(f"run2 made {calls2} actual vision calls; expected 0 on a warm cache")

    return {
        "ok": not violations,
        "violations": violations,
        "run1": {"hits": hits1, "misses": misses1, "actualCalls": calls1},
        "run2": {"hits": hits2, "misses": misses2, "actualCalls": calls2},
    }


if __name__ == "__main__":
    sys.exit(main())
