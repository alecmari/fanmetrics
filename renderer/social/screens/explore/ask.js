// screens/explore/ask.js — U17 (optimize-16, 2026-09-24): "ASK", the logic half.
//
// Owner, 2026-09-24: "is the explore page useful? does it truly do what it's
// supposed to? … if not, redo it (improve it intentionally)." The diagnosis:
// the value sat behind a template question bar you had to already know how to
// drive (ten families), answers had no "so what" and no next question, and
// Compare opened on an empty box. Ask turns the seat question-first:
//
//   1 · a LANDING of suggested questions, ranked by what is interesting in THIS
//       artist's data right now, each with a one-line teaser figure;
//   2 · a FREE-TEXT box, matched LOCALLY and DETERMINISTICALLY to a question
//       family (no network, no model) and shown back as editable chips first;
//   3 · every ANSWER framed the same way: answer first, the family's own chart
//       and evidence, "what might explain this?", follow-up questions, and the
//       method behind an ⓘ disclosure;
//   4 · COMPARE as an action on any ranked list.
//
// THIS FILE IS PURE. No DOM, no `window.api`, no wall clock, no module state.
// Every figure a suggestion prints comes from a family's OWN answer derivation
// (answer.js → families/*.js) or from a finding's measured evidence
// (adapters/findings-adapter.js) — nothing is composed from a number this file
// computed itself, so a teaser can never disagree with the answer it opens.
// Recency is measured against the newest finding window in the roster (the
// dataset's own clock), never against today.

import { formatFullNumber } from '../../lib.js';
import { dspRaw } from '../../adapters/_shared/format.js';
import {
  riserRows, entityLabel, platformLabel, metricLabel, evidenceUnits, unitsFromMicros,
} from '../../adapters/findings-adapter.js';
import {
  INV, CHIPS, DEFAULT_PARAMS, familyById, isFamily, offeredFamilies, paramOptions, geoQuestionUnit,
} from './families.js';
import { investigationAnswer, questionSentence } from './answer.js';
import { answerFigureText } from './answer-register.js';

// ── 1 · THE BROWSE LIST ─────────────────────────────────────────────────────

/** The five Browse groups, in reading order. */
export const ASK_GROUPS = Object.freeze([
  Object.freeze({ id: 'growth', label: 'Growth' }),
  Object.freeze({ id: 'audience', label: 'Audience' }),
  Object.freeze({ id: 'content', label: 'Content' }),
  Object.freeze({ id: 'pitching', label: 'Pitching' }),
  Object.freeze({ id: 'geography', label: 'Geography' }),
]);

/** Where a family with no preset lands in Browse, from its registry `group`. */
const GROUP_FROM_REGISTRY = Object.freeze({
  streaming: 'growth', social: 'content', cross: 'growth', pitching: 'pitching',
});

/**
 * The plain-language questions Browse offers. Each is a family + a chip preset,
 * worded as the question the family's answer actually answers — never a
 * question it cannot (there is no "which playlists brought listeners": the
 * pitching read carries accepts and curators, not listener payoff).
 *
 * `pick` names a DYNAMIC chip the question itself states ("my latest release",
 * "a song with captured geography"); it is resolved from the workspace's own
 * option lists at render time, and dropped — never guessed — when nothing
 * qualifies.
 */
