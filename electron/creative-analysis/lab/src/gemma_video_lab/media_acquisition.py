from __future__ import annotations

import json
import re
import shutil
import subprocess
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence
from urllib.parse import urlparse


VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
# `find_downloaded_file` and downstream code use this set to decide which
# extensions count as a successful media artifact. Videos remain preferred
# (see `find_downloaded_file`), but images now resolve cleanly for
# photo/carousel acquisition.
MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | IMAGE_EXTENSIONS

# Carousel cap — TikTok/IG slideshows are usually <=10 images.
MAX_CAROUSEL_IMAGES = 12
# Per-image safety cap so a single bogus URL can't blow our cumulative budget.
MAX_IMAGE_BYTES_HARD_CAP = 32 * 1024 * 1024
# urlopen timeout for image downloads (seconds).
IMAGE_DOWNLOAD_TIMEOUT_SEC = 20

CONTENT_TYPE_TO_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


@dataclass
class AcquisitionOptions:
    provider: str
    temp_path: Path
    max_duration_sec: float
    max_file_mb: float
    cookies_from_browser: Optional[str] = None
    cookies_file: Optional[Path] = None


@dataclass
class AcquisitionResult:
    status: str
    media_path: Optional[Path]
    acquisition: Dict[str, Any]
    created_paths: List[Path]
    error: Optional[str] = None

    @property
    def ok(self) -> bool:
        return self.status in {"downloaded", "local_file"} and self.media_path is not None


def acquire_media_from_url(url: str, options: AcquisitionOptions) -> AcquisitionResult:
    if options.provider != "yt-dlp":
        return failed_acquisition(url, options.provider, f"Unsupported download provider: {options.provider}")
    return acquire_with_ytdlp(url, options)


def local_file_acquisition(file_path: Path) -> Dict[str, Any]:
    return {
        "provider": "local",
        "status": "local_file",
        "sourceUrl": None,
        "downloadedAt": None,
        "mediaDeletedAt": None,
        "extractor": None,
        "platform": "local_file",
        "externalId": None,
        "title": file_path.name,
        "uploader": None,
        "durationSec": None,
        "temporaryFileBytes": 0,
        "error": None,
        "webpageUrl": None,
        "thumbnail": None,
        "ext": file_path.suffix.lstrip(".").lower() or None,
        "width": None,
        "height": None,
    }


def mark_media_deleted(acquisition: Dict[str, Any], when: Optional[str] = None) -> Dict[str, Any]:
    if acquisition.get("status") == "downloaded":
        acquisition["mediaDeletedAt"] = when or utc_now()
    return acquisition


def acquisition_slug(acquisition: Dict[str, Any], fallback: str) -> str:
    parts = [
        acquisition.get("platform"),
        acquisition.get("uploader"),
        acquisition.get("title"),
        acquisition.get("externalId"),
    ]
    candidate = "-".join(str(part) for part in parts if part)
    return slugify(candidate or fallback)


def url_slug(url: str) -> str:
    clean = re.sub(r"^https?://", "", url.strip(), flags=re.I)
    return slugify(clean)[:96] or "url-download"


