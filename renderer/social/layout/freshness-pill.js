// layout/freshness-pill.js — the top bar's freshness pill (1.9 Plan B,
// Task 20, F5; docs/PLAN-1.9.md §5.7 "Freshness pill"; rulings R93, R94).
//
// Pure: model in, HTML out. app.js reads the inputs (the dataset clock, the
// capture queue, the reader's edition status) and hands them in; nothing here
// reads a clock, the DOM or window.api.
//
//   freshnessPillModel({ datasetDate, today, staleItems, reader, scopeName, artistId })
//     -> { dataThrough, ageDays, state, staleCount, mode, rows, basis, today }
//   renderFreshnessPill({ dataThrough, ageDays, state, staleCount }) -> the
//     pill: the kit data-through chip (K14) as a press-only popover trigger
//     (data-action="freshness-open", data-pop="fresh:pill").
//   renderFreshnessPanel(model, ctx) -> the popover's content, on the source
//     card's plane (K6): what the date is counted from, then what is stale.
//
// WHY NOT components/freshness-strip.js's model: deriveFreshness hides itself
// on a writer Mac and carries none of the pill's four fields, so the pill has
// its own small model; on a reader Mac its per-source times ARE the list.
//
// THE ROW BUTTON (ruling R94): its words are "Open Connections", since that
// is all it does; its name says what for ("Open Connections to capture X"). The app's capture action
// (data-action="capture") is registered for the Connections route only
// (registerRouteActions('connections', …)), so from any other route it does
// nothing. The button therefore opens Connections for that artist, through the
// existing open-artist-at door, carrying the platform; a person starts the
// capture there, in the same manual window as today. Nothing here captures,
// and the gates the capture doors have today stay: writers only, owner data
// writable on this Mac, and the build's manual capture window available.
import * as kit from '../components/kit/index.js';
import { ageState, AGE_LABELS } from '../components/kit/age.js';
import { escapeHtml } from '../lib.js';
import { daysApart, fmtDay, dayKey } from '../lib/passport-format.js';
import { needsGlance } from './bell-model.js';
import { writerOnly, ownerDataOnly } from '../state/collect-role.js';
import { manualCaptureWindowAvailableFrom } from '../components/collection-moved.js';

export const FRESHNESS_POP = 'fresh:pill';
export const FRESHNESS_PILL_ID = 'freshpill';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v) => {
  const s = v == null ? '' : String(v).slice(0, 10);
  return ISO_DAY.test(s) ? s : null;
};
const daysWords = (n) => (n === 1 ? '1 day' : `${n} days`);

/** The one way a row says how old a source is (writer and reader rows alike). */
export function ageText(n) {
  if (!Number.isInteger(n) || n < 0) return null;
  return n === 0 ? 'Today' : `${daysWords(n)} old`;
}

const owedBy = (sub, artistId) => artistId == null || (sub && sub.accountId != null && String(sub.accountId) === String(artistId));

// One writer row. With an artist selected, only that artist's part of the
// item counts (its age, its account); with the workspace, the row names the
// artists it is for.
function writerRow(item, artistId) {
  const subsAll = Array.isArray(item && item.artists) ? item.artists.filter(Boolean) : [];
  const subs = artistId == null ? subsAll : subsAll.filter((x) => owedBy(x, artistId));
  const g = needsGlance({ ...item, artists: subs }) || {};
  const first = subs.find((x) => x.accountId != null) || null;
  let age = ageText(g.ageDays);
  if (!age && Number.isInteger(g.daysLeft)) age = g.daysLeft <= 0 ? 'Closes today' : `Closes in ${daysWords(g.daysLeft)}`;
  if (!age) age = (item && typeof item.reason === 'string' && item.reason) || 'Due for a capture';
  const names = artistId == null ? subs.map((x) => x.name).filter((n) => typeof n === 'string' && n) : [];
  return {
    source: (item && typeof item.service === 'string' && item.service) || g.title || 'A capture',
    age,
    platform: g.platform || null,
    accountId: first ? String(first.accountId) : null,
    capture: Boolean(g.platform),
    ...(names.length ? { artists: names.join(', ') } : {}),
  };
}

