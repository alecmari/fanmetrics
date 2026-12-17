// layout/bell-model.js — the notification bell's ONE model (DESIGN-1.6 §5.1
// "Bell", §1.7 "Bell" and "Reader access"; 2026-09-25 optimize-16 w1d).
//
// Pure. app.js reads the inputs (both artists' notify lanes, the capture queue
// when the collection channel exists, the local "seen" marks) and this module
// turns them into groups, a quiet line per artist, and ONE count. The badge
// prints `bellCount(model)`, and the "new" dots in the popover are the very
// rows that count adds up (Needs-you rows plus unseen Worth-knowing rows), so
// the two can never disagree (the old bell drew the badge from one array and
// the list from another). The popover header prints no number of its own
// (§5.1: "Alerts · both artists · since you looked {date}"); the count only
// decides whether "Mark all seen" is offered.
//
// Groups, in sentence case:
//   · Needs you (writers only) — the capture queue's required, window and
//     overdue items: the SAME set and count as the sidebar's "M need you"
//     (`urgentCaptures`, one row per capture, skipped sources left out).
//     Omitted, not zero, when the queue is not readable in this build.
//   · Getting old (readers only, no controls) — the capture queue read as
//     status (when readable) plus capture-gap findings, in plain words, with
//     "ask whoever runs captures".
//   · Worth knowing — the findings notify lane AND the weekly brief's unusual
//     moves (its cards: kicker + sentence, door to the card's target;
//     2026-09-25 optimize-16 w1d integration) for BOTH artists, round-robin
//     in roster order (fairness), each sentence as the lane composed it (the
//     same module the Mac notifications use). Rows switch artist and open the
//     finding's home.
//
// THE COUNT: Needs-you items (they stay until done, like the Connections
// capsule) plus Worth-knowing rows newer than this Mac's "seen" mark for that
// artist. Getting-old rows are status, not news, and are never counted.
// "Mark all seen" moves the marks; nothing here reads a clock of its own.
//
// TWO MARKS PER ARTIST (2026-09-25 optimize-16 w1d fix round). Findings rows
// are stamped with the END of the window they measured, which is often weeks
// before the day they are found ("Amber Signal", window end Aug 31, found in
// the Sep 21 reading). The weekly brief's cards are stamped with the brief's
// week end. Folding both into one mark let the brief's newer week end cover
// findings that had not been seen yet (a new finding with window end Sep 14
// read as seen after "Mark all seen" on a Sep 21 brief). So findings compare
// against `marks[id]` and brief rows against `briefMarks[id]`, each moved
// only by its own rows.
//
// Every string here is PLAIN TEXT (no markup, so no template literals);
// layout/shell.js escapes each one with escapeHtml where it is drawn.

import { capFirst } from '../lib/text-case.js';
import { createMemo, bridgeKey } from '../core/vm-cache.js';
import { readWeeklyBriefShared } from '../adapters/today-widget-brief.js';

export const QUEUE_BADGE_TIERS = Object.freeze(['closing_window', 'required_missing', 'overdue']);
export const BELL_SEEN_KEY = 'sa_bell_seen';

/**
 * The raw urgent tiers of the queue (no dedupe, no `skipped`). null = not
 * readable. 1.9 Task 21 fix round (R128): the bell and the sidebar now count
 * with urgentCaptures / capturesLeft below; this stays exported for the older
 * tests that pin it and reads nothing in the app.
 */
export function needsYouItems(queue) {
  if (!queue || !Array.isArray(queue.items)) return null;
  return queue.items.filter((it) => it && QUEUE_BADGE_TIERS.includes(it.tier));
}

export function needsYouCount(queue) {
  const items = needsYouItems(queue);
  return items === null ? null : items.length;
}

// ── THE COUNT OF CAPTURES TO DO (1.9 Plan B, Task 21; F7, decision D6) ─────
// One rule, read by the sidebar, Today, the Connections header and the
// freshness pill. Today's dedupe rule: one capture per distinct gesture key
// (the capture queue keys an item by its gesture, capture-queue.js _pushSub),
// so a gesture owed by two artists counts once whether the list says it once
// with both artists (the shell's queue) or once per artist (Today's briefs);
// an entry with no key counts once on its own. Every tier counts; `urgent` is
// how many of those keys have an entry in QUEUE_BADGE_TIERS. An entry with a
// truthy `skipped` (a source skipped on purpose) is left out of both. The
// queue is `{ items: [...] }` or a bare list; anything else is unreadable and
// gives null ("absent ≠ 0"). A count of what a person could do, never a
// trigger: nothing here starts, repeats or widens a capture.

