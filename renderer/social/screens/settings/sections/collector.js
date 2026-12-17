// screens/settings/sections/collector.js — the collection parts of
// Settings › Connections & keys (and the two accuracy switches that moved to
// Alerts & insights and Advanced).
//
// 1.6 SETTINGS IA (2026-09-25 optimize-16 w1a): the Collector node page (old id
// `capture`, an alias of `connections-keys` now) is retired as a page. Its live
// controls keep named homes — Schedule and "This Mac's part in collection" on
// Connections & keys, the drop alert on Alerts & insights, prefer-exact on
// Advanced — and its evidenced no-ops are deleted (the inert schedule display,
// flag-rounded). This file exports the parts; pages/*.js compose them.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     secCapture()  :713-800 — FIVE panels
//     FOR_ARTISTS   :701-711 — the 9 human-driven portals
//     SESSIONS      :690-697 — the platform-sessions table
//     nodemap       :731-743 — the topology diagram
//
// ── RUL-10, WHICH GOVERNS EVERY SENTENCE BELOW ────────────────────────────
// Social capture runs on ONE designated device, by DELIBERATE ASSIGNMENT, one
// per org. The copy never names a frozen machine. Fix round 2026-09-25: the
// old topology diagram and the fixed "This Mac captures: for-Artists portals"
// row are DELETED — they stated a role for this Mac that nothing had read, on
// the same page that listed this Mac's own API sign-ins as Connected (audit
// settings-shell-false-claims a/b; §5.9 "every row is read live or deleted").
// Every row in "This Mac's part in collection" is now read live:
//   · Connected on this Mac   ← the Sign-ins and keys read on this page
//   · For-Artists portals     ← this Mac's collection role (writer Macs only)
//   · Designated collector    ← the cloud identity's evidence-writer flag
//                               (identity:describe `isWriter`); a failed or
//                               absent read says so and offers Retry.
//
// ── THE COLLECTION CONTRACT IS NOT A SETTING ──────────────────────────────
// No control on this section, present or future, can increase what a capture
// reaches, how often it runs, how deep it goes, or how many devices do it. The
// nine portals are the ceiling and the ceiling is enforced in
// `electron/capture/contract.js`, not here.
//
// ── DEPENDENT-CONTROL HONESTY ─────────────────────────────────────────────
// When `autoScrapeEnabled` is off, the dependent rows (how often, run hour,
// day, per-artist inclusion) are NOT drawn — there is nothing for them to
// control — but the Automatic collection row's sentence STATES the saved
// schedule ("Off … When you turn it on, it runs every day at 11:00"), so the
// stored values are neither lost nor hidden. (Fix round 2026-09-25: this
// comment used to promise a "—" row per dependent; the page stopped drawing
// those in w1a and the comment now says what the code does.)

import { escapeHtml, platformGlyph } from '../../../lib.js';
import { pr } from '../../../adapters/_shared/format.js';
import { registerRouteActions } from '../../../core/events.js';
import {
  loadSettingsBundle, readAutoScrapeFor, setAutoScrapeFor,
} from '../../../adapters/accounts-adapter.js';
import {
  neverConfiguredState, sectionErrorState,
} from '../../../components/absence.js';
import { glyphMark } from '../../../components/stamp.js';
import { chip } from '../../../components/chips.js';
import {
  loadSettingsCollectorVM,
  FOR_ARTISTS_PORTALS, FOR_ARTISTS_CEILING,
} from '../../../adapters/settings-device-adapter.js';
import { row, panel, how, tog, seg, sel, unreadRow, readSettings, SCOPE_MAC } from '../row.js';
// 154-1: in a build where this app does not run scheduled collection, the
// schedule shows its effective state in words and draws no controls.
import { automatedScrapingEnabledFrom } from '../../../components/collection-moved.js';

/* ── the schedule vocabulary (the store's own values, not new ones) ───────── */

const FREQUENCIES = Object.freeze([
  Object.freeze({ value: 'weekly', label: 'Weekly' }),
  Object.freeze({ value: 'daily', label: 'Daily' }),
  Object.freeze({ value: 'manual', label: 'Manual' }),
]);

