'use strict';

// ---------------------------------------------------------------------------
// U20 (1.6) — MENU-BAR HEADLINE + MAC NOTIFICATIONS.
// Owner approval: "A menu-bar headline number, plus Mac notifications for
// findings that reach the bell."
//
// WHAT IT DOES
//   * A macOS menu-bar item: a template glyph plus a SHORT title — the active
//     artist's lead streaming service and its change in ITS OWN window
//     ("Spotify ▲ 5k"), from presentation/weekly-streams.js per service
//     (figures.serviceWeeks). No figure → icon only (absent ≠ 0).
//     Tooltip: "Elias Thorne · Spotify streams · Sep 12 → Sep 20, 8 days: +4,963".
//     Menu (w2b2 u211, 2026-09-25): per artist, one streams row per service
//     (own window, both dates, "vs" the week before only when that week is a
//     clean like-for-like week), then one audience row per account led by its
//     persona ("Elias Thorne III · Instagram followers: +8,851 (Sep 14 → Sep
//     21)"); on writer Macs only, the read-only Captures line (G-MB); then
//     "Open Fanmetrics", "Quit". Every artist row opens that artist in
//     the app (nav push, below).
//   * One macOS notification per artist per pass for NEW bell findings
//     (notifier.js), gated by settings.notificationsEnabled === true (the Settings switch) and
//     silent while the app is focused (the in-app bell covers it).
//
// WHAT IT NEVER DOES
//   * No collection, no network, no scheduler/scraper involvement. Every read
//     is a local SQLite read through the existing read models. The only write
//     is menubar-notified.json (atomic).
//   * No invoke handlers. ONE push (w2b2 u211): CHANNELS.NAV.OPEN_ARTIST_AT
//     {artistId, route} to the main window when a notification or an artist
//     row is clicked; the renderer forwards it to app.js openArtistAtTarget
//     (the same door the bell uses). The push is held until the renderer's
//     <html data-sa-nav-ready> stamp says it is listening (NAV HANDSHAKE).
//     No writes to the findings tables. No dock bounce.
//
// WHEN IT REFRESHES
//   * A cheap change-signature query every minute (MAX over a few indexed
//     columns of local tables: finding decisions, release metric points,
//     daily snapshots, account count). A changed signature — a findings pass,
//     a CSV/sync import, a capture — triggers a full refresh + notification
//     pass. A full refresh also runs every 30 minutes regardless.
//   * The title is re-derived (from cache) when an app window loses focus, so
//     switching artist in the app moves the headline without a DB round-trip.
//
// ACTIVE ARTIST
//   The renderer keeps the last-selected artist in its own localStorage
//   (`sa_artist`, renderer/social/state/index.js). Main reads that single key
//   from its own window (a constant expression, no renderer round-trip over
//   IPC) and caches it; when unavailable it falls back to the workspace read
//   model's first artist (ordered by reach).
// ---------------------------------------------------------------------------

const path = require('path');

const fmt = require('./format');
const figures = require('./figures');
const { CHANNELS } = require('../ipc-contract');
const { createTrayImage } = require('./tray-icon');
const { runNotificationPass } = require('./notifier');
const { notifiedPath } = require('./notified-store');
const { runStatusNotifyPass, statusNotifiedPath } = require('./status-notify');
// 1.7 U11a — the Friday digest timer (digest-timer.js), started by initMenuBar only.
const { createDigestTimer } = require('./digest-timer');
const { digestStorePath } = require('./digest-store');
const { sendDigestOpen, setPendingDigest } = require('../ipc/digest-handlers');

