'use strict';

// 3.5 rewire — Playlisting view fidelity test.
//
// Renders the playlisting view (screens/playlisting/view.js) from a realistic VM
// and asserts the viz-fidelity contract. The pitch funnel was migrated off the
// hand-rolled div-bars onto the shared funnel() chart primitive (§8.9 / D-02);
// these assertions track the primitive's contract (single-hue accent alpha ramp,
// per-step counts, hover hit-targets) rather than the retired per-step
// "% of submitted" text + .dim treatment:
//   - the pitch funnel (Submitted → Responded → Accepted → Placed) renders from
//     vm.funnel as four .fstep blocks via the funnel() primitive, and is OMITTED
//     entirely when vm.funnel is absent (honest empty)
//   - widths are monotonic non-increasing (a narrowing pipeline) and the deepest
//     step is the solid --accent fill
//   - cost-per-placement cost cards render when vm.funnel.costs is present
//   - the submissions table headers are sortable (delegated data-action), with
//     the active column flagged + an arrow indicator, and the rows re-sort in the
//     view per ctx.playlistingSort
//   - no inline on* handlers anywhere; all user text is escaped
//
// DESIGN-V2 §5 additions (round 2): the funnel + summary KPI band recompute from
// the FILTERED submissions slice (status/platform filter), the funnel title gains
// a filter-state subtitle (.pitch-funnel-sub, "SubmitHub only · N pitches") only
// when a filter is active, cost figures carry credit units, and a still-pending
// pitch with no curator/playlist/feedback collapses its three lone em-dashes into
// one muted "Awaiting curator response" cell (.playlist-awaiting, colspan 2).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}

function fullVm() {
  return {
    summary: [
      { label: 'Total pitched', value: '40', sub: null },
      { label: 'Acceptance rate', value: '30.0%', sub: null },
      { label: 'Placements', value: '8', sub: null },
    ],
    funnel: {
      submitted: 40,
      responded: 24,
      accepted: 12,
      placed: 8,
      costs: [
        { label: 'Cost per placement', value: '12.5 credits' },
        { label: 'Credits spent', value: '100' },
      ],
    },
    filters: {
      statuses: [{ value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }],
      platforms: [{ value: 'spotify', label: 'Spotify' }, { value: 'applemusic', label: 'Apple Music' }],
    },
    submissions: [
      { id: '1', curator: 'Velvet Arcade', playlist: 'Pop Underground', playlistUrl: '', platformKey: 'spotify', platformName: 'Spotify', statusLabel: 'Accepted', statusTone: 'pos', datePitched: '2026-05-11', feedback: '' },
      { id: '2', curator: 'Aria Lin', playlist: 'Fresh Finds', playlistUrl: '', platformKey: 'applemusic', platformName: 'Apple Music', statusLabel: 'Pending', statusTone: 'muted', datePitched: '2026-05-20', feedback: 'Loved the bridge.' },
      { id: '3', curator: 'Bob Jones', playlist: 'Late Night Jazz', playlistUrl: '', platformKey: 'spotify', platformName: 'Spotify', statusLabel: 'Rejected', statusTone: 'neg', datePitched: '2026-05-02', feedback: '' },
    ],
  };
}

const ctx = { artistName: 'Elias Thorne III' };
// 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is retired for the 1.6
// Pitching screen (Follow-ups | Curators | Log, DESIGN-1.6 §5.4). The funnel,
// cost cards and the filtered funnel/summary band are gone with it (decision
// 6); the tests below pin the same contracts on the Log, where the table and
// its row actions now live.
const logCtx = { ...ctx, playlistingViewMode: 'log' };