function _queueList(queue) {
  if (Array.isArray(queue)) return queue;
  if (queue && typeof queue === 'object' && Array.isArray(queue.items)) return queue.items;
  return null;
}

function _owedBy(it, artistId) {
  if (artistId == null) return true;
  const subs = Array.isArray(it.artists) ? it.artists : [];
  return subs.some((s) => s && s.accountId != null && String(s.accountId) === String(artistId));
}

// Every artist two entries of one key name, once each, in order of first
// mention (by accountId, else by name).
function _unionArtists(a, b) {
  const out = [];
  const seen = new Set();
  for (const s of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!s) continue;
    const id = s.accountId != null ? 'id:' + String(s.accountId) : 'name:' + String(s.name || '');
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(s);
  }
  return out;
}

// [{ item, urgent }] one per capture left, in queue order; the first entry of
// a key stands for it (and is swapped for an urgent twin when one comes). A
// key spelled once per artist stands as ONE item that names every artist its
// entries name (a copy; the queue is never written).
function _capturesLeftEntries(queue, artistId) {
  const list = _queueList(queue);
  if (list === null) return null;
  const out = [];
  const byKey = new Map();
  for (const it of list) {
    if (!it || typeof it !== 'object' || it.skipped) continue;
    if (!_owedBy(it, artistId)) continue;
    const urgent = QUEUE_BADGE_TIERS.includes(it.tier);
    if (it.key == null) { out.push({ item: it, urgent }); continue; }
    const k = String(it.key);
    const seen = byKey.get(k);
    if (seen) {
      const artists = _unionArtists(seen.item.artists, it.artists);
      const base = urgent && !seen.urgent ? it : seen.item;
      seen.item = { ...base, artists };
      if (urgent) seen.urgent = true;
      continue;
    }
    const entry = { item: it, urgent };
    byKey.set(k, entry);
    out.push(entry);
  }
  return out;
}

/**
 * capturesLeft(queue, { artistId }) -> { total, urgent } | null.
 * total: captures left to do (distinct gesture keys); urgent: how many of
 * them are in QUEUE_BADGE_TIERS. artistId null: the whole workspace.
 */
export function capturesLeft(queue, { artistId = null } = {}) {
  const entries = _capturesLeftEntries(queue, artistId);
  if (entries === null) return null;
  return { total: entries.length, urgent: entries.filter((e) => e.urgent).length };
}

/**
 * urgentCaptures(queue, { artistId }) -> the urgent captures left (one queue
 * item per key), or null. Its length is always capturesLeft(...).urgent: the
 * freshness pill lists these while the sidebar prints the count.
 */
export function urgentCaptures(queue, { artistId = null } = {}) {
  const entries = _capturesLeftEntries(queue, artistId);
  return entries === null ? null : entries.filter((e) => e.urgent).map((e) => e.item);
}

/**
 * workArtistId(state) -> string | null. The artist the sidebar's work count
 * and the freshness pill's urgent list are for: the shell's chosen artist
 * (`state.activeArtistId`) when it is a non-empty string, else null (All
 * artists: the whole workspace, ruling R96). 1.9 Plan D Task 8a, decision 37:
 * the sidebar, the pill and Today's capture tile print one number.
 */
export function workArtistId(state) {
  const id = state && typeof state === 'object' ? state.activeArtistId : null;
  return typeof id === 'string' && id !== '' ? id : null;
}

/**
 * readCaptureQueue(api) → the capture queue read model for EVERY live artist,
 * or null (channel absent, refused, or unreadable — "absent ≠ 0").
 *
 * The preload's signature is `collection.queue(accountId, opts)`, and the main
 * handler validates argument 1 as an account id: `null` means every live
 * artist; an object is REFUSED ("Invalid account ID") and the handler answers
 * `{ error, code }`. (2026-09-25 optimize-16 w1d fix round: the first cut
 * passed `{}` here, so the bell's Needs-you group and the Connections capsule
 * never appeared in the live app.)
 */
