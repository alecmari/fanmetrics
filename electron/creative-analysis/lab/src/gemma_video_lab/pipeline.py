from __future__ import annotations

import base64
import json
import sys
import textwrap
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .frame_cache import FRAME_PROMPT_VERSION_DEFAULT, FrameCache, FrameCacheTelemetry
from .schema_validator import (
    ValidationResult,
    build_repair_prompt,
    parse_and_validate,
    validate_creative_memory,
)


DEFAULT_SEED = 42
FRAME_PROMPT_VERSION = FRAME_PROMPT_VERSION_DEFAULT
BATCH_FRAME_PROMPT_VERSION = "frame-evidence-batch/v1"


@dataclass
class ModelCallLog:
    stage: str
    request_bytes: int
    response_bytes: int
    duration_ms: Optional[int] = None
    attempt: int = 1
    ok: bool = True
    error: Optional[str] = None


@dataclass
class ModelBackend:
    provider: str  # "ollama" | "google-genai" | "mock"
    vision_model: str
    fusion_model: Optional[str] = None
    ollama_url: str = "http://localhost:11434"
    temperature: float = 0.0
    seed: int = DEFAULT_SEED
    num_ctx: int = 0
    timeout_sec: int = 300

    def fusion_model_id(self) -> str:
        return self.fusion_model or self.vision_model


@dataclass
class FrameEvidence:
    label: str
    strategy: Optional[str]
    time_sec: Optional[float]
    description: str
    on_screen_text: List[str] = field(default_factory=list)
    subjects: List[str] = field(default_factory=list)
    setting: List[str] = field(default_factory=list)
    camera_edit: List[str] = field(default_factory=list)
    uncertainty: List[str] = field(default_factory=list)
    raw_json: Optional[Dict[str, Any]] = None

    def as_dict(self) -> Dict[str, Any]:
        return {
            "label": self.label,
            "strategy": self.strategy,
            "timeSec": self.time_sec,
            "description": self.description,
            "onScreenText": self.on_screen_text,
            "subjects": self.subjects,
            "setting": self.setting,
            "cameraEdit": self.camera_edit,
            "uncertainty": self.uncertainty,
        }


@dataclass
class PipelineTelemetry:
    attempts_vision: int = 0
    attempts_fusion: int = 0
    schema_repair_attempts: int = 0
    validation_ok: bool = False
    validation_errors: List[str] = field(default_factory=list)
    calls: List[ModelCallLog] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)
    pipeline_mode: str = "two-pass"
    batch_vision_calls: int = 0
    fusion_calls: int = 0
    vision_cache_hits: int = 0
    vision_cache_misses: int = 0
    vision_calls_actually_made: int = 0
    seconds_saved_estimate: float = 0.0
    fusion_profile: str = "full"

    def as_dict(self) -> Dict[str, Any]:
        return {
            "pipelineMode": self.pipeline_mode,
            "fusionProfile": self.fusion_profile,
            "attemptsVision": self.attempts_vision,
            "attemptsFusion": self.attempts_fusion,
            "batchVisionCalls": self.batch_vision_calls,
            "fusionCalls": self.fusion_calls,
            "schemaRepairAttempts": self.schema_repair_attempts,
            "validationOk": self.validation_ok,
            "validationErrors": list(self.validation_errors),
            "visionCacheHits": self.vision_cache_hits,
            "visionCacheMisses": self.vision_cache_misses,
            "visionCallsActuallyMade": self.vision_calls_actually_made,
            "secondsSavedEstimate": round(self.seconds_saved_estimate, 3),
            "calls": [c.__dict__ for c in self.calls],
            "notes": list(self.notes),
        }


FRAME_PROMPT_BODY = textwrap.dedent(
    """
    You are inspecting ONE still frame from a short social video. Describe ONLY what is literally visible.
    Rules:
    - Do NOT guess brands, songs, specific people, exact product models, exact locations, or exact gear names.
    - If you see text overlay, transcribe it EXACTLY. If unreadable, say "unreadable".
    - Use "unknown" when unsure.
    - Do NOT describe audio. This is a still frame.
    - Do NOT speculate about what happens before or after this frame.
    - Return ONLY JSON matching the shape below. No markdown. No extra keys.

    Required output shape:
    """
).strip()


FRAME_OUTPUT_SHAPE = {
    "description": "1-3 sentence neutral description of what is literally visible",
    "onScreenText": ["exact overlay/caption text 1 or 'unreadable'"],
    "subjects": ["person at piano", "dog"],
    "setting": ["indoor studio", "street"],
    "cameraEdit": ["handheld", "static", "cut"],
    "uncertainty": ["things you are not sure about"],
}


def build_frame_prompt(label: str, time_sec: Optional[float]) -> str:
    return (
        FRAME_PROMPT_BODY
        + "\n"
        + json.dumps(FRAME_OUTPUT_SHAPE, indent=2)
        + f"\n\nFrame label: {label}\nApproximate time in video (seconds): {time_sec}"
    )


