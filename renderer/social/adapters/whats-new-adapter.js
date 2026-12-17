// adapters/whats-new-adapter.js — the "What's new" changelog popup's data seam.
//
// Three jobs, kept apart so the decision can be tested without a window.api:
//   1. loadWhatsNewInputs()  — the ONLY async part. Reads the bundled changelog
//      (window.api.app.changelog) and the persisted lastSeenVersion
//      (window.api.settings.load) in parallel. Never throws, never rejects: a
//      preload without either surface yields the "show nothing" inputs.
//   2. decideWhatsNew()      — PURE. Given the current version, the last seen
//      version and the entries, decides between three outcomes: show the modal,
//      silently seed lastSeenVersion, or do nothing at all.
//   3. markVersionSeen()     — persists lastSeenVersion through the existing
//      settings:patch surface. Never throws.
//
// SEMANTICS (handoff §2b):
//   - lastSeenVersion UNSET  → fresh install, OR the first run of this feature
//     on a machine that has been using the app for a while. The two are told
//     apart by `hasExistingData` (see the ONE-TIME BRIDGE below): an empty
//     profile is seeded silently, an established one is treated as coming from
//     PRE_TRACKING_BASELINE_VERSION.
//   - lastSeenVersion === current → nothing happened since last launch.
//   - lastSeenVersion  <  current → show every entry in (lastSeen, current].
//     If that window contains no entries (a release nobody wrote notes for),
//     show NOTHING and seed — an empty "What's new" modal would be a lie.
//   - lastSeenVersion  >  current → a downgrade. Re-seed to the running version
//     and show nothing; there is no honest forward-looking story to tell.
//
// THE ONE-TIME BRIDGE (owner ruling 2026-08-29). `lastSeenVersion` ships FOR THE
// FIRST TIME in 1.5.2, so on every machine already running 1.5.0 the key is
// absent — and the rule above would read that established profile as a fresh
// install and say nothing, on exactly the update whose notes the owner wants
// their coworkers to read. So an UNSET key is disambiguated by whether the
// profile holds real data: an empty one is a fresh install, an established one
// came from the last release that shipped before version tracking existed,
// PRE_TRACKING_BASELINE_VERSION.
//
// It is SELF-RETIRING by construction, not by a flag: the moment any build
// carrying the key has run, the key exists, and every later launch takes the
// standard path. A machine that jumps 1.5.0 → 1.5.3 without ever running 1.5.2
// still lands here once and correctly sees both the 1.5.2 and 1.5.3 notes,
// because the window is ('1.5.0', current], not (previous, current].
//
// No view logic here and no HTML: the modal in overlays/whats-new.js is a pure
// string function over the view-model this returns.

const LAST_SEEN_KEY = 'lastSeenVersion';

// The last release that shipped WITHOUT `lastSeenVersion`. Only ever consulted
// for the unset-key-plus-existing-data case above; never written to settings
// (dismissal always records the version actually running).
export const PRE_TRACKING_BASELINE_VERSION = '1.5.0';

/**
 * Split a semver-ish string into comparable numeric parts. Any pre-release or
 * build suffix ('1.6.0-beta.2', '1.6.0+ci') is dropped before comparison —
 * this app ships plain three-part versions, and a suffix must never make a
 * version look NEWER than its own release.
 * @returns {number[]|null} null when the string carries no leading number at all.
 */
function _parts(version) {
  if (typeof version !== 'string') return null;
  const core = version.trim().split(/[-+]/)[0];
  if (!core) return null;
  const out = core.split('.').map((p) => Number(p));
  if (!out.length || !Number.isFinite(out[0])) return null;
  return out.map((n) => (Number.isFinite(n) ? n : 0));
}

/**
 * Numeric-part semver compare. Returns <0, 0 or >0.
 * An unparseable version sorts BELOW a parseable one (and two unparseable
 * versions compare equal) so nothing can be ranked above a real release.
 */