// perf U2 — the bell re-read the capture queue on EVERY navigation. One
// memo: single-flight, then the last good queue for at least
// QUEUE_MIN_GAP_MS, and never across a data-epoch move (a capture, sync,
// import, findings pass or non-navigation gesture — core/vm-cache.js), so a
// change the user could have caused is read at once. A failed read is never
// kept (the next ask reads again).
export const QUEUE_MIN_GAP_MS = 30_000;
const _queueMemo = createMemo({ ttl: QUEUE_MIN_GAP_MS, accept: (r) => r != null });

export async function readCaptureQueue(api) {
  const root = api || null;
  if (!root) return null;
  const c = (root.v2 && root.v2.collection) || root.collection || null;
  if (!c || typeof c.queue !== 'function') return null;
  // Keyed per bridge object so a test's fresh fake never sees another's queue.
  return _queueMemo.get(bridgeKey(c), async () => {
    try {
      const res = await c.queue(null);
      if (res && Array.isArray(res.items)) return res;
      if (res && res.data && Array.isArray(res.data.items)) return res.data;
      return null;
    } catch (_) {
      return null;
    }
  });
}

// The off-face reasons the "too small to alert on" count sums (findingsState
// `off.small` + `off.rounding`), as findings-adapter `_offFaceWhy` words them:
// 'too small to matter', 'under the 10% of weekly streams Today lists' (small
// with a share), and 'smaller than one rounding step' (rounding).
const _TOO_SMALL_WHY = /^(too small to matter|under the .+ Today lists|smaller than one rounding step)$/;

/**
 * tooSmallExample(onRecordRows) → { text, date } | null — the NEWEST published
 * finding that the "too small" count counts, as a real example for the bell
 * footer (spec: 'e.g. “Pantomime” +12 plays a week'). The text is the finding's
 * own headline up to its first clause after the colon (the measured numbers,
 * never re-derived): "“Pantomime” ran above its usual streams on YouTube Music
 * for 2 weeks: 12 a week against a usual 3". Never invented: no row, no example.
 */
export function tooSmallExample(rows) {
  if (!Array.isArray(rows)) return null;
  const hit = rows.find((r) => r && typeof r.why === 'string' && _TOO_SMALL_WHY.test(r.why) && typeof r.ttl === 'string' && r.ttl.trim());
  if (!hit) return null;
  let text = hit.ttl.trim();
  const colon = text.indexOf(': ');
  if (colon > 0) {
    const comma = text.indexOf(', ', colon + 2);
    if (comma > 0) text = text.slice(0, comma);
  }
  return { text, date: typeof hit.date === 'string' ? hit.date : null };
}

/**
 * readWeeklyBrief(api, accountId, role) → the weekly brief read model for one
 * artist (window.api.briefing.weekly, unit 1.9, read-only), or null (channel
 * absent, refused, or unreadable). Never throws.
 */
export async function readWeeklyBrief(api, accountId, role) {
  const b = api && api.briefing;
  if (!b || typeof b.weekly !== 'function' || !accountId) return null;
  try {
    const res = await readWeeklyBriefShared(api, String(accountId), role === 'reader' ? { role: 'reader' } : null);
    return res && res.ok === true && Array.isArray(res.cards) ? res : null;
  } catch (_) {
    return null;
  }
}

/** The card's kicker in words: "Audience · Instagram · @eliasthornemusic". */
export function kickerText(kicker) {
  if (!kicker || typeof kicker !== 'object') return null;
  const bits = [kicker.kind, kicker.platformName, kicker.account]
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim());
  return bits.length ? bits.join(' · ') : null;
}

