from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".gif"}


@dataclass
class MediaKind:
    kind: str  # "video" | "slideshow" | "photo"
    reason: str
    effective_fps: Optional[float]
    frame_count: Optional[int]
    unique_frame_count: Optional[int]
    has_audio: bool

    def as_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "reason": self.reason,
            "effectiveFps": self.effective_fps,
            "frameCount": self.frame_count,
            "uniqueFrameCount": self.unique_frame_count,
            "hasAudio": self.has_audio,
        }


def detect_media_kind(
    video_path: Path,
    *,
    duration_sec: float,
    fps: Optional[float],
    has_audio: bool,
    acquisition_files: Optional[List[Path]] = None,
) -> MediaKind:
    """Classify a downloaded/local media file as video, slideshow, or photo.

    Uses (in order):
      1. File extension (images -> photo).
      2. Acquisition file set (multiple images -> slideshow).
      3. ffprobe nb_read_frames + duration + fps heuristics.
      4. ffmpeg mpdecimate to count unique frames (cheap for short clips).
    """
    suffix = video_path.suffix.lower()
    if suffix in IMAGE_EXTENSIONS:
        return MediaKind(
            kind="photo",
            reason=f"file extension {suffix} is a still image",
            effective_fps=None,
            frame_count=1,
            unique_frame_count=1,
            has_audio=False,
        )

    if acquisition_files:
        image_files = [p for p in acquisition_files if p.suffix.lower() in IMAGE_EXTENSIONS]
        if len(image_files) >= 2:
            return MediaKind(
                kind="slideshow",
                reason=f"acquisition returned {len(image_files)} images",
                effective_fps=None,
                frame_count=len(image_files),
                unique_frame_count=len(image_files),
                has_audio=has_audio,
            )

    nb_frames, probe_reason = _probe_frame_count(video_path)

    if nb_frames is not None and nb_frames <= 1:
        return MediaKind(
            kind="photo",
            reason=f"media has <= 1 frame ({probe_reason})",
            effective_fps=0.0,
            frame_count=nb_frames,
            unique_frame_count=nb_frames,
            has_audio=has_audio,
        )

    effective_fps = _effective_fps(duration=duration_sec, nb_frames=nb_frames, fallback_fps=fps)

    unique = None
    if duration_sec > 0 and duration_sec <= 60.0:
        unique = _count_unique_frames_via_mpdecimate(video_path)

    slideshow_signals: List[str] = []
    if effective_fps is not None and effective_fps < 2.0:
        slideshow_signals.append(f"effective_fps={effective_fps:.2f}")
    if nb_frames is not None and nb_frames < 20 and duration_sec > 0 and nb_frames / duration_sec < 3.0:
        slideshow_signals.append(f"nb_frames={nb_frames} over {duration_sec:.2f}s")
    if unique is not None and unique <= 6 and duration_sec > 2.0:
        slideshow_signals.append(f"only {unique} unique frames via mpdecimate")

    if len(slideshow_signals) >= 2 or (unique is not None and unique <= 4 and duration_sec >= 1.5):
        return MediaKind(
            kind="slideshow",
            reason="; ".join(slideshow_signals) or "low temporal variation",
            effective_fps=effective_fps,
            frame_count=nb_frames,
            unique_frame_count=unique,
            has_audio=has_audio,
        )

    return MediaKind(
        kind="video",
        reason=f"effective_fps={effective_fps if effective_fps is not None else 'unknown'}, unique_frames={unique}",
        effective_fps=effective_fps,
        frame_count=nb_frames,
        unique_frame_count=unique,
        has_audio=has_audio,
    )


def _probe_frame_count(video_path: Path) -> tuple[Optional[int], str]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None, "ffprobe unavailable"
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-count_frames",
                "-show_entries",
                "stream=nb_read_frames,nb_frames,duration",
                "-print_format",
                "json",
                str(video_path),
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
        data = json.loads(proc.stdout or "{}")
    except Exception:
        return None, "ffprobe failed"
    streams = data.get("streams") or []
    if not streams:
        return 0, "no video stream"
    stream = streams[0]
    for key in ("nb_read_frames", "nb_frames"):
        value = stream.get(key)
        if value not in (None, "N/A", ""):
            try:
                return int(value), f"{key}={value}"
            except (TypeError, ValueError):
                continue
    return None, "frame count not reported"


def _effective_fps(*, duration: float, nb_frames: Optional[int], fallback_fps: Optional[float]) -> Optional[float]:
    if nb_frames and duration and duration > 0:
        return round(nb_frames / duration, 3)
    return fallback_fps


def _count_unique_frames_via_mpdecimate(video_path: Path) -> Optional[int]:
    if shutil.which("ffmpeg") is None:
        return None
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-nostats",
                "-loglevel",
                "info",
                "-i",
                str(video_path),
                "-vf",
                "mpdecimate=hi=64*12:lo=64*5:frac=0.33,showinfo",
                "-an",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except Exception:
        return None
    text = (proc.stderr or "") + (proc.stdout or "")
    count = text.count("n:") + text.count(" showinfo ")
    # showinfo prints one line per surviving frame; more reliable to count pts_time
    import re

    matches = re.findall(r"pts_time:([0-9.]+)", text)
    unique = len(set(round(float(t), 3) for t in matches))
    if unique == 0 and count > 0:
        return count
    return unique if unique > 0 else None
