from __future__ import annotations

import argparse
import json
import shutil
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set

from .creative_tab import post_key_from_acquisition
from .media_acquisition import url_slug


STATUSES = ["pending", "downloading", "extracting", "analyzing", "complete", "failed", "skipped"]


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class QueueJob:
    post_key: str
    source_url: str
    status: str = "pending"
    attempts: int = 0
    updated_at: str = field(default_factory=utc_now)
    last_error: Optional[str] = None

    def as_dict(self) -> Dict[str, Any]:
        return {
            "postKey": self.post_key,
            "sourceUrl": self.source_url,
            "status": self.status,
            "attempts": self.attempts,
            "updatedAt": self.updated_at,
            "lastError": self.last_error,
        }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="gemma-video-lab-queue-sim")
    parser.add_argument("--manifest", type=Path, required=True, help="Manifest with videos[].url.")
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/creative-tab-queue-sim"))
    args = parser.parse_args(argv)

    urls = urls_from_manifest(args.manifest)
    result = run_demo(urls, args.output_dir.resolve())
    out = args.output_dir.resolve() / "queue-sim-result.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[queue-sim] wrote {out}")
    return 0


def run_demo(urls: Iterable[str], output_dir: Path) -> Dict[str, Any]:
    unique_urls = dedupe_urls(urls)
    state_path = output_dir / "queue-state.json"
    temp_root = output_dir / "tmp"
    if output_dir.exists():
        shutil.rmtree(output_dir, ignore_errors=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    fail_once_url = unique_urls[0] if unique_urls else None
    phases = []
    phases.append(run_once(unique_urls + unique_urls[:1], state_path, temp_root, force=False, fail_urls={fail_once_url} if fail_once_url else set()))
    phases.append(run_once(unique_urls, state_path, temp_root, force=False, fail_urls=set()))
    phases.append(run_once(unique_urls, state_path, temp_root, force=False, fail_urls=set()))
    phases.append(run_once(unique_urls, state_path, temp_root, force=True, fail_urls=set()))

    state = load_state(state_path)
    temp_leftovers = [str(path) for path in sorted(temp_root.glob("*"))] if temp_root.exists() else []
    return {
        "statusValues": STATUSES,
        "sourceUrlCount": len(list(urls)),
        "uniquePostKeyCount": len(unique_urls),
        "statePath": str(state_path),
        "tempRoot": str(temp_root),
        "phases": phases,
        "finalJobs": list(state["jobs"].values()),
        "proofs": {
            "oneJobPerSourceUrl": len(state["jobs"]) == len(unique_urls),
            "completedJobsSkippedOnNextRun": all(item["decision"] == "skipped_existing_complete" for item in phases[2]["decisions"]),
            "forceRerunsCompletedJobs": any(item["decision"] == "forced_rerun_complete" for item in phases[3]["decisions"]),
            "failedJobsCanRetry": any(item["decision"] == "retried_failed_complete" for item in phases[1]["decisions"]),
            "tempCleanedAfterSuccessAndFailure": len(temp_leftovers) == 0,
        },
        "tempLeftovers": temp_leftovers,
    }


def run_once(
    urls: Iterable[str],
    state_path: Path,
    temp_root: Path,
    *,
    force: bool,
    fail_urls: Set[Optional[str]],
) -> Dict[str, Any]:
    state = load_state(state_path)
    decisions = []
    for url in dedupe_urls(urls):
        post_key = post_key_for_url(url)
        existing = state["jobs"].get(post_key)
        if existing and existing.get("status") == "complete" and not force:
            job = QueueJob(post_key, url, status="skipped", attempts=int(existing.get("attempts") or 0))
            decisions.append({"postKey": post_key, "sourceUrl": url, "decision": "skipped_existing_complete", "transitions": ["skipped"]})
            continue

        previous_status = existing.get("status") if existing else None
        attempts = int(existing.get("attempts") or 0) + 1 if existing else 1
        transitions = ["pending", "downloading", "extracting"]
        tmp = temp_root / post_key
        tmp.mkdir(parents=True, exist_ok=True)
        (tmp / "source.tmp").write_text("simulated temporary media\n", encoding="utf-8")

        if url in fail_urls:
            transitions.append("failed")
            job = QueueJob(post_key, url, status="failed", attempts=attempts, last_error="simulated platform/download failure")
            decision = "simulated_failed"
        else:
            transitions.extend(["analyzing", "complete"])
            job = QueueJob(post_key, url, status="complete", attempts=attempts)
            if force and previous_status == "complete":
                decision = "forced_rerun_complete"
            elif previous_status == "failed":
                decision = "retried_failed_complete"
            else:
                decision = "new_complete"

        shutil.rmtree(tmp, ignore_errors=True)
        state["jobs"][post_key] = job.as_dict()
        decisions.append({"postKey": post_key, "sourceUrl": url, "decision": decision, "transitions": transitions})

    save_state(state_path, state)
    leftovers = [str(path) for path in sorted(temp_root.glob("*"))] if temp_root.exists() else []
    return {
        "force": force,
        "decisions": decisions,
        "tempLeftoversAfterPhase": leftovers,
    }


def urls_from_manifest(path: Path) -> List[str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    urls = []
    for item in data.get("videos", []):
        url = item.get("url")
        if url:
            urls.append(url)
    return urls


def dedupe_urls(urls: Iterable[str]) -> List[str]:
    seen = set()
    out = []
    for url in urls:
        if url and url not in seen:
            out.append(url)
            seen.add(url)
    return out


def post_key_for_url(url: str) -> str:
    acquisition = {"sourceUrl": url, "webpageUrl": url, "platform": None, "externalId": None}
    return post_key_from_acquisition(acquisition, url_slug(url))


def load_state(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {"jobs": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def save_state(path: Path, state: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    raise SystemExit(main())
