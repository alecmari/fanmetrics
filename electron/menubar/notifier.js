'use strict';

// ---------------------------------------------------------------------------
// U20 — Mac notifications for findings that reach the bell.
//
// SOURCE: exactly the rows the in-app bell shows — the notify lane's PRESENTED
// tier (`finding_notifications.presented_tier === 'notify'`, joined by
// electron/v2/read-models/findings-read-model.js `loadFindings`), minus
// suppressed rows and hollow sustained rises (the bell's own filter). This
// module never re-tiers, re-ranks or writes to the findings tables; it reads
// the published order and consumes it.
//
// ONE NOTIFICATION PER ARTIST PER PASS: title = artist name, body = the first
// NEW finding's sentence (published order) + "— and N more". Clicking it opens
// that artist at the lead finding's route (w2b2 u211).
//
// DEDUPE: identity = `<accountId>:<identityFp>`, persisted in
// menubar-notified.json (notified-store.js). A finding is marked the moment it
// is SEEN by a pass, whether or not a notification was posted — so a finding
// that arrived while the app was focused (the bell covered it), or while
// notifications were switched off, never fires later as stale news.
//
// FIRST RUN BASELINES: with no notified file yet, every current bell row is
// marked without posting. Turning the feature on must not replay history.
// ---------------------------------------------------------------------------

const { bellRows, findingSentence, notificationBody } = require('./format');
const { findingRoute } = require('./figures');
const { loadNotified, saveNotified } = require('./notified-store');

const idOf = (accountId, fp) => `${accountId}:${fp}`;

/**
 * @param {object}   ctx
 * @param {Array<{id:string,name:string}>} ctx.artists
 * @param {(id:string)=>object} ctx.loadFindings   findings VM per account
 * @param {string}   ctx.storePath                 menubar-notified.json path
 * @param {object}   [ctx.settings]                settings.json snapshot
 * @param {()=>boolean} [ctx.isAppFocused]         true → the bell covers it
 * @param {(n:{title:string,body:string,accountId:string,route:string})=>void} ctx.post
 * @param {number}   [ctx.currentYear]
 * @param {Function} [ctx.writer]                  test seam for atomic write
 * @returns {{baseline:boolean, posted:object[], marked:number, gated:string|null}}
 */
function runNotificationPass(ctx) {
  const out = { baseline: false, posted: [], marked: 0, gated: null };
  const artists = Array.isArray(ctx && ctx.artists) ? ctx.artists : [];
  const state = loadNotified(ctx.storePath);

  const fresh = []; // [{artist, rows:[finding…]}]
  const newIds = [];
  for (const a of artists) {
    if (!a || typeof a.id !== 'string') continue;
    let vm = null;
    try { vm = ctx.loadFindings(a.id); } catch (_) { vm = null; }
    if (!vm || vm.read !== true) continue; // unreadable is not "nothing new"
    const rows = bellRows(vm).filter((f) => !state.ids.has(idOf(a.id, f.identityFp)));
    if (!rows.length) continue;
    fresh.push({ artist: a, rows });
    for (const f of rows) newIds.push(idOf(a.id, f.identityFp));
  }

  if (!state.initialized) {
    out.baseline = true;
  } else if (fresh.length) {
    const settings = (ctx && ctx.settings) || {};
    // Same semantics as the Settings switch ('Desktop notifications' reads OFF
    // unless the stored value is true), so a post never fires while the
    // switch the owner sees says Off.
    if (settings.notificationsEnabled !== true) out.gated = 'disabled';
    else if (typeof ctx.isAppFocused === 'function' && ctx.isAppFocused()) out.gated = 'focused';

    if (!out.gated) {
      for (const { artist, rows } of fresh) {
        const body = notificationBody(rows.map((f) => findingSentence(f, ctx.currentYear)));
        if (!body) continue;
        // w2b2 u211 (2026-09-25): the click opens THIS artist at the route the
        // bell row of the lead finding opens (figures.findingRoute mirrors the
        // findings adapter's _actionOf), never the other artist.
        const n = { title: artist.name || 'Fanmetrics', body, accountId: artist.id, route: findingRoute(rows[0]) };
        try {
          ctx.post(n);
          out.posted.push(n);
        } catch (_) { /* a failed post still marks: never retry-spam */ }
      }
    }
  }

  if (!state.initialized || newIds.length) {
    for (const id of newIds) state.ids.add(id);
    saveNotified(ctx.storePath, state.ids, ctx.writer);
    out.marked = newIds.length;
  }
  return out;
}

module.exports = { runNotificationPass, notifiedIdentity: idOf };