const POLL_MS = 60 * 1000;
const FULL_REFRESH_MS = 30 * 60 * 1000;
const FIRST_REFRESH_DELAY_MS = 8 * 1000;
// perf U1: the boot refresh reads every artist's headline, queue, findings and
// Status in main. It waits for the Mac to be idle (no input for
// FIRST_IDLE_MS) so it never lands under the owner's first clicks; it is
// re-checked every FIRST_IDLE_RETRY_MS and runs anyway after FIRST_IDLE_CAP_MS.
// Without a power monitor (tests, non-Electron) it runs at once, as before.
const FIRST_IDLE_MS = 2 * 1000;
const FIRST_IDLE_RETRY_MS = 2 * 1000;
const FIRST_IDLE_CAP_MS = 60 * 1000;
const ACTIVE_ARTIST_JS = "(function(){try{return localStorage.getItem('sa_artist')}catch(e){return null}})()";
// G-MB: the renderer stamps its ONE derived collect role on <html>
// (renderer/social/state/collect-role.js applyCollectRoleAttr). The Captures
// line is shown only when that stamp says 'writer'; unread → hidden.
const COLLECT_ROLE_JS = "(function(){try{return document.documentElement.dataset.collectRole||null}catch(e){return null}})()";
// NAV HANDSHAKE (w2b2 u211 fix round, 2026-09-25). A click with the window
// closed opens a fresh window whose renderer subscribes to the nav push only
// at the end of initSocialApp (after the workspace, role, activity and route
// awaits), and a live window can still be inside that boot. A push sent
// before the subscription is lost, so the click is held as ONE pending
// target and delivered only once the renderer says it is listening: app.js
// stamps <html data-sa-nav-ready="1"> in the same step that subscribes. Main
// probes that stamp (a constant expression, like the two reads above) every
// NAV_RETRY_MS while the page is not ready, for at most NAV_MAX_TRIES tries
// (~60 s), then gives up — the app is already in front, the old behaviour.
// A newer click replaces an older pending one.
const NAV_READY_JS = "(function(){try{return document.documentElement.dataset.saNavReady||null}catch(e){return null}})()";
const NAV_RETRY_MS = 250;
const NAV_MAX_TRIES = 240;
const PROBE_TIMEOUT_MS = 1500;
const AUDIENCE_ROWS = 4;

function _log() {
  try { return require('electron-log'); } catch (_) { return { info() {}, warn() {}, debug() {} }; }
}

// ── the stream lanes' ONE builder ───────────────────────────────────────────
// The menu bar measures each service over the lanes the Music catalog and the
// Sheets Streams tab use (electron/sheets-sync.js streamLanes: alias,
// artist-wide Apple verdicts, per-release normalizer, phantom/husk hygiene),
// never a copy of its own. Production export only (2026-09-27 W2
// integration: the interim fallback to the module's test export is gone).
function laneBuilder(ss) {
  return ss && typeof ss.streamLanes === 'function' ? ss.streamLanes : null;
}

// ── default local-DB readers (overridable for tests) ────────────────────────

