'use strict';

// tests/r19-kit-field.test.js — K8, the text field, the toggle, the slider and
// the tick row (1.9 Plan B, Task 9), and the Liveliness control built on the
// slider (components/kit/liveliness.js).
//
// Four controls in one module, so the state names carry the control's name
// (ruling R52). Every control is real markup: a <label for> and an
// <input type="text">; a <button role="switch" aria-checked>; an
// <input type="range"> with a visible label; an <input type="checkbox"> inside
// its <label>. A hint or an error is text tied by aria-describedby, and an
// error is words plus a glyph, never colour alone.
//
// The Liveliness control is the motion setting shown as one slider with five
// labelled stops. The three places that drew the motion setting (the
// Customizer, Settings › Appearance and the appearance panel) all draw it, and
// nothing else, so the old option lists are gone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const KIT = path.join(SOCIAL, 'components', 'kit');
const STYLES = path.join(SOCIAL, 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const partial = () => strip(fs.readFileSync(path.join(STYLES, '13-kit-field.css'), 'utf8'));

// Every rule of a stylesheet as { sel, body } (at-rule bodies flattened).
function rules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({ sel: m[1].replace(/\s+/g, ' ').trim(), body: m[2] });
  return out;
}

let mod;
let live;
test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'field.js')).href);
  live = await import(pathToFileURL(path.join(KIT, 'liveliness.js')).href);
});

const openTag = (html, re) => (html.match(re) || [])[0] || '';

// ── the three standard kit tests ────────────────────────────────────────────
test('field: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('field: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-field.css'), []));
test('field: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/field.js'), []));
test('liveliness: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/liveliness.js'), []));

// ── states and specimens ────────────────────────────────────────────────────
const MIN_STATES = [
  'field-rest', 'field-focus', 'field-filled', 'field-error', 'field-off',
  'toggle-off', 'toggle-on', 'toggle-focus', 'toggle-disabled',
  'slider-rest', 'slider-focus', 'slider-at-stop',
  'tick-rest', 'tick-checked', 'tick-focus',
];

