'use strict';

// _same-post-match.js — THE ONE definition of "the same post" (optimize-16 w0-7).
//
// Before this module the app had two answers to "are these two placements the
// same creative?":
//   * Compare (compare-read-model.js) grouped on the hashtag-stripped caption
//     CORE with an 8-char floor and graded confidence by publish-date spread;
//   * Content (renderer posts.js) grouped on an exact normalized caption.
// Neither caught a clip whose caption the artist tailored per platform. Elias
// Thorne's Voice/Dubré clip (IG reel 1651 at 4,221,780 views, YT short 1646,
// FB video 1631, TikTok 1644) sat on four separate cards because the captions
// read "…on the stage❤️ @btvthestage @raphaeldubre", "…on The Stage",
// "…The Stage Raphael Dubré... See more" and "…@BTV's The Stage".
//
// This module holds two layers, both PURE (strings and plain row objects in,
// plain objects out; no DB, no clock):
//
//   1. The Compare primitives, moved here verbatim from compare-read-model.js
//      (which re-exports them unchanged, so Compare, the same-post trajectory
//      lens and cohort trajectories keep byte-identical behaviour):
//      normalizeCaption, captionCore, isSoundCloudBareTitle, groupConfidence,
//      overrideKey, CORE_FLOOR_CHARS, MIN_AUTO_MATCH_CHARS, SC_BARE_MAX_CHARS.
//
//   2. suggestSameCreatives(rows) — the "same creative" SUGGESTION matcher for
//      Content. It builds on the Compare core and adds three tolerances the
//      real data needs: @mentions and URLs are ignored like hashtags; accents
//      fold (dubré = dubre); a caption that is the word-for-word START of
//      another (a platform truncating, or the artist adding a tag line) matches.
//      A last, looser tier matches captions that share most of their words
//      when they were published the same day.
//
// A suggestion is never applied on its own. It is shown to the owner, who
// confirms it; only then is a row written to post_group_overrides (source
// 'suggestion-accepted', rules_version = RULES_VERSION). That is why the looser
// tiers are acceptable here while Compare keeps its exact-core rule for the
// groups it builds automatically.

// ── Compare primitives (moved verbatim from compare-read-model.js) ───────────

// I1 (post-ship): grouping + the shortEmpty ledger bucket key on the caption CORE
// (hashtags stripped) with an 8-char floor — lowered from the 12-char full-caption
// floor because real same-day cores like "jazzy zelda"/"evil rhymes" are 11 chars.
// MIN_AUTO_MATCH_CHARS is retained as an exported parity constant; CORE_FLOOR_CHARS
// is the live grouping/ledger threshold.
const CORE_FLOOR_CHARS      = 8;   // core (hashtags stripped) floor to auto-group / not-shortEmpty
const MIN_AUTO_MATCH_CHARS  = 12;  // legacy full-caption floor (kept for parity/exports)
const SC_BARE_MAX_CHARS     = 48;  // SoundCloud short catalog-title ceiling

// ── normalizeCaption — order is load-bearing (COMPARE-SPEC §2.3 / §4.1) ──────
//
//   1. NFC normalize
//   2. strip zero-width: U+200B (ZWSP) U+200C (ZWNJ) U+200D (ZWJ) U+FEFF (BOM)
//      — post id=200 carries a literal U+200B; without this it never matches.
//   3. lowercase (461/1000 captions carry uppercase)
//   4. collapse internal whitespace, trim
//   5. truncation: when the caption ends with an ellipsis, the trailing token was
//      chopped mid-word, so drop it before the '…'. wasTruncated flags this so the
//      grouping pass can demote confidence and the renderer can show a note. The
//      ≥12-char auto-group floor (E19) is applied by the caller, NOT here, so this
//      stays a pure string transform.
// No stemming: '#cover' ≠ '#covers' stay distinct (intentional — see E18 tests).
function stripZeroWidth(value) {
  return String(value)
    .replace(/\u200B/g, '')
    .replace(/\u200C/g, '')
    .replace(/\u200D/g, '')
    .replace(/\uFEFF/g, '');
}

