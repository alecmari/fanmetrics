// screens/explore/report/recent-exports.js — the Reports rail's Recent
// exports read (DESIGN-1.6 §5.7 "Recent exports (kind · period · artist,
// existence-checked, flagging every temporary-folder file)").
//
// 2026-09-25 optimize-16 w2b2 (u28 fix round). The shared
// adapters/report-adapter.js loadRecentExportsVM re-shapes each ledger row to
// { id, kind, format, rangeLabel, filePath, createdAt } and so drops the two
// facts the export-history handler now adds (electron/ipc-handlers.js
// _withExportFileFacts): `exists` (a stat of the stored path) and `temporary`
// (the path sits in a folder the system may clear). This is the screen's own
// read of the SAME channel (window.api.v2.exportHistory.list), keeping both,
// so the rail's "File no longer there" and "In a temporary folder" flags come
// from the main process rather than from a guess. Read-only; never throws.

const UNREAD = Object.freeze({ exports: Object.freeze([]), read: false });

function _str(v) { return v == null ? '' : String(v); }

/** shapeRecent(raw) → { read:true, exports:[…] } (pure; exported for tests). */
export function shapeRecent(raw) {
  const rows = raw && Array.isArray(raw.exports) ? raw.exports : [];
  return {
    read: true,
    exports: rows.map((e) => ({
      id: _str(e && e.id),
      kind: _str(e && e.kind),
      format: _str(e && e.format),
      rangeLabel: (e && e.rangeLabel) || null,
      filePath: (e && e.filePath) || null,
      createdAt: (e && e.createdAt) || null,
      // true / false from the handler's stat; null = not checked (never "gone").
      exists: e && typeof e.exists === 'boolean' ? e.exists : null,
      temporary: !!(e && e.temporary === true),
    })).filter((e) => e.id),
  };
}

/** loadRecentExports(accountId) → { exports, read }. */
export async function loadRecentExports(accountId) {
  if (typeof window === 'undefined' || !window.api) return UNREAD;
  const v2 = window.api.v2;
  const fn = v2 && v2.exportHistory && v2.exportHistory.list;
  if (typeof fn !== 'function') return UNREAD;
  try {
    return shapeRecent(await fn(accountId ? { accountId } : null));
  } catch (_) {
    return UNREAD;
  }
}