FUSION_PROMPT_HEADER = textwrap.dedent(
    """
    You are the fusion stage of a creative-intelligence pipeline for short social videos.
    You DO NOT see the original frames. You receive:
      (a) Per-frame evidence produced by a vision model (one JSON per frame in order),
      (b) Audio evidence: speech transcript (if any) and deterministic acoustic features,
      (c) Acquisition + creator/account context.

    Your job: produce a single JSON "creative memory" for this post. Be strict about evidence.
    Non-negotiable rules:
    - Only state facts that are supported by the provided evidence. Use "unknown" or "unclear" otherwise.
    - Do NOT invent exact song titles, brands, specific people, exact objects, or exact product/gear models.
    - Do NOT identify a specific person from appearance alone. You may reference creator/account context only as context.
    - Do NOT describe audio content beyond what the transcript and acoustic features support.
    - Return ONLY JSON. No markdown fences. No commentary.
    - Do NOT add top-level keys beyond: creativeVerdict, momentMap, creativeDNA, audioIntelligence, productUsefulness, nextCreativeMoves.
    - Adapt to mediaKind in the context block:
        * kind=="photo": this is a SINGLE still image. momentMap must contain exactly one entry spanning the full image. Do NOT describe motion, cuts, camera moves, or audio content. Set musicDetected=false and speechDetected=false unless transcript is provided.
        * kind=="slideshow": this is a sequence of still images (photo carousel), NOT a video. Each moment is a slide change, not a shot change. Do NOT invent camera motion. Audio is typically a single background track — describe only what transcript/acoustic evidence supports.
        * kind=="video": normal video analysis.
    - Every string must be non-empty where required. Use "unknown" instead of empty strings.
    - productUsefulness arrays must each contain at least one concrete sentence.
    - nextCreativeMoves must contain at least one item with priority, action, why.
    - momentMap must contain at least one item with start/end seconds, title, visuals, audio, creativeImportance, confidence.
    - momentMap length rule (STRICT): target exactly 3 moments for videos <= 30 seconds (opening / development / closing), 4 moments for 30-60s, 5 moments for >60s. Only deviate when the video has clearly fewer distinct sections. Do NOT split a continuous single-shot performance into many narrow moments; prefer broader, structurally meaningful segments.
    - Enums (use the STRICT definitions below to pick one — do NOT pick based on vibes):
        creativeVerdict.format: gear tour | performance clip | behind the scenes | studio walkthrough | vlog | meme | other
        hook.assessment: "strong" ONLY if a specific, attention-grabbing element (bold on-screen text, unusual visual, explicit question, surprising subject) appears within the first 1.5 seconds. "weak" if the opening 1.5s is a static, neutral, or unrelated shot with no hook element. "medium" otherwise.
        repeatability: "high" ONLY if the post format is a clearly reusable template (text-overlay meme, challenge, performance loop, repeatable tutorial pattern). "low" if the content is a one-off event or unique narrative. "medium" for mixed / format-reusable but content-specific.
        momentMap[].confidence: "high" when the frame evidence explicitly supports the moment; "low" when inferred; "medium" otherwise.
        audioIntelligence.energy: copy the label from acoustic.energy_label in the audio evidence block if present. Only override when transcript strongly disagrees.
        songRecognition.status: copy from audio evidence; do NOT invent.
        nextCreativeMoves[].priority: high for highest-leverage move, low for nice-to-haves.
    - formatTags: pick 2-3 short lowercase tags from this canonical list only: meme, skit, comedy, humor, performance, studio, music, music showcase, gear tour, behind the scenes, vlog, tutorial, trend, challenge, product demo. Prefer the most specific tag first.
    - onScreenText: return ONE string per DISTINCT complete text overlay (merge line-wrapped fragments of the same overlay into a single string). If the same text appears across multiple frames, include it ONCE.

    Required output shape (the keys below MUST all appear):
    """
).strip()


FUSION_PROFILES = ("full", "creative-tab")


def required_shape_for_fusion_prompt(fusion_profile: str = "full") -> Dict[str, Any]:
    """Return the required JSON shape the model is asked to emit.

    - ``full`` (default): asks for every top-level key including productUsefulness.
    - ``creative-tab``: asks only for what the Fanmetrics Creative tab needs.
      productUsefulness is intentionally omitted — it is internal QA metadata and is
      generated deterministically after the model returns. Dropping it from the ask
      shortens the output the model has to synthesize, which reduces fusion latency.
    """
    shape: Dict[str, Any] = {
        "creativeVerdict": {
            "summary": "2-3 sentences grounded in evidence",
            "format": "one of the allowed values",
            "hook": {"startsAtSec": 0, "clearAtSec": 0, "assessment": "strong|medium|weak", "reason": "why"},
            "fanTriggerHypothesis": "what makes a fan re-watch or share",
            "repeatability": "high|medium|low",
        },
        "momentMap": [
            {
                "startSec": 0,
                "endSec": 1,
                "title": "short label",
                "visuals": "what is visually happening (from frame evidence)",
                "audio": "what is audible (from transcript/acoustic) or unknown",
                "creativeImportance": "why this matters to the post",
                "confidence": "high|medium|low",
            }
        ],
        "creativeDNA": {
            "subjects": [],
            "formatTags": [],
            "visualStyle": [],
            "setting": [],
            "cameraAndEdit": [],
            "onScreenText": [],
            "cta": {"present": False, "description": "unknown"},
        },
        "audioIntelligence": {
            "speechDetected": False,
            "transcriptSummary": "grounded in transcript; unknown if no transcript",
            "musicDetected": False,
            "energy": "low|medium|high",
            "payoffMomentSec": None,
            "issues": [],
            "songRecognition": {
                "status": "not_attempted|recognized|no_match",
                "provider": None,
                "title": None,
                "artist": None,
                "confidence": None,
            },
        },
        "nextCreativeMoves": [
            {"priority": "high|medium|low", "action": "specific move", "why": "why it helps"}
        ],
    }
    if fusion_profile == "creative-tab":
        return shape
    shape["productUsefulness"] = {
        "whatWasReliable": ["concrete observation"],
        "whatWasVague": ["concrete observation"],
        "whatHallucinatedOrNeedsVerification": [],
        "recommendedAppFeatures": ["concrete recommendation"],
    }
    return shape


