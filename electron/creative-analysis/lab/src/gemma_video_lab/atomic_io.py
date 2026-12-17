"""Atomic file I/O helpers for long-running batch jobs.

Why: on-device analysis runs can be interrupted by crash, Ctrl-C, power loss, or
the dreaded cat-on-keyboard. We never want to leave a half-written
`batch-state.json` or `creative-tab-payload.json` on disk. Writers here stage
content into a temp sibling, fsync where practical, then atomically rename into
place. Readers tolerate empty/corrupt files and return a caller-supplied default.

No dependencies beyond the standard library.
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any


def atomic_write_text(path: Path, text: str, *, encoding: str = "utf-8", fsync: bool = True) -> None:
    """Write `text` to `path` via a temp sibling + os.replace.

    The temp file lives in the same directory as `path` so that `os.replace`
    is a same-filesystem rename (atomic on POSIX and Windows). If `fsync` is
    truthy, the file is flushed + fsync'd before the rename so the rename
    itself is the only durability concern on ordinary-case crash.

    A partial write to the temp file is never promoted; on failure the temp
    file is removed and the original `path` (if any) is untouched.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # delete=False so we can close the handle before renaming on Windows too.
    tmp_fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=str(path.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(tmp_fd, "w", encoding=encoding) as handle:
            handle.write(text)
            handle.flush()
            if fsync:
                try:
                    os.fsync(handle.fileno())
                except OSError:
                    # Some filesystems (e.g. network mounts) reject fsync; the
                    # rename still gives us atomicity at the directory level.
                    pass
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def atomic_write_json(path: Path, payload: Any, *, indent: int = 2, fsync: bool = True) -> None:
    """Serialize `payload` as UTF-8 JSON and atomically write to `path`.

    A trailing newline is appended for git-friendly diffs. `ensure_ascii=False`
    so non-ASCII characters survive the round-trip.
    """
    text = json.dumps(payload, indent=indent, ensure_ascii=False) + "\n"
    atomic_write_text(path, text, fsync=fsync)


def safe_json_load(path: Path, default: Any = None) -> Any:
    """Load JSON from `path`, returning `default` on missing/empty/corrupt files.

    Returns `default` (deep-copied when it's a dict/list-like) if the file does
    not exist, is empty, or cannot be parsed. Never raises on parse failure —
    the caller decides whether to error out or restart from default state.
    """
    path = Path(path)
    if not path.exists():
        return _copy_default(default)
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError:
        return _copy_default(default)
    stripped = raw.strip()
    if not stripped:
        return _copy_default(default)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return _copy_default(default)


def _copy_default(default: Any) -> Any:
    if isinstance(default, dict):
        return dict(default)
    if isinstance(default, list):
        return list(default)
    return default