const DAYS_OF_WEEK = Object.freeze([
  Object.freeze({ value: 'sun', label: 'Sunday' }),
  Object.freeze({ value: 'mon', label: 'Monday' }),
  Object.freeze({ value: 'tue', label: 'Tuesday' }),
  Object.freeze({ value: 'wed', label: 'Wednesday' }),
  Object.freeze({ value: 'thu', label: 'Thursday' }),
  Object.freeze({ value: 'fri', label: 'Friday' }),
  Object.freeze({ value: 'sat', label: 'Saturday' }),
]);

const HOURS = Object.freeze(Array.from({ length: 24 }, (_, h) => Object.freeze({
  value: String(h),
  label: `${String(h).padStart(2, '0')}:00`,
})));

function frequencyOf(settings) {
  const f = settings ? settings.scrapingFrequency : null;
  return (f === 'daily' || f === 'weekly' || f === 'manual') ? f : null;
}

function dayOf(settings) {
  const d = settings ? settings.scrapingDayOfWeek : null;
  return DAYS_OF_WEEK.some((x) => x.value === d) ? d : null;
}

function hourOf(settings) {
  const h = settings ? Number(settings.autoScrapeHour) : NaN;
  return (Number.isFinite(h) && h >= 0 && h <= 23) ? Math.floor(h) : null;
}

function labelFor(options, value) {
  const found = options.find((o) => o.value === value);
  return found ? found.label : null;
}

/**
 * The glyph for a stored boolean, and it is THREE-valued on purpose.
 *
 *   stored true       → `●` set
 *   stored false      → `○` off, explicitly
 *   nothing stored    → `◌` never configured
 *
 * The CONTROL still shows the effective state (the store's documented default
 * applies), so the switch is never wrong about what the app will do — the glyph
 * reports whether a human has ever decided, which is a different question and
 * the whole reason the vocabulary has six marks instead of two.
 */
function storedGlyphState(stored) {
  if (stored === true) return 'on';
  if (stored === false) return 'off';
  return 'unset';
}

/* ── THIS MAC'S PART IN COLLECTION ─────────────────────────────────────────
   Moved from the retired Collector node page (DESIGN-1.6 §5.9 "Designated
   collector and 'This Mac captures' moved from Collector node"). Every row is
   read live (fix round 2026-09-25): nothing here states a role for this Mac
   that a read did not report. */

/**
 * The services connected on this Mac, from the Sign-ins and keys read on the
 * same page (the connections VM's `apiVMs`). `null` when that read did not
 * answer — never an empty list, which would say "none".
 */
