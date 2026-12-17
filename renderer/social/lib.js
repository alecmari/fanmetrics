import {
  PLATFORM_IDENTITY,
  FALLBACK_HUE,
  basePlatformKey,
} from './platform-palette.js';
// 2026-09-25 optimize-16 w0b (unit 0.6): every number and date formatter in
// this file DELEGATES to the format kernel (DESIGN-1.6 §4.2). Exported names,
// signatures and empty-label contracts are unchanged; the output follows the
// kernel's rules (uppercase K, U+2212 minus, one relative-age ladder always
// paired with its date, year only when not the current year, one Central day
// basis for every instant, thin-spaced window dashes). New code should import
// the kernel.
import {
  toNumber, parseWhen, fmtCount, fmtCompact, fmtDay, fmtAge, fmtMoment,
  fmtWindow, fmtMonth, fmtAxisTicks,
} from './lib/passport-format.js';
import { capFirst } from './lib/text-case.js';

// ONE DAY BASIS (fix round, 2026-09-25): every day label in this file —
// formatDateLabel, shortDateLabel, the ages and the export time — is on the
// kernel's Central calendar (copy level; G-D13 is not adopted structurally, so
// no stored day moves). A bare `YYYY-MM-DD` and a UTC-midnight timestamp (the
// stores' encoding of a bare day) print exactly as stored, so day buckets keep
// their labels; only a real instant is placed on the Central day, which is
// the day its paired age already counts from. A caller that appends its own
// UTC "HH:MM" passes `{ tz: 'UTC' }` as the trailing options argument so the
// day and the time stay on one clock.
function _dayOpts(opts) {
  return opts && typeof opts === 'object' && typeof opts.tz === 'string' ? { tz: opts.tz } : {};
}

export const EN_US = 'en-US';

// PLATFORM_META is DERIVED, not authored (unit 10, U10-08). Its `hue` integers
// used to be a second, independent platform-color table living next to
// components/platform.js's BRAND_HEX and styles/06-platform-hues.css's `--pf-*`
// tokens; all three now resolve from platform-palette.js. The public shape
// ({name, short, hue}), the key set and the key ORDER are unchanged — several
// callers iterate this object.
//
// `hue` is the IDENTITY hue (monogram chips, avatar tint), deliberately not the
// same number as the platform's `--pf-*` PAINT hue; the palette documents the
// per-platform delta and why collapsing them is an owner call.
export const PLATFORM_META = Object.fromEntries(
  Object.entries(PLATFORM_IDENTITY).map(([key, id]) => [
    key,
    { name: id.name, short: id.short, hue: id.identityHue },
  ]),
);

