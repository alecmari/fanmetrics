"""Tests for media_acquisition photo/carousel handling.

The acquisition layer used to hard-fail Instagram photo and carousel posts
because yt-dlp's video-oriented format string raised
"There is no video in this post." These tests exercise the new metadata-
first classification path:
    - video metadata still routes through the existing yt-dlp download path.
    - image metadata produces a photo acquisition result.
    - carousel/playlist metadata produces a slideshow acquisition result.
    - hostile URLs (data:, file:) are rejected without downloading.

We mock yt-dlp's YoutubeDL and urllib.request.urlopen so no real network
calls happen.
"""

from __future__ import annotations

import io
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict
from unittest import mock

ROOT = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(ROOT))

from gemma_video_lab.media_acquisition import (  # noqa: E402
    AcquisitionOptions,
    acquire_with_ytdlp,
    classify_info,
    find_downloaded_file,
    _collect_image_urls,
    _is_safe_http_url,
)


# ---------- classify_info ----------

class ClassifyInfoTests(unittest.TestCase):
    def test_video_metadata_classifies_as_video(self) -> None:
        info = {
            "ext": "mp4",
            "vcodec": "h264",
            "formats": [{"ext": "mp4", "vcodec": "h264"}],
        }
        self.assertEqual(classify_info(info, info), "video")

    def test_single_image_classifies_as_photo(self) -> None:
        info = {
            "ext": "jpg",
            "url": "https://example.com/photo.jpg",
            "thumbnails": [{"url": "https://example.com/photo.jpg"}],
        }
        self.assertEqual(classify_info(info, info), "photo")

    def test_carousel_playlist_classifies_as_slideshow(self) -> None:
        raw = {
            "_type": "playlist",
            "entries": [
                {"ext": "jpg", "url": "https://example.com/1.jpg", "thumbnails": []},
                {"ext": "jpg", "url": "https://example.com/2.jpg", "thumbnails": []},
                {"ext": "jpg", "url": "https://example.com/3.jpg", "thumbnails": []},
            ],
        }
        primary = raw["entries"][0]
        self.assertEqual(classify_info(raw, primary), "slideshow")

    def test_video_inside_playlist_still_classifies_as_video(self) -> None:
        raw = {
            "_type": "playlist",
            "entries": [
                {"ext": "mp4", "vcodec": "h264", "formats": [{"ext": "mp4", "vcodec": "h264"}]},
            ],
        }
        primary = raw["entries"][0]
        self.assertEqual(classify_info(raw, primary), "video")

    def test_unknown_metadata_returns_unknown(self) -> None:
        self.assertEqual(classify_info({}, {}), "unknown")


# ---------- URL safety ----------

class UrlSafetyTests(unittest.TestCase):
    def test_http_and_https_pass(self) -> None:
        self.assertTrue(_is_safe_http_url("https://example.com/x.jpg"))
        self.assertTrue(_is_safe_http_url("http://example.com/x.jpg"))

    def test_data_scheme_rejected(self) -> None:
        self.assertFalse(_is_safe_http_url("data:image/png;base64,iVBORw0KGgo="))

    def test_file_scheme_rejected(self) -> None:
        self.assertFalse(_is_safe_http_url("file:///etc/passwd"))

    def test_ftp_scheme_rejected(self) -> None:
        self.assertFalse(_is_safe_http_url("ftp://example.com/x.jpg"))

    def test_empty_or_garbage_rejected(self) -> None:
        self.assertFalse(_is_safe_http_url(""))
        self.assertFalse(_is_safe_http_url(None))
        self.assertFalse(_is_safe_http_url("not a url"))


class CollectImageUrlsTests(unittest.TestCase):
    def test_drops_unsafe_urls_and_dedupes(self) -> None:
        raw = {
            "entries": [
                {"url": "https://good.example.com/1.jpg"},
                {"url": "data:image/png;base64,xxx"},
                {"thumbnails": [{"url": "https://good.example.com/1.jpg"}]},
            ],
        }
        primary = {"url": "file:///etc/shadow"}
        urls = _collect_image_urls(raw, primary)
        self.assertEqual(urls, ["https://good.example.com/1.jpg"])

    def test_caps_carousel_at_max(self) -> None:
        raw = {
            "entries": [
                {"url": f"https://example.com/{i}.jpg"} for i in range(50)
            ],
        }
        primary = {}
        urls = _collect_image_urls(raw, primary)
        self.assertLessEqual(len(urls), 12)