function defaultReaders() {
  return {
    listArtists(settings) {
      const { loadWorkspace } = require('../v2/read-models/workspace-read-model');
      const ws = loadWorkspace({ settings }) || {};
      const artists = Array.isArray(ws.artists) ? ws.artists : [];
      return artists
        .filter((a) => a && typeof a.id === 'string')
        .map((a) => ({ id: a.id, name: typeof a.name === 'string' ? a.name : '' }));
    },
    // w2b2 u211 (2026-09-25): raw inputs only; figures.js decides.
    //   streamLanes  — the artist's release × service lanes, built exactly as
    //                  the Music catalog and the Sheets Streams tab build them
    //                  (sheets-sync streamLanes: alias, artist-wide Apple
    //                  verdicts, per-release normalizer, phantom/husk hygiene);
    //   followerCards — dashboard platformCards (change7d = audience-change);
    //   personaByKey — account_platforms.platform_key → persona name.
    headline(accountId) {
      const { loadDashboard } = require('../v2/read-models/dashboard-read-model');
      const { tryDb } = require('../v2/db/helpers/db-safe');
      const db = tryDb();
      let streamLanes = [];
      try {
        const build = laneBuilder(require('../sheets-sync'));
        const today = new Date().toISOString().slice(0, 10); // future-dated-import guard only
        if (db && build) streamLanes = (build(db, accountId, today) || {}).lanes || [];
      } catch (_) { streamLanes = []; }
      let cards = [];
      try {
        const dash = loadDashboard(accountId);
        cards = dash && Array.isArray(dash.platformCards) ? dash.platformCards : [];
      } catch (_) { cards = []; }
      const personaByKey = {};
      try {
        const rows = db ? db.prepare(
          `SELECT ap.platform_key AS k, p.name AS n
             FROM account_platforms ap
             LEFT JOIN personas p ON p.id = ap.persona_id
            WHERE ap.account_id = ?`
        ).all(accountId) : [];
        for (const r of rows) if (typeof r.n === 'string' && r.n) personaByKey[r.k] = r.n;
      } catch (_) { /* no persona table → the artist's name leads */ }
      return { streamLanes, followerCards: cards, personaByKey };
    },
    captureQueue() {
      const cq = require('../v2/read-models/presentation/collection/capture-queue');
      return cq.loadCaptureQueue({});
    },
    loadFindings(accountId) {
      const { loadFindings } = require('../v2/read-models/findings-read-model');
      return loadFindings(accountId);
    },
    // 1.6 B5: the red Status rows as [{ key, line }] (status-read-model
    // problemsOf), for the once-a-day Mac notification. Only inside Electron:
    // outside it (tests) there is no app, database or updater to read.
    async statusProblems(role) {
      if (!process.versions || !process.versions.electron) return [];
      const { getStatusService } = require('../status-service');
      const { problemsOf } = require('../v2/read-models/status-read-model');
      const status = await getStatusService().loadStatus({ role: role === 'reader' ? 'reader' : 'writer' });
      return problemsOf(status, { role: role === 'reader' ? 'reader' : 'writer' });
    },
    signature() {
      const { tryDb } = require('../v2/db/helpers/db-safe');
      const db = tryDb();
      if (!db) return null;
      const one = (sql) => {
        try { const r = db.prepare(sql).get(); return r ? String(r.v) : '-'; } catch (_) { return '-'; }
      };
      return [
        one("SELECT COALESCE(MAX(decided_at), '') AS v FROM finding_notifications"),
        one('SELECT COALESCE(MAX(id), 0) AS v FROM release_metric_points'),
        one('SELECT COALESCE(MAX(rowid), 0) AS v FROM daily_snapshots'),
        one('SELECT COUNT(*) AS v FROM accounts WHERE archived_at IS NULL'),
      ].join('|');
    },
  };
}

function defaultLoadSettings() {
  try {
    const { loadSettings } = require('../store/settings-store');
    return loadSettings() || {};
  } catch (_) {
    return {};
  }
}

// ── controller ──────────────────────────────────────────────────────────────

/**
 * createMenuBar(deps) → controller. Pure wiring over injected Electron parts
 * so the whole thing runs under node:test with fakes.
 *
 * @param {object} deps
 * @param {object} deps.electron        { Tray, Menu, Notification, nativeImage, app, BrowserWindow }
 * @param {()=>object|null} deps.getMainWindow
 * @param {()=>object|null} [deps.openWindow]  create the window when none exists
 * @param {string} deps.userDataDir
 * @param {object} [deps.readers]       overrides for defaultReaders()
 * @param {()=>object} [deps.loadSettings]
 * @param {object} [deps.timers]        { setInterval, clearInterval, setTimeout, clearTimeout }
 * @param {()=>Date} [deps.now]
 * @param {boolean} [deps.enableDigest]  start the Friday digest timer (initMenuBar only)
 * @param {(args)=>object} [deps.composeDigest] test seam for the digest compose
 * @param {Function} [deps.writer]      atomic-write seam for the notified store
 */
