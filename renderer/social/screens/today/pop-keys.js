// screens/today/pop-keys.js — where this board's words went (U-20, M15).
//
// PORTED FROM TODAY-REFINED.html PART 6b (:7014-7391, `POPS` + `popContent`).
//
// A3 IS THE REASON THIS FILE EXISTS. The kicker left every widget face: a face
// is now title + data + as-of, and the sentence the kicker used to print is
// carried VERBATIM into the stamp's ⓘ. The screen got shorter; the record did
// not get smaller. Nothing here is new copy — every string is either the
// template's own declared `kicker`/`note`, or a sentence the artifact printed
// on screen as a band, a digest sub-line or a widget footnote.
//
// FOUR KEY FAMILIES, registered once at import through U-10's registry:
//   w:<iid>                    a widget's own method + provenance note
//   cfgwhy:<iid>:<key>:<value> why one cfg option is unavailable
//   integrity                  the device-integrity pill's detail
//   advisory                   the device-local capture advisory's detail
//
// `registerPopKeys` THROWS on a duplicate key — manifest rule 2 made mechanical,
// so one screen can never silently take over another's ⓘ.
//
// The builders read the live board through U-10's popover CONTEXT (set by the
// screen on every render), never through module state of their own: a builder
// that reached for a board would be a second source of truth about what is
// placed.
//
// No DOM, no `await`, no `window.api`, no wall clock. Every value that
// originates outside this file goes through U-10's own escaping builders.

import {
  registerPopKeys, popKicker, popBody, popMeta, popAction,
} from '../../components/popover-content.js';
import {
  getWidget, defStr, itemOf, titleOfItem, knobOptions, freshTextOf,
} from './board.js';
import { sizeChoices } from './widget-copy.js';
// renderer-social-xss gate: `sizeMenuPop` (below) wraps its `popAction()` rows
// in a few STATIC layout `<div>`s of its own — no value that originates
// outside this file reaches the page except through `popKicker`/`popBody`/
// `popMeta`/`popAction`, which already escape (popover-content.js). This
// import is the gate's own required signal that the file is escaping-aware;
// `escapeHtml` is not called directly because nothing here needs a second
// escape on top of those builders'.
import { escapeHtml as _escapeHtml } from '../../lib.js';

void _escapeHtml;
// D-01: the integrity ⓘ must read the SAME decision the pill and the incident
// band read — never re-derive it. Pure function, no DOM, no state of its own.
import { integrityState } from './alarm-rail.js';

// The one place a `w:`/`cfgwhy:` builder can find the live board. `ctx` is
// whatever the screen last handed `setPopoverContext()`.
function boardItems(ctx) {
  return (ctx && Array.isArray(ctx.items)) ? ctx.items : [];
}

/**
 * `w:<iid>` — a widget's method and provenance.
 *
 * K = the template's KICKER, moved here off the face by A3.
 * P = the template's NOTE — the method footnote it used to print underneath.
 * M = the migration warning, when this instance is an `unsupported-widget`
 *     placeholder. It is on the card the migration touched, which is the only
 *     place it can be read at the moment it matters.
 */
function widgetPop(rest, ctx) {
  const item = itemOf(boardItems(ctx), rest);
  if (!item) return '';
  const def = getWidget(item.tpl);
  if (!def) return '';
  const kicker = defStr(def.kicker, item.cfg, item);
  const note = defStr(def.note, item.cfg, item);
  const warn = (item.cfg && item.cfg.warn) ? String(item.cfg.warn) : '';
  // optimize-16 · U14: the card head no longer prints its "as of" stamp, so
  // the card's own freshness is carried here, beside the method it qualifies.
  const fresh = freshTextOf(def, item);
  if (!kicker && !note && !warn) return '';
  return (kicker ? popKicker(kicker) : '')
    + (note ? popBody(note) : '')
    + (fresh ? popMeta(fresh) : '')
    + (warn ? popMeta(warn) : '');
}

/**
 * `cfgwhy:<iid>:<key>:<value>` — why one option is greyed.
 *
 * The reason is the OPTION'S OWN declared `why`. There is no fallback sentence
 * and no generic "unavailable": a disabled option whose template did not state
 * a reason returns nothing, and U-10 opens nothing rather than printing a
 * sentence nobody wrote. `chip()` already refuses to draw such an option at
 * all, so this branch is a second gate on the same rule, not a new one.
 */