export const ASK_PRESETS = Object.freeze([
  Object.freeze({ id: 'growth-90', group: 'growth', family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Which releases grew most in the last 90 days?' }),
  Object.freeze({ id: 'growth-30-pct', group: 'growth', family: 'growth', params: { win: '30', rank: 'pct' }, q: 'Which releases grew fastest this month, by percent?' }),
  Object.freeze({ id: 'growth-365', group: 'growth', family: 'growth', params: { win: '365', rank: 'gained' }, q: 'Which releases gained the most over the last 12 months?' }),
  Object.freeze({ id: 'lift-latest', group: 'growth', family: 'lift', params: { win: '14' }, pick: 'latest-release', q: 'Did my latest release lift my streams in its first two weeks?' }),
  // U15's launch family, when registered (browseGroups drops a preset whose
  // family is not in INV, so this line is inert without it).
  Object.freeze({ id: 'launch-12', group: 'growth', family: 'launch', params: { weeks: '12' }, q: 'How is my latest release starting, next to the others?' }),
  Object.freeze({ id: 'drivers-streams', group: 'growth', family: 'timing', params: { metric: 'streams', sens: 'balanced' }, q: 'My streams rose: what happened around then?' }),
  Object.freeze({ id: 'drivers-listeners', group: 'audience', family: 'timing', params: { metric: 'listeners', sens: 'balanced' }, q: 'Spotify monthly listeners rose: what happened around then?' }),
  Object.freeze({ id: 'outliers-above', group: 'content', family: 'outliers', params: { thr: '3', dir: 'above' }, q: 'Which posts did 3× better than usual for their account?' }),
  Object.freeze({ id: 'outliers-below', group: 'content', family: 'outliers', params: { thr: '2', dir: 'below' }, q: 'Which posts fell well short of their account’s usual?' }),
  Object.freeze({ id: 'trajectories-7', group: 'content', family: 'trajectories', params: { days: '7' }, q: 'How do my posts behave in their first week?' }),
  Object.freeze({ id: 'pitch-roi', group: 'pitching', family: 'pitching', params: { view: 'roi' }, q: 'Did pitching pay off overall?' }),
  Object.freeze({ id: 'pitch-curators', group: 'pitching', family: 'pitching', params: { view: 'concentration' }, q: 'Which curators accepted the most of my pitches?' }),
  Object.freeze({ id: 'geo-song', group: 'geography', family: 'geo', params: {}, pick: 'captured-song', q: 'Where did a song’s listeners come from?' }),
]);

/**
 * Keep only chip values the family declares, as strings. A preset, a follow-up
 * or a data attribute can never smuggle a key a family does not read.
 */
export function cleanParams(family, params) {
  const decl = CHIPS[family] || {};
  const out = {};
  const src = (params && typeof params === 'object') ? params : {};
  for (const k of Object.keys(decl)) {
    if (Object.prototype.hasOwnProperty.call(src, k) && src[k] != null && src[k] !== '') {
      out[k] = String(src[k]);
    }
  }
  return out;
}

/** Is `v` a selectable (non-disabled) option for this chip right now? */
function _legal(family, param, v, lists) {
  return paramOptions(family, param, lists).some((o) => !o.disabled && String(o.v) === String(v));
}

/**
 * Drop any chip value that is not legal for the current option lists — a
 * release id from another artist, a stale song — so a question is never asked
 * with a value its own chip could not have produced.
 */
export function legalParams(family, params, lists = {}) {
  const clean = cleanParams(family, params);
  const out = {};
  for (const [k, v] of Object.entries(clean)) {
    if (_legal(family, k, v, lists)) out[k] = v;
  }
  return out;
}

function _latestRelease(releases) {
  // explore-adapter.js returns the catalog newest-first; `ok` = has a release date.
  return (Array.isArray(releases) ? releases : []).filter((r) => r && r.ok === true)[0] || null;
}

function _capturedSong(songs) {
  return (Array.isArray(songs) ? songs : []).filter((s) => s && s.ok === true)[0] || null;
}

/**
 * resolvePreset(preset, { releases, songs }) → `{ id, group, family, params, q }`.
 * The dynamic `pick` is resolved here and the question text names what was
 * picked, so the reader can see which release or song the question is about.
 */
export function resolvePreset(preset, { releases = [], songs = [] } = {}) {
  const params = cleanParams(preset.family, preset.params);
  let q = preset.q;
  if (preset.pick === 'latest-release') {
    const r = _latestRelease(releases);
    if (r) {
      params.release = String(r.id);
      q = `Did ${r.title} lift my streams in its first two weeks?`;
    }
  } else if (preset.pick === 'captured-song') {
    const s = _capturedSong(songs);
    if (s) {
      params.song = String(s.id);
      q = `Where did ${s.title}’s ${geoQuestionUnit(songs, s.id)} come from?`;
    }
  }
  return { id: preset.id, group: preset.group, family: preset.family, params, q };
}

/**
 * browseGroups(opts) → `[{ id, label, items: [{ id, family, params, q }] }]`.
 *
 * Every OFFERED family appears at least once: a family registered in `INV`
 * with no preset here (U15's launch family, when it lands) gets its own
 * default-chip question under the group its registry `group` maps to — so a new
 * family is reachable from Browse with zero edits to this file.
 */
export function browseGroups({ releases = [], songs = [], registry = INV } = {}) {
  const offered = offeredFamilies(registry);
  const offeredIds = offered.map((i) => i.id);
  const items = ASK_PRESETS
    .filter((p) => offeredIds.indexOf(p.family) >= 0)
    .map((p) => resolvePreset(p, { releases, songs }));
  const covered = new Set(items.map((i) => i.family));
  for (const inv of offered) {
    if (covered.has(inv.id)) continue;
    items.push({
      id: 'fam-' + inv.id,
      group: GROUP_FROM_REGISTRY[inv.group] || 'growth',
      family: inv.id,
      params: cleanParams(inv.id, DEFAULT_PARAMS[inv.id] || {}),
      q: questionSentence(inv.id, DEFAULT_PARAMS[inv.id] || {}, { songs, releases }) || inv.k,
    });
  }
  return ASK_GROUPS
    .map((g) => ({ id: g.id, label: g.label, items: items.filter((i) => i.group === g.id) }))
    .filter((g) => g.items.length > 0);
}

// ── 2 · SUGGESTED QUESTIONS ─────────────────────────────────────────────────

/** Whole days from ISO `a` to ISO `b` (b later → positive). null when unparseable. */
function _daysBetween(a, b) {
  const ta = Date.parse(String(a || '').slice(0, 10) + 'T00:00:00Z');
  const tb = Date.parse(String(b || '').slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}

function _span(w) {
  if (!w || !w.start || !w.end) return null;
  return w.start === w.end ? dspRaw(w.end) : dspRaw(w.start) + ' – ' + dspRaw(w.end);
}

/** The newest window end anywhere on the roster — the dataset's own "now". */
function _rosterNow(findingsVM) {
  const rows = findingsVM && Array.isArray(findingsVM.findings) ? findingsVM.findings : [];
  let now = null;
  for (const f of rows) {
    const e = f && f.window && f.window.end;
    if (e && (now === null || e > now)) now = e;
  }
  return now;
}

/** A teaser from a family answer: "+12,345 streams gained · Amber Signal". */
function _answerTeaser(ans, family) {
  if (!ans || ans.kind !== 'value') return null;
  // A measured zero is a true answer but not a SUGGESTION: "0 posts beat
  // their baseline" is not what stands out in this artist's data.
  if (!Number.isFinite(Number(ans.val)) || Number(ans.val) === 0) return null;
  // The drivers answer's own sentence names the rise and its window — a
  // bare candidate count ("8 candidates") says nothing on a card.
  if (family === 'timing' && ans.sentence) return String(ans.sentence);
  const fig = answerFigureText(ans);
  if (fig === null) return null;
  return fig + (ans.unit ? ' ' + ans.unit : '');
}

/** 'release' when the title is a release in the catalog, else 'song'. */
function _kindOf(title, releases) {
  const want = normalizeText(title);
  return (Array.isArray(releases) ? releases : []).some((r) => r && normalizeText(r.title) === want)
    ? 'release' : 'song';
}

function _isRelease(entity) {
  return typeof entity === 'string' && entity && entity.indexOf('account:') !== 0;
}

// ── Ranking (fix-loop B, 2026-09-24 — overfit audit M3) ──────────────────────
// No hand-set scores. A card ranks by, in order:
//   1 · TIER — the finding's own engine tier: notify > badge > everything else
//       (a log-tier finding and a family answer share the bottom tier);
//   2 · RECENCY — the window END (a finding's window, an answer's own `asOf`);
//   3 · MAGNITUDE — the move relative to the series' OWN baseline (a rise's
//       measured week ÷ its baseline median; a crossing's value ÷ the capture
//       before it). A card with no measured baseline has no magnitude and sorts
//       after one that does — never given a zero.
// A finding whose window ended more than STALE_DAYS before the dataset's own
// date (the roster's newest window end — never the wall clock) drops below
// every tier, so a stale rise never outranks a current answer.
const STALE_DAYS = 30;
const TIER_RANK = Object.freeze({ notify: 3, badge: 2 });

function _cardRank(tier, end, magnitude, now) {
  const age = now && end ? _daysBetween(end, now) : null;
  const stale = tier !== 'answer' && age !== null && age > STALE_DAYS;
  return {
    tier: tier || null,
    tierRank: stale ? 0 : (TIER_RANK[tier] || 1),
    end: end ? String(end).slice(0, 10) : null,
    stale,
    magnitude: Number.isFinite(magnitude) && magnitude > 0 ? magnitude : null,
  };
}

/** The suggestion order — tier, then recency, then relative magnitude. Ties keep insertion order. */
export function compareSuggestions(a, b) {
  const ra = (a && a.rank) || {};
  const rb = (b && b.rank) || {};
  if ((ra.tierRank || 0) !== (rb.tierRank || 0)) return (rb.tierRank || 0) - (ra.tierRank || 0);
  const ea = ra.end || '';
  const eb = rb.end || '';
  if (ea !== eb) return ea < eb ? 1 : -1;
  const ma = ra.magnitude == null ? null : ra.magnitude;
  const mb = rb.magnitude == null ? null : rb.magnitude;
  if (ma !== mb) {
    if (ma === null) return 1;
    if (mb === null) return -1;
    return mb - ma;
  }
  return 0;
}

function _stableSort(list) {
  return list.map((c, i) => ({ c, i }))
    .sort((x, y) => compareSuggestions(x.c, y.c) || x.i - y.i)
    .map((x) => x.c);
}

/** A ratio of two measured terms; null when either is missing or the base is not positive. */
function _ratio(now, base) {
  const n = Number(now);
  const b = Number(base);
  if (now == null || base == null || !Number.isFinite(n) || !Number.isFinite(b) || b <= 0) return null;
  return n / b;
}

/**
 * buildSuggestions(sources, lists) → up to `limit` suggestion cards, ranked.
 *
 * `sources` = `{ findings, families }` — the findings roster VM and the family
 * payloads already read onto `state.explore.families`. A source that has not
 * been read contributes nothing (never a placeholder card), and a family whose
 * answer is UNANSWERABLE right now is not suggested — a suggestion is a
 * question this data can answer today. Every card carries its own `rank`
 * so the ranking is inspectable; ties keep insertion order.
 *
 * Card: `{ id, kind, group, q, teaser, family, params, focus, rank }` — `rank`
 * is `{ tier, tierRank, end, stale, magnitude }`, ordered by
 * `compareSuggestions` (see "Ranking" above).
 */
export function buildSuggestions(sources = {}, { releases = [], songs = [], limit = 6 } = {}) {
  const out = [];
  const findings = sources.findings || null;
  const fams = sources.families || {};
  const now = _rosterNow(findings);

  // (a) Sustained rises — the same honesty-gated roster Today's risers card
  // reads (surges merged here, U17). One card per release, its newest window.
  const risers = riserRows(findings) || [];
  const seen = new Set();
  const riserCards = [];
  const byEntity = new Map();
  for (const r of risers) {
    // `t` is entityLabel(): an account-level rise reads "Spotify account" and
    // is not a release question, so only release titles become cards.
    if (!r || !r.t || / account$/.test(r.t)) continue;
    const prev = byEntity.get(r.t);
    if (!prev || ((r.window && r.window.end) || '') > ((prev.window && prev.window.end) || '')) byEntity.set(r.t, r);
  }
  for (const r of byEntity.values()) {
    const span = _span(r.window);
    riserCards.push({
      id: 'rise:' + r.t,
      kind: 'rise',
      group: 'growth',
      q: `Why did ${r.t} rise${r.platform ? ' on ' + r.platform : ''}?`,
      teaser: [r.mult, span].filter(Boolean).join(' · '),
      family: 'timing',
      params: { metric: 'streams', sens: 'balanced' },
      focus: { kind: _kindOf(r.t, releases), title: r.t },
      rank: _cardRank(r.tier, r.window && r.window.end, _ratio(r.now, r.base), now),
    });
  }
  for (const c of _stableSort(riserCards).slice(0, 2)) { out.push(c); seen.add(c.focus.title); }

  // (b) Ladder crossings — one card, the newest, for a release not already
  // suggested above.
  const rows = findings && findings.read === true && Array.isArray(findings.findings) ? findings.findings : [];
  const crossRank = (f) => _cardRank(f.tier, f.window && f.window.end,
    _ratio(evidenceUnits(f, 'currentValueMicros'), evidenceUnits(f, 'previousValueMicros')), now);
  const cross = rows
    .filter((f) => f.detectorId === 'milestone-ladder' && _isRelease(f.entity) && !seen.has(f.entity))
    .map((f, i) => ({ f, i, rank: crossRank(f) }))
    .sort((a, b) => compareSuggestions(a, b) || a.i - b.i)
    .map((x) => x.f)[0];
  if (cross) {
    const rung = unitsFromMicros(cross.qualifier) || evidenceUnits(cross, 'thresholdMicros');
    const plat = platformLabel(cross.platform);
    const who = entityLabel(cross.entity);
    const kind = _kindOf(who, releases);
    // A RELEASE crossing asks how much it grew (its own growth row answers);
    // a TRACK has no release row, so its card asks what came before the
    // crossing instead — the drivers question, non-causal by its own copy law.
    const isRel = kind === 'release';
    out.push({
      id: 'cross:' + who,
      kind: 'crossing',
      group: 'growth',
      q: isRel ? `How much did ${who} grow in the last 30 days?`
        : `What came before ${who} crossed ${rung ? formatFullNumber(rung) + ' ' : 'a milestone of '}${metricLabel(cross.metric) || 'streams'}?`,
      teaser: ['Crossed ' + (rung ? formatFullNumber(rung) + ' ' : 'a milestone of ')
        + (metricLabel(cross.metric) || 'streams') + (plat ? ' on ' + plat : ''),
      cross.window ? dspRaw(cross.window.end) : null].filter(Boolean).join(' · '),
      family: isRel ? 'growth' : 'timing',
      params: isRel ? { win: '30', rank: 'gained' } : { metric: 'streams', sens: 'balanced' },
      focus: { kind, title: who },
      rank: crossRank(cross),
    });
  }

  // (c) Family answers — the teaser IS the family's own answer figure.
  // An answer's recency is its own `asOf` (the drivers answer's rise window
  // end, the growth answer's data date); without one it is current as of the
  // dataset's own date. Answers carry no baseline, so no magnitude.
  const fromFamily = (id, family, params, q, group) => {
    if (fams[family] === undefined || fams[family] === null) return;
    const ans = investigationAnswer(family, fams[family], params);
    const teaser = _answerTeaser(ans, family);
    if (!teaser) return;
    const asOf = ans && typeof ans.asOf === 'string' && /^\d{4}-\d{2}-\d{2}/.test(ans.asOf) ? ans.asOf : now;
    out.push({
      id, kind: 'answer', group, q, teaser, family, params, focus: null,
      rank: _cardRank('answer', asOf, null, now),
    });
  };
  // The family's OWN default parameters and question template — no metric
  // name or threshold is typed here (the outliers ×N is the family's `thr`
  // parameter; the drivers metric is the family's `metric` chip label).
  const famParams = (family) => Object.assign({}, DEFAULT_PARAMS[family] || {});
  fromFamily('ans:growth-30', 'growth', { win: '30', rank: 'gained' },
    'Which releases grew most in the last 30 days?', 'growth');
  const timingP = famParams('timing');
  fromFamily('ans:drivers-listeners', 'timing', timingP,
    questionSentence('timing', timingP, { songs, releases }) || 'What might explain a rise?', 'audience');
  const outP = famParams('outliers');
  fromFamily('ans:outliers', 'outliers', outP,
    questionSentence('outliers', outP, { songs, releases }) || 'Which posts ran above their baseline?', 'content');
  fromFamily('ans:curators', 'pitching', { view: 'concentration' },
    'Which curators accepted the most of my pitches?', 'pitching');
  const song = _capturedSong(songs);
  if (song) {
    fromFamily('ans:geo', 'geo', { song: String(song.id) },
      `Where did ${song.title}’s ${geoQuestionUnit(songs, song.id)} come from?`, 'geography');
  }
  // Lift has no teaser without its (expensive, per-release) read, so it stays
  // in Browse rather than appearing here figure-less.

  return _stableSort(out).slice(0, limit);
}

// ── 3 · FREE TEXT → A QUESTION (deterministic, local) ───────────────────────

/** Lower-case, strip "(feat. …)", punctuation → single spaces. */
export function normalizeText(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/\((?:feat|ft|with)[^)]*\)/g, ' ')
    .replace(/[^a-z0-9%×]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _has(text, re) { return re.test(text); }

/** Window words → days. `null` when none is named. */
export function windowDays(text) {
  const t = ' ' + text + ' ';
  const n = /(?:last|past|previous|in|over)?\s*(\d{1,3})\s*(day|days|week|weeks|month|months)\b/.exec(t);
  if (n) {
    const k = Number(n[1]);
    const unit = n[2];
    if (unit.indexOf('day') === 0) return k;
    if (unit.indexOf('week') === 0) return k * 7;
    return k * 30;
  }
  if (/\b(this|last|past) week\b|\bweekly\b|\bthis week\b/.test(t)) return 7;
  if (/\b(two|2) weeks\b|\bfortnight\b/.test(t)) return 14;
  if (/\b(this|last|past) month\b|\bmonthly\b/.test(t)) return 30;
  if (/\bquarter\b|\bthree months\b/.test(t)) return 90;
  if (/\bhalf (a )?year\b|\bsix months\b/.test(t)) return 180;
  if (/\b(this|last|past) year\b|\b12 months\b|\btwelve months\b|\byearly\b|\ball year\b/.test(t)) return 365;
  return null;
}

/** The nearest option a family can actually ask, and whether it was exact. */
function _nearest(days, opts) {
  let best = opts[0];
  for (const o of opts) if (Math.abs(Number(o) - days) < Math.abs(Number(best) - days)) best = o;
  return { v: best, exact: Number(best) === days };
}

const PLATFORM_WORDS = Object.freeze([
  ['spotify', 'Spotify'], ['apple music', 'Apple Music'], ['apple', 'Apple Music'],
  ['youtube music', 'YouTube Music'], ['youtube', 'YouTube'], ['tiktok', 'TikTok'],
  ['tik tok', 'TikTok'], ['instagram', 'Instagram'], ['insta', 'Instagram'],
  ['facebook', 'Facebook'], ['pandora', 'Pandora'], ['amazon', 'Amazon Music'],
  ['soundcloud', 'SoundCloud'], ['twitch', 'Twitch'],
]);

function _platform(text) {
  for (const [w, label] of PLATFORM_WORDS) {
    if (new RegExp('\\b' + w + '\\b').test(text)) return label;
  }
  return null;
}

/**
 * Release/song titles named in the text. Longest match wins; a title shorter
 * than three characters is never matched (it would hit ordinary words).
 * Returns every distinct match, longest first.
 */
export function matchTitles(text, releases = []) {
  const t = ' ' + text + ' ';
  const hits = [];
  for (const r of (Array.isArray(releases) ? releases : [])) {
    if (!r || !r.title) continue;
    const n = normalizeText(r.title);
    if (n.length < 3) continue;
    const at = t.indexOf(' ' + n + ' ');
    if (at >= 0) hits.push({ id: String(r.id), title: r.title, norm: n, at });
  }
  hits.sort((a, b) => b.norm.length - a.norm.length);
  // Drop a match fully contained in a longer one ("Green" inside "Amber Signal").
  const kept = [];
  for (const h of hits) {
    if (kept.some((k) => k.at <= h.at && h.at + h.norm.length <= k.at + k.norm.length)) continue;
    if (kept.some((k) => k.id === h.id)) continue;
    kept.push(h);
  }
  return kept.sort((a, b) => a.at - b.at);
}

const INTENTS = Object.freeze([
  { id: 'compare', re: /\b(compare|comparison|versus|vs|against each other|side by side)\b/, w: 5 },
  { id: 'why', re: /\b(why|explain|explains|cause|caused|drove|driver|drivers|reason|behind)\b/, w: 4 },
  { id: 'rise', re: /\b(go up|went up|goes up|jump|jumped|spike|spiked|rise|rose|risen|surge|surged|climb|climbed|increase|increased|boost|boosted|up)\b/, w: 2 },
  { id: 'lift', re: /\b(lift|lifted|after (the |its |my )?release|release day|launch|launched|first two weeks)\b/, w: 3 },
  { id: 'geo', re: /\b(where|country|countries|city|cities|geography|geographic|map|location|locations|region|regions)\b/, w: 4 },
  { id: 'pitch', re: /\b(pitch|pitches|pitching|playlist|playlists|curator|curators|placement|placements|submission|submissions|submithub|groover)\b/, w: 4 },
  { id: 'posts', re: /\b(post|posts|video|videos|reel|reels|tiktoks|content|viral|clip|clips)\b/, w: 3 },
  { id: 'outlier', re: /\b(outlier|outliers|better than usual|above (average|baseline|usual)|below (average|baseline|usual)|underperform|underperformed|overperform|best posts?|worst posts?|flop|flopped|did (well|best|badly|worst))\b/, w: 3 },
  { id: 'trajectory', re: /\b(first (day|days|week|weeks)|behave|behaviour|behavior|trajectory|trajectories|over time after)\b/, w: 3 },
  { id: 'growth', re: /\b(grow|grew|growth|growing|gained|gain|gains|most streams|top|best|fastest|biggest|trending|streams)\b/, w: 2 },
  { id: 'listeners', re: /\b(listener|listeners|monthly listeners|audience|fans|followers)\b/, w: 2 },
]);

/**
 * matchIntent(text, { releases, songs }) → the interpretation, or `{ ok:false }`.
 *
 * ```
 * { ok, text, family, params, focus, seg, compare: { mode, ids } | null,
 *   understood: [{ k: 'intent'|'release'|'window'|'platform', label }],
 *   notes: string[] }
 * ```
 *
 * DETERMINISTIC AND LOCAL: keyword sets + the workspace's own release titles.
 * The same text over the same catalog always returns the same interpretation.
 * It never answers — it proposes a question, which the reader confirms or edits
 * (as chips) before anything is read.
 */
export function matchIntent(rawText, { releases = [], songs = [] } = {}) {
  const text = normalizeText(rawText);
  if (!text) return { ok: false, text: '', reason: 'empty' };
  const scores = {};
  for (const it of INTENTS) if (_has(text, it.re)) scores[it.id] = it.w;
  const titles = matchTitles(text, releases);
  const songTitles = matchTitles(text, songs);
  const days = windowDays(text);
  const platform = _platform(text);
  const understood = [];
  const notes = [];
  const release = titles[0] || null;
  // A named TRACK (the song list includes album tracks) is a focus too; it
  // just cannot anchor a per-release question (lift, compare).
  const named = release || songTitles[0] || null;
  const namedKind = release ? 'release' : (named ? 'song' : null);

  // Compare: two or more named releases.
  if (scores.compare || (/ (and|vs) /.test(' ' + text + ' ') && titles.length >= 2 && scores.growth)) {
    if (titles.length >= 2) {
      const ids = titles.slice(0, 5).map((t) => t.id);
      understood.push({ k: 'intent', label: 'compare releases' });
      for (const t of titles.slice(0, 5)) understood.push({ k: 'release', label: t.title });
      return {
        ok: true, text: rawText, family: null, params: {}, focus: null, seg: 'compare',
        compare: { mode: 'releases', ids }, understood, notes,
      };
    }
    if (scores.compare) {
      const found = titles.map((t) => t.title).concat(songTitles.filter((t) => !titles.some((r) => r.id === t.id)).map((t) => t.title));
      notes.push(found.length
        ? `I found ${found.join(' and ')}, but Compare needs two releases from this artist’s catalog`
          + (songTitles.length ? ' — a track counts inside its release' : '') + '. Name two releases, or pick them in Compare.'
        : 'Name two releases to compare (for example “compare A and B”), or open Compare and pick them.');
      return { ok: false, text: rawText, reason: 'compare-needs-two', understood, notes };
    }
  }

  let family = null;
  let params = {};
  if (scores.pitch) {
    family = 'pitching';
    const conc = /\b(which|who|where|most|top|best)\b/.test(text) && /\b(curator|curators|playlist|playlists|placement|placements)\b/.test(text);
    params = { view: conc ? 'concentration' : 'roi' };
    understood.push({ k: 'intent', label: conc ? 'where accepted pitches concentrate' : 'did pitching pay off' });
    if (/\blisteners?\b/.test(text)) {
      notes.push('Pitching data records outcomes and curators, not listeners gained per playlist — '
        + 'this answers the closest question it can.');
    }
  } else if (scores.geo) {
    family = 'geo';
    const s = songTitles[0] || null;
    const hit = s ? songs.filter((x) => String(x.id) === s.id)[0] : null;
    understood.push({ k: 'intent', label: 'where streams came from' });
    if (s && hit && hit.ok === true) {
      params = { song: s.id };
      understood.push({ k: 'release', label: s.title });
    } else {
      // Geography is per song. With none named (or one with no capture), the
      // first song that HAS a captured window is proposed — stated here and
      // shown as the blue word, so it is a visible choice, never a silent one.
      const first = (Array.isArray(songs) ? songs : []).filter((x) => x && x.ok === true)[0] || null;
      if (s) notes.push(`${s.title} has no captured geography window yet.`);
      if (first) {
        params = { song: String(first.id) };
        notes.push(`Geography is captured per song — showing ${first.title}, the first one with a captured window. Change the blue word to pick another.`);
      } else {
        notes.push('No song has a captured geography window yet, so this cannot be answered today.');
      }
    }
  } else if (scores.lift) {
    family = 'lift';
    const legal = release ? (releases.filter((r) => String(r.id) === release.id)[0] || {}).ok === true : false;
    params = { win: days && days > 21 ? '28' : '14' };
    understood.push({ k: 'intent', label: 'did a release lift streams' });
    if (release && legal) {
      params.release = release.id;
    } else if (release) {
      notes.push(`${release.title} has no release date on record, so a before/after window cannot be anchored.`);
    } else if (named) {
      notes.push(`${named.title} is a track; release lift is measured per release. Pick its release with the blue word.`);
    } else {
      notes.push('Pick which release with the blue word.');
    }
  } else if (scores.why || (scores.rise && (named || scores.listeners))) {
    family = 'timing';
    const listeners = !!scores.listeners && !named;
    params = { metric: listeners ? 'listeners' : 'streams', sens: 'balanced' };
    understood.push({ k: 'intent', label: 'what might explain a rise' });
    understood.push({ k: 'metric', label: listeners ? 'Spotify monthly listeners' : 'catalog streams' });
  } else if (scores.trajectory) {
    family = 'trajectories';
    const d = days ? _nearest(days, ['7', '14', '30']) : { v: '7', exact: true };
    params = { days: d.v };
    understood.push({ k: 'intent', label: 'how posts behave early on' });
  } else if (scores.outlier || (scores.posts && !scores.growth)) {
    family = 'outliers';
    const below = /\b(below|underperform|underperformed|worst|flop|flopped|badly|short)\b/.test(text);
    const thr = /\b(5|five)\s*(x|×|times)\b/.test(text) ? '5' : /\b(2|two|twice)\s*(x|×|times)?\b/.test(text) ? '2' : '3';
    params = { thr: below && thr === '3' ? '2' : thr, dir: below ? 'below' : 'above' };
    understood.push({ k: 'intent', label: below ? 'posts that fell short' : 'posts that beat their baseline' });
  } else if (scores.growth || named || scores.rise) {
    family = 'growth';
    const pct = /\b(fastest|percent|percentage|%)\b/.test(text);
    params = { rank: pct ? 'pct' : 'gained', win: '90' };
    understood.push({ k: 'intent', label: pct ? 'releases growing fastest' : 'releases gaining the most' });
  } else if (scores.listeners) {
    family = 'timing';
    params = { metric: 'listeners', sens: 'balanced' };
    understood.push({ k: 'intent', label: 'what might explain a rise' });
    understood.push({ k: 'metric', label: 'Spotify monthly listeners' });
  }

  if (!family || !isFamily(family)) {
    return { ok: false, text: rawText, reason: 'no-match', understood, notes };
  }

  // Window: map onto the family's own chip, and say so when it is not exact.
  if (days) {
    if (family === 'growth') {
      const d = _nearest(days, ['30', '90', '180', '365']);
      params.win = d.v;
      understood.push({ k: 'window', label: 'last ' + (d.v === '365' ? '12 months' : d.v + ' days') });
      if (!d.exact) notes.push(`Growth is measured over 30, 90, 180 or 365 days — the nearest to what you asked is ${d.v} days.`);
    } else if (family === 'lift') {
      understood.push({ k: 'window', label: params.win + ' days either side' });
    } else if (family === 'trajectories') {
      understood.push({ k: 'window', label: 'first ' + params.days + ' days' });
    } else {
      notes.push('This question reads every capture on record; it has no window to narrow.');
    }
  }
  if (named && family !== 'geo') understood.push({ k: 'release', label: named.title });
  if (platform) {
    understood.push({ k: 'platform', label: platform });
    if (family !== 'timing' || platform !== 'Spotify') {
      notes.push(`This question reads every connected platform — ${platform} is included, not isolated.`);
    }
  }
  const focus = named && (family === 'timing' || family === 'growth')
    ? { kind: namedKind, title: named.title, id: named.id }
    : null;
  return {
    ok: true, text: rawText, family, params: cleanParams(family, params), focus, seg: null,
    compare: null, understood, notes,
  };
}

// ── 4 · THE ANSWER FRAME: follow-ups and "what might explain this?" ─────────

/**
 * followUps(family, params, ctxLists) → 2–3 `{ q, family, params }`.
 * Each is a real, askable question — the same family with a different chip, or
 * the neighbouring family that answers the natural next question.
 */
export function followUps(family, params = {}, { releases = [], songs = [], topReleaseId = null } = {}) {
  const p = params || {};
  const out = [];
  const add = (q, fam, prm) => { if (isFamily(fam) && !familyById(fam).retired) out.push({ q, family: fam, params: cleanParams(fam, prm) }); };
  const latest = _latestRelease(releases);
  switch (family) {
    case 'growth': {
      if (p.rank !== 'pct') add('Which grew fastest by percent?', 'growth', { win: p.win || '90', rank: 'pct' });
      else add('Which gained the most streams?', 'growth', { win: p.win || '90', rank: 'gained' });
      add(p.win === '365' ? 'And over the last 30 days?' : 'And over the last 12 months?', 'growth',
        { win: p.win === '365' ? '30' : '365', rank: p.rank || 'gained' });
      const rel = topReleaseId && releases.some((r) => String(r.id) === String(topReleaseId) && r.ok === true)
        ? releases.filter((r) => String(r.id) === String(topReleaseId))[0] : latest;
      if (rel) add(`Did ${rel.title} lift my streams after release?`, 'lift', { release: String(rel.id), win: '14' });
      break;
    }
    case 'timing':
      add(p.metric === 'streams' ? 'And for Spotify monthly listeners?' : 'And for catalog streams?', 'timing',
        { metric: p.metric === 'streams' ? 'listeners' : 'streams', sens: p.sens || 'balanced' });
      if (p.sens !== 'exploratory') add('Show everything worth a look', 'timing', { metric: p.metric || 'listeners', sens: 'exploratory' });
      add('Which posts did 3× better than usual?', 'outliers', { thr: '3', dir: 'above' });
      break;
    case 'outliers':
      add(p.dir === 'below' ? 'Which posts beat their baseline?' : 'Which posts fell short?', 'outliers',
        { thr: p.dir === 'below' ? '3' : '2', dir: p.dir === 'below' ? 'above' : 'below' });
      add('How do my posts behave in their first week?', 'trajectories', { days: '7' });
      add('What might explain a rise in monthly listeners?', 'timing', { metric: 'listeners', sens: 'balanced' });
      break;
    case 'trajectories':
      add(p.days === '30' ? 'Only the first week?' : 'Over their first 30 days?', 'trajectories', { days: p.days === '30' ? '7' : '30' });
      add('Which posts did 3× better than usual?', 'outliers', { thr: '3', dir: 'above' });
      break;
    case 'lift':
      add(p.win === '28' ? 'Within two weeks instead?' : 'Within four weeks instead?', 'lift',
        { release: p.release, win: p.win === '28' ? '14' : '28' });
      add('Which releases grew most in the last 90 days?', 'growth', { win: '90', rank: 'gained' });
      add('What might explain a rise in my streams?', 'timing', { metric: 'streams', sens: 'balanced' });
      break;
    case 'pitching':
      add(p.view === 'concentration' ? 'Did pitching pay off overall?' : 'Which curators accepted the most?', 'pitching',
        { view: p.view === 'concentration' ? 'roi' : 'concentration' });
      add('Which releases grew most in the last 90 days?', 'growth', { win: '90', rank: 'gained' });
      break;
    case 'geo': {
      const other = (Array.isArray(songs) ? songs : []).filter((s) => s && s.ok === true && String(s.id) !== String(p.song))[0];
      if (other) add(`Where did ${other.title}’s ${geoQuestionUnit(songs, other.id)} come from?`, 'geo', { song: String(other.id) });
      add('Which releases grew most in the last 90 days?', 'growth', { win: '90', rank: 'gained' });
      break;
    }
    default:
      add('Which releases grew most in the last 90 days?', 'growth', { win: '90', rank: 'gained' });
      add('What might explain a rise in my streams?', 'timing', { metric: 'streams', sens: 'balanced' });
  }
  return out.slice(0, 3);
}

/**
 * explainLink(family) → the drivers question that fits, or null. Non-causal by
 * construction: it opens the drivers family, whose own copy law is "preceded /
 * co-occurred, never caused". Timing is itself the explanation, so it has none.
 */
export function explainLink(family) {
  if (family === 'timing' || !isFamily(family)) return null;
  const streaming = ['growth', 'lift', 'geo', 'surges'].indexOf(family) >= 0;
  return {
    q: streaming ? 'What might explain a rise in my streams?' : 'What might explain a rise in monthly listeners?',
    family: 'timing',
    params: { metric: streaming ? 'streams' : 'listeners', sens: 'balanced' },
    note: 'Lists the posts and releases that came just before each rise. Timing only — it never says one caused the other.',
  };
}

// ── 5 · THE FOCUS (a release the question named) ────────────────────────────

/**
 * focusFacts(focus, { findings, growthRaw, growthVMFn, params }) → the lines the
 * focus panel prints, each measured, or [] when nothing is on record.
 * `findingSentences` come from the roster (non-causal by the adapter's rule).
 */
export function focusFindingRows(focus, findings) {
  if (!focus || !focus.title) return [];
  const rows = findings && findings.read === true && Array.isArray(findings.findings) ? findings.findings : [];
  const want = normalizeText(focus.title);
  // A stored sustained-rise whose measured week is not above its own baseline
  // is not a rise (findings-adapter.js drops these from every Today card for
  // the same reason — "0/week against a 0 baseline" is a pre-fix artefact).
  const hollow = (f) => {
    if (f.detectorId !== 'cusum-quiet-gainer') return false;
    const now = evidenceUnits(f, 'weeklyDeltaMicros');
    const base = evidenceUnits(f, 'baselineMedianMicros');
    return now !== null && base !== null && !(now > base);
  };
  return rows.filter((f) => f && f.entity && normalizeText(f.entity) === want
    && (f.detectorId === 'cusum-quiet-gainer' || f.detectorId === 'milestone-ladder') && !hollow(f))
    .sort((a, b) => (((b.window && b.window.end) || '') > ((a.window && a.window.end) || '') ? 1 : -1))
    .slice(0, 3);
}

/**
 * focusOwnRise(focus, findings) → the named release's own newest measured
 * movement, or null when nothing is on record for it.
 *
 * `{ title, kind: 'rise'|'crossing', start, end, platformLabel, weekly }` —
 * a sustained rise (cusum-quiet-gainer) is preferred over a ladder crossing.
 * `weekly` is the detector's measured units/week (null when not measured —
 * never a figure composed here). Fix-loop A (2026-09-24 optimize-16): the
 * drivers answer leads with THIS window when a question names an entity.
 */
export function focusOwnRise(focus, findings) {
  const found = focusFindingRows(focus, findings);
  const own = found.filter((fr) => fr.window && fr.detectorId === 'cusum-quiet-gainer')[0]
    || found.filter((fr) => fr.window)[0] || null;
  if (!own || !own.window.start || !own.window.end) return null;
  const isRise = own.detectorId === 'cusum-quiet-gainer';
  const weekly = isRise ? evidenceUnits(own, 'weeklyDeltaMicros') : null;
  return {
    title: focus.title,
    kind: isRise ? 'rise' : 'crossing',
    start: String(own.window.start).slice(0, 10),
    end: String(own.window.end).slice(0, 10),
    platformLabel: platformLabel(own.platform) || null,
    weekly: Number.isFinite(weekly) && weekly > 0 ? weekly : null,
  };
}

/**
 * risesOverlapping(timingRaw, params, window) → `{ total, overlapping }` | null.
 *
 * For a "why did X rise?" question answered by the drivers family (which reads
 * the whole catalog's streams): which of the catalog rises the drivers read
 * found overlap the named release's own measured rise window. This is what
 * turns the catalog-level answer into a statement about X — or an honest "none
 * of them overlaps it". Pure; reads the same slice timingVM reads.
 */
export function risesOverlapping(timingRaw, params, window) {
  if (!timingRaw || timingRaw.unread || !window || !window.start || !window.end) return null;
  const p = (params && params.timing) || DEFAULT_PARAMS.timing;
  const metric = p.metric === 'streams' ? 'streams' : 'listeners';
  const sens = ['strict', 'balanced', 'exploratory'].indexOf(p.sens) >= 0 ? p.sens : 'balanced';
  const read = timingRaw.byMetric ? timingRaw.byMetric[metric] : null;
  if (!read) return null;
  const slice = read.byProfile ? read.byProfile[sens] : read;
  const rises = slice && Array.isArray(slice.rises) ? slice.rises : null;
  if (!rises) return null;
  const s = String(window.start).slice(0, 10);
  const e = String(window.end).slice(0, 10);
  const overlapping = rises.filter((r) => r && r.windowStart && r.windowEnd
    && String(r.windowStart).slice(0, 10) <= e && String(r.windowEnd).slice(0, 10) >= s);
  return { total: rises.length, overlapping };
}
