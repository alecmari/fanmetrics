'use strict';

// tests/r18-qf-chart-labels.test.js — release-18 QA fix unit qf-chart.
//
// (1) Today's weekly bars printed "≈ +460 this week" over the tallest bar and
//     into the hatched "No capture" box: the gutter is sized for type at 1:1,
//     chart-fit.js keeps the type at its CSS size on a narrower card, and the
//     clamp slid the label back over the plot. Labels now carry candidate
//     spots (data-lp) and the svg the marks they must not cover
//     (data-lp-avoid); components/label-place.js picks the first clear one,
//     at render time and again in chart-fit.js with the measured box.
// (2) The r18 "so far" pattern on the weekly bars: a current span shorter
//     than a plain week is drawn at its real change, lighter and striped with
//     the SAME pattern barChart uses (chart-core sofarPattern). The usual rule
//     label follows barChart's "avg" placement (right end, else left end).
// (3) Content dot strip: dots map onto the track inset by a dot's radius, so
//     an end-of-scale dot never reaches the account column; the ends are named.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer/social', rel);

let K; let L; let C; let B;
test.before(async () => {
  K = await import(url('components/chart-kernel.js'));
  L = await import(url('components/label-place.js'));
  C = await import(url('components/chart-core.js'));
  B = await import(url('components/chart-bars.js'));
});

// Elias Thorne's YouTube subscribers (read-only clone), Jun 29 – Sep 21 2026:
// rounded to 3 significant figures, one 14-day gap (Aug 25 → Sep 8), and a
// +460 week that is the tallest bar — the QA screenshot's card.
const YT = [['06-29', 6240], ['06-30', 6240], ['07-01', 6240], ['07-02', 6240], ['07-05', 6240], ['07-06', 6240], ['07-08', 6240], ['07-09', 6240], ['07-10', 6250], ['07-12', 6250], ['07-13', 6250], ['07-14', 6250], ['07-16', 6260], ['07-20', 6260], ['07-22', 6260], ['07-27', 6260], ['07-28', 6260], ['07-30', 6260], ['08-03', 6260], ['08-05', 6260], ['08-06', 6260], ['08-10', 6270], ['08-11', 6270], ['08-13', 6270], ['08-14', 6270], ['08-18', 6270], ['08-25', 6270], ['09-08', 6260], ['09-14', 6260], ['09-21', 6720]];
const ytModel = () => K.weeklyChange(YT.map(([d, v]) => ({ date: '2026-' + d, value: v })), { platform: 'youtube', noun: 'subscribers', rounding: 'sig3', window: { from: '2026-06-29', to: '2026-09-21' } });

function labels(html) {
  return [...html.matchAll(/<text class="ck-wk__lab ck-wk__lab--(cur|usual)" x="([\d.-]+)" y="([\d.-]+)"([^>]*)>([^<]*)</g)]
    .map((m) => ({
      kind: m[1], x: Number(m[2]), y: Number(m[3]), text: m[5].replace(/&amp;/g, '&'),
      anchor: (/text-anchor="(\w+)"/.exec(m[4]) || [])[1] || 'start',
      cands: L.decodeCands((/data-lp="([^"]*)"/.exec(m[4]) || [])[1]),
      opt: /data-lp-opt="1"/.test(m[4]), hidden: /display:none/.test(m[4]),
    }));
}
const avoidOf = (html) => L.decodeRects(/data-lp-avoid="([^"]*)"/.exec(html)[1]);
const boundsOf = (html) => L.decodeRects(/data-lp-bounds="([^"]*)"/.exec(html)[1])[0];
const hit = (a, b) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);

test('placeLabel: first clear candidate wins; bounds and marks are respected; fallbacks', () => {
  const avoid = [{ x0: 0, y0: 0, x1: 50, y1: 50 }];
  const bounds = { x0: 0, y0: 0, x1: 200, y1: 100 };
  const cands = [{ x: 10, y: 20, anchor: 'start' }, { x: 190, y: 120, anchor: 'end' }, { x: 190, y: 40, anchor: 'end' }];
  const p = L.placeLabel({ cands, w: 60, h: 12, avoid, bounds });
  assert.equal(p.index, 2, 'the first spot covers the mark, the second leaves the bounds');
  assert.equal(p.clear, true);
  const none = L.placeLabel({ cands: cands.slice(0, 2), w: 60, h: 12, avoid, bounds });
  assert.equal(none.clear, false);
  assert.equal(L.placeLabel({ cands: cands.slice(0, 2), w: 60, h: 12, avoid, bounds, fallback: 'first' }).index, 0);
  const r = L.labelRect({ x: 100, y: 50, anchor: 'middle' }, 40, 10);
  assert.deepEqual([r.x0, r.x1], [80, 120]);
  assert.ok(r.y0 < 50 && r.y1 > 50, 'the box straddles the baseline');
  assert.deepEqual(L.decodeCands(L.encodeCands([{ x: 1.25, y: 2, anchor: 'end' }])), [{ x: 1.3, y: 2, anchor: 'end' }]);
});