// The brief's card door → the bell row's target. Only the fields
// openArtistAtTarget understands are carried; anything else is dropped, never
// guessed. content {postId} → the post; music {section:'release', releaseId}
// → the release page; explore {section} → that Explore segment.
function _doorTarget(door) {
  if (!door || typeof door.route !== 'string' || !door.route) return null;
  const p = door.params && typeof door.params === 'object' ? door.params : {};
  const t = { route: door.route };
  if (door.route === 'music' && p.section === 'release' && p.releaseId != null) t.releaseId = String(p.releaseId);
  else if (door.route === 'content' && p.postId != null) t.postId = String(p.postId);
  else if (door.route === 'explore' && typeof p.section === 'string') t.seg = p.section;
  else if (typeof p.section === 'string') t.section = p.section;
  return t;
}

/**
 * briefUnusualRows(brief) → the weekly brief's unusual moves (its CARDS —
 * every card is an unusual move by the brief's own judge) as bell lane rows:
 * { ttl: headline sentence, kicker: "Audience · Instagram · @…", target,
 *   windowEnd: the brief's week end }. The sentence is the read model's own
 * (usual.js / usual-words.js wording), never re-derived. null when there is
 * no brief (absent ≠ none).
 */
export function briefUnusualRows(brief) {
  if (!brief || !Array.isArray(brief.cards)) return null;
  const end = brief.week && typeof brief.week.to === 'string' ? brief.week.to : null;
  return brief.cards
    .filter((c) => c && typeof c.headline === 'string' && c.headline.trim())
    .map((c) => ({
      ttl: c.headline.trim(),
      kicker: kickerText(c.kicker),
      target: _doorTarget(c.door),
      windowEnd: end,
      glance: briefGlance(c),
    }));
}

// 2026-09-27 optimize-16 figure-kit — the card's GLANCE facts, read from the
// card's own measured fields (never re-derived from the sentence's numbers):
//   { kind, platform, handle, title, figure, day }
//   figure: { kind:'mult', ratio, usual } (a post against its usual)
//         | { kind:'delta', value, rounded, tone } (an audience/streams change)
// `title` is a NAME, 2–5 words: an account handle, a song title, or the
// post's first words. null fields are absent, never zero.
function _firstWords(text, n) {
  const words = String(text || '').replace(/[“”"]/g, '').replace(/#\S+/g, '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const cut = words.slice(0, n).join(' ').replace(/[.,:;!?…-]+$/, '');
  return words.length > n ? cut + '…' : cut;
}

function _cap(s) {
  return s ? capFirst(s) : s;
}

export function briefGlance(c) {
  if (!c || typeof c !== 'object') return null;
  const k = c.kicker && typeof c.kicker === 'object' ? c.kicker : {};
  const platform = typeof c.platform === 'string' ? c.platform : (typeof k.platform === 'string' ? k.platform : null);
  const handle = typeof k.account === 'string' && k.account.trim() ? k.account.trim() : null;
  let title = null;
  let figure = null;
  let day = null;
  if (c.kind === 'post' && c.post) {
    const p = c.post;
    title = _firstWords(p.caption, 2) || _cap(p.typeWord || 'post');
    const bars = c.evidence && c.evidence.bars ? c.evidence.bars : null;
    if (typeof p.ratio === 'number' && p.ratio > 0) figure = { kind: 'mult', ratio: p.ratio, usual: bars && typeof bars.usual === 'number' ? bars.usual : null };
    day = p.figure && typeof p.figure.date === 'string' ? p.figure.date : null;
  } else {
    if (c.kind === 'audience') title = handle || (typeof k.platformName === 'string' ? k.platformName : null);
    else if (c.kind === 'release') {
      const m = /"([^"]+)"/.exec(String(c.headline || ''));
      title = m ? m[1] : 'A song';
    } else if (c.kind === 'listener_gauge') title = 'Monthly listeners';
    else if (c.kind === 'streams') title = 'All songs';
    const ch = c.change && typeof c.change === 'object' ? c.change : null;
    if (ch && typeof ch.value === 'number') {
      figure = { kind: 'delta', value: ch.value, rounded: !!ch.rounded, tone: c.tone === 'good' || c.tone === 'bad' ? c.tone : 'neutral' };
    }
    day = c.readings && c.readings.new && typeof c.readings.new.date === 'string' ? c.readings.new.date : null;
  }
  return { kind: c.kind || null, platform, handle, title, figure, day };
}

