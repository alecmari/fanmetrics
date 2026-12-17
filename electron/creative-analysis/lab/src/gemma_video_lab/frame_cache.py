from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .atomic_io import atomic_write_json


FRAME_PROMPT_VERSION_DEFAULT = "frame-evidence/v1"


@dataclass
class FrameCacheTelemetry:
    hits: int = 0
    misses: int = 0
    actual_calls: int = 0
    seconds_saved_estimate: float = 0.0
    hit_entries: List[Dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "visionCacheHits": self.hits,
            "visionCacheMisses": self.misses,
            "visionCallsActuallyMade": self.actual_calls,
            "secondsSavedEstimate": round(self.seconds_saved_estimate, 3),
        }


class FrameCache:
    """Persistent cache for per-frame vision evidence.

    Why: the local Ollama/Gemma vision pass is the single most expensive stage (≈38s/frame).
    Re-running analysis on the same post/frames should be a no-op for that stage. Cache keys
    bind to everything that could change the result: model id, prompt version, frame bytes,
    frame timestamp, strategy, and source/post key. Image bytes are NOT stored — only evidence.

    Readonly mode: ``enabled=True, readonly=True`` still serves hits from disk but drops misses
    on the floor (no writes). Useful for benchmarking a warm cache without polluting it with
    an aborted run, or for running a scoped read against a shared cache.
    """

    def __init__(self, cache_dir: Path, *, enabled: bool = True, readonly: bool = False):
        self.cache_dir = cache_dir
        self.enabled = enabled
        self.readonly = bool(readonly)
        if enabled and not self.readonly:
            self.cache_dir.mkdir(parents=True, exist_ok=True)

    @classmethod
    def disabled(cls) -> "FrameCache":
        return cls(Path("."), enabled=False)

    def clear(self) -> int:
        """Remove all cached entries. Returns count of files removed."""
        if not self.cache_dir.exists():
            return 0
        count = 0
        for path in self.cache_dir.glob("*.json"):
            try:
                path.unlink()
                count += 1
            except OSError:
                pass
        return count

    @staticmethod
    def hash_bytes(data: bytes) -> str:
        return hashlib.sha256(data).hexdigest()

    def _key(
        self,
        *,
        model_id: str,
        prompt_version: str,
        frame_hash: str,
        time_sec: Optional[float],
        strategy: Optional[str],
        post_key: Optional[str],
    ) -> str:
        parts = [
            model_id or "",
            prompt_version or "",
            frame_hash or "",
            f"{time_sec:.3f}" if isinstance(time_sec, (int, float)) else "",
            strategy or "",
            post_key or "",
        ]
        digest = hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()
        return digest[:40]

    def _path(self, key: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", key)
        return self.cache_dir / f"{safe}.json"

    def get(
        self,
        *,
        model_id: str,
        prompt_version: str,
        frame_hash: str,
        time_sec: Optional[float],
        strategy: Optional[str],
        post_key: Optional[str],
    ) -> Optional[Dict[str, Any]]:
        if not self.enabled:
            return None
        key = self._key(
            model_id=model_id,
            prompt_version=prompt_version,
            frame_hash=frame_hash,
            time_sec=time_sec,
            strategy=strategy,
            post_key=post_key,
        )
        path = self._path(key)
        if not path.exists():
            return None
        try:
            entry = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            # Corrupt entry: treat as miss. Remove so a future write can replace it,
            # but don't crash the run. In readonly mode leave the file in place — we
            # don't own it.
            if not self.readonly:
                try:
                    path.unlink()
                except OSError:
                    pass
            return None
        if not isinstance(entry, dict) or "evidence" not in entry:
            if not self.readonly:
                try:
                    path.unlink()
                except OSError:
                    pass
            return None
        return entry

    def put(
        self,
        *,
        model_id: str,
        prompt_version: str,
        frame_hash: str,
        time_sec: Optional[float],
        strategy: Optional[str],
        post_key: Optional[str],
        source_url: Optional[str],
        evidence: Dict[str, Any],
        duration_ms: Optional[int],
    ) -> None:
        if not self.enabled or self.readonly:
            return
        key = self._key(
            model_id=model_id,
            prompt_version=prompt_version,
            frame_hash=frame_hash,
            time_sec=time_sec,
            strategy=strategy,
            post_key=post_key,
        )
        entry = {
            "key": key,
            "modelId": model_id,
            "promptVersion": prompt_version,
            "frameHash": frame_hash,
            "timeSec": time_sec,
            "strategy": strategy,
            "postKey": post_key,
            "sourceUrl": source_url,
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "durationMs": duration_ms,
            "evidence": evidence,
        }
        path = self._path(key)
        atomic_write_json(path, entry)
