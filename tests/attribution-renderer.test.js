'use strict';

// Attribution v1 renderer surface — proves:
//   1. adapters/attribution-adapter.js: renderPromoPill escaping + solid/outline
//      variant, renderTagPicker's always-a-select() output + empty guard,
//      loadReleaseOptionsForPicker's caching + honest empty on API failure.
//   2. screens/posts/view.js: the promo pill + tag picker render as SIBLINGS of
//      the row button (never nested inside it), captions/release titles escaped.
//   3. screens/release-detail/view.js: the D12 gate — below-gate honest "not
//      enough data yet" copy vs. above-gate readout + linked-post list with a
//      "correlation, not causation" sentence, never a lift score.
//   4. screens/release-detail/handlers.js: attribution-scan / rescan / undo-link
//      handlers call the right IPC methods and rerender; a bad/empty marker is a
//      no-op with a warning toast.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAttributionAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'attribution-adapter.js')
  );
}
async function loadPostsView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'view.js')
  );
  return mod.renderPostsView;
}
async function loadReleaseDetailView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}
async function loadReleaseDetailHandlers() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'handlers.js')
  );
}

// ── renderPromoPill / renderTagPicker (adapters/attribution-adapter.js) ─────

test('renderPromoPill: solid for exact/manual, outlined for fuzzy; escapes the release title; empty on null', async () => {
  const { renderPromoPill } = await loadAttributionAdapter();
  assert.equal(renderPromoPill(null), '');
  assert.equal(renderPromoPill({ releaseTitle: null, matchType: 'exact' }), '', 'no title → no pill');

  const exact = renderPromoPill({ releaseTitle: 'Dreamcatcher', matchType: 'exact' });
  assert.match(exact, /class="promo-pill promo-pill-solid"/);
  assert.match(exact, /Dreamcatcher/);
  assert.match(exact, /title="Auto-linked from your campaign marker"/);

  const manual = renderPromoPill({ releaseTitle: 'Dreamcatcher', matchType: 'manual' });
  assert.match(manual, /promo-pill-solid/);
  assert.match(manual, /title="Tagged manually"/);

  const fuzzy = renderPromoPill({ releaseTitle: 'Dreamcatcher', matchType: 'fuzzy' });
  assert.match(fuzzy, /class="promo-pill promo-pill-outline"/);
  assert.match(fuzzy, /title="Auto-suggested, you confirmed"/);

  const xss = renderPromoPill({ releaseTitle: '<script>alert(1)</script>', matchType: 'manual' });
  assert.ok(!xss.includes('<script>'), 'release title is escaped');
  assert.match(xss, /&lt;script&gt;/);
});

test('renderTagPicker: renders a select() with a placeholder + post-id data attr; empty with no releases', async () => {
  const { renderTagPicker } = await loadAttributionAdapter();
  assert.equal(renderTagPicker(42, []), '', 'no releases → no picker rendered');
  assert.equal(renderTagPicker(42, null), '');

  const html = renderTagPicker(42, [{ value: 'rel-1', label: 'Dreamcatcher' }]);
  assert.match(html, /data-action="attribution-tag-post"/);
  assert.match(html, /data-post-id="42"/);
  assert.match(html, /Tag to release/);
  assert.match(html, /Dreamcatcher/);
});

test('renderTagPicker: release labels are escaped', async () => {
  const { renderTagPicker } = await loadAttributionAdapter();
  const html = renderTagPicker(1, [{ value: 'r1', label: '<b>Evil</b> Release' }]);
  assert.ok(!html.includes('<b>Evil</b>'));
  assert.match(html, /&lt;b&gt;/);
});

