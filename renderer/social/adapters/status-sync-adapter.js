// adapters/status-sync-adapter.js — the Team sync row of Status (1.6 B5).
//
// Status asks this adapter one question, "how is team sync?", and draws
// whatever comes back. The answer is read from published-editions sync
// (adapters/edition-sync-adapter.js — PLAN-SYNC-1.7 U9). Nothing else in
// Status knows how sync works. Pure of rendering: no sentences, no HTML.
// fix16 w-ui: Status also draws hold / partition notices from the same read,
// so loadStatusSyncWithEdition() hands back the raw edition status beside the
// shaped row — one read, and the row and the notices can't disagree.
//
// Shape (the view and adapters/status-adapter.js read exactly this):
//   { state: 'not_set_up' }                         — sync off / bridge absent
//   { state: 'ok'|'warn'|'bad'|'unknown',
//     direction: 'send'|'receive',                  — writer sends, reader receives
//     peerLabel: string|null,                       — the writer's name (reader side)
//     lastAt: ISO|null,                             — writer: last publish; reader: newest capture (manifest as_of)
//     lastReceivedAt: ISO|null,                     — newest partition apply on this Mac
//     lastSentAt: ISO|null,                         — last publish from this Mac
//     pendingCount: number|null,                    — writer: partitions not yet committed
//     fixAction: 'check_now'|'publish_now'|'wake_relay'|'update_app'|null,
//     reason?: string }                             — typed cause (e.g. 'relay_paused', 'stale')
//
// Never throws; never calls the network (the bridge reads local service state).

import { loadEditionStatus, statusSyncFrom } from './edition-sync-adapter.js';

/** @returns {Promise<Object>} */
export async function loadStatusSync({ api, now } = {}) {
  return (await loadStatusSyncWithEdition({ api, now })).sync;
}

/**
 * One edition read → { sync, edition }: `sync` is the row shape above,
 * `edition` the normalized edition status (null when unreadable). Never throws.
 * @returns {Promise<{ sync: Object, edition: Object|null }>}
 */
export async function loadStatusSyncWithEdition({ api, now } = {}) {
  let edition = null;
  try { edition = await loadEditionStatus(api); } catch (_) { edition = null; }
  let sync;
  try { sync = statusSyncFrom(edition, { now: Number.isFinite(now) ? now : Date.now() }); } catch (_) { sync = { state: 'not_set_up' }; }
  return { sync, edition: edition || null };
}