def run_two_pass_pipeline(
    *,
    backend: ModelBackend,
    frames: List[Any],  # MediaAsset-like with .path, .label, .strategy, .start_sec, .mime_type
    speech_payload: Dict[str, Any],
    acoustic_features: Dict[str, Any],
    song_payload: Dict[str, Any],
    metadata_summary: Dict[str, Any],
    acquisition_summary: Dict[str, Any],
    creator_context: Dict[str, Any],
    source_file_value: str,
    audio_notes: Sequence[str],
    max_repair_attempts: int = 2,
    media_kind: Optional[Dict[str, Any]] = None,
    frame_cache: Optional[FrameCache] = None,
    post_key: Optional[str] = None,
    source_url: Optional[str] = None,
    fusion_profile: str = "full",
) -> Dict[str, Any]:
    """Run per-frame evidence extraction then schema-validated fusion. Returns the fusion payload
    with telemetry key '_pipelineTelemetry'."""
    telemetry = PipelineTelemetry(pipeline_mode="two-pass")

    frame_evidence: List[FrameEvidence] = []
    for frame in frames:
        evidence = extract_frame_evidence(
            backend=backend,
            frame=frame,
            telemetry=telemetry,
            frame_cache=frame_cache,
            post_key=post_key,
            source_url=source_url,
        )
        frame_evidence.append(evidence)

    fusion_prompt = build_fusion_prompt(
        frame_evidence=frame_evidence,
        speech_payload=speech_payload,
        acoustic_features=acoustic_features,
        song_payload=song_payload,
        metadata_summary=metadata_summary,
        acquisition_summary=acquisition_summary,
        creator_context=creator_context,
        source_file_value=source_file_value,
        audio_notes=list(audio_notes),
        media_kind=media_kind,
        fusion_profile=fusion_profile,
    )

    payload, validation = call_text_model_with_repair(
        backend=backend,
        prompt=fusion_prompt,
        stage="fusion",
        telemetry=telemetry,
        max_repair_attempts=max_repair_attempts,
    )
    telemetry.validation_ok = validation.ok
    telemetry.validation_errors = list(validation.errors)
    telemetry.fusion_calls = telemetry.attempts_fusion
    telemetry.fusion_profile = fusion_profile

    if payload is None:
        payload = {}
    payload["_pipelineTelemetry"] = telemetry.as_dict()
    payload["_frameEvidence"] = [ev.as_dict() for ev in frame_evidence]
    return payload


