// adapters/content-groups-adapter.js — 1.9 Plan D, Content Task 8: undo an
// ungroup through post-groups:restore.
//
// restoreGrouping(accountId, postIds, undoneAt) → Promise<{ ok: true } |
// { ok: false, error }>. `undoneAt` is the stamp the ungroup returned
// (undoGrouping's result.undoneAt). The main process puts back exactly the rows
// that ungroup set aside, or refuses with plain words and writes nothing (rows
// changed since, another artist's, or not set aside together); the words come
// back as `error` for the screen to say. Writes this Mac's own database only.

import { canRegroup } from './content-adapter.js';

const UNAVAILABLE = 'Grouping is not available in this version.';

export async function restoreGrouping(accountId, postIds, undoneAt) {
  const api = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.postGroups;
  if (!canRegroup() || !api || typeof api.restore !== 'function') return { ok: false, error: UNAVAILABLE };
  if (typeof undoneAt !== 'string' || !undoneAt) return { ok: false, error: 'There is no ungroup to undo.' };
  try {
    const r = await api.restore(accountId, { postIds, undoneAt });
    if (!r || r.error || r.ok !== true) return { ok: false, error: (r && r.error) || 'The grouping was not put back.' };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: 'The grouping was not put back.' };
  }
}
