"""Minimal benchmark matrix for the fast-path Creative Tab optimization.

Runs three scenarios per source:
  - baseline-fast     : --speed-preset fast (per-frame two-pass pipeline, cold cache).
  - batch-frame       : --analysis-preset fast-creative-tab (batch frame evidence, cold cache).
  - cached-repeat     : --analysis-preset fast-creative-tab against the warm batch-frame cache.

The benchmark writes:
  - benchmark-summary.json : machine-readable stage + call timings, cache counters, scenario
                              labels. Structure is:
      {
        "scenarios": [ { "scenario", "source", "elapsedSec", "stageTimings",
                         "cacheSummary", "frameEvidenceMode", "analysisPreset", ... } ],
        "sources":   [ { "label", "fileOrUrl" } ],
        "runtime":   { "provider", "model", "startedAt", "finishedAt" }
      }
  - benchmark-report.md    : human-readable table (source × scenario → seconds + call counts),
                              with the mandatory "estimated" qualifier baked into the heading.
  - cache-proof.json       : per-source cross-run proof that cached-repeat made zero vision calls.

Usage (mock-driven local fixtures):
    python -m gemma_video_lab.benchmark_fast_path \\
        --file fixtures/video-a.mp4 --label video-a \\
        --file fixtures/video-b.mp4 --label video-b \\
        --provider mock --output-dir outputs/fast-path-benchmark

Usage (real provider, the 3-URL prod matrix):
    python -m gemma_video_lab.benchmark_fast_path \\
        --url https://www.tiktok.com/@eliasthornemusic/video/7612781215751529250 --label tiktok-eliasthorne \\
        --url https://www.instagram.com/reel/w3pO5PGBzK8 --label ig-reel \\
        --url https://www.facebook.com/reel/1792323260282086 --label fb-reel \\
        --provider ollama --model gemma3n:e4b --output-dir outputs/fast-path-benchmark

The real-provider run is NOT executed automatically (it is slow and depends on Ollama).
Invoke it explicitly from the CLI when the model is running locally.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import cli as lab_cli


SCENARIO_BASELINE = "baseline-fast"
SCENARIO_BATCH = "batch-frame"
SCENARIO_CACHED = "cached-repeat"


@dataclass
class BenchmarkSource:
    label: str
    file_path: Optional[Path] = None
    url: Optional[str] = None


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="gemma-video-lab-benchmark-fast-path",
        description="Run the baseline/batch/cached fast-path matrix on a set of sources.",
    )
    parser.add_argument("--file", action="append", default=[], type=Path,
                        help="Repeatable local file source. Pair with --label.")
    parser.add_argument("--url", action="append", default=[], help="Repeatable URL source. Pair with --label.")
    parser.add_argument("--label", action="append", default=[], help="Per-source label, required for each --file/--url.")
    parser.add_argument("--provider", choices=["mock", "ollama", "google-genai"], default="mock")
    parser.add_argument("--model", default=None)
    parser.add_argument("--ollama-url", default="http://localhost:11434")
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/fast-path-benchmark"),
                        help="Root dir for scenario outputs, summary, and report.")
    parser.add_argument("--temp-dir", type=Path, default=Path(".tmp/fast-path-benchmark"),
                        help="Temp dir base for each scenario run.")
    parser.add_argument("--skip-baseline", action="store_true",
                        help="Skip the baseline per-frame scenario; useful when you want batch + cached only.")
    parser.add_argument("--keep-cache", action="store_true",
                        help="Do not clear the cache dir before the batch-frame scenario.")
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    sources = _build_sources(args)
    if not sources:
        print("[benchmark] no sources provided — pass at least one --file or --url with --label.",
              file=sys.stderr)
        return 1

    summary = run_benchmark(
        sources=sources,
        output_dir=args.output_dir.resolve(),
        provider=args.provider,
        model=args.model,
        ollama_url=args.ollama_url,
        temp_dir=args.temp_dir.resolve(),
        include_baseline=not args.skip_baseline,
        keep_cache=args.keep_cache,
    )

    violations: List[str] = []
    for entry in summary.get("cacheProof", {}).get("sources", []):
        if entry.get("cachedRepeat", {}).get("telemetry", {}).get("visionCallsActuallyMade", -1) != 0:
            violations.append(f"{entry['label']}: cached-repeat did not avoid vision calls")
    return 0 if not violations else 2


def run_benchmark(
    *,
    sources: Sequence[BenchmarkSource],
    output_dir: Path,
    provider: str = "mock",
    model: Optional[str] = None,
    ollama_url: str = "http://localhost:11434",
    temp_dir: Optional[Path] = None,
    include_baseline: bool = True,
    keep_cache: bool = False,
) -> Dict[str, Any]:
    output_dir = Path(output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir = (temp_dir or output_dir.parent / ".tmp" / output_dir.name).resolve()
    temp_dir.mkdir(parents=True, exist_ok=True)

    started_at = datetime.now(timezone.utc).isoformat()
    scenarios: List[Dict[str, Any]] = []
    cache_proof_sources: List[Dict[str, Any]] = []

    for source in sources:
        cache_dir = output_dir / "caches" / source.label
        if not keep_cache and cache_dir.exists():
            shutil.rmtree(cache_dir, ignore_errors=True)
        cache_dir.mkdir(parents=True, exist_ok=True)

        # Per-source scenario runs — each writes into output_dir/<scenario>/<label>/.
        scenario_results: Dict[str, Dict[str, Any]] = {}

        if include_baseline:
            baseline = _run_scenario(
                source=source,
                scenario=SCENARIO_BASELINE,
                output_dir=output_dir / SCENARIO_BASELINE / source.label,
                temp_dir=temp_dir / SCENARIO_BASELINE / source.label,
                cache_dir=None,  # baseline does not share cache
                provider=provider,
                model=model,
                ollama_url=ollama_url,
                extra_args=[
                    "--speed-preset", "fast",
                    "--frame-evidence-mode", "per-frame",
                    "--no-frame-cache",
                ],
            )
            scenario_results[SCENARIO_BASELINE] = baseline
            scenarios.append(baseline)

        batch_run = _run_scenario(
            source=source,
            scenario=SCENARIO_BATCH,
            output_dir=output_dir / SCENARIO_BATCH / source.label,
            temp_dir=temp_dir / SCENARIO_BATCH / source.label,
            cache_dir=cache_dir,
            provider=provider,
            model=model,
            ollama_url=ollama_url,
            extra_args=["--analysis-preset", "fast-creative-tab"],
        )
        scenario_results[SCENARIO_BATCH] = batch_run
        scenarios.append(batch_run)

        cached_run = _run_scenario(
            source=source,
            scenario=SCENARIO_CACHED,
            output_dir=output_dir / SCENARIO_CACHED / source.label,
            temp_dir=temp_dir / SCENARIO_CACHED / source.label,
            cache_dir=cache_dir,
            provider=provider,
            model=model,
            ollama_url=ollama_url,
            extra_args=["--analysis-preset", "fast-creative-tab"],
        )
        scenario_results[SCENARIO_CACHED] = cached_run
        scenarios.append(cached_run)

        cache_proof_sources.append({
            "label": source.label,
            "source": source.url or (str(source.file_path) if source.file_path else None),
            "batchFrame": {
                "telemetry": batch_run["telemetry"],
                "stageTimings": batch_run["stageTimings"],
            },
            "cachedRepeat": {
                "telemetry": cached_run["telemetry"],
                "stageTimings": cached_run["stageTimings"],
            },
            "speedupVsBaseline": _speedup(
                scenario_results.get(SCENARIO_BASELINE),
                cached_run,
            ) if include_baseline else None,
        })

    finished_at = datetime.now(timezone.utc).isoformat()
    summary = {
        "runtime": {
            "provider": provider,
            "model": model,
            "startedAt": started_at,
            "finishedAt": finished_at,
        },
        "sources": [
            {"label": s.label, "fileOrUrl": s.url or (str(s.file_path) if s.file_path else None)}
            for s in sources
        ],
        "scenarios": scenarios,
        "cacheProof": {
            "sources": cache_proof_sources,
            "note": (
                "cachedRepeat.telemetry.visionCallsActuallyMade should be 0. "
                "batchFrame.cacheMisses should equal cachedRepeat.cacheHits on identical input."
            ),
        },
    }

    summary_path = output_dir / "benchmark-summary.json"
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (output_dir / "benchmark-report.md").write_text(render_markdown(summary), encoding="utf-8")
    (output_dir / "cache-proof.json").write_text(
        json.dumps(summary["cacheProof"], indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return summary


def render_markdown(summary: Dict[str, Any]) -> str:
    lines = [
        "# Fast-path Benchmark (estimated)",
        "",
        "All seconds below are wall-clock from a single run and should be read as estimates.",
        "",
        f"Provider: `{summary['runtime']['provider']}`  Model: `{summary['runtime'].get('model') or 'default'}`",
        f"Started: {summary['runtime']['startedAt']}  Finished: {summary['runtime']['finishedAt']}",
        "",
        "## Scenarios",
        "",
        "| source | scenario | elapsedSec | visionSec | fusionSec | actualVisionCalls | cacheHits |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for entry in summary.get("scenarios", []):
        stage = entry.get("stageTimings") or {}
        cache = entry.get("cacheSummary") or {}
        lines.append(
            "| {source} | {scenario} | {elapsed:.2f} | {vision:.2f} | {fusion:.2f} | {actual} | {hits} |".format(
                source=entry.get("sourceLabel", ""),
                scenario=entry.get("scenario", ""),
                elapsed=float(entry.get("elapsedSec") or 0.0),
                vision=float(stage.get("visionSec") or 0.0),
                fusion=float(stage.get("fusionSec") or 0.0),
                actual=int(cache.get("actualVisionCalls") or 0),
                hits=int(cache.get("cacheHits") or 0),
            )
        )
    lines.append("")
    cache_proof = summary.get("cacheProof") or {}
    if cache_proof.get("sources"):
        lines.append("## Cache proof (estimated)")
        lines.append("")
        lines.append("| source | batchFrame.cacheMisses | cachedRepeat.cacheHits | cachedRepeat.actualVisionCalls | speedup vs baseline |")
        lines.append("| --- | ---: | ---: | ---: | ---: |")
        for entry in cache_proof["sources"]:
            batch_tel = (entry.get("batchFrame") or {}).get("telemetry") or {}
            cached_tel = (entry.get("cachedRepeat") or {}).get("telemetry") or {}
            speedup = entry.get("speedupVsBaseline")
            speedup_str = f"{speedup:.2f}x" if isinstance(speedup, (int, float)) and speedup > 0 else "—"
            lines.append(
                "| {src} | {miss} | {hits} | {actual} | {speedup} |".format(
                    src=entry.get("label"),
                    miss=int(batch_tel.get("visionCacheMisses") or 0),
                    hits=int(cached_tel.get("visionCacheHits") or 0),
                    actual=int(cached_tel.get("visionCallsActuallyMade") or 0),
                    speedup=speedup_str,
                )
            )
        lines.append("")
    return "\n".join(lines)


def _run_scenario(
    *,
    source: BenchmarkSource,
    scenario: str,
    output_dir: Path,
    temp_dir: Path,
    cache_dir: Optional[Path],
    provider: str,
    model: Optional[str],
    ollama_url: str,
    extra_args: Sequence[str],
) -> Dict[str, Any]:
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir.mkdir(parents=True, exist_ok=True)

    cli_argv: List[str] = []
    if source.file_path is not None:
        cli_argv += ["--file", str(source.file_path.resolve())]
    else:
        cli_argv += ["--url", source.url or ""]
    cli_argv += [
        "--provider", provider,
        "--output-dir", str(output_dir),
        "--temp-dir", str(temp_dir),
        "--save-evidence",
        "--no-contact-sheet",
    ]
    if model:
        cli_argv += ["--model", model]
    if provider == "ollama":
        cli_argv += ["--ollama-url", ollama_url]
    if cache_dir is not None:
        cli_argv += ["--frame-cache-dir", str(cache_dir)]
    cli_argv += list(extra_args)

    started = time.monotonic()
    exit_code = lab_cli.main(cli_argv)
    elapsed = time.monotonic() - started

    evidence = _load_evidence(output_dir)
    telemetry = evidence.get("telemetry") or {}
    stage_timings = evidence.get("stageTimings") or {}
    cache_summary = evidence.get("cacheSummary") or {}
    return {
        "scenario": scenario,
        "sourceLabel": source.label,
        "source": source.url or (str(source.file_path) if source.file_path else None),
        "exitCode": exit_code,
        "elapsedSec": round(elapsed, 3),
        "telemetry": telemetry,
        "stageTimings": stage_timings,
        "cacheSummary": cache_summary,
        "frameEvidenceMode": evidence.get("frameEvidenceMode"),
        "analysisPreset": evidence.get("analysisPreset"),
        "fusionProfile": evidence.get("fusionProfile"),
        "outputDir": str(output_dir),
    }


def _load_evidence(output_dir: Path) -> Dict[str, Any]:
    matches = sorted(output_dir.glob("*/pipeline-evidence.json"))
    if not matches:
        return {}
    try:
        return json.loads(matches[0].read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _speedup(baseline: Optional[Dict[str, Any]], cached: Optional[Dict[str, Any]]) -> Optional[float]:
    if not baseline or not cached:
        return None
    base_elapsed = float(baseline.get("elapsedSec") or 0.0)
    cached_elapsed = float(cached.get("elapsedSec") or 0.0)
    if cached_elapsed <= 0 or base_elapsed <= 0:
        return None
    return round(base_elapsed / cached_elapsed, 3)


def _build_sources(args: argparse.Namespace) -> List[BenchmarkSource]:
    files = list(args.file or [])
    urls = list(args.url or [])
    labels = list(args.label or [])
    total = len(files) + len(urls)
    if total == 0:
        return []
    if len(labels) != total:
        raise SystemExit(
            f"--label must be provided once per --file/--url (got {len(labels)} labels for {total} sources)."
        )

    sources: List[BenchmarkSource] = []
    label_iter = iter(labels)
    for path in files:
        sources.append(BenchmarkSource(label=next(label_iter), file_path=Path(path)))
    for url in urls:
        sources.append(BenchmarkSource(label=next(label_iter), url=url))
    return sources


if __name__ == "__main__":
    sys.exit(main())
