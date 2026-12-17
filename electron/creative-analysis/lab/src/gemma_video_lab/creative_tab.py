from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional


SCHEMA_VERSION = "creative-tab-payload/v1"
PROMPT_VERSION = "creative-analysis-two-pass/v1"

UNKNOWN = "unknown"
ANALYSIS_WARNING = (
    "Estimated creative analysis from sampled media. Do not treat model-generated people, brands, gear, songs, or causal claims as verified fact."
)


def build_creative_tab_payload(memory: Dict[str, Any]) -> Dict[str, Any]:
    source = _dict(memory.get("source"))
    acquisition = _dict(source.get("acquisition"))
    verdict = _dict(memory.get("creativeVerdict"))
    hook = _dict(verdict.get("hook"))
    audio = _dict(memory.get("audioIntelligence"))
    dna = _dict(memory.get("creativeDNA"))
    cta = _dict(dna.get("cta"))

    media_kind = _media_kind(source.get("mediaKind"))
    duration = _number(acquisition.get("durationSec"), _number(source.get("durationSec"), 0))
    status = _analysis_status(memory, acquisition)
    warnings = _warnings(memory)

    return {
        "postKey": post_key_from_source(source),
        "source": {
            "platform": _string(acquisition.get("platform"), UNKNOWN),
            "sourceUrl": acquisition.get("sourceUrl") or acquisition.get("webpageUrl") or source.get("file"),
            "mediaKind": media_kind,
            "durationSec": duration,
            "acquisitionStatus": _acquisition_status(acquisition.get("status")),
            "mediaDeletedAt": acquisition.get("mediaDeletedAt"),
        },
        "status": {
            "analysisStatus": status,
            "isEstimate": True,
            "modelId": _string(source.get("modelId"), UNKNOWN),
            "analyzedAt": _string(source.get("analyzedAt"), UNKNOWN),
            "schemaVersion": SCHEMA_VERSION,
            "promptVersion": PROMPT_VERSION,
        },
        "hero": {
            "format": _creative_format(verdict.get("format")),
            "repeatability": _enum(verdict.get("repeatability"), ["high", "medium", "low"], UNKNOWN),
            "hookStrength": _enum(hook.get("assessment"), ["strong", "medium", "weak"], UNKNOWN),
            "hookClearAtSec": _number(hook.get("clearAtSec"), None),
            "energy": _enum(audio.get("energy"), ["high", "medium", "low"], UNKNOWN),
            "speechDetected": _bool(audio.get("speechDetected")),
            "musicDetected": _bool(audio.get("musicDetected")),
            "ctaPresent": _bool(cta.get("present")),
        },
        "creativeVerdict": {
            "summary": _string(verdict.get("summary"), UNKNOWN),
            "fanTriggerHypothesis": _string(verdict.get("fanTriggerHypothesis"), UNKNOWN),
        },
        "momentMap": _moment_map(memory.get("momentMap")),
        "audioPanel": {
            "energy": _enum(audio.get("energy"), ["high", "medium", "low"], UNKNOWN),
            "speechDetected": _bool(audio.get("speechDetected")),
            "musicDetected": _bool(audio.get("musicDetected")),
            "transcriptSummary": _string(audio.get("transcriptSummary"), UNKNOWN),
            "payoffMomentSec": _number(audio.get("payoffMomentSec"), None),
            "issues": _strings(audio.get("issues")),
        },
        "suggestedTags": {
            "formatTags": _strings(dna.get("formatTags")),
            "subjects": _strings(dna.get("subjects")),
            "visualStyle": _strings(dna.get("visualStyle")),
            "onScreenText": _strings(dna.get("onScreenText")),
        },
        "nextMoves": _next_moves(memory.get("nextCreativeMoves")),
        "warnings": warnings,
    }


def build_failed_creative_tab_payload(
    acquisition: Dict[str, Any],
    *,
    source_url: Optional[str],
    model_id: str,
    analyzed_at: str,
    analysis_status: str = "failed",
    media_kind: str = UNKNOWN,
) -> Dict[str, Any]:
    acquisition_status = _acquisition_status(acquisition.get("status"))
    error = acquisition.get("error")
    warnings = [ANALYSIS_WARNING]
    if error:
        warnings.append(f"Acquisition/analysis did not complete: {error}")
    return {
        "postKey": post_key_from_acquisition(acquisition, source_url),
        "source": {
            "platform": _string(acquisition.get("platform"), UNKNOWN),
            "sourceUrl": acquisition.get("sourceUrl") or acquisition.get("webpageUrl") or source_url,
            "mediaKind": _enum(media_kind, ["video", "slideshow", "photo", UNKNOWN], UNKNOWN),
            "durationSec": _number(acquisition.get("durationSec"), 0),
            "acquisitionStatus": acquisition_status,
            "mediaDeletedAt": acquisition.get("mediaDeletedAt"),
        },
        "status": {
            "analysisStatus": _enum(analysis_status, ["complete", "failed", "skipped"], "failed"),
            "isEstimate": True,
            "modelId": model_id or UNKNOWN,
            "analyzedAt": analyzed_at or UNKNOWN,
            "schemaVersion": SCHEMA_VERSION,
            "promptVersion": PROMPT_VERSION,
        },
        "hero": {
            "format": UNKNOWN,
            "repeatability": UNKNOWN,
            "hookStrength": UNKNOWN,
            "hookClearAtSec": None,
            "energy": UNKNOWN,
            "speechDetected": False,
            "musicDetected": False,
            "ctaPresent": False,
        },
        "creativeVerdict": {
            "summary": UNKNOWN,
            "fanTriggerHypothesis": UNKNOWN,
        },
        "momentMap": [],
        "audioPanel": {
            "energy": UNKNOWN,
            "speechDetected": False,
            "musicDetected": False,
            "transcriptSummary": UNKNOWN,
            "payoffMomentSec": None,
            "issues": [str(error)] if error else [],
        },
        "suggestedTags": {
            "formatTags": [],
            "subjects": [],
            "visualStyle": [],
            "onScreenText": [],
        },
        "nextMoves": [],
        "warnings": warnings,
    }