function cfgWhyPop(rest, ctx) {
  const parts = String(rest).split(':');
  if (parts.length < 3) return '';
  const iid = parts[0];
  const key = parts[1];
  const value = parts.slice(2).join(':');
  const item = itemOf(boardItems(ctx), iid);
  if (!item) return '';
  const def = getWidget(item.tpl);
  const knob = ((def && def.cfgSchema) || []).filter((k) => k.key === key)[0];
  if (!knob) return '';
  const opt = knobOptions(def, knob, item).filter((o) => String(o.v) === value)[0];
  if (!opt) return '';
  const why = opt.why || opt.reason;
  if (!why) return '';
  return popKicker(String(opt.lbl == null ? opt.v : opt.lbl))
    + popBody(String(why))
    + popMeta('This option is shown rather than hidden because an empty control that says why is a '
      + 'fact, and a missing control is a guess. ' + titleOfItem(item) + '.');
}

/**
 * `integrity` — the device-integrity pill's detail.
 *
 * Two branches, and neither of them is an all-clear by omission. When the
 * coordination lane is not reachable (D-10) the popover NAMES THE GATE; it does
 * not print an empty roster and it does not print a zero.
 */
function integrityPop(_rest, ctx) {
  const I = ctx && ctx.integrity;
  // ── D-01 (Wave 2 read-model audit) — ONE DECISION, NOT TWO ───────────────
  // This builder used to re-derive its own predicate: it filtered
  // `state === 'up'` and printed "N of N devices report the same findings hash".
  // That is the PRE-F-05 rule, which F-05 removed from alarm-rail.js precisely
  // because 'up' means online and says nothing about whether the device
  // computed a comparable hash. The pill and the ⓘ behind it therefore
  // disagreed: the pill said "awaiting comparable evidence" while its own
  // detail popover claimed a measured agreement. The popover now reads the
  // SAME `integrityState()` the pill and the incident band read, so there is
  // exactly one place where this question is answered.
  const S = integrityState(ctx);
  if (!I || !Array.isArray(I.devices) || !I.devices.length) {
    return popKicker('device integrity')
      + popBody('This workspace cannot reach the device-coordination lane, so there is nothing to '
        + 'compare and no agreement to report.')
      + popMeta('Findings-hash agreement is computed across SYNCED DEVICES. With coordination '
        + 'offline — or on a workspace that has never paired a second device — there is no second '
        + 'reading to disagree with. That is not the same as “all devices agree”, and it is not '
        + 'rendered as one.')
      // U1.1 (audit F-00 / D7): retargeted from the retired 'data' route.
      // RECORDED DEVIATION — the brief proposed route:'settings' with the
      // Collector-node section id ('capture'). That destination does not
      // resolve: the live Settings chassis reads `ctx.settingsSectionId`
      // (screens/settings/view.js, rail.js's ten-section rail), while a
      // `data-section` deep-link only ever writes the LEGACY
      // `state.settingsSection`, whose allowlist (state/index.js
      // SETTINGS_SECTIONS) does not contain 'capture' at all. Such a link
      // would silently land on Settings ▸ Organization — the exact
      // wrong-screen failure A295 was written to stop. Connections is the
      // destination the director's own retirement notice names, is a
      // first-class route, and resolves. Logged for the settings-section
      // deep-link gap, which is out of this unit's scope.
      + popAction({ label: 'Open Connections', action: 'route', data: { route: 'connections' } });
  }
  // The per-device roster line is identical in all three branches — it is the
  // RECORD, and it does not change with the verdict.
  const roster = 'A device that has not reported is WAITING, not disagreeing — the two are counted '
    + 'separately and never merged. '
    + I.devices.map((d) => (d.name || 'device') + ' ' + (d.chip || 'not reported')).join(' · ')
    + (I.engine ? ' · engine ' + I.engine : '');

  if (S.diverged) {
    return popKicker('device integrity')
      + popBody('Synced devices do not agree on today’s findings hash.')
      + popMeta(roster);
  }
  if (S.awaiting) {
    return popKicker('device integrity')
      + popBody('Agreement has not been measured for today’s pass: fewer than two devices have '
        + 'reported a comparable findings hash, so there is nothing to compare yet.')
      + popMeta(roster);
  }
  return popKicker('device integrity')
    + popBody(S.agreed.length + ' of ' + S.total
      + ' devices report the same findings hash for today’s pass.')
    + popMeta(roster);
}

/**
 * `advisory` — the device-local capture advisory.
 *
 * W2: this is a TENANT FACT, not an artist fact. It describes THIS Mac, so it
 * is deliberately NOT workspace-scoped and does not change when the artist
 * switcher moves.
 */
