// screens/today/widgets/saved-answer.js — 2026-09-27 optimize-16 widgets-7.
//
// SAVED ANSWER — the 5th of the 7 owner-approved kinds. Absorbs explore-pin
// and saved-investigations for the Today board: an Ask pin
// (screens/explore/ask-pins.js answerPinsFor), re-run against the current
// captures, with a "numbers changed since pinned" line when the re-run
// disagrees with the figures the pin kept (ask-sheet-model.js pinDiff — the
// §5.6 rule). No new IPC: the re-run goes through the SAME family-loader map
// (screens/explore/rerun.js) explore-pin.js already used, at artist scope
// (an Ask pin carries no personaId field, so the re-run cannot be scoped
// narrower than the record itself is — stated in the ⓘ, never silently
// assumed).
//   S  the pinned figure, or "moved" when the re-run disagrees
//   M  + the answer sentence
//   L  + up to 5 other pinned questions, each with its own figure
import { registerWidget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { exact, signed } from '../../../adapters/_shared/format.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { answerPinsFor } from '../../explore/ask-pins.js';
import { pinDiff } from '../../explore/ask-sheet-model.js';
import { rerunInvestigation } from '../../explore/rerun.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

// Module cache, same shape/reason as explore-pin.js: the five sync template
// members never see load()'s resolved value, so load() writes here.
let CACHE = { wsId: null, pins: [], answers: new Map() };
function _resetFor(wsId) { CACHE = { wsId, pins: [], answers: new Map() }; }
function pinsNow() {
  return CACHE.wsId === (activeWorkspaceId() || null) ? CACHE.pins : [];
}
function answerOf(id) {
  return CACHE.wsId === (activeWorkspaceId() || null) ? (CACHE.answers.get(id) || null) : null;
}
function pickPin(cfg) {
  const list = pinsNow();
  if (!list.length) return null;
  const want = cfg && cfg.pin != null ? String(cfg.pin) : null;
  if (want) {
    const hit = list.find((p) => p.id === want);
    if (hit) return hit;
  }
  return list[0];
}

registerWidget('saved-answer', {
  multi: true,
  title: 'Saved answer',
  tray: 'Saved answer',
  cat: 'Actions',
  desc: 'An Ask pin, re-run against the current captures, with a note when the numbers moved.',
  kicker(cfg) {
    const p = pickPin(cfg);
    return p ? p.q : (pinsNow().length ? 'pick a saved question' : 'no Ask pin yet');
  },
  note(cfg) {
    const list = pinsNow();
    if (!list.length) {
      return 'A saved answer re-runs an Ask pin against the current captures. Nothing is pinned in '
        + ws() + ' yet — pin an answer from Ask.';
    }
    const p = pickPin(cfg);
    if (!p) return 'No pin is selected. Pick one in Edit widget.';
    const now = answerOf(p.id);
    const moved = now ? pinDiff(p, now) : null;
    return 'Pinned ' + fmtDay(p.pinnedAt) + (p.asOf ? ' · figures as of ' + fmtDay(p.asOf) : '') + '. '
      + '“' + p.q + '” re-runs against the current captures every time this card reads, and prints '
      + '“numbers changed since pinned” rather than the new figure under the old pin when the two '
      + 'disagree. This re-run is scoped to the whole artist: an Ask pin does not keep a persona, so '
      + 'it cannot be re-run narrower than that. '
      + (moved || 'The re-run agrees with the figures this pin was pinned with.');
  },
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',

  cfgDefault() {
    const list = pinsNow();
    return { pin: list.length ? list[0].id : null };
  },
  cfgSchema: [
    {
      key: 'pin',
      label: 'Saved question',
      kind: 'choice',
      options() {
        const list = pinsNow();
        if (!list.length) {
          return [{
            v: null, lbl: 'No Ask pin yet', disabled: true,
            reason: 'nothing is pinned in this workspace yet — pin an answer from Ask, then choose it here',
          }];
        }
        return list.map((p) => ({ v: p.id, lbl: p.q }));
      },
    },
  ],

  async load(cfg, api) {
    const wsId = (api && (api.accountId || api.workspaceId)) || null;
    if (CACHE.wsId !== wsId) _resetFor(wsId);
    const pins = answerPinsFor(wsId);
    CACHE.pins = pins;
    const id = cfg && cfg.pin;
    const rec = id ? pins.find((p) => p.id === id) : pins[0];
    if (!rec) return { count: pins.length, id: null };
    const ans = await rerunInvestigation(wsId, { family: rec.family, params: rec.params, personaId: null })
      .catch(() => null);
    if (ans) CACHE.answers.set(rec.id, ans);
    return { count: pins.length, id: rec.id };
  },

  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const list = pinsNow();
    if (!list.length) {
      return emptyHTML(size, ws(), 'Nothing is pinned yet — pin an answer from Ask.');
    }
    const p = pickPin(cfg);
    if (!p) return emptyHTML(size, ws(), 'No pin is selected. Pick one in Edit widget.');
    const now = answerOf(p.id);
    const moved = now ? pinDiff(p, now) : null;
    const win = ws() + ' · pinned ' + fmtDay(p.pinnedAt);
    const hero = p.fig != null ? String(p.fig) : (now && now.kind === 'value'
      ? (now.signed ? signed(now.val) : exact(now.val)) : 'No figure');
    const unit = p.unit || (now && now.unit) || '';
    const sup = moved || p.sentence || p.q;
    if (size === '1x1') return bodyHTML({ size, win, hero, heroUnit: unit, sup });
    let list2 = null;
    if (size === '2x2') {
      const others = list.filter((x) => x.id !== p.id).slice(0, 5);
      list2 = others.length
        ? others.map((x) => ({ label: x.q, value: x.fig != null ? String(x.fig) + (x.unit ? ' ' + x.unit : '') : 'no figure' }))
        : [{ label: 'No other Ask pins yet', value: '' }];
    }
    return bodyHTML({ size, win, hero, heroUnit: unit, sup, list: list2 });
  },
});
