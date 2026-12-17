from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


FINAL_SCHEMA_PATH = Path(__file__).resolve().parents[2] / "schema" / "creative-memory.schema.json"


CREATIVE_MEMORY_SCHEMA: Dict[str, Any] = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "type": "object",
    "required": [
        "creativeVerdict",
        "momentMap",
        "creativeDNA",
        "audioIntelligence",
        "productUsefulness",
        "nextCreativeMoves",
    ],
    "additionalProperties": True,
    "properties": {
        "creativeVerdict": {
            "type": "object",
            "required": ["summary", "format", "hook", "fanTriggerHypothesis", "repeatability"],
            "properties": {
                "summary": {"type": "string", "minLength": 8},
                "format": {
                    "type": "string",
                    "enum": ["gear tour", "performance clip", "behind the scenes", "studio walkthrough", "vlog", "meme", "other"],
                },
                "hook": {
                    "type": "object",
                    "required": ["startsAtSec", "clearAtSec", "assessment", "reason"],
                    "properties": {
                        "startsAtSec": {"type": "number", "minimum": 0},
                        "clearAtSec": {"type": "number", "minimum": 0},
                        "assessment": {"type": "string", "enum": ["strong", "medium", "weak"]},
                        "reason": {"type": "string", "minLength": 4},
                    },
                },
                "fanTriggerHypothesis": {"type": "string", "minLength": 4},
                "repeatability": {"type": "string", "enum": ["high", "medium", "low"]},
            },
        },
        "momentMap": {
            "type": "array",
            "minItems": 1,
            "items": {
                "type": "object",
                "required": ["startSec", "endSec", "title", "visuals", "audio", "creativeImportance", "confidence"],
                "properties": {
                    "startSec": {"type": "number", "minimum": 0},
                    "endSec": {"type": "number", "minimum": 0},
                    "title": {"type": "string", "minLength": 2},
                    "visuals": {"type": "string", "minLength": 2},
                    "audio": {"type": "string"},
                    "creativeImportance": {"type": "string", "minLength": 2},
                    "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                },
            },
        },
        "creativeDNA": {
            "type": "object",
            "required": ["subjects", "formatTags", "visualStyle", "setting", "cameraAndEdit", "onScreenText", "cta"],
            "properties": {
                "subjects": {"type": "array", "items": {"type": "string"}},
                "formatTags": {"type": "array", "items": {"type": "string"}},
                "visualStyle": {"type": "array", "items": {"type": "string"}},
                "setting": {"type": "array", "items": {"type": "string"}},
                "cameraAndEdit": {"type": "array", "items": {"type": "string"}},
                "onScreenText": {"type": "array", "items": {"type": "string"}},
                "cta": {
                    "type": "object",
                    "required": ["present", "description"],
                    "properties": {
                        "present": {"type": "boolean"},
                        "description": {"type": "string"},
                    },
                },
            },
        },
        "audioIntelligence": {
            "type": "object",
            "required": ["speechDetected", "transcriptSummary", "musicDetected", "energy", "issues", "songRecognition"],
            "properties": {
                "speechDetected": {"type": "boolean"},
                "transcriptSummary": {"type": "string"},
                "musicDetected": {"type": "boolean"},
                "energy": {"type": "string", "enum": ["low", "medium", "high"]},
                "payoffMomentSec": {"type": ["number", "null"]},
                "issues": {"type": "array", "items": {"type": "string"}},
                "songRecognition": {
                    "type": "object",
                    "required": ["status"],
                    "properties": {
                        "status": {"type": "string", "enum": ["not_attempted", "recognized", "no_match"]},
                        "provider": {"type": ["string", "null"]},
                        "title": {"type": ["string", "null"]},
                        "artist": {"type": ["string", "null"]},
                        "confidence": {"type": ["number", "null"]},
                    },
                },
            },
        },
        "productUsefulness": {
            "type": "object",
            "required": ["whatWasReliable", "whatWasVague", "whatHallucinatedOrNeedsVerification", "recommendedAppFeatures"],
            "properties": {
                "whatWasReliable": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 4}},
                "whatWasVague": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 4}},
                "whatHallucinatedOrNeedsVerification": {"type": "array", "items": {"type": "string"}},
                "recommendedAppFeatures": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 4}},
            },
        },
        "nextCreativeMoves": {
            "type": "array",
            "minItems": 1,
            "items": {
                "type": "object",
                "required": ["priority", "action", "why"],
                "properties": {
                    "priority": {"type": "string", "enum": ["high", "medium", "low"]},
                    "action": {"type": "string", "minLength": 4},
                    "why": {"type": "string", "minLength": 4},
                },
            },
        },
    },
}