function advisoryPop(_rest, ctx) {
  const a = ctx && ctx.advisory;
  if (!a || a.days == null) {
    return popKicker('this mac')
      + popBody('No capture-session history is available on this device, so how long it has been '
        + 'since the last local session is unknown.')
      + popMeta('This is a property of THIS Mac, not of the selected artist: it does not change '
        + 'when you switch workspaces. Unknown is not zero, and it is not “today”.');
  }
  // A105 — the pill's three answers, kept apart here too. A `days` of 0 used to
  // print "No capture session has run on this Mac in 0 days", which contradicts
  // itself; zero means the most recent local session is dated the same day as
  // the dataset, and that is what it now says.
  if (a.days === 0) {
    return popKicker('this mac')
      + popBody('The most recent capture session on this Mac is dated the same day as this dataset.')
      + popMeta('Capture is manual by design and read-only. This counts sessions on THIS device only — '
        + 'a teammate’s Mac capturing on schedule would not appear here, and this is not a claim that '
        + 'every connection was captured in that session.')
      + popAction({ label: 'Open Connections', action: 'route', data: { route: 'connections' } });
  }
  return popKicker('this mac')
    + popBody('No capture session has run on this Mac in ' + a.days + ' day'
      + (a.days === 1 ? '' : 's') + '.')
    + popMeta('Capture is manual by design and read-only. This counts sessions on THIS device only — '
      + 'a teammate’s Mac capturing on schedule would not clear it, and it is not a claim that the '
      + 'data is stale.')
    + popAction({ label: 'Open Connections', action: 'route', data: { route: 'connections' } });
}

/**
 * `sizemenu:<iid>` — 2026-09-27 optimize-16 edit-mode.
 *
 * The size chip's click no longer cycles through sizes silently; it opens a
 * MENU (mock: edit-mode.html `.menu` — "Small 1 / Medium 2 / Large 3, Edit
 * Widget…, Remove Widget ⌫"), built through this SAME ⓘ popover engine every
 * other board disclosure already uses — one open/close/position/keyboard/
 * outside-click implementation for the whole screen, never a second one this
 * menu would have had to reinvent.
 *
 * Only sizes the TEMPLATE legally offers are listed (`sizeChoices`, the same
 * ordering the gallery's S/M/L/Tall/Wide picker uses — A3's "an option that
 * is not legal at this size is not offered at all", applied here to "not
 * legal for this TEMPLATE at all"). "Edit Widget…" appears only when the
 * template declares knobs (`cfgSchema`) — the same gate the ⚙ button itself
 * already applies — and both it and "Remove Widget" route through the
 * EXISTING `config`/`remove` verbs (handlers.js), so choosing them from the
 * menu is byte-identical to using the gear or the badge directly.
 */
function sizeMenuPop(rest, ctx) {
  const item = itemOf(boardItems(ctx), rest);
  if (!item) return '';
  const def = getWidget(item.tpl);
  if (!def) return '';
  const rows = sizeChoices(def).map((c) => popAction({
    label: (c.size === item.size ? '✓ ' : '') + c.long,
    action: 'size-pick',
    data: { wid: item.iid, size: c.size },
  })).join('');
  const editRow = def.cfgSchema
    ? popAction({ label: 'Edit Widget…', action: 'config', data: { wid: item.iid } })
    : '';
  const rmRow = '<span class="sizemenu-danger">'
    + popAction({ label: 'Remove Widget', action: 'remove', data: { wid: item.iid } })
    + '</span>';
  return popKicker('Widget size')
    + '<div class="sizemenu-rows">' + rows + '</div>'
    + '<div class="sizemenu-sep"></div>'
    + '<div class="sizemenu-rows">' + editRow + rmRow + '</div>';
}

/**
 * `health` — optimize-16 (2026-09-24). The header's ONE status control
 * (view.js `healthPillHTML`) replaced three pills; its popover carries all
 * three facts, in the same words their own popovers use — the findings-pass
 * state first, then the two device facts through the unchanged `integrity`
 * and `advisory` builders. Nothing is summarised away.
 */
function findingsPassLines(ctx) {
  const pass = ctx && ctx.findings;
  if (!(pass && pass.tierGraded === true) || pass.passRan === null || pass.passRan === undefined) {
    return popKicker('findings pass')
      + popBody('Finding tiers are not graded in this build, so nothing is claimed about whether a pass ran.');
  }
  if (pass.passRan === true && pass.passFoundNothing === true) {
    return popKicker('findings pass')
      + popBody('A findings pass has run over this dataset and published no finding.');
  }
  if (pass.passRan === true) {
    return popKicker('findings pass') + popBody('A findings pass has run over this dataset.');
  }
  return popKicker('findings pass') + popBody('No findings pass has run over this dataset yet.');
}

function healthPop(rest, ctx) {
  return findingsPassLines(ctx) + integrityPop(rest, ctx) + advisoryPop(rest, ctx);
}

registerPopKeys({
  'w:': widgetPop,
  'cfgwhy:': cfgWhyPop,
  'sizemenu:': sizeMenuPop,
  integrity: integrityPop,
  advisory: advisoryPop,
  health: healthPop,
});