test('the states carry their control name (R52) and include the decided minimum, frozen', () => {
  for (const s of MIN_STATES) assert.ok(mod.STATES.includes(s), s);
  for (const s of mod.STATES) assert.match(s, /^(field|toggle|slider|tick)-[a-z-]+$/, s);
  assert.equal(new Set(mod.STATES).size, mod.STATES.length, 'no state twice');
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(Object.isFrozen(s));
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state} label is sentence case`);
  }
});

test('every control also shows hover, and pressed where it has a pressed look', () => {
  for (const s of ['field-hover', 'toggle-hover', 'toggle-pressed', 'slider-hover', 'slider-pressed', 'tick-hover', 'tick-pressed']) {
    assert.ok(mod.STATES.includes(s), s);
  }
});

test('the specimens look different: hover, pressed and focus force their class on the control', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  for (const [state, cls] of [
    ['field-hover', 'is-hover'], ['field-focus', 'is-focus'],
    ['toggle-hover', 'is-hover'], ['toggle-pressed', 'is-pressed'], ['toggle-focus', 'is-focus'],
    ['slider-hover', 'is-hover'], ['slider-pressed', 'is-pressed'], ['slider-focus', 'is-focus'],
    ['tick-hover', 'is-hover'], ['tick-pressed', 'is-pressed'], ['tick-focus', 'is-focus'],
  ]) {
    assert.match(by[state], new RegExp(`class="[^"]*\\b${cls}\\b`), `${state} forces ${cls}`);
  }
  for (const rest of ['field-rest', 'toggle-off', 'slider-rest', 'tick-rest']) {
    assert.doesNotMatch(by[rest], /is-(hover|pressed|focus)/, `${rest} is not forced`);
  }
  assert.match(by['field-filled'], /value="[^"]+"/);
  assert.match(by['field-error'], /aria-invalid="true"/);
  assert.match(by['field-off'], /\sdisabled[\s>]/);
  assert.match(by['toggle-on'], /aria-checked="true"/);
  assert.match(by['toggle-off'], /aria-checked="false"/);
  assert.match(by['toggle-disabled'], /\sdisabled[\s>]/);
  assert.match(by['tick-checked'], /\schecked[\s>]/);
  assert.doesNotMatch(by['tick-rest'], /\schecked[\s>]/);
});

test('the slider-at-stop specimen shows the five Liveliness stops', () => {
  const html = mod.SPECIMENS.find((s) => s.state === 'slider-at-stop').html;
  const ticks = html.match(/<li class="kit-slider__tick[^"]*"[^>]*>([^<]+)<\/li>/g) || [];
  assert.deepEqual(ticks.map((t) => t.replace(/<[^>]+>/g, '')), live.LIVELINESS_STOPS.map((s) => s.label));
  assert.match(html, /aria-valuetext="[^"]+"/);
});

test('the kit page lists the item as K8, after K3 and before K16', async () => {
  const kit = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  const entry = kit.KIT.find((e) => e.id === 'field');
  assert.ok(entry, 'field is in KIT');
  assert.equal(entry.k, 8);
  assert.equal(entry.title, 'Field, toggle, slider and tick row');
  assert.equal(entry.module.slider, mod.slider);
  assert.deepEqual(kit.KIT.map((e) => e.k), [...kit.KIT.map((e) => e.k)].sort((a, b) => a - b), 'KIT stays in K order');
  for (const name of ['textField', 'toggle', 'tickRow', 'slider', 'livelinessControl', 'LIVELINESS_STOPS', 'stopIndexFor', 'motionIdAt']) {
    assert.ok(name in kit, `the barrel re-exports ${name}`);
  }
  assert.equal(kit.livelinessControl, live.livelinessControl);
});

// ── textField ───────────────────────────────────────────────────────────────
test('textField: a visible <label for> and a real text input, values escaped', () => {
  const html = mod.textField({ id: 'cap-name', label: 'Name <b>', value: 'A "b"', placeholder: 'e.g. Juniper', action: 'rename' });
  assert.match(html, /<label class="kit-field__label" for="cap-name">Name &lt;b&gt;<\/label>/);
  const input = openTag(html, /<input [^>]*>/);
  assert.match(input, /type="text"/);
  assert.match(input, /id="cap-name"/);
  assert.match(input, /value="A &quot;b&quot;"/);
  assert.match(input, /placeholder="e\.g\. Juniper"/);
  assert.match(input, /data-action="rename"/);
  assert.doesNotMatch(input, /aria-invalid|aria-describedby/);
});

test('textField: id and label are required', () => {
  assert.throws(() => mod.textField({ label: 'Name' }), /id/);
  assert.throws(() => mod.textField({ id: 'x' }), /label/);
});

test('textField: a hint is text tied by aria-describedby', () => {
  const html = mod.textField({ id: 'f', label: 'Name', hint: 'As it shows on Spotify' });
  assert.match(openTag(html, /<input [^>]*>/), /aria-describedby="f-hint"/);
  assert.match(html, /id="f-hint"[^>]*>As it shows on Spotify</);
});

test('textField: an error is words and a glyph in the red ink, with aria-invalid and aria-describedby', () => {
  const html = mod.textField({ id: 'f', label: 'Name', hint: 'A hint', error: 'Name is empty' });
  const input = openTag(html, /<input [^>]*>/);
  assert.match(input, /aria-invalid="true"/);
  assert.match(input, /aria-describedby="f-hint f-error"/);
  const err = (html.match(/<p class="kit-field__error" id="f-error">[\s\S]*?<\/p>/) || [])[0];
  assert.ok(err, 'the error paragraph');
  assert.match(err, /<svg [^>]*aria-hidden="true"/, 'a glyph');
  assert.match(err, /Name is empty/, 'the words');
  const css = partial();
  assert.ok(rules(css).some((r) => r.sel.includes('kit-field__error') && /color:\s*var\(--bad-ink\)/.test(r.body)), 'the red ink');
});

test('textField: disabled sets disabled and drops data-action', () => {
  const input = openTag(mod.textField({ id: 'f', label: 'Name', action: 'rename', disabled: true }), /<input [^>]*>/);
  assert.match(input, /\sdisabled/);
  assert.doesNotMatch(input, /data-action/);
});

// ── toggle ──────────────────────────────────────────────────────────────────
test('toggle: a button with role switch and aria-checked; the label is visible text', () => {
  const html = mod.toggle({ on: true, label: 'Colour-blind safe charts', action: 'cz-cvd', dataAttrs: { value: 'default' } });
  const btn = openTag(html, /<button [^>]*>/);
  assert.match(btn, /type="button"/);
  assert.match(btn, /role="switch"/);
  assert.match(btn, /aria-checked="true"/);
  assert.match(btn, /data-action="cz-cvd"/);
  assert.match(btn, /data-value="default"/);
  assert.doesNotMatch(btn, /aria-label/);
  assert.match(html, /<span class="kit-toggle__label">Colour-blind safe charts<\/span>/);
  assert.match(html, /kit-toggle__thumb/);
  assert.match(mod.toggle({ on: false, label: 'X' }), /aria-checked="false"/);
});

test('toggle: throws without a label', () => {
  assert.throws(() => mod.toggle({ on: true }), /label/);
  assert.throws(() => mod.toggle({ label: '   ' }), /label/);
});

test('toggle: labelHidden makes the label the aria-label and draws no text', () => {
  const html = mod.toggle({ on: false, label: 'Sync <now>', labelHidden: true });
  assert.match(openTag(html, /<button [^>]*>/), /aria-label="Sync &lt;now&gt;"/);
  assert.doesNotMatch(html, /kit-toggle__label/);
});

test('toggle: disabled sets disabled and drops data-action', () => {
  const btn = openTag(mod.toggle({ on: true, label: 'X', action: 'a', disabled: true }), /<button [^>]*>/);
  assert.match(btn, /\sdisabled/);
  assert.doesNotMatch(btn, /data-action/);
});

// ── tickRow ─────────────────────────────────────────────────────────────────
test('tickRow: a real checkbox inside its label; the hint tied by aria-describedby', () => {
  const html = mod.tickRow({ id: 'sp', checked: true, label: 'Spotify', action: 'pick-source', hint: 'All time', dataAttrs: { source: 'spotify' } });
  assert.match(html, /^<label class="kit-tick[^"]*"/);
  const input = openTag(html, /<input [^>]*>/);
  assert.match(input, /type="checkbox"/);
  assert.match(input, /\schecked/);
  assert.match(input, /data-action="pick-source"/);
  assert.match(input, /data-source="spotify"/);
  assert.match(input, /aria-describedby="sp-hint"/);
  assert.match(html, /id="sp-hint"[^>]*>All time</);
  assert.match(html, /<span class="kit-tick__text">Spotify<\/span>/);
  assert.doesNotMatch(openTag(mod.tickRow({ label: 'Spotify' }), /<input [^>]*>/), /\schecked|aria-describedby/);
});

test('tickRow: throws without a label; a hint needs an id', () => {
  assert.throws(() => mod.tickRow({}), /label/);
  assert.throws(() => mod.tickRow({ label: 'A', hint: 'b' }), /id/);
});

// ── slider ──────────────────────────────────────────────────────────────────
test('slider: a native range with a visible label, and the fill as a fraction', () => {
  const html = mod.slider({ id: 'gl', label: 'Glass', action: 'set-glass', min: 0, max: 100, step: 5, value: 25 });
  assert.match(html, /<label class="kit-slider__label" for="gl">Glass<\/label>/);
  const input = openTag(html, /<input [^>]*>/);
  for (const re of [/type="range"/, /id="gl"/, /min="0"/, /max="100"/, /step="5"/, /value="25"/, /data-action="set-glass"/]) assert.match(input, re);
  assert.match(html, /style="--val: 0\.25;?"/);
  assert.throws(() => mod.slider({ label: 'x' }), /id/);
  assert.throws(() => mod.slider({ id: 'x' }), /label/);
});

test('slider with stops: min 0, max n-1, step 1, one labelled tick per stop, aria-valuetext', () => {
  const stops = live.LIVELINESS_STOPS.map((s) => ({ label: s.label }));
  const html = mod.slider({ id: 'lv', label: 'Liveliness', action: 'set-liveliness', stops, value: 3 });
  const input = openTag(html, /<input [^>]*>/);
  for (const re of [/min="0"/, /max="4"/, /step="1"/, /value="3"/]) assert.match(input, re);
  assert.match(input, /aria-valuetext="Standard"/);
  const ticks = html.match(/<li class="kit-slider__tick[^"]*"[^>]*>[^<]*<\/li>/g) || [];
  assert.equal(ticks.length, 5);
  assert.match(ticks[3], /is-at/);
  assert.equal(ticks.filter((t) => t.includes('is-at')).length, 1);
  assert.match(html, /--val: 0\.75/);
});

test('slider: a value outside the range is clamped', () => {
  const stops = [{ label: 'A' }, { label: 'B' }];
  assert.match(openTag(mod.slider({ id: 's', label: 'S', stops, value: 9 }), /<input [^>]*>/), /value="1"[^>]*aria-valuetext="B"|aria-valuetext="B"[^>]*value="1"|value="1"/);
});

// ── the Liveliness control ──────────────────────────────────────────────────
test('livelinessControl is the slider with the five stops and the set-liveliness action', () => {
  const html = live.livelinessControl('standard');
  const input = openTag(html, /<input [^>]*>/);
  assert.match(input, /type="range"/);
  assert.match(input, /data-action="set-liveliness"/);
  assert.match(input, /aria-valuetext="Standard"/);
  assert.match(input, /value="3"/);
  assert.match(html, />Liveliness</);
  assert.equal((html.match(/<li class="kit-slider__tick/g) || []).length, 5);
});

test('a stored calm shows as Calm; an unknown value lands on Standard', () => {
  assert.match(live.livelinessControl('calm'), /aria-valuetext="Calm"/);
  assert.match(live.livelinessControl('reduced'), /aria-valuetext="Fades only"/);
  assert.match(live.livelinessControl('bogus'), /aria-valuetext="Standard"/);
});

test('livelinessControl takes an id per surface, so two on one screen never share one', () => {
  assert.match(live.livelinessControl('calm', { id: 'cz-liveliness' }), /<input [^>]*id="cz-liveliness"/);
  assert.notEqual(live.livelinessControl('calm', { id: 'a' }), live.livelinessControl('calm', { id: 'b' }));
});

// ── the partial ─────────────────────────────────────────────────────────────
test('the toggle thumb is the only element in this partial using --spring-press', () => {
  const using = rules(partial()).filter((r) => r.body.includes('--spring-press'));
  assert.ok(using.length >= 1, 'the thumb springs');
  for (const r of using) {
    for (const sel of r.sel.split(',')) assert.match(sel.trim(), /\.kit-toggle__thumb\s*$/, `only the thumb springs: ${sel}`);
  }
});

test('sizes: field and slider rows are --ctl-h; the toggle and the tick box sit on --ctl-h-sm', () => {
  const rs = rules(partial());
  const body = (sel) => (rs.find((r) => r.sel === sel) || {}).body || '';
  assert.match(body('.kit-field__input'), /height:\s*var\(--ctl-h\)/);
  assert.match(body('.kit-slider__input'), /height:\s*var\(--ctl-h\)/);
  assert.match(body('.kit-toggle__track'), /height:\s*var\(--ctl-h-sm\)/);
  assert.match(body('.kit-tick'), /min-height:\s*var\(--ctl-h-sm\)/);
});

// ── the three motion UIs draw the Liveliness control and nothing else ───────
function installEnv() {
  const mem = {};
  const vars = {};
  const root = {
    dataset: { mode: 'light' },
    style: { setProperty(k, v) { vars[k] = v; }, removeProperty(k) { delete vars[k]; }, getPropertyValue(k) { return vars[k] || ''; } },
    getAttribute: () => null, setAttribute() {}, removeAttribute() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  };
  const prev = {};
  const set = (k, v) => { prev[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('localStorage', { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } });
  set('document', { documentElement: root, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: null, getElementById: () => null });
  set('innerWidth', 1440);
  set('innerHeight', 900);
  set('window', { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) });
  return { mem, restore() { for (const [k, d] of Object.entries(prev)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } } };
}

const sliderInputs = (html) => (html.match(/<input [^>]*type="range"[^>]*>/g) || []);

test('all three motion UIs draw livelinessControl and no other motion control', async () => {
  const env = installEnv();
  try {
    env.mem.sa_profile = JSON.stringify({ motionId: 'calm' });
    const cz = await import(pathToFileURL(path.join(SOCIAL, 'overlays', 'customizer.js')).href);
    const st = await import(pathToFileURL(path.join(SOCIAL, 'screens', 'settings', 'sections', 'appearance.js')).href);
    const ap = await import(pathToFileURL(path.join(SOCIAL, 'components', 'appearance-panel.js')).href);
    const surfaces = {
      customizer: cz.renderCustomizerSheet({ dirty: false, zoom: 1 }),
      settings: st.renderAppearanceSection(null, { settingsDisc: { 'ap-more': true } }),
      panel: ap.renderAppearancePanel(),
    };
    for (const [name, html] of Object.entries(surfaces)) {
      const live1 = sliderInputs(html).filter((i) => i.includes('data-action="set-liveliness"'));
      assert.equal(live1.length, 1, `${name} draws one Liveliness slider`);
      assert.match(live1[0], /aria-valuetext="Calm"/, `${name}: a stored calm shows as Calm`);
      assert.doesNotMatch(html, /data-action="ap-motion-profile"|data-key="motion"/, `${name} draws no other motion control`);
      assert.doesNotMatch(html, />Full</, `${name}: calm no longer shows as Full`);
    }
  } finally { env.restore(); }
});

// Checks the three motion UIs and the appearance model only. The legacy
// screens/settings/appearance.js (an unreachable body) still holds
// MOTION_PROFILE_DEFS and profile-set-motion; it is out of this task's reach
// (dispatch decision 2) and Plan D retires it.
test('the three motion UIs and the appearance model hold no old motion option list', () => {
  const files = ['overlays/customizer.js', 'screens/settings/sections/appearance.js', 'components/appearance-panel.js', 'components/appearance-model.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(SOCIAL, f), 'utf8');
    assert.doesNotMatch(src, /MOTION_CHOICES/, `${f}: MOTION_CHOICES`);
    assert.doesNotMatch(src, /ap-motion-profile/, `${f}: ap-motion-profile`);
    assert.doesNotMatch(src, /\['calm', 'Calm'\]|value: 'calm', label: 'Calm'|label: 'Full'/, `${f}: an old option list`);
  }
});

// ── fix round 1 ─────────────────────────────────────────────────────────────
const bodyOf = (sel) => (rules(partial()).find((r) => r.sel.trim() === sel) || {}).body || '';

test('R62: the tick is round, on --space-4, with a --focus-w ring in --rule-strong and --inv-text ink', () => {
  const box = bodyOf('.kit-tick__box');
  assert.match(box, /border-radius:\s*var\(--r-pill\)/);
  assert.match(box, /width:\s*var\(--space-4\)/);
  assert.match(box, /height:\s*var\(--space-4\)/);
  assert.match(box, /box-shadow:\s*inset 0 0 0 var\(--focus-w\) var\(--rule-strong\)/);
  assert.match(box, /color:\s*var\(--inv-text\)/);
  assert.match(box, /transition:[^;]*background-color var\(--dur\) var\(--ease-standard\)/);
  assert.match(box, /box-shadow var\(--dur\) var\(--ease-standard\)/);
  assert.doesNotMatch(box, /--r-cell|1\.5px/);
});

test('R62: the checked tick is a solid --good fill with no ring, never an accent token', () => {
  const checked = rules(partial()).filter((r) => /:checked/.test(r.sel) && /kit-tick__box\s*$/.test(r.sel.trim()));
  assert.ok(checked.length >= 1, 'a checked rule exists');
  const plain = checked.find((r) => r.sel.trim() === '.kit-tick__input:checked + .kit-tick__box');
  assert.ok(plain, 'the plain checked rule');
  assert.match(plain.body, /background:\s*var\(--good\)/);
  assert.match(plain.body, /box-shadow:\s*none/);
  for (const r of checked) assert.doesNotMatch(r.body, /--accent/, `no accent on a checked tick: ${r.sel.trim()}`);
  assert.doesNotMatch(bodyOf('.kit-tick__box'), /--accent/);
  assert.doesNotMatch(partial().match(/\.kit-tick__text\s*\{[^}]*\}/)[0], /line-through/, 'the label is never struck');
});

test('B4: the check is drawn, not drawn in, on Fades only, Instant and under Reduce Motion', () => {
  const css = partial();
  const motionOff = css.match(/([^{}]+)\{\s*transition:\s*none;\s*\}/g) || [];
  const offFor = (re) => motionOff.some((r) => re.test(r) && /\.kit-tick__glyph/.test(r));
  assert.ok(offFor(/html\[data-motion="reduced"\]/), 'reduced');
  assert.ok(offFor(/html\[data-motion="instant"\]/), 'instant');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kit-tick__glyph\s*\{\s*transition:\s*none;/, 'Reduce Motion');
  // and checked means fully drawn: offset 0, whatever the motion setting
  assert.match(bodyOf('.kit-tick__input:checked + .kit-tick__box .kit-tick__glyph'), /stroke-dashoffset:\s*0;/);
});

test('A1 M4: a free slider\'s readout is printed through the format kernel', () => {
  assert.match(mod.slider({ id: 'big', label: 'Plays', min: 0, max: 5000, value: 1204 }), /<output class="kit-slider__out" for="big">1,204<\/output>/);
  assert.match(mod.slider({ id: 'neg', label: 'Shift', min: -10, max: 10, value: -3 }), /<output class="kit-slider__out" for="neg">\u22123<\/output>/);
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'kit', 'live.js'), 'utf8');
  assert.match(src, /out\.textContent = fmtCount\(v\);/, 'the live row\'s readout too');
});

test('B5: the knob size is an alias of an existing token, not a raw length', () => {
  assert.match(bodyOf('.kit-slider'), /--kit-knob:\s*var\(--space-4\)/);
});

test('B1: slider labelHidden keeps a real label for the input, hidden with .kit-vh; the readout stays', () => {
  const html = mod.slider({ id: 'lv', label: 'Liveliness', stops: [{ label: 'A' }, { label: 'B' }], value: 1, labelHidden: true });
  assert.match(html, /<label class="kit-slider__label kit-vh" for="lv">Liveliness<\/label>/);
  assert.match(html, /<output class="kit-slider__out" for="lv">B<\/output>/);
  assert.doesNotMatch(mod.slider({ id: 'lv', label: 'L' }), /kit-vh/);
  assert.match(live.livelinessControl('calm', { id: 'x', labelHidden: true }), /kit-slider__label kit-vh/);
  assert.doesNotMatch(live.livelinessControl('calm', { id: 'x' }), /kit-vh/);
  // the kit specimen keeps its visible label
  const spec = mod.SPECIMENS.find((x) => x.state === 'slider-at-stop').html;
  assert.match(spec, /<label class="kit-slider__label" for=/);
});

// Visible words in a chunk of HTML: drop .kit-vh elements and tags.
const visibleText = (html) => html
  .replace(/<(\w+)[^>]*class="[^"]*\bkit-vh\b[^"]*"[^>]*>[\s\S]*?<\/\1>/g, ' ')
  .replace(/<[^>]+>/g, ' ');

test('B1: each Liveliness row says "Liveliness" once, and no row there says "Motion"', async () => {
  const env = installEnv();
  try {
    env.mem.sa_profile = JSON.stringify({ motionId: 'calm' });
    const cz = await import(pathToFileURL(path.join(SOCIAL, 'overlays', 'customizer.js')).href);
    const st = await import(pathToFileURL(path.join(SOCIAL, 'screens', 'settings', 'sections', 'appearance.js')).href);
    const ap = await import(pathToFileURL(path.join(SOCIAL, 'components', 'appearance-panel.js')).href);
    const surfaces = {
      customizer: cz.renderCustomizerSheet({ dirty: false, zoom: 1 }),
      settings: st.renderAppearanceSection(null, { settingsDisc: { 'ap-more': true } }),
      panel: ap.renderAppearancePanel(),
    };
    for (const [name, html] of Object.entries(surfaces)) {
      // the row: from the word before the slider to the end of its ticks
      const end = html.indexOf('</ol>', html.indexOf('data-action="set-liveliness"'));
      const start = html.lastIndexOf('Liveliness', html.indexOf('kit-slider"') > -1 ? html.indexOf('<div class="kit-slider') : end);
      const rowStart = html.lastIndexOf('>', start);
      const chunk = html.slice(Math.max(0, rowStart - 400), end);
      const words = visibleText(chunk).match(/\bLiveliness\b/g) || [];
      assert.equal(words.length, 1, `${name}: "Liveliness" drawn once (got ${words.length})`);
      assert.match(chunk, /kit-slider__label kit-vh/, `${name}: the slider keeps a hidden label`);
      assert.doesNotMatch(visibleText(chunk), /\bMotion\b(?! on this Mac)/, `${name}: the row is not called Motion`);
    }
    // the summary shows while the "more" card is closed
    const closed = st.renderAppearanceSection(null, { settingsDisc: { 'ap-more': false } });
    assert.match(closed, /Liveliness: Calm/, 'the Settings summary');
    assert.doesNotMatch(closed, /Motion: /);
  } finally { env.restore(); }
});

test('B1: typing "motion" or "animation" still finds the setting', async () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'nav-index.js'), 'utf8');
  const kw = src.match(/keywords: \[[^\]]*'customize'[^\]]*\]/)[0];
  for (const w of ['motion', 'animation', 'liveliness']) assert.ok(kw.includes(`'${w}'`), w);
});

test('B3: a stops slider fills its container and draws first, middle and last names when short', () => {
  const css = partial();
  const stops = bodyOf('.kit-slider--stops');
  assert.match(stops, /width:\s*100%/);
  assert.match(stops, /container-type:\s*inline-size/);
  assert.doesNotMatch(stops, /min-width/, 'no forced width that overflows a narrow column');
  assert.match(css, /@container \(max-width: 340px\)\s*\{\s*\.kit-slider__tick:not\(:first-child, :last-child, \.is-mid\)\s*\{\s*color:\s*transparent;/);
  const html = live.livelinessControl('standard');
  const ticks = html.match(/<li class="kit-slider__tick[^"]*"/g);
  assert.deepEqual(ticks.map((t) => /is-mid/.test(t)), [false, false, true, false, false], 'the middle stop is marked');
  // Settings spans a stops slider across the row under its label
  const set = strip(fs.readFileSync(path.join(STYLES, '20-settings.css'), 'utf8'));
  assert.match(set, /\.sn-row > \.sn-ctl:has\(> \.kit-slider--stops\)\s*\{[^}]*justify-self:\s*stretch/);
});

test('B6: the slider focus ring is the thumb\'s alone (the global input ring is turned off)', () => {
  assert.match(bodyOf('.kit-slider__input:focus-visible'), /outline:\s*none/);
});