def acquire_with_ytdlp(url: str, options: AcquisitionOptions) -> AcquisitionResult:
    try:
        import yt_dlp  # type: ignore
    except Exception as exc:
        return failed_acquisition(
            url,
            "yt-dlp",
            "Missing yt-dlp. Install with `python3 -m pip install -e .` or `python3 -m pip install yt-dlp`.",
            exc,
        )

    download_dir = options.temp_path / "download"
    download_dir.mkdir(parents=True, exist_ok=True)
    outtmpl = str(download_dir / "source.%(ext)s")
    max_bytes = int(max(options.max_file_mb, 0) * 1024 * 1024)

    ydl_opts: Dict[str, Any] = {
        "format": "bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b",
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "overwrites": True,
    }
    if max_bytes > 0:
        ydl_opts["max_filesize"] = max_bytes
    if options.cookies_file:
        ydl_opts["cookiefile"] = str(options.cookies_file.expanduser().resolve())
    if options.cookies_from_browser:
        ydl_opts["cookiesfrombrowser"] = (options.cookies_from_browser,)

    created_paths: List[Path] = []
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            raw_info = ydl.extract_info(url, download=False)
            info = first_video_info(raw_info)
            kind = classify_info(raw_info, info)
            duration = parse_float(info.get("duration"))
            acquisition = acquisition_from_info(
                info,
                source_url=url,
                provider="yt-dlp",
                status="downloaded",
                downloaded_at=None,
                temporary_file_bytes=0,
                error=None,
            )
            if options.max_duration_sec > 0 and duration is not None and duration > options.max_duration_sec:
                acquisition["status"] = "skipped"
                acquisition["error"] = (
                    f"Media duration {duration:.1f}s exceeds --max-duration-sec {options.max_duration_sec:.1f}s."
                )
                return AcquisitionResult("skipped", None, acquisition, created_paths, acquisition["error"])

            if kind in {"photo", "slideshow"}:
                # Skip yt-dlp's video-format download path entirely; materialize
                # image assets directly from metadata. Keeps videos on the
                # original code path and only widens what acquisition accepts.
                return _acquire_images_from_metadata(
                    raw_info=raw_info,
                    info=info,
                    url=url,
                    options=options,
                    download_dir=download_dir,
                    kind=kind,
                    max_bytes=max_bytes,
                )

            downloaded = ydl.extract_info(url, download=True)
            downloaded = first_video_info(downloaded)

        media_path = find_downloaded_file(downloaded, download_dir)
        if media_path is None:
            acquisition["status"] = "failed"
            acquisition["error"] = "yt-dlp completed but no downloaded media file was found."
            return AcquisitionResult("failed", None, acquisition, created_paths, acquisition["error"])

        created_paths.append(media_path)
        compatible_path = ensure_mp4_compatible(media_path, download_dir)
        if compatible_path != media_path:
            created_paths.append(compatible_path)
            media_path = compatible_path

        size_bytes = media_path.stat().st_size if media_path.exists() else 0
        acquisition = acquisition_from_info(
            downloaded,
            source_url=url,
            provider="yt-dlp",
            status="downloaded",
            downloaded_at=utc_now(),
            temporary_file_bytes=size_bytes,
            error=None,
        )
        if max_bytes > 0 and size_bytes > max_bytes:
            acquisition["status"] = "skipped"
            acquisition["error"] = (
                f"Downloaded media size {size_bytes / 1024 / 1024:.1f} MB exceeds --max-file-mb {options.max_file_mb:.1f} MB."
            )
            return AcquisitionResult("skipped", None, acquisition, created_paths, acquisition["error"])
        return AcquisitionResult("downloaded", media_path, acquisition, created_paths)
    except Exception as exc:
        message = str(exc) or exc.__class__.__name__
        # yt-dlp historically raises "There is no video in this post" for IG
        # photos/carousels. We classify that ahead of the download call now,
        # but if the caller-facing yt-dlp version reorders things we still
        # surface a clearer hint instead of leaking the raw extractor message.
        lower = message.lower()
        if "no video" in lower or "no video in this post" in lower:
            message = (
                "Acquisition gap: post has no video; photo/slideshow detection "
                "did not classify it ahead of download. Original yt-dlp message: "
                + message
            )
        status = "skipped" if "max-filesize" in lower or "larger than max" in lower else "failed"
        acquisition = failed_acquisition(url, "yt-dlp", message, exc).acquisition
        acquisition["status"] = status
        return AcquisitionResult(status, None, acquisition, created_paths, message)


def first_video_info(info: Dict[str, Any]) -> Dict[str, Any]:
    entries = info.get("entries")
    if entries is not None:
        for entry in entries:
            if isinstance(entry, dict):
                return entry
    return info


def acquisition_from_info(
    info: Dict[str, Any],
    *,
    source_url: Optional[str],
    provider: str,
    status: str,
    downloaded_at: Optional[str],
    temporary_file_bytes: int,
    error: Optional[str],
) -> Dict[str, Any]:
    extractor = info.get("extractor") or info.get("extractor_key")
    platform = info.get("extractor_key") or platform_from_extractor(extractor)
    return {
        "provider": provider,
        "status": status,
        "sourceUrl": source_url,
        "downloadedAt": downloaded_at,
        "mediaDeletedAt": None,
        "extractor": extractor,
        "platform": platform,
        "externalId": info.get("id"),
        "title": info.get("title"),
        "uploader": info.get("uploader") or info.get("channel"),
        "durationSec": parse_float(info.get("duration")),
        "temporaryFileBytes": temporary_file_bytes,
        "error": error,
        "webpageUrl": info.get("webpage_url") or source_url,
        "thumbnail": info.get("thumbnail"),
        "ext": info.get("ext"),
        "width": parse_int(info.get("width")),
        "height": parse_int(info.get("height")),
    }