// One reader row: how old the source is in the writer rows' words, then the
// exact time quietly (deriveFreshness's own words for it).
function readerRow(src, today) {
  const raw = src ? src.at : null;
  // The time's Central day (SHARED-F: the pill counts Central days, as the
  // data days are filed); a bare day as stored. A time it cannot read
  // (a number outside the Date range too) draws the row without one.
  let at = null;
  if (typeof raw === 'string' || Number.isFinite(raw)) {
    try { at = dayKey(raw); } catch (_) { at = null; }
  }
  const d = at && today ? daysApart(at, today) : null;
  const age = ageText(Number.isInteger(d) ? Math.max(0, d) : null);
  const when = src && src.when ? String(src.when) : '';
  return {
    source: src && src.label ? String(src.label) : 'A source',
    age: age || when,
    when: age ? when : '',
    platform: null,
    accountId: null,
    capture: false,
  };
}

/**
 * freshnessPillModel({ datasetDate, today, staleItems, reader, scopeName })
 *   datasetDate  'YYYY-MM-DD' | null — the dataset clock's date for the
 *                active artist, else the workspace (adapters/_shared/
 *                dataset-clock.js). null: nothing captured.
 *   today        'YYYY-MM-DD' (UTC, the dataset clock's calendar).
 *   staleItems   the urgent capture-queue items (layout/bell-model.js
 *                urgentCaptures) on a Mac that captures, or null.
 *   reader       on a reader Mac, deriveFreshness()'s model when it shows
 *                ({ sources: [{ label, when, at }], state, laggingSources }), or null.
 *   scopeName    who the date is for ("Elias Thorne", "all artists").
 *   artistId     the selected artist, or null for the workspace: with one
 *                artist the list keeps only that artist's captures; with the
 *                workspace each row names its artists.
 * ageDays is whole calendar days from the date to today (never below 0);
 * state is the kit's own ageState for that age.
 */
export function freshnessPillModel({ datasetDate = null, today = null, staleItems = null, reader = null, scopeName = null, artistId = null } = {}) {
  const dataThrough = dayOf(datasetDate);
  const now = dayOf(today);
  let ageDays = null;
  if (dataThrough && now) {
    const d = daysApart(dataThrough, now);
    ageDays = Number.isInteger(d) ? Math.max(0, d) : null;
  }
  let state = null;
  if (!dataThrough) state = 'never';
  else if (ageDays !== null) state = ageState(ageDays);

  let mode = null;
  let rows = null;
  let staleCount = 0;
  if (reader && Array.isArray(reader.sources)) {
    mode = 'reader';
    rows = reader.sources.map((src) => readerRow(src, now));
    const lagging = Array.isArray(reader.laggingSources) ? reader.laggingSources.length : 0;
    staleCount = reader.state === 'stale' ? rows.length : lagging;
  } else if (Array.isArray(staleItems)) {
    mode = 'capture';
    rows = staleItems
      .filter((it) => it && (artistId == null || (Array.isArray(it.artists) && it.artists.some((x) => owedBy(x, artistId)))))
      .map((it) => writerRow(it, artistId));
    staleCount = rows.length;
  }

  const who = scopeName ? String(scopeName) : 'this workspace';
  const basis = dataThrough
    ? `The date is the newest day of data on this Mac for ${who}. Its age is counted in calendar days from that day to today.`
    : `Nothing has been captured for ${who} yet, so there is no date to count from.`;
  return { dataThrough, ageDays, state, staleCount, mode, rows, basis, today: now };
}

const dayWords = (dataThrough, today) => {
  try { return dataThrough ? fmtDay(dataThrough, today === undefined ? { absent: null } : { absent: null, now: today }) : null; } catch (_) { return null; }
};

/** The pill's whole visible words, the long form: its tip ("Data through Nov 9 · 3 days old"). */
export function pillTip({ dataThrough = null, ageDays = null, today } = {}) {
  const day = dayWords(dataThrough, today);
  if (!day) return AGE_LABELS.never;
  const age = Number.isInteger(ageDays) && ageDays >= 0 ? ` · ${ageDays === 0 ? 'today' : `${daysWords(ageDays)} old`}` : '';
  return `Data through ${day}${age}`.slice(0, 60);
}

/** The pill's whole words with its state and what waits: its accessible name. */
export function pillWords({ dataThrough = null, ageDays = null, state = null, staleCount = 0, today } = {}) {
  const day = dayWords(dataThrough, today);
  const n = Number.isInteger(staleCount) && staleCount > 0 ? staleCount : 0;
  const parts = [];
  if (day) {
    parts.push(`Data through ${day}` + (Number.isInteger(ageDays) && ageDays >= 0 ? `, ${ageDays === 0 ? 'today' : `${daysWords(ageDays)} old`}` : ''));
    if (state && AGE_LABELS[state]) parts.push(AGE_LABELS[state]);
  } else {
    parts.push(AGE_LABELS.never);
  }
  if (n) parts.push(n === 1 ? '1 source needs a capture' : `${n} sources need a capture`);
  return parts.join(', ');
}