def run_batch_frame_evidence_pipeline(
    *,
    backend: ModelBackend,
    frames: List[Any],
    speech_payload: Dict[str, Any],
    acoustic_features: Dict[str, Any],
    song_payload: Dict[str, Any],
    metadata_summary: Dict[str, Any],
    acquisition_summary: Dict[str, Any],
    creator_context: Dict[str, Any],
    source_file_value: str,
    audio_notes: Sequence[str],
    max_repair_attempts: int = 2,
    media_kind: Optional[Dict[str, Any]] = None,
    frame_cache: Optional[FrameCache] = None,
    post_key: Optional[str] = None,
    source_url: Optional[str] = None,
    fusion_profile: str = "full",
) -> Dict[str, Any]:
    """Send all frames in one vision call, then one fusion call.

    Preserves the two-stage explainability (per-frame evidence survives in the payload) but
    collapses N serial vision calls into 1 batch call. Cached frames are skipped; if all frames
    are cached, no batch vision call is made at all.
    """
    telemetry = PipelineTelemetry(pipeline_mode="batch-frame-evidence")

    frame_evidence: List[FrameEvidence] = []
    to_call: List[Any] = []
    evidence_slots: Dict[str, Optional[FrameEvidence]] = {}
    for frame in frames:
        cached = _cache_lookup(
            frame_cache,
            frame=frame,
            model_id=backend.vision_model,
            prompt_version=BATCH_FRAME_PROMPT_VERSION,
            post_key=post_key,
            telemetry=telemetry,
        )
        if cached is not None:
            evidence_slots[frame.label] = _evidence_from_dict(frame, cached)
        else:
            evidence_slots[frame.label] = None
            to_call.append(frame)

    if to_call:
        prompt = build_batch_frame_prompt(to_call)
        text, call = call_vision_batch(backend=backend, prompt=prompt, frames=to_call, stage="frames:batch")
        telemetry.calls.append(call)
        telemetry.batch_vision_calls += 1
        telemetry.vision_calls_actually_made += 1
        telemetry.attempts_vision += 1

        parsed = _parse_batch_frame_response(text, to_call)
        duration_ms = call.duration_ms or 0
        for frame in to_call:
            data = parsed.get(frame.label, {})
            evidence = _evidence_from_dict(frame, data)
            evidence_slots[frame.label] = evidence
            if frame_cache is not None and frame_cache.enabled:
                try:
                    frame_hash = FrameCache.hash_bytes(Path(frame.path).read_bytes())
                except OSError:
                    frame_hash = ""
                if frame_hash:
                    frame_cache.put(
                        model_id=backend.vision_model,
                        prompt_version=BATCH_FRAME_PROMPT_VERSION,
                        frame_hash=frame_hash,
                        time_sec=frame.start_sec,
                        strategy=frame.strategy,
                        post_key=post_key,
                        source_url=source_url,
                        evidence=evidence.raw_json or evidence.as_dict(),
                        duration_ms=int(duration_ms / max(len(to_call), 1)) if duration_ms else None,
                    )

    for frame in frames:
        evidence = evidence_slots.get(frame.label)
        if evidence is None:
            evidence = _unknown_evidence(frame)
        frame_evidence.append(evidence)

    fusion_prompt = build_fusion_prompt(
        frame_evidence=frame_evidence,
        speech_payload=speech_payload,
        acoustic_features=acoustic_features,
        song_payload=song_payload,
        metadata_summary=metadata_summary,
        acquisition_summary=acquisition_summary,
        creator_context=creator_context,
        source_file_value=source_file_value,
        audio_notes=list(audio_notes),
        media_kind=media_kind,
        fusion_profile=fusion_profile,
    )

    payload, validation = call_text_model_with_repair(
        backend=backend,
        prompt=fusion_prompt,
        stage="fusion",
        telemetry=telemetry,
        max_repair_attempts=max_repair_attempts,
    )
    telemetry.validation_ok = validation.ok
    telemetry.validation_errors = list(validation.errors)
    telemetry.fusion_calls = telemetry.attempts_fusion
    telemetry.fusion_profile = fusion_profile

    if payload is None:
        payload = {}
    payload["_pipelineTelemetry"] = telemetry.as_dict()
    payload["_frameEvidence"] = [ev.as_dict() for ev in frame_evidence]
    return payload


def _cache_lookup(
    cache: Optional[FrameCache],
    *,
    frame: Any,
    model_id: str,
    prompt_version: str,
    post_key: Optional[str],
    telemetry: PipelineTelemetry,
) -> Optional[Dict[str, Any]]:
    if cache is None or not cache.enabled:
        return None
    try:
        frame_bytes = Path(frame.path).read_bytes()
    except OSError:
        telemetry.vision_cache_misses += 1
        return None
    frame_hash = FrameCache.hash_bytes(frame_bytes)
    cached = cache.get(
        model_id=model_id,
        prompt_version=prompt_version,
        frame_hash=frame_hash,
        time_sec=frame.start_sec,
        strategy=frame.strategy,
        post_key=post_key,
    )
    if cached is None:
        telemetry.vision_cache_misses += 1
        return None
    telemetry.vision_cache_hits += 1
    duration_ms = cached.get("durationMs") or 0
    telemetry.seconds_saved_estimate += float(duration_ms) / 1000.0
    return cached.get("evidence") or {}


def _evidence_from_dict(frame: Any, data: Dict[str, Any]) -> FrameEvidence:
    if not isinstance(data, dict):
        data = {}
    description = str(data.get("description") or "unknown").strip() or "unknown"
    return FrameEvidence(
        label=frame.label,
        strategy=frame.strategy,
        time_sec=frame.start_sec,
        description=description,
        on_screen_text=_list_of_strings(data.get("onScreenText")),
        subjects=_list_of_strings(data.get("subjects")),
        setting=_list_of_strings(data.get("setting")),
        camera_edit=_list_of_strings(data.get("cameraEdit")),
        uncertainty=_list_of_strings(data.get("uncertainty")),
        raw_json=data,
    )


def _unknown_evidence(frame: Any) -> FrameEvidence:
    return FrameEvidence(
        label=frame.label,
        strategy=frame.strategy,
        time_sec=frame.start_sec,
        description="unknown",
        on_screen_text=[],
        subjects=[],
        setting=[],
        camera_edit=[],
        uncertainty=["Frame evidence missing from batch vision response."],
        raw_json={},
    )


