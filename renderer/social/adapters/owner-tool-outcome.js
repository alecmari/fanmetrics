// adapters/owner-tool-outcome.js — what an owner tool (merge, move, pitch
// move) actually did, in words, from its IPC answer (review 8 F2).
//
// With the team lock live an owner tool reaches the team first (server first,
// electron/team/bundle-run.js) and changes this Mac only once the server
// accepted it. The answer carries:
//   ok            the tool ran (on the working copy at least)
//   share         'shared' | 'unknown' | 'not_shared' (absent: no team)
//   applied       false while the change is not on this Mac yet
//   applyFailed   the team server has it, this Mac could not take it in yet
//   shareCode     why (E_BUNDLE_DISK: no room for the safety backup)
//   undoable      false: the change landed but cannot be undone with Undo
//   undoToken     present only when Undo can run
// Undo answers (review 9 F2) go through the same shaping: an Undo whose
// answer never came is not "Undone".
// Pure shaping: the caller shows { tone, text } in a toast (textContent, so
// every value stays text) and offers Undo only when `undo` is true.

const DASH = '—';

export const OWNER_TOOL_WORDS = Object.freeze({
  unknown: `Sent ${DASH} waiting for the team server to confirm. Nothing changed on this Mac yet.`,
  applyFailed: `This change is on the team server but not on this Mac yet. This Mac will try again.`,
  diskShort: `Not enough disk space to finish ${DASH} free up space; your teammates already have this change.`,
  notShared: `Not shared ${DASH} nothing changed.`,
  noUndo: 'This change can’t be undone with Undo.',
});

/**
 * ownerToolOutcome(res, { done, failed })
 *   done    the success sentence ("Merged A into B.")
 *   failed  the fallback refusal sentence
 * -> { tone: 'success'|'info'|'warn'|'error', text, undo: boolean, applied: boolean }
 */
export function ownerToolOutcome(res, { done = 'Done.', failed = 'Nothing changed.' } = {}) {
  const r = res && typeof res === 'object' ? res : null;
  if (!r || r.ok !== true) {
    const err = r && typeof r.error === 'string' && r.error ? r.error : '';
    // Review 9 F1: busy (another change, a capture running) -- its own words.
    if (r && r.busy === true) return { tone: 'warn', text: err || failed, undo: false, applied: false };
    if (r && (r.share === 'not_shared' || r.nothingChanged === true)) {
      const text = err && err.includes('Not shared') ? err : `${OWNER_TOOL_WORDS.notShared}${err ? ` ${err}` : ''}`;
      return { tone: 'error', text, undo: false, applied: false };
    }
    return { tone: 'error', text: err || failed, undo: false, applied: false };
  }
  if (r.share === 'unknown' || r.applied === false) {
    if (r.applyFailed === true) {
      const text = r.shareCode === 'E_BUNDLE_DISK' ? OWNER_TOOL_WORDS.diskShort : OWNER_TOOL_WORDS.applyFailed;
      return { tone: 'warn', text, undo: false, applied: false };
    }
    return { tone: 'info', text: OWNER_TOOL_WORDS.unknown, undo: false, applied: false };
  }
  const undo = r.undoable !== false && typeof r.undoToken === 'string' && r.undoToken !== '';
  const text = r.undoable === false ? `${done} ${OWNER_TOOL_WORDS.noUndo}` : done;
  return { tone: 'success', text, undo, applied: true };
}
