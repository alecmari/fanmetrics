from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .creative_tab import build_creative_tab_payload, write_creative_tab_payload


TRACKED_FIELDS: List[Tuple[str, Callable[[Dict[str, Any]], Any]]] = [
    ("source.platform", lambda p: _get(p, ["source", "platform"])),
    ("source.mediaKind", lambda p: _get(p, ["source", "mediaKind"])),
    ("source.acquisitionStatus", lambda p: _get(p, ["source", "acquisitionStatus"])),
    ("hero.format", lambda p: _get(p, ["hero", "format"])),
    ("hero.repeatability", lambda p: _get(p, ["hero", "repeatability"])),
    ("hero.hookStrength", lambda p: _get(p, ["hero", "hookStrength"])),
    ("hero.energy", lambda p: _get(p, ["hero", "energy"])),
    ("hero.speechDetected", lambda p: _get(p, ["hero", "speechDetected"])),
    ("hero.musicDetected", lambda p: _get(p, ["hero", "musicDetected"])),
    ("hero.ctaPresent", lambda p: _get(p, ["hero", "ctaPresent"])),
    ("momentMap.length", lambda p: len(_get(p, ["momentMap"]) or [])),
    ("suggestedTags.formatTags[]", lambda p: tuple(sorted(str(x).lower() for x in _get(p, ["suggestedTags", "formatTags"]) or []))),
]


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="gemma-video-lab-creative-tab-report")
    parser.add_argument("--output-root", type=Path, required=True, help="Root containing <fixture>/run-XX outputs.")
    parser.add_argument("--temp-root", type=Path, default=Path(".tmp"), help="Temp root to scan for leftovers.")
    parser.add_argument("--manifest", type=Path, default=None, help="Optional harness manifest for partial-run accounting.")
    parser.add_argument("--write-markdown", action="store_true", help="Also write creative-tab-report.md.")
    args = parser.parse_args(argv)

    report = build_report(
        args.output_root.resolve(),
        args.temp_root.resolve(),
        manifest_path=args.manifest.resolve() if args.manifest else None,
    )
    write_reports(args.output_root.resolve(), report, write_markdown=args.write_markdown)
    return 0


def build_report(output_root: Path, temp_root: Path, *, manifest_path: Optional[Path] = None) -> Dict[str, Any]:
    fixtures = discover_fixture_runs(output_root)
    videos: List[Dict[str, Any]] = []
    for name, runs in sorted(fixtures.items()):
        videos.append(build_video_report(name, runs))

    temp_leftovers = [str(path) for path in sorted(temp_root.glob("*")) if path.exists()]
    efficiency = build_efficiency_report(output_root)
    manifest_truth = build_manifest_truth(manifest_path, videos)
    return {
        "outputRoot": str(output_root),
        "tempRoot": str(temp_root),
        "videos": videos,
        "summary": summarize(videos, manifest_truth),
        "manifestTruth": manifest_truth,
        "efficiency": efficiency,
        "cleanup": {
            "tempRootExists": temp_root.exists(),
            "tempRootLeftoverCount": len(temp_leftovers),
            "tempRootLeftovers": temp_leftovers[:50],
            "downloadedRunsWithDeletionTimestamp": sum(1 for v in videos for r in v["runs"] if r["acquisitionStatus"] == "downloaded" and r["mediaDeletedAt"]),
            "downloadedRunsMissingDeletionTimestamp": [
                {"video": v["name"], "run": r["run"], "sourceUrl": r["sourceUrl"]}
                for v in videos
                for r in v["runs"]
                if r["acquisitionStatus"] == "downloaded" and not r["mediaDeletedAt"]
            ],
        },
    }