function _names(artists) {
  const m = new Map();
  for (const a of Array.isArray(artists) ? artists : []) {
    if (a && a.id != null) m.set(String(a.id), String(a.name || 'Untitled artist'));
  }
  return m;
}

function _isGap(row) {
  return !!(row && row.gap);
}

/**
 * buildBellModel({ artists, lanes, queue, collectRole, seen })
 *   artists     — [{ id, name }] in roster order.
 *   lanes       — { [artistId]: { rows: notifyTierRows(vm) | null, tooSmall: number | null,
 *                   unusual: briefUnusualRows(brief) | null,
 *                   smallExample: tooSmallExample(onRecordRows(vm, 'digest')) | null } }
 *   queue       — the capture queue read model | null (channel absent).
 *   collectRole — 'writer' | 'reader'.
 *   seen        — { at: ISO | null, marks: { [artistId]: findings windowEnd },
 *                   briefMarks: { [artistId]: brief week end } }.
 */
// 2026-09-27 optimize-16 figure-kit — a capture-queue item's GLANCE facts:
// { platform, title (2–4 words), ageDays (the OLDEST artist's own age),
//   daysLeft (a closing window), artists: [names] }. Every number is the
// queue read model's own (capture-queue.js ageDays / daysLeft).
const _NEEDS_TITLES = Object.freeze({
  'apple:demographics': 'Age & gender',
  'apple:song-geo': 'Song geography',
  'spotify:song-pages': 'Song pages',
  'pandora:track-sources': 'Per-song sources',
});

export function needsGlance(it) {
  if (!it || typeof it !== 'object') return null;
  const key = typeof it.key === 'string' ? it.key : '';
  const platform = (it.step && typeof it.step.platform === 'string' && it.step.platform)
    || (key.includes(':') ? key.split(':').pop() : null);
  let title = _NEEDS_TITLES[key] || null;
  if (!title) {
    if (it.tier === 'closing_window') title = 'Daily figures';
    else if (it.tier === 'pitching') title = 'Pitch check-in';
    else if (it.reasonCode === 'capture_overdue') title = 'Full capture';
    else title = typeof it.service === 'string' ? it.service : 'Capture';
  }
  const subs = Array.isArray(it.artists) ? it.artists.filter(Boolean) : [];
  const ages = subs.map((s) => s.ageDays).filter((d) => Number.isInteger(d));
  const lefts = subs.map((s) => s.daysLeft).filter((d) => Number.isInteger(d));
  return {
    platform,
    title,
    ageDays: ages.length ? Math.max(...ages) : null,
    daysLeft: it.tier === 'closing_window' && lefts.length ? Math.min(...lefts) : null,
    artists: subs.map((s) => s.name).filter(Boolean),
  };
}