def write_creative_tab_payload(path: Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def post_key_from_source(source: Dict[str, Any]) -> str:
    acquisition = _dict(source.get("acquisition"))
    return post_key_from_acquisition(acquisition, source.get("file"))


def post_key_from_acquisition(acquisition: Dict[str, Any], fallback_url: Optional[str]) -> str:
    platform = acquisition.get("platform")
    external_id = acquisition.get("externalId")
    if platform and external_id:
        return slugify(f"{platform}-{external_id}")
    source_url = acquisition.get("sourceUrl") or acquisition.get("webpageUrl") or fallback_url
    if source_url:
        return slugify(str(source_url))[:140]
    title = acquisition.get("title")
    if title:
        return slugify(str(title))[:140]
    return "unknown-post"


def slugify(value: str) -> str:
    clean = re.sub(r"^https?://", "", value.strip(), flags=re.I)
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", clean).strip("-._")
    return slug or "unknown-post"


def _analysis_status(memory: Dict[str, Any], acquisition: Dict[str, Any]) -> str:
    if _acquisition_status(acquisition.get("status")) in {"failed", "skipped"}:
        return "failed" if acquisition.get("status") == "failed" else "skipped"
    if memory.get("creativeVerdict") and memory.get("momentMap") is not None:
        return "complete"
    return "failed"


def _warnings(memory: Dict[str, Any]) -> List[str]:
    warnings = [ANALYSIS_WARNING]
    audio = _dict(memory.get("audioIntelligence"))
    song = _dict(audio.get("songRecognition"))
    if song.get("status") in {None, "not_attempted"}:
        warnings.append("Song recognition was not verified by an external fingerprinting provider.")
    if _string(audio.get("transcriptSummary"), UNKNOWN) != UNKNOWN:
        warnings.append("Transcript summary is model-written from speech evidence and should be treated as an estimate.")
    product = _dict(memory.get("productUsefulness"))
    for value in _strings(product.get("whatHallucinatedOrNeedsVerification")):
        warnings.append(value)
    return _dedupe(warnings)


def _moment_map(value: Any) -> List[Dict[str, Any]]:
    moments = value if isinstance(value, list) else []
    out: List[Dict[str, Any]] = []
    for item in moments:
        moment = _dict(item)
        out.append(
            {
                "startSec": _number(moment.get("startSec"), 0),
                "endSec": _number(moment.get("endSec"), 0),
                "title": _string(moment.get("title"), UNKNOWN),
                "visuals": _string(moment.get("visuals"), UNKNOWN),
                "audio": _string(moment.get("audio"), UNKNOWN),
                "creativeImportance": _string(moment.get("creativeImportance"), UNKNOWN),
                "confidence": _enum(moment.get("confidence"), ["high", "medium", "low"], "low"),
            }
        )
    return out


def _next_moves(value: Any) -> List[Dict[str, Any]]:
    moves = value if isinstance(value, list) else []
    out: List[Dict[str, Any]] = []
    for item in moves:
        move = _dict(item)
        action = _string(move.get("action"), "")
        why = _string(move.get("why"), "")
        if not action and not why:
            continue
        out.append(
            {
                "priority": _enum(move.get("priority"), ["high", "medium", "low"], "medium"),
                "action": action or UNKNOWN,
                "why": why or UNKNOWN,
            }
        )
    return out


def _media_kind(value: Any) -> str:
    if isinstance(value, dict):
        return _enum(value.get("kind"), ["video", "slideshow", "photo", UNKNOWN], UNKNOWN)
    return _enum(value, ["video", "slideshow", "photo", UNKNOWN], UNKNOWN)


def _creative_format(value: Any) -> str:
    return _enum(
        value,
        ["gear tour", "performance clip", "behind the scenes", "studio walkthrough", "vlog", "meme", "other"],
        UNKNOWN,
    )


def _acquisition_status(value: Any) -> str:
    return _enum(value, ["downloaded", "failed", "local_file", "skipped"], "failed")


def _dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _strings(value: Any) -> List[str]:
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if isinstance(value, str) and value.strip():
        return [value.strip()]
    return []


def _string(value: Any, fallback: str) -> str:
    if value is None:
        return fallback
    text = str(value).strip()
    return text or fallback


def _bool(value: Any) -> bool:
    return bool(value) if isinstance(value, bool) else False


def _number(value: Any, fallback: Optional[float]) -> Optional[float]:
    try:
        if value is None:
            return fallback
        return round(float(value), 3)
    except (TypeError, ValueError):
        return fallback


def _enum(value: Any, allowed: List[str], fallback: str) -> str:
    if isinstance(value, str):
        normalized = value.strip().lower()
        for option in allowed:
            if normalized == option:
                return option
    return fallback


def _dedupe(values: List[str]) -> List[str]:
    seen = set()
    out: List[str] = []
    for value in values:
        if value not in seen:
            out.append(value)
            seen.add(value)
    return out
