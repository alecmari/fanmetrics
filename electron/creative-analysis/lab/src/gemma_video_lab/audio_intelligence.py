from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence


@dataclass
class AudioResearchResult:
    speech: Dict[str, Any]
    song: Dict[str, Any]
    notes: List[str]

    def as_prompt_context(self) -> Dict[str, Any]:
        return {
            "speech": self.speech,
            "songRecognition": self.song,
            "notes": self.notes,
        }


def analyze_audio_research(
    audio_paths: Sequence[Path],
    *,
    speech_provider: str,
    song_provider: str,
    temp_path: Path,
) -> AudioResearchResult:
    audio_path = next((path for path in audio_paths if path.exists() and path.stat().st_size > 0), None)
    notes: List[str] = []

    if audio_path is None:
        # Distinguish "checked, none found" from "provider unavailable / not
        # configured." Renderers should treat these as different states; the
        # blanket "No speech" / "No music" string is reserved for cases where
        # a provider actually ran and returned an empty result.
        if speech_provider == "none":
            speech_error = "speech not checked: provider disabled"
        else:
            speech_error = "speech not checked: no audio clip extracted"
        if song_provider == "none":
            song_error = "song not checked: provider disabled"
        else:
            song_error = "song not checked: no audio clip extracted"

        note_list: List[str] = []
        if speech_provider == "none":
            note_list.append("Speech not checked: provider disabled")
        else:
            note_list.append("Speech not checked: no audio clip extracted")
        if song_provider == "none":
            note_list.append("Song not checked: provider disabled")
        else:
            note_list.append("Song not checked: no audio clip extracted")

        return AudioResearchResult(
            speech=speech_payload("not_attempted", speech_provider, error=speech_error),
            song=song_payload("not_attempted", song_provider, error=song_error),
            notes=note_list,
        )

    speech = transcribe_speech(audio_path, speech_provider, temp_path)
    song = recognize_song(audio_path, song_provider)
    if speech.get("error"):
        notes.append(f"Speech provider note: {speech['error']}")
    if song.get("error"):
        notes.append(f"Song provider note: {song['error']}")
    return AudioResearchResult(speech=speech, song=song, notes=notes)


def transcribe_speech(audio_path: Path, provider: str, temp_path: Path) -> Dict[str, Any]:
    # Use a predictable "speech provider unavailable: ..." prefix so the
    # renderer/service can branch on it rather than parsing free-form text.
    if provider == "none":
        return speech_payload(
            "not_attempted",
            provider,
            error="speech not checked: provider disabled",
        )
    if provider == "auto":
        if _faster_whisper_available():
            return transcribe_with_faster_whisper(audio_path)
        if shutil.which("whisper"):
            return transcribe_with_openai_whisper_cli(audio_path, temp_path)
        if shutil.which("whisper-cli"):
            return transcribe_with_whisper_cpp(audio_path, temp_path)
        return speech_payload(
            "unavailable",
            provider,
            error=(
                "speech provider unavailable: no speech backend found. "
                "Install faster-whisper (pip install faster-whisper), or `whisper`, or `whisper-cli`."
            ),
        )
    if provider == "faster-whisper":
        if _faster_whisper_available():
            return transcribe_with_faster_whisper(audio_path)
        return speech_payload(
            "unavailable",
            provider,
            error="speech provider unavailable: faster-whisper is not installed (pip install faster-whisper).",
        )
    if provider == "whisper-cli":
        if shutil.which("whisper"):
            return transcribe_with_openai_whisper_cli(audio_path, temp_path)
        return speech_payload(
            "unavailable",
            provider,
            error="speech provider unavailable: `whisper` command was not found on PATH.",
        )
    if provider == "whisper-cpp":
        if shutil.which("whisper-cli"):
            return transcribe_with_whisper_cpp(audio_path, temp_path)
        return speech_payload(
            "unavailable",
            provider,
            error="speech provider unavailable: `whisper-cli` command was not found on PATH.",
        )
    return speech_payload(
        "unavailable",
        provider,
        error=f"speech provider unavailable: unsupported provider {provider!r}",
    )


def _faster_whisper_available() -> bool:
    try:
        import faster_whisper  # noqa: F401
        return True
    except ImportError:
        return False


