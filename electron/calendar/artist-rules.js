'use strict';

// Which artist a calendar event belongs to. PLAN-1.7 §4.3. 1.7 phase 2,
// 2026-10-01. PURE: no database, no clock; the sync engine feeds it.
//
// ORDER
//   1. A title rule: a phrase that always means one artist ("Felix and
//      Feathers" counts as Elias Thorne). Matched as whole words, case, accents
//      and "&"/"and" ignored. Two rules naming different artists cancel out.
//   2. The calendar's own artist (the per-calendar mapping in Settings).
//   3. On an all-artists calendar only: an artist's name in the title
//      ("Delia Marsh at Knuckleheads"). Exactly one name must match.
//   4. Otherwise null (all artists).
// An event the owner re-assigned by hand is never touched here: the write
// model keeps owner_fields.
//
// API
//   normPhrase(s) -> 'frost and feathers'
//   containsPhrase(text, phrase) -> boolean (whole words)
//   assignArtist({ title, calendarAccountId, rules, accounts }) -> accountId | null
//     rules: [{ phrase, accountId }], accounts: [{ id, name }]
//   explainArtist(same) -> { accountId, reason: 'title_rule'|'calendar'|'title_name'|null }
//     (only the two title reasons are a guess the event sheet captions)
//   resolveTitleRules(specs, accounts) -> [{ phrase, accountId }]
//     specs: [{ phrase, accountId } | { phrase, artistName }]; an unknown artist drops the rule
//   makeArtistFor({ accounts, titleRules? }) -> (item, sourceRow) -> accountId | null
//     with .explain(item, sourceRow) -> { accountId, reason } (the same decision, with its reason)
//     THE one decision path: the sync engine and the write model's calendar
//     re-map (setSourceArtist / setSourceKind / reapplyArtists) both use it,
//     so a re-map and the next unrelated Google edit always agree.
//   DEFAULT_TITLE_RULES

// No built-in rules: add your own in Settings (a phrase that always means one artist).
const DEFAULT_TITLE_RULES = [];

function normPhrase(s) {
  return String(s == null ? '' : s)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function containsPhrase(text, phrase) {
  const p = normPhrase(phrase);
  if (!p) return false;
  return ` ${normPhrase(text)} `.includes(` ${p} `);
}

function _only(ids) {
  const set = new Set(ids.filter((x) => typeof x === 'string' && x));
  return set.size === 1 ? [...set][0] : null;
}

function explainArtist({ title, calendarAccountId = null, rules = [], accounts = [] } = {}) {
  const t = String(title || '');
  const byRule = _only((rules || []).filter((r) => r && containsPhrase(t, r.phrase)).map((r) => r.accountId));
  if (byRule) return { accountId: byRule, reason: 'title_rule' };
  if (calendarAccountId) return { accountId: calendarAccountId, reason: 'calendar' };
  const byName = _only((accounts || []).filter((a) => a && a.name && containsPhrase(t, a.name)).map((a) => a.id));
  return byName ? { accountId: byName, reason: 'title_name' } : { accountId: null, reason: null };
}

function assignArtist(args = {}) {
  return explainArtist(args).accountId;
}

function resolveTitleRules(specs = DEFAULT_TITLE_RULES, accounts = []) {
  const byName = new Map();
  for (const a of accounts || []) if (a && a.id && a.name) byName.set(normPhrase(a.name), a.id);
  const ids = new Set((accounts || []).map((a) => a && a.id));
  const out = [];
  for (const s of specs || []) {
    if (!s || !normPhrase(s.phrase)) continue;
    const id = s.accountId ? (ids.has(s.accountId) ? s.accountId : null) : byName.get(normPhrase(s.artistName)) || null;
    if (id) out.push({ phrase: String(s.phrase), accountId: id });
  }
  return out;
}

function makeArtistFor({ accounts = [], titleRules = DEFAULT_TITLE_RULES } = {}) {
  const rules = resolveTitleRules(titleRules || DEFAULT_TITLE_RULES, accounts);
  const explain = (item, src) => explainArtist({ title: item && item.summary, calendarAccountId: (src && src.account_id) || null, rules, accounts });
  const artistFor = (item, src) => explain(item, src).accountId;
  artistFor.explain = explain;
  return artistFor;
}

module.exports = { DEFAULT_TITLE_RULES, normPhrase, containsPhrase, assignArtist, explainArtist, resolveTitleRules, makeArtistFor };