# ---------- find_downloaded_file ----------

class FindDownloadedFileTests(unittest.TestCase):
    def test_prefers_video_when_present(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "source.mp4").write_bytes(b"mp4")
            (d / "source.jpg").write_bytes(b"jpg")
            picked = find_downloaded_file({}, d)
            self.assertEqual(picked.name, "source.mp4")

    def test_falls_back_to_image_when_no_video(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "source_00.jpg").write_bytes(b"jpg")
            (d / "source_01.png").write_bytes(b"png")
            picked = find_downloaded_file({}, d)
            self.assertIn(picked.suffix, {".jpg", ".png"})


# ---------- acquire_with_ytdlp routing ----------

class _FakeYDL:
    """Stand-in for yt_dlp.YoutubeDL with controllable extract_info responses."""

    def __init__(self, info_no_download: Dict[str, Any], info_with_download: Dict[str, Any], download_dir: Path):
        self._info_no = info_no_download
        self._info_yes = info_with_download
        self._download_dir = download_dir

    def __enter__(self) -> "_FakeYDL":
        return self

    def __exit__(self, *args: Any) -> None:
        return None

    def extract_info(self, url: str, download: bool = False) -> Dict[str, Any]:
        if download:
            # Simulate yt-dlp writing a video file before returning info.
            (self._download_dir / "source.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42")
            info = dict(self._info_yes)
            info["filepath"] = str(self._download_dir / "source.mp4")
            return info
        return self._info_no


class _FakeResponse:
    """Stand-in for urlopen() returning a fixed body and Content-Type."""

    def __init__(self, body: bytes, content_type: str):
        self._buf = io.BytesIO(body)
        self.headers = {"Content-Type": content_type}

    def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *args: Any) -> None:
        return None


def _make_options(tmp: Path) -> AcquisitionOptions:
    return AcquisitionOptions(
        provider="yt-dlp",
        temp_path=tmp,
        max_duration_sec=600.0,
        max_file_mb=200.0,
    )


def _install_fake_ytdlp(monkeypatch_target_module: str, ydl_factory) -> Any:
    """Inject a fake yt_dlp module into sys.modules.

    `acquire_with_ytdlp` does `import yt_dlp` inside the function, so we
    must patch sys.modules rather than the importing module's attribute.
    Returns a (cleanup, fake_module) pair-style context manager.
    """
    import types
    fake_mod = types.SimpleNamespace()
    fake_mod.YoutubeDL = mock.MagicMock(side_effect=lambda *args, **kwargs: ydl_factory())
    return fake_mod


class _SysModulesPatch:
    """Context manager that swaps `yt_dlp` in sys.modules."""

    def __init__(self, fake_module: Any) -> None:
        self._fake = fake_module
        self._prev: Any = None
        self._had_prev: bool = False

    def __enter__(self) -> "_SysModulesPatch":
        if "yt_dlp" in sys.modules:
            self._prev = sys.modules["yt_dlp"]
            self._had_prev = True
        sys.modules["yt_dlp"] = self._fake
        return self

    def __exit__(self, *args: Any) -> None:
        if self._had_prev:
            sys.modules["yt_dlp"] = self._prev
        else:
            sys.modules.pop("yt_dlp", None)