def extract_frame_evidence(
    *,
    backend: ModelBackend,
    frame: Any,
    telemetry: PipelineTelemetry,
    frame_cache: Optional[FrameCache] = None,
    post_key: Optional[str] = None,
    source_url: Optional[str] = None,
) -> FrameEvidence:
    cached = _cache_lookup(
        frame_cache,
        frame=frame,
        model_id=backend.vision_model,
        prompt_version=FRAME_PROMPT_VERSION,
        post_key=post_key,
        telemetry=telemetry,
    )
    if cached is not None:
        return _evidence_from_dict(frame, cached)

    prompt = build_frame_prompt(frame.label, frame.start_sec)
    text, call = call_vision_single(backend=backend, prompt=prompt, frame=frame, stage=f"frame:{frame.label}")
    telemetry.calls.append(call)
    telemetry.attempts_vision += 1
    telemetry.vision_calls_actually_made += 1

    data: Dict[str, Any] = {}
    try:
        data = json.loads(text or "{}")
        if not isinstance(data, dict):
            data = {}
    except json.JSONDecodeError:
        start = (text or "").find("{")
        end = (text or "").rfind("}")
        if start >= 0 and end > start:
            try:
                data = json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                data = {}

    evidence = _evidence_from_dict(frame, data)
    if frame_cache is not None and frame_cache.enabled:
        try:
            frame_hash = FrameCache.hash_bytes(Path(frame.path).read_bytes())
        except OSError:
            frame_hash = ""
        if frame_hash:
            frame_cache.put(
                model_id=backend.vision_model,
                prompt_version=FRAME_PROMPT_VERSION,
                frame_hash=frame_hash,
                time_sec=frame.start_sec,
                strategy=frame.strategy,
                post_key=post_key,
                source_url=source_url,
                evidence=data,
                duration_ms=call.duration_ms,
            )
    return evidence


def build_fusion_prompt(
    *,
    frame_evidence: List[FrameEvidence],
    speech_payload: Dict[str, Any],
    acoustic_features: Dict[str, Any],
    song_payload: Dict[str, Any],
    metadata_summary: Dict[str, Any],
    acquisition_summary: Dict[str, Any],
    creator_context: Dict[str, Any],
    source_file_value: str,
    audio_notes: List[str],
    media_kind: Optional[Dict[str, Any]] = None,
    fusion_profile: str = "full",
) -> str:
    required_shape = required_shape_for_fusion_prompt(fusion_profile)
    context = {
        "source": source_file_value,
        "metadata": metadata_summary,
        "acquisition": acquisition_summary,
        "creatorContext": creator_context,
        "mediaKind": media_kind or {"kind": "video", "reason": "default"},
    }
    audio_block = {
        "speech": {
            "status": speech_payload.get("status"),
            "provider": speech_payload.get("provider"),
            "transcript": speech_payload.get("transcript"),
            "language": speech_payload.get("language"),
            "segments": speech_payload.get("segments", [])[:20],
            "error": speech_payload.get("error"),
        },
        "acoustic": acoustic_features,
        "songRecognition": song_payload,
        "extractionNotes": audio_notes,
    }
    evidence_json = [ev.as_dict() for ev in frame_evidence]

    header = FUSION_PROMPT_HEADER
    if fusion_profile == "creative-tab":
        header = header.replace(
            "Do NOT add top-level keys beyond: creativeVerdict, momentMap, creativeDNA, audioIntelligence, productUsefulness, nextCreativeMoves.",
            "Do NOT add top-level keys beyond: creativeVerdict, momentMap, creativeDNA, audioIntelligence, nextCreativeMoves. Do NOT emit productUsefulness - it is generated deterministically downstream.",
        ).replace(
            "- productUsefulness arrays must each contain at least one concrete sentence.\n",
            "",
        )

    return (
        header
        + "\n"
        + json.dumps(required_shape, indent=2)
        + "\n\nContext:\n"
        + json.dumps(context, indent=2, default=str)
        + "\n\nPer-frame evidence (in order of time):\n"
        + json.dumps(evidence_json, indent=2, default=str)
        + "\n\nAudio evidence:\n"
        + json.dumps(audio_block, indent=2, default=str)
        + "\n\nRemember: return ONLY the creative memory JSON."
    )


def call_text_model_with_repair(
    *,
    backend: ModelBackend,
    prompt: str,
    stage: str,
    telemetry: PipelineTelemetry,
    max_repair_attempts: int = 2,
) -> tuple[Optional[Dict[str, Any]], ValidationResult]:
    text, call = call_text_model(backend=backend, prompt=prompt, stage=stage)
    telemetry.calls.append(call)
    telemetry.attempts_fusion += 1

    payload, validation = parse_and_validate(text)
    if validation.ok:
        return payload, validation

    previous_text = json.dumps(payload, indent=2) if payload is not None else text
    for attempt in range(1, max_repair_attempts + 1):
        telemetry.schema_repair_attempts += 1
        repair_prompt = build_repair_prompt(previous_text, validation.errors)
        text, call = call_text_model(backend=backend, prompt=repair_prompt, stage=f"{stage}:repair{attempt}")
        telemetry.calls.append(call)
        payload, validation = parse_and_validate(text)
        if validation.ok:
            return payload, validation
        previous_text = json.dumps(payload, indent=2) if payload is not None else text

    return payload, validation


def call_text_model(*, backend: ModelBackend, prompt: str, stage: str) -> tuple[str, ModelCallLog]:
    if backend.provider == "mock":
        text = _mock_fusion_response(stage)
        return text, ModelCallLog(stage=stage, request_bytes=len(prompt.encode("utf-8")), response_bytes=len(text.encode("utf-8")))
    if backend.provider == "ollama":
        return _call_ollama_text(backend, prompt, stage)
    if backend.provider == "google-genai":
        return _call_google_genai_text(backend, prompt, stage)
    raise ValueError(f"Unknown provider: {backend.provider}")


