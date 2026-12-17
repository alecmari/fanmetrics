// Transient material contract — foreground overlays must be real engine hosts,
// not merely opaque dialogs carrying a decorative class.  This stays source
// level because the app's renderer is deliberately HTML-string based, while
// the runtime scan is covered by the existing glass engine tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const MARKUP_HOSTS = [
  // 2026-09-25 optimize-16 w1e: the artist modal became the Accounts & history sheet; artist-modal.js is a re-export of it.
  ['artist modal', 'renderer/social/overlays/accounts-history.js', /am-modal lg lg--overlay" data-glass/, /lg__content am-modal__content/],
  ['import modal', 'renderer/social/overlays/import-csv.js', /imp-modal lg lg--overlay" data-glass/, /lg__content imp-modal__content/],
  // 1.9 Plan A: the post drawer case went with layout/post-drawer.js (unreachable, removed).
  // 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view}.js (deleted runtime orphan)
  ['log pitch modal', 'renderer/social/screens/music/pitching/view.js', /lp-modal lg lg--overlay" data-glass/, /lg__content lp-modal__content/],
  ['approval digest drawer', 'renderer/social/screens/music/pitching/view.js', /pd-digest-drawer lg lg--overlay" data-glass/, /lg__content pd-digest-drawer__content/],
  ['pinned Lens', 'renderer/social/components/lens.js', /lens lg lg--overlay" data-glass/, /lg__content lens__content/],
  // 1.9 Plan D Content Task 4: the content account menu went with the toolbar menus (the K4 filter field).
];

test('every named HTML-string transient is a mounted overlay host with one content layer', () => {
  for (const [name, file, host, content] of MARKUP_HOSTS) {
    const source = read(file);
    assert.match(source, host, `${name} carries the canonical overlay host and data-glass marker`);
    assert.match(source, content, `${name} keeps visible content above engine layers`);
  }
});

test('imperative notification and confirm surfaces scan after connecting their hosts', () => {
  const toast = read('renderer/social/core/toast.js');
  const status = read('renderer/social/layout/status-rail.js');
  for (const [name, source] of [['toast/confirm', toast], ['status card', status]]) {
    assert.match(source, /lg lg--overlay/, `${name} uses the canonical overlay tier`);
    assert.match(source, /lg__content/, `${name} has a content layer before glass mount`);
    assert.match(source, /glassScan\(\)/, `${name} scans after its DOM host exists`);
  }
  // 1.9 Plan B Task 10: the confirm dialog is the kit modal (K11), opaque on
  // the overlay plane, so it no longer carries a glass content layer of its
  // own (was: /sa-confirm-dialog__content/). Toasts keep theirs (above).
  assert.match(toast, /kitModal\(\{/, 'confirm draws the kit modal');
  assert.match(status, /sa-status-card__content/, 'status card retains its update-owned content layer');
});


test('transient styling delegates glass-off and reduced-transparency fallback to the canonical engine', () => {
  const ownedCss = [
    'renderer/social/styles/10-lens.css',
    'renderer/social/styles/20-content.css',
    'renderer/social/styles/20-import-csv.css',
    'renderer/social/styles/20-playlisting.css',
    'renderer/social/styles/20-post-detail.css',
    'renderer/social/styles/20-team.css',
    'renderer/social/styles/30-artist-modal.css',
    'renderer/social/styles/95-status-rail.css',
    'renderer/social/styles/95-toast.css',
  ];
  for (const file of ownedCss) {
    const source = read(file);
    assert.doesNotMatch(source, /data-glass="off"|prefers-reduced-transparency/, `${file} does not fork the shared matte resolver`);
  }
});
