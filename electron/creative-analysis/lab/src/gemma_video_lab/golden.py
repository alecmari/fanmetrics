from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


"""Golden test harness.

Purpose: run the two-pass pipeline N times on each cataloged video (local path or URL),
measure per-field stability across runs, and print a reliability report.

This does NOT score semantic correctness (the human eval notes do that). It measures whether
the pipeline produces *consistent* outputs run-to-run, which is the operational definition
of reliability for a deterministic harness.

Configuration file format (golden/manifest.json):
{
  "videos": [
    {
      "name": "tiktok-sampleclips-meme",
      "url": "https://www.tiktok.com/@sampleclips/video/7630567018794072142",
      "runs": 2,
      "args": ["--overview-frames", "6", "--dense-hook-window", "3"]
    },
    {
      "name": "local-eliasthorne-piano",
      "file": "/path/to/video.mp4",
      "runs": 2
    }
  ]
}
"""


STABILITY_FIELDS = [
    ("creativeVerdict.format", lambda m: _get(m, ["creativeVerdict", "format"])),
    ("creativeVerdict.repeatability", lambda m: _get(m, ["creativeVerdict", "repeatability"])),
    ("creativeVerdict.hook.assessment", lambda m: _get(m, ["creativeVerdict", "hook", "assessment"])),
    ("audioIntelligence.energy", lambda m: _get(m, ["audioIntelligence", "energy"])),
    ("audioIntelligence.speechDetected", lambda m: _get(m, ["audioIntelligence", "speechDetected"])),
    ("audioIntelligence.musicDetected", lambda m: _get(m, ["audioIntelligence", "musicDetected"])),
    ("cta.present", lambda m: _get(m, ["creativeDNA", "cta", "present"])),
    ("onScreenText[]", lambda m: tuple(sorted(str(x).lower() for x in _get(m, ["creativeDNA", "onScreenText"]) or []))),
    ("formatTags[]", lambda m: tuple(sorted(str(x).lower() for x in _get(m, ["creativeDNA", "formatTags"]) or []))),
    ("momentMap.length", lambda m: len(_get(m, ["momentMap"]) or [])),
]


def _get(payload: Any, path: List[str]) -> Any:
    cur = payload
    for key in path:
        if isinstance(cur, dict) and key in cur:
            cur = cur[key]
        else:
            return None
    return cur


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="gemma-video-lab-golden", description="Golden reliability harness.")
    parser.add_argument("--manifest", type=Path, required=True, help="Path to golden/manifest.json.")
    parser.add_argument("--output-root", type=Path, default=Path("outputs/golden"), help="Where to write per-run outputs.")
    parser.add_argument("--provider", default="ollama", help="Pipeline provider.")
    parser.add_argument("--model", default="gemma4:e4b", help="Vision model id.")
    parser.add_argument("--fusion-model", default=None, help="Fusion model id (defaults to vision model).")
    parser.add_argument("--ollama-num-ctx", type=int, default=16384)
    parser.add_argument("--extra-args", nargs="*", default=[], help="Extra args to pass to every run.")
    parser.add_argument("--seed-base", type=int, default=42, help="Base seed; run N uses seed_base + N.")
    parser.add_argument("--vary-seed", action="store_true", help="Vary seed per run (use to detect true variance under a different random draw).")
    parser.add_argument("--skip-existing", action="store_true", help="Skip a run if its creative-memory.json already exists.")
    args = parser.parse_args(argv)

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    videos = manifest.get("videos", [])
    if not videos:
        print("[golden] manifest has no videos.", file=sys.stderr)
        return 1

    output_root: Path = args.output_root.resolve()
    output_root.mkdir(parents=True, exist_ok=True)

    overall: Dict[str, Any] = {"videos": []}
    for entry in videos:
        name = entry["name"]
        runs = int(entry.get("runs", 2))
        video_args = list(entry.get("args", []))
        print(f"\n[golden] ==== {name} ({runs} runs) ====")
        run_dir = output_root / name
        run_dir.mkdir(parents=True, exist_ok=True)

        memories: List[Dict[str, Any]] = []
        for run_idx in range(1, runs + 1):
            run_out = run_dir / f"run-{run_idx:02d}"
            memory_path = run_out / "creative-memory.json"
            if args.skip_existing and memory_path.exists():
                print(f"[golden] run {run_idx}: cached at {memory_path}")
            else:
                seed = args.seed_base + (run_idx if args.vary_seed else 0)
                t0 = time.time()
                rc = _invoke_cli(entry=entry, run_out=run_out, seed=seed, args=args, extra_video_args=video_args)
                elapsed = int(time.time() - t0)
                print(f"[golden] run {run_idx}: rc={rc} elapsed={elapsed}s seed={seed}")
                if rc != 0:
                    print(f"[golden] run {run_idx} failed; aborting this video.")
                    break
            found = list(run_out.rglob("creative-memory.json"))
            if not found:
                print(f"[golden] run {run_idx} produced no creative-memory.json.")
                continue
            memories.append(json.loads(found[0].read_text(encoding="utf-8")))

        report = _reliability_report(name=name, memories=memories)
        overall["videos"].append(report)
        _print_video_report(report)

    report_path = output_root / "reliability-report.json"
    report_path.write_text(json.dumps(overall, indent=2, default=str) + "\n", encoding="utf-8")
    print(f"\n[golden] wrote {report_path}")
    return 0