// [label, count] per rendered funnel step, in order. 2026-09-24 optimize-16
// U27: replaces counts of `class="fstep chart-hit` — naming the steps and their
// values proves WHICH stages render, not merely how many.
function funnelSteps(html) {
  return [...html.matchAll(/<div class="fstep chart-hit"[^>]*>/g)].map((m) => [
    ((/data-cl="([^"]*)"/.exec(m[0]) || [])[1] || '').replace(/\s*\(.*\)$/, ''), // stage name; "(N pending)" is copy
    (/data-cv="([^"]*)"/.exec(m[0]) || [])[1],
  ]);
}

test('playlisting fidelity: the retired funnel, cost cards and kanban never render (decision 6)', async () => {
  const renderPlaylistingView = await loadView();
  for (const tab of ['followups', 'curators', 'log']) {
    const html = renderPlaylistingView(fullVm(), { ...ctx, playlistingViewMode: tab });
    assert.ok(!/class="fstep/.test(html), `${tab}: no funnel step`);
    assert.ok(!/pd-kanban|pd-k-card/.test(html), `${tab}: no kanban`);
    assert.ok(!/pd-story/.test(html), `${tab}: no story section`);
  }
});

test('playlisting fidelity: table headers are sortable buttons with the active arrow on the th', async () => {
  const renderPlaylistingView = await loadView();
  const html = renderPlaylistingView(fullVm(), logCtx);
  assert.match(html, /data-action="playlisting-sort" data-sort-key="playlist"/, 'playlist header sortable');
  // 1.9 Plan D Task 11a: the kit table's header; the arrow reads aria-sort.
  assert.match(html, /<th scope="col" class="kit-table__h" aria-sort="descending"><button type="button" class="kit-table__sort" data-action="playlisting-sort" data-sort-key="date"><span class="kit-table__lbl">Pitched<\/span><svg class="kit-table__arr"/, 'date column flagged sorted desc');
});

test('playlisting fidelity: rows re-sort by ctx.playlistingSort', async () => {
  const renderPlaylistingView = await loadView();
  const full = renderPlaylistingView(fullVm(), { ...logCtx, playlistingSort: { key: 'curator', dir: 'asc' } });
  const html = full.slice(full.indexOf('kit-table__t'));
  const ariaIdx = html.indexOf('Aria Lin');
  const bobIdx = html.indexOf('Bob Jones');
  const velvetIdx = html.indexOf('Velvet Arcade');
  assert.ok(ariaIdx !== -1 && bobIdx !== -1 && velvetIdx !== -1, 'all curators present');
  assert.ok(ariaIdx < bobIdx && bobIdx < velvetIdx, 'rows sorted by curator ascending');
});

test('playlisting fidelity: no inline handlers; user text escaped (every tab)', async () => {
  const renderPlaylistingView = await loadView();
  const vm = fullVm();
  vm.submissions[0].curator = '<img src=x onerror=alert(1)>';
  vm.submissions[0].playlist = '<b>Pop</b>';
  for (const tab of ['followups', 'curators', 'log']) {
    const html = renderPlaylistingView(vm, { ...ctx, playlistingViewMode: tab });
    assert.ok(!/on(click|change|input|error)=/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), `${tab}: no inline event handlers`);
    assert.ok(!/<img src=x/.test(html), `${tab}: curator name escaped`);
    assert.ok(!/<b>Pop<\/b>/.test(html), `${tab}: playlist name escaped`);
  }
});

test('playlisting §5: a pending row with no curator, playlist or feedback says so in words, never three dashes', async () => {
  const renderPlaylistingView = await loadView();
  const vm = {
    filters: { statuses: [], platforms: [] },
    submissions: [
      { id: '1', curator: '—', playlist: '—', playlistUrl: '', platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'pending', statusLabel: 'Pending', statusTone: 'muted', datePitched: '2026-05-09', feedback: '', creditsNum: null },
    ],
  };
  const html = renderPlaylistingView(vm, logCtx);
  assert.match(html, /playlist and curator not recorded/, 'one honest line for the missing curator and playlist');
  assert.ok(!/>—</.test(html.slice(html.indexOf('kit-table__t'))), 'no bare dash cell in the log');
  assert.match(html, /May 9/, 'the pitch date prints through passport-format');
  assert.match(html, /SubmitHub/, 'platform still rendered');
});