function createMenuBar(deps) {
  const log = deps.log || _log();
  const E = deps.electron;
  const readers = { ...defaultReaders(), ...(deps.readers || {}) };
  const loadSettings = deps.loadSettings || defaultLoadSettings;
  const timers = deps.timers || { setInterval, clearInterval, setTimeout, clearTimeout };
  const now = deps.now || (() => new Date());
  const storePath = notifiedPath(deps.userDataDir);

  const st = {
    tray: null,
    image: null,
    artists: [],          // [{id,name}]
    headlines: new Map(), // id → {artistName, services[], audience[]}
    role: null,           // 'writer' | 'reader' | null (unread) — G-MB
    captures: null,       // figures.captureSummary() | null
    settings: {},
    activeId: null,
    lastSig: null,
    pollTimer: null,
    fullTimer: null,
    firstTimer: null,
    refreshing: null,
    stopped: false,
    live: new Set(),      // Notification refs, so click handlers survive GC
    lastPass: null,
    lastStatusPass: null,
    pendingNav: null,     // { payload, tries } — the one click not yet delivered
    navTimer: null,
    navBusy: false,
  };

  const year = () => now().getFullYear();

  function focusApp() {
    if (process.env.SA_UNATTENDED === '1') return; // test runs never take focus
    try {
      let win = deps.getMainWindow ? deps.getMainWindow() : null;
      if ((!win || (win.isDestroyed && win.isDestroyed())) && deps.openWindow) win = deps.openWindow();
      if (win && !(win.isDestroyed && win.isDestroyed())) {
        if (win.isMinimized && win.isMinimized()) win.restore();
        if (win.show) win.show();
        if (win.focus) win.focus();
      }
      if (E.app && typeof E.app.focus === 'function') E.app.focus({ steal: true });
    } catch (e) {
      log.warn('[menubar] focus failed:', e && e.message);
    }
  }

  /**
   * The notification / menu-row click (w2b2 u211): bring the app forward,
   * then push {artistId, route} to the main window (CHANNELS.NAV.
   * OPEN_ARTIST_AT). The renderer forwards it to openArtistAtTarget — the
   * artist switch with its per-artist reset, then the route (a reader is
   * never sent to a writer-only screen). The push is held until the renderer
   * has subscribed (NAV HANDSHAKE above), so a click that opens the window,
   * or lands while the renderer is still booting, is not lost. Returns the
   * payload it will deliver.
   */
  function openArtistAt(target) {
    const payload = {
      artistId: target && typeof target.artistId === 'string' && target.artistId ? target.artistId : null,
      route: target && typeof target.route === 'string' && target.route ? target.route : 'today',
    };
    focusApp();
    // 1.7 U11a (critic C1): a digest banner's id rides beside the route, never
    // inside it; it is pushed as digest:open right after the route lands.
    const digestId = target && typeof target.digestId === 'string' && target.digestId ? target.digestId : null;
    st.pendingNav = { payload, tries: 0, digestId };
    // Remembered in main until a renderer claims it (digest:load { pending })
    // so the sheet opens even when no digest:open subscriber exists yet.
    if (digestId) setPendingDigest(digestId);
    if (st.navTimer) { try { timers.clearTimeout(st.navTimer); } catch (_) { /* */ } st.navTimer = null; }
    deliverNav();
    return payload;
  }

  function _mainWc() {
    const win = deps.getMainWindow ? deps.getMainWindow() : null;
    return win && !(win.isDestroyed && win.isDestroyed()) ? win.webContents : null;
  }

  function _retryNav() {
    const p = st.pendingNav;
    if (!p || st.stopped) return;
    if (p.tries >= NAV_MAX_TRIES) {
      st.pendingNav = null;
      log.warn('[menubar] open-artist-at: the window never became ready; the app was only brought forward');
      return;
    }
    st.navTimer = timers.setTimeout(() => { st.navTimer = null; deliverNav(); }, NAV_RETRY_MS);
  }

  /** Deliver the pending click once the renderer is listening; else retry. */
  async function deliverNav() {
    if (st.navBusy || !st.pendingNav) return;
    st.navBusy = true;
    const p = st.pendingNav;
    p.tries += 1;
    let ready = false;
    let wc = null;
    try {
      wc = _mainWc();
      const loading = !!(wc && typeof wc.isLoading === 'function' && wc.isLoading());
      if (wc && !loading && typeof wc.send === 'function' && typeof wc.executeJavaScript === 'function') {
        const v = await Promise.race([
          wc.executeJavaScript(NAV_READY_JS, false),
          new Promise((r) => timers.setTimeout(() => r(null), PROBE_TIMEOUT_MS)),
        ]);
        ready = v === '1';
      }
    } catch (_) { ready = false; }
    st.navBusy = false;
    // A newer click replaced this one while the probe ran: deliver that one.
    if (st.pendingNav !== p) { deliverNav(); return; }
    if (ready && wc && _mainWc() === wc) {
      st.pendingNav = null;
      try { wc.send(CHANNELS.NAV.OPEN_ARTIST_AT, p.payload); } catch (e) { log.warn('[menubar] open-artist-at send failed:', e && e.message); }
      if (p.digestId) sendDigestOpen(wc, p.digestId);
      return;
    }
    _retryNav();
  }

  function isAppFocused() {
    try {
      if (E.BrowserWindow && typeof E.BrowserWindow.getFocusedWindow === 'function') {
        return !!E.BrowserWindow.getFocusedWindow();
      }
      const win = deps.getMainWindow ? deps.getMainWindow() : null;
      return !!(win && !(win.isDestroyed && win.isDestroyed()) && win.isFocused && win.isFocused());
    } catch (_) {
      return false;
    }
  }

  function postNotification({ title, subtitle, body, accountId, route, digestId }) {
    if (!E.Notification) return;
    if (typeof E.Notification.isSupported === 'function' && !E.Notification.isSupported()) return;
    const n = new E.Notification(subtitle ? { title, subtitle, body, silent: false } : { title, body, silent: false });
    st.live.add(n);
    const drop = () => st.live.delete(n);
    if (typeof n.on === 'function') {
      n.on('click', () => { drop(); openArtistAt({ artistId: accountId || null, route: route || 'today', digestId }); });
      n.on('close', drop);
    }
    n.show();
    // Bounded: never hold more than a handful of refs.
    if (st.live.size > 20) st.live.delete(st.live.values().next().value);
  }

  async function resolveActiveId() {
    const ids = new Set(st.artists.map((a) => a.id));
    try {
      const win = deps.getMainWindow ? deps.getMainWindow() : null;
      const wc = win && !(win.isDestroyed && win.isDestroyed()) ? win.webContents : null;
      if (wc && typeof wc.executeJavaScript === 'function') {
        const v = await Promise.race([
          wc.executeJavaScript(ACTIVE_ARTIST_JS, false),
          new Promise((r) => timers.setTimeout(() => r(null), PROBE_TIMEOUT_MS)),
        ]);
        if (typeof v === 'string' && ids.has(v)) st.activeId = v;
      }
    } catch (_) { /* keep the cached id */ }
    if (!st.activeId || !ids.has(st.activeId)) st.activeId = st.artists.length ? st.artists[0].id : null;
    await resolveRole();
    return st.activeId;
  }

  // G-MB: the Captures line is for writer Macs. Read the renderer's own
  // derived role; keep the last answer when the window is unavailable.
  async function resolveRole() {
    try {
      const win = deps.getMainWindow ? deps.getMainWindow() : null;
      const wc = win && !(win.isDestroyed && win.isDestroyed()) ? win.webContents : null;
      if (wc && typeof wc.executeJavaScript === 'function') {
        const v = await Promise.race([
          wc.executeJavaScript(COLLECT_ROLE_JS, false),
          new Promise((r) => timers.setTimeout(() => r(null), PROBE_TIMEOUT_MS)),
        ]);
        if (v === 'writer' || v === 'reader') st.role = v;
      }
    } catch (_) { /* keep the cached role */ }
    return st.role;
  }

  // G-MB (fix round 2026-09-25): the queue is read whenever the Mac is known
  // to be a writer and the line is not yet held — not only inside a full
  // refresh — so a role stamped after the 8 s boot refresh still shows the
  // line at the next blur or minute tick, not 30 minutes later. A reader (or
  // the switch off) clears it. Returns true when the held line changed.
  function syncCaptures(settings) {
    const before = st.captures;
    const allowed = st.role === 'writer' && !(settings && settings.menuBarCaptures === false)
      && typeof readers.captureQueue === 'function';
    if (!allowed) st.captures = null;
    else if (!st.captures) {
      try { st.captures = figures.captureSummary(readers.captureQueue()); } catch (_) { st.captures = null; }
    }
    return st.captures !== before;
  }

  function ensureTray() {
    if (st.tray) return st.tray;
    if (!st.image) st.image = createTrayImage(E.nativeImage);
    if (!st.image) {
      log.warn('[menubar] tray icon unavailable; menu-bar item not shown');
      return null;
    }
    st.tray = new E.Tray(st.image);
    return st.tray;
  }

  function destroyTray() {
    if (!st.tray) return;
    try { st.tray.destroy(); } catch (_) { /* already gone */ }
    st.tray = null;
  }

  function buildMenuTemplate(settings) {
    const items = [];
    const withData = st.artists.filter((a) => {
      const h = st.headlines.get(a.id);
      // An artist with no weekly figure but a lifetime (its only service rounds
      // its counts, D14) stays: its lifetime still shows.
      return h && ((h.services && (h.services.length || (h.services.combined && h.services.combined.lifetime != null)))
        || (h.audience && h.audience.length));
    });
    for (const a of withData) {
      const h = st.headlines.get(a.id);
      const open = (route) => () => openArtistAt({ artistId: a.id, route });
      // Every artist row is a door into the app at that artist (w2b2 u211).
      items.push({ label: (a.id === st.activeId ? '● ' : '') + (a.name || 'Unnamed artist'), click: open('today') });
      // Combined "this is how many streams we got" first, then each service.
      for (const line of fmt.streamLines(h.services || [])) {
        items.push({ label: '   ' + line, click: open('music') });
      }
      const aud = fmt.audienceLines(h.audience || [], AUDIENCE_ROWS);
      for (const line of aud.lines) items.push({ label: '   ' + line, click: open('today') });
      if (aud.more) {
        items.push({ label: '   ' + aud.more + ' more account' + (aud.more === 1 ? '' : 's') + ' in Fanmetrics', click: open('today') });
      }
      items.push({ type: 'separator' });
    }
    if (!withData.length) {
      items.push({ label: 'No weekly figures yet', enabled: false });
      items.push({ type: 'separator' });
    }
    // G-MB (adopted): the read-only Captures line, writer Macs only.
    if (st.role === 'writer' && st.captures && !(settings && settings.menuBarCaptures === false)) {
      const line = fmt.capturesLine(st.captures);
      if (line) {
        items.push({ label: line, click: () => openArtistAt({ artistId: st.activeId, route: 'connections' }) });
        if (st.captures.closing) items.push({ label: '   ' + st.captures.closing, enabled: false });
        items.push({ type: 'separator' });
      }
    }
    items.push({ label: 'Open Fanmetrics', click: () => focusApp() });
    items.push({ label: 'Quit', click: () => { try { E.app.quit(); } catch (_) { /* */ } } });
    return items;
  }

  /** Re-derive title/tooltip/menu from cached headlines. */
  function paint() {
    if (!st.tray) return;
    const h = st.activeId ? st.headlines.get(st.activeId) : null;
    const lead = h && h.services && h.services.length ? h.services[0] : null;
    const title = fmt.headlineTitle(lead);
    try {
      st.tray.setTitle(title, { fontType: 'monospacedDigit' });
      st.tray.setToolTip(fmt.headlineTooltip(h));
      st.tray.setContextMenu(E.Menu.buildFromTemplate(buildMenuTemplate(st.settings)));
    } catch (e) {
      log.warn('[menubar] paint failed:', e && e.message);
    }
  }

  async function _refresh(reason) {
    const settings = loadSettings() || {};
    st.settings = settings;
    try {
      st.artists = readers.listArtists(settings) || [];
    } catch (_) { st.artists = []; }

    if (settings.menuBarEnabled === false) {
      destroyTray();
    } else if (ensureTray()) {
      const next = new Map();
      for (const a of st.artists) {
        try {
          const r = readers.headline(a.id) || {};
          next.set(a.id, {
            artistName: a.name,
            services: Array.isArray(r.services) ? r.services : figures.serviceWeeks(r.streamLanes),
            audience: Array.isArray(r.audience) ? r.audience
              : figures.audienceRows(r.followerCards, { personaByKey: r.personaByKey, artistName: a.name }),
          });
        } catch (_) { /* one artist's failure is that artist's absence */ }
      }
      st.headlines = next;
      await resolveActiveId();
      // G-MB: read the queue only where it can be shown (a writer Mac); a
      // full refresh always re-reads it.
      st.captures = null;
      syncCaptures(settings);
      paint();
    }

    try {
      st.lastPass = runNotificationPass({
        artists: st.artists,
        loadFindings: readers.loadFindings,
        storePath,
        settings,
        isAppFocused,
        post: postNotification,
        currentYear: year(),
        writer: deps.writer,
      });
      if (st.lastPass.posted.length) {
        log.info(`[menubar] posted ${st.lastPass.posted.length} notification(s) (${reason})`);
      }
    } catch (e) {
      log.warn('[menubar] notification pass failed:', e && e.message);
    }

    // 1.6 B5 — a red Status row raises ONE Mac notification, then at most one a
    // day per problem (status-notify.js). Its own switch (statusNotifyEnabled,
    // default on); a failure here never disturbs the findings pass above.
    try {
      if (settings.statusNotifyEnabled !== false && typeof readers.statusProblems === 'function') {
        const problems = await readers.statusProblems(st.role);
        st.lastStatusPass = runStatusNotifyPass({
          problems: Array.isArray(problems) ? problems : [],
          storePath: statusNotifiedPath(deps.userDataDir),
          settings,
          nowMs: now().getTime(),
          post: ({ title, body, route }) => postNotification({ title, body, accountId: null, route }),
          writer: deps.writer,
        });
        if (st.lastStatusPass.posted.length) log.info(`[menubar] posted a status notification (${reason})`);
      }
    } catch (e) {
      log.warn('[menubar] status notification pass failed:', e && e.message);
    }
    return st.lastPass;
  }

  /** Full refresh; concurrent calls share one in-flight run. */
  function refresh(reason = 'manual') {
    if (st.stopped) return Promise.resolve(null);
    if (st.refreshing) return st.refreshing;
    st.refreshing = _refresh(reason)
      .catch((e) => { log.warn('[menubar] refresh failed:', e && e.message); return null; })
      .finally(() => { st.refreshing = null; });
    return st.refreshing;
  }

  function currentSignature() {
    let sig = null;
    try { sig = readers.signature(); } catch (_) { sig = null; }
    if (sig === null) return null;
    const s = loadSettings() || {};
    return `${sig}|mb:${s.menuBarEnabled !== false}|nt:${s.notificationsEnabled === true}`;
  }

  /**
   * The minute poll: refresh only when local data or the two toggles changed.
   * Otherwise, while the role is still unread (or a writer's Captures line is
   * missing), re-read the role and the queue — no full refresh.
   */
  function tick() {
    const sig = currentSignature();
    if (sig === null || sig === st.lastSig) {
      if (st.tray && !st.refreshing && (st.role === null || (st.role === 'writer' && !st.captures))) {
        return resolveRole().then(() => { if (syncCaptures(st.settings)) paint(); return null; }).catch(() => null);
      }
      return Promise.resolve(null);
    }
    st.lastSig = sig;
    return refresh('changed');
  }

  function onWindowBlur() {
    if (st.stopped || !st.tray) return;
    resolveActiveId().then(() => { syncCaptures(st.settings); paint(); }).catch(() => {});
  }

  // 1.7 U11a — compose with the role resolveRole() just read; an unknown role
  // composes as a reader. deps.composeDigest is a test seam (no DB).
  function composeDigestNow({ now: at }) {
    const args = { now: at, artists: readers.listArtists(loadSettings() || {}), role: st.role === 'writer' ? 'writer' : 'reader' };
    if (typeof deps.composeDigest === 'function') return deps.composeDigest(args);
    return require('../v2/read-models/digest-read-model').composeDigest(args, { db: require('../v2/db/helpers/db-safe').tryDb() });
  }

  /** Ms since the last keyboard/mouse input, or null when unknown. */
  function _idleMs() {
    try {
      const pm = E && E.powerMonitor;
      if (!pm || typeof pm.getSystemIdleTime !== 'function') return null;
      const sec = Number(pm.getSystemIdleTime());
      return Number.isFinite(sec) ? sec * 1000 : null;
    } catch (_) {
      return null;
    }
  }

  function start() {
    st.stopped = false;
    let waited = 0;
    const first = () => {
      st.firstTimer = null;
      if (st.stopped) return;
      const idle = _idleMs();
      if (idle !== null && idle < FIRST_IDLE_MS && waited < FIRST_IDLE_CAP_MS) {
        waited += FIRST_IDLE_RETRY_MS;
        st.firstTimer = timers.setTimeout(first, FIRST_IDLE_RETRY_MS);
        return;
      }
      st.lastSig = currentSignature();
      refresh('boot');
    };
    st.firstTimer = timers.setTimeout(first, FIRST_REFRESH_DELAY_MS);
    st.pollTimer = timers.setInterval(() => { tick(); }, POLL_MS);
    st.fullTimer = timers.setInterval(() => { refresh('timer'); }, FULL_REFRESH_MS);
    try { if (E.app && E.app.on) E.app.on('browser-window-blur', onWindowBlur); } catch (_) { /* */ }
    // 1.7 U11a — the Friday digest: frozen as sent, posted through postNotification.
    // First check deferred (FIRST_REFRESH_DELAY_MS); the role is resolved before
    // composing, and an unresolved role composes as a reader (never writer-only).
    if (deps.enableDigest === true) try { st.digest = createDigestTimer({ loadSettings, storePath: digestStorePath(deps.userDataDir), post: postNotification, nowMs: () => now().getTime(), timers, powerMonitor: (() => { try { return E.powerMonitor; } catch (_) { return null; } })(), log, writer: deps.writer, firstDelayMs: FIRST_REFRESH_DELAY_MS, prepare: () => resolveRole(), compose: composeDigestNow }).start(); } catch (e) { log.warn('[menubar] digest timer failed:', e && e.message); }
    return controller;
  }

  function stop() {
    st.stopped = true;
    if (st.navTimer) timers.clearTimeout(st.navTimer);
    st.navTimer = null;
    st.pendingNav = null;
    if (st.firstTimer) timers.clearTimeout(st.firstTimer);
    if (st.pollTimer) timers.clearInterval(st.pollTimer);
    if (st.fullTimer) timers.clearInterval(st.fullTimer);
    st.firstTimer = st.pollTimer = st.fullTimer = null;
    if (st.digest) { st.digest.stop(); st.digest = null; }
    try {
      if (E.app && E.app.removeListener) E.app.removeListener('browser-window-blur', onWindowBlur);
    } catch (_) { /* */ }
    destroyTray();
    st.live.clear();
  }

  const controller = { start, stop, refresh, tick, paint, focusApp, openArtistAt, isAppFocused, _state: st };
  return controller;
}

/**
 * initMenuBar({getMainWindow, openWindow}) — the one call electron/main.js
 * makes. macOS only; returns null elsewhere. Never throws.
 */
function initMenuBar(opts = {}) {
  const log = _log();
  try {
    if (process.platform !== 'darwin') return null;
    const electron = require('electron');
    const userDataDir = opts.userDataDir || electron.app.getPath('userData');
    return createMenuBar({
      electron,
      getMainWindow: opts.getMainWindow,
      openWindow: opts.openWindow,
      userDataDir: path.resolve(userDataDir),
      log,
      enableDigest: true,
    }).start();
  } catch (e) {
    log.warn('[menubar] init failed (menu-bar item disabled):', e && e.message);
    return null;
  }
}

module.exports = { initMenuBar, createMenuBar, laneBuilder, POLL_MS, FULL_REFRESH_MS, NAV_READY_JS, NAV_MAX_TRIES, FIRST_REFRESH_DELAY_MS, FIRST_IDLE_MS, FIRST_IDLE_RETRY_MS, FIRST_IDLE_CAP_MS };