function normalizeCaption(raw) {
  if (!raw || typeof raw !== 'string') return { normalized: '', wasTruncated: false };
  let s = raw.normalize('NFC');                                  // 1. NFC
  s = stripZeroWidth(s);                                         // 2. strip ZWSP/ZWNJ/ZWJ/BOM
  s = s.toLowerCase();                                           // 3. lowercase
  s = s.replace(/\s+/g, ' ').trim();                             // 4. collapse whitespace, trim
  let wasTruncated = false;                                      // 5. truncation prefix
  if (s.endsWith('…')) {                                         // trailing '…'
    wasTruncated = true;
    s = s.replace(/\s*\S*…$/, '').trim();
  }
  return { normalized: s, wasTruncated };
}

// ── captionCore — hashtag-stripped match key (I1, post-ship) ──────────────────
//
// Strip every hashtag (`/#[\p{L}\p{N}_]+/gu` → ' ') FIRST, then run the EXACT
// SAME normalizeCaption pipeline. Returns { core, wasTruncated }.
function captionCore(raw) {
  if (!raw || typeof raw !== 'string') return { core: '', wasTruncated: false };
  const stripped = raw.replace(/#[\p{L}\p{N}_]+/gu, ' ');        // hashtags → space
  const { normalized, wasTruncated } = normalizeCaption(stripped);
  return { core: normalized, wasTruncated };
}

// ── isSoundCloudBareTitle — pure guard (E20 / §2.4) ──────────────────────────
//
// A SoundCloud post is a bare CATALOG title (not social content) when it carries
// no hashtag and its normalized caption is short (≤48).
function isSoundCloudBareTitle(row) {
  if (!row || row.base_platform !== 'soundcloud') return false;
  const raw = row.caption || row.title || row.description || '';
  if (raw.includes('#')) return false;                          // any hashtag → not bare-title
  const { normalized } = normalizeCaption(raw);
  return normalized.length <= SC_BARE_MAX_CHARS;
}

// Time-window confidence tier from UTC published_at (E18 step 1). Span computed
// from absolute ms difference ÷ 86,400,000 so a UTC-midnight straddle does not
// inflate the day count. <2 datable rows → 'review' (cannot establish a window).
function groupConfidence(rows) {
  const ts = rows
    .map((r) => (r.published_at ? new Date(r.published_at).getTime() : null))
    .filter((ms) => ms != null && Number.isFinite(ms));
  if (ts.length < 2) return { tier: 'review', spanDays: null };
  const spanDays = Math.round(((Math.max(...ts) - Math.min(...ts)) / 86_400_000) * 100) / 100;
  const tier = spanDays <= 1 ? 'high' : spanDays <= 3 ? 'medium' : 'review';
  return { tier, spanDays };
}

// The A5 override-store key: the sorted post-id list joined by ',' — NO hashing.
function overrideKey(ids) {
  return ids
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b)
    .join(',');
}

// ── Creative suggestions (new in optimize-16 w0-7) ───────────────────────────

// Bumped whenever the suggestion rules below change, and stamped on every
// accepted suggestion (post_group_overrides.rules_version).
const RULES_VERSION = 1;

// Tier thresholds. Each was checked against the real clone (2026-09-25):
//   * Elias's Voice/Dubré clip: 4 placements, publish spread 5.6 days, captions
//     share the 7-word start "singing with raphael dubre on the stage".
//   * Elias's reaction video: YT 1645 + FB 1648 share the start
//     "my reaction to singing with raphael dubre".
//   * Delia's 9/11 post: IG 1640 + FB 1641, same day, differently worded.
const START_MIN_WORDS = 4;          // the shorter caption needs ≥4 words to be a "start" match
const START_MIN_CHARS = 16;         // …and ≥16 characters
const START_MAX_SPAN_DAYS = 7;      // a start match must be published within 7 days
const SIMILAR_MAX_SPAN_DAYS = 1;    // a looser word-overlap match must be the same day (≤24h)
const SIMILAR_MIN_SHARED = 4;       // …sharing ≥4 content words
const SIMILAR_MIN_JACCARD = 0.5;    // …and at least half the combined content words
const EXACT_MAX_SPAN_DAYS = 31;     // an identical caption more than a month apart is a repost, not a cross-post