def failed_acquisition(
    url: str,
    provider: str,
    message: str,
    exc: Optional[BaseException] = None,
) -> AcquisitionResult:
    error = message
    if exc and exc.__class__.__name__ not in message:
        error = f"{message} ({exc.__class__.__name__})"
    acquisition = {
        "provider": provider,
        "status": "failed",
        "sourceUrl": url,
        "downloadedAt": None,
        "mediaDeletedAt": None,
        "extractor": None,
        "platform": None,
        "externalId": None,
        "title": None,
        "uploader": None,
        "durationSec": None,
        "temporaryFileBytes": 0,
        "error": error,
        "webpageUrl": url,
        "thumbnail": None,
        "ext": None,
        "width": None,
        "height": None,
    }
    return AcquisitionResult("failed", None, acquisition, [], error)


def find_downloaded_file(info: Dict[str, Any], download_dir: Path) -> Optional[Path]:
    candidates: List[Path] = []
    for item in info.get("requested_downloads") or []:
        if isinstance(item, dict):
            for key in ("filepath", "filename"):
                value = item.get(key)
                if value:
                    candidates.append(Path(value))
    for key in ("filepath", "_filename", "filename"):
        value = info.get(key)
        if value:
            candidates.append(Path(value))

    for candidate in candidates:
        if candidate.exists() and candidate.is_file():
            return candidate

    files = [path for path in download_dir.glob("*") if path.is_file() and path.stat().st_size > 0]
    if not files:
        return None
    # Prefer videos when present (existing behavior); fall back to images for
    # photo/slideshow acquisition before generic mtime selection.
    video_files = [path for path in files if path.suffix.lower() in VIDEO_EXTENSIONS]
    if video_files:
        return max(video_files, key=lambda path: path.stat().st_mtime)
    image_files = [path for path in files if path.suffix.lower() in IMAGE_EXTENSIONS]
    pool = image_files or files
    return max(pool, key=lambda path: path.stat().st_mtime)


def classify_info(raw_info: Dict[str, Any], primary_info: Dict[str, Any]) -> str:
    """Classify yt-dlp metadata as 'video', 'photo', 'slideshow', or 'unknown'.

    Used to route the acquisition path before download. Inspecting metadata
    only — no network calls, no downloads.
    """
    if not isinstance(raw_info, dict):
        return "unknown"

    if _looks_like_video(primary_info):
        return "video"

    entries = raw_info.get("entries")
    if isinstance(entries, list):
        non_empty = [e for e in entries if isinstance(e, dict)]
        if any(_looks_like_video(e) for e in non_empty):
            return "video"
        image_entries = [e for e in non_empty if _looks_like_image(e)]
        if len(image_entries) >= 2:
            return "slideshow"
        if len(image_entries) == 1:
            return "photo"
        # Multiple thumbnails on a playlist also implies a slideshow when no
        # video formats are present.
        if len(non_empty) >= 2 and any(e.get("thumbnails") for e in non_empty):
            return "slideshow"

    if _looks_like_image(primary_info):
        return "photo"

    thumbnails = primary_info.get("thumbnails")
    if isinstance(thumbnails, list) and len(thumbnails) >= 2 and not _has_video_formats(primary_info):
        return "slideshow"

    return "unknown"


def _looks_like_video(info: Dict[str, Any]) -> bool:
    if not isinstance(info, dict):
        return False
    if _has_video_formats(info):
        return True
    ext = (info.get("ext") or "").lower()
    if ext and f".{ext}" in VIDEO_EXTENSIONS:
        return True
    vcodec = (info.get("vcodec") or "").lower()
    if vcodec and vcodec not in {"none", ""}:
        return True
    return False


def _has_video_formats(info: Dict[str, Any]) -> bool:
    formats = info.get("formats")
    if not isinstance(formats, list):
        return False
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        vcodec = (fmt.get("vcodec") or "").lower()
        ext = (fmt.get("ext") or "").lower()
        if vcodec and vcodec not in {"none", ""}:
            return True
        if ext and f".{ext}" in VIDEO_EXTENSIONS:
            return True
    return False


