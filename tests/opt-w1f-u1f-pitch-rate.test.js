'use strict';

// opt-w1f-u1f-pitch-rate.test.js — optimize-16 w1f (2026-09-25).
// The one-page summary printed "120 of 462 accepted" under a 27.1% rate, but
// 120 / 462 = 26.0%: the rate's basis is pitches WITH A REPLY (accepted +
// rejected; pitch-roi-read-model.js _funnelFromRows, playlisting-read-model.js
// "N of M resolved"), the 462 was every pitch sent. The pair now comes from
// the same two counts and names its basis.
// 2026-09-25 optimize-16 w1f (integration round): the rate is READ from the
// pitching funnel (funnel.acceptRatePct), never recomputed, and the basis is
// named in electron/v2/report/sections/pitching.js's own words: "decided
// pitches" (accepted + declined).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const S = () => import('file://' + path.resolve(__dirname, '..', 'renderer/social/screens/explore/report/summary.js'));
const { CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
// 2026-09-27 optimize-16 held-writes: pre-merge copy, kept alongside the live
// clone under <CLONE_PROFILE_DIR>/backups.
const DB = process.env.SA_CLONE_DB || path.join(CLONE_PROFILE_DIR, 'backups/pre-held-writes-clone.sqlite');

function doc(funnel) {
  return {
    ok: true,
    generatedAt: '2026-09-24T12:00:00Z',
    cover: { artistName: 'Elias Thorne', periodLabel: 'last 30 days · to 2026-09-24', windowDays: 30 },
    sections: [{
      sectionId: 'pitching.results-spend', status: 'ok', label: 'Results & spend',
      honesty: { limits: [] },
      blocks: [
        { kind: 'funnel', title: 'Submissions', data: { ...funnel, perPlatform: [{ label: 'Daily Playlists' }] } },
        { kind: 'spend', title: 'Spend', data: { creditsSpent: 0 } },
      ],
    }],
  };
}

// Elias Thorne's funnel on the clone: 462 sent, 120 accepted, 322 rejected,
// 20 pending — the engine's acceptRatePct is 120 / 442 = 27.1.
const MAX = { submitted: 462, accepted: 120, rejected: 322, pending: 20, acceptRatePct: 27.1 };

test('the tile: rate and "N of M" share one denominator, and the label names it', async () => {
  const s = await S();
  const m = s.buildSummaryModel(doc(MAX));
  const fig = m.figures.find((f) => f.id === 'pitching');
  assert.equal(fig.value, '27.1%');
  assert.equal(fig.sub, '120 of 442 decided pitches accepted');
  assert.ok(!/of 462 accepted/.test(fig.sub), 'the old mismatched pair is gone');
  const [a, b] = fig.sub.match(/[\d,]+/g).map((x) => Number(x.replace(/,/g, '')));
  assert.equal(Math.round((a / b) * 1000) / 10, parseFloat(fig.value), 'the printed pair reproduces the printed rate');
});

test('the line: sent and accepted-of-decided are separate, both named', async () => {
  const s = await S();
  const html = s.renderSummaryPage(s.buildSummaryModel(doc(MAX)));
  assert.match(html, /462 pitches sent via Daily Playlists\. 120 of 442 decided pitches were accepted \(27\.1%\)\. 20 still waiting on a reply\./);
});

test('the rate is READ from the funnel, never recomputed from the counts', async () => {
  const s = await S();
  // A funnel whose engine rate is absent prints no rate, even with counts.
  const noRate = s.buildSummaryModel(doc({ submitted: 462, accepted: 120, rejected: 322, pending: 20 }));
  assert.equal(noRate.figures.find((f) => f.id === 'pitching').value, null);
  assert.equal(noRate.pitching.rate, null);
  // The printed rate is the funnel's own figure, to one decimal.
  const m = s.buildSummaryModel(doc({ ...MAX, acceptRatePct: 27.149 }));
  assert.equal(m.figures.find((f) => f.id === 'pitching').value, '27.1%');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/report/summary.js'), 'utf8');
  assert.ok(!/accepted\s*\/\s*(replied|decided)/.test(src), 'no rate arithmetic in the summary');
});

test('the basis words match the report section (pitching.js "decided pitch")', () => {
  const sec = fs.readFileSync(path.resolve(__dirname, '..', 'electron/v2/report/sections/pitching.js'), 'utf8');
  assert.match(sec, /decided pitch/);
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/report/summary.js'), 'utf8');
  assert.match(src, /decided pitch/);
  assert.ok(!/with a reply accepted/.test(src), 'the old "with a reply" basis is gone');
});

test('no reply yet: no rate is printed (absent, never 0%), and the reason says what is true', async () => {
  const s = await S();
  const m = s.buildSummaryModel(doc({ submitted: 5, accepted: 0, rejected: 0, pending: 5, acceptRatePct: null }));
  const fig = m.figures.find((f) => f.id === 'pitching');
  assert.equal(fig.value, null);
  assert.equal(m.pitching.rate, null);
  // Fix round (2026-09-25): before, the tile said "No pitches have been
  // recorded" while the pitching line on the same page said 5 were sent.
  assert.equal(fig.reason, '5 pitches sent; none is decided yet, so there is no acceptance rate.');
  const html = s.renderSummaryPage(m);
  assert.ok(!html.includes('No pitches have been recorded'), 'the page never contradicts itself');
  assert.match(html, /5 pitches sent via Daily Playlists\. 0 accepted\. 5 still waiting on a reply\./);
  const one = s.buildSummaryModel(doc({ submitted: 1, accepted: 0, rejected: 0, pending: 1 }));
  assert.equal(one.figures.find((f) => f.id === 'pitching').reason, '1 pitch sent; it is not decided yet, so there is no acceptance rate.');
});

test('no pitches at all, or no pitching section: each says its own reason', async () => {
  const s = await S();
  const none = s.buildSummaryModel(doc({ submitted: 0, accepted: 0, rejected: 0, pending: 0 }));
  assert.equal(none.figures.find((f) => f.id === 'pitching').reason, 'No pitches have been recorded for this artist.');
  const d = doc(MAX);
  d.sections = [];
  const absent = s.buildSummaryModel(d);
  assert.equal(absent.figures.find((f) => f.id === 'pitching').reason, 'Pitching was not part of this summary.');
});

test('one decided pitch reads as one, not "1 of 1 decided pitches were"', async () => {
  const s = await S();
  const one = s.buildSummaryModel(doc({ submitted: 3, accepted: 1, rejected: 0, pending: 2, acceptRatePct: 100 }));
  const html = s.renderSummaryPage(one);
  assert.match(html, /1 of 1 decided pitch was accepted \(100%\)\./);
  assert.equal(one.figures.find((f) => f.id === 'pitching').sub, '1 of 1 decided pitch accepted');
  const twelve = s.renderSummaryPage(s.buildSummaryModel(doc({ submitted: 12, accepted: 1, rejected: 11, pending: 0, acceptRatePct: 8.3 })));
  assert.match(twelve, /1 of 12 decided pitches were accepted \(8\.3%\)\./);
  const none = s.renderSummaryPage(s.buildSummaryModel(doc({ submitted: 4, accepted: 0, rejected: 4, pending: 0, acceptRatePct: 0 })));
  assert.match(none, /None of 4 decided pitches were accepted \(0%\)\./);
});

test('clone DB: the counts behind the summary reproduce 27.1% only over decided pitches', { skip: !fs.existsSync(DB) && 'clone DB not present' }, () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB, { readOnly: true });
  const r = db.prepare(`SELECT count(*) AS n, sum(lower(status)='accepted') AS acc, sum(lower(status)='rejected') AS rej
    FROM pitch_submissions WHERE account_id LIKE 'a622d8bb%'`).get();
  db.close();
  assert.equal(r.n, MAX.submitted);
  assert.equal(r.acc, MAX.accepted);
  assert.equal(r.rej, MAX.rejected);
  assert.equal(Math.round((r.acc / (r.acc + r.rej)) * 1000) / 10, 27.1);
  assert.notEqual(Math.round((r.acc / r.n) * 1000) / 10, 27.1);
});
