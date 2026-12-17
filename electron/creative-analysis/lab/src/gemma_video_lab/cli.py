from __future__ import annotations

import argparse
import base64
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from .audio_intelligence import AudioResearchResult, analyze_audio_research
from .acoustic_features import extract_features as extract_acoustic_features
from .creative_tab import build_creative_tab_payload, build_failed_creative_tab_payload, write_creative_tab_payload
from .media_kind import IMAGE_EXTENSIONS, MediaKind, detect_media_kind
from .media_acquisition import (
    AcquisitionOptions,
    acquire_media_from_url,
    acquisition_slug,
    local_file_acquisition,
    mark_media_deleted,
    url_slug,
    write_acquisition_json,
)
from .pipeline import FUSION_PROFILES, ModelBackend, run_batch_frame_evidence_pipeline, run_two_pass_pipeline
from .frame_cache import FrameCache
from .schema_validator import (
    RepairReport,
    hard_repair_creative_memory,
    validate_creative_memory,
    validate_final_creative_memory,
)


VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v"}
ACCEPTED_MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | IMAGE_EXTENSIONS
DEFAULT_OLLAMA_MODEL = "gemma4:e4b"
DEFAULT_GOOGLE_MODEL = DEFAULT_OLLAMA_MODEL

SPEED_PRESETS: Dict[str, Dict[str, Any]] = {
    "deep": {"pipeline": "two-pass", "max_model_frames": 5, "max_frame_side": 960},
    "balanced": {"pipeline": "batch-frame-evidence", "max_model_frames": 4, "max_frame_side": 640},
    "fast": {"pipeline": "batch-frame-evidence", "max_model_frames": 3, "max_frame_side": 512},
}

# Analysis-level bundles. These sit above speed/pipeline — they encode a complete
# "recommended product path" by resolving fusion_profile, scene_frames, contact
# sheet, and frame cache defaults in addition to what --speed-preset already sets.
ANALYSIS_PRESETS: Dict[str, Dict[str, Any]] = {
    "fast-creative-tab": {
        "speed_preset": "fast",
        "fusion_profile": "creative-tab",
        "frame_evidence_mode": "batch",
        "scene_frames": 0,
        "no_contact_sheet": True,
        "enable_frame_cache": True,
    },
}

# Alias from the user-facing per-frame|batch label to the internal --pipeline value.
FRAME_EVIDENCE_MODE_TO_PIPELINE: Dict[str, str] = {
    "per-frame": "two-pass",
    "batch": "batch-frame-evidence",
}


@dataclass
class VideoMetadata:
    duration_sec: float
    width: Optional[int]
    height: Optional[int]
    fps: Optional[float]
    has_audio: bool
    raw: Dict[str, Any]


@dataclass
class MediaAsset:
    path: Path
    kind: str
    label: str
    start_sec: Optional[float] = None
    duration_sec: Optional[float] = None
    strategy: Optional[str] = None
    mime_type: str = "application/octet-stream"


@dataclass
class ModelResult:
    text: str
    audio_sent: bool
    provider_notes: List[str]


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(normalize_argv(argv))

    if args.command == "analyze":
        return analyze_command(args)

    parser.print_help()
    return 1


def normalize_argv(argv: Optional[Sequence[str]]) -> List[str]:
    raw = list(sys.argv[1:] if argv is None else argv)
    if not raw:
        return raw
    if raw[0] in {"analyze", "-h", "--help"}:
        return raw
    if raw[0].startswith("-"):
        return ["analyze"] + raw
    shortcut_flags = {"--file", "--url"}
    if any(arg in shortcut_flags or arg.startswith("--file=") or arg.startswith("--url=") for arg in raw):
        return ["analyze"] + raw
    return raw


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gemma-video-lab",
        description="Analyze a local social video with Gemma multimodal creative intelligence prompts.",
    )
    subparsers = parser.add_subparsers(dest="command")

    analyze = subparsers.add_parser("analyze", help="Run creative analysis on a local file or social post URL.")
    analyze.add_argument("video", nargs="?", type=Path, help="Existing positional local file input.")
    analyze.add_argument("--file", type=Path, default=None, help="Path to a local .mp4, .mov, or .m4v file.")
    analyze.add_argument("--url", default=None, help="Social post URL to download into temp storage before analysis.")
    analyze.add_argument(
        "--provider",
        choices=["gemma", "google-genai", "ollama", "mock"],
        default="google-genai",
        help="Model provider. `gemma` is an alias for google-genai; use mock to test extraction without calling a model.",
    )
    analyze.add_argument(
        "--model",
        default=None,
        help=f"Gemma model id. Defaults to {DEFAULT_GOOGLE_MODEL} for google-genai and {DEFAULT_OLLAMA_MODEL} for ollama.",
    )
    analyze.add_argument("--output-dir", "--output", type=Path, default=Path("outputs"), help="Directory for final JSON output.")
    analyze.add_argument("--temp-dir", type=Path, default=Path(".tmp"), help="Directory for temporary media artifacts.")
    analyze.add_argument("--keep-temp", action="store_true", help="Keep extracted frames/audio for inspection.")
    analyze.add_argument("--download-provider", choices=["yt-dlp"], default="yt-dlp", help="URL media downloader provider.")
    analyze.add_argument("--cookies-from-browser", choices=["chrome", "safari", "firefox", "edge", "brave"], default=None)
    analyze.add_argument("--cookies-file", type=Path, default=None, help="Netscape cookies.txt file for yt-dlp.")
    analyze.add_argument("--download-only", action="store_true", help="Only download and inspect media metadata; skip Gemma analysis.")
    analyze.add_argument("--max-duration-sec", type=float, default=180.0, help="Maximum URL media duration to download/analyze.")
    analyze.add_argument("--max-file-mb", type=float, default=500.0, help="Maximum downloaded media file size.")
    analyze.add_argument("--no-audio", action="store_true", help="Skip audio extraction and model audio inputs.")
    analyze.add_argument(
        "--speech-provider",
        choices=["none", "auto", "faster-whisper", "whisper-cli", "whisper-cpp"],
        default="none",
        help="Optional speech transcription. `auto` tries faster-whisper first, then whisper binaries.",
    )
    analyze.add_argument(
        "--pipeline",
        choices=["single-pass", "two-pass", "batch-frame-evidence"],
        default=None,
        help="`two-pass` extracts per-frame evidence serially then fuses; `batch-frame-evidence` sends all frames in one vision call then fuses. Default `two-pass` unless overridden by --speed-preset / --analysis-preset / --frame-evidence-mode.",
    )
    analyze.add_argument(
        "--frame-evidence-mode",
        choices=["per-frame", "batch"],
        default=None,
        help="Alias for --pipeline using the per-frame | batch nomenclature. `per-frame`=two-pass, `batch`=batch-frame-evidence. Overrides --speed-preset if set; overridden by --pipeline if --pipeline is explicit.",
    )
    analyze.add_argument(
        "--speed-preset",
        choices=["deep", "balanced", "fast"],
        default=None,
        help="Bundle of pipeline + max-model-frames + max-frame-side. `deep`=5 frames two-pass side 960, `balanced`=4 frames batch side 640, `fast`=3 frames batch side 512. Explicit flags override preset values.",
    )
    analyze.add_argument(
        "--analysis-preset",
        choices=sorted(ANALYSIS_PRESETS.keys()),
        default=None,
        help=(
            "Higher-level recommended product path. `fast-creative-tab` implies "
            "--fusion-profile creative-tab + --frame-evidence-mode batch + "
            "--speed-preset fast + --scene-frames 0 + --no-contact-sheet + frame cache on. "
            "Explicit flags still win."
        ),
    )
    analyze.add_argument(
        "--fusion-profile",
        choices=list(FUSION_PROFILES),
        default=None,
        help=(
            "`full` asks the model for productUsefulness too. `creative-tab` drops productUsefulness "
            "from the model ask (it is generated deterministically downstream) to shorten fusion latency "
            "for the Fanmetrics Creative tab path. Defaults to `full` unless --analysis-preset sets it."
        ),
    )
    analyze.add_argument(
        "--frame-cache-dir",
        type=Path,
        default=None,
        help="Directory for persistent per-frame vision evidence cache. Defaults to <temp-dir>/../.cache/frame-evidence.",
    )
    analyze.add_argument(
        "--no-frame-cache",
        action="store_true",
        help="Disable the persistent frame-evidence cache for this run.",
    )
    analyze.add_argument(
        "--frame-cache-readonly",
        action="store_true",
        help="Use the frame-evidence cache for reads (hits) but do not write new entries. Useful for benchmarks.",
    )
    analyze.add_argument(
        "--clear-frame-cache",
        action="store_true",
        help="Delete all entries from the frame-evidence cache directory before this run.",
    )
    analyze.add_argument(
        "--fusion-model",
        default=None,
        help="Optional separate model id for the fusion/synthesis step. Defaults to the vision model.",
    )
    analyze.add_argument("--seed", type=int, default=42, help="Deterministic seed for ollama runs.")
    analyze.add_argument(
        "--schema-repair-attempts",
        type=int,
        default=2,
        help="How many times to re-prompt on schema validation failure.",
    )
    analyze.add_argument(
        "--no-acoustic-features",
        action="store_true",
        help="Disable librosa-based deterministic acoustic features.",
    )
    analyze.add_argument(
        "--save-evidence",
        action="store_true",
        help="Persist per-frame evidence and pipeline telemetry next to creative-memory.json.",
    )
    analyze.add_argument(
        "--song-provider",
        choices=["none", "shazamkit", "shazamio"],
        default="none",
        help="Optional song recognition interface. shazamkit is a reserved bridge; shazamio requires its package.",
    )
    analyze.add_argument("--creator-context", type=Path, default=None, help="Optional JSON/text file with creator/account context.")
    analyze.add_argument("--creator-name", default=None, help="Optional creator display name to provide as account context.")
    analyze.add_argument("--creator-handle", default=None, help="Optional creator handle to provide as account context.")
    analyze.add_argument("--dense-hook-window", type=float, default=5.0, help="Seconds sampled densely from the hook.")
    analyze.add_argument("--dense-hook-step", type=float, default=1.0, help="Seconds between dense hook frames.")
    analyze.add_argument("--overview-frames", type=int, default=12, help="Evenly spaced whole-video overview frames.")
    analyze.add_argument("--scene-frames", type=int, default=8, help="Elias scene-change frames to extract. Use 0 to disable.")
    analyze.add_argument("--scene-threshold", type=float, default=0.35, help="ffmpeg scene-change threshold.")
    analyze.add_argument("--max-frame-side", type=int, default=None, help="Elias output frame width/height. Default 960 unless --speed-preset sets it.")
    analyze.add_argument(
        "--max-model-frames",
        type=int,
        default=None,
        help="Maximum frames to send to the model after extraction. 0 sends all extracted frames. Default 0 unless --speed-preset sets it.",
    )
    analyze.add_argument("--audio-duration", type=float, default=30.0, help="Seconds of mono 16k audio to extract.")
    analyze.add_argument("--hook-audio-duration", type=float, default=10.0, help="Seconds of hook audio to extract. Use 0 to disable.")
    analyze.add_argument("--no-contact-sheet", action="store_true", help="Do not persist a small output contact sheet.")
    analyze.add_argument("--ollama-url", default="http://localhost:11434", help="Base URL for --provider ollama.")
    analyze.add_argument("--ollama-num-ctx", type=int, default=0, help="Optional Ollama context length, useful when sending more frames.")
    analyze.add_argument("--temperature", type=float, default=0.0, help="Model temperature. Default 0 for determinism.")
    analyze.add_argument("--print-json", action="store_true", help="Print final creative-memory JSON to stdout.")
    return parser