/**
 * renderFreshnessPill({ dataThrough, ageDays, state, staleCount, today }) -> string.
 * "Data through Nov 9 · 3 days old" (ruling R123): as the bar narrows the
 * quiet age half (.kit-through__age) goes first, then the "Data through "
 * lead (.kit-through__lead), leaving the short form "Nov 9" beside the state
 * shape. Nothing captured: "Never captured" (R125), never "0 days old". The
 * whole words are always its name (with the state and what waits) and its
 * tip (the long form).
 */
export function renderFreshnessPill({ dataThrough = null, ageDays = null, state = null, staleCount = 0, today } = {}) {
  const chip = kit.dataThroughChip({
    date: dataThrough, ageDays, state, action: 'freshness-open', now: today,
    noneWords: AGE_LABELS.never, splitLead: true,
  });
  const words = pillWords({ dataThrough, ageDays, state, staleCount, today });
  // SHARED-F4 ruling: a date from an earlier year says its year ("Dec 31,
  // 2025", 31 px wider than "May 31"); data-pill-years is the CSS hook that
  // lets the top bar's rungs make room for it (13-shell-scope.css).
  const years = /, \d{4}$/.test(String(dayWords(dataThrough, today) || '')) ? ' data-pill-years' : '';
  const attrs = ` id="${FRESHNESS_PILL_ID}" aria-label="${escapeHtml(words)}"${kit.tip(pillTip({ dataThrough, ageDays, today }))}${years}${kit.popPressAttrs({ pop: FRESHNESS_POP, controls: 'pop' })}`;
  const open = '<button';
  const at = chip.indexOf(open);
  return at === -1 ? chip : chip.slice(0, at + open.length) + attrs + chip.slice(at + open.length);
}

function captureButton(row) {
  const html = kit.button({
    label: 'Open Connections',
    size: 'sm',
    kind: 'plain',
    action: 'open-artist-at',
    dataAttrs: { route: 'connections', 'artist-id': row.accountId, platform: row.platform, 'pop-close': '' },
  });
  return html.replace('<button', `<button aria-label="${escapeHtml(`Open Connections to capture ${row.source}`)}"`);
}

/**
 * renderFreshnessPanel(model, ctx) -> the popover content. `ctx` carries the
 * capture gates (collectRole, editionRole, manualCaptureWindowAvailable,
 * buildIdentity): with any gate shut, rows show no Open Connections button.
 */
export function renderFreshnessPanel(model, ctx = null) {
  const m = model && typeof model === 'object' ? model : freshnessPillModel({});
  const gateOpen = manualCaptureWindowAvailableFrom(ctx);
  const rows = Array.isArray(m.rows) ? m.rows : null;
  let list = '';
  if (rows && rows.length) {
    list = '<ul class="fresh-pop__rows">' + rows.map((r) => {
      const btn = r.capture && m.mode === 'capture' && gateOpen ? ownerDataOnly(ctx, writerOnly(ctx, captureButton(r))) : '';
      return '<li class="fresh-pop__row">'
        + `<span class="fresh-pop__src">${escapeHtml(r.source)}`
        + (r.artists ? `<span class="fresh-pop__who">${escapeHtml(r.artists)}</span>` : '')
        + '</span>'
        + (r.age ? `<span class="fresh-pop__age">${escapeHtml(r.age)}`
          + (r.when ? `<span class="fresh-pop__when">${escapeHtml(r.when)}</span>` : '')
          + '</span>' : '')
        + (btn ? `<span class="fresh-pop__act">${btn}</span>` : '')
        + '</li>';
    }).join('') + '</ul>';
  } else if (rows) {
    list = `<p class="fresh-pop__none">${m.mode === 'reader' ? 'No source times have arrived yet.' : 'Nothing is waiting for a capture.'}</p>`;
  }
  const head = m.mode === 'reader' ? 'Per source' : (m.mode === 'capture' ? 'Waiting for a capture' : '');
  return '<div class="kit-source-card fresh-pop" data-pop-panel role="group" aria-labelledby="fresh-pop-title">'
    + '<p class="fresh-pop__title" id="fresh-pop-title" tabindex="-1">How fresh this is</p>'
    + `<p class="fresh-pop__basis">${escapeHtml(m.basis || '')}</p>`
    + (head ? `<p class="fresh-pop__head">${escapeHtml(head)}</p>` : '')
    + list
    + '</div>';
}