// Words too common to count as shared content in the loose tier.
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by',
  'from', 'is', 'it', 'its', 'this', 'that', 'my', 'your', 'you', 'me', 'we', 'our', 'i',
  'be', 'are', 'was', 'so', 'all', 'as', 'up', 'out', 'now', 'new', 'link', 'bio',
]);

// "… See more" / "...See more" tails appended by Facebook and Instagram when a
// caption is cut. The token glued to the ellipsis was chopped mid-word and is
// dropped; a token separated from it by a space was complete and is kept.
const SEE_MORE_TAIL = /\S*(?:\.{3}|…)\s*see more\s*$/u;
const ELLIPSIS_TAIL = /\S*…\s*$/u;

/**
 * captionStem(raw) → { stem, words, wasTruncated }
 * The suggestion matcher's key. Pure. Steps, in order:
 *   NFC → strip invisibles → lowercase → drop a truncation tail ("… See more",
 *   or a trailing '…', with the chopped word glued to it) → remove hashtags,
 *   @mentions and URLs → fold accents (é → e) → every non letter/number
 *   becomes a space (emoji, punctuation, "9/11" → "9 11") → collapse.
 */
function captionStem(raw) {
  if (!raw || typeof raw !== 'string') return { stem: '', words: [], wasTruncated: false };
  let s = stripZeroWidth(raw.normalize('NFC')).toLowerCase().replace(/\s+/g, ' ').trim();
  let wasTruncated = false;
  if (SEE_MORE_TAIL.test(s)) {
    wasTruncated = true;
    s = s.replace(SEE_MORE_TAIL, '');
  } else if (ELLIPSIS_TAIL.test(s)) {
    wasTruncated = true;
    s = s.replace(ELLIPSIS_TAIL, '');
  }
  s = s
    .replace(/https?:\/\/\S+/gu, ' ')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/@[\p{L}\p{N}_.'’]+/gu, ' ')
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const words = s ? s.split(' ') : [];
  return { stem: words.join(' '), words, wasTruncated };
}

function _publishedMs(row) {
  if (!row || !row.published_at) return null;
  const ms = new Date(row.published_at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function _isPrefixWords(shorter, longer) {
  if (shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) if (shorter[i] !== longer[i]) return false;
  return true;
}

function _contentWords(words) {
  return new Set(words.filter((w) => !STOP_WORDS.has(w)));
}

// Kinds, strongest first. The rank orders edges when groups are formed.
const KIND_RANK = Object.freeze({ 'same-caption': 3, 'caption-start': 2, 'similar-caption': 1 });

/**
 * matchPair(a, b) → null | { kind, spanDays }
 * a/b are prepared entries ({ row, stemInfo, contentWords, ms }). Pure.
 * Never matches two placements on the same platform account (platform_key), and
 * never matches an undated placement (its spread cannot be established).
 */
function _matchPrepared(a, b) {
  if (a.row.platform_key === b.row.platform_key) return null;
  if (a.ms == null || b.ms == null) return null;
  const spanDays = Math.abs(a.ms - b.ms) / 86_400_000;
  const sa = a.stemInfo;
  const sb = b.stemInfo;
  if (!sa.stem || !sb.stem) return null;
  if (sa.stem === sb.stem) {
    if (sa.stem.length < CORE_FLOOR_CHARS || spanDays > EXACT_MAX_SPAN_DAYS) return null;
    return { kind: 'same-caption', spanDays };
  }
  const [short, long] = sa.words.length <= sb.words.length ? [sa, sb] : [sb, sa];
  if (short.words.length >= START_MIN_WORDS && short.stem.length >= START_MIN_CHARS
      && _isPrefixWords(short.words, long.words)) {
    return spanDays <= START_MAX_SPAN_DAYS ? { kind: 'caption-start', spanDays } : null;
  }
  if (spanDays <= SIMILAR_MAX_SPAN_DAYS) {
    let shared = 0;
    for (const w of a.contentWords) if (b.contentWords.has(w)) shared++;
    const union = a.contentWords.size + b.contentWords.size - shared;
    if (shared >= SIMILAR_MIN_SHARED && union > 0 && shared / union >= SIMILAR_MIN_JACCARD) {
      return { kind: 'similar-caption', spanDays };
    }
  }
  return null;
}

function _prepare(row) {
  const raw = row.caption || row.title || row.description || '';
  const stemInfo = captionStem(raw);
  return { row, stemInfo, contentWords: _contentWords(stemInfo.words), ms: _publishedMs(row) };
}

/** matchPair(rowA, rowB) — the pairwise rule on two raw post rows. Pure. */
function matchPair(rowA, rowB) {
  return _matchPrepared(_prepare(rowA), _prepare(rowB));
}

/**
 * The confidence a suggestion carries. Compare's date tiers (≤1 day high, ≤3
 * medium, else review), capped by how loose the caption match was:
 *   same-caption    → date tier, a truncated caption demotes one step;
 *   caption-start   → at most 'medium';
 *   similar-caption → always 'review'.
 */
function suggestionConfidence(kind, spanDays, wasTruncated) {
  const order = ['review', 'medium', 'high'];
  let tier = spanDays == null ? 'review' : spanDays <= 1 ? 'high' : spanDays <= 3 ? 'medium' : 'review';
  if (kind === 'same-caption' && wasTruncated) tier = order[Math.max(0, order.indexOf(tier) - 1)];
  if (kind === 'caption-start' && tier === 'high') tier = 'medium';
  if (kind === 'similar-caption') tier = 'review';
  return tier;
}

function _plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function _reason(kind, spanDays) {
  const days = spanDays == null ? null : Math.ceil(spanDays - 1e-9);
  const when = days == null ? 'publish dates unknown'
    : days <= 1 ? 'published within a day'
      : `published within ${_plural(days, 'day')}`;
  if (kind === 'same-caption') return `Same caption, ${when}`;
  if (kind === 'caption-start') return `Captions start the same way, ${when}`;
  return `Captions share most of their words, ${when}`;
}

/**
 * creativeGroupId(postIds) → a post_group_overrides group id for a new manual
 * creative: 'cr-' + the sorted post ids joined by '-'. Deterministic, so
 * confirming the same suggestion twice writes the same id, and unique to the
 * member set, so a new group never silently absorbs the leftovers of an older
 * one. Fits the write model's [a-z0-9:_-]{1,120} rule; a very large set falls
 * back to 'cr-<min>-<max>-n<count>'.
 */
function creativeGroupId(postIds) {
  const ids = [...new Set((postIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .sort((a, b) => a - b);
  if (!ids.length) return null;
  const full = `cr-${ids.join('-')}`;
  if (full.length <= 120) return full;
  return `cr-${ids[0]}-${ids[ids.length - 1]}-n${ids.length}`;
}

/**
 * suggestSameCreatives(rows) → CreativeSuggestion[]
 *
 * rows: plain post rows { id, platform_key, base_platform, caption, title,
 * description, published_at } (extra fields are carried through on `row`).
 * The caller removes rows the owner has already grouped by hand, streaming
 * catalog rows and deleted posts.
 *
 * Pairs are matched with matchPair's rule. Groups are then formed strongest
 * edge first (kind rank, then the smaller date spread), and two groups are only
 * joined when they share no platform account, so a suggestion never puts two
 * placements from one account into one creative.
 *
 * Each suggestion: { suggestionId, postIds (ascending), kind (weakest edge
 * used), confidence, spanDays (whole-group spread, 2 dp), wasTruncated,
 * reason, rows (the member rows, newest first) }. Suggestions are sorted
 * strongest first, then newest. Pure; never throws on odd input.
 */
function suggestSameCreatives(rawRows) {
  const rows = Array.isArray(rawRows) ? rawRows.filter((r) => r && Number.isInteger(r.id)) : [];
  const prepared = rows
    .filter((r) => !isSoundCloudBareTitle(r))
    .map(_prepare)
    .filter((p) => p.stemInfo.stem && p.ms != null)
    .sort((x, y) => x.ms - y.ms || x.row.id - y.row.id);

  // Candidate edges: a sliding window over publish time bounds the pair scan.
  const maxWindowMs = Math.max(EXACT_MAX_SPAN_DAYS, START_MAX_SPAN_DAYS, SIMILAR_MAX_SPAN_DAYS) * 86_400_000;
  const edges = [];
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      if (prepared[j].ms - prepared[i].ms > maxWindowMs) break;
      const m = _matchPrepared(prepared[i], prepared[j]);
      if (m) edges.push({ i, j, ...m });
    }
  }
  edges.sort((e1, e2) => (KIND_RANK[e2.kind] - KIND_RANK[e1.kind]) || (e1.spanDays - e2.spanDays)
    || (e1.i - e2.i) || (e1.j - e2.j));

  // Constrained union-find: a component tracks its platform accounts and the
  // weakest kind it was built with.
  const parent = prepared.map((_, k) => k);
  const keys = prepared.map((p) => new Set([p.row.platform_key]));
  const weakest = prepared.map(() => null);
  const find = (k) => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; };
  for (const e of edges) {
    const ri = find(e.i);
    const rj = find(e.j);
    if (ri === rj) continue;
    let clash = false;
    for (const k of keys[rj]) if (keys[ri].has(k)) { clash = true; break; }
    if (clash) continue;
    parent[rj] = ri;
    for (const k of keys[rj]) keys[ri].add(k);
    const kinds = [weakest[ri], weakest[rj], e.kind].filter(Boolean);
    weakest[ri] = kinds.reduce((a, b) => (KIND_RANK[a] <= KIND_RANK[b] ? a : b));
  }

  const members = new Map();
  prepared.forEach((p, k) => {
    const root = find(k);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(p);
  });

  const out = [];
  for (const [root, list] of members) {
    if (list.length < 2) continue;
    const kind = weakest[root];
    const times = list.map((p) => p.ms);
    const spanDays = Math.round(((Math.max(...times) - Math.min(...times)) / 86_400_000) * 100) / 100;
    const wasTruncated = list.some((p) => p.stemInfo.wasTruncated);
    const postIds = list.map((p) => p.row.id).sort((a, b) => a - b);
    out.push({
      suggestionId: creativeGroupId(postIds),
      postIds,
      kind,
      confidence: suggestionConfidence(kind, spanDays, wasTruncated),
      spanDays,
      wasTruncated,
      reason: _reason(kind, spanDays),
      rows: list.slice().sort((a, b) => b.ms - a.ms || a.row.id - b.row.id).map((p) => p.row),
    });
  }
  const tierRank = { high: 3, medium: 2, review: 1 };
  out.sort((a, b) => (tierRank[b.confidence] - tierRank[a.confidence])
    || (_publishedMs(b.rows[0]) - _publishedMs(a.rows[0]))
    || (a.postIds[0] - b.postIds[0]));
  return out;
}

// ── Content stage-1 AUTO-GROUPS (DESIGN-1.6 §5.3; optimize-16 w2a1i) ────────
//
// The server-side twin of the renderer's stage-1 rule (renderer/social/
// adapters/content-adapter.js AUTO_GROUP_RULE, groupCaptionKey and the cluster
// loop in buildPostGroups), ported verbatim so the grid groups by ONE key the
// read model stamps on every row, computed over the artist's WHOLE post set
// (never one loaded page). Two uploads are one post when:
//   · their normalised captions share the first 18 characters (≥ 8 chars);
//   · they are on different platform keys;
//   · they were published within 2 days of the cluster's first upload, widened
//     by 1 day when either date is not exact (day-only or estimated).
// A group of two or more gets 'a:' + its sorted post ids; a lone upload null.
// Rows under a live manual override are the caller's to leave out.

const AUTO_GROUP_RULE = Object.freeze({ prefixChars: 18, minChars: 8, withinDays: 2, impreciseExtraDays: 1 });

function groupCaptionKey(caption) {
  if (caption == null) return null;
  let s = String(caption).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/https?:\/\/\S+/gi, ' ').replace(/[@#][\p{L}\p{N}_.]+/gu, ' ');
  s = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < AUTO_GROUP_RULE.minChars) return null;
  return s.slice(0, AUTO_GROUP_RULE.prefixChars).trim();
}

function _autoDayNum(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  return m ? Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000) : null;
}

/**
 * autoGroupKeys(rows) → Map(postId → 'a:<ids>' | null).
 * rows: [{ id, pk, caption, captionMissing, day, precision, publishedAt }] —
 * `day`/`precision` from presentation/post-performance publishInfo (the
 * renderer's publishInfo twin). PURE.
 */
function autoGroupKeys(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.id != null).slice();
  const sortKey = (p) => `${p.day || '9999-99-99'}|${p.publishedAt || ''}|${String(p.id).padStart(12, '0')}`;
  list.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
  const out = new Map();
  const byKey = new Map();
  for (const p of list) {
    out.set(p.id, null);
    const k = p.captionMissing ? null : groupCaptionKey(p.caption);
    if (!k || !p.day) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
  }
  for (const ups of byKey.values()) {
    const clusters = [];
    for (const p of ups) {
      const fit = clusters.find((c) => {
        if (c.some((q) => q.pk === p.pk)) return false;
        const first = c[0];
        const a = _autoDayNum(first.day);
        const b = _autoDayNum(p.day);
        if (a == null || b == null) return false;
        const extra = (first.precision !== 'exact' || p.precision !== 'exact') ? AUTO_GROUP_RULE.impreciseExtraDays : 0;
        return Math.abs(b - a) <= AUTO_GROUP_RULE.withinDays + extra;
      });
      if (fit) fit.push(p); else clusters.push([p]);
    }
    for (const c of clusters) {
      if (c.length < 2) continue;
      const key = 'a:' + c.map((q) => Number(q.id)).sort((x, y) => x - y).join('-');
      for (const q of c) out.set(q.id, key);
    }
  }
  return out;
}

module.exports = {
  // Content stage-1 auto-groups (w2a1i)
  AUTO_GROUP_RULE,
  groupCaptionKey,
  autoGroupKeys,
  // Compare primitives (re-exported by compare-read-model.js under their old names)
  CORE_FLOOR_CHARS,
  MIN_AUTO_MATCH_CHARS,
  SC_BARE_MAX_CHARS,
  stripZeroWidth,
  normalizeCaption,
  captionCore,
  isSoundCloudBareTitle,
  groupConfidence,
  overrideKey,
  // Creative suggestions
  RULES_VERSION,
  START_MIN_WORDS,
  START_MIN_CHARS,
  START_MAX_SPAN_DAYS,
  SIMILAR_MAX_SPAN_DAYS,
  SIMILAR_MIN_SHARED,
  SIMILAR_MIN_JACCARD,
  EXACT_MAX_SPAN_DAYS,
  captionStem,
  matchPair,
  suggestionConfidence,
  creativeGroupId,
  suggestSameCreatives,
};