def _looks_like_image(info: Dict[str, Any]) -> bool:
    if not isinstance(info, dict):
        return False
    ext = (info.get("ext") or "").lower()
    if ext and f".{ext}" in IMAGE_EXTENSIONS:
        return True
    if info.get("display_resources") or info.get("display_url"):
        return True
    # If the entry has thumbnails but no video formats, treat as image-like.
    if info.get("thumbnails") and not _has_video_formats(info):
        return True
    if info.get("url") and not _has_video_formats(info):
        candidate_ext = _ext_from_url(info["url"])
        if candidate_ext in IMAGE_EXTENSIONS:
            return True
    return False


def _ext_from_url(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    parsed = urlparse(value)
    suffix = Path(parsed.path).suffix.lower()
    if suffix in IMAGE_EXTENSIONS or suffix in VIDEO_EXTENSIONS:
        return suffix
    return None


def _is_safe_http_url(value: Any) -> bool:
    if not isinstance(value, str) or not value:
        return False
    try:
        parsed = urlparse(value)
    except ValueError:
        return False
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _collect_image_urls(raw_info: Dict[str, Any], primary_info: Dict[str, Any]) -> List[str]:
    """Build an ordered, validated list of HTTP(S) image URLs from metadata."""
    out: List[str] = []
    seen: set = set()

    def push(value: Any) -> None:
        if not _is_safe_http_url(value):
            return
        if value in seen:
            return
        seen.add(value)
        out.append(value)

    entries = raw_info.get("entries") if isinstance(raw_info, dict) else None
    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            push(entry.get("url"))
            push(entry.get("display_url"))
            for thumb in entry.get("thumbnails") or []:
                if isinstance(thumb, dict):
                    push(thumb.get("url"))

    # Primary info (single-photo case)
    push(primary_info.get("url"))
    push(primary_info.get("display_url"))
    for thumb in primary_info.get("thumbnails") or []:
        if isinstance(thumb, dict):
            push(thumb.get("url"))

    return out[:MAX_CAROUSEL_IMAGES]


def _ext_from_response(content_type: Optional[str], url: str) -> str:
    if content_type:
        # Strip parameters like "; charset=..."
        primary = content_type.split(";", 1)[0].strip().lower()
        if primary in CONTENT_TYPE_TO_EXT:
            return CONTENT_TYPE_TO_EXT[primary]
    suffix = _ext_from_url(url)
    if suffix and suffix in IMAGE_EXTENSIONS:
        return suffix
    # Default — surface a note via caller; never trust raw URL paths blindly.
    return ".jpg"


def _download_image(
    url: str,
    dest: Path,
    *,
    cumulative_remaining: int,
) -> int:
    """Stream a single image to disk with a per-file size cap.

    Returns the number of bytes written. Raises on HTTP error or when the
    cap is exceeded.
    """
    per_file_cap = MAX_IMAGE_BYTES_HARD_CAP
    if cumulative_remaining > 0:
        per_file_cap = min(per_file_cap, cumulative_remaining)

    request = urllib.request.Request(url, headers={"User-Agent": "fanmetrics-lab/1.0"})
    written = 0
    with urllib.request.urlopen(request, timeout=IMAGE_DOWNLOAD_TIMEOUT_SEC) as resp:
        with dest.open("wb") as fh:
            while True:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > per_file_cap:
                    raise ValueError(
                        f"image download exceeded per-file cap ({per_file_cap} bytes) for {url}"
                    )
                fh.write(chunk)
    return written


def _acquire_images_from_metadata(
    *,
    raw_info: Dict[str, Any],
    info: Dict[str, Any],
    url: str,
    options: AcquisitionOptions,
    download_dir: Path,
    kind: str,
    max_bytes: int,
) -> AcquisitionResult:
    """Materialize image assets for a photo or carousel/slideshow post.

    Reads metadata-supplied URLs, validates each as http(s), downloads with
    per-file and cumulative byte caps, and returns a downloaded
    AcquisitionResult whose primary path points at the first image.
    """
    image_urls = _collect_image_urls(raw_info, info)
    created_paths: List[Path] = []
    notes: List[str] = []

    if not image_urls:
        acquisition = acquisition_from_info(
            info,
            source_url=url,
            provider="yt-dlp",
            status="failed",
            downloaded_at=None,
            temporary_file_bytes=0,
            error="No downloadable image URLs were found in metadata for photo/slideshow post.",
        )
        acquisition["mediaKindHint"] = kind
        return AcquisitionResult("failed", None, acquisition, created_paths, acquisition["error"])

    cumulative_budget = max_bytes if max_bytes > 0 else 0
    cumulative_written = 0
    primary_path: Optional[Path] = None
    primary_ext: Optional[str] = None
    last_error: Optional[str] = None

    for idx, image_url in enumerate(image_urls):
        # Probe content-type by issuing the GET; we read the header before
        # streaming so the extension is decided up front.
        try:
            request = urllib.request.Request(image_url, headers={"User-Agent": "fanmetrics-lab/1.0"})
            with urllib.request.urlopen(request, timeout=IMAGE_DOWNLOAD_TIMEOUT_SEC) as resp:
                content_type = resp.headers.get("Content-Type") if hasattr(resp, "headers") else None
                ext = _ext_from_response(content_type, image_url)
                if not content_type and not _ext_from_url(image_url):
                    notes.append(f"image #{idx} extension defaulted to .jpg (no content-type, no URL suffix)")
                # Stream after extension decision.
                dest = download_dir / f"source_{idx:02d}{ext}"
                remaining = (cumulative_budget - cumulative_written) if cumulative_budget > 0 else 0
                written = 0
                with dest.open("wb") as fh:
                    per_file_cap = MAX_IMAGE_BYTES_HARD_CAP
                    if remaining > 0:
                        per_file_cap = min(per_file_cap, remaining)
                    while True:
                        chunk = resp.read(64 * 1024)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > per_file_cap:
                            raise ValueError(
                                f"image download exceeded per-file cap ({per_file_cap} bytes) for {image_url}"
                            )
                        fh.write(chunk)
        except (urllib.error.URLError, ValueError, OSError) as exc:
            last_error = f"{exc.__class__.__name__}: {exc}"
            notes.append(f"image #{idx} failed: {last_error}")
            # Clean up any partial file we may have created.
            try:
                if "dest" in locals() and dest.exists():
                    dest.unlink()
            except OSError:
                pass
            continue

        cumulative_written += written
        created_paths.append(dest)
        if primary_path is None:
            primary_path = dest
            primary_ext = ext.lstrip(".")

        if cumulative_budget > 0 and cumulative_written >= cumulative_budget:
            notes.append("cumulative image budget reached; remaining carousel entries skipped")
            break

    if primary_path is None:
        acquisition = acquisition_from_info(
            info,
            source_url=url,
            provider="yt-dlp",
            status="failed",
            downloaded_at=None,
            temporary_file_bytes=0,
            error=last_error or "All candidate image URLs failed to download.",
        )
        acquisition["mediaKindHint"] = kind
        if notes:
            acquisition["notes"] = notes
        return AcquisitionResult("failed", None, acquisition, created_paths, acquisition["error"])

    acquisition = acquisition_from_info(
        info,
        source_url=url,
        provider="yt-dlp",
        status="downloaded",
        downloaded_at=utc_now(),
        temporary_file_bytes=cumulative_written,
        error=None,
    )
    acquisition["mediaKindHint"] = kind
    if primary_ext:
        acquisition["ext"] = primary_ext
    if notes:
        acquisition["notes"] = notes

    return AcquisitionResult("downloaded", primary_path, acquisition, created_paths)


def ensure_mp4_compatible(media_path: Path, download_dir: Path) -> Path:
    suffix = media_path.suffix.lower()
    # Images don't need ffmpeg compatibility processing.
    if suffix in IMAGE_EXTENSIONS:
        return media_path
    if suffix in VIDEO_EXTENSIONS:
        return media_path
    if shutil.which("ffmpeg") is None:
        return media_path

    converted = download_dir / "source_compatible.mp4"
    copy_cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(media_path),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(converted),
    ]
    proc = run_command(copy_cmd)
    if proc.returncode == 0 and converted.exists() and converted.stat().st_size > 0:
        return converted

    transcode_cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(media_path),
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        str(converted),
    ]
    proc = run_command(transcode_cmd)
    if proc.returncode == 0 and converted.exists() and converted.stat().st_size > 0:
        return converted
    return media_path


def run_command(args: Sequence[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)


def write_acquisition_json(path: Path, acquisition: Dict[str, Any], media_metadata: Optional[Dict[str, Any]] = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"acquisition": acquisition}
    if media_metadata is not None:
        payload["mediaMetadata"] = media_metadata
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def platform_from_extractor(extractor: Any) -> Optional[str]:
    if not extractor:
        return None
    return str(extractor).split(":", 1)[0]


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


def slugify(value: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", value.strip()).strip("-._")
    return slug or "download"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()