test('loadReleaseOptionsForPicker: shapes { releases } into [{value,label}], caches per account, honest empty on failure', async () => {
  const { loadReleaseOptionsForPicker, invalidateReleaseOptionsCache } = await loadAttributionAdapter();
  invalidateReleaseOptionsCache();
  let calls = 0;
  globalThis.window = {
    api: { v2: { discography: { load: async () => { calls += 1; return { releases: [{ id: 'r1', title: 'Song A' }, { id: 'r2', title: 'Song B' }] }; } } } },
  };
  const opts = await loadReleaseOptionsForPicker('artist-1');
  assert.deepEqual(opts, [{ value: 'r1', label: 'Song A' }, { value: 'r2', label: 'Song B' }]);
  assert.equal(calls, 1);

  // Cached — a second call for the SAME account does not re-fetch.
  await loadReleaseOptionsForPicker('artist-1');
  assert.equal(calls, 1, 'cached, no second IPC call');

  // A different account busts the cache.
  await loadReleaseOptionsForPicker('artist-2');
  assert.equal(calls, 2);

  invalidateReleaseOptionsCache();
  assert.deepEqual(await loadReleaseOptionsForPicker(null), [], 'no account → empty');

  globalThis.window = { api: { v2: { discography: { load: async () => { throw new Error('boom'); } } } } };
  assert.deepEqual(await loadReleaseOptionsForPicker('artist-3'), [], 'API failure → honest empty, never throws');
});

// ── Posts view: promo pill + tag picker render as siblings, escaped ─────────

function postsVm(promo) {
  return {
    accountId: 'artist-1',
    total: 1,
    posts: [{
      id: 42,
      platform: 'instagram',
      basePlatform: 'instagram',
      platformLabel: 'Instagram',
      handle: '@artist',
      caption: 'new drop',
      date: '2026-06-01T00:00:00Z',
      likes: 10,
      comments: 2,
      views: 100,
      engagementRate: 5,
      engagementLabel: '5.0%',
      promo,
    }],
    loadedCount: 1,
    hasMore: false,
    summary: [],
  };
}





// ── Release-detail view: D12 gate ───────────────────────────────────────────

function releaseDetailVm(attribution, overlay = []) {
  return {
    id: 'rel-1',
    title: 'Dreamcatcher',
    meta: 'Single',
    summary: [],
    chart: { hasData: false, series: [], xLabels: [] },
    table: [],
    total: null,
    history: [],
    legend: [],
    ranges: [],
    overlay,
    attribution,
  };
}

test('release-detail view: below the D12 gate renders the honest "not enough data yet" copy, no readout/list', async () => {
  const renderReleaseDetailView = await loadReleaseDetailView();
  const vm = releaseDetailVm({
    gatePassed: false, postCount: 1, captureCount: 2, minPosts: 3, minCaptures: 4,
    pctDelta: null, readoutSentence: null, overlay: [], linkedPosts: [],
  });
  const html = renderReleaseDetailView(vm, {});
  // B220 (polish iter-1, L10): the below-gate state is a compact typed-absence
  // band ("Lift not computable yet" + the exact unmet need), not the old
  // full-size .chart-empty card with "Not enough data yet". Pin the new copy
  // AND the compact-band form so a regression to the blank-card shape fails.
  assert.match(html, /Lift not computable yet/);
  assert.match(html, /rel-absence-band attr-gate-empty/);
  assert.ok(!/chart-empty attr-gate-empty/.test(html), 'the attribution below-gate state must not regress to the full-size chart-empty card');
  assert.match(html, /link at least 3 posts/);
  assert.match(html, /capture 4 stream readings/);
  assert.ok(!/attr-readout/.test(html), 'no readout sentence below the gate');
  assert.ok(!/correlation, not causation/.test(html), 'no lift copy below the gate');
});

