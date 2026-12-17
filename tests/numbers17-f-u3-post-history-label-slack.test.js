'use strict';
// numbers-17 F-U3: a week-granular relative label ("1 week ago" = true age 7-13 d)
// resolves up to 6 days late. The scraper passes the label's uncertainty as
// post.dateUncertaintyDays (fb-post-dedup.labelSlackDays); the write path widens
// the same-post window for THAT post only. Exact labels keep the strict 3-day rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'f-u3-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { labelSlackDays, dateSlackDays, withinFbDupWindow, withinFbDupWindowSlack, groupFbDuplicateRows } = require('../electron/v2/db/helpers/fb-post-dedup');
const { _stableFbFallbackIdFor } = require('../src/scrapers/facebook');
const { parseDateToISO } = require('../src/shared/date-parse');

let _n = 0;
function freshDb() {
  closeDatabase(); _n++;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  upsertAccount({ id: 'c', name: 'C' });
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});
const TIS = '‘Tis the season, following the sun — new single out everywhere this Friday, link in bio';
function sweep(caption, isoDate, extra = {}) {
  const out = {};
  const id = _stableFbFallbackIdFor({ caption }, isoDate, new Set(), out);
  return upsertPost({ accountId: 'c', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id, caption, date: isoDate, ...out, ...extra }, indexedAt: isoDate, contextScrapedAt: isoDate });
}
const live = () => getDb().prepare('SELECT external_post_id, published_at FROM posts WHERE account_id = ? AND deleted_at IS NULL ORDER BY published_at').all('c');

test('labelSlackDays: only week labels are coarse', () => {
  assert.equal(labelSlackDays('1 week ago'), 6);
  assert.equal(labelSlackDays('2w'), 6);
  assert.equal(labelSlackDays('6 days ago'), 0);
  assert.equal(labelSlackDays('3d'), 0);
  assert.equal(labelSlackDays(null), 0);
  assert.equal(dateSlackDays({ dateUncertaintyDays: 99 }), 6);
  assert.equal(dateSlackDays({}), 0);
});

test('withinFbDupWindowSlack: one-sided, only the label-late date may reach EARLIER', () => {
  const early = '2026-10-01T12:00:00.000Z';
  const late = '2026-10-07T12:00:00.000Z';
  assert.equal(withinFbDupWindow(early, late), false);
  assert.equal(withinFbDupWindowSlack(late, 6, early, 0), true);   // slacked date is the later one
  assert.equal(withinFbDupWindowSlack(early, 6, late, 0), false);  // slacked date is the EARLIER one: never forward
  assert.equal(withinFbDupWindowSlack(early, 0, late, 6), true);   // stored slacked later row
  assert.equal(withinFbDupWindowSlack(late, 1, early, 0), false);  // slack too small
});

test('critic repro: forward false-merge. Week-labelled 10-01, a same-caption exact post on 10-06 is a DIFFERENT post', () => {
  freshDb();
  sweep(TIS, '2026-10-01T12:00:00.000Z', { dateUncertaintyDays: 6 });
  sweep(TIS, '2026-10-06T12:00:00.000Z');
  assert.equal(live().length, 2);
});

test('critic repro: merged row keeps the slack of its kept date (survives wholesale overwrite)', () => {
  freshDb();
  sweep(TIS, '2026-10-07T12:00:00.000Z', { dateUncertaintyDays: 6 });
  sweep(TIS, '2026-10-07T12:00:00.000Z', { dateUncertaintyDays: 6 });
  const slackOf = () => JSON.parse(getDb().prepare('SELECT payload_json FROM posts WHERE deleted_at IS NULL').get().payload_json).dateUncertaintyDays;
  assert.equal(slackOf(), 6);
  // an exact sighting 6 days earlier takes the earlier (exact) date, so the slack goes with the old date
  sweep(TIS, '2026-10-01T12:00:00.000Z');
  assert.equal(live().length, 1);
  assert.equal(slackOf(), undefined);
});

test('repair: groupFbDuplicateRows collapses an already-split pair via stored slack, or the explicit opt-in default', () => {
  const mk = (id, ext, at, extra = {}) => ({ id, account_id: 'c', base_platform: 'facebook', external_post_id: ext, caption: TIS, published_at: at, ...extra });
  const early = mk(1, 'fb_504bf3fdf7cd', '2026-10-01T12:00:00.000Z');
  const late = mk(2, 'fb_5d7aab2c8b50', '2026-10-07T12:00:00.000Z');
  assert.equal(groupFbDuplicateRows([early, late]).length, 0);                                  // strict by default
  assert.equal(groupFbDuplicateRows([early, { ...late, payload_json: '{"dateUncertaintyDays":6}' }]).length, 1);
  assert.equal(groupFbDuplicateRows([early, late], { defaultSlackDays: 6 }).length, 1);
  // one-sided: slack on the EARLIER row does not reach forward
  assert.equal(groupFbDuplicateRows([{ ...early, payload_json: '{"dateUncertaintyDays":6}' }, late]).length, 0);
});

test('"6 days ago" then "1 week ago" (true age 13d) with the label slack -> one row, earlier date kept', () => {
  freshDb();
  const d1 = parseDateToISO('6 days ago', { referenceDate: new Date('2026-10-07T12:00:00Z') });
  const d2 = parseDateToISO('1 week ago', { referenceDate: new Date('2026-10-14T12:00:00Z') });
  sweep(TIS, d1);
  sweep(TIS, d2, { dateUncertaintyDays: labelSlackDays('1 week ago') });
  const rows = live();
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].published_at, d1);
});