// Bidi embedding/override/isolate controls (U+202A-U+202E, U+2066-U+2069) are
// dropped too (fix16 mop-up xss-a-r1-4): a caption, playlist or artist name
// carrying U+202E could otherwise reorder the handle, date or figure printed
// beside it. Natural right-to-left text needs none of them.
/** Capitalise the first letter of a sentence (not display uppercasing). */
export function sentenceCap(value) {
  const t = String(value == null ? '' : value);
  return t.charAt(0).toUpperCase() + t.slice(1); // upper-ok: sentence start, not a label
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * bidi(value) — escapeHtml(value) wrapped in <bdi> (xss-a-r1-4, FU-BOOT).
 * For captured or synced names and captions printed inline beside other text
 * (a handle, a date, a separator): the browser lays the name out in its own
 * direction, so a right-to-left name — or one that tries to steer direction —
 * never reorders the rest of the line. Text content only, never attributes.
 */
export function bidi(value) {
  return `<bdi>${escapeHtml(value)}</bdi>`;
}

// ONE COMPACT-NUMBER LADDER (2026-09-24 optimize-16 C2).
//
// This used to be two ladders: this file's `formatCompactNumber` (`1.2M`,
// uppercase `K`, null/NaN → "0") and `adapters/_shared/format.js`'s
// `compact` (`1.24M`, lowercase `k`, null → null). They are now one: the core
// lives HERE (format.js already imports lib.js, so the reverse import would
// be a cycle) and format.js's `compact()` delegates to it.
//
// 2026-09-25 optimize-16 w0b: the ladder moved again, into the format kernel
// (`lib/passport-format.js` `fmtCompact`), which both files now delegate to.
// Deliberate changes from the list below: the thousands rung is uppercase `K`
// (DESIGN-1.6 §4.2, matching the platforms' own "13K"), and a negative prints
// the U+2212 minus (`−1.5K`), like every number the kernel prints.
//
//   * lowercase `k`, one decimal at k, two at M/B, fractional trailing zeros
//     trimmed (fractional part ONLY — `10000000` is `10M`, never `1M`);
//   * each rung starts where the rung below would round up to 1000 of itself
//     (999,950 → `1M`, never `1000k`; 999,995,000 → `1B`), so no rung prints
//     four digits of mantissa (the QA `edge` library's "10000M" defect);
//   * negatives are compacted symmetrically (`−1.5K`);
//   * ABSENT ≠ ZERO: `null`, `undefined`, `''`, `NaN`, `±Infinity`, booleans
//     and non-numeric strings return `null` — never `"0"`. A genuine `0`
//     prints `"0"`. The CALLER decides what absence looks like (`'—'` or a
//     typed-absence helper from components/absence.js) — do not interpolate
//     the return value unguarded.

/**
 * finiteNumber(x) → a finite number, or NaN. THE coercion gate: `Number(null)`,
 * `Number('')` and `Number(false)` are all 0, which would turn a MISSING value
 * into a MEASURED ZERO. Only a real finite number, or a non-empty string that
 * parses as one, is a number here.
 */
export function finiteNumber(x) {
  const v = toNumber(x); // the kernel's gate
  return v === null ? NaN : v;
}

/**
 * formatCompactNumber(n) → `1.24M` / `18.4K` / `412` / `0`, or `null` when absent.
 * Kernel `fmtCompact` (2026-09-25 optimize-16 w0b: uppercase `K`, U+2212 minus).
 * Micro contexts only; keep the exact value reachable beside it.
 */
export function formatCompactNumber(value) {
  return fmtCompact(value, { absent: null });
}

// formatFullNumber(n) → `12,345` / `0`, or the absent mark `'—'`.
// 2026-09-24 optimize-16 cleanup E: absent ≠ zero. This used to be
// `(Number(value) || 0)`, so null/undefined/''/NaN printed a measured "0".
// Unlike formatCompactNumber it returns a STRING for absence (the house '—'
// that callers already write by hand beside it) because ~150 call sites
// interpolate it directly. Display-only — never parse its output.
export function formatFullNumber(value) {
  return fmtCount(value); // kernel: absent → '—', never '0'; U+2212 minus
}

// Like formatCompactNumber(), but keeps the full comma-separated value for
// anything under 10,000 in magnitude. Used in post-facing surfaces (post
// drawer, post detail, library) where "1,453 likes" reads better than
// "1.5k likes" while six-figure values still stay compact. Same ladder and
// same null contract as formatCompactNumber (2026-09-24 optimize-16 C2):
// absent → `null`, never `"0"`.
export function formatPostNumber(value) {
  const v = toNumber(value);
  if (v === null) return null;
  return Math.abs(v) < 10_000 ? fmtCount(v) : fmtCompact(v);
}

// Relative-time formatter with an injectable empty-state label. The fallback
// used to be a hardcoded 'Never scraped' which leaked into "last post",
// "index updated" and other contexts where it read as false.
//
// 2026-09-25 optimize-16 w0b: kernel `fmtAge` — the ONE ladder, always paired
// with its date ("Sep 21 · 4 days ago"; "Sep 25 · just now"; the date alone
// past 60 days). Bare `3d ago` / `2w ago` ages are retired. A timestamp a few
// minutes in the future (clock skew) still reads "just now", never "-1m ago".
export function formatRelativeTime(iso, emptyLabel = '—') {
  if (!iso) return emptyLabel;
  if (!parseWhen(iso)) return 'Unknown';
  return fmtAge(iso);
}

export function formatScrapeAge(iso) {
  return formatRelativeTime(iso, 'never');
}

export function formatPostAge(iso) {
  return formatRelativeTime(iso, 'no posts yet');
}

export function formatIndexAge(iso) {
  return formatRelativeTime(iso, 'not yet indexed');
}

// formatDateLabel(iso, opts?) → "Sep 21" · "Sep 21, 2025", or 'Never'.
// CC-1: a date-only string is printed exactly as stored — never shifted a day
// by a local offset. 2026-09-25 optimize-16 w0b: kernel `fmtDay` — the year
// prints only when it is not the current year, and an instant is labelled on
// the Central day (the same day `formatRelativeTime` counts its age from).
// `opts.tz` ('UTC') is only for a caller that appends its own UTC time.
export function formatDateLabel(iso, opts = {}) {
  if (!iso) return 'Never';
  return fmtDay(iso, { ..._dayOpts(opts), absent: 'Never' });
}

// Canonical short month/day label for a snapshot date / capture instant
// ("2026-05-12" → "May 12", "2026-05-08T…" → "May 8"). With `monthly` truthy it
// switches to "May ’26" framing for long (year+) windows so labels don't crowd.
// Shared by the dashboard/trends/release-detail/export/post-detail adapters
// (D-46): each previously carried a near-identical copy. Falls back to the raw
// string on an unparseable-but-truthy value, '' on falsy.
//
// 2026-09-25 optimize-16 w0b: kernel `fmtDay` ("May 12"; "May 12, 2025" when
// not the current year — a year-less date from last year is a false claim)
// and, with `monthly`, kernel `fmtMonth` ("May"; "May 2025" when not the
// current year — w0bi: the same-year rule as every label; the "May ’26"
// dialect is retired). An instant is labelled on the Central day, like every
// other day label; `opts.tz` ('UTC') is only for a caller that appends its own
// UTC time to the label. AXIS TICKS use `axisDateLabels` instead.
export function shortDateLabel(dateStr, monthly, opts = {}) {
  const day = _dayOpts(opts);
  if (!parseWhen(dateStr, day)) return String(dateStr || '');
  return monthly ? fmtMonth(dateStr, day) : fmtDay(dateStr, day);
}

// axisDateLabels(dates, monthly, opts?) → one tick label per date, for an axis
// whose ticks are thinned capture dates (2026-09-25 optimize-16 w0bi, kernel
// `fmtAxisTicks`): "Sep 1", "Sep 8", … and the year ONLY at a year boundary —
// on the first tick when it is not the current year, and on the first tick of
// each later year ("Dec 28, 2025", "Jan 4, 2026", "Jan 11"). Never the year on
// every tick. `monthly` gives month ticks ("Nov 2025", "Dec", "Jan 2026").
// An unreadable date keeps its slot as the raw string (shortDateLabel's rule).
export function axisDateLabels(dates, monthly, opts = {}) {
  const list = Array.isArray(dates) ? dates : [];
  const labels = fmtAxisTicks(list, { ..._dayOpts(opts), unit: monthly ? 'month' : 'day', absent: null });
  return labels.map((l, i) => (l === null ? String(list[i] || '') : l));
}

// DEEP-033: consolidated relative-time label, unifying three near-identical
// local copies (screens/team/adapter.js, screens/data/sync/adapter.js,
// adapters/connections-adapter.js _relativeLabel). Accepts an ISO date
// string, a millisecond epoch number, or null/undefined — never throws on a
// bad input. Returns `emptyLabel` ('—' by default; callers pass 'Never' to
// preserve their existing copy) for null/undefined/unparseable input, so a
// caller that used to silently return null (and let "undefined" leak into a
// template literal) gets an honest dash instead.
//
// 2026-09-25 optimize-16 w0b: kernel `fmtAge`, the same single ladder as
// formatRelativeTime — "Sep 21 · 4 days ago", the date alone past 60 days.
export function relativeLabel(input, emptyLabel = '—') {
  if (input == null) return emptyLabel;
  if (typeof input === 'number' && !(input > 0)) return emptyLabel;
  if (!parseWhen(input)) return emptyLabel;
  return fmtAge(input);
}

// "Week of May 12–18, 2026" framing for the Mon–Sun (UTC) week containing the
// anchor date (or today on a falsy/unparseable anchor). The dashboard prefixes
// "Week of "; the export rail uses the bare "May 12–18, 2026" — so the prefix is
// the caller's, and this returns only the range. Shared by dashboard + export
// (D-46). Returns 'This week' when the anchor can't be parsed.
export function weekLabelFrom(anchorIso) {
  const anchor = anchorIso ? new Date(anchorIso) : new Date();
  if (Number.isNaN(anchor.getTime())) return 'This week';
  const d = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - dow);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  // 2026-09-25 optimize-16 w0b: kernel `fmtWindow` ("May 12–18, 2026";
  // "Apr 28 – May 4, 2026" across months). The year always prints here: this
  // label goes into exported documents, which outlive the current year.
  return fmtWindow(monday.toISOString().slice(0, 10), sunday.toISOString().slice(0, 10), { year: 'always' });
}