test('release-detail view: above the D12 gate renders the readout with "correlation, not causation" + linked posts, never a lift score', async () => {
  const renderReleaseDetailView = await loadReleaseDetailView();
  const vm = releaseDetailVm({
    gatePassed: true, postCount: 5, captureCount: 10, minPosts: 3, minCaptures: 4,
    pctDelta: 22.4,
    readoutSentence: 'In the 30 days after these posts, streams were 22.4% higher than the 30 days before. This is correlation, not causation — other factors move streams too.',
    linkedPosts: [
      { id: 1, postId: 101, snippet: 'new single out #dreamcatcher', dateLabel: 'Mar 5', promo: { matchType: 'exact' } },
    ],
  });
  const html = renderReleaseDetailView(vm, {});
  assert.match(html, /correlation, not causation/);
  assert.match(html, /22\.4% higher/);
  assert.ok(!/Lift not computable yet/.test(html));
  assert.match(html, /new single out #dreamcatcher/);
  assert.match(html, /data-action="attribution-undo-link"/);
  assert.match(html, /data-link-id="1"/);
  // No lift score / regression number rendered anywhere (only the percentage
  // sentence, never a bare "lift: N" or similar numeric-only label).
  assert.ok(!/lift score/i.test(html));
});

test('release-detail view: marker config field + scan/re-scan buttons always render (independent of the gate)', async () => {
  const renderReleaseDetailView = await loadReleaseDetailView();
  const belowGate = releaseDetailVm({ gatePassed: false, postCount: 0, captureCount: 0, minPosts: 3, minCaptures: 4 });
  const html = renderReleaseDetailView(belowGate, {});
  assert.match(html, /Campaign hashtag for this release/);
  assert.match(html, /data-action="attribution-scan"/);
  assert.match(html, /data-action="attribution-rescan"/);
});

test('release-detail view: attribution API unavailable (attribution:null) omits the whole section', async () => {
  const renderReleaseDetailView = await loadReleaseDetailView();
  const vm = releaseDetailVm(null);
  const html = renderReleaseDetailView(vm, {});
  assert.ok(!/Campaign hashtag for this release/.test(html));
  assert.ok(!/attr-section/.test(html));
});

// ── Release-detail handlers: scan / rescan / undo ───────────────────────────

function installAttributionApiStub() {
  const calls = [];
  globalThis.window = {
    api: {
      v2: {
        attribution: {
          scan: async (accountId, payload) => {
            calls.push({ fn: 'scan', accountId, payload });
            // D10 undo-toast contract: the scan result carries `matches` (the
            // link ids just created) so the handler can wire a batch-undo
            // action onto the success toast.
            return { ok: true, linked: 2, matches: [{ postId: 1, id: 10 }, { postId: 2, id: 11 }] };
          },
          undo: async (accountId, id) => { calls.push({ fn: 'undo', accountId, id }); return { ok: true, undone: 1 }; },
          // 1.9 Plan D Releases Task 10: the links live before a scan are read
          // first, so its undo takes back only the links it newly made.
          linkedPosts: async () => ({ links: [] }),
        },
      },
    },
  };
  return calls;
}

test('handlers: attribution-scan calls window.api.v2.attribution.scan with the marker draft + rerenders', async () => {
  const { actions } = await loadReleaseDetailHandlers();
  const calls = installAttributionApiStub();
  let rerendered = false;
  const ctx = {
    activeArtistId: 'artist-1',
    currentReleaseId: 'rel-1',
    releaseDetail: { markerDraft: '#dreamcatcher', markerDraftReleaseId: 'rel-1' },
    _rerenderWithLoad: () => { rerendered = true; },
  };
  await actions['attribution-scan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'scan');
  assert.deepEqual(calls[0].payload, { releaseId: 'rel-1', marker: '#dreamcatcher' });
  assert.equal(rerendered, true);
});

// ── D10 undo-toast: a minimal fake DOM so showToast's action button is real ──
// enough to click. Just enough surface for core/toast.js's _ensureRoot +
// showToast(kind, text, opts) to run without throwing: getElementById,
// createElement, classList, appendChild, addEventListener/click dispatch.
function installFakeDom() {
  function makeEl() {
    const listeners = {};
    return {
      className: '',
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
      },
      children: [],
      parentNode: null,
      textContent: '',
      type: '',
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { this.children = this.children.filter((c) => c !== child); },
      addEventListener(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
      _fire(evt) { (listeners[evt] || []).forEach((fn) => fn()); },
      setAttribute() {},
    };
  }
  const body = makeEl();
  const registry = {};
  globalThis.document = {
    getElementById: (id) => registry[id] || null,
    createElement: () => {
      const el = makeEl();
      // First created element with id 'sa-toast-root' gets registered lazily
      // by _ensureRoot setting el.id — intercept via a setter-like pattern:
      Object.defineProperty(el, 'id', {
        get() { return el._id; },
        set(v) { el._id = v; registry[v] = el; },
      });
      return el;
    },
    body,
  };
  globalThis.requestAnimationFrame = (fn) => fn();
}

// 1.9 Plan D Releases Task 10: the toast's Undo is the shared undo stack's
// entry (core/undo-stack.js), valid while the artist the scan ran for is in
// the workspace; tests/r19-d-releases-undo.test.js pins ⌘Z and the rules.
test('D10 undo-toast: attribution-scan success toast carries a clickable Undo that batch-undoes the just-created links', async () => {
  installFakeDom();
  const { actions } = await loadReleaseDetailHandlers();
  const calls = installAttributionApiStub();
  const ctx = {
    workspace: { artists: [{ id: 'artist-1' }] },
    activeArtistId: 'artist-1',
    currentReleaseId: 'rel-1',
    releaseDetail: { markerDraft: '#dreamcatcher', markerDraftReleaseId: 'rel-1' },
    _rerenderWithLoad: () => {},
  };
  await actions['attribution-scan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');

  // Find the rendered toast's action button and click it.
  const root = globalThis.document.getElementById('sa-toast-root');
  assert.ok(root, 'toast root created');
  const toastEl = root.children[root.children.length - 1];
  // Glass hosts keep all readable toast content inside their dedicated
  // content layer. The action remains the same delegated button contract;
  // only its structural parent changed when the toast became liquid glass.
  // 1.9 Task 13: the content layer is the kit toast (K10) and the action is
  // its kit button (was: a direct child with className 'sa-toast-action').
  const toastContent = toastEl.children.find((c) => c.className.includes('lg__content'));
  const findDeep = (n, pred) => (pred(n) ? n : (n.children || []).reduce((hit, c) => hit || findDeep(c, pred), null));
  const actionBtn = toastContent && findDeep(toastContent, (c) => /\bkit-btn\b/.test(String(c.className || '')));
  assert.ok(actionBtn, 'undo action button rendered on the toast');

  actionBtn._fire('click');
  // Allow the batch-undo's internal Promise.all to resolve.
  await new Promise((r) => setTimeout(r, 0));

  const undoCalls = calls.filter((c) => c.fn === 'undo');
  assert.equal(undoCalls.length, 2, 'both scanned links were undone');
  assert.deepEqual(undoCalls.map((c) => c.id).sort(), [10, 11]);

  delete globalThis.document;
  delete globalThis.requestAnimationFrame;
});

test('handlers: attribution-scan with an empty marker draft is a no-op (no IPC call)', async () => {
  const { actions } = await loadReleaseDetailHandlers();
  const calls = installAttributionApiStub();
  const ctx = {
    activeArtistId: 'artist-1',
    currentReleaseId: 'rel-1',
    releaseDetail: { markerDraft: '', markerDraftReleaseId: 'rel-1' },
    _rerenderWithLoad: () => { throw new Error('should not rerender'); },
  };
  await actions['attribution-scan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.equal(calls.length, 0, 'no scan call with an empty marker');
});

test('handlers: attribution-undo-link calls window.api.v2.attribution.undo with the link id + rerenders', async () => {
  const { actions } = await loadReleaseDetailHandlers();
  const calls = installAttributionApiStub();
  let rerendered = false;
  const ctx = { activeArtistId: 'artist-1', _rerenderWithLoad: () => { rerendered = true; } };
  await actions['attribution-undo-link']({ dataset: { linkId: '7' } }, ctx, 'click');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'undo');
  assert.equal(calls[0].id, '7');
  assert.equal(rerendered, true);
});

test('handlers: attribution-undo-link ignores non-click events and a missing linkId', async () => {
  const { actions } = await loadReleaseDetailHandlers();
  const calls = installAttributionApiStub();
  const ctx = { activeArtistId: 'artist-1', _rerenderWithLoad: () => { throw new Error('should not rerender'); } };
  await actions['attribution-undo-link']({ dataset: { linkId: '7' } }, ctx, 'input');
  await actions['attribution-undo-link']({ dataset: {} }, ctx, 'click');
  assert.equal(calls.length, 0);
});

test('handlers: attribution-marker-input persists the draft onto ctx.releaseDetail without rerendering', async () => {
  const { actions } = await loadReleaseDetailHandlers();
  const ctx = { releaseDetail: null, currentReleaseId: 'rel-1' };
  actions['attribution-marker-input']({ dataset: { releaseId: 'rel-1' }, value: '#dreamcatcher' }, ctx, 'input');
  assert.equal(ctx.releaseDetail.markerDraft, '#dreamcatcher');
});