test('weekly bars (Today card, 520 wide): labels clear every bar and the "No capture" box at 1:1', () => {
  const html = K.renderWeeklyBars(ytModel(), { width: 520, height: 96, summary: false, footer: false, table: false, annotate: true });
  const avoid = avoidOf(html);
  const bounds = boundsOf(html);
  assert.ok(avoid.length > 10, 'bars and the hatch box are recorded as marks');
  const labs = labels(html);
  assert.deepEqual(labs.map((l) => l.kind), ['cur', 'usual']);
  assert.match(labs[0].text, /\+460 this week/);
  const placed = [];
  for (const l of labs) {
    const fsz = l.kind === 'cur' ? 13 : 12;
    const rect = L.labelRect(l, l.text.length * 6.9, fsz * 1.22);
    assert.ok(!avoid.some((m) => hit(rect, m)), `${l.text} covers no bar or hatch box`);
    assert.ok(!placed.some((m) => hit(rect, m)), `${l.text} does not touch the other label`);
    assert.ok(rect.x1 <= bounds.x1 + 0.5 && rect.x0 >= bounds.x0 - 0.5, `${l.text} inside the svg`);
    placed.push(rect);
  }
});

test('weekly bars: when chart-fit grows the type (card drawn at 60%), the same candidates still find a clear spot — never the tallest bar or the hatch box', () => {
  const html = K.renderWeeklyBars(ytModel(), { width: 520, height: 96, summary: false, footer: false, table: false, annotate: true });
  const avoid = avoidOf(html);
  const bounds = boundsOf(html);
  const gaps = [...html.matchAll(/<rect class="ck-hole" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)]
    .map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[1] + +m[3], y1: +m[2] + +m[4] }));
  assert.equal(gaps.length, 1);
  assert.ok(avoid.some((m) => Math.abs(m.x0 - gaps[0].x0) < 0.2 && Math.abs(m.x1 - gaps[0].x1) < 0.2), 'the hatch box is a mark');
  for (const scale of [0.8, 0.6]) {
    const placed = [];
    for (const l of labels(html)) {
      const fsz = l.kind === 'cur' ? 13 : 12;
      const w = (l.text.length * 6.9 * fsz) / 12 / scale;
      const h = (fsz * 1.22) / scale;
      const p = L.placeLabel({ cands: l.cands, w, h, avoid: avoid.concat(placed), bounds, gap: 3 });
      if (l.kind === 'cur') assert.equal(p.clear, true, `"this week" finds a clear spot at ${scale}`);
      if (p.clear) {
        assert.ok(!avoid.some((m) => hit(p.rect, m)));
        placed.push(p.rect);
      } else {
        assert.equal(l.opt, true, 'only the optional usual label may be dropped');
      }
    }
  }
});

test('chart-fit.js re-places data-lp labels with the measured box, skips them in the generic clamp, and hides only optional ones', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/components/chart-fit.js'), 'utf8');
  assert.match(src, /import \{ placeLabel, decodeCands, decodeRects \} from '\.\/label-place\.js'/);
  assert.match(src, /el\.hasAttribute\('data-lp'\)\) return;/, 'the generic clamp leaves placed labels alone');
  assert.match(src, /data-lp-opt[\s\S]{0,80}display = 'none'/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/22-today-brief.css'), 'utf8');
  assert.doesNotMatch(css, /\.ck-wk__lab \{ transform/, 'no CSS nudge the placement cannot see');
});

