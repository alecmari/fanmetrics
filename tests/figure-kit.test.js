// 2026-09-27 optimize-16 figure-kit — the shared glanceable primitives and the
// bell rows drawn with them. Honesty rules: absent ≠ 0, ≈ on rounded, tone is
// direction (never amber for a normal loss), the full sentence stays one ⓘ
// away, and an account is named by its handle.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

test('figure-kit: deltaChip — signed glyph, ≈ when rounded, absent is "—" never 0, loss is bad not amber', async () => {
  const k = await import(url('components/figure-kit.js'));
  const up = k.deltaChip(8851);
  assert.match(up, /fk-tone-good/);
  assert.match(up, />↑</);
  assert.match(up, />8,851</);
  assert.match(k.deltaChip(-1200, { rounded: true }), /fk-tone-bad[\s\S]*>↓<[\s\S]*≈/);
  assert.doesNotMatch(k.deltaChip(-5), /warn/);
  assert.match(k.deltaChip(null), />—</);
  assert.doesNotMatch(k.deltaChip(undefined), />0</);
});

test('figure-kit: multiplierBar, ageChip, milestoneBadge, accountLabel, infoTip', async () => {
  const k = await import(url('components/figure-kit.js'));
  assert.match(k.multiplierBar(136, { usual: 1137 }), />136×</);
  assert.match(k.multiplierBar(2.5), />2\.5×</);
  assert.equal(k.multiplierBar(null), '');
  // 1.9 Task 14: ageChip draws the kit age meter (K14); the old fk-age-stale /
  // fk-age-aging pins became the kit's late / due states.
  assert.match(k.ageChip(41), /kit-age--late[\s\S]*>41 d</);
  assert.match(k.ageChip(10), /kit-age--due/);
  assert.match(k.ageChip(3, { left: true }), />3 d left</);
  assert.equal(k.ageChip(null), '', 'absent age draws nothing, never "0 d"');
  assert.match(k.milestoneBadge(1000), />1K<[\s\S]*✓/);
  assert.match(k.accountLabel('tiktok', 'eliasthornemusic'), /<svg[\s\S]*>@eliasthornemusic</);
  assert.match(k.accountLabel('tiktok', '@themrsynthman'), />@themrsynthman</);
  const tip = k.infoTip('Delia <b>x</b> rose');
  assert.match(tip, /data-pop="fk:Delia &lt;b&gt;x&lt;\/b&gt; rose"/, 'escaped into the attribute');
  assert.equal(k.infoTip(''), '', 'no sentence → no ⓘ');
  const { popContent } = await import(url('components/popover-content.js'));
  assert.match(popContent('fk:Amber Signal crossed 1,000 streams'), /Amber Signal crossed 1,000 streams/);
});

test('figure-kit: compactRow — one row button, a separate ⓘ and action, the sentence as the accessible name', async () => {
  const k = await import(url('components/figure-kit.js'));
  const html = k.compactRow({ title: 'Green <Light>', tip: 'The full sentence', unseen: true, open: { action: 'open-artist-at', data: { route: 'music', 'artist-id': 'a' } }, action: { label: 'Start', action: 'x' } });
  assert.match(html, /<button type="button" class="fk-row-main" data-action="open-artist-at" data-route="music" data-artist-id="a">/);
  assert.match(html, /Green &lt;Light&gt;/);
  assert.match(html, /class="fk-sr">The full sentence</);
  assert.match(html, /class="fk-new"/);
  assert.match(html, /class="fk-tip"/);
  assert.match(html, /class="fk-row-act" data-action="x">Start</);
  assert.doesNotMatch(html, /<button[^>]*>(?:(?!<\/button>)[\s\S])*<button/, 'never a button inside a button');
});

test('bell glance: queue items and brief cards become short names + figures from their own fields', async () => {
  const m = await import(url('layout/bell-model.js'));
  const g = m.needsGlance({ key: 'apple:demographics', tier: 'required_missing', service: 'Apple Music', step: { platform: 'apple' },
    artists: [{ name: 'Delia Marsh', ageDays: 71 }, { name: 'Elias Thorne', ageDays: 54 }] });
  assert.deepEqual(g, { platform: 'apple', title: 'Age & gender', ageDays: 71, daysLeft: null, artists: ['Delia Marsh', 'Elias Thorne'] });
  const aud = m.briefGlance({ kind: 'audience', platform: 'instagram', tone: 'good', kicker: { account: '@eliasthornemusic', platformName: 'Instagram' },
    change: { value: 8851, rounded: false }, readings: { new: { date: '2026-09-21' } }, headline: 'x' });
  assert.equal(aud.handle, '@eliasthornemusic');
  assert.deepEqual(aud.figure, { kind: 'delta', value: 8851, rounded: false, tone: 'good' });
  const post = m.briefGlance({ kind: 'post', platform: 'facebook', kicker: { account: 'DeliaMarshMusic' },
    post: { caption: 'Happy first day of Fall from the Heartland #autumn', typeWord: 'post', ratio: 2.5, figure: { date: '2026-09-27' } },
    evidence: { bars: { usual: 28 } } });
  assert.equal(post.title, 'Happy first…');
  assert.deepEqual(post.figure, { kind: 'mult', ratio: 2.5, usual: 28 });
});

test('bell panel: account rows show logo + @handle; the sentence stays in the ⓘ', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const { renderNotificationMenu } = await import(url('layout/bell-panel.js'));
  const MAX = { id: 'm', name: 'Elias Thorne' };
  const sentence = 'Instagram followers on @eliasthornemusic rose +8,851, from 27,951 on Sep 14 to 36,802 on Sep 21 (+31.7%).';
  const lanes = { m: { rows: [], tooSmall: 0, unusual: [{ ttl: sentence, kicker: 'Audience · Instagram · @eliasthornemusic', target: { route: 'explore' }, windowEnd: '2026-09-21',
    glance: { kind: 'audience', platform: 'instagram', handle: '@eliasthornemusic', title: '@eliasthornemusic', figure: { kind: 'delta', value: 8851, rounded: false, tone: 'good' }, day: '2026-09-21' } }] } };
  const model = buildBellModel({ artists: [MAX], lanes, queue: null, today: '2026-09-27T12:00:00Z' });
  const html = renderNotificationMenu({ model, open: true });
  assert.match(html, /class="fk-acct-h">@eliasthornemusic</);
  assert.match(html, />8,851</);
  assert.match(html, />6 days ago</); // release-18: the one Intl day ladder
  assert.ok(html.includes('data-pop="fk:' + sentence.replace(/&/g, '&amp;') + '"'), 'the full sentence is in the ⓘ');
});
