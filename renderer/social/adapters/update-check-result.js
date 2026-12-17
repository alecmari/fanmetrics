// update-check-result.js — one honest sentence for the typed result of
// window.api.app.checkUpdate() (main's triggerUpdateCheck). Pure; no DOM.
//
// Shapes (electron/updater-logic.js checkNow):
//   disabled  { ok:false, skipped:true,  code:'UPDATES_DISABLED' }
//   no feed   { ok:true,  checked:false, code:'NO_AUTOMATIC_CHECK' }
//   failed    { ok:false, checked:true,  code:'UPDATE_CHECK_FAILED', state:'error', message }
//   checked   { ok:true,  checked:true }
// A null/absent result means the IPC threw or the bridge is missing: unknown, never "fine".

const REFUSED = /\b40[13]\b|unauthori[sz]ed|forbidden|bad credentials/i;
// GitHub answers a token without access to a private repo with 404, not 401.
const NOT_FOUND = /\b404\b|not found/i;

/** → { ok, tone:'success'|'info'|'error', message } */
export function describeUpdateCheck(result) {
  if (!result || typeof result !== 'object') {
    return { ok: false, tone: 'error', message: 'Couldn’t check for updates.' };
  }
  const msg = typeof result.message === 'string' ? result.message.trim() : '';
  if (result.code === 'UPDATES_DISABLED' || result.skipped === true) {
    return { ok: false, tone: 'info', message: 'Updates are turned off on this Mac.' };
  }
  if (result.state === 'error' || result.ok === false) {
    if (REFUSED.test(`${msg} ${result.error || ''}`)) {
      return { ok: false, tone: 'error', message: 'The update token was refused. Paste a new one in Settings.' };
    }
    if (NOT_FOUND.test(`${msg} ${result.error || ''}`)) {
      return { ok: false, tone: 'error', message: 'The update feed answered “not found”. If you set a token, it may not be able to see the release repo.' };
    }
    return { ok: false, tone: 'error', message: 'Couldn’t check for updates.' };
  }
  if (result.checked === false) {
    return { ok: false, tone: 'info', message: msg || 'This build has no automatic update feed, so nothing was checked.' };
  }
  if (result.ok === true && result.checked === true) {
    return { ok: true, tone: 'success', message: 'Checked for updates.' };
  }
  return { ok: false, tone: 'error', message: 'Couldn’t check for updates.' };
}