def call_vision_single(*, backend: ModelBackend, prompt: str, frame: Any, stage: str) -> tuple[str, ModelCallLog]:
    if backend.provider == "mock":
        text = json.dumps(
            {
                "description": f"mock frame {frame.label} at {frame.start_sec}s",
                "onScreenText": [],
                "subjects": [],
                "setting": [],
                "cameraEdit": [],
                "uncertainty": ["mock provider"],
            }
        )
        return text, ModelCallLog(stage=stage, request_bytes=len(prompt), response_bytes=len(text))
    if backend.provider == "ollama":
        return _call_ollama_vision(backend, prompt, frame, stage)
    if backend.provider == "google-genai":
        return _call_google_genai_vision(backend, prompt, frame, stage)
    raise ValueError(f"Unknown provider: {backend.provider}")


def _call_ollama_vision(backend: ModelBackend, prompt: str, frame: Any, stage: str) -> tuple[str, ModelCallLog]:
    image_b64 = base64.b64encode(Path(frame.path).read_bytes()).decode("ascii")
    options: Dict[str, Any] = {"temperature": backend.temperature, "seed": backend.seed}
    if backend.num_ctx > 0:
        options["num_ctx"] = backend.num_ctx
    body = {
        "model": backend.vision_model,
        "stream": False,
        "format": "json",
        "options": options,
        "messages": [{"role": "user", "content": prompt, "images": [image_b64]}],
    }
    return _post_ollama_chat(backend, body, stage)


BATCH_FRAME_PROMPT_HEADER = textwrap.dedent(
    """
    You are inspecting MULTIPLE still frames from a short social video in a single pass.
    The frames are attached to this message IN ORDER and correspond to the labels listed below.
    Describe ONLY what is literally visible in each frame. Do not describe audio.
    Rules per frame:
    - Do NOT guess brands, songs, specific people, exact product models, exact locations, or exact gear names.
    - Transcribe visible text EXACTLY. Say "unreadable" when you cannot read it.
    - Use "unknown" when unsure.
    - Do NOT speculate about what happens before or after any frame.
    - Return ONLY JSON. No markdown fences. No extra keys beyond the shape shown below.
    - The "frames" array MUST contain one entry per attached frame, in the same order, and the
      "label" field MUST exactly match the provided label.
    """
).strip()


BATCH_FRAME_OUTPUT_SHAPE = {
    "frames": [
        {
            "label": "frame label exactly as provided",
            "timeSec": 0,
            "description": "1-3 sentence neutral description of what is literally visible",
            "onScreenText": ["exact overlay/caption text or 'unreadable'"],
            "subjects": ["person at piano"],
            "setting": ["indoor studio"],
            "cameraEdit": ["handheld"],
            "uncertainty": ["things you are not sure about"],
        }
    ]
}


def build_batch_frame_prompt(frames: List[Any]) -> str:
    manifest = [
        {"label": frame.label, "timeSec": frame.start_sec, "strategy": frame.strategy}
        for frame in frames
    ]
    return (
        BATCH_FRAME_PROMPT_HEADER
        + "\n\nFrames (in order; image attachments match this order):\n"
        + json.dumps(manifest, indent=2)
        + "\n\nRequired output shape:\n"
        + json.dumps(BATCH_FRAME_OUTPUT_SHAPE, indent=2)
    )


def call_vision_batch(
    *, backend: ModelBackend, prompt: str, frames: List[Any], stage: str
) -> tuple[str, ModelCallLog]:
    if backend.provider == "mock":
        text = json.dumps(
            {
                "frames": [
                    {
                        "label": frame.label,
                        "timeSec": frame.start_sec,
                        "description": f"mock batch frame {frame.label} at {frame.start_sec}s",
                        "onScreenText": [],
                        "subjects": [],
                        "setting": [],
                        "cameraEdit": [],
                        "uncertainty": ["mock provider"],
                    }
                    for frame in frames
                ]
            }
        )
        return text, ModelCallLog(
            stage=stage,
            request_bytes=len(prompt.encode("utf-8")),
            response_bytes=len(text.encode("utf-8")),
        )
    if backend.provider == "ollama":
        return _call_ollama_vision_batch(backend, prompt, frames, stage)
    if backend.provider == "google-genai":
        return _call_google_genai_vision_batch(backend, prompt, frames, stage)
    raise ValueError(f"Unknown provider: {backend.provider}")


def _call_ollama_vision_batch(
    backend: ModelBackend, prompt: str, frames: List[Any], stage: str
) -> tuple[str, ModelCallLog]:
    images_b64: List[str] = []
    for frame in frames:
        images_b64.append(base64.b64encode(Path(frame.path).read_bytes()).decode("ascii"))
    options: Dict[str, Any] = {"temperature": backend.temperature, "seed": backend.seed}
    if backend.num_ctx > 0:
        options["num_ctx"] = backend.num_ctx
    body = {
        "model": backend.vision_model,
        "stream": False,
        "format": "json",
        "options": options,
        "messages": [{"role": "user", "content": prompt, "images": images_b64}],
    }
    return _post_ollama_chat(backend, body, stage)