def _invoke_cli(
    *,
    entry: Dict[str, Any],
    run_out: Path,
    seed: int,
    args: argparse.Namespace,
    extra_video_args: List[str],
) -> int:
    cli = Path(__file__).resolve().parents[2] / "cli.py"
    cmd: List[str] = [
        sys.executable,
        str(cli),
        "--provider",
        args.provider,
        "--model",
        args.model,
        "--pipeline",
        "two-pass",
        "--seed",
        str(seed),
        "--ollama-num-ctx",
        str(args.ollama_num_ctx),
        "--output-dir",
        str(run_out),
        "--save-evidence",
    ]
    if args.fusion_model:
        cmd.extend(["--fusion-model", args.fusion_model])
    if "url" in entry:
        cmd.extend(["--url", entry["url"]])
    elif "file" in entry:
        cmd.extend(["--file", entry["file"]])
    else:
        raise SystemExit(f"manifest entry {entry.get('name')} needs 'url' or 'file'.")
    cmd.extend(extra_video_args)
    cmd.extend(args.extra_args)
    # Force a clean run_out each time (same-seed reruns should be reproducible)
    if run_out.exists():
        shutil.rmtree(run_out, ignore_errors=True)
    return subprocess.call(cmd, cwd=str(Path(__file__).resolve().parents[2]))


def _reliability_report(*, name: str, memories: List[Dict[str, Any]]) -> Dict[str, Any]:
    fields: List[Dict[str, Any]] = []
    for label, accessor in STABILITY_FIELDS:
        values = [accessor(m) for m in memories]
        unique = list(dict.fromkeys(_hashable(v) for v in values))
        fields.append(
            {
                "field": label,
                "unique": len(unique),
                "values": [v if not isinstance(v, tuple) else list(v) for v in unique],
                "counter": _counter_as_list(values),
            }
        )

    n = len(memories)
    stable_count = sum(1 for f in fields if f["unique"] <= 1)
    return {
        "name": name,
        "runs": n,
        "stableFieldCount": stable_count,
        "totalTrackedFields": len(fields),
        "stabilityRatio": round(stable_count / len(fields), 3) if fields else None,
        "fields": fields,
    }


def _print_video_report(report: Dict[str, Any]) -> None:
    print(f"[golden] {report['name']}: stable {report['stableFieldCount']}/{report['totalTrackedFields']} fields across {report['runs']} runs (ratio={report['stabilityRatio']})")
    for f in report["fields"]:
        marker = "OK" if f["unique"] <= 1 else "DRIFT"
        print(f"  [{marker}] {f['field']}: unique={f['unique']} values={f['values']}")


def _hashable(value: Any) -> Any:
    if isinstance(value, (list, dict)):
        return json.dumps(value, sort_keys=True, default=str)
    return value


def _counter_as_list(values: List[Any]) -> List[Tuple[Any, int]]:
    c = Counter(_hashable(v) for v in values)
    return list(c.most_common())


if __name__ == "__main__":
    raise SystemExit(main())
