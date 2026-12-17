'use strict';

// The history import behind the drop sheet's import frames (README-drop §3), one
// function per IPC channel. The IPC layer validates the sender, resolves the dropped
// path, and passes from the main process (never the renderer):
//   ctx.role               the edition sync role: 'writer', or 'off' on a Mac that does not
//                          sync. Commit and undo refuse 'role-unknown' without it.
//   ctx.collectRole        the membership role; 'reader' refuses 'reader-mac'.
//   ctx.canWriteOwnerData  the main-side boolean; false refuses 'reader-mac'.
//   ctx.writerName         shown by listHistory.
// The engine refuses a reader Mac itself (WRITER-ONLY), whatever the IPC layer checks.
//
//   history:inspect  -> inspect({ path, sheet?, separator? })
//   history:preview  -> previewHistory({ path, accountId, platformKey, mapping, options? })
//   history:commit   -> commitHistory({ path, accountId, platformKey, mapping, options?, planHash? }, ctx)
//   history:undo     -> undoHistory({ importId }, ctx)
//   history:list     -> listHistory({ accountId?, platformKey? }, ctx)
// options may carry separator, decimal, dateFormat and sheet. Error codes for the sheet:
// 'malformed-quote' (e.line), 'bad-separator', 'date-format-needed', 'decimal-needed',
// 'undo-corrected' (e.days), 'reader-mac', 'role-unknown', 'plan-changed'.

const { inspect } = require('./inspect');
const { previewHistory } = require('./preview');
const { commitHistory, undoHistory, listHistory } = require('./commit');

module.exports = { inspect, previewHistory, commitHistory, undoHistory, listHistory };