test('playlisting §5: a pending row WITH a curator name keeps it', async () => {
  const renderPlaylistingView = await loadView();
  const vm = {
    filters: { statuses: [], platforms: [] },
    submissions: [
      { id: '1', curator: 'Aria Lin', playlist: '—', playlistUrl: '', platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'pending', statusLabel: 'Pending', statusTone: 'muted', datePitched: '2026-05-09', feedback: '', creditsNum: null },
    ],
  };
  const html = renderPlaylistingView(vm, logCtx);
  // 1.9 Plan D Task 11a: the curator name carries its K15 badge.
  // RELEASES WB fix wave: the badge beside the visible name is hidden from assistive tech (the name is read once).
  assert.match(html, /class="ptc-log__pl ptc-cur"><span class="kit-curator" aria-hidden="true">AL<\/span><span class="ptc-cur__n">Aria Lin</, 'curator name rendered');
  assert.ok(!/playlist and curator not recorded/.test(html), 'no curator-absence line for this row');
});

const fs = require('fs');

test('pitch desk: no uppercase eyebrow labels on the Pitching screen', async () => {
  const render = await loadView();
  for (const tab of ['followups', 'curators', 'log']) {
    const html = render(fullVm(), { playlistingFilter: { status: '', platform: '' }, playlistingViewMode: tab });
    for (const banned of ['>CAPTURE<', '>COST · RATE<', '>SCOPE<', '>APPROVAL DIGEST<', '>PITCHING']) {
      assert.ok(!html.includes(banned), `${tab}: the banned uppercase label ${banned} must not render`);
    }
  }
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '22-music-pitch.css'), 'utf8');
  const ptc = css.slice(css.indexOf('PITCHING 1.6'));
  assert.ok(!/text-transform:\s*uppercase/.test(ptc), 'the 1.6 Pitching rules never uppercase');
});

test('pitch desk: the never-pitched state states the fact, not a zero, and offers ONE action', async () => {
  const render = await loadView();
  const html = render(null, {});
  // 1.9 Plan D Task 11 (S16): one K17 line with no figure in it, so an
  // unread record never reads as a zero.
  assert.match(html, /<p class="kit-empty__line">No pitches logged yet\.<\/p>/, 'the fact');
  assert.ok(!/kit-empty__note|ptc-note/.test(html), 'absent is not zero: no count, no second sentence');
  // r18-writing fix 3: one headline, one sentence, one action. Logging by hand
  // is the action only this screen offers; Import CSV lives in the palette.
  assert.match(html, /data-action="playlisting-log-pitch"><span class="kit-btn__label">Log a pitch…</, 'the hand log leads (owner-data writer)');
  assert.ok(!html.includes('data-action="open-import"'), 'no second button beside it');
  assert.equal((html.match(/<button/g) || []).length, 1, 'exactly one action');
  assert.ok(!html.includes('sig-empty'), 'the Fraunces .sig-empty shell must not come back');
  const edReader = render(null, { editionRole: 'reader' });
  assert.match(edReader, /data-action="open-import"/, 'a manager who cannot write owner data still gets the import');
  assert.ok(!edReader.includes('playlisting-log-pitch"'), '…and never the hand log');
  const reader = render(null, { collectRole: 'reader' });
  assert.ok(!reader.includes('data-action="open-import"') && !reader.includes('playlisting-log-pitch"'), 'a reader gets no write control');
  assert.ok(!reader.includes('kit-empty__act'), 'and no empty action row');
});

test('pitch desk: the manual-log action states the action', async () => {
  const render = await loadView();
  const vm = fullVm();
  vm.submissions = [];
  vm.platformBreakdown = [];
  const html = render(vm, { playlistingFilter: { status: '', platform: '' } });
  assert.match(html, />Log a pitch…</, 'the label carries the action only');
});