test('weekly bars: the usual label uses the barChart "avg" fallback — on its rule at the right end, else the left end', () => {
  // A narrow chart whose gutter cannot hold a long usual label: the label
  // lands on the rule, inside the plot, not over a bar.
  const pts = [];
  let v = 1000;
  for (let i = 0; i <= 70; i += 7) { v += 40; pts.push({ date: new Date(Date.UTC(2026, 5, 1) + i * 864e5).toISOString().slice(0, 10), value: v }); }
  const m = K.weeklyChange(pts, { platform: 'instagram', window: { from: '2026-06-01', to: pts[pts.length - 1].date } });
  const html = K.renderWeeklyBars(m, { width: 640, height: 140, summary: false, footer: false, table: false });
  const usual = labels(html).find((l) => l.kind === 'usual');
  assert.ok(usual, 'a usual label is drawn');
  assert.ok(usual.cands.length >= 5, 'gutter spots, then the rule ends');
  const ruleEnds = usual.cands.filter((c) => c.anchor === 'end' || c.x < 60);
  assert.ok(ruleEnds.length >= 2);
});

test('so far: a current span shorter than a plain week is drawn at its real change, striped with barChart\'s pattern, and tagged', () => {
  const pts = [];
  let v = 5000;
  for (let i = 0; i <= 63; i += 7) { v += 70; pts.push({ date: new Date(Date.UTC(2026, 6, 1) + i * 864e5).toISOString().slice(0, 10), value: v }); }
  const last = pts[pts.length - 1].date;                       // 2026-09-02
  pts.push({ date: '2026-09-05', value: v + 30 });
  const m = K.weeklyChange(pts, { platform: 'instagram', baseDate: last, window: { from: '2026-07-01', to: '2026-09-05' } });
  assert.equal(m.current.days, 3);
  assert.equal(m.current.state, 'partial');
  assert.equal(m.current.change, 30);
  assert.equal(m.current.height, 30, 'its real change, not 30 × 7 / 3 = 70 a week');
  assert.equal(K.weeklyBarText(m.current), '+30 over 3 days (about +70 a week)', 'the words are unchanged');
  const html = K.renderWeeklyBars(m, { width: 640, height: 140 });
  assert.match(html, /class="ck-wk__bar is-partial is-current"[^>]*fill-opacity="0\.45"/);
  const pat = /<pattern id="(ckw-sofar-[\w-]+)"[^>]*>[\s\S]*?<\/pattern>/.exec(html);
  assert.ok(pat, 'the stripes are defined');
  assert.equal(pat[0], C.sofarPattern(pat[1]), 'the very pattern barChart draws');
  assert.match(html, /class="ck-wk__sofar"[^>]*fill="url\(#ckw-sofar-/);
  assert.match(html, /\+30 so far, 3 days/);
  assert.match(html, /Striped: this week so far/);
  assert.match(html, /<td>[^<]*<\/td><td class="ck-num">\+30<\/td>[\s\S]*?so far<\/td>/);
  const bar = B.barChart({ data: [{ label: 'a', value: 2 }, { label: 'b', value: 3 }], partial: true });
  const bp = /<pattern id="([^"]+)"[\s\S]*?<\/pattern>/.exec(bar);
  assert.equal(bp[0], C.sofarPattern(bp[1]));
});

test('so far: a plain current week is untouched (state week, no stripes)', () => {
  const m = ytModel();
  assert.equal(m.current.state, 'week');
  assert.doesNotMatch(K.renderWeeklyBars(m, { width: 640 }), /ck-wk__sofar|is-partial/);
});

test('content strip: dots, band, usual line and ticks map onto the track inset by a dot radius; the scale ends are named', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/22-content-posts.css'), 'utf8');
  const inset = 'calc(var(--strip-in) + var(--x) * (100% - 2 * var(--strip-in)))';
  assert.ok(css.includes(`.ctnt-strip__dot { position: absolute; top: 50%; left: ${inset}`), 'dots inset');
  assert.ok(css.includes(`.ctnt-strip__tick { position: absolute; left: ${inset}`), 'ticks on the same map');
  assert.match(css, /\.ctnt-strip__track::before \{[^}]*left: calc\(var\(--strip-in\) \+ var\(--a\)/);
  assert.match(css, /\.ctnt-strip__track::after \{[^}]*left: calc\(var\(--strip-in\) \+ var\(--one\)/);
  const m = /\.ctnt-strip \{ --strip-in: (\d+)px; \}/.exec(css);
  assert.ok(m && Number(m[1]) >= 5 * 1.35, 'the inset covers a dot radius at hover scale');
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/posts.js'), 'utf8');
  assert.match(src, /\[STRIP_LO, '≤⅛×', ' is-start'\]/);
  assert.match(src, /\[STRIP_HI, '≥16×', ' is-end'\]/);
});
