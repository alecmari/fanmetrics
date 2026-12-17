from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional


@dataclass
class AcousticFeatures:
    available: bool
    provider: str
    duration_sec: Optional[float] = None
    rms_mean: Optional[float] = None
    rms_peak: Optional[float] = None
    loudness_db: Optional[float] = None
    energy_label: Optional[str] = None
    tempo_bpm: Optional[float] = None
    onset_rate_hz: Optional[float] = None
    zero_crossing_rate: Optional[float] = None
    spectral_centroid_hz: Optional[float] = None
    speech_ratio: Optional[float] = None
    music_likelihood: Optional[str] = None
    payoff_moment_sec: Optional[float] = None
    notes: List[str] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "available": self.available,
            "provider": self.provider,
            "durationSec": _round(self.duration_sec, 3),
            "rmsMean": _round(self.rms_mean, 5),
            "rmsPeak": _round(self.rms_peak, 5),
            "loudnessDb": _round(self.loudness_db, 2),
            "energyLabel": self.energy_label,
            "tempoBpm": _round(self.tempo_bpm, 1),
            "onsetRateHz": _round(self.onset_rate_hz, 3),
            "zeroCrossingRate": _round(self.zero_crossing_rate, 4),
            "spectralCentroidHz": _round(self.spectral_centroid_hz, 1),
            "speechRatio": _round(self.speech_ratio, 3),
            "musicLikelihood": self.music_likelihood,
            "payoffMomentSec": _round(self.payoff_moment_sec, 2),
            "notes": list(self.notes),
        }


def extract_features(audio_path: Optional[Path]) -> AcousticFeatures:
    # `acoustic features unavailable: ...` is a structured prefix consumers
    # can branch on so they can render "music not checked" instead of falsely
    # claiming "no music." `music_likelihood` stays None in unavailable cases.
    if audio_path is None or not audio_path.exists() or audio_path.stat().st_size == 0:
        return AcousticFeatures(
            available=False,
            provider="librosa",
            notes=["acoustic features unavailable: no usable audio clip available"],
        )

    try:
        import numpy as np  # type: ignore
        import librosa  # type: ignore
    except ImportError as exc:
        return AcousticFeatures(
            available=False,
            provider="librosa",
            notes=[
                f"acoustic features unavailable: librosa not installed ({exc.name}); "
                "install with pip install librosa to enable acoustic features."
            ],
        )

    try:
        y, sr = librosa.load(str(audio_path), sr=16000, mono=True)
    except Exception as exc:
        return AcousticFeatures(
            available=False,
            provider="librosa",
            notes=[f"acoustic features unavailable: librosa.load failed: {exc}"],
        )

    if y.size == 0:
        return AcousticFeatures(
            available=False,
            provider="librosa",
            notes=["acoustic features unavailable: audio clip is empty after load"],
        )

    duration = float(len(y)) / float(sr)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=512)[0]
    rms_mean = float(rms.mean()) if rms.size else 0.0
    rms_peak = float(rms.max()) if rms.size else 0.0
    loudness_db = float(20.0 * math.log10(max(rms_mean, 1e-8)))
    energy_label = _energy_label(rms_mean)

    try:
        tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
        tempo_bpm = float(tempo) if tempo else None
    except Exception:
        tempo_bpm = None

    try:
        onsets = librosa.onset.onset_detect(y=y, sr=sr, units="time")
        onset_rate = float(len(onsets)) / duration if duration > 0 else None
    except Exception:
        onset_rate = None

    try:
        zcr = librosa.feature.zero_crossing_rate(y=y, frame_length=2048, hop_length=512)[0]
        zcr_mean = float(zcr.mean()) if zcr.size else None
    except Exception:
        zcr_mean = None

    try:
        centroid = librosa.feature.spectral_centroid(y=y, sr=sr)[0]
        centroid_mean = float(centroid.mean()) if centroid.size else None
    except Exception:
        centroid_mean = None

    speech_ratio = _speech_ratio_estimate(y=y, sr=sr)
    music_likelihood = _music_likelihood(tempo_bpm=tempo_bpm, zcr=zcr_mean, centroid=centroid_mean, speech_ratio=speech_ratio)
    payoff = _peak_energy_time(rms=rms, hop_length=512, sr=sr, duration=duration)

    notes: List[str] = []
    if duration < 2.0:
        notes.append(f"Audio clip is short ({duration:.2f}s); features may be noisy.")

    return AcousticFeatures(
        available=True,
        provider="librosa",
        duration_sec=duration,
        rms_mean=rms_mean,
        rms_peak=rms_peak,
        loudness_db=loudness_db,
        energy_label=energy_label,
        tempo_bpm=tempo_bpm,
        onset_rate_hz=onset_rate,
        zero_crossing_rate=zcr_mean,
        spectral_centroid_hz=centroid_mean,
        speech_ratio=speech_ratio,
        music_likelihood=music_likelihood,
        payoff_moment_sec=payoff,
        notes=notes,
    )


def _energy_label(rms_mean: float) -> str:
    if rms_mean < 0.02:
        return "low"
    if rms_mean < 0.08:
        return "medium"
    return "high"


def _speech_ratio_estimate(*, y, sr: int) -> Optional[float]:
    try:
        import numpy as np  # type: ignore
        import librosa  # type: ignore
    except ImportError:
        return None
    try:
        frame_length = 2048
        hop_length = 512
        rms = librosa.feature.rms(y=y, frame_length=frame_length, hop_length=hop_length)[0]
        if rms.size == 0:
            return None
        threshold = max(0.01, float(np.median(rms)) * 0.7)
        zcr = librosa.feature.zero_crossing_rate(y=y, frame_length=frame_length, hop_length=hop_length)[0]
        if zcr.size == 0:
            return None
        n = min(len(rms), len(zcr))
        voiced = (rms[:n] > threshold) & (zcr[:n] > 0.03) & (zcr[:n] < 0.25)
        return float(np.mean(voiced))
    except Exception:
        return None


def _music_likelihood(
    *,
    tempo_bpm: Optional[float],
    zcr: Optional[float],
    centroid: Optional[float],
    speech_ratio: Optional[float],
) -> Optional[str]:
    if tempo_bpm is None and centroid is None:
        return None
    score = 0
    if tempo_bpm is not None and 60.0 <= tempo_bpm <= 200.0:
        score += 1
    if centroid is not None and centroid > 1200.0:
        score += 1
    if zcr is not None and zcr < 0.15:
        score += 1
    if speech_ratio is not None and speech_ratio < 0.5:
        score += 1
    if score >= 3:
        return "likely"
    if score == 2:
        return "possible"
    return "unlikely"


def _peak_energy_time(*, rms, hop_length: int, sr: int, duration: float) -> Optional[float]:
    try:
        import numpy as np  # type: ignore
    except ImportError:
        return None
    if rms is None or rms.size == 0 or duration <= 0:
        return None
    idx = int(np.argmax(rms))
    t = (idx * hop_length) / float(sr)
    return min(max(t, 0.0), duration)


def _round(value: Optional[float], places: int) -> Optional[float]:
    if value is None:
        return None
    try:
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return None
        return round(float(value), places)
    except (TypeError, ValueError):
        return None