def _call_google_genai_vision_batch(
    backend: ModelBackend, prompt: str, frames: List[Any], stage: str
) -> tuple[str, ModelCallLog]:
    import os

    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except Exception as exc:
        raise SystemExit(f"google-genai not installed: {exc}. pip install google-genai") from exc
    api_key = os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise SystemExit("Set GOOGLE_API_KEY or GEMINI_API_KEY for --provider google-genai.")
    client = genai.Client(api_key=api_key)
    parts: List[Any] = [types.Part.from_text(text=prompt)]
    for frame in frames:
        parts.append(
            types.Part.from_bytes(
                data=Path(frame.path).read_bytes(), mime_type=frame.mime_type or "image/jpeg"
            )
        )
    config = types.GenerateContentConfig(
        temperature=backend.temperature, response_mime_type="application/json"
    )
    response = client.models.generate_content(
        model=backend.vision_model,
        contents=[types.Content(role="user", parts=parts)],
        config=config,
    )
    text = response.text or "{}"
    return text, ModelCallLog(
        stage=stage, request_bytes=len(prompt.encode("utf-8")), response_bytes=len(text.encode("utf-8"))
    )


def _parse_batch_frame_response(text: str, frames: List[Any]) -> Dict[str, Dict[str, Any]]:
    """Tolerant parser. Returns {label: evidence_dict}. Missing labels map to {}."""
    parsed: Dict[str, Dict[str, Any]] = {}
    data: Any = None
    if not text:
        return parsed
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            try:
                data = json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                data = None
    if not isinstance(data, dict):
        return parsed
    items = data.get("frames")
    if not isinstance(items, list):
        return parsed

    by_label: Dict[str, Dict[str, Any]] = {}
    positional: List[Dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        label = item.get("label")
        if isinstance(label, str) and label.strip():
            by_label[label.strip()] = item
        else:
            positional.append(item)

    for idx, frame in enumerate(frames):
        if frame.label in by_label:
            parsed[frame.label] = by_label[frame.label]
        elif idx < len(positional):
            parsed[frame.label] = positional[idx]
    return parsed


def _call_ollama_text(backend: ModelBackend, prompt: str, stage: str) -> tuple[str, ModelCallLog]:
    options: Dict[str, Any] = {"temperature": backend.temperature, "seed": backend.seed}
    if backend.num_ctx > 0:
        options["num_ctx"] = backend.num_ctx
    body = {
        "model": backend.fusion_model_id(),
        "stream": False,
        "format": "json",
        "options": options,
        "messages": [{"role": "user", "content": prompt}],
    }
    return _post_ollama_chat(backend, body, stage)


def _ollama_body_to_openai_chat(body: Dict[str, Any]) -> Dict[str, Any]:
    """Translate an Ollama-shaped /api/chat body into an OpenAI /v1/chat/completions body.

    The call sites in this file still build Ollama-shaped bodies because that
    keeps the prompt-construction code readable and unchanged. The wire shape
    is converted exactly once, here, so the rest of the pipeline never has to
    know whether it's talking to Ollama or to a bundled llama-server sidecar.

    Translation rules (matches the parity table in the design doc):

      * `format: "json"`        → `response_format: {"type": "json_object"}`
      * `options.temperature`   → top-level `temperature`
      * `options.seed`          → top-level `seed`
      * `options.num_ctx`       → dropped (llama-server takes ctx size at startup)
      * `model`                 → dropped (sidecar already loaded one model)
      * `messages[i].content`   (string) → wrapped in [{"type":"text","text":...}]
      * `messages[i].images`    (bare base64 list) → one image_url content
        block per item, with `data:image/jpeg;base64,` prefix. JPEG is the
        lab's default extraction format; llama-server's image decoder sniffs
        magic bytes anyway, so the MIME label is advisory.
    """
    options = body.get("options") or {}
    out: Dict[str, Any] = {"stream": bool(body.get("stream"))}

    if body.get("format") == "json":
        out["response_format"] = {"type": "json_object"}
    if "temperature" in options:
        out["temperature"] = options["temperature"]
    if "seed" in options:
        out["seed"] = options["seed"]

    messages_in = body.get("messages") or []
    messages_out: List[Dict[str, Any]] = []
    for msg in messages_in:
        role = msg.get("role") or "user"
        content_text = msg.get("content") or ""
        images = msg.get("images") or []
        if not images:
            messages_out.append({"role": role, "content": content_text})
            continue
        parts: List[Dict[str, Any]] = []
        if content_text:
            parts.append({"type": "text", "text": content_text})
        for b64 in images:
            parts.append({
                "type": "image_url",
                "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
            })
        messages_out.append({"role": role, "content": parts})
    out["messages"] = messages_out
    return out


def _post_ollama_chat(backend: ModelBackend, body: Dict[str, Any], stage: str) -> tuple[str, ModelCallLog]:
    """POST a chat-completion request to the configured backend.

    Despite the name (kept for git-blame continuity), this no longer speaks
    Ollama on the wire — it speaks OpenAI Chat Completions, which is what
    llama.cpp's `llama-server` exposes. The function preserves its old
    contract: take an Ollama-shaped body in, return (response_text,
    ModelCallLog) out. The Ollama → OpenAI translation happens via
    `_ollama_body_to_openai_chat`; the response shape is unwrapped from
    `choices[0].message.content` so callers see the same string they used to.
    """
    import time

    openai_body = _ollama_body_to_openai_chat(body)
    data = json.dumps(openai_body).encode("utf-8")
    req = urllib.request.Request(
        backend.ollama_url.rstrip("/") + "/v1/chat/completions",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=backend.timeout_sec) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        return "{}", ModelCallLog(
            stage=stage,
            request_bytes=len(data),
            response_bytes=0,
            duration_ms=int((time.time() - t0) * 1000),
            ok=False,
            error=f"{exc.__class__.__name__}: {exc}",
        )

    choices = payload.get("choices") or []
    first = choices[0] if choices else {}
    message = first.get("message") or {}
    text = message.get("content") or "{}"

    # Canary: response_format: json_object is permissive — if the model ran
    # out of context or got filtered, finish_reason will be "length" or
    # similar instead of "stop", and the content can be silently truncated.
    # Surface this on stderr so the schema-repair loop's "we got bad JSON"
    # error has a co-located explanation.
    finish_reason = first.get("finish_reason")
    if finish_reason and finish_reason != "stop":
        sys.stderr.write(
            f"[lab] llama-server finish_reason={finish_reason!r} for stage={stage} "
            f"(expected 'stop'); output may be truncated\n"
        )

    return text, ModelCallLog(
        stage=stage,
        request_bytes=len(data),
        response_bytes=len(text.encode("utf-8")),
        duration_ms=int((time.time() - t0) * 1000),
    )


def _call_google_genai_vision(backend: ModelBackend, prompt: str, frame: Any, stage: str) -> tuple[str, ModelCallLog]:
    text = _google_genai_call(backend, prompt, stage, image_path=Path(frame.path), image_mime=frame.mime_type)
    return text, ModelCallLog(stage=stage, request_bytes=len(prompt), response_bytes=len(text))


def _call_google_genai_text(backend: ModelBackend, prompt: str, stage: str) -> tuple[str, ModelCallLog]:
    text = _google_genai_call(backend, prompt, stage)
    return text, ModelCallLog(stage=stage, request_bytes=len(prompt), response_bytes=len(text))


def _google_genai_call(
    backend: ModelBackend,
    prompt: str,
    stage: str,
    *,
    image_path: Optional[Path] = None,
    image_mime: str = "image/jpeg",
) -> str:
    import os

    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except Exception as exc:
        raise SystemExit(f"google-genai not installed: {exc}. pip install google-genai") from exc
    api_key = os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise SystemExit("Set GOOGLE_API_KEY or GEMINI_API_KEY for --provider google-genai.")
    client = genai.Client(api_key=api_key)
    parts: List[Any] = [types.Part.from_text(text=prompt)]
    if image_path is not None:
        parts.append(types.Part.from_bytes(data=image_path.read_bytes(), mime_type=image_mime))
    config = types.GenerateContentConfig(temperature=backend.temperature, response_mime_type="application/json")
    model_id = backend.vision_model if image_path is not None else backend.fusion_model_id()
    response = client.models.generate_content(
        model=model_id,
        contents=[types.Content(role="user", parts=parts)],
        config=config,
    )
    return response.text or "{}"


def _mock_fusion_response(stage: str) -> str:
    return json.dumps(
        {
            "creativeVerdict": {
                "summary": "Mock fusion output. Extraction + schema path was exercised; no real creative judgment.",
                "format": "other",
                "hook": {"startsAtSec": 0, "clearAtSec": 1, "assessment": "weak", "reason": "Mock pipeline."},
                "fanTriggerHypothesis": "unknown",
                "repeatability": "low",
            },
            "momentMap": [
                {
                    "startSec": 0,
                    "endSec": 1,
                    "title": "mock moment",
                    "visuals": "mock",
                    "audio": "unknown",
                    "creativeImportance": "mock",
                    "confidence": "low",
                }
            ],
            "creativeDNA": {
                "subjects": [],
                "formatTags": ["mock"],
                "visualStyle": [],
                "setting": [],
                "cameraAndEdit": [],
                "onScreenText": [],
                "cta": {"present": False, "description": "unknown"},
            },
            "audioIntelligence": {
                "speechDetected": False,
                "transcriptSummary": "unknown",
                "musicDetected": False,
                "energy": "low",
                "payoffMomentSec": None,
                "issues": [f"Mock fusion at stage {stage}."],
                "songRecognition": {
                    "status": "not_attempted",
                    "provider": None,
                    "title": None,
                    "artist": None,
                    "confidence": None,
                },
            },
            "productUsefulness": {
                "whatWasReliable": ["Pipeline executed without errors."],
                "whatWasVague": ["All creative judgments because mock provider was used."],
                "whatHallucinatedOrNeedsVerification": [],
                "recommendedAppFeatures": ["Use the schema-validated pipeline path in production."],
            },
            "nextCreativeMoves": [
                {
                    "priority": "high",
                    "action": "Run with --provider ollama --model gemma4:e4b for a real analysis.",
                    "why": "Mock provider does not inspect frames or audio.",
                }
            ],
        }
    )


def _list_of_strings(value: Any) -> List[str]:
    if isinstance(value, list):
        out = []
        for item in value:
            if isinstance(item, str) and item.strip():
                out.append(item.strip())
        return out
    if isinstance(value, str) and value.strip():
        return [value.strip()]
    return []