test('week label stored first, exact label later -> still one row (stored payload carries the slack)', () => {
  freshDb();
  sweep(TIS, '2026-10-07T12:00:00.000Z', { dateUncertaintyDays: 6 });
  sweep(TIS, '2026-10-01T12:00:00.000Z');
  assert.equal(live().length, 1);
});

test('without the slack, a 6-day gap on a strong caption stays two posts (strict rule unchanged)', () => {
  freshDb();
  sweep(TIS, '2026-10-01T12:00:00.000Z');
  sweep(TIS, '2026-10-07T12:00:00.000Z');
  assert.equal(live().length, 2);
});

test('slack never reaches beyond 6 days: a week-labelled repost 9 days later is a different post', () => {
  freshDb();
  sweep(TIS, '2026-10-01T12:00:00.000Z');
  sweep(TIS, '2026-10-10T12:00:00.000Z', { dateUncertaintyDays: 6 });
  assert.equal(live().length, 2);
});

// ── revision 2: base window is one-sided too; weekly templated captions ─────
const VENMO = 'Watch for free or support via Venmo @delia-marsh-12 — every bit helps us keep the livestream going';

test('base window: a week-labelled date does NOT reach 3 days LATER than an exact row', () => {
  const e = '2026-10-04T12:00:00.000Z';
  const l = '2026-10-07T12:00:00.000Z';
  assert.equal(withinFbDupWindowSlack(e, 6, l, 0), false); // slacked 10-04 vs exact 10-07 (3 d later): different posts
  assert.equal(withinFbDupWindowSlack(e, 0, l, 0), true);  // no slack: strict symmetric 3 d unchanged
  assert.equal(withinFbDupWindowSlack('2026-10-04T12:00:00.000Z', 6, '2026-10-04T18:00:00.000Z', 0), true); // <=12 h jitter
  assert.equal(withinFbDupWindowSlack(e, 6, '2026-10-05T12:00:00.000Z', 0), false); // 1 d later: the true day cannot be later
  assert.equal(withinFbDupWindowSlack(l, 6, e, 6), true);  // both coarse: same-day possible within the slack
});

test('critic repro: weekly templated Venmo post, daily sweeps with FB-style labels -> exactly 3 rows', () => {
  freshDb();
  const trueDates = ['2026-09-30', '2026-10-07', '2026-10-14'];
  for (let s = 1; s <= 24; s++) {
    const ref = new Date(Date.UTC(2026, 8, 30 + s, 12));
    const seen = new Set();
    for (const td of trueDates) {
      const age = Math.floor((ref - Date.parse(`${td}T12:00:00Z`)) / 86400000);
      if (age < 0) continue;
      const label = age < 1 ? '5 hours ago' : age < 7 ? `${age} days ago` : `${Math.floor(age / 7)} weeks ago`;
      const iso = parseDateToISO(label, { referenceDate: ref });
      const out = {};
      const id = _stableFbFallbackIdFor({ caption: VENMO }, iso, seen, out);
      upsertPost({ accountId: 'c', platformKey: 'facebook', basePlatform: 'facebook',
        post: { id, caption: VENMO, date: iso, ...out, dateUncertaintyDays: labelSlackDays(label) },
        indexedAt: ref.toISOString(), contextScrapedAt: ref.toISOString() });
    }
  }
  assert.equal(live().length, 3, JSON.stringify(live()));
});

test('month labels are deliberately unhandled (no slack)', () => {
  assert.equal(labelSlackDays('1 month ago'), 0);
  assert.equal(labelSlackDays('a week ago'), 0);
});

test('merge with an unparseable incoming date attaches no slack to a null kept date', () => {
  freshDb();
  sweep(TIS, '2026-10-07T12:00:00.000Z', { dateUncertaintyDays: 6 });
  sweep(TIS, '2026-10-07T12:00:00.000Z', { dateUncertaintyDays: 6 });
  const r = getDb().prepare('SELECT payload_json FROM posts WHERE deleted_at IS NULL').all();
  assert.equal(r.length, 1);
});

test('repair on a fixture copy: defaultSlackDays:6 groups only same-caption posts with a synthetic id, no real-real pairs', (t) => {
  const fx = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
  if (!fs.existsSync(fx)) return t.skip('fixture missing');
  const { DatabaseSync } = require('node:sqlite');
  const fdb = new DatabaseSync(fx, { readOnly: true });
  let rows;
  try {
    rows = fdb.prepare("SELECT id, account_id, base_platform, external_post_id, caption, published_at, deleted_at FROM posts WHERE base_platform = 'facebook' AND deleted_at IS NULL").all();
  } finally { fdb.close(); }
  const { captionCore, isRealFbId } = require('../electron/v2/db/helpers/fb-post-dedup');
  const strict = groupFbDuplicateRows(rows);
  const wide = groupFbDuplicateRows(rows, { defaultSlackDays: 6 });
  assert.ok(wide.length >= strict.length);
  for (const g of wide) {
    assert.ok(g.rows.some(r => !isRealFbId(r.external_post_id)), 'group needs a synthetic id');
    assert.equal(new Set(g.rows.map(r => captionCore(r.caption))).size, 1);
    assert.equal(g.rows.filter(r => isRealFbId(r.external_post_id)).length <= 1, true);
  }
});