export function buildBellModel({ artists = [], lanes = {}, queue = null, collectRole = 'writer', seen = null, today = null } = {}) {
  const names = _names(artists);
  const order = Array.from(names.keys());
  const writer = collectRole !== 'reader';
  const marks = (seen && seen.marks && typeof seen.marks === 'object') ? seen.marks : {};
  const briefMarks = (seen && seen.briefMarks && typeof seen.briefMarks === 'object') ? seen.briefMarks : {};
  const groups = [];

  // ── Needs you (writer) ────────────────────────────────────────────────────
  // 1.9 Task 21 fix round (R128): the sidebar's rule, urgentCaptures — one
  // row per capture (a gesture two artists owe is one row naming both),
  // skipped sources left out — so "K need you" here is the sidebar's M.
  const needs = writer ? urgentCaptures(queue, { artistId: null }) : null;
  if (needs && needs.length) {
    groups.push({
      id: 'needs',
      title: 'Needs you',
      collapsed: needs.length > 3 ? 'Captures to do: ' + needs.length : null,
      rows: needs.map((it) => {
        const subs = Array.isArray(it.artists) ? it.artists : [];
        const who = subs.map((s) => s && s.name).filter(Boolean).join(' and ');
        const first = subs.find((s) => s && s.accountId != null) || null;
        return {
          kind: 'needs',
          text: [it.service, who].filter(Boolean).join(' · ') || 'A capture is due',
          sub: typeof it.reason === 'string' ? it.reason : null,
          artistId: first ? String(first.accountId) : null,
          target: { route: 'connections' },
          unseen: true,
          glance: needsGlance(it),
        };
      }),
    });
  }

  // ── Per-artist lanes ──────────────────────────────────────────────────────
  const perArtist = order.map((id) => {
    const lane = lanes && lanes[id] ? lanes[id] : null;
    const rows = lane && Array.isArray(lane.rows) ? lane.rows : null;
    return {
      id,
      name: names.get(id),
      rows,
      // The brief's unusual moves (§5.1 "Worth knowing: notify-lane findings
      // AND unusual jumps"); null = no brief read (absent, never "none").
      unusual: lane && Array.isArray(lane.unusual) ? lane.unusual : null,
      tooSmall: lane && Number.isInteger(lane.tooSmall) ? lane.tooSmall : null,
      smallExample: lane && lane.smallExample && typeof lane.smallExample.text === 'string' ? lane.smallExample : null,
    };
  });

  const old = [];
  // Readers: the capture queue, read as status — what is getting old and when
  // it was last captured — with no controls ("ask whoever runs captures").
  if (!writer && queue && Array.isArray(queue.items)) {
    for (const it of queue.items) {
      if (!it) continue;
      const subs = Array.isArray(it.artists) ? it.artists : [];
      const who = subs.map((s) => s && s.name).filter(Boolean).join(' and ');
      const first = subs.find((s) => s && s.accountId != null) || null;
      old.push({
        kind: 'old',
        text: [it.service, who].filter(Boolean).join(' · ') || 'A source is getting old',
        sub: [typeof it.reason === 'string' ? it.reason.replace(/\.$/, '') : null, 'ask whoever runs captures'].filter(Boolean).join(' · '),
        artistId: first ? String(first.accountId) : null,
        target: null,
        unseen: false,
        glance: needsGlance(it),
      });
    }
  }
  const worthByArtist = new Map();
  for (const a of perArtist) {
    const list = [];
    for (const r of a.rows || []) {
      if (_isGap(r)) {
        if (!writer) {
          old.push({
            kind: 'old',
            text: a.name + ': ' + (r.ttl || 'a source has not been captured lately'),
            sub: 'Ask whoever runs captures',
            artistId: a.id,
            target: null,
            unseen: false,
          });
          continue;
        }
        // A writer with the queue sees the gap as a Needs-you item; say it once.
        if (needs) continue;
      }
      const mark = marks[a.id] || null;
      const end = r.windowEnd || null;
      list.push({
        kind: 'worth',
        artistName: a.name,
        text: r.ttl || '',
        sub: [a.name, r.entity, r.stamp].filter(Boolean).join(' · '),
        artistId: a.id,
        target: r.act && r.act.route ? { route: r.act.route } : null,
        unseen: !!end && (!mark || String(end) > String(mark)),
        glance: r.glance ? { ...r.glance, day: r.windowEnd || null } : null,
      });
    }
    // Unusual moves from the weekly brief: kicker + the brief's own sentence,
    // and the card's door. The brief's week end is compared with this
    // artist's BRIEF mark (never the findings mark, see "TWO MARKS" above),
    // and the row joins the ONE count like any Worth-knowing row.
    for (const u of a.unusual || []) {
      if (!u || typeof u.ttl !== 'string' || !u.ttl) continue;
      const mark = briefMarks[a.id] || null;
      const end = u.windowEnd || null;
      list.push({
        kind: 'worth',
        source: 'unusual',
        artistName: a.name,
        text: u.ttl,
        sub: [a.name, u.kicker].filter(Boolean).join(' · '),
        artistId: a.id,
        target: u.target && u.target.route ? { ...u.target } : null,
        unseen: !!end && (!mark || String(end) > String(mark)),
        glance: u.glance || null,
      });
    }
    worthByArtist.set(a.id, list);
  }
  if (old.length) groups.push({ id: 'old', title: 'Getting old', rows: old, readOnly: true });

  // Round-robin in roster order: no artist is buried under the other's list.
  const worth = [];
  const queues = order.map((id) => (worthByArtist.get(id) || []).slice());
  let more = true;
  while (more) {
    more = false;
    for (const q of queues) {
      if (q.length) { worth.push(q.shift()); more = true; }
    }
  }
  if (worth.length) groups.push({ id: 'worth', title: 'Worth knowing', rows: worth });

  // A quiet line for every artist with nothing in any group.
  const quiet = perArtist
    .filter((a) => !groups.some((g) => g.rows.some((r) => r.artistId === a.id)))
    .map((a) => ({
      artistId: a.id,
      text: a.name + (a.rows === null ? ': alerts are not readable right now' : ': nothing to report'),
    }));

  const tooSmall = perArtist.reduce((n, a) => (a.tooSmall === null ? n : n + a.tooSmall), 0);
  const anySmall = perArtist.some((a) => a.tooSmall !== null);
  // One real example for the footer: the newest across artists, named (the
  // bell covers both artists, so the example says whose it is).
  let example = null;
  for (const a of perArtist) {
    if (!a.smallExample || !(a.tooSmall > 0)) continue;
    const d = a.smallExample.date || '';
    if (!example || d > (example.date || '')) example = { text: a.smallExample.text, date: a.smallExample.date || null, artistName: a.name };
  }

  const model = {
    groups,
    quiet,
    writer,
    seenAt: seen && seen.at ? seen.at : null,
    tooSmall: anySmall ? tooSmall : null,
    tooSmallExample: anySmall && tooSmall > 0 ? example : null,
    artistCount: order.length,
    // The day relative dates are read against (passed in; no clock here).
    today: typeof today === 'string' && today ? today : null,
  };
  model.count = bellCount(model);
  return model;
}