def build_manifest_truth(manifest_path: Optional[Path], videos: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if manifest_path is None:
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return {"manifestPath": str(manifest_path), "error": f"Could not read manifest: {exc}"}

    manifest_videos = manifest.get("videos") or []
    manifest_names = [str(v.get("name")) for v in manifest_videos if v.get("name")]
    attempted = {v["name"] for v in videos}
    completed = {
        v["name"] for v in videos if any(r["analysisStatus"] == "complete" for r in v["runs"])
    }
    not_reached = [name for name in manifest_names if name not in attempted]
    attempted_not_completed = [name for name in manifest_names if name in attempted and name not in completed]
    total = len(manifest_names)
    return {
        "manifestPath": str(manifest_path),
        "manifestVideoCount": total,
        "attemptedVideoCount": len([n for n in manifest_names if n in attempted]),
        "completedVideoCount": len([n for n in manifest_names if n in completed]),
        "notReached": not_reached,
        "attemptedButNotCompleted": attempted_not_completed,
        "partialRun": bool(not_reached) or bool(attempted_not_completed),
    }


def discover_fixture_runs(output_root: Path) -> Dict[str, List[Dict[str, Any]]]:
    fixtures: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for path in sorted(output_root.glob("*/run-*/**/creative-memory.json")):
        run_dir = path.parents[1]
        fixture_name = path.relative_to(output_root).parts[0]
        run_name = path.relative_to(output_root).parts[1]
        memory = json.loads(path.read_text(encoding="utf-8"))
        payload_path = path.with_name("creative-tab-payload.json")
        if payload_path.exists():
            payload = json.loads(payload_path.read_text(encoding="utf-8"))
        else:
            payload = build_creative_tab_payload(memory)
            write_creative_tab_payload(payload_path, payload)
        fixtures[fixture_name].append(
            {
                "run": run_name,
                "runDir": str(run_dir),
                "creativeMemoryPath": str(path),
                "creativeTabPayloadPath": str(payload_path),
                "memory": memory,
                "payload": payload,
            }
        )

    for path in sorted(output_root.glob("*/run-*/**/creative-tab-payload.json")):
        fixture_name = path.relative_to(output_root).parts[0]
        run_name = path.relative_to(output_root).parts[1]
        if any(item["creativeTabPayloadPath"] == str(path) for item in fixtures.get(fixture_name, [])):
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        fixtures[fixture_name].append(
            {
                "run": run_name,
                "runDir": str(path.parents[1]),
                "creativeMemoryPath": None,
                "creativeTabPayloadPath": str(path),
                "memory": {},
                "payload": payload,
            }
        )
    return fixtures


def build_video_report(name: str, runs: List[Dict[str, Any]]) -> Dict[str, Any]:
    sorted_runs = sorted(runs, key=lambda item: item["run"])
    payloads = [item["payload"] for item in sorted_runs]
    fields: List[Dict[str, Any]] = []
    for label, accessor in TRACKED_FIELDS:
        values = [accessor(payload) for payload in payloads]
        unique = list(dict.fromkeys(_hashable(v) for v in values))
        fields.append(
            {
                "field": label,
                "unique": len(unique),
                "stable": len(unique) <= 1,
                "values": [_unhash(v) for v in unique],
                "counter": _counter(values),
            }
        )

    run_summaries = []
    for item in sorted_runs:
        payload = item["payload"]
        source = payload.get("source") or {}
        status = payload.get("status") or {}
        run_summaries.append(
            {
                "run": item["run"],
                "sourceUrl": source.get("sourceUrl"),
                "postKey": payload.get("postKey"),
                "analysisStatus": status.get("analysisStatus"),
                "acquisitionStatus": source.get("acquisitionStatus"),
                "mediaDeletedAt": source.get("mediaDeletedAt"),
                "creativeTabPayloadPath": item["creativeTabPayloadPath"],
                "usefulness": usefulness_review(payload),
            }
        )

    stable_count = sum(1 for field in fields if field["stable"])
    return {
        "name": name,
        "runsObserved": len(sorted_runs),
        "stabilityRatio": round(stable_count / len(fields), 3) if fields else None,
        "stableFieldCount": stable_count,
        "totalTrackedFields": len(fields),
        "fields": fields,
        "runs": run_summaries,
    }


def usefulness_review(payload: Dict[str, Any]) -> Dict[str, Any]:
    verdict = payload.get("creativeVerdict") or {}
    hero = payload.get("hero") or {}
    audio = payload.get("audioPanel") or {}
    moments = payload.get("momentMap") or []
    next_moves = payload.get("nextMoves") or []
    warnings = payload.get("warnings") or []
    checks = {
        "summaryDescribesGeneralContent": _useful_text(verdict.get("summary")),
        "momentMapHasUsableSegments": bool(moments)
        and all(_useful_text(m.get("title")) and _useful_text(m.get("visuals")) for m in moments if isinstance(m, dict)),
        "hookEstimateUsable": hero.get("hookStrength") in {"strong", "medium", "weak"} and hero.get("hookClearAtSec") is not None,
        "audioPanelHasUsefulSignal": audio.get("energy") in {"high", "medium", "low"}
        or bool(audio.get("speechDetected"))
        or bool(audio.get("musicDetected"))
        or _useful_text(audio.get("transcriptSummary")),
        "nextMovesActionable": bool(next_moves)
        and all(_useful_text(m.get("action")) and _useful_text(m.get("why")) for m in next_moves if isinstance(m, dict)),
        "uncertaintyLabeledAsEstimate": bool((payload.get("status") or {}).get("isEstimate")) and bool(warnings),
    }
    return {
        "checks": checks,
        "passed": sum(1 for value in checks.values() if value),
        "total": len(checks),
        "usableForCreativeTabEstimate": sum(1 for value in checks.values() if value) >= 5,
    }


def summarize(videos: List[Dict[str, Any]], manifest_truth: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    total_runs = sum(v["runsObserved"] for v in videos)
    complete_runs = sum(1 for v in videos for r in v["runs"] if r["analysisStatus"] == "complete")
    failed_runs = sum(1 for v in videos for r in v["runs"] if r["analysisStatus"] == "failed")
    skipped_runs = sum(1 for v in videos for r in v["runs"] if r["analysisStatus"] == "skipped")
    avg_stability = None
    if videos:
        ratios = [v["stabilityRatio"] for v in videos if v["stabilityRatio"] is not None]
        avg_stability = round(sum(ratios) / len(ratios), 3) if ratios else None
    usable_runs = sum(1 for v in videos for r in v["runs"] if r["usefulness"]["usableForCreativeTabEstimate"])
    summary: Dict[str, Any] = {
        "videoCount": len(videos),
        "totalRuns": total_runs,
        "completeRuns": complete_runs,
        "failedRuns": failed_runs,
        "skippedRuns": skipped_runs,
        "averageTrackedFieldStability": avg_stability,
        "usableEstimateRuns": usable_runs,
    }
    if manifest_truth is not None and "manifestVideoCount" in manifest_truth:
        summary["manifestVideoCount"] = manifest_truth.get("manifestVideoCount")
        summary["attemptedVideoCount"] = manifest_truth.get("attemptedVideoCount")
        summary["completedVideoCount"] = manifest_truth.get("completedVideoCount")
        summary["notReached"] = manifest_truth.get("notReached")
        summary["partialRun"] = manifest_truth.get("partialRun")
    return summary


def write_reports(output_root: Path, report: Dict[str, Any], *, write_markdown: bool) -> None:
    output_root.mkdir(parents=True, exist_ok=True)
    combined = output_root / "creative-tab-run-report.json"
    combined.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    acquisition = {
        "videos": [
            {
                "name": v["name"],
                "runs": [
                    {
                        "run": r["run"],
                        "sourceUrl": r["sourceUrl"],
                        "analysisStatus": r["analysisStatus"],
                        "acquisitionStatus": r["acquisitionStatus"],
                        "mediaDeletedAt": r["mediaDeletedAt"],
                    }
                    for r in v["runs"]
                ],
            }
            for v in report["videos"]
        ]
    }
    (output_root / "acquisition-report.json").write_text(json.dumps(acquisition, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (output_root / "cleanup-report.json").write_text(json.dumps(report["cleanup"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (output_root / "efficiency-report.json").write_text(json.dumps(report["efficiency"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    consistency = {
        "summary": report["summary"],
        "videos": [
            {
                "name": v["name"],
                "runsObserved": v["runsObserved"],
                "stabilityRatio": v["stabilityRatio"],
                "driftedFields": [field for field in v["fields"] if not field["stable"]],
            }
            for v in report["videos"]
        ],
    }
    (output_root / "creative-tab-consistency-report.json").write_text(
        json.dumps(consistency, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    usefulness = {
        "summary": report["summary"],
        "videos": [
            {
                "name": v["name"],
                "runs": [{"run": r["run"], **r["usefulness"]} for r in v["runs"]],
            }
            for v in report["videos"]
        ],
    }
    (output_root / "usefulness-review.json").write_text(json.dumps(usefulness, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if write_markdown:
        (output_root / "creative-tab-report.md").write_text(render_markdown(report), encoding="utf-8")


def render_markdown(report: Dict[str, Any]) -> str:
    lines = ["# Creative Tab Run Report", ""]
    summary = report["summary"]
    lines.append(
        f"Videos: {summary['videoCount']} | Runs: {summary['totalRuns']} | Complete: {summary['completeRuns']} | "
        f"Failed: {summary['failedRuns']} | Avg tracked stability: {summary['averageTrackedFieldStability']}"
    )
    truth = report.get("manifestTruth")
    if truth and "manifestVideoCount" in truth:
        lines.append(
            f"Manifest: {truth['manifestVideoCount']} videos | Attempted: {truth['attemptedVideoCount']} | "
            f"Completed: {truth['completedVideoCount']} | Partial run: {truth['partialRun']}"
        )
        if truth.get("notReached"):
            lines.append(f"Not reached: {', '.join(truth['notReached'])}")
    lines.append("")
    for video in report["videos"]:
        drifted = [field["field"] for field in video["fields"] if not field["stable"]]
        lines.append(f"## {video['name']}")
        lines.append(f"- Runs observed: {video['runsObserved']}")
        lines.append(f"- Stability ratio: {video['stabilityRatio']}")
        lines.append(f"- Drifted fields: {', '.join(drifted) if drifted else 'none'}")
        usable = sum(1 for run in video["runs"] if run["usefulness"]["usableForCreativeTabEstimate"])
        lines.append(f"- Useful estimate runs: {usable}/{video['runsObserved']}")
        lines.append("")
    cleanup = report["cleanup"]
    lines.append("## Cleanup")
    lines.append(f"- Temp leftovers: {cleanup['tempRootLeftoverCount']}")
    lines.append(f"- Downloaded runs missing deletion timestamp: {len(cleanup['downloadedRunsMissingDeletionTimestamp'])}")
    lines.append("")
    efficiency = report.get("efficiency") or {}
    if efficiency.get("runCount"):
        lines.append("## Efficiency")
        lines.append(f"- Runs with telemetry: {efficiency['runCount']}")
        lines.append(f"- Average model seconds/run: {efficiency['averages']['modelSec']}")
        lines.append(f"- Average vision seconds/run: {efficiency['averages']['visionSec']}")
        lines.append(f"- Average fusion seconds/run: {efficiency['averages']['fusionSec']}")
        lines.append(f"- Average frame call seconds: {efficiency['averages']['frameCallSec']}")
        lines.append("")
    return "\n".join(lines)


STAGE_TIMING_FIELDS: Tuple[str, ...] = (
    "downloadSec",
    "metadataSec",
    "frameExtractionSec",
    "audioExtractionSec",
    "speechSec",
    "acousticSec",
    "visionSec",
    "fusionSec",
    "repairSec",
    "outputWriteSec",
    "cleanupSec",
)


def build_efficiency_report(output_root: Path) -> Dict[str, Any]:
    runs = []
    frame_call_secs: List[float] = []
    for evidence_path in sorted(output_root.glob("*/run-*/**/pipeline-evidence.json")):
        data = json.loads(evidence_path.read_text(encoding="utf-8"))
        telemetry = data.get("telemetry") or {}
        calls = telemetry.get("calls") or []
        vision_calls = [c for c in calls if str(c.get("stage", "")).startswith("frame:")]
        fusion_calls = [c for c in calls if str(c.get("stage", "")).startswith("fusion")]
        repair_calls = [c for c in calls if "repair" in str(c.get("stage", ""))]
        vision_sec = sum((c.get("duration_ms") or 0) for c in vision_calls) / 1000.0
        fusion_sec = sum((c.get("duration_ms") or 0) for c in fusion_calls) / 1000.0
        repair_sec = sum((c.get("duration_ms") or 0) for c in repair_calls) / 1000.0
        model_sec = sum((c.get("duration_ms") or 0) for c in calls) / 1000.0
        frame_call_secs.extend((c.get("duration_ms") or 0) / 1000.0 for c in vision_calls)

        stage_timings_raw = data.get("stageTimings") or {}
        stage_timings = {
            field: round(float(stage_timings_raw.get(field, 0.0) or 0.0), 3)
            for field in STAGE_TIMING_FIELDS
            if field not in {"visionSec", "fusionSec", "repairSec"}
        }
        # Prefer telemetry-derived vision/fusion/repair seconds (more accurate than
        # wrapping the orchestration code, which runs all of them inside `modelSec`).
        stage_timings["visionSec"] = round(vision_sec, 3)
        stage_timings["fusionSec"] = round(fusion_sec, 3)
        stage_timings["repairSec"] = round(repair_sec, 3)

        cache_summary = data.get("cacheSummary") or {}
        cache_hits = int(cache_summary.get("cacheHits") or 0)
        cache_misses = int(cache_summary.get("cacheMisses") or 0)
        actual_vision_calls = int(cache_summary.get("actualVisionCalls") or len(vision_calls))
        skipped_vision_calls = int(
            cache_summary.get("skippedVisionCallsFromCache") or cache_hits
        )
        frame_evidence_mode = data.get("frameEvidenceMode") or "per-frame"
        analysis_preset = data.get("analysisPreset")
        fusion_profile = data.get("fusionProfile")

        rel = evidence_path.relative_to(output_root)
        runs.append(
            {
                "fixture": rel.parts[0],
                "run": rel.parts[1],
                "callCount": len(calls),
                "visionCallCount": len(vision_calls),
                "fusionCallCount": len(fusion_calls),
                "modelSec": round(model_sec, 1),
                "visionSec": round(vision_sec, 1),
                "fusionSec": round(fusion_sec, 1),
                "repairSec": round(repair_sec, 1),
                "maxCallSec": round(max([(c.get("duration_ms") or 0) for c in calls] or [0]) / 1000.0, 1),
                "requestMb": round(sum((c.get("request_bytes") or 0) for c in calls) / 1024 / 1024, 2),
                "stageTimings": stage_timings,
                "cacheHits": cache_hits,
                "cacheMisses": cache_misses,
                "actualVisionCalls": actual_vision_calls,
                "skippedVisionCallsFromCache": skipped_vision_calls,
                "frameEvidenceMode": frame_evidence_mode,
                "analysisPreset": analysis_preset,
                "fusionProfile": fusion_profile,
            }
        )

    stage_averages: Dict[str, Optional[float]] = {}
    for field in STAGE_TIMING_FIELDS:
        stage_averages[field] = _avg([r["stageTimings"].get(field, 0.0) for r in runs if r.get("stageTimings")])

    totals = {
        "cacheHits": sum(r["cacheHits"] for r in runs),
        "cacheMisses": sum(r["cacheMisses"] for r in runs),
        "actualVisionCalls": sum(r["actualVisionCalls"] for r in runs),
        "skippedVisionCallsFromCache": sum(r["skippedVisionCallsFromCache"] for r in runs),
    }

    return {
        "runCount": len(runs),
        "averages": {
            "modelSec": _avg([r["modelSec"] for r in runs]),
            "visionSec": _avg([r["visionSec"] for r in runs]),
            "fusionSec": _avg([r["fusionSec"] for r in runs]),
            "repairSec": _avg([r["repairSec"] for r in runs]),
            "frameCallSec": _avg(frame_call_secs),
            "stageTimings": stage_averages,
        },
        "totals": totals,
        "runs": runs,
        "notes": [
            "Timing comes from stageTimings in pipeline-evidence.json (monotonic wall-clock) plus model-call telemetry.",
            "visionSec/fusionSec/repairSec are derived from per-call telemetry to separate intra-stage work.",
            "cacheHits+cacheMisses should equal the number of distinct frame lookups; skippedVisionCallsFromCache is the call savings.",
            "Runs using frameEvidenceMode=batch issue a single multi-frame vision call rather than serial per-frame calls.",
        ],
    }


def _get(value: Any, path: List[str]) -> Any:
    cur = value
    for key in path:
        if isinstance(cur, dict):
            cur = cur.get(key)
        else:
            return None
    return cur


def _hashable(value: Any) -> Any:
    if isinstance(value, tuple):
        return json.dumps(list(value), sort_keys=True)
    if isinstance(value, (list, dict)):
        return json.dumps(value, sort_keys=True, default=str)
    return value


def _unhash(value: Any) -> Any:
    if isinstance(value, str) and (value.startswith("[") or value.startswith("{")):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def _counter(values: List[Any]) -> List[Tuple[Any, int]]:
    counts = Counter(_hashable(v) for v in values)
    return [(_unhash(k), v) for k, v in counts.most_common()]


def _useful_text(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    text = value.strip().lower()
    return len(text) >= 12 and text not in {"unknown", "unclear", "n/a"}


def _avg(values: List[float]) -> Optional[float]:
    clean = [float(v) for v in values if v is not None]
    if not clean:
        return None
    return round(sum(clean) / len(clean), 1)


if __name__ == "__main__":
    raise SystemExit(main())