export function connectedServiceNames(connectionsVM) {
  const apiVMs = connectionsVM && Array.isArray(connectionsVM.apiVMs) && !connectionsVM.apiCatalogueUnavailable
    ? connectionsVM.apiVMs
    : null;
  if (!apiVMs) return null;
  const names = [];
  for (const v of apiVMs) {
    if (!v || v.connected !== true || v.authModel === 'frozen' || v.authModel === 'blocked') continue;
    const name = v.displayName ? String(v.displayName) : null;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function connectedRow(connectionsVM) {
  const names = connectedServiceNames(connectionsVM);
  if (names == null) return unreadRow({ id: 'cn-connected', label: 'Connected on this Mac' });
  return row({
    id: 'cn-connected',
    label: 'Connected on this Mac',
    val: names.length ? `${names.length} ${names.length === 1 ? 'service' : 'services'}` : 'None yet',
    help: names.length
      ? `${names.join(', ')}. Read from Sign-ins and keys above.`
      : 'No service in Sign-ins and keys above is connected on this Mac yet.',
  });
}

function portalsRow() {
  return row({
    id: 'cn-portals-row',
    label: 'For-Artists portals',
    val: 'When you open them',
    help: `The ${FOR_ARTISTS_CEILING} human-driven portals: you open the page on Connections and the app `
      + 'reads what is already on screen. Nothing runs on its own.',
  });
}

/**
 * "Designated collector" from the cloud identity (identity:describe). The role
 * is the evidence writer: the one Mac that sends what it collects to the team.
 */
export function designatedCollectorRow(identity) {
  const id = identity && typeof identity === 'object' ? identity : null;
  if (!id || id.loadError) {
    return unreadRow({ id: 'cn-designated', label: 'Owner’s Mac' });
  }
  if (id.available === false) {
    return row({
      id: 'cn-designated',
      label: 'Owner’s Mac',
      val: 'No team sync in this build',
      help: 'What this Mac collects stays on this Mac.',
    });
  }
  if (id.enabled === false) {
    return row({
      id: 'cn-designated',
      label: 'Owner’s Mac',
      val: 'Team sync is off',
      help: 'What this Mac collects stays on this Mac until team sync is turned on in Team.',
    });
  }
  if (!id.signedIn || !id.established) {
    return row({
      id: 'cn-designated',
      label: 'Owner’s Mac',
      val: 'Not in a team',
      help: 'This Mac isn’t joined to a team, so what it collects stays on this Mac. Join one in Team.',
    });
  }
  if (id.isWriter === true) {
    return row({
      id: 'cn-designated',
      label: 'Owner’s Mac',
      val: 'This Mac',
      help: 'This Mac sends what it collects to your team. One Mac holds this role at a time.',
    });
  }
  return row({
    id: 'cn-designated',
    label: 'Owner’s Mac',
    val: id.adminWriterDeviceId ? 'Another Mac' : 'No Mac assigned',
    help: id.adminWriterDeviceId
      ? 'Another Mac on your team sends what it collects; this Mac receives it by sync.'
      : 'No Mac on your team is set to send what it collects. An admin sets it in Team.',
  });
}

/**
 * renderCollectionRolePanel(opts)
 *   opts.connections  the Sign-ins and keys read (connections VM) or null
 *   opts.identity     the cloud identity VM (identity:describe) or null
 *   opts.writer       whether this Mac is a writer (screens/settings/scope.js)
 *   opts.discOpen     the "How capture works" disclosure
 * A bare boolean is read as `discOpen` (the historical signature).
 */
export function renderCollectionRolePanel(opts) {
  const o = (opts && typeof opts === 'object') ? opts : { discOpen: !!opts };
  const writer = o.writer !== false;

  const captureRow = writer ? row({
    id: 'cn-capture-surface',
    label: 'Run a capture',
    ctl: '<a class="sn-btn" data-action="route" data-route="connections" href="#/connections">Open Connections</a>',
    help: 'Captures are started, watched and repaired on the Connections screen.',
  }) : '';

  return panel({
    id: 'cn-node',
    title: 'This Mac’s part in collection',
    sub: 'What does this Mac collect, and where do you run a capture?',
    scope: SCOPE_MAC,
    body: captureRow
      + connectedRow(o.connections)
      + (writer ? portalsRow() : '')
      + designatedCollectorRow(o.identity)
      + how({
        id: 'cn-how',
        label: 'How capture works',
        summary: 'Captures are manual by design: you open a page, the app reads what is already on screen, '
          + 'and stops there.',
        body: portalsList(),
        open: !!o.discOpen,
      }),
  });
}

function portalRow(portal) {
  return '<div class="sn-pa">'
    + `<span class="sn-pglyph">${platformGlyph(portal.key, 17)}</span>`
    + '<div class="sn-ptext">'
    + `<div class="sn-pn1">${pr(portal.name)}</div>`
    + `<div class="sn-pn2">${pr(portal.host)}</div>`
    + '</div>'
    + `<div class="sn-pw">${pr('you navigate · app reads')}</div>`
    + '</div>';
}

function portalsList() {
  return `<div class="sn-portals" data-panel="cn-portals">`
    + FOR_ARTISTS_PORTALS.map(portalRow).join('')
    + `<div class="sn-fnote sn-hz" title="${escapeHtml('Every one of these is a page you navigate '
      + 'to. The app reads what is already on screen and stops there — it does not browse on your '
      + 'behalf. No setting here can increase what a capture reaches, how often it runs, how deep '
      + 'it goes, or how many devices do it.')}">`
    + pr(`${FOR_ARTISTS_CEILING} portals · manual by design, read-only`)
    + '</div></div>';
}

/* ── SCHEDULE (writer only) ────────────────────────────────────────────────
   DESIGN-1.6 §5.9: "the live master 'Automatic collection' switch
   (`autoScrapeEnabled`) and run hour (`autoScrapeHour`), with effective state
   stated. Frequency and day are deleted only after confirming electron/main.js
   never reads them." electron/main.js runSchedulerCheck() DOES read
   `scrapingFrequency` and `scrapingDayOfWeek` (and scraper-runner.js reads
   `autoScrapePerArtist`), so all of them keep a home here.

   Live only where this app runs scheduled collection
   (`automatedScrapingEnabled`). Everywhere else the old page drew a panel of
   disabled controls with "stored, not applied" under each; that inert display
   is DELETED (audit settings-shell-v-collector-live-inert-controls) and
   replaced by one sentence of effective state, with no control that could
   look live. The stored values are untouched. */

/** The saved schedule, in words ("every day at 11:00"), or null. */
function savedScheduleWords(settings) {
  const freq = frequencyOf(settings);
  const hour = hourOf(settings);
  const at = hour == null ? '' : ` at ${labelFor(HOURS, String(hour))}`;
  if (freq === 'daily') return `every day${at}`;
  if (freq === 'weekly') {
    const day = dayOf(settings);
    return day ? `every ${labelFor(DAYS_OF_WEEK, day)}${at}` : null;
  }
  if (freq === 'manual') return null;
  return hour == null ? null : `at ${labelFor(HOURS, String(hour))}`;
}

function effectiveScheduleSentence(settings, on) {
  if (!on) {
    // The dependent rows are not drawn while this is off, so the saved
    // schedule is stated here instead of being hidden (fix round 2026-09-25).
    const saved = savedScheduleWords(settings);
    return saved
      ? `Off. Nothing is collected on a schedule; captures you start still work. When you turn it on, it runs ${saved}.`
      : 'Off. Nothing is collected on a schedule; captures you start still work.';
  }
  const freq = frequencyOf(settings) || 'weekly';
  const hour = hourOf(settings);
  const at = hour == null ? '' : ` at ${labelFor(HOURS, String(hour))}`;
  if (freq === 'manual') return 'On, but the frequency is Manual, so no scheduled run starts.';
  if (freq === 'daily') return `On. Runs every day${at} on this Mac.`;
  const day = labelFor(DAYS_OF_WEEK, dayOf(settings) || 'sun');
  return `On. Runs every ${day}${at} on this Mac.`;
}

export function renderSchedulePanel(rawSettings, artists, automatedScrapingEnabled) {
  // A failed read ({} or null) is not "off": no switch, hour or day is drawn
  // in a position the page cannot vouch for (§5.9; w1ai-b 2026-09-25).
  const settings = readSettings(rawSettings);
  const stored = settings ? settings.autoScrapeEnabled : undefined;
  const live = automatedScrapingEnabled === true;
  const on = stored === true;

  if (!live) {
    return panel({
      id: 'cn-schedule',
      title: 'Schedule',
      sub: 'When does collection run on its own?',
      scope: SCOPE_MAC,
      body: row({
        id: 'cn-auto',
        label: 'Automatic collection',
        val: 'On the collector Mac',
        help: 'This Mac does not collect on a schedule: sweeps run on the team’s collector Mac. '
          + 'Captures you start from Connections still work.',
      }),
    });
  }

  if (!settings) {
    return panel({
      id: 'cn-schedule',
      title: 'Schedule',
      sub: 'When does collection run on its own?',
      scope: SCOPE_MAC,
      body: unreadRow({ id: 'cn-auto', label: 'Automatic collection' })
        + unreadRow({ id: 'cn-hour', label: 'Run hour' }),
    });
  }

  const autoRow = row({
    id: 'cn-auto',
    label: 'Automatic collection',
    ctl: tog({ action: 'sn-cap-auto', on, label: 'Automatic collection' }),
    help: effectiveScheduleSentence(settings, on),
  });

  const freq = frequencyOf(settings) || 'weekly';
  const freqRow = on ? row({
    id: 'cn-frequency',
    label: 'How often',
    ctl: seg({
      action: 'sn-cap-freq',
      options: FREQUENCIES,
      current: freq,
      ariaLabel: 'How often',
    }),
    help: 'Manual keeps the switch on without starting any scheduled run.',
  }) : '';

  const hour = hourOf(settings);
  const hourRow = on ? row({
    id: 'cn-hour',
    label: 'Run hour',
    ctl: sel({
      action: 'sn-cap-hour',
      options: HOURS,
      current: hour == null ? '' : String(hour),
      ariaLabel: 'Run hour',
    }),
    help: 'The hour on this Mac’s clock when a scheduled run starts.',
  }) : '';

  const dayRow = on && freq === 'weekly' ? row({
    id: 'cn-day',
    label: 'Day',
    ctl: sel({
      action: 'sn-cap-day',
      options: DAYS_OF_WEEK,
      current: dayOf(settings) || 'sun',
      ariaLabel: 'Day of the week',
    }),
    help: 'The day a weekly run starts.',
  }) : '';

  const artistRows = on ? (artists || []).map((artist) => {
    const id = artist && artist.id != null ? String(artist.id) : '';
    if (!id) return '';
    const included = readAutoScrapeFor(settings || {}, id);
    const name = (artist.name && String(artist.name)) || 'Untitled artist';
    return row({
      id: `cn-artist-${id}`,
      label: `Include ${name}`,
      ctl: tog({
        action: 'sn-cap-artist',
        key: id,
        on: included,
        label: `Include ${name} in scheduled runs`,
      }),
      help: included ? 'Included in scheduled runs.' : 'Skipped by scheduled runs.',
    });
  }).join('') : '';

  return panel({
    id: 'cn-schedule',
    title: 'Schedule',
    sub: 'When does collection run on its own?',
    scope: SCOPE_MAC,
    body: autoRow + freqRow + hourRow + dayRow + artistRows,
  });
}

/* ── BROWSER SIGN-INS ON THIS MAC (read-only) ─────────────────────────────
   The platform-session inventory, kept as a read-only list. It declares NO
   sidebar badge: a broken session is repaired on the Connections screen, not
   on this page, and a Settings badge may only mark something fixable here
   (audit settings-shell-badges-unactionable). The page links there instead. */

function sessionRow(session) {
  const handles = session.handles.length
    ? session.handles.join(' · ')
    : 'no account uses this sign-in';

  const tail = session.kind === 'connection'
    ? chip({ variant: 'word', label: 'managed above', tone: 'plan' })
    : (session.tone === 'bad'
      ? chip({ variant: 'warn', label: 'sign in again on Connections', tone: 'bad' })
      : '');

  return '<div class="sn-sess">'
    + (session.tone === 'bad' ? glyphMark('bad') : '<span></span>')
    + `<span class="sn-pglyph">${platformGlyph(session.key, 17)}</span>`
    + '<div class="sn-stext">'
    + `<div class="sn-sn1">${pr(session.label)}</div>`
    + `<div class="sn-sn2">${pr(handles)}</div>`
    + '</div>'
    + `<div class="sn-sst">${pr(session.statusText)}</div>`
    + `<div class="sn-stail">${tail}</div>`
    + '</div>';
}

export function renderSessionsPanel(collector) {
  const base = {
    id: 'cn-sessions',
    title: 'Browser sign-ins',
    sub: 'Which saved sign-ins does this Mac hold, and are they still working?',
    scope: SCOPE_MAC,
  };

  if (!collector || collector.sessions == null) {
    return panel({
      ...base,
      body: sectionErrorState({
        statement: 'Couldn’t read the saved sign-ins.',
        explanation: 'Nothing is shown rather than an empty list, which would say this Mac has none.',
        stampIso: null,
      }),
    });
  }
  if (collector.sessions.length === 0) {
    return panel({
      ...base,
      body: neverConfiguredState({
        statement: 'No browser sign-in is saved on this Mac.',
        explanation: 'A sign-in is saved the first time a platform is connected.',
        stampIso: null,
      }),
    });
  }

  const brokenRows = collector.sessions.filter((s) => s.tone === 'bad');
  const foot = brokenRows.length
    ? `${brokenRows.map((s) => s.label).join(' · ')} ${brokenRows.length === 1 ? 'needs' : 'need'} signing in again, on the Connections screen.`
    : null;

  return panel({
    ...base,
    body: collector.sessions.map(sessionRow).join(''),
    foot,
  });
}

/* ── ALERTS › DROP ALERT, and ADVANCED › PREFER EXACT ─────────────────────
   The two live accuracy switches get named homes: the drop alert (read by
   `ai:get-anomalies`) in Alerts & insights; prefer-exact (read by
   scraper-runner.js at save time, so only meaningful where this app collects)
   in Advanced. "Flag rounded numbers for review" is DELETED: it could only be
   turned off, and nothing reviews the flagged rows (evidenced no-op). */

export function dropAlertRow(settings) {
  const s = readSettings(settings);
  if (!s) return unreadRow({ id: 'cn-alert-drop', label: 'Unexpected drops' });
  const dropOn = s.scrapingAlertDrop !== false; // default on
  return row({
    id: 'cn-alert-drop',
    label: 'Unexpected drops',
    ctl: tog({
      action: 'sn-cap-drop',
      on: dropOn,
      label: 'Alert me when a number drops unexpectedly',
    }),
    help: dropOn
      ? 'On. An unexpected follower or engagement drop shows as a finding on Today.'
      : 'Off. Drops are still recorded; they just don’t raise a finding on Today.',
  });
}

export function preferExactRow(settings) {
  const s = readSettings(settings);
  if (!s) return unreadRow({ id: 'cn-prefer-exact', label: 'Keep exact counts over rounded ones' });
  const preferOn = s.scrapingPreferExact !== false; // the store's default is on
  return row({
    id: 'cn-prefer-exact',
    label: 'Keep exact counts over rounded ones',
    ctl: tog({
      action: 'sn-cap-exact',
      on: preferOn,
      label: 'Keep exact counts over rounded ones',
    }),
    help: preferOn
      ? 'On. A saved exact count is never replaced by a fresher rounded one.'
      : 'Off. A fresher rounded number may replace a saved exact one; the source is still named.',
  });
}

/* ── LOAD ─────────────────────────────────────────────────────────────────── */

export async function loadCollectorSection(state) {
  const collector = await loadSettingsCollectorVM().catch(() => null);
  state.settingsChassis = { ...(state.settingsChassis || {}), collector };
  if (!state.settings) {
    state.settings = await loadSettingsBundle().catch(() => ({}));
  }
}

/* ── the writes ────────────────────────────────────────────────────────────
   Route-scoped to `settings` and prefixed `sn-`: the Data screen owns
   `settings-toggle-auto-scrape`, and the legacy body owns one that reads a
   checkbox's `.checked` — these switches are buttons that dispatch on click. */

async function patchSettings(ctx, patch) {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return;
  try {
    const res = await api.settings.patch(patch);
    if (res && res.success === false) throw new Error(res.error || 'Could not update');
    ctx.settings = await loadSettingsBundle();
  } catch (_e) {
    // The switch repaints from whatever the store holds; a failed write shows
    // the old position, never a hoped-for one.
  }
  if (typeof ctx._render === 'function') ctx._render();
}

export const collectorSectionActions = {
  'sn-cap-auto': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    // Never flip a switch whose current position was not read.
    if (!readSettings(ctx.settings)) return;
    const current = !!(ctx.settings && ctx.settings.autoScrapeEnabled === true);
    await patchSettings(ctx, { autoScrapeEnabled: !current });
  },

  'sn-cap-freq': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    const value = target && target.dataset ? target.dataset.value : null;
    if (!FREQUENCIES.some((f) => f.value === value)) return;
    await patchSettings(ctx, { scrapingFrequency: value });
  },

  'sn-cap-hour': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    const hour = Number(target && target.value);
    if (!Number.isFinite(hour) || hour < 0 || hour > 23) return;
    await patchSettings(ctx, { autoScrapeHour: Math.floor(hour) });
  },

  'sn-cap-day': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    const value = target ? target.value : null;
    if (!DAYS_OF_WEEK.some((d) => d.value === value)) return;
    await patchSettings(ctx, { scrapingDayOfWeek: value });
  },

  'sn-cap-artist': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    const artistId = target && target.dataset ? target.dataset.key : null;
    if (!artistId) return;
    if (!readSettings(ctx.settings)) return;
    const current = readAutoScrapeFor(ctx.settings, artistId);
    try {
      const res = await setAutoScrapeFor(artistId, !current);
      if (res && res.success === false) throw new Error(res.error || 'Could not update');
      ctx.settings = await loadSettingsBundle();
    } catch (_e) {
      // see patchSettings
    }
    if (typeof ctx._render === 'function') ctx._render();
  },

  'sn-cap-exact': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!readSettings(ctx.settings)) return;
    const current = ctx.settings.scrapingPreferExact !== false;
    await patchSettings(ctx, { scrapingPreferExact: !current });
  },

  'sn-cap-drop': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!readSettings(ctx.settings)) return;
    const current = ctx.settings.scrapingAlertDrop !== false;
    await patchSettings(ctx, { scrapingAlertDrop: !current });
  },
};

registerRouteActions('settings', collectorSectionActions);