class AcquireWithYtdlpRoutingTests(unittest.TestCase):
    def test_video_metadata_runs_through_existing_video_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            options = _make_options(base)
            download_dir = base / "download"
            download_dir.mkdir(parents=True, exist_ok=True)
            video_info = {
                "ext": "mp4",
                "vcodec": "h264",
                "formats": [{"ext": "mp4", "vcodec": "h264"}],
                "id": "abc",
                "duration": 12.0,
            }
            fake_mod = _install_fake_ytdlp(
                "gemma_video_lab.media_acquisition",
                lambda: _FakeYDL(video_info, video_info, download_dir),
            )
            with _SysModulesPatch(fake_mod), \
                    mock.patch("gemma_video_lab.media_acquisition.shutil.which", return_value=None), \
                    mock.patch(
                        "gemma_video_lab.media_acquisition.urllib.request.urlopen"
                    ) as urlopen:
                result = acquire_with_ytdlp("https://example.com/v", options)
                # Video path must not invoke the image-download helper.
                urlopen.assert_not_called()

            self.assertEqual(result.status, "downloaded")
            self.assertIsNotNone(result.media_path)
            self.assertEqual(result.media_path.suffix, ".mp4")

    def test_photo_metadata_materializes_image_asset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            options = _make_options(base)
            download_dir = base / "download"
            download_dir.mkdir(parents=True, exist_ok=True)
            photo_info = {
                "ext": "jpg",
                "url": "https://example.com/photo.jpg",
                "thumbnails": [{"url": "https://example.com/photo.jpg"}],
                "id": "p1",
            }
            fake_mod = _install_fake_ytdlp(
                "gemma_video_lab.media_acquisition",
                lambda: _FakeYDL(photo_info, photo_info, download_dir),
            )

            def _fake_urlopen(*args: Any, **_: Any):
                return _FakeResponse(b"\xff\xd8\xff fake jpg bytes", "image/jpeg")

            with _SysModulesPatch(fake_mod), \
                    mock.patch(
                        "gemma_video_lab.media_acquisition.urllib.request.urlopen",
                        side_effect=_fake_urlopen,
                    ):
                result = acquire_with_ytdlp("https://example.com/p", options)

            self.assertEqual(result.status, "downloaded")
            self.assertEqual(result.acquisition.get("mediaKindHint"), "photo")
            self.assertIsNotNone(result.media_path)
            self.assertIn(result.media_path.suffix, {".jpg", ".jpeg"})
            self.assertGreaterEqual(len(result.created_paths), 1)

    def test_carousel_metadata_materializes_multiple_images(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            options = _make_options(base)
            download_dir = base / "download"
            download_dir.mkdir(parents=True, exist_ok=True)
            carousel_info = {
                "_type": "playlist",
                "entries": [
                    {"ext": "jpg", "url": "https://example.com/1.jpg"},
                    {"ext": "jpg", "url": "https://example.com/2.jpg"},
                    {"ext": "jpg", "url": "https://example.com/3.jpg"},
                ],
                "id": "carousel-1",
            }
            primary = carousel_info["entries"][0]
            fake_mod = _install_fake_ytdlp(
                "gemma_video_lab.media_acquisition",
                lambda: _FakeYDL(carousel_info, primary, download_dir),
            )

            def _fake_urlopen(*args: Any, **_: Any):
                return _FakeResponse(b"\xff\xd8\xff fake jpg bytes", "image/jpeg")

            with _SysModulesPatch(fake_mod), \
                    mock.patch(
                        "gemma_video_lab.media_acquisition.urllib.request.urlopen",
                        side_effect=_fake_urlopen,
                    ):
                result = acquire_with_ytdlp("https://example.com/carousel", options)

            self.assertEqual(result.status, "downloaded")
            self.assertEqual(result.acquisition.get("mediaKindHint"), "slideshow")
            self.assertGreaterEqual(len(result.created_paths), 2)

    def test_hostile_url_in_metadata_is_rejected_without_download(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            options = _make_options(base)
            download_dir = base / "download"
            download_dir.mkdir(parents=True, exist_ok=True)
            # The only image URL is a data: scheme — must not be downloaded,
            # and acquisition should report failure cleanly with a hint.
            photo_info = {
                "ext": "jpg",
                "url": "data:image/png;base64,xxx",
                "thumbnails": [{"url": "data:image/png;base64,xxx"}],
                "id": "p1",
            }
            fake_mod = _install_fake_ytdlp(
                "gemma_video_lab.media_acquisition",
                lambda: _FakeYDL(photo_info, photo_info, download_dir),
            )
            with _SysModulesPatch(fake_mod), \
                    mock.patch(
                        "gemma_video_lab.media_acquisition.urllib.request.urlopen"
                    ) as urlopen:
                result = acquire_with_ytdlp("https://example.com/p", options)
                urlopen.assert_not_called()

            self.assertEqual(result.status, "failed")
            self.assertEqual(result.acquisition.get("mediaKindHint"), "photo")
            self.assertIsNotNone(result.error)


if __name__ == "__main__":
    unittest.main()