@dataclass
class ValidationResult:
    ok: bool
    errors: List[str] = field(default_factory=list)

    def summary(self) -> str:
        if self.ok:
            return "valid"
        return "\n".join(f"- {err}" for err in self.errors[:20])


def extract_json_object(text: str) -> Optional[Dict[str, Any]]:
    if not text:
        return None
    clean = text.strip()
    if clean.startswith("```"):
        clean = re.sub(r"^```(?:json)?\s*", "", clean)
        clean = re.sub(r"\s*```$", "", clean)
    try:
        value = json.loads(clean)
        if isinstance(value, dict):
            return value
    except json.JSONDecodeError:
        pass
    start = clean.find("{")
    if start < 0:
        return None
    depth = 0
    for idx in range(start, len(clean)):
        ch = clean[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                candidate = clean[start : idx + 1]
                try:
                    value = json.loads(candidate)
                    if isinstance(value, dict):
                        return value
                except json.JSONDecodeError:
                    return None
    return None


def validate_creative_memory(payload: Any) -> ValidationResult:
    try:
        import jsonschema
    except ImportError:
        return _fallback_validate(payload)

    validator_cls = jsonschema.Draft7Validator
    validator = validator_cls(CREATIVE_MEMORY_SCHEMA)
    errors: List[str] = []
    for error in sorted(validator.iter_errors(payload), key=lambda e: list(e.absolute_path)):
        path = ".".join(str(part) for part in error.absolute_path) or "<root>"
        errors.append(f"{path}: {error.message}")
    return ValidationResult(ok=not errors, errors=errors)


def _fallback_validate(payload: Any) -> ValidationResult:
    """Minimal structural validator for environments without jsonschema installed."""
    errors: List[str] = []
    if not isinstance(payload, dict):
        return ValidationResult(ok=False, errors=["<root>: payload must be a JSON object"])
    for key in CREATIVE_MEMORY_SCHEMA["required"]:
        if key not in payload:
            errors.append(f"<root>: missing required key '{key}'")
    verdict = payload.get("creativeVerdict") or {}
    if not isinstance(verdict, dict):
        errors.append("creativeVerdict: must be an object")
    else:
        for sub in ["summary", "format", "hook", "fanTriggerHypothesis", "repeatability"]:
            if sub not in verdict:
                errors.append(f"creativeVerdict.{sub}: missing")
    moments = payload.get("momentMap")
    if not isinstance(moments, list) or not moments:
        errors.append("momentMap: must be a non-empty array")
    return ValidationResult(ok=not errors, errors=errors)


def build_repair_prompt(previous_json_text: str, errors: List[str]) -> str:
    bullet_errors = "\n".join(f"- {err}" for err in errors[:20])
    return (
        "Your previous JSON failed schema validation. Fix every error below and return ONLY the corrected JSON. "
        "Keep the fields you already produced; add or correct only what is required. Do not add new top-level keys.\n\n"
        f"Validation errors:\n{bullet_errors}\n\n"
        f"Previous JSON:\n{previous_json_text}"
    )


def parse_and_validate(text: str) -> Tuple[Optional[Dict[str, Any]], ValidationResult]:
    payload = extract_json_object(text)
    if payload is None:
        return None, ValidationResult(ok=False, errors=["<root>: model output did not contain a JSON object"])
    return payload, validate_creative_memory(payload)


_NEXT_MOVE_ACTION_ALIASES = ("action", "move", "suggestion", "text", "recommendation", "idea")
_NEXT_MOVE_WHY_ALIASES = ("why", "reason", "rationale", "justification")
_NEXT_MOVE_PRIORITY_ALIASES = ("priority", "importance", "weight")
_DEFAULT_MOVE_WHY = "Suggested by model as a next creative move."
_CONFIDENCE_STRING_MAP = {"low": 0.35, "medium": 0.65, "high": 0.85}
_BOOL_TRUE_PREFIXES = ("yes", "true", "detected", "present", "audible", "likely")
_BOOL_FALSE_PREFIXES = ("no", "false", "not detected", "not_detected", "none", "absent", "undetected", "silent")


@dataclass
class RepairReport:
    """Summary of what the hard-contract repair pass did to a payload.

    Surfaced into telemetry so the caller can see which coercions fired on a real payload.
    """

    changes: List[str] = field(default_factory=list)
    issues: List[str] = field(default_factory=list)

    def add(self, msg: str) -> None:
        self.changes.append(msg)

    def warn(self, msg: str) -> None:
        self.issues.append(msg)

    def as_dict(self) -> Dict[str, Any]:
        return {"changes": list(self.changes), "issues": list(self.issues)}


def _coerce_boolish(value: Any, report: RepairReport, field_path: str) -> Optional[bool]:
    """Coerce booleans, yes/no-style strings, and common english phrases into bool.

    Returns None if the value is ambiguous — caller decides the safe default.
    """
    if isinstance(value, bool):
        return value
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        text = value.strip().lower()
        if not text:
            return None
        for prefix in _BOOL_TRUE_PREFIXES:
            if text == prefix or text.startswith(prefix + " ") or text.startswith(prefix + ","):
                return True
        for prefix in _BOOL_FALSE_PREFIXES:
            if text == prefix or text.startswith(prefix + " ") or text.startswith(prefix + ","):
                return False
        report.warn(f"{field_path}: non-boolean string {value!r} coerced to false")
        return False
    report.warn(f"{field_path}: non-boolean value {value!r} coerced to false")
    return False


def _repair_next_creative_moves(payload: Dict[str, Any], report: RepairReport) -> None:
    """Convert string items, synonym keys, and dead entries into schema-valid move objects."""
    raw = payload.get("nextCreativeMoves")
    if not isinstance(raw, list):
        if raw:
            report.warn("nextCreativeMoves: value was not an array; replaced with empty list")
        payload["nextCreativeMoves"] = []
        return

    repaired: List[Dict[str, Any]] = []
    for idx, item in enumerate(raw):
        if isinstance(item, str):
            action = item.strip()
            if not action:
                report.add(f"nextCreativeMoves[{idx}]: dropped empty string entry")
                continue
            report.add(f"nextCreativeMoves[{idx}]: coerced string item to object")
            repaired.append({"priority": "medium", "action": action, "why": _DEFAULT_MOVE_WHY})
            continue
        if not isinstance(item, dict):
            report.warn(f"nextCreativeMoves[{idx}]: dropped unsupported item of type {type(item).__name__}")
            continue
        action_value: Optional[str] = None
        for alias in _NEXT_MOVE_ACTION_ALIASES:
            candidate = item.get(alias)
            if isinstance(candidate, str) and candidate.strip():
                action_value = candidate.strip()
                if alias != "action":
                    report.add(f"nextCreativeMoves[{idx}]: moved '{alias}' -> 'action'")
                break
        if not action_value:
            report.add(f"nextCreativeMoves[{idx}]: dropped entry with no usable action text")
            continue
        why_value: Optional[str] = None
        for alias in _NEXT_MOVE_WHY_ALIASES:
            candidate = item.get(alias)
            if isinstance(candidate, str) and candidate.strip():
                why_value = candidate.strip()
                if alias != "why":
                    report.add(f"nextCreativeMoves[{idx}]: moved '{alias}' -> 'why'")
                break
        if not why_value:
            why_value = _DEFAULT_MOVE_WHY
            report.add(f"nextCreativeMoves[{idx}]: filled missing 'why' with default")
        priority_value: Optional[str] = None
        for alias in _NEXT_MOVE_PRIORITY_ALIASES:
            candidate = item.get(alias)
            if isinstance(candidate, str) and candidate.strip():
                priority_value = candidate.strip().lower()
                break
            if isinstance(candidate, (int, float)):
                priority_value = "high" if candidate >= 0.75 else ("low" if candidate <= 0.25 else "medium")
                break
        if priority_value not in {"high", "medium", "low"}:
            priority_value = "medium"
        repaired.append({"priority": priority_value, "action": action_value, "why": why_value})
    payload["nextCreativeMoves"] = repaired


def _repair_song_recognition(payload: Dict[str, Any], report: RepairReport) -> None:
    """Normalize confidence string enums and strip invented fields when status is not 'recognized'."""
    audio = payload.setdefault("audioIntelligence", {})
    song = audio.setdefault("songRecognition", {})
    if not isinstance(song, dict):
        song = {}
        audio["songRecognition"] = song

    raw_status = song.get("status")
    if isinstance(raw_status, str):
        normalized = raw_status.strip().lower().replace(" ", "_").replace("-", "_")
        if normalized in {"not_attempted", "recognized", "no_match"}:
            if normalized != raw_status:
                report.add(f"songRecognition.status: normalized {raw_status!r} -> {normalized!r}")
            song["status"] = normalized
        else:
            report.warn(f"songRecognition.status: unknown value {raw_status!r}; reset to 'not_attempted'")
            song["status"] = "not_attempted"
    elif raw_status is None:
        song["status"] = "not_attempted"
    else:
        report.warn(f"songRecognition.status: non-string value {raw_status!r}; reset to 'not_attempted'")
        song["status"] = "not_attempted"

    status = song["status"]
    confidence = song.get("confidence")
    if isinstance(confidence, bool):
        confidence = None
    if isinstance(confidence, str):
        text = confidence.strip().lower()
        if text in _CONFIDENCE_STRING_MAP:
            new_value = _CONFIDENCE_STRING_MAP[text]
            report.add(f"songRecognition.confidence: mapped {confidence!r} -> {new_value}")
            confidence = new_value
        else:
            report.warn(f"songRecognition.confidence: non-numeric string {confidence!r}; set to null")
            confidence = None
    elif isinstance(confidence, (int, float)):
        try:
            confidence = float(confidence)
        except (TypeError, ValueError):
            confidence = None
    elif confidence is not None:
        report.warn(f"songRecognition.confidence: unsupported type {type(confidence).__name__}; set to null")
        confidence = None

    if status in {"not_attempted", "no_match"}:
        if confidence is not None:
            report.add(f"songRecognition.confidence: cleared to null because status={status}")
            confidence = None
        if song.get("title") not in (None,) and status == "not_attempted":
            report.add("songRecognition.title: cleared because status=not_attempted")
            song["title"] = None
        if song.get("artist") not in (None,) and status == "not_attempted":
            report.add("songRecognition.artist: cleared because status=not_attempted")
            song["artist"] = None
    song["confidence"] = confidence

    for key in ("provider", "title", "artist"):
        if key in song and not (song[key] is None or isinstance(song[key], str)):
            report.warn(f"songRecognition.{key}: coerced non-string {song[key]!r} to null")
            song[key] = None


def _repair_audio_booleans(payload: Dict[str, Any], report: RepairReport) -> None:
    audio = payload.setdefault("audioIntelligence", {})
    for field_name in ("speechDetected", "musicDetected"):
        value = audio.get(field_name)
        coerced = _coerce_boolish(value, report, f"audioIntelligence.{field_name}")
        if coerced is None:
            coerced = False
        if not isinstance(value, bool) or value != coerced:
            if not isinstance(value, bool):
                report.add(f"audioIntelligence.{field_name}: coerced {value!r} -> {coerced}")
        audio[field_name] = bool(coerced)


def _repair_product_usefulness_arrays(payload: Dict[str, Any], report: RepairReport) -> None:
    usefulness = payload.setdefault("productUsefulness", {})
    if not isinstance(usefulness, dict):
        report.warn("productUsefulness: replaced non-object value with empty object")
        usefulness = {}
        payload["productUsefulness"] = usefulness
    for key in ("whatWasReliable", "whatWasVague", "whatHallucinatedOrNeedsVerification", "recommendedAppFeatures"):
        raw = usefulness.get(key)
        if raw is None:
            usefulness[key] = []
            continue
        if isinstance(raw, list):
            normalized: List[str] = []
            for idx, entry in enumerate(raw):
                if isinstance(entry, str):
                    text = entry.strip()
                    if text:
                        normalized.append(text)
                elif isinstance(entry, dict):
                    text = entry.get("text") or entry.get("note") or entry.get("value")
                    if isinstance(text, str) and text.strip():
                        normalized.append(text.strip())
                        report.add(f"productUsefulness.{key}[{idx}]: flattened dict entry to string")
                    else:
                        report.warn(f"productUsefulness.{key}[{idx}]: dropped dict entry without usable text")
                else:
                    report.warn(
                        f"productUsefulness.{key}[{idx}]: dropped non-string entry of type {type(entry).__name__}"
                    )
            usefulness[key] = normalized
        elif isinstance(raw, str):
            trimmed = raw.strip()
            report.add(f"productUsefulness.{key}: wrapped string value in single-item array")
            usefulness[key] = [trimmed] if trimmed else []
        else:
            report.warn(f"productUsefulness.{key}: dropped non-array value {raw!r}")
            usefulness[key] = []


def hard_repair_creative_memory(payload: Dict[str, Any]) -> RepairReport:
    """Post-model hard contract repair. Mutates payload in place. Returns a RepairReport.

    Runs BEFORE final schema validation. Handles the concrete failure modes observed on
    real Ollama gemma4:e4b runs (string nextCreativeMoves items, missing why, confidence
    enum strings, boolean-as-string audio fields, productUsefulness array shape drift).

    Safe to call repeatedly: operates only on the fields documented above and is idempotent.
    """
    report = RepairReport()
    if not isinstance(payload, dict):
        report.warn("<root>: payload is not a dict; cannot repair")
        return report
    _repair_next_creative_moves(payload, report)
    _repair_song_recognition(payload, report)
    _repair_audio_booleans(payload, report)
    _repair_product_usefulness_arrays(payload, report)
    return report


_FINAL_SCHEMA_CACHE: Optional[Dict[str, Any]] = None


def _load_final_schema() -> Optional[Dict[str, Any]]:
    global _FINAL_SCHEMA_CACHE
    if _FINAL_SCHEMA_CACHE is not None:
        return _FINAL_SCHEMA_CACHE
    if not FINAL_SCHEMA_PATH.exists():
        return None
    try:
        _FINAL_SCHEMA_CACHE = json.loads(FINAL_SCHEMA_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return None
    return _FINAL_SCHEMA_CACHE


def validate_final_creative_memory(payload: Any) -> ValidationResult:
    """Validate the full normalized payload (includes `source`) against the on-disk JSON Schema.

    This is stricter than `validate_creative_memory`, which only validates the model-generated
    fragment during fusion repair. This is the contract the lab ships to Fanmetrics.
    """
    schema = _load_final_schema()
    if schema is None:
        return ValidationResult(ok=False, errors=[f"<root>: could not load final schema at {FINAL_SCHEMA_PATH}"])
    try:
        import jsonschema
    except ImportError:
        return _fallback_validate_final(payload)

    validator_cls = jsonschema.Draft7Validator
    validator = validator_cls(schema)
    errors: List[str] = []
    for error in sorted(validator.iter_errors(payload), key=lambda e: list(e.absolute_path)):
        path = ".".join(str(part) for part in error.absolute_path) or "<root>"
        errors.append(f"{path}: {error.message}")
    return ValidationResult(ok=not errors, errors=errors)


def _fallback_validate_final(payload: Any) -> ValidationResult:
    """Minimal validator for environments without jsonschema installed."""
    errors: List[str] = []
    if not isinstance(payload, dict):
        return ValidationResult(ok=False, errors=["<root>: payload must be a JSON object"])
    required_top = ["source", "creativeVerdict", "momentMap", "creativeDNA", "audioIntelligence", "productUsefulness", "nextCreativeMoves"]
    for key in required_top:
        if key not in payload:
            errors.append(f"<root>: missing required key '{key}'")
    source = payload.get("source") or {}
    if not isinstance(source, dict):
        errors.append("source: must be an object")
    else:
        for sub in ["file", "durationSec", "analyzedAt", "modelId", "frameCount", "audioIncluded", "mediaKind", "acquisition"]:
            if sub not in source:
                errors.append(f"source.{sub}: missing")
        media_kind = source.get("mediaKind") or {}
        if isinstance(media_kind, dict) and media_kind.get("kind") not in {"video", "slideshow", "photo"}:
            errors.append("source.mediaKind.kind: must be one of video|slideshow|photo")
        acquisition = source.get("acquisition") or {}
        if isinstance(acquisition, dict):
            allowed_status = {"downloaded", "failed", "skipped", "local_file"}
            status = acquisition.get("status")
            if status is not None and status not in allowed_status:
                errors.append(f"source.acquisition.status: '{status}' not in {sorted(allowed_status)}")
    return ValidationResult(ok=not errors, errors=errors)