/**
 * bellParts(model) → { needs, fresh }: the two terms of THE count, so the
 * badge's accessible name can say what it adds up ("2 need you, 3 new")
 * without a second definition. needs = Needs-you rows (they stay until done);
 * fresh = unseen Worth-knowing rows.
 */
export function bellParts(model) {
  const out = { needs: 0, fresh: 0 };
  if (!model || !Array.isArray(model.groups)) return out;
  for (const g of model.groups) {
    if (g.id === 'needs') out.needs += g.rows.length;
    else if (g.id === 'worth') out.fresh += g.rows.filter((r) => r.unseen).length;
  }
  return out;
}

/** THE count: the badge prints it; the "new" dots are the rows it adds up. */
export function bellCount(model) {
  const p = bellParts(model);
  return p.needs + p.fresh;
}

function _newestEnd(rows) {
  let newest = null;
  for (const r of rows) {
    if (r && r.windowEnd && (!newest || String(r.windowEnd) > newest)) newest = String(r.windowEnd);
  }
  return newest;
}

/**
 * The marks "Mark all seen" writes, per artist: `marks` = the newest findings
 * window end, `briefMarks` = the newest brief week end. Kept apart so one can
 * never cover the other (see "TWO MARKS" above).
 */
export function markAllSeen(lanes, nowIso) {
  const marks = {};
  const briefMarks = {};
  for (const [id, lane] of Object.entries(lanes || {})) {
    const f = _newestEnd(lane && Array.isArray(lane.rows) ? lane.rows : []);
    if (f) marks[id] = f;
    const b = _newestEnd(lane && Array.isArray(lane.unusual) ? lane.unusual : []);
    if (b) briefMarks[id] = b;
  }
  return { at: nowIso || null, marks, briefMarks };
}

function _markMap(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function loadBellSeen() {
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(BELL_SEEN_KEY);
    const v = raw ? JSON.parse(raw) : null;
    // A mark stored before the brief joined the bell has no `briefMarks`: it
    // reads as "no brief row seen yet", never as the findings mark.
    return v && typeof v === 'object'
      ? { at: typeof v.at === 'string' ? v.at : null, marks: _markMap(v.marks), briefMarks: _markMap(v.briefMarks) }
      : { at: null, marks: {}, briefMarks: {} };
  } catch (_) {
    return { at: null, marks: {}, briefMarks: {} };
  }
}

export function saveBellSeen(seen) {
  try {
    if (globalThis.localStorage) globalThis.localStorage.setItem(BELL_SEEN_KEY, JSON.stringify(seen || {}));
  } catch (_) { /* per-Mac convenience only */ }
}