class StageTimer:
    """Tiny monotonic timer recording wall-clock seconds per stage.

    Why: efficiency reports need to explain *where* a slow run spent its time
    (download vs. vision vs. repair). Grabbing these with time.monotonic() is
    cheap, doesn't perturb the pipeline, and produces data efficiency-report.json
    can aggregate across runs without depending on provider-specific counters.
    """

    def __init__(self) -> None:
        import time as _time

        self._time = _time
        self._durations: Dict[str, float] = {}
        self._active: Dict[str, float] = {}

    def __call__(self, name: str) -> "_StageContext":
        return _StageContext(self, name)

    def start(self, name: str) -> None:
        self._active[name] = self._time.monotonic()

    def end(self, name: str) -> float:
        start = self._active.pop(name, None)
        if start is None:
            return 0.0
        elapsed = max(self._time.monotonic() - start, 0.0)
        self._durations[name] = self._durations.get(name, 0.0) + elapsed
        return elapsed

    def add(self, name: str, seconds: float) -> None:
        if seconds <= 0:
            return
        self._durations[name] = self._durations.get(name, 0.0) + float(seconds)

    def as_dict(self) -> Dict[str, float]:
        return {k: round(v, 3) for k, v in self._durations.items()}


class _StageContext:
    def __init__(self, timer: StageTimer, name: str) -> None:
        self.timer = timer
        self.name = name

    def __enter__(self) -> "_StageContext":
        self.timer.start(self.name)
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.timer.end(self.name)