def transcribe_with_faster_whisper(audio_path: Path) -> Dict[str, Any]:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError as exc:
        return speech_payload("unavailable", "faster-whisper", error=f"faster-whisper import failed: {exc}")
    try:
        model = WhisperModel("base", device="cpu", compute_type="int8")
        segments, info = model.transcribe(
            str(audio_path),
            beam_size=1,
            temperature=0.0,
            vad_filter=True,
            condition_on_previous_text=False,
            no_speech_threshold=0.55,
        )
        parts = []
        segment_list = []
        for seg in segments:
            txt = (seg.text or "").strip()
            if not txt:
                continue
            parts.append(txt)
            segment_list.append({"startSec": round(float(seg.start or 0.0), 2), "endSec": round(float(seg.end or 0.0), 2), "text": txt})
        transcript = " ".join(parts).strip()
        payload = speech_payload("transcribed" if transcript else "no_speech", "faster-whisper", transcript=transcript)
        payload["language"] = getattr(info, "language", None)
        payload["languageProbability"] = round(float(getattr(info, "language_probability", 0.0) or 0.0), 3)
        payload["segments"] = segment_list[:40]
        return payload
    except Exception as exc:
        return speech_payload("failed", "faster-whisper", error=f"{exc.__class__.__name__}: {exc}")


def transcribe_with_openai_whisper_cli(audio_path: Path, temp_path: Path) -> Dict[str, Any]:
    out_dir = temp_path / "speech"
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "whisper",
        str(audio_path),
        "--model",
        "base",
        "--output_format",
        "txt",
        "--output_dir",
        str(out_dir),
    ]
    proc = run_command(cmd, timeout_sec=300)
    transcript = read_first_text(out_dir)
    if proc.returncode == 0 and transcript:
        return speech_payload("transcribed", "whisper-cli", transcript=transcript)
    return speech_payload(
        "failed",
        "whisper-cli",
        error=(proc.stderr or proc.stdout or "Whisper CLI produced no transcript.").strip(),
    )


def transcribe_with_whisper_cpp(audio_path: Path, temp_path: Path) -> Dict[str, Any]:
    out_base = temp_path / "speech" / "whisper-cpp"
    out_base.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["whisper-cli", "-f", str(audio_path), "-otxt", "-of", str(out_base)]
    proc = run_command(cmd, timeout_sec=300)
    transcript_path = out_base.with_suffix(".txt")
    transcript = transcript_path.read_text(encoding="utf-8").strip() if transcript_path.exists() else ""
    if proc.returncode == 0 and transcript:
        return speech_payload("transcribed", "whisper-cpp", transcript=transcript)
    return speech_payload(
        "failed",
        "whisper-cpp",
        error=(proc.stderr or proc.stdout or "whisper-cli produced no transcript.").strip(),
    )


def recognize_song(audio_path: Path, provider: str) -> Dict[str, Any]:
    if provider == "none":
        return song_payload("not_attempted", provider)
    if provider == "shazamkit":
        return song_payload(
            "not_attempted",
            provider,
            error="ShazamKit needs a native macOS bridge; the lab interface is reserved but no bridge is wired yet.",
        )
    if provider == "shazamio":
        return recognize_with_shazamio(audio_path)
    return song_payload("not_attempted", provider, error=f"Unsupported song provider: {provider}")


def recognize_with_shazamio(audio_path: Path) -> Dict[str, Any]:
    try:
        from shazamio import Shazam  # type: ignore
    except Exception as exc:
        return song_payload("not_attempted", "shazamio", error=f"shazamio is not installed: {exc.__class__.__name__}")

    async def run() -> Dict[str, Any]:
        shazam = Shazam()
        return await shazam.recognize(str(audio_path))

    try:
        result = asyncio.run(run())
    except Exception as exc:
        return song_payload("failed", "shazamio", error=str(exc) or exc.__class__.__name__)

    track = result.get("track") if isinstance(result, dict) else None
    if not isinstance(track, dict):
        return song_payload("no_match", "shazamio")
    title = track.get("title")
    artist = track.get("subtitle")
    if not title and not artist:
        return song_payload("no_match", "shazamio")
    return song_payload("recognized", "shazamio", title=title, artist=artist, confidence=None, raw=compact_json(result))


def speech_payload(status: str, provider: str, transcript: Optional[str] = None, error: Optional[str] = None) -> Dict[str, Any]:
    return {
        "status": status,
        "provider": provider,
        "transcript": transcript,
        "error": error,
    }


def song_payload(
    status: str,
    provider: str,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    confidence: Optional[float] = None,
    error: Optional[str] = None,
    raw: Optional[str] = None,
) -> Dict[str, Any]:
    return {
        "status": status,
        "provider": provider,
        "title": title,
        "artist": artist,
        "confidence": confidence,
        "error": error,
        "raw": raw,
    }


def read_first_text(out_dir: Path) -> str:
    for path in sorted(out_dir.glob("*.txt")):
        text = path.read_text(encoding="utf-8").strip()
        if text:
            return text
    return ""


def run_command(args: Sequence[str], timeout_sec: int) -> subprocess.CompletedProcess:
    return subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, timeout=timeout_sec)


def compact_json(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text[:4000]
