// core/query-parse.js — 2026-09-27 optimize-16 cmdk.
//
// The ⌘K query parser and scorer. Deterministic: no network, no LLM, no DOM.
// A typed query is read into ENTITIES (artist, release, platform, metric,
// time window, intent, action verb), and every candidate the palette could
// show — an Ask question, a release / post / pin, an action, a setting — is
// scored against those entities. A candidate below its RELEVANCE THRESHOLD is
// not shown at all: an honest "No good match" beats a weak result.
//
// Honesty rules the scorer enforces (owner bar, 2026-09-27):
//   * A named platform or metric that a question cannot answer DISQUALIFIES
//     it ("instagram followers" never lands on a Spotify listeners answer).
//   * A lone generic word ("streams") is not enough to claim an answer; it
//     earns the nearest suggestions instead.

// ── Normalisation ───────────────────────────────────────────────────────────

/** lower-case, accents stripped, punctuation → space, whitespace collapsed. */
export function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

export function tokensOf(s) {
  const t = norm(s);
  return t ? t.split(' ') : [];
}

/** Damerau-Levenshtein distance, capped (returns cap+1 when above). */
export function editDistance(a, b, cap = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = [];
  for (let i = 0; i <= a.length; i += 1) { d[i] = [i]; }
  for (let j = 0; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
      d[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return cap + 1;
  }
  return d[a.length][b.length];
}

/** Does query token `q` match word `w`? exact, prefix (≥3), or a typo (≥5 chars: 1 edit, ≥8: 2). */
export function tokenMatches(q, w) {
  if (!q || !w) return false;
  if (q === w) return true;
  if (q.length >= 3 && w.startsWith(q)) return true;
  // Typos only on longer words: "post"→"most"/"lost" must never cross lexicons.
  if (q.length >= 5 && w.length >= 5) {
    const cap = Math.min(q.length, w.length) >= 8 ? 2 : 1;
    return editDistance(q, w, cap) <= cap;
  }
  return false;
}

// ── Lexicons ────────────────────────────────────────────────────────────────

export const PLATFORM_SYNONYMS = Object.freeze({
  spotify: ['spotify', 'spotty'],
  apple: ['apple', 'applemusic', 'apple music', 'itunes'],
  youtube: ['youtube', 'yt', 'you tube'],
  instagram: ['instagram', 'insta', 'ig', 'gram'],
  tiktok: ['tiktok', 'tik tok'],
  facebook: ['facebook', 'fb'],
  soundcloud: ['soundcloud'],
  amazon: ['amazon'],
  deezer: ['deezer'],
  twitter: ['twitter'],
});
/** Streaming services (streams / listeners live here); the rest are social. */
export const STREAMING_PLATFORMS = Object.freeze(['spotify', 'apple', 'youtube', 'soundcloud', 'amazon', 'deezer']);

export const METRIC_SYNONYMS = Object.freeze({
  streams: ['streams', 'stream', 'plays', 'play', 'listens', 'spins', 'streaming'],
  listeners: ['listeners', 'listener', 'monthly listeners', 'mls', 'ml'],
  followers: ['followers', 'follower', 'fans', 'fan', 'subs', 'subscribers', 'subscriber', 'following', 'audience'],
  views: ['views', 'view', 'impressions', 'reach'],
  likes: ['likes', 'like', 'engagement', 'comments', 'shares'],
});

export const INTENT_WORDS = Object.freeze({
  why: ['why', 'explain', 'reason', 'cause', 'caused', 'behind', 'driver', 'drivers', 'drove'],
  rise: ['rise', 'rose', 'risen', 'up', 'jump', 'jumped', 'spike', 'spiked', 'surge', 'grew', 'grow', 'growth', 'growing', 'gain', 'gained', 'gains', 'increase', 'increased', 'climb', 'climbed', 'boost'],
  drop: ['drop', 'dropped', 'fall', 'fell', 'down', 'decline', 'declined', 'dip', 'dipped', 'lost', 'loss', 'decrease', 'flop', 'flopped'],
  best: ['best', 'top', 'most', 'biggest', 'highest', 'strongest', 'winning', 'viral', 'outperform', 'outperformed', 'hit', 'hits'],
  worst: ['worst', 'underperforming', 'underperformers', 'weakest', 'lowest', 'least', 'underperform', 'underperformed', 'short', 'bad', 'poor'],
  fastest: ['fastest', 'percent', 'pct', '%', 'quickest', 'rate'],
  compare: ['compare', 'versus', 'vs', 'against'],
  how: ['how', 'doing', 'going', 'performing', 'status'],
  when: ['when'],
  where: ['where', 'country', 'countries', 'city', 'cities', 'geography', 'geo', 'map', 'location', 'locations', 'region', 'regions'],
});

/** Topic words: nouns that point at a family's subject. */
export const TOPIC_WORDS = Object.freeze({
  posts: ['post', 'posts', 'video', 'videos', 'reel', 'reels', 'content', 'upload', 'uploads', 'tiktoks', 'clip', 'clips'],
  releases: ['release', 'releases', 'song', 'songs', 'track', 'tracks', 'single', 'singles', 'album', 'albums', 'ep', 'catalog', 'music'],
  pitching: ['pitch', 'pitches', 'pitching', 'pitched', 'playlist', 'playlists', 'submission', 'submissions', 'submitted'],
  curators: ['curator', 'curators', 'accepted', 'accepts', 'approved', 'placements', 'placement'],
  latest: ['latest', 'newest', 'new', 'recent', 'last release', 'last single', 'last song'],
  firstweek: ['first week', 'first 7 days', 'first days', 'early', 'trajectory', 'trajectories', 'behave'],
  payoff: ['pay', 'paid', 'payoff', 'worth', 'roi', 'work', 'worked', 'working', 'effective'],
  launch: ['launch', 'launching', 'starting', 'start', 'started', 'opening', 'debut'],
  lift: ['lift', 'lifted', 'bump', 'after', 'impact'],
});

/** Action verbs. An action row appears only when one of these is typed. */
export const ACTION_VERBS = Object.freeze({
  note: ['new note', 'add note', 'write note', 'note', 'jot'],
  task: ['new task', 'add task', 'task', 'todo', 'to do', 'remind'],
  present: ['present', 'presentation', 'present this week', 'sweep', 'slideshow', 'meeting'],
  capture: ['capture', 'capture next', 'collect', 'scrape', 'refresh'],
});

const STOP = new Set([
  'a', 'an', 'the', 'my', 'me', 'i', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'did', 'do', 'does',
  'is', 'are', 'was', 'were', 'which', 'what', 'it', 'its', 'this', 'that', 'than', 'their', 'there',
  'by', 'with', 'from', 'over', 'show', 'tell', 'about', 'get', 'go', 'much', 'many', 'so', 'has', 'have',
  'had', 'be', 'been', 'we', 'our', 'us', 'can', 'could', 'should', 'would', 'will', 'please', 'any', 'all',
  'find', 'open', 'see', 'look', 'give', 'am', 'at', 'since', 'past', 'days', 'day', 'months', 'month',
  'weeks', 'year', 'years', 'ago', 'went', 'got', 'gone', 'been', 'getting', 'thing', 'things', 'stuff',
]);

// ── Time windows ────────────────────────────────────────────────────────────
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * parseWindow(normText, now) → { days, label } | null.
 * "this week" 7 · "last week" 14 · "this month"/"last month" 30 · "90 days" 90 ·
 * "3 months" 90 · "this year"/"12 months" 365 · "since June" → days since
 * June 1 of the latest June not after `now`.
 */
export function parseWindow(t, now = null) {
  const s = ` ${t} `;
  let m;
  if ((m = s.match(/ (\d{1,3}) ?(d|day|days) /))) return { days: Number(m[1]), label: `last ${m[1]} days` };
  if ((m = s.match(/ (\d{1,2}) ?(w|wk|wks|week|weeks) /))) return { days: Number(m[1]) * 7, label: `last ${m[1]} weeks` };
  if ((m = s.match(/ (\d{1,2}) ?(m|mo|mos|month|months) /))) return { days: Number(m[1]) * 30, label: `last ${m[1]} months` };
  if (/ (this|past|last) year | 12 months | yearly | annual /.test(s)) return { days: 365, label: 'last 12 months' };
  if (/ (this|past) week | weekly | today | yesterday /.test(s)) return { days: 7, label: 'this week' };
  if (/ last week /.test(s)) return { days: 14, label: 'last week' };
  if (/ (this|past|last) month | monthly /.test(s)) return { days: 30, label: 'last month' };
  if (/ (this|past|last) quarter /.test(s)) return { days: 90, label: 'last 3 months' };
  if ((m = s.match(/ since (january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec) /))) {
    const idx = MONTHS.findIndex((mm) => mm.startsWith(m[1].slice(0, 3)));
    const ref = now ? new Date(now) : new Date();
    let y = ref.getUTCFullYear();
    if (idx > ref.getUTCMonth()) y -= 1;
    const from = Date.UTC(y, idx, 1);
    const days = Math.max(1, Math.round((ref.getTime() - from) / 86400000));
    return { days, label: `since ${MONTHS[idx].charAt(0).toUpperCase()}${MONTHS[idx].slice(1)}` };
  }
  return null;
}

// ── Entity extraction ───────────────────────────────────────────────────────

function _phraseHit(t, toks, phrase) {
  if (phrase.includes(' ')) return (` ${t} `).includes(` ${phrase} `);
  if (phrase.length <= 2 || phrase === '%') return toks.includes(phrase);
  return toks.some((w) => tokenMatches(w, phrase) && (w.length >= 3));
}

function _lexHit(t, toks, lex) {
  const hits = [];
  for (const key of Object.keys(lex)) {
    if (lex[key].some((p) => _phraseHit(t, toks, p))) hits.push(key);
  }
  return hits;
}

/**
 * Best title match of the query against a list of `{ id, title }`.
 * → { item, score (0..1), mode: 'exact'|'contains'|'tokens' } | null.
 * Accent-, case- and punctuation-insensitive; tolerates one typo per word.
 */
export function matchTitle(query, items) {
  const qt = norm(query);
  if (!qt) return null;
  const qToks = qt.split(' ');
  let best = null;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.title) continue;
    const tt = norm(it.title);
    if (!tt) continue;
    let score = 0; let mode = null;
    if (tt === qt) { score = 1; mode = 'exact'; } else if ((` ${qt} `).includes(` ${tt} `) && tt.length >= 3) {
      score = 0.9; mode = 'contains';
    } else {
      const tToks = tt.split(' ').filter((w) => !STOP.has(w) || tt.split(' ').length === 1);
      if (!tToks.length) continue;
      // Title words covered by the query (typo-tolerant), and query words that are title words.
      const covered = tToks.filter((w) => qToks.some((q) => tokenMatches(q, w))).length;
      const qCovered = qToks.filter((q) => !STOP.has(q) && tToks.some((w) => tokenMatches(q, w))).length;
      const qReal = qToks.filter((q) => !STOP.has(q)).length || 1;
      if (covered === tToks.length && covered > 0) {
        score = 0.6 + 0.3 * (qCovered / qReal); mode = 'tokens';
      } else if (qCovered === qReal && qCovered >= 1 && qt.length >= 3) {
        // The whole query is a prefix/typo of part of the title ("green" → Amber Signal).
        score = 0.5 + 0.3 * (covered / tToks.length); mode = 'partial';
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { item: it, score, mode };
  }
  return best;
}

/**
 * parseQuery(text, { artists, releases, now }) → the entities in a query.
 *   { raw, text, tokens, content (non-stop, non-entity tokens),
 *     artist, release, platforms[], metrics[], window, intents[], topics[],
 *     verbs[], question (bool) }
 */
export function parseQuery(raw, { artists = [], releases = [], now = null } = {}) {
  const text = norm(raw);
  const tokens = text ? text.split(' ') : [];
  const platforms = _lexHit(text, tokens, PLATFORM_SYNONYMS);
  const metrics = _lexHit(text, tokens, METRIC_SYNONYMS);
  // "monthly listeners" is a listeners metric, not a "this month" window.
  const winText = metrics.includes('listeners') ? text.replace(/monthly listeners?/g, 'listeners') : text;
  const window = parseWindow(winText, now);
  const intents = _lexHit(text, tokens, INTENT_WORDS);
  const topics = _lexHit(text, tokens, TOPIC_WORDS);
  const verbs = _lexHit(text, tokens, ACTION_VERBS);
  const artistHit = matchTitle(text, (artists || []).flatMap((a) => [a && a.name, ...((a && a.aliases) || [])]
    .filter(Boolean).map((n) => ({ id: a.id, title: n, artist: a }))));
  const artist = artistHit && artistHit.score >= 0.85 ? artistHit.item.artist : null;
  const relHit = matchTitle(text, releases);
  const release = relHit && relHit.score >= 0.6 ? { ...relHit.item, score: relHit.score, mode: relHit.mode } : null;
  const known = new Set();
  const addLex = (lex) => { for (const k of Object.keys(lex)) for (const p of lex[k]) for (const w of p.split(' ')) known.add(w); };
  [PLATFORM_SYNONYMS, METRIC_SYNONYMS, INTENT_WORDS, TOPIC_WORDS, ACTION_VERBS].forEach(addLex);
  const entityWords = new Set([...(release ? tokensOf(release.title) : []), ...(artist ? tokensOf(artist.name) : [])]);
  const content = tokens.filter((w) => !STOP.has(w) && !entityWords.has(w) && !/^\d+$/.test(w)
    && ![...known].some((k) => k.length >= 3 && tokenMatches(w, k)) && !known.has(w));
  const question = /\?$/.test(String(raw || '').trim())
    || /^(why|what|which|where|when|who|how|did|does|do|is|are|was|were|has|have|can)\b/.test(text);
  return { raw: String(raw || ''), text, tokens, content, artist, release, platforms, metrics, window, intents, topics, verbs, question };
}

// ── Answer profiles ─────────────────────────────────────────────────────────
// What each Ask question (family + params) answers, in entity terms.
//   core:     intents/topics — at least one must be present to claim the question
//   metrics:  metrics it can speak about (a different named metric disqualifies)
//   platforms: platforms it covers ('*' any streaming service; [] = platform-free)
//   social:   true when it is about posts (social platforms allowed)
//   bonus:    extra words that sharpen the pick between siblings
export const ANSWER_PROFILES = Object.freeze([
  { family: 'timing', match: { metric: 'streams' }, core: ['why', 'rise'], metrics: ['streams'], platforms: '*', bonus: ['why'], needMetric: true },
  { family: 'timing', match: { metric: 'listeners' }, core: ['why', 'rise'], metrics: ['listeners'], platforms: ['spotify'], bonus: ['why'], needMetric: true },
  { family: 'growth', match: { win: '90', rank: 'gained' }, core: ['rise', 'best', 'releases'], metrics: ['streams'], platforms: '*', bonus: ['releases', 'best'], win: 90, deny: ['where', 'fastest', 'posts', 'why', 'curators', 'pitching'] },
  { family: 'growth', match: { win: '30', rank: 'pct' }, core: ['fastest'], metrics: ['streams'], platforms: '*', bonus: ['fastest', 'releases'], win: 30, deny: ['where', 'posts'] },
  { family: 'growth', match: { win: '365', rank: 'gained' }, core: ['rise', 'best', 'releases'], metrics: ['streams'], platforms: '*', bonus: ['releases'], win: 365, deny: ['where', 'fastest', 'posts', 'why', 'curators', 'pitching'] },
  { family: 'lift', match: {}, core: ['lift'], metrics: ['streams'], platforms: '*', bonus: ['latest', 'releases', 'lift', 'rise'], needAll: ['lift'] },
  { family: 'launch', match: {}, core: ['launch', 'how'], metrics: ['streams'], platforms: '*', bonus: ['latest', 'launch', 'releases'], needAll: ['latest'] },
  { family: 'outliers', match: { dir: 'above' }, core: ['posts'], metrics: ['views', 'likes'], platforms: 'social', bonus: ['best', 'rise'], needAll: ['posts'], deny: ['worst', 'drop', 'firstweek'] },
  { family: 'outliers', match: { dir: 'below' }, core: ['posts'], metrics: ['views', 'likes'], platforms: 'social', bonus: ['worst', 'drop'], needAll: ['posts'], needAny: ['worst', 'drop'] },
  { family: 'trajectories', match: {}, core: ['firstweek'], metrics: ['views', 'likes'], platforms: 'social', bonus: ['posts', 'firstweek', 'how'], needAll: ['posts', 'firstweek'] },
  { family: 'pitching', match: { view: 'roi' }, core: ['pitching', 'payoff'], metrics: [], platforms: ['spotify'], bonus: ['payoff', 'pitching'], needAny: ['pitching'], deny: ['curators'] },
  { family: 'pitching', match: { view: 'concentration' }, core: ['curators'], metrics: [], platforms: ['spotify'], bonus: ['curators', 'best', 'pitching'] },
  { family: 'geo', match: {}, core: ['where'], metrics: ['streams', 'listeners'], platforms: ['spotify', 'apple'], bonus: ['where'] },
]);

function _profileFor(item) {
  const p = item && item.params ? item.params : {};
  return ANSWER_PROFILES.find((pr) => pr.family === item.family
    && Object.keys(pr.match).every((k) => String(p[k] == null ? '' : p[k]) === String(pr.match[k]))) || null;
}

/** Relevance threshold for an answer (see scoreAnswer). */
export const ANSWER_THRESHOLD = 4;
/** Relevance threshold for a thing (a title match, 0..10). */
export const THING_THRESHOLD = 5;

/**
 * scoreAnswer(parsed, item) → { score, profile } — item is a catalog question
 * `{ family, params, q }`. Score 0 means disqualified. ≥ ANSWER_THRESHOLD shows.
 */
export function scoreAnswer(parsed, item) {
  const pr = _profileFor(item);
  if (!pr) return { score: 0, profile: null };
  // A named SOCIAL platform ("why did instagram jump") is itself about posts:
  // on Instagram/TikTok the only thing a question here can read is posts.
  const socialNamed = pr.platforms === 'social' && parsed.platforms.some((pl) => !STREAMING_PLATFORMS.includes(pl));
  const has = (k) => parsed.intents.includes(k) || parsed.topics.includes(k) || (k === 'posts' && socialNamed);
  // Disqualifiers first: a named platform or metric this question cannot speak about.
  if (parsed.platforms.length) {
    const ok = parsed.platforms.every((pl) => {
      if (pr.platforms === '*') return STREAMING_PLATFORMS.includes(pl);
      if (pr.platforms === 'social') return true;
      return pr.platforms.includes(pl);
    });
    if (!ok) return { score: 0, profile: pr };
  }
  if (parsed.metrics.length && !parsed.metrics.some((m) => pr.metrics.includes(m))) return { score: 0, profile: pr };
  if (pr.needMetric && !parsed.metrics.length && !has('why')) return { score: 0, profile: pr };
  if (pr.needMetric && !parsed.metrics.length && pr.match.metric === 'listeners') return { score: 0, profile: pr };
  if (pr.needAll && !pr.needAll.every(has)) return { score: 0, profile: pr };
  if (pr.needAny && !pr.needAny.some(has)) return { score: 0, profile: pr };
  if (pr.deny && pr.deny.some(has)) return { score: 0, profile: pr };
  // "posts" questions never answer a release-titled query, and vice versa.
  if (pr.platforms === 'social' && parsed.topics.includes('releases') && !parsed.topics.includes('posts')) return { score: 0, profile: pr };
  const coreHits = pr.core.filter(has).length;
  if (!coreHits) return { score: 0, profile: pr };
  let score = 3 + coreHits;
  // A generic noun alone ("music", "posts") names a subject, not a question.
  const GENERIC = ['releases', 'posts', 'latest'];
  if (!parsed.intents.length && !parsed.metrics.length && pr.core.filter(has).every((k) => GENERIC.includes(k))) score -= 2;
  score += pr.bonus.filter(has).length * 0.75;
  if (parsed.metrics.some((m) => pr.metrics.includes(m))) score += 1.5;
  if (parsed.platforms.length) score += 0.5;
  if (parsed.release && (item.family === 'growth' || item.family === 'timing' || item.family === 'geo')) score += 0.5;
  if (pr.win && parsed.window) score += Math.abs(parsed.window.days - pr.win) <= pr.win * 0.35 ? 1.5 : -1;
  else if (pr.win && !parsed.window) score += pr.win === 90 ? 0.4 : 0;
  // Unexplained words cost: a query that is mostly about something else is not this question.
  score -= parsed.content.length * 1.25;
  return { score, profile: pr };
}

/** scoreThing(parsed, title) → 0..10 from a title match (release, post caption, pin, note). */
export function scoreThing(query, title) {
  const hit = matchTitle(query, [{ title }]);
  if (!hit) return 0;
  return Math.round(hit.score * 100) / 10;
}