def analyze_command(args: argparse.Namespace) -> int:
    local_arg = selected_local_file_arg(args)
    if args.url and local_arg:
        raise SystemExit("Pass either --file or --url, not both.")
    if not args.url and local_arg is None:
        raise SystemExit("Pass either --file or --url.")

    apply_speed_preset(args)
    timer = StageTimer()

    provider = normalize_provider(args.provider)
    require_tool("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    model_id = args.model or (DEFAULT_OLLAMA_MODEL if provider == "ollama" else DEFAULT_GOOGLE_MODEL)
    analyzed_at = datetime.now(timezone.utc).isoformat()
    output_root = args.output_dir.resolve()

    temp_root = args.temp_dir.resolve()
    temp_root.mkdir(parents=True, exist_ok=True)

    frame_cache = build_frame_cache(args, temp_root)
    run_seed = url_slug(args.url) if args.url else slugify(local_arg.stem if local_arg else "run")
    temp_path = Path(tempfile.mkdtemp(prefix=f"{run_seed}-", dir=temp_root))

    cleanup_done = False
    acquisition: Dict[str, Any] = {}
    output_dir: Optional[Path] = None
    created_media_paths: List[Path] = []
    creator_context = load_creator_context(args.creator_context, args.creator_name, args.creator_handle)

    try:
        if args.url:
            print(f"[lab] url: {args.url}")
            print(f"[lab] temp: {temp_path}")
            with timer("downloadSec"):
                acquisition_result = acquire_media_from_url(
                    args.url,
                    AcquisitionOptions(
                        provider=args.download_provider,
                        temp_path=temp_path,
                        max_duration_sec=max(args.max_duration_sec, 0.0),
                        max_file_mb=max(args.max_file_mb, 0.0),
                        cookies_from_browser=args.cookies_from_browser,
                        cookies_file=args.cookies_file,
                    ),
                )
            acquisition = acquisition_result.acquisition
            created_media_paths = list(acquisition_result.created_paths or [])
            output_dir = output_root / acquisition_slug(acquisition, url_slug(args.url))
            output_dir.mkdir(parents=True, exist_ok=True)

            if not acquisition_result.ok:
                cleanup_done = cleanup_temp(temp_path, args.keep_temp, acquisition, extra_paths=created_media_paths)
                write_acquisition_json(output_dir / "acquisition.json", acquisition)
                write_creative_tab_payload(
                    output_dir / "creative-tab-payload.json",
                    build_failed_creative_tab_payload(
                        acquisition,
                        source_url=args.url,
                        model_id=model_id,
                        analyzed_at=analyzed_at,
                        analysis_status="skipped" if acquisition_result.status == "skipped" else "failed",
                    ),
                )
                print(f"[lab] acquisition {acquisition_result.status}: {acquisition_result.error or acquisition.get('error')}", file=sys.stderr)
                return 2
            video_path = acquisition_result.media_path
            if video_path is None:
                raise SystemExit("Downloader succeeded without a media path.")
            if video_path.suffix.lower() not in ACCEPTED_MEDIA_EXTENSIONS:
                acquisition["status"] = "failed"
                acquisition["error"] = f"Downloaded media is not a supported video or image: {video_path.name}"
                cleanup_done = cleanup_temp(temp_path, args.keep_temp, acquisition, extra_paths=created_media_paths)
                write_acquisition_json(output_dir / "acquisition.json", acquisition)
                write_creative_tab_payload(
                    output_dir / "creative-tab-payload.json",
                    build_failed_creative_tab_payload(
                        acquisition,
                        source_url=args.url,
                        model_id=model_id,
                        analyzed_at=analyzed_at,
                        analysis_status="failed",
                    ),
                )
                print(f"[lab] acquisition failed: {acquisition['error']}", file=sys.stderr)
                return 2
            source_file_value = args.url
            print(f"[lab] downloaded: {video_path}")
        else:
            assert local_arg is not None
            video_path = local_arg.expanduser().resolve()
            validate_local_video(video_path)
            acquisition = local_file_acquisition(video_path)
            output_dir = output_root / slugify(video_path.stem)
            output_dir.mkdir(parents=True, exist_ok=True)
            source_file_value = str(video_path)

        print(f"[lab] source: {source_file_value}")
        print(f"[lab] temp: {temp_path}")
        print(f"[lab] output: {output_dir}")

        with timer("metadataSec"):
            metadata = inspect_video(video_path, ffprobe_path)
        print(
            "[lab] metadata: "
            f"duration={metadata.duration_sec:.2f}s "
            f"size={metadata.width or '?'}x{metadata.height or '?'} "
            f"audio={'yes' if metadata.has_audio else 'no'}"
        )

        acquisition_files = getattr(acquisition_result, "created_paths", None) if args.url else None
        media_kind = detect_media_kind(
            video_path,
            duration_sec=metadata.duration_sec,
            fps=metadata.fps,
            has_audio=metadata.has_audio,
            acquisition_files=acquisition_files,
        )
        print(
            f"[lab] mediaKind: {media_kind.kind} "
            f"({media_kind.reason}) "
            f"frames={media_kind.frame_count} unique={media_kind.unique_frame_count}"
        )

        if args.download_only:
            cleanup_done = cleanup_temp(temp_path, args.keep_temp, acquisition, extra_paths=created_media_paths)
            write_acquisition_json(
                output_dir / "acquisition.json",
                acquisition,
                media_metadata=metadata_summary(metadata),
            )
            write_creative_tab_payload(
                output_dir / "creative-tab-payload.json",
                build_failed_creative_tab_payload(
                    acquisition,
                    source_url=source_file_value,
                    model_id=model_id,
                    analyzed_at=analyzed_at,
                    analysis_status="skipped",
                    media_kind=media_kind.kind,
                ),
            )
            print(f"[lab] wrote: {output_dir / 'acquisition.json'}")
            return 0

        if media_kind.kind == "photo":
            dense_hook_window_eff = 0.0
            overview_frames_eff = 1
            scene_frames_eff = 0
        elif media_kind.kind == "slideshow":
            dense_hook_window_eff = 0.0
            overview_frames_eff = max(args.overview_frames, 6)
            scene_frames_eff = 0
        else:
            dense_hook_window_eff = max(args.dense_hook_window, 0.0)
            overview_frames_eff = max(args.overview_frames, 0)
            scene_frames_eff = max(args.scene_frames, 0)

        with timer("frameExtractionSec"):
            frames = extract_frames(
                video_path=video_path,
                temp_path=temp_path,
                metadata=metadata,
                dense_hook_window=dense_hook_window_eff,
                dense_hook_step=max(args.dense_hook_step, 0.1),
                overview_frames=overview_frames_eff,
                scene_frames=scene_frames_eff,
                scene_threshold=args.scene_threshold,
                max_frame_side=max(args.max_frame_side, 240),
            )
        print(f"[lab] frames: {len(frames)} extracted (mediaKind={media_kind.kind})")

        # Persist the earliest extracted frame to output_dir so the renderer
        # can show a small first-frame thumbnail after analysis. temp_path is
        # still alive here; output_dir survives cleanup_temp.
        if frames:
            try:
                earliest = min(
                    frames,
                    key=lambda fr: (
                        fr.start_sec if fr.start_sec is not None else float("inf"),
                        fr.label or "",
                    ),
                )
                first_frame_path = output_dir / "first-frame.jpg"
                shutil.copy2(earliest.path, first_frame_path)
                print(f"[lab] first frame: {first_frame_path}")
            except Exception as exc:
                print(f"[lab] first frame copy skipped: {exc}")

        audio_assets: List[MediaAsset] = []
        audio_notes: List[str] = []
        skip_audio = args.no_audio or media_kind.kind == "photo"
        if media_kind.kind == "photo" and not args.no_audio:
            audio_notes.append("Audio extraction skipped: input is a still photo.")
        if not skip_audio:
            with timer("audioExtractionSec"):
                audio_assets, audio_notes = extract_audio(
                    video_path=video_path,
                    temp_path=temp_path,
                    metadata=metadata,
                    audio_duration=max(args.audio_duration, 0.0),
                    hook_audio_duration=max(args.hook_audio_duration, 0.0),
                )
            print(f"[lab] audio: {len(audio_assets)} clip(s) extracted")
            for note in audio_notes:
                print(f"[lab] audio note: {note}")
        else:
            audio_notes.append("Audio extraction skipped by --no-audio.")
            print("[lab] audio: skipped")

        if not args.no_contact_sheet and frames:
            contact_sheet_path = output_dir / "contact-sheet.jpg"
            make_contact_sheet(frames, temp_path, contact_sheet_path, max_frame_side=320)
            print(f"[lab] contact sheet: {contact_sheet_path}")

        with timer("speechSec"):
            audio_research = analyze_audio_research(
                [audio.path for audio in audio_assets],
                speech_provider=args.speech_provider,
                song_provider=args.song_provider,
                temp_path=temp_path,
            )
        for note in audio_research.notes:
            audio_notes.append(note)
            print(f"[lab] audio research note: {note}")

        acoustic: Dict[str, Any]
        if args.no_acoustic_features or not audio_assets:
            acoustic = {"available": False, "provider": "librosa", "notes": ["acoustic features disabled or no audio"]}
        else:
            primary_audio = audio_assets[0].path
            with timer("acousticSec"):
                features = extract_acoustic_features(primary_audio)
            acoustic = features.as_dict()
            if features.available:
                print(
                    f"[lab] acoustic: energy={features.energy_label} rms={features.rms_mean:.4f} "
                    f"tempo={features.tempo_bpm} music={features.music_likelihood} speechRatio={features.speech_ratio}"
                )
            else:
                for note in features.notes:
                    print(f"[lab] acoustic note: {note}")

        if args.speed_preset == "fast":
            model_frames = select_fast_preset_frames(frames, metadata.duration_sec)
        else:
            model_frames = select_model_frames(frames, max(args.max_model_frames, 0))
        if len(model_frames) != len(frames):
            print(f"[lab] model frames: {len(model_frames)} selected from {len(frames)} extracted")
        else:
            print(f"[lab] model frames: {len(model_frames)}")

        provider_notes: List[str] = list(audio_notes)
        audio_sent = False
        telemetry_data: Optional[Dict[str, Any]] = None
        frame_evidence_data: Optional[List[Dict[str, Any]]] = None

        if args.pipeline in {"two-pass", "batch-frame-evidence"}:
            backend = ModelBackend(
                provider=provider,
                vision_model=model_id,
                fusion_model=args.fusion_model or model_id,
                ollama_url=args.ollama_url,
                temperature=args.temperature,
                seed=args.seed,
                num_ctx=max(args.ollama_num_ctx, 0),
            )
            post_key = compute_post_key(acquisition, source_file_value)
            print(
                f"[lab] pipeline: {args.pipeline} vision={backend.vision_model} "
                f"fusion={backend.fusion_model_id()} seed={backend.seed} "
                f"cache={'on' if frame_cache.enabled else 'off'}"
            )
            pipeline_kwargs = dict(
                backend=backend,
                frames=model_frames,
                speech_payload=audio_research.speech,
                acoustic_features=acoustic,
                song_payload=audio_research.song,
                metadata_summary=metadata_summary(metadata),
                acquisition_summary=acquisition,
                creator_context=creator_context,
                source_file_value=source_file_value,
                audio_notes=audio_notes,
                max_repair_attempts=max(args.schema_repair_attempts, 0),
                media_kind=media_kind.as_dict(),
                frame_cache=frame_cache,
                post_key=post_key,
                source_url=args.url,
                fusion_profile=args.fusion_profile,
            )
            with timer("modelSec"):
                if args.pipeline == "two-pass":
                    pipeline_payload = run_two_pass_pipeline(**pipeline_kwargs)
                else:
                    pipeline_payload = run_batch_frame_evidence_pipeline(**pipeline_kwargs)
            telemetry_data = pipeline_payload.pop("_pipelineTelemetry", None)
            frame_evidence_data = pipeline_payload.pop("_frameEvidence", None)
            creative_memory = pipeline_payload
            if telemetry_data:
                # Split modelSec by telemetry call durations into visionSec + fusionSec
                # so stage timings cover the full pipeline without double-counting.
                vision_ms = 0
                fusion_ms = 0
                for call in telemetry_data.get("calls") or []:
                    stage = str(call.get("stage") or "")
                    dur_ms = call.get("duration_ms") or 0
                    if stage.startswith("fusion"):
                        fusion_ms += int(dur_ms)
                    elif stage.startswith("frame"):
                        vision_ms += int(dur_ms)
                timer.add("visionSec", vision_ms / 1000.0)
                timer.add("fusionSec", fusion_ms / 1000.0)
                timer.add("repairSec", 0.0)  # folded into fusionSec; present for schema clarity
            if telemetry_data:
                print(
                    f"[lab] pipeline telemetry: mode={telemetry_data.get('pipelineMode')} "
                    f"vision_attempts={telemetry_data.get('attemptsVision')} "
                    f"batch_calls={telemetry_data.get('batchVisionCalls')} "
                    f"fusion_calls={telemetry_data.get('fusionCalls')} "
                    f"cache_hits={telemetry_data.get('visionCacheHits')} "
                    f"cache_misses={telemetry_data.get('visionCacheMisses')} "
                    f"actual_calls={telemetry_data.get('visionCallsActuallyMade')} "
                    f"seconds_saved={telemetry_data.get('secondsSavedEstimate')} "
                    f"schema_repairs={telemetry_data.get('schemaRepairAttempts')} "
                    f"valid={telemetry_data.get('validationOk')}"
                )
                if not telemetry_data.get("validationOk"):
                    for err in telemetry_data.get("validationErrors", [])[:5]:
                        print(f"[lab] schema error: {err}")
                    provider_notes.append(
                        f"{args.pipeline} pipeline produced a payload that failed schema validation even after repair attempts."
                    )
        else:
            prompt = render_prompt(
                video_path,
                metadata,
                model_frames,
                audio_assets,
                audio_notes,
                acquisition=acquisition,
                source_file_value=source_file_value,
                audio_research=audio_research,
                creator_context=creator_context,
                extracted_frame_count=len(frames),
            )
            result = call_model(
                provider=provider,
                model_id=model_id,
                prompt=prompt,
                frames=model_frames,
                audios=audio_assets,
                temperature=args.temperature,
                ollama_url=args.ollama_url,
                ollama_num_ctx=max(args.ollama_num_ctx, 0),
                metadata=metadata,
                video_path=video_path,
            )
            creative_memory = parse_model_json(result.text)
            audio_sent = result.audio_sent
            provider_notes.extend(result.provider_notes)

        creative_memory = normalize_creative_memory(
            creative_memory,
            video_path=video_path,
            metadata=metadata,
            analyzed_at=analyzed_at,
            model_id=model_id,
            frame_count=len(model_frames),
            extracted_frame_count=len(frames),
            audio_included=audio_sent,
            provider_notes=provider_notes,
            acquisition=acquisition,
            source_file_value=source_file_value,
            audio_research=audio_research,
            media_kind=media_kind,
            acoustic=acoustic,
            fusion_profile=args.fusion_profile,
        )
        contract_repair = creative_memory.pop("__contract_repair__", None)
        if contract_repair:
            change_count = len(contract_repair.get("changes") or [])
            issue_count = len(contract_repair.get("issues") or [])
            if change_count or issue_count:
                print(f"[lab] contract repair: changes={change_count} issues={issue_count}")
                for note in (contract_repair.get("changes") or [])[:5]:
                    print(f"[lab]   repair: {note}")
                for note in (contract_repair.get("issues") or [])[:5]:
                    print(f"[lab]   repair issue: {note}")

        final_validation = validate_final_creative_memory(creative_memory)
        print(
            f"[lab] final schema validation: ok={final_validation.ok} errors={len(final_validation.errors)}"
        )
        if not final_validation.ok:
            for err in final_validation.errors[:5]:
                print(f"[lab] final schema error: {err}")

        output_json = output_dir / "creative-memory.json"
        output_tab_json = output_dir / "creative-tab-payload.json"

        # Cleanup first so acquisition.mediaDeletedAt is stamped before we serialize
        # creative-memory.json (the schema reads from the same acquisition dict).
        with timer("cleanupSec"):
            cleanup_done = cleanup_temp(temp_path, args.keep_temp, acquisition, extra_paths=created_media_paths)
        with timer("outputWriteSec"):
            output_json.write_text(json.dumps(creative_memory, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            write_creative_tab_payload(output_tab_json, build_creative_tab_payload(creative_memory))
        print(f"[lab] wrote: {output_json}")
        print(f"[lab] wrote: {output_tab_json}")

        if args.save_evidence or telemetry_data or frame_evidence_data:
            evidence_path = output_dir / "pipeline-evidence.json"
            stage_timings = timer.as_dict()
            frame_mode = _frame_evidence_mode_label(args.pipeline)
            cache_summary = _cache_summary(telemetry_data)
            evidence_payload = {
                "acoustic": acoustic,
                "speech": audio_research.speech,
                "songRecognition": audio_research.song,
                "telemetry": telemetry_data,
                "frameEvidence": frame_evidence_data,
                "contractRepair": contract_repair,
                "finalValidation": {"ok": final_validation.ok, "errors": final_validation.errors},
                "stageTimings": stage_timings,
                "frameEvidenceMode": frame_mode,
                "cacheSummary": cache_summary,
                "analysisPreset": getattr(args, "analysis_preset", None),
                "fusionProfile": args.fusion_profile,
            }
            evidence_path.write_text(json.dumps(evidence_payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(f"[lab] wrote: {evidence_path}")

        if args.print_json:
            print(json.dumps(creative_memory, indent=2, ensure_ascii=False))
        return 0
    finally:
        if not cleanup_done and not args.keep_temp:
            cleanup_temp(temp_path, args.keep_temp, acquisition, extra_paths=created_media_paths)


def selected_local_file_arg(args: argparse.Namespace) -> Optional[Path]:
    if args.video and args.file:
        raise SystemExit("Use either positional video input or --file, not both.")
    return args.file or args.video


def validate_local_video(video_path: Path) -> None:
    if not video_path.exists():
        raise SystemExit(f"Media not found: {video_path}")
    if video_path.suffix.lower() not in ACCEPTED_MEDIA_EXTENSIONS:
        raise SystemExit(f"Expected one of {sorted(ACCEPTED_MEDIA_EXTENSIONS)}, got: {video_path.suffix}")


def normalize_provider(provider: str) -> str:
    if provider == "gemma":
        return "google-genai"
    return provider


def cleanup_temp(
    temp_path: Path,
    keep_temp: bool,
    acquisition: Dict[str, Any],
    *,
    extra_paths: Optional[Sequence[Path]] = None,
) -> bool:
    if keep_temp:
        print(f"[lab] kept temp artifacts: {temp_path}")
        return True

    shutil.rmtree(temp_path, ignore_errors=True)

    leftovers: List[Path] = []
    if temp_path.exists():
        leftovers.append(temp_path)
    for path in extra_paths or []:
        if path.exists():
            leftovers.append(path)

    if leftovers:
        leftover_str = ", ".join(str(p) for p in leftovers)
        warning = f"Cleanup incomplete: temp paths still present after rmtree: {leftover_str}"
        print(f"[lab] cleanup warning: {warning}", file=sys.stderr)
        issues = acquisition.setdefault("cleanupIssues", [])
        if isinstance(issues, list) and warning not in issues:
            issues.append(warning)
        # Do NOT stamp mediaDeletedAt — the claim would be false.
        return False

    mark_media_deleted(acquisition)
    print("[lab] temp artifacts deleted")
    return True


def load_creator_context(path: Optional[Path], creator_name: Optional[str], creator_handle: Optional[str]) -> Dict[str, Any]:
    context: Dict[str, Any] = {}
    if path:
        resolved = path.expanduser().resolve()
        if not resolved.exists():
            raise SystemExit(f"Creator context file not found: {resolved}")
        text = resolved.read_text(encoding="utf-8").strip()
        if text:
            try:
                loaded = json.loads(text)
                context["file"] = str(resolved)
                context["data"] = loaded
            except json.JSONDecodeError:
                context["file"] = str(resolved)
                context["notes"] = text
    if creator_name:
        context["creatorName"] = creator_name
    if creator_handle:
        context["creatorHandle"] = creator_handle
    return context


def select_model_frames(frames: List[MediaAsset], limit: int) -> List[MediaAsset]:
    if limit <= 0 or len(frames) <= limit:
        return frames
    sorted_frames = sorted(
        frames,
        key=lambda frame: (
            frame.start_sec if frame.start_sec is not None else float("inf"),
            frame.label,
        ),
    )
    if limit == 1:
        return [sorted_frames[0]]
    selected_indexes = {round(index * (len(sorted_frames) - 1) / (limit - 1)) for index in range(limit)}
    selected = [frame for index, frame in enumerate(sorted_frames) if index in selected_indexes]
    return selected[:limit]


def select_fast_preset_frames(frames: List[MediaAsset], duration_sec: float) -> List[MediaAsset]:
    """Fast preset frame selection: first ~0s, early hook 1-3s, end 70-90% of duration.

    Why: at 3 frames, evenly-spaced sampling (0/mid/end) often lands on a plain middle beat
    rather than the hook reveal. Biasing the middle frame into the 1-3s hook window and the
    end frame into the payoff window preserves the most diagnostic moments of a short social
    video while still staying within 3 model calls.
    """
    if not frames:
        return []
    sorted_frames = sorted(
        frames,
        key=lambda frame: (
            frame.start_sec if frame.start_sec is not None else float("inf"),
            frame.label,
        ),
    )
    if duration_sec <= 0:
        return sorted_frames[: min(3, len(sorted_frames))]
    targets = [
        0.0,
        min(2.0, max(duration_sec - 0.1, 0.0)),
        max(0.0, duration_sec * 0.8),
    ]
    picked: List[MediaAsset] = []
    used: set = set()
    for target in targets:
        best_idx = -1
        best_distance = float("inf")
        for idx, frame in enumerate(sorted_frames):
            if idx in used or frame.start_sec is None:
                continue
            distance = abs(frame.start_sec - target)
            if distance < best_distance:
                best_distance = distance
                best_idx = idx
        if best_idx >= 0:
            picked.append(sorted_frames[best_idx])
            used.add(best_idx)
    if not picked:
        return sorted_frames[: min(3, len(sorted_frames))]
    return picked


def apply_speed_preset(args: argparse.Namespace) -> None:
    """Resolve preset defaults into args, respecting explicit flags.

    Order of precedence (highest wins):
      1. Explicit CLI flags (``--pipeline``, ``--fusion-profile``, etc.)
      2. ``--frame-evidence-mode`` per-frame|batch alias (fills pipeline only)
      3. ``--speed-preset`` (pipeline + frames + side)
      4. ``--analysis-preset`` (everything above + fusion profile + scene frames + contact sheet + cache)
      5. Historical defaults
    """
    # Fill in argparse defaults the legacy test helper does not know about.
    for attr, default in (
        ("analysis_preset", None),
        ("frame_evidence_mode", None),
        ("fusion_profile", None),
        ("scene_frames", _scene_frames_default()),
        ("no_contact_sheet", False),
        ("no_frame_cache", False),
        ("frame_cache_readonly", False),
    ):
        if not hasattr(args, attr):
            setattr(args, attr, default)

    analysis_preset_name = getattr(args, "analysis_preset", None)
    analysis_preset = ANALYSIS_PRESETS.get(analysis_preset_name) if analysis_preset_name else None

    # Analysis preset may raise a speed_preset default.
    if analysis_preset and args.speed_preset is None and analysis_preset.get("speed_preset"):
        args.speed_preset = analysis_preset["speed_preset"]

    preset_name = args.speed_preset
    preset = SPEED_PRESETS.get(preset_name) if preset_name else None

    # --frame-evidence-mode is an alias for --pipeline — it only sets pipeline when
    # --pipeline wasn't set explicitly. Analysis preset's frame_evidence_mode feeds
    # into this mechanism too.
    if args.pipeline is None:
        mode = getattr(args, "frame_evidence_mode", None)
        if mode is None and analysis_preset:
            mode = analysis_preset.get("frame_evidence_mode")
        if mode:
            args.pipeline = FRAME_EVIDENCE_MODE_TO_PIPELINE[mode]

    if args.pipeline is None:
        args.pipeline = preset["pipeline"] if preset else "two-pass"
    if args.max_model_frames is None:
        args.max_model_frames = preset["max_model_frames"] if preset else 0
    if args.max_frame_side is None:
        args.max_frame_side = preset["max_frame_side"] if preset else 960

    if args.fusion_profile is None:
        if analysis_preset and analysis_preset.get("fusion_profile"):
            args.fusion_profile = analysis_preset["fusion_profile"]
        else:
            args.fusion_profile = "full"

    if analysis_preset:
        if analysis_preset.get("scene_frames") is not None and args.scene_frames == _scene_frames_default():
            args.scene_frames = analysis_preset["scene_frames"]
        if analysis_preset.get("no_contact_sheet") and not args.no_contact_sheet:
            args.no_contact_sheet = True
        # enable_frame_cache is a hint: only flips --no-frame-cache=False when the
        # user didn't explicitly disable it.
        if analysis_preset.get("enable_frame_cache"):
            if args.no_frame_cache:
                # explicit disable wins
                pass


def _frame_evidence_mode_label(pipeline: Optional[str]) -> str:
    if pipeline == "batch-frame-evidence":
        return "batch"
    if pipeline == "two-pass":
        return "per-frame"
    return pipeline or "unknown"


def _cache_summary(telemetry: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Pull cache + call counts out of telemetry into a stable top-level shape.

    Why: efficiency-report.json consumers should not have to re-derive these from
    raw call lists. Exposing them here makes the cross-run benchmark table trivial.
    """
    tel = telemetry or {}
    hits = int(tel.get("visionCacheHits") or 0)
    misses = int(tel.get("visionCacheMisses") or 0)
    actual = int(tel.get("visionCallsActuallyMade") or 0)
    return {
        "cacheHits": hits,
        "cacheMisses": misses,
        "actualVisionCalls": actual,
        "skippedVisionCallsFromCache": hits,
        "secondsSavedEstimate": float(tel.get("secondsSavedEstimate") or 0.0),
    }


def _scene_frames_default() -> int:
    """Sentinel matching the argparse default for --scene-frames.

    Kept in one place so apply_speed_preset can distinguish "user accepted the default"
    from "user typed --scene-frames 8". We can't inspect argparse provenance cleanly,
    so we use value-equality — acceptable because 8 is the historical default.
    """
    return 8


def build_frame_cache(args: argparse.Namespace, temp_root: Path) -> FrameCache:
    if args.no_frame_cache:
        return FrameCache.disabled()
    cache_dir = args.frame_cache_dir
    if cache_dir is None:
        cache_dir = temp_root.parent / ".cache" / "frame-evidence"
    else:
        cache_dir = cache_dir.expanduser().resolve()
    readonly = bool(getattr(args, "frame_cache_readonly", False))
    cache = FrameCache(cache_dir, enabled=True, readonly=readonly)
    if args.clear_frame_cache:
        if readonly:
            print("[lab] frame-cache clear skipped: --frame-cache-readonly is set")
        else:
            removed = cache.clear()
            print(f"[lab] frame-cache cleared: removed {removed} entries at {cache_dir}")
    return cache


def compute_post_key(acquisition: Dict[str, Any], source_file_value: str) -> str:
    platform = acquisition.get("platform") if isinstance(acquisition, dict) else None
    external_id = acquisition.get("externalId") if isinstance(acquisition, dict) else None
    if platform and external_id:
        return f"{platform}:{external_id}"
    source_url = acquisition.get("sourceUrl") if isinstance(acquisition, dict) else None
    if source_url:
        return str(source_url)
    return source_file_value


def require_tool(name: str) -> None:
    if shutil.which(name) is None:
        raise SystemExit(f"Missing required tool on PATH: {name}")


def run_command(args: Sequence[str], *, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)


def inspect_video(video_path: Path, ffprobe_path: Optional[str]) -> VideoMetadata:
    if ffprobe_path:
        proc = run_command(
            [
                ffprobe_path,
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(video_path),
            ]
        )
        payload = json.loads(proc.stdout or "{}")
        streams = payload.get("streams", [])
        video_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
        audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
        duration = parse_float(payload.get("format", {}).get("duration")) or parse_float(video_stream.get("duration")) or 0.0
        fps = parse_fps(video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate"))
        return VideoMetadata(
            duration_sec=duration,
            width=parse_int(video_stream.get("width")),
            height=parse_int(video_stream.get("height")),
            fps=fps,
            has_audio=audio_stream is not None,
            raw=payload,
        )

    proc = run_command(["ffmpeg", "-hide_banner", "-i", str(video_path)], check=False)
    text = proc.stderr + "\n" + proc.stdout
    duration = parse_ffmpeg_duration(text)
    width, height = parse_ffmpeg_dimensions(text)
    fps = parse_ffmpeg_fps(text)
    return VideoMetadata(
        duration_sec=duration,
        width=width,
        height=height,
        fps=fps,
        has_audio="Audio:" in text,
        raw={"ffmpeg_stderr": text},
    )


def extract_frames(
    *,
    video_path: Path,
    temp_path: Path,
    metadata: VideoMetadata,
    dense_hook_window: float,
    dense_hook_step: float,
    overview_frames: int,
    scene_frames: int,
    scene_threshold: float,
    max_frame_side: int,
) -> List[MediaAsset]:
    frames_dir = temp_path / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    duration = max(metadata.duration_sec, 0.0)
    sampled: List[Tuple[str, float]] = []
    if duration > 0:
        hook_end = min(dense_hook_window, duration)
        t = 0.0
        while t <= hook_end + 0.001:
            sampled.append(("dense_hook", round(t, 3)))
            t += dense_hook_step

        for index, time_sec in enumerate(even_times(duration, overview_frames)):
            sampled.append(("overview", round(time_sec, 3)))
    else:
        sampled.append(("dense_hook", 0.0))

    deduped = dedupe_times(sampled, min_gap=0.25)
    assets: List[MediaAsset] = []
    for index, (strategy, time_sec) in enumerate(deduped, start=1):
        out = frames_dir / f"{index:03d}_{strategy}_{time_sec:.2f}s.jpg"
        ok = extract_single_frame(video_path, out, time_sec, max_frame_side)
        if ok:
            assets.append(
                MediaAsset(
                    path=out,
                    kind="image",
                    label=f"frame_{index:03d}",
                    start_sec=time_sec,
                    strategy=strategy,
                    mime_type="image/jpeg",
                )
            )

    if scene_frames > 0:
        scene_assets = extract_scene_frames(
            video_path=video_path,
            frames_dir=frames_dir,
            existing_count=len(assets),
            max_scene_frames=scene_frames,
            threshold=scene_threshold,
            max_frame_side=max_frame_side,
        )
        assets.extend(scene_assets)

    return assets


def extract_single_frame(video_path: Path, out: Path, time_sec: float, max_frame_side: int) -> bool:
    vf = f"scale={max_frame_side}:{max_frame_side}:force_original_aspect_ratio=decrease,setsar=1"
    proc = run_command(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{max(time_sec, 0.0):.3f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-vf",
            vf,
            str(out),
        ],
        check=False,
    )
    return proc.returncode == 0 and out.exists() and out.stat().st_size > 0


def extract_scene_frames(
    *,
    video_path: Path,
    frames_dir: Path,
    existing_count: int,
    max_scene_frames: int,
    threshold: float,
    max_frame_side: int,
) -> List[MediaAsset]:
    scene_dir = frames_dir / "scene"
    scene_dir.mkdir(exist_ok=True)
    pattern = scene_dir / "scene_%03d.jpg"
    vf = (
        f"select='gt(scene,{threshold})',showinfo,"
        f"scale={max_frame_side}:{max_frame_side}:force_original_aspect_ratio=decrease,setsar=1"
    )
    proc = run_command(
        [
            "ffmpeg",
            "-hide_banner",
            "-y",
            "-i",
            str(video_path),
            "-vf",
            vf,
            "-vsync",
            "vfr",
            "-frames:v",
            str(max_scene_frames),
            str(pattern),
        ],
        check=False,
    )
    if proc.returncode != 0:
        return []

    times = [parse_float(match) for match in re.findall(r"pts_time:([0-9.]+)", proc.stderr)]
    scene_files = sorted(scene_dir.glob("scene_*.jpg"))[:max_scene_frames]
    assets: List[MediaAsset] = []
    for offset, path in enumerate(scene_files, start=1):
        final_index = existing_count + offset
        start_sec = times[offset - 1] if offset - 1 < len(times) else None
        label_time = f"{start_sec:.2f}s" if start_sec is not None else "unknown"
        renamed = frames_dir / f"{final_index:03d}_scene_change_{label_time}.jpg"
        shutil.move(str(path), str(renamed))
        assets.append(
            MediaAsset(
                path=renamed,
                kind="image",
                label=f"frame_{final_index:03d}",
                start_sec=start_sec,
                strategy="scene_change",
                mime_type="image/jpeg",
            )
        )
    shutil.rmtree(scene_dir, ignore_errors=True)
    return assets


def extract_audio(
    *,
    video_path: Path,
    temp_path: Path,
    metadata: VideoMetadata,
    audio_duration: float,
    hook_audio_duration: float,
) -> Tuple[List[MediaAsset], List[str]]:
    notes: List[str] = []
    if not metadata.has_audio:
        return [], ["No audio stream was detected."]

    audio_dir = temp_path / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    clips: List[MediaAsset] = []

    if audio_duration > 0:
        out = audio_dir / "audio_first_30s_mono_16k.wav"
        clip_duration = clamp_clip_duration(metadata.duration_sec, audio_duration)
        ok = extract_audio_clip(video_path, out, 0.0, clip_duration)
        if ok:
            clips.append(
                MediaAsset(
                    path=out,
                    kind="audio",
                    label="audio_first_30s",
                    start_sec=0.0,
                    duration_sec=clip_duration,
                    strategy="first_30_seconds",
                    mime_type="audio/wav",
                )
            )
        else:
            notes.append("Could not extract first audio window.")

    if hook_audio_duration > 0:
        out = audio_dir / "audio_hook_mono_16k.wav"
        clip_duration = clamp_clip_duration(metadata.duration_sec, hook_audio_duration)
        ok = extract_audio_clip(video_path, out, 0.0, clip_duration)
        if ok:
            clips.append(
                MediaAsset(
                    path=out,
                    kind="audio",
                    label="audio_hook",
                    start_sec=0.0,
                    duration_sec=clip_duration,
                    strategy="hook_window",
                    mime_type="audio/wav",
                )
            )
        else:
            notes.append("Could not extract hook audio window.")

    return clips, notes


def clamp_clip_duration(video_duration: float, requested_duration: float) -> float:
    if video_duration > 0:
        return max(0.1, min(video_duration, requested_duration))
    return requested_duration


def extract_audio_clip(video_path: Path, out: Path, start_sec: float, duration_sec: float) -> bool:
    proc = run_command(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{start_sec:.3f}",
            "-i",
            str(video_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-t",
            f"{duration_sec:.3f}",
            str(out),
        ],
        check=False,
    )
    return proc.returncode == 0 and out.exists() and out.stat().st_size > 0


def make_contact_sheet(frames: List[MediaAsset], temp_path: Path, output_path: Path, max_frame_side: int) -> None:
    sheet_dir = temp_path / "contact-sheet-src"
    sheet_dir.mkdir(parents=True, exist_ok=True)
    for index, frame in enumerate(frames, start=1):
        shutil.copy2(frame.path, sheet_dir / f"sheet_{index:03d}.jpg")

    cols = min(4, max(1, len(frames)))
    rows = max(1, math.ceil(len(frames) / cols))
    vf = f"scale={max_frame_side}:{max_frame_side}:force_original_aspect_ratio=decrease,tile={cols}x{rows}:padding=8:margin=8:color=white"
    proc = run_command(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-framerate",
            "1",
            "-i",
            str(sheet_dir / "sheet_%03d.jpg"),
            "-vf",
            vf,
            "-frames:v",
            "1",
            str(output_path),
        ],
        check=False,
    )
    if proc.returncode != 0:
        print(f"[lab] contact sheet failed: {proc.stderr.strip()}", file=sys.stderr)


def render_prompt(
    video_path: Path,
    metadata: VideoMetadata,
    frames: List[MediaAsset],
    audio_assets: List[MediaAsset],
    audio_notes: List[str],
    *,
    acquisition: Dict[str, Any],
    source_file_value: str,
    audio_research: AudioResearchResult,
    creator_context: Dict[str, Any],
    extracted_frame_count: int,
) -> str:
    frame_manifest = [
        {
            "label": frame.label,
            "strategy": frame.strategy,
            "timeSec": frame.start_sec,
        }
        for frame in frames
    ]
    audio_manifest = [
        {
            "label": audio.label,
            "strategy": audio.strategy,
            "startSec": audio.start_sec,
            "durationSec": audio.duration_sec,
        }
        for audio in audio_assets
    ]

    schema = required_schema_example()
    account_context = {
        "source": source_file_value,
        "acquisition": {
            "platform": acquisition.get("platform"),
            "uploader": acquisition.get("uploader"),
            "title": acquisition.get("title"),
            "externalId": acquisition.get("externalId"),
            "sourceUrl": acquisition.get("sourceUrl"),
        },
        "creatorContext": creator_context,
    }
    return textwrap.dedent(
        f"""
        You are analyzing a short social video for a product research harness called Gemma Video Creative Analysis Lab.

        Your job is creative intelligence for creators, not polished copywriting.
        Study the sampled frames in order, use any audio research context, and produce a useful structured memory for a future app.

        Analysis priorities:
        1. Identify the actual post format, not a generic category. Examples: performance clip, meme, studio walkthrough, gear tour, behind the scenes, vlog.
        2. Explain the hook in concrete terms: what appears first, when the premise becomes clear, and why a fan would keep watching.
        3. Build a moment map from observable evidence. Each moment should name what changed visually or narratively.
        4. Extract creative DNA: subject matter, setting, visual style, camera/edit behavior, readable on-screen text, and CTA.
        5. Fill productUsefulness with honest research notes: what was reliable, vague, hallucination-prone, and app-feature-worthy.
        6. Recommend next creative moves that are specific to this post, not generic creator advice.

        Critical uncertainty rules:
        - Do not invent exact song titles, exact brands, exact people, exact locations, exact objects, or exact product models unless you are visually or audibly confident.
        - Use "unknown" or "unclear" when evidence is not strong.
        - Do not identify a person from face alone. You may use creator/account metadata as context, but phrase it as account context unless explicit evidence confirms the person.
        - If account context says the creator is Elias Thorne and the post appears to show a musician, you may say "likely the creator/account owner" only when the visual role matches the account context.
        - For music, describe energy, genre/vibe, vocals/instrumental, and timing. Do not name copyrighted songs unless actual recognition evidence is provided.
        - Separate reliable observations from vague guesses in productUsefulness.
        - If audio is absent or unclear, say so.
        - Return JSON only. No Markdown fences. No commentary outside JSON.
        - Do not add top-level keys that are not in the required output shape.
        - Do not leave productUsefulness arrays empty. If something is not reliable, say so.
        - Do not describe audio as heard unless audio was attached or audio research context provides evidence.

        Allowed values:
        - creativeVerdict.format: gear tour, performance clip, behind the scenes, studio walkthrough, vlog, meme, other
        - hook.assessment: strong, medium, weak
        - repeatability: high, medium, low
        - momentMap[].confidence: high, medium, low
        - audioIntelligence.energy: low, medium, high
        - songRecognition.status: not_attempted, recognized, no_match
        - nextCreativeMoves[].priority: high, medium, low

        Account/source context:
        {json.dumps(account_context, indent=2)}

        Source file name: {video_path.name}
        Metadata:
        {json.dumps(metadata_summary(metadata), indent=2)}

        Frame manifest for frames attached to the model, in the same order as attached images:
        {json.dumps(frame_manifest, indent=2)}

        Frame counts:
        {json.dumps({"extractedFrameCount": extracted_frame_count, "modelFrameCount": len(frames)}, indent=2)}

        Audio manifest, in the same order as attached audio clips:
        {json.dumps(audio_manifest, indent=2)}

        Audio extraction notes:
        {json.dumps(audio_notes, indent=2)}

        Audio research context:
        {json.dumps(audio_research.as_prompt_context(), indent=2)}

        Before writing JSON, internally check:
        - Did the format match the visible content?
        - Did you rely on account context or visual evidence for identity claims?
        - Did you avoid song/brand/person hallucinations?
        - Did productUsefulness explain what can and cannot be trusted?

        Required output shape:
        {json.dumps(schema, indent=2)}
        """
    ).strip()


def call_model(
    *,
    provider: str,
    model_id: str,
    prompt: str,
    frames: List[MediaAsset],
    audios: List[MediaAsset],
    temperature: float,
    ollama_url: str,
    ollama_num_ctx: int,
    metadata: VideoMetadata,
    video_path: Path,
) -> ModelResult:
    if provider == "mock":
        return ModelResult(
            text=json.dumps(mock_analysis(model_id, metadata, video_path, len(frames), bool(audios))),
            audio_sent=False,
            provider_notes=["Mock provider used. No Gemma model call was made."],
        )
    if provider == "google-genai":
        return call_google_genai(model_id, prompt, frames, audios, temperature)
    if provider == "ollama":
        return call_ollama(model_id, prompt, frames, audios, temperature, ollama_url, ollama_num_ctx)
    raise ValueError(f"Unknown provider: {provider}")


def call_google_genai(
    model_id: str,
    prompt: str,
    frames: List[MediaAsset],
    audios: List[MediaAsset],
    temperature: float,
) -> ModelResult:
    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except Exception as exc:
        raise SystemExit(
            "Missing google-genai. Install with `python3 -m pip install -e .[google]` "
            "or run with `--provider mock`."
        ) from exc

    api_key = os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise SystemExit("Set GOOGLE_API_KEY or GEMINI_API_KEY, or use `--provider mock`.")

    client = genai.Client(api_key=api_key)

    def build_parts(include_audio: bool) -> List[Any]:
        parts: List[Any] = [types.Part.from_text(text=prompt)]
        for frame in frames:
            label = f"\nAttached {frame.label}: strategy={frame.strategy}, timeSec={frame.start_sec}\n"
            parts.append(types.Part.from_text(text=label))
            parts.append(types.Part.from_bytes(data=frame.path.read_bytes(), mime_type=frame.mime_type))
        if include_audio:
            for audio in audios:
                label = (
                    f"\nAttached {audio.label}: strategy={audio.strategy}, "
                    f"startSec={audio.start_sec}, durationSec={audio.duration_sec}\n"
                )
                parts.append(types.Part.from_text(text=label))
                parts.append(types.Part.from_bytes(data=audio.path.read_bytes(), mime_type=audio.mime_type))
        return parts

    config = types.GenerateContentConfig(
        temperature=temperature,
        response_mime_type="application/json",
    )

    try:
        response = client.models.generate_content(
            model=model_id,
            contents=[types.Content(role="user", parts=build_parts(include_audio=bool(audios)))],
            config=config,
        )
        return ModelResult(text=response.text or "{}", audio_sent=bool(audios), provider_notes=[])
    except Exception as exc:
        if not audios:
            raise
        print(f"[lab] model rejected audio or failed with audio; retrying frames-only: {exc}", file=sys.stderr)
        response = client.models.generate_content(
            model=model_id,
            contents=[
                types.Content(
                    role="user",
                    parts=build_parts(include_audio=False)
                    + [
                        types.Part.from_text(
                            text=(
                                "\nAudio clips were extracted, but this provider/model call failed when audio was attached. "
                                "Complete audioIntelligence using only visual evidence and mark uncertainty."
                            )
                        )
                    ],
                )
            ],
            config=config,
        )
        return ModelResult(
            text=response.text or "{}",
            audio_sent=False,
            provider_notes=["Audio clips were extracted, but the model call failed with audio attached; retried frames-only."],
        )


def call_ollama(
    model_id: str,
    prompt: str,
    frames: List[MediaAsset],
    audios: List[MediaAsset],
    temperature: float,
    ollama_url: str,
    ollama_num_ctx: int,
) -> ModelResult:
    image_payloads = [base64.b64encode(frame.path.read_bytes()).decode("ascii") for frame in frames]
    audio_note = ""
    provider_notes: List[str] = []
    if audios:
        audio_note = (
            "\n\nProvider note: Ollama chat image payloads do not include audio in this harness. "
            "Audio clips were extracted but not sent. Mark audio conclusions as unknown unless visible evidence supports them."
        )
        provider_notes.append("Ollama provider is image-only in this harness; extracted audio was not sent to the model.")

    options: Dict[str, Any] = {"temperature": temperature}
    if ollama_num_ctx > 0:
        options["num_ctx"] = ollama_num_ctx
    body = {
        "model": model_id,
        "stream": False,
        "format": "json",
        "options": options,
        "messages": [
            {
                "role": "user",
                "content": prompt + audio_note,
                "images": image_payloads,
            }
        ],
    }
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        ollama_url.rstrip("/") + "/api/chat",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        raise SystemExit(f"Ollama request failed. Is Ollama running at {ollama_url}? {exc}") from exc

    text = payload.get("message", {}).get("content") or "{}"
    return ModelResult(text=text, audio_sent=False, provider_notes=provider_notes)


def parse_model_json(text: str) -> Dict[str, Any]:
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

    match = re.search(r"\{.*\}", clean, flags=re.S)
    if match:
        value = json.loads(match.group(0))
        if isinstance(value, dict):
            return value
    raise SystemExit("Model did not return parseable JSON.")


def normalize_creative_memory(
    payload: Dict[str, Any],
    *,
    video_path: Path,
    metadata: VideoMetadata,
    analyzed_at: str,
    model_id: str,
    frame_count: int,
    extracted_frame_count: int,
    audio_included: bool,
    provider_notes: List[str],
    acquisition: Dict[str, Any],
    source_file_value: str,
    audio_research: AudioResearchResult,
    media_kind: Optional[MediaKind] = None,
    acoustic: Optional[Dict[str, Any]] = None,
    fusion_profile: str = "full",
) -> Dict[str, Any]:
    base = required_schema_example()
    payload = convert_extra_suggestions(payload)
    merged = deep_merge_defaults(payload, base)
    merged["source"] = {
        "file": source_file_value,
        "durationSec": round(metadata.duration_sec, 3),
        "analyzedAt": analyzed_at,
        "modelId": model_id,
        "frameCount": frame_count,
        "extractedFrameCount": extracted_frame_count,
        "audioIncluded": audio_included,
        "mediaKind": media_kind.as_dict() if media_kind else {"kind": "video", "reason": "default"},
        "acquisition": acquisition,
    }
    issues = merged.setdefault("audioIntelligence", {}).setdefault("issues", [])
    if not isinstance(issues, list):
        issues = [str(issues)]
        merged["audioIntelligence"]["issues"] = issues
    for note in provider_notes:
        if note and note not in issues:
            issues.append(note)
    apply_audio_research(merged, audio_research)
    ensure_song_recognition_defaults(merged)
    repair_report = hard_repair_creative_memory(merged)
    coerce_enums(merged)
    if fusion_profile == "creative-tab":
        generate_deterministic_product_usefulness(
            merged,
            acoustic=acoustic,
            audio_research=audio_research,
            media_kind=media_kind,
            frame_count=frame_count,
        )
    else:
        fill_product_usefulness_defaults(merged)
    lock_deterministic_audio_fields(merged, acoustic)
    pruned = prune_top_level_fields(merged)
    # Stash the repair report on a private attribute so the caller can surface it into
    # pipeline-evidence.json without polluting the schema-validated creative-memory.json.
    pruned["__contract_repair__"] = repair_report.as_dict()
    return pruned


def lock_deterministic_audio_fields(payload: Dict[str, Any], acoustic: Optional[Dict[str, Any]]) -> None:
    """Hard-overwrite model-generated audio fields with deterministic acoustic analysis.

    Why: the model only sees a still-frame evidence fragment of audio context and can drift
    (e.g. returning energy=low when acoustic RMS clearly indicates high). Deterministic
    librosa features are authoritative; the model output for these fields is advisory only.
    """
    if not isinstance(acoustic, dict) or not acoustic.get("available"):
        return
    audio = payload.setdefault("audioIntelligence", {})
    energy_label = acoustic.get("energyLabel")
    if energy_label in {"low", "medium", "high"}:
        audio["energy"] = energy_label
    payoff = acoustic.get("payoffMomentSec")
    if payoff is not None:
        try:
            audio["payoffMomentSec"] = round(float(payoff), 3)
        except (TypeError, ValueError):
            pass


def deep_merge_defaults(value: Any, default: Any) -> Any:
    if isinstance(default, dict):
        if not isinstance(value, dict):
            value = {}
        merged = dict(value)
        for key, default_value in default.items():
            merged[key] = deep_merge_defaults(merged.get(key), default_value)
        return merged
    if isinstance(default, list):
        return value if isinstance(value, list) else default
    return value if value is not None else default


def ensure_song_recognition_defaults(payload: Dict[str, Any]) -> None:
    audio = payload.setdefault("audioIntelligence", {})
    song = audio.setdefault("songRecognition", {})
    defaults = {
        "status": "not_attempted",
        "provider": None,
        "title": None,
        "artist": None,
        "confidence": None,
    }
    for key, value in defaults.items():
        song.setdefault(key, value)


def apply_audio_research(payload: Dict[str, Any], audio_research: AudioResearchResult) -> None:
    audio = payload.setdefault("audioIntelligence", {})
    speech = audio_research.speech
    transcript = speech.get("transcript")
    if transcript:
        audio["speechDetected"] = True
        if not audio.get("transcriptSummary") or audio.get("transcriptSummary") == "unknown":
            audio["transcriptSummary"] = truncate_text(str(transcript), 800)
    song = audio_research.song
    if song.get("status") in {"recognized", "no_match"}:
        audio["songRecognition"] = {
            "status": song.get("status"),
            "provider": song.get("provider"),
            "title": song.get("title"),
            "artist": song.get("artist"),
            "confidence": song.get("confidence"),
        }
    issues = audio.setdefault("issues", [])
    if not isinstance(issues, list):
        issues = [str(issues)]
        audio["issues"] = issues
    for note in audio_research.notes:
        if note and note not in issues:
            issues.append(note)


def convert_extra_suggestions(payload: Dict[str, Any]) -> Dict[str, Any]:
    suggestions = payload.get("creativeSuggestions")
    moves = payload.get("nextCreativeMoves")
    if isinstance(suggestions, list) and (not isinstance(moves, list) or is_default_move_list(moves)):
        converted = []
        for suggestion in suggestions[:5]:
            if isinstance(suggestion, str) and suggestion.strip():
                converted.append({"priority": "medium", "action": suggestion.strip(), "why": "Suggested by model as a next creative move."})
        if converted:
            payload["nextCreativeMoves"] = converted
    return payload


def is_default_move_list(value: Any) -> bool:
    if not isinstance(value, list) or not value:
        return True
    return all(isinstance(item, dict) and item.get("action") in {None, "", "unknown"} for item in value)


def prune_top_level_fields(payload: Dict[str, Any]) -> Dict[str, Any]:
    allowed = set(required_schema_example().keys())
    return {key: value for key, value in payload.items() if key in allowed}


def fill_product_usefulness_defaults(payload: Dict[str, Any]) -> None:
    usefulness = payload.setdefault("productUsefulness", {})
    defaults = {
        "whatWasReliable": ["The model did not provide explicit reliability notes; manual review is needed."],
        "whatWasVague": ["The model did not provide explicit vagueness notes; manual review is needed."],
        "whatHallucinatedOrNeedsVerification": ["Check identity, exact objects, brands, and audio claims before productizing."],
        "recommendedAppFeatures": ["Require model self-assessment fields before showing this analysis in-app."],
    }
    for key, fallback in defaults.items():
        value = usefulness.get(key)
        if not isinstance(value, list) or not value:
            usefulness[key] = fallback


def generate_deterministic_product_usefulness(
    payload: Dict[str, Any],
    *,
    acoustic: Optional[Dict[str, Any]],
    audio_research: AudioResearchResult,
    media_kind: Optional[MediaKind],
    frame_count: int,
) -> None:
    """Build productUsefulness from observable, non-model signals.

    Used when --fusion-profile=creative-tab drops productUsefulness from the model ask.
    The resulting sentences are grounded in lab-side ground truth (ffprobe, librosa,
    yt-dlp, speech provider status, song recognition status) rather than model opinion.
    """
    reliable: List[str] = []
    vague: List[str] = []
    verify: List[str] = []
    features: List[str] = []

    kind = media_kind.kind if media_kind else "video"
    reliable.append(f"Media kind detected as {kind} via ffprobe/frame analysis.")
    reliable.append(f"Frame extraction produced {frame_count} model-frame(s) sampled deterministically.")

    if isinstance(acoustic, dict) and acoustic.get("available"):
        energy = acoustic.get("energyLabel") or "unknown"
        rms = acoustic.get("rmsMean")
        payoff = acoustic.get("payoffMomentSec")
        parts = [f"energy={energy}"]
        if rms is not None:
            parts.append(f"rms={rms}")
        if payoff is not None:
            parts.append(f"payoffSec={payoff}")
        reliable.append(
            "Deterministic acoustic features (librosa) locked audioIntelligence.energy: "
            + ", ".join(parts)
            + "."
        )
    else:
        vague.append("Acoustic features unavailable; audioIntelligence.energy relies on model inference.")

    speech = audio_research.speech if audio_research else {}
    speech_status = speech.get("status") if isinstance(speech, dict) else None
    speech_provider = speech.get("provider") if isinstance(speech, dict) else None
    if speech_status == "ok":
        reliable.append(
            f"Speech transcript present (provider={speech_provider or 'unknown'}); speechDetected is authoritative."
        )
    elif speech_status in {"skipped", "no_speech_provider", None}:
        vague.append("Speech transcription was not run; speechDetected relies on model cue only.")
    else:
        vague.append(
            f"Speech transcription status={speech_status}; transcriptSummary may be incomplete."
        )

    song = audio_research.song if audio_research else {}
    song_status = song.get("status") if isinstance(song, dict) else None
    song_provider = song.get("provider") if isinstance(song, dict) else None
    if song_status == "recognized":
        reliable.append(
            f"Song recognized via {song_provider or 'unknown'}: title/artist are provider-confirmed."
        )
    elif song_status == "no_match":
        reliable.append(
            f"Song recognition ran ({song_provider or 'unknown'}) and returned no_match; title/artist are null by contract."
        )
    else:
        vague.append("Song recognition was not attempted; musicDetected relies on acoustic/model cue.")

    moments = payload.get("momentMap") if isinstance(payload, dict) else []
    if isinstance(moments, list) and moments:
        low_conf = sum(1 for m in moments if isinstance(m, dict) and m.get("confidence") == "low")
        if low_conf:
            vague.append(
                f"{low_conf} of {len(moments)} momentMap entries are tagged confidence=low; treat those as inferred."
            )

    verdict = payload.get("creativeVerdict") if isinstance(payload, dict) else {}
    if isinstance(verdict, dict):
        fan_trigger = verdict.get("fanTriggerHypothesis")
        if isinstance(fan_trigger, str) and fan_trigger.strip().lower() in {"", "unknown", "unclear"}:
            vague.append("creativeVerdict.fanTriggerHypothesis is unknown; the hook narrative is inferred.")

    dna = payload.get("creativeDNA") if isinstance(payload, dict) else {}
    if isinstance(dna, dict):
        subjects = dna.get("subjects")
        if isinstance(subjects, list) and subjects:
            verify.append(
                "creativeDNA.subjects are model-inferred labels; confirm identity claims against account/creator context before surfacing."
            )
        on_screen = dna.get("onScreenText")
        if isinstance(on_screen, list) and on_screen:
            verify.append(
                "creativeDNA.onScreenText transcribes visible overlays; verify against the contact sheet for accuracy."
            )

    features.append("Surface acoustic.energy and songRecognition.status as authoritative badges.")
    features.append("Treat momentMap, creativeVerdict.summary, and nextCreativeMoves as advisory copy, not badges.")
    features.append("Gate any field render on finalValidation.ok; when false, show a diagnostic state.")

    if not reliable:
        reliable.append("Lab ran deterministic extraction (ffprobe + frame sampling) successfully.")
    if not vague:
        vague.append("No model-originated fields flagged as vague by deterministic checks this run.")
    if not verify:
        verify.append("No model-originated identity or text claims present that require verification.")

    usefulness = payload.setdefault("productUsefulness", {})
    usefulness["whatWasReliable"] = reliable
    usefulness["whatWasVague"] = vague
    usefulness["whatHallucinatedOrNeedsVerification"] = verify
    usefulness["recommendedAppFeatures"] = features


def truncate_text(value: str, limit: int) -> str:
    value = value.strip()
    if len(value) <= limit:
        return value
    return value[: limit - 3].rstrip() + "..."


def coerce_enums(payload: Dict[str, Any]) -> None:
    verdict = payload.setdefault("creativeVerdict", {})
    verdict["format"] = enum_value(
        verdict.get("format"),
        ["gear tour", "performance clip", "behind the scenes", "studio walkthrough", "vlog", "meme", "other"],
        "other",
    )
    verdict["repeatability"] = enum_value(verdict.get("repeatability"), ["high", "medium", "low"], "low")
    hook = verdict.setdefault("hook", {})
    hook["assessment"] = enum_value(hook.get("assessment"), ["strong", "medium", "weak"], "weak")

    for moment in payload.get("momentMap", []):
        if isinstance(moment, dict):
            moment["confidence"] = enum_value(moment.get("confidence"), ["high", "medium", "low"], "low")

    audio = payload.setdefault("audioIntelligence", {})
    audio["energy"] = enum_value(audio.get("energy"), ["low", "medium", "high"], "low")
    song = audio.setdefault("songRecognition", {})
    song["status"] = enum_value(song.get("status"), ["not_attempted", "recognized", "no_match"], "not_attempted")

    for move in payload.get("nextCreativeMoves", []):
        if isinstance(move, dict):
            move["priority"] = enum_value(move.get("priority"), ["high", "medium", "low"], "medium")


def enum_value(value: Any, allowed: List[str], fallback: str) -> str:
    if isinstance(value, str):
        normalized = value.strip().lower()
        for option in allowed:
            if normalized == option:
                return option
    return fallback


def mock_analysis(
    model_id: str,
    metadata: VideoMetadata,
    video_path: Path,
    frame_count: int,
    audio_included: bool,
) -> Dict[str, Any]:
    duration = round(metadata.duration_sec, 3)
    return {
        "source": {
            "file": str(video_path),
            "durationSec": duration,
            "analyzedAt": datetime.now(timezone.utc).isoformat(),
            "modelId": model_id,
            "frameCount": frame_count,
            "audioIncluded": audio_included,
        },
        "creativeVerdict": {
            "summary": "Mock analysis only. Extraction, schema normalization, cleanup, and output writing were exercised, but no visual or audio intelligence was generated.",
            "format": "other",
            "hook": {
                "startsAtSec": 0,
                "clearAtSec": 0,
                "assessment": "weak",
                "reason": "Mock provider cannot inspect frames or audio.",
            },
            "fanTriggerHypothesis": "unknown",
            "repeatability": "low",
        },
        "momentMap": [
            {
                "startSec": 0,
                "endSec": min(3, duration),
                "title": "Extraction smoke test",
                "visuals": "unknown",
                "audio": "unknown",
                "creativeImportance": "Confirms media extraction and JSON persistence only.",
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
            "issues": ["Mock provider did not analyze audio."],
            "songRecognition": {
                "status": "not_attempted",
                "provider": None,
                "title": None,
                "artist": None,
                "confidence": None,
            },
        },
        "productUsefulness": {
            "whatWasReliable": ["Metadata extraction", "Frame extraction", "Audio extraction when a stream exists", "Cleanup behavior", "JSON persistence"],
            "whatWasVague": ["All creative judgments because mock provider was used"],
            "whatHallucinatedOrNeedsVerification": [],
            "recommendedAppFeatures": ["Keep this as a pipeline smoke test before real model calls"],
        },
        "nextCreativeMoves": [
            {
                "priority": "high",
                "action": "Run again with --provider google-genai and an audio-capable Gemma model.",
                "why": "The mock run cannot evaluate creative usefulness.",
            }
        ],
    }


def required_schema_example() -> Dict[str, Any]:
    return {
        "source": {
            "file": "",
            "durationSec": 0,
            "analyzedAt": "",
            "modelId": "",
            "frameCount": 0,
            "extractedFrameCount": 0,
            "audioIncluded": False,
            "mediaKind": {
                "kind": "video",
                "reason": "default",
                "effectiveFps": None,
                "frameCount": None,
                "uniqueFrameCount": None,
                "hasAudio": False,
            },
            "acquisition": {
                "provider": "local",
                "status": "local_file",
                "sourceUrl": None,
                "downloadedAt": None,
                "mediaDeletedAt": None,
                "extractor": None,
                "platform": "local_file",
                "externalId": None,
                "title": None,
                "uploader": None,
                "durationSec": None,
                "temporaryFileBytes": 0,
                "error": None,
                "webpageUrl": None,
                "thumbnail": None,
                "ext": None,
                "width": None,
                "height": None,
            },
        },
        "creativeVerdict": {
            "summary": "unknown",
            "format": "other",
            "hook": {
                "startsAtSec": 0,
                "clearAtSec": 0,
                "assessment": "weak",
                "reason": "unknown",
            },
            "fanTriggerHypothesis": "unknown",
            "repeatability": "low",
        },
        "momentMap": [
            {
                "startSec": 0,
                "endSec": 3,
                "title": "unknown",
                "visuals": "unknown",
                "audio": "unknown",
                "creativeImportance": "unknown",
                "confidence": "low",
            }
        ],
        "creativeDNA": {
            "subjects": [],
            "formatTags": [],
            "visualStyle": [],
            "setting": [],
            "cameraAndEdit": [],
            "onScreenText": [],
            "cta": {
                "present": False,
                "description": "unknown",
            },
        },
        "audioIntelligence": {
            "speechDetected": False,
            "transcriptSummary": "unknown",
            "musicDetected": False,
            "energy": "low",
            "payoffMomentSec": None,
            "issues": [],
            "songRecognition": {
                "status": "not_attempted",
                "provider": None,
                "title": None,
                "artist": None,
                "confidence": None,
            },
        },
        "productUsefulness": {
            "whatWasReliable": [],
            "whatWasVague": [],
            "whatHallucinatedOrNeedsVerification": [],
            "recommendedAppFeatures": [],
        },
        "nextCreativeMoves": [],
    }


def metadata_summary(metadata: VideoMetadata) -> Dict[str, Any]:
    return {
        "durationSec": round(metadata.duration_sec, 3),
        "width": metadata.width,
        "height": metadata.height,
        "fps": metadata.fps,
        "hasAudio": metadata.has_audio,
    }


def even_times(duration: float, count: int) -> Iterable[float]:
    if duration <= 0 or count <= 0:
        return []
    return [min(duration, ((index + 0.5) * duration) / count) for index in range(count)]


def dedupe_times(samples: List[Tuple[str, float]], min_gap: float) -> List[Tuple[str, float]]:
    result: List[Tuple[str, float]] = []
    for strategy, time_sec in sorted(samples, key=lambda item: (item[1], item[0] != "dense_hook")):
        if not result or abs(time_sec - result[-1][1]) >= min_gap:
            result.append((strategy, time_sec))
    return result


def parse_float(value: Any) -> Optional[float]:
    try:
        if value is None:
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_int(value: Any) -> Optional[int]:
    try:
        if value is None:
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def parse_fps(value: Optional[str]) -> Optional[float]:
    if not value or value == "0/0":
        return None
    if "/" in value:
        left, right = value.split("/", 1)
        numerator = parse_float(left)
        denominator = parse_float(right)
        if numerator is not None and denominator:
            return round(numerator / denominator, 3)
    parsed = parse_float(value)
    return round(parsed, 3) if parsed is not None else None


def parse_ffmpeg_duration(text: str) -> float:
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
    if not match:
        return 0.0
    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def parse_ffmpeg_dimensions(text: str) -> Tuple[Optional[int], Optional[int]]:
    match = re.search(r"Video:.*?(\d{2,5})x(\d{2,5})", text)
    if not match:
        return None, None
    return int(match.group(1)), int(match.group(2))


def parse_ffmpeg_fps(text: str) -> Optional[float]:
    match = re.search(r"(\d+(?:\.\d+)?)\s*fps", text)
    if not match:
        return None
    return parse_float(match.group(1))


def slugify(value: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", value.strip()).strip("-._")
    return slug or "video"


if __name__ == "__main__":
    raise SystemExit(main())