export function compareVersions(a, b) {
  const pa = _parts(a);
  const pb = _parts(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}

/**
 * 1.6 (Release M, 2026-09-24): a note written as "Title — sentence" renders as
 * a titled item with an icon. The titles are a CLOSED vocabulary, on purpose:
 * older notes use an em dash as ordinary punctuation ("…smaller and lighter —
 * it takes up about half…"), and splitting on the dash alone would promote half
 * a sentence to a heading. A note whose lead is not one of these keys renders
 * exactly as before, as plain text with no icon. Icon names are keys of
 * icons.js; the overlay draws them, this map only names them.
 */
export const NOTE_TITLE_ICONS = Object.freeze({
  Ask: 'search',
  Journal: 'note',
  'Playlists and the map': 'globe',
  'Widgets, menu bar and Present': 'grid',
  'Capture walkthrough': 'check',
  'A new look': 'palette',
  'Numbers you can trust': 'shield',
  // 1.8 (release-18, 2026-10-27).
  'Team sync': 'users',
  'Charts that say what changed': 'bar-chart',
  'Typical range': 'trending-up',
  'Smoother feel': 'sparkles',
  'Clearer layout': 'eye',
  'Clearer device list': 'users',
  'Plain words': 'message-square',
  // 1.8.1 (2026-10-27).
  'Audience at a glance': 'grid',
  'Artist switcher': 'user',
});

const TITLE_SEP = ' — ';

/**
 * Shape one note string into the item the modal draws.
 * @param {string} note
 * @returns {{ icon: string|null, title: string|null, text: string }}
 */
export function noteItem(note) {
  const plain = { icon: null, title: null, text: typeof note === 'string' ? note : '' };
  if (typeof note !== 'string') return plain;
  const i = note.indexOf(TITLE_SEP);
  if (i <= 0) return plain;
  const title = note.slice(0, i).trim();
  const text = note.slice(i + TITLE_SEP.length).trim();
  if (!text || !Object.prototype.hasOwnProperty.call(NOTE_TITLE_ICONS, title)) return plain;
  return { icon: NOTE_TITLE_ICONS[title], title, text };
}

/**
 * Entries in the half-open window (lastSeen, current], newest first.
 * Entries with no notes are dropped — an empty section is not news.
 * @param {Array} entries raw changelog entries
 * @param {string} lastSeenVersion
 * @param {string} currentVersion
 */
export function selectWhatsNewEntries(entries, lastSeenVersion, currentVersion) {
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((e) => e && typeof e.version === 'string' && _parts(e.version))
    .filter((e) => compareVersions(e.version, lastSeenVersion) > 0
      && compareVersions(e.version, currentVersion) <= 0)
    .map((e) => ({
      version: e.version,
      date: typeof e.date === 'string' && e.date ? e.date : null,
      notes: (Array.isArray(e.notes) ? e.notes : []).filter((n) => typeof n === 'string' && n.trim()),
    }))
    .filter((e) => e.notes.length > 0)
    .map((e) => ({ ...e, items: e.notes.map(noteItem) }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * PURE. The view-model for REOPENING the notes from Settings › Diagnostics &
 * about (1.6, Release M). Shows the notes for the running version — or, when a
 * release carries no notes of its own, the newest notes at or below it, titled
 * with THAT entry's version so the heading never claims notes a build does not
 * have. Null when the bundle holds nothing at or below the running version.
 * `reopened: true` tells the dismiss action not to re-record anything: the
 * version was already seen, which is how the reader got here.
 * @param {string} currentVersion
 * @param {Array} entries raw changelog entries
 * @returns {{ version: string, entries: Array, reopened: true }|null}
 */
export function buildReopenWhatsNewVM(currentVersion, entries) {
  if (!_parts(currentVersion)) return null;
  const picked = selectWhatsNewEntries(entries, '0', currentVersion);
  if (!picked.length) return null;
  return { version: picked[0].version, entries: [picked[0]], reopened: true };
}

/**
 * PURE decision. No IPC, no DOM.
 * @param {{ currentVersion: string|null, lastSeenVersion: string|null, entries: Array,
 *          hasExistingData?: boolean }} input
 *   hasExistingData — does this profile already hold real data? Only consulted
 *   when lastSeenVersion is unset, to tell an update apart from a fresh install
 *   (see THE ONE-TIME BRIDGE at the top of this file). Absent reads as false,
 *   i.e. the conservative "say nothing" answer.
 * @returns {{ show: boolean, seed: boolean, vm: { version: string, entries: Array }|null }}
 *   seed → caller should persist lastSeenVersion = currentVersion.
 *   vm   → the modal's view-model (null unless show).
 */
export function decideWhatsNew({ currentVersion, lastSeenVersion, entries, hasExistingData } = {}) {
  const nothing = { show: false, seed: false, vm: null };
  if (!_parts(currentVersion)) return nothing;           // no version → no claim
  const raw = typeof lastSeenVersion === 'string' ? lastSeenVersion.trim() : '';
  let seen = raw && _parts(raw) ? raw : '';
  if (!seen) {
    // Unset. An empty profile is a genuine fresh install → remember, show
    // nothing. An established one predates the key → read it as the last
    // untracked release and fall through to the standard comparison below.
    if (hasExistingData !== true) return { show: false, seed: true, vm: null };
    seen = PRE_TRACKING_BASELINE_VERSION;
  }
  const cmp = compareVersions(seen, currentVersion);
  if (cmp === 0) return nothing;                          // nothing changed
  if (cmp > 0) return { show: false, seed: true, vm: null }; // downgrade → re-seed
  const picked = selectWhatsNewEntries(entries, seen, currentVersion);
  if (!picked.length) return { show: false, seed: true, vm: null }; // no notes to tell
  return { show: true, seed: false, vm: { version: currentVersion, entries: picked } };
}

/**
 * The ONE async read. Fires both IPC calls in parallel and swallows every
 * failure — this runs on the boot path and must never be able to break it.
 * @returns {Promise<{ entries: Array, lastSeenVersion: string|null }>}
 */
export async function loadWhatsNewInputs() {
  const api = (typeof window !== 'undefined' && window.api) || null;
  const changelogPromise = api && api.app && typeof api.app.changelog === 'function'
    ? api.app.changelog().catch(() => null)
    : Promise.resolve(null);
  const settingsPromise = api && api.settings && typeof api.settings.load === 'function'
    ? api.settings.load().catch(() => null)
    : Promise.resolve(null);
  const [changelog, settings] = await Promise.all([changelogPromise, settingsPromise]);
  const entries = changelog && Array.isArray(changelog.entries) ? changelog.entries : [];
  const raw = settings && typeof settings[LAST_SEEN_KEY] === 'string' ? settings[LAST_SEEN_KEY] : null;
  return { entries, lastSeenVersion: raw };
}

/**
 * Persist lastSeenVersion through the existing settings:patch surface.
 * Never throws; returns whether the write was accepted.
 * @param {string} version
 * @returns {Promise<boolean>}
 */
export async function markVersionSeen(version) {
  if (typeof version !== 'string' || !version.trim()) return false;
  const api = (typeof window !== 'undefined' && window.api) || null;
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return false;
  try {
    const res = await api.settings.patch({ [LAST_SEEN_KEY]: version });
    return !!(res && res.success !== false);
  } catch (_) {
    return false;
  }
}