// Format an export-history createdAt ISO into a compact "May 18, 9:00 AM" local
// time string. Falls back to the raw string on parse failure. Shared by the
// export adapter + handlers (D-45/D-45); both previously carried a copy to dodge
// a handlers→adapter cycle. Escaped by the view.
//
// 2026-09-25 optimize-16 w0b: kernel `fmtMoment` (Central time; the year
// prints when it is not the current year).
export function formatExportTime(isoStr) {
  if (!isoStr) return '';
  if (!parseWhen(isoStr)) return String(isoStr);
  return fmtMoment(isoStr);
}

// Live elapsed clock for an in-flight run, recomputed each render (the scrape
// surfaces re-render ~1×/sec while a run is in flight, so it ticks without its
// own interval). Accepts a PERSISTENT epoch-ms anchor (scrapers screen,
// ctx.scrapeTiming) or an ISO string (activity panel run.startedAt). Output
// shape: "m:ss" (minutes unpadded, seconds padded — "1:35"). Returns null on
// missing/unparseable input so callers can omit the timer.
// Consolidates screens/data/scrapers/view.js formatElapsedFromMs + layout/
// activity-panel.js formatElapsed (identical output, split input types).
export function formatElapsedClock(startedAtMsOrIso) {
  if (startedAtMsOrIso == null || startedAtMsOrIso === '') return null;
  const start = typeof startedAtMsOrIso === 'number'
    ? startedAtMsOrIso
    : new Date(startedAtMsOrIso).getTime();
  if (!Number.isFinite(start)) return null;
  const secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Human-friendly duration for a finished run ("45s", "1m 12s", "2m"). Whole
// seconds; the zero-seconds tail is omitted on exact minutes ("2m", not
// "2m 0s"). Sub-second durations read as "0s". Returns null for missing,
// non-finite, or NEGATIVE input so callers omit the figure rather than show a
// clamped lie. Consolidates screens/data/scrapers/view.js formatDuration ("1m 0s"
// → now "1m") + layout/activity-panel.js formatDuration (negative → now
// omitted instead of "0s").
export function formatDurationHuman(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const totalSecs = Math.round(ms / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

// AN INITIAL IS A CHARACTER, NOT A CODE UNIT (QA fix, PX-edge-7).
//
// `parts[0][0]` and `slice(0, 2)` are UTF-16 CODE-UNIT operations. Any name
// whose first character is outside the BMP — an emoji, or the mathematical
// alphanumerics real workspaces do use ("𝔈𝔡𝔤𝔢 🧪 Workspace") — is stored as a
// surrogate PAIR, so those ops sliced a LONE HIGH SURROGATE out of the middle
// of one character and the avatar painted U+FFFD replacement diamonds. It was
// visible on every frame of the QA `edge` dataset (org chip: two diamonds;
// artist chip: "Z" + one diamond) while BMP scripts on the same screen ("山田",
// "ما") rendered correctly — i.e. the bug was never about non-Latin text, only
// about indexing a string as if characters were 16 bits.
//
// Three rules, in order:
//   1. NFKC-fold first. Compatibility composition maps the mathematical
//      alphanumerics onto their plain letters (𝔈 → E), so a decorative name
//      yields a readable initial instead of a glyph the UI font has no tofu-free
//      answer for. It leaves ordinary text (accents, CJK, Arabic) untouched.
//   2. Iterate by CODE POINT (`Array.from`), never by index.
//   3. Prefer tokens that START with a letter or digit, so "Zoë 🌙 Ashwood"
//      reads "ZA" (skipping the emoji token) rather than "Z🌙". Only when no
//      such token exists do we fall back to the first two code points of the
//      raw name — an emoji-only name then shows its emoji, which is honest.
export function getInitials(name) {
  const raw = String(name || '').trim();
  if (!raw) return 'SA';
  let clean = raw;
  try { clean = raw.normalize('NFKC'); } catch { /* keep raw */ }
  const wordy = clean.split(/\s+/).filter((p) => /^[\p{L}\p{N}]/u.test(p));
  if (wordy.length >= 2) {
    return `${Array.from(wordy[0])[0]}${Array.from(wordy[1])[0]}`.toUpperCase();
  }
  const source = wordy.length === 1 ? wordy[0] : clean;
  return Array.from(source).slice(0, 2).join('').toUpperCase();
}

// Resolve a release/post artwork reference to a directly-renderable URL.
//  - data: URLs (manual uploads stored inline) render as-is.
//  - http(s) URLs (Apple/Spotify CDN covers) must be warmed through the
//    media:cover proxy first; mediaCache maps the original URL → data URL (or
//    'pending'/'error'). Returns the resolved URL or null (→ caller shows the
//    initials tile; never a fabricated cover).
export function resolveArtworkUrl(artworkUrl, mediaCache = {}) {
  if (!artworkUrl || typeof artworkUrl !== 'string') return null;
  if (artworkUrl.startsWith('data:')) return safeImageUrl(artworkUrl);
  const cached = mediaCache[artworkUrl];
  return cached && cached !== 'pending' && cached !== 'error' ? safeImageUrl(cached) : null;
}

// URL allowlist for anything that lands inside a CSS `url('…')` or an <img src>
// (xss-a-r1-1 / r2-1). escapeHtml protects the HTML attribute but NOT the CSS
// string inside it, so a value with a quote, paren, backslash or whitespace
// could break out of `url('…')` and restyle the page. Accepts only:
//  - an inline raster image data URL (base64 body only);
//  - the app's own `sa-cover://<key>` resource scheme;
//  - an https URL with no CSS-significant characters.
// Never `data:` of any other type, `javascript:`, `file:` or plain http.
const _DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const _COVER_SCHEME = /^sa-cover:\/\/[A-Za-z0-9_-]+$/;
const _HTTPS_CSS_SAFE = /^https:\/\/[^\s'"()\\<>`]+$/i;
export function safeImageUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  if (_DATA_IMAGE.test(url) || _COVER_SCHEME.test(url) || _HTTPS_CSS_SAFE.test(url)) return url;
  return null;
}

export function getPlatformMeta(platform) {
  return PLATFORM_META[platform.replace(/_\d+$/, '')] || {
    name: platform,
    short: platform.slice(0, 2).toUpperCase(),
    hue: FALLBACK_HUE,
  };
}

// Strip the compound suffix (`_2`, `_3`) to get the base platform key.
// `instagram_2` → `instagram`. Compound keys stay distinct everywhere else;
// this is only for the rare case a view needs to group/band by base platform.
// The implementation lives in platform-palette.js (one copy, shared with the
// platform-token lookups); this stays the public name every screen imports.
export function basePlatform(platformKey) {
  return basePlatformKey(platformKey);
}

// Accept a string that looks like a bare social handle (no scheme, no
// whitespace, short). Used to decide whether to render "Platform · @handle"
// instead of a raw URL — Spotify, for example, stores the full artist URL in
// `username`, which is never a readable label.
function _isHandleLike(value) {
  if (!value) return false;
  const s = String(value).trim();
  if (!s) return false;
  if (/\s/.test(s)) return false;
  if (/:\/\//.test(s)) return false;
  if (/^https?:/i.test(s)) return false;
  if (s.length > 40) return false;
  return true;
}

// Derive a disambiguated display label for a platform account. Used everywhere
// a platform account can represent a specific handle (dashboard platform cards,
// recent-posts tabs, scrape-run rows). Priority:
//   1. Explicit `label` from account_platforms (user-set)
//   2. "Platform · @handle" when a compound platform_key has a handle-like
//      username (e.g. `instagram_2` + username `nightmoves` → Instagram · @nightmoves)
//   3. "Platform · <facebook page name>" for facebook when label is present
//   4. "Platform · <index>" for compound keys without a usable username
//   5. Bare platform name for primary keys — no disambiguation needed
export function platformAccountLabel({ platformKey, basePlatform, label, username } = {}) {
  if (label && String(label).trim()) return String(label).trim();
  const key = String(platformKey || '');
  const meta = getPlatformMeta(basePlatform || key);
  const compoundMatch = /_([0-9]+)$/.exec(key);
  if (compoundMatch) {
    if (_isHandleLike(username)) {
      return `${meta.name} · @${String(username).trim().replace(/^@/, '')}`;
    }
    return `${meta.name} · ${compoundMatch[1]}`;
  }
  return meta.name;
}

// ── Account handle / URL cleaning ────────────────────────────────────────────
// A scraped `username` can be a real @handle, a profile URL/path (Spotify stores
// the full artist URL; a YouTube Music channel URL gets pasted in), an opaque
// platform id, or a human display name. These helpers turn any of those into a
// SAFE, readable label so a surface never renders `@https://…`, `@<url>`, or a
// `?si=…` tracking query. Shared by the scrapers adapter, activity panel and
// post-history adapter (previously each carried its own copy of this trio).

// A 22-char base62 token is a Spotify/Apple artist id, not a human handle.
export function looksLikeOpaqueId(value) {
  return /^[A-Za-z0-9]{22}$/.test(String(value || ''));
}

// A readable @handle, rejecting URLs / scheme-less paths / numeric page ids /
// opaque artist ids / whitespace so we never render "@https://…" or "@1078…".
// A real @handle never contains a slash, so a value with one (e.g.
// `music.youtube.com/channel/UC…`) is rejected here and handled by cleanUrl().
export function cleanHandle(username) {
  if (!username) return '';
  const v = String(username).trim().replace(/^@+/, '');
  if (!v) return '';
  if (/\s/.test(v) || /\//.test(v) || /^https?:/i.test(v) || /^\d+$/.test(v) || looksLikeOpaqueId(v)) return '';
  return `@${v}`;
}

// The cleaned source URL for a username that is actually a URL/path rather
// than an @handle: scheme, tracking query (`?si=…`) and trailing slash
// stripped. Returns '' for values that aren't URL-like. This is the value for a
// `title=` attribute or a link — NOT for visible text (see cleanUrl below).
export function accountSourceUrl(username) {
  if (!username) return '';
  const v = String(username).trim().replace(/^@+/, '').replace(/^https?:\/\//i, '').replace(/^\/+/, '');
  if (!v) return '';
  // Only domain/path-like values are URLs (a slash, or a dotted host).
  if (!/\//.test(v) && !/\.[a-z]{2,}/i.test(v)) return '';
  return v.split(/[?#]/)[0].replace(/\/+$/, '');
}

// A readable noun for a source URL on a known host, '' when the host is not
// one we can name. A YouTube `/@handle` path yields the handle itself.
function _urlAccountNoun(url) {
  if (!url) return '';
  const host = url.split('/')[0].toLowerCase().replace(/^www\./, '');
  if (host === 'music.youtube.com') return 'YouTube Music channel';
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const at = /\/(@[^/]+)/.exec(url);
    return at ? at[1] : 'YouTube channel';
  }
  if (host === 'open.spotify.com') return 'Spotify artist page';
  if (host === 'music.apple.com') return 'Apple Music artist page';
  return '';
}

// VISIBLE label for a username that is a URL/path rather than an @handle.
// 2026-09-24 optimize-16 (item 5): this used to return the cleaned URL itself,
// so YouTube Music accounts read "music.youtube.com/channel/UC…" in the
// Activity panel, Personas, Content and post history. A raw URL is never a
// label: known hosts now yield a plain noun ("YouTube Music channel"); an
// unknown host still falls back to the cleaned URL (no noun can honestly be
// invented for it). Put accountSourceUrl() in a title= to keep the URL.
// Returns '' for values that aren't URL-like (handed to cleanHandle instead).
export function cleanUrl(username) {
  const url = accountSourceUrl(username);
  if (!url) return '';
  return _urlAccountNoun(url) || url;
}

// One display label for an account's stored identity, with the raw source
// kept for a tooltip. Priority: @handle → a known account/persona `name`
// (when the stored value is only a URL) → URL noun → human display name →
// the platform name. Returns { text, title }; `title` is '' unless the stored
// value was a URL (then it is that URL, never shown as text). Escape both.
export function accountDisplayLabel(username, { platform, name } = {}) {
  const platformName = platform ? getPlatformMeta(platform).name : '';
  const handle = cleanHandle(username);
  if (handle) return { text: handle, title: '' };
  const url = accountSourceUrl(username);
  if (url) {
    const known = name && String(name).trim();
    return { text: known || cleanUrl(username), title: url };
  }
  const display = cleanDisplayName(username, platformName);
  if (display) return { text: display, title: '' };
  return { text: (name && String(name).trim()) || platformName || '', title: '' };
}

// A human-readable profile/display name (e.g. a Spotify artist name "Elias
// Thorne") that isn't an @handle but still identifies the account. Allows
// spaces; rejects URLs/paths, numeric ids, opaque artist ids, and a value equal
// to the bare platform name (which adds no information).
export function cleanDisplayName(username, platformName) {
  if (!username) return '';
  const v = String(username).trim().replace(/^@+/, '');
  if (!v) return '';
  if (/\//.test(v) || /^https?:/i.test(v) || /^\d+$/.test(v) || looksLikeOpaqueId(v)) return '';
  if (platformName && v.toLowerCase() === String(platformName).toLowerCase()) return '';
  return v;
}

export function platformGlyph(platform, size = 18) {
  const meta = getPlatformMeta(platform);
  const radius = size > 18 ? 8 : 5;
  // S4 live-qa ship-blocker: fg and bg both derived from the SAME 72%
  // lightness measured 1.9-2.0:1 contrast (needs 4.5:1). Colors now live on
  // the .pg-chip class (00-base.css) keyed by --pg-h, with a dark-mode
  // override — only the size-parametric geometry stays inline.
  return `
    <span class="pg-chip" style="
      --pg-h:${Number(meta.hue) || 0};
      width:${size}px;
      height:${size}px;
      border-radius:${radius}px;
      font-size:${Math.max(12, Math.round(size * 0.5))}px;
    ">${escapeHtml(meta.short)}</span>
  `;
}

export function enabledPlatforms(account) {
  return Object.entries(account?.platforms || {})
    .filter(([, cfg]) => cfg && cfg.enabled)
    .map(([platform]) => platform);
}

export function totalReachFromSnapshot(snapshot) {
  return Object.values(snapshot || {}).reduce((sum, platformData) => {
    if (!platformData) return sum;
    return sum + Number(
      platformData.followers ||
      platformData.monthly_listeners ||
      platformData.listeners ||
      0
    );
  }, 0);
}

export function deriveArtistHue(platforms, fallbackSeed = '') {
  for (const platform of platforms || []) {
    const meta = getPlatformMeta(platform);
    if (meta) return meta.hue;
  }
  let acc = 0;
  const seed = String(fallbackSeed);
  for (let i = 0; i < seed.length; i += 1) acc = (acc * 31 + seed.charCodeAt(i)) >>> 0;
  return acc % 360;
}

export function scrapeStatus(lastScrapedAt) {
  if (!lastScrapedAt) return 'stale';
  const age = Date.now() - new Date(lastScrapedAt).getTime();
  return age > 48 * 60 * 60 * 1000 ? 'stale' : 'fresh';
}

// Small chip indicating creative-analysis state for a post row in calendar /
// dashboard lists. `info` is the lightweight snapshot from
// state.creativeByPostId. Returns '' when nothing is worth showing.
//
// Resolution prefers `info.qualityStatus` (the renderer-facing quality gate
// derived in post-drawer / service) over the legacy `info.status` + boolean
// `info.finalValidationOk`. `qualityStatus: 'failed'` wins over an outdated
// `status: 'success'`. Labels (not just colors) differ across states so the
// UI doesn't rely on color alone.
export function renderCreativeRowChip(info) {
  if (!info || typeof info !== 'object') return '';
  const quality = String(info.qualityStatus || '').toLowerCase();
  if (quality === 'validated') {
    return '<span class="chip success sm" title="Creative analysis validated">Analyzed</span>';
  }
  if (quality === 'needs_review' || quality === 'partial') {
    return '<span class="chip warn sm" title="Creative analysis needs review">Needs review</span>';
  }
  if (quality === 'failed') {
    return '<span class="chip error sm" title="Creative analysis failed">Failed</span>';
  }
  const status = String(info.status || '').toLowerCase();
  if (status === 'queued')    return '<span class="chip muted sm" title="Creative analysis queued">Queued</span>';
  if (status === 'running')   return `<span class="chip info sm" title="Creative analysis running">${escapeHtml(info.stage || 'Running')}</span>`;
  if (status === 'success' || status === 'ok') {
    return info.finalValidationOk
      ? '<span class="chip success sm" title="Creative analysis validated">Analyzed</span>'
      : '<span class="chip warn sm" title="Creative analysis needs review">Needs review</span>';
  }
  if (status === 'failed')    return '<span class="chip error sm" title="Creative analysis failed">Failed</span>';
  if (status === 'cancelled') return '<span class="chip muted sm" title="Creative analysis cancelled">Cancelled</span>';
  return '';
}

// ── Scraper live-status phrasing ─────────────────────────────────────────────
// A scrape runs in distinct phases (posts, then comments) PER platform/account,
// each a separate run that briefly has no step counter yet. Instead of a flat
// "Starting…" in those gaps, surface playful, progress-aware words (a la
// Claude's rotating gerunds). Used by the Scrapers page AND the activity drawer
// so every platform reads the same. Re-rendered ~1×/sec, so the warmup words
// rotate over elapsed time and feel alive.
const SCRAPE_WARMUP = [
  'Warming up', 'Spinning up', 'Stretching', 'Limbering up',
  'Cracking knuckles', 'Getting set up', 'Tuning in', 'Priming the pump',
];

// Clean display label for a raw scraper phase token.
export function scrapePhaseLabel(phase) {
  const p = String(phase || '').toLowerCase();
  if (p === 'posts' || p === 'enrich' || p === 'post') return 'Posts';
  if (p === 'comments' || p === 'comment') return 'Comments';
  if (!p) return '';
  return capFirst(p);
}

// Progress-aware status phrase. With a counter → "<mood> · <Phase> c/t" where
// the mood reflects how far along we are. Without a counter (the warmup gap at
// the start of each run/phase) → a fun word that rotates by elapsed seconds.
export function scrapeProgressPhrase(phase, current, total, startedAtIso) {
  const c = Number(current);
  const t = Number(total);
  const hasCount = Number.isFinite(c) && Number.isFinite(t) && t > 0;
  if (hasCount) {
    const f = Math.max(0, Math.min(1, c / t));
    const mood =
      f >= 0.95 ? 'Wrapping up'
        : f >= 0.75 ? 'Almost there'
          : f >= 0.5 ? 'Cruising'
            : f >= 0.25 ? 'Getting into it'
              : 'Diving in';
    const label = scrapePhaseLabel(phase);
    return label ? `${mood} · ${label} ${c}/${t}` : `${mood} · ${c}/${t}`;
  }
  let secs = 0;
  if (startedAtIso) {
    const start = new Date(startedAtIso).getTime();
    if (Number.isFinite(start)) secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
  }
  return `${SCRAPE_WARMUP[Math.floor(secs / 3) % SCRAPE_WARMUP.length]}…`;
}

// ── humanizeRunError (DESIGN-V2 §9) ──────────────────────────────────────────
// Turn a raw scraper-runner error string (often a SCREAMING_SNAKE error code
// like "FACEBOOK_AUTH_REQUIRED" or "TIKTOK_THROTTLED_OR_CHALLENGED") into a
// short, human sentence for the renderer surfaces (activity-panel row error,
// scrapers Recent-activity badge, export-sync lastSync errors).
//
// The full raw string is preserved by the CALLER in a title= attribute for
// debugging — this function only produces the visible copy.
//
// {Platform} resolution: prefer an explicit `platformName` (the caller passes
// getPlatformMeta(run.platform).name when it has a platform key); else derive
// it from a leading error-code prefix (FACEBOOK_… → "Facebook") via
// getPlatformMeta; else a neutral "This platform".
//
// Pattern table (first match wins), per spec:
//   /^([A-Z]+)_NOT_CONFIGURED/  → "{Platform} isn't set up yet — set it up in Connections."
//   _AUTH_REQUIRED              → "{Platform} needs a re-login — reconnect it in Connections."
//   U3.5: both lines used to name surfaces the product retired — an
//   "Integrations" settings tab and a "Scrapers" page. Connections is the
//   screen that actually holds credentials and reconnection now, and it is
//   also where these rows send the user when clicked.
//   THROTTLED|CHALLENGED|429    → "{Platform} is rate-limiting — will retry on the next sweep."
//   404|NO_DATA                 → "{Platform} returned no data this run."
//   fallback                    → first sentence of the raw message, 90-char cap.
//
// `platformName` is optional. When the raw is empty/non-string we return a
// generic "failed" sentence so the surface never renders an empty error.
function _platformFromErrorCode(raw) {
  // A leading SCREAMING_SNAKE prefix like FACEBOOK_AUTH_REQUIRED → 'facebook'.
  const m = /^([A-Z][A-Z0-9]+)_/.exec(String(raw || '').trim());
  if (!m) return '';
  const key = m[1].toLowerCase();
  const meta = getPlatformMeta(key);
  // getPlatformMeta echoes the raw key when unknown (no brand match) — in that
  // case there's no real platform name to surface, so return ''.
  return meta && meta.name && meta.name !== key ? meta.name : '';
}

export function humanizeRunError(raw, platformName) {
  const text = (raw == null) ? '' : String(raw).trim();
  // Resolve the platform label: explicit arg first, then a code prefix, then
  // a neutral noun so the sentence always reads.
  const explicit = (typeof platformName === 'string' && platformName.trim()) ? platformName.trim() : '';
  const platform = explicit || _platformFromErrorCode(text) || 'This platform';

  if (!text) return `${platform} failed this run.`;

  if (/_NOT_CONFIGURED/.test(text) || /\bnot configured\b/i.test(text)) {
    return `${platform} isn't set up yet — set it up in Connections.`;
  }
  if (/_AUTH_REQUIRED/.test(text) || /\bauth(entication)? required\b/i.test(text) || /\blogged out\b/i.test(text)) {
    return `${platform} needs a re-login — reconnect it in Connections.`;
  }
  if (/THROTTLED|CHALLENGED|\b429\b|rate.?limit/i.test(text)) {
    return `${platform} is rate-limiting — will retry on the next sweep.`;
  }
  if (/\b404\b|NO_DATA|\bno data\b/i.test(text)) {
    return `${platform} returned no data this run.`;
  }
  // PX-mid-17 — the single most common real failure had no branch, so it fell
  // through to the raw-string fallback below and surfaced verbatim as
  // "Navigation timeout of 60000 ms exceeded" in a red pill on Data → Collect:
  // an engine's internal message, with no condition, no consequence and no
  // action, next to an unlabelled "x" as the only adjacent control. The house
  // register for a failure is condition → consequence → what happens next, which
  // is exactly what the four branches above already do and what this adds.
  if (/\btimeout\b|\btimed out\b|ETIMEDOUT|Navigation timeout/i.test(text)) {
    return `${platform} didn't respond in time — nothing was collected; the next sweep retries.`;
  }
  if (/net::ERR_|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|\bnetwork error\b/i.test(text)) {
    return `${platform} was unreachable — nothing was collected; the next sweep retries.`;
  }
  if (/\b5\d{2}\b|Internal Server Error|Bad Gateway|Service Unavailable/i.test(text)) {
    return `${platform} returned a server error — nothing was collected; the next sweep retries.`;
  }

  // Fallback: first sentence of the raw message, 90-char cap. Split on the
  // first sentence terminator; trim; clamp with an ellipsis when over the cap.
  // The clamp trims at the LAST WORD BOUNDARY before the cap (never mid-word),
  // falling back to a hard slice only when the head is one unbroken token.
  const firstSentence = text.split(/(?<=[.!?])\s/)[0].trim() || text;
  if (firstSentence.length <= 90) return firstSentence;
  const head = firstSentence.slice(0, 89);
  const lastSpace = head.lastIndexOf(' ');
  const clamped = lastSpace > 40 ? head.slice(0, lastSpace) : head;
  return `${clamped.trimEnd()}…`;
}
