// tests/gui-team-walkthrough.cjs — the REAL-GUI team-sync walkthrough.
// NOT in the npm-test glob (it needs two live Electron instances and staging).
//
// Usage:
//   node tests/gui-team-walkthrough.cjs --prepare   seed the two sandboxed
//                                                   profiles (apps must be shut)
//   node tests/gui-team-walkthrough.cjs --probe     launch both, dump state
//   node tests/gui-team-walkthrough.cjs             the walkthrough
//
// ── WHAT THIS IS FOR ────────────────────────────────────────────────────────
//
// Every layer under the renderer has been proved at the ENGINE level (harness
// scripts + SQL readbacks). The renderer is the one surface where a working
// engine can still lie to a user, so this walkthrough drives the SHIPPED UI —
// clicking the app's own `data-action` controls — and cross-checks each claim
// the screen makes against the row it is a claim about.
//
// ── WHY NOT `_electron.launch` (the smoke harness's idiom) ──────────────────
//
// tests/smoke-electron.cjs launches through Playwright's `_electron`, and that
// is the right idiom for a route sweep against a THROWAWAY userData dir. It is
// the wrong one here, and the reason is measured rather than assumed.
//
// Measured on this machine, 2026-08-10, with one probe app and two launchers:
//   · launched by Playwright `_electron.launch`, the app WRITES and READS its
//     own secret store happily (a marker round-tripped in-process);
//   · launched directly (`node_modules/.bin/electron <app>`), that same file
//     fails with E_SECRETS_CORRUPT — and the reverse fails too.
// The two launchers resolve DIFFERENT macOS safeStorage keys. `secrets.enc` is
// where the cloud session lives, so under `_electron.launch` both instances
// boot signed-out no matter what is on disk: `identity.describe()` answers
// `signedIn:false` and every team channel answers E_IDENTITY_NO_SESSION. A
// walkthrough run that way would be testing a signed-out app and calling it a
// team proof.
//
// So this harness launches the binary THE WAY A USER DOES and attaches over
// CDP. Same app, same profile, same keychain — Playwright still drives the real
// renderer DOM through a real page handle, and every navigation idiom below
// (the three topbar reachability tiers, the aria-current section
// self-assertion) is lifted from tests/smoke-electron.cjs unchanged.
//
// ── SECRETS ─────────────────────────────────────────────────────────────────
//
// The invitation token crosses issue → accept INSIDE this process. It is never
// printed, never written to a file, never used in a screenshot filename and
// never echoed in a log line. `assertNoSecretsInDom` compares by containment
// and reports only a boolean. Nothing here reads or types a password.
'use strict';

const { chromium } = require('playwright-core');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// ── Fixed facts about this rehearsal ────────────────────────────────────────
const REPO = path.resolve(__dirname, '..');
const SCRATCH = process.env.SA_GUI_SCRATCH
  || '/private/tmp/claude-501/-Users-jdoe-Desktop-Fanmetrics/d1a9f13d-981d-4465-9378-4b66bcb0ad68/scratchpad';
const GUI = path.join(SCRATCH, 'gui');
const SHOTS = path.join(SCRATCH, 'gui-walkthrough-shots');
const GATE_DIR = path.join(SCRATCH, 'gui-gates');

const ORG_ID = '4dc9d674-c60b-46da-9c72-9f1533399939';
const ORG_NAME = 'Two-Instance Proof Org R2';
const OWNER_EMAIL = 'ava@greendoorartists.com';
const ZOE_EMAIL = 'zoe@greendoorartists.com';
const MARKER = process.env.SA_GUI_MARKER || 'gui-walkthrough-2026-08-10';

// THE OWNER PROFILE RESUMES AN EXISTING DEVICE ROW, AND THAT IS SETUP, NOT A
// RESULT. `licenses.devices_per_user` for this org is 2, and both of the
// owner's slots are already held by the engine proof's Mac A and Mac B. A fresh
// GUI enrolment would therefore be refused with E_DEVICE_SLOT_UNAVAILABLE —
// correct product behaviour, and not the scenario under test. Pinning
// `syncInstallId` to Mac B's install id makes `device_enroll` take its
// idempotent branch (0008 GATE 4: same org + same user + same install id →
// refresh metadata, keep `evidence_writer_at`, consume no slot), so this
// profile IS Mac B: the owner's Mac that already holds the writer designation.
const OWNER_INSTALL_ID = '59c8ea04-1822-4222-a486-8cd072e8387e';
const OWNER_DEVICE_LABEL = 'Mac B';
const OWNER_DEVICE_ROW_ID = '334a2f84-7df9-4532-b293-a109911d399c';

const INSTANCES = {
  owner: { dir: path.join(GUI, 'owner'), port: 9333, email: OWNER_EMAIL, role: 'A' },
  zoe: { dir: path.join(GUI, 'zoe'), port: 9334, email: ZOE_EMAIL, role: 'B' },
};

// ── Result ledger ───────────────────────────────────────────────────────────
const checks = [];
const gaps = [];
const evidence = { startedAt: new Date().toISOString(), marker: MARKER, steps: {} };

function check(step, name, ok, detail = '') {
  checks.push({ step, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${step}] ${name}${detail ? ` — ${detail}` : ''}`);
}
function gap(step, name, detail) {
  gaps.push({ step, name, detail });
  console.log(`GAP  [${step}] ${name} — ${detail}`);
}
function note(step, key, value) {
  evidence.steps[step] = evidence.steps[step] || {};
  evidence.steps[step][key] = value;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ── Cross-check gates ───────────────────────────────────────────────────────
//
// The SQL cross-checks are POINT-IN-TIME: "does the row say what the screen
// just said, right now". This process holds no service credential and must not
// acquire one, so it stops at each cross-check point, writes what it has just
// observed, and waits for the operator's read-only query to answer. A gate that
// is never released times out and is reported as an unproven cross-check —
// never as a pass.
async function gate(name, payload) {
  if (process.env.SA_GUI_NO_GATES === '1') return;
  fs.mkdirSync(GATE_DIR, { recursive: true });
  const stateFile = path.join(GATE_DIR, `${name}.json`);
  const goFile = path.join(GATE_DIR, `${name}.go`);
  try { fs.unlinkSync(goFile); } catch (_) { /* absent is the normal case */ }
  fs.writeFileSync(stateFile, JSON.stringify(payload || {}, null, 2));
  console.log(`GATE_OPEN ${name}`);
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    if (fs.existsSync(goFile)) { console.log(`GATE_RELEASED ${name}`); return; }
    await sleep(2000);
  }
  gap(name, 'SQL cross-check gate timed out', 'no answer file appeared within 10 minutes');
}

// ── Instance lifecycle ──────────────────────────────────────────────────────

class Instance {
  constructor(who) {
    this.who = who;
    this.cfg = INSTANCES[who];
    this.child = null;
    this.browser = null;
    this.page = null;
    this.consoleErrors = [];
  }

  async launch() {
    const bin = path.join(REPO, 'node_modules', '.bin', 'electron');
    this.child = spawn(bin, [REPO, `--remote-debugging-port=${this.cfg.port}`], {
      env: { ...process.env, SA_USER_DATA_DIR: this.cfg.dir, SA_DISABLE_UPDATES: '1' },
      stdio: ['ignore', 'ignore', 'ignore'],
    });

    for (let i = 0; i < 40 && !this.browser; i += 1) {
      await sleep(1000);
      try { this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.cfg.port}`); }
      catch (_) { /* the port opens after the first window */ }
    }
    if (!this.browser) throw new Error(`${this.who}: could not attach over CDP on :${this.cfg.port}`);

    for (let i = 0; i < 30 && !this.page; i += 1) {
      const pages = this.browser.contexts().flatMap((c) => c.pages());
      this.page = pages.find((p) => !String(p.url()).startsWith('devtools://')) || null;
      if (!this.page) await sleep(500);
    }
    if (!this.page) throw new Error(`${this.who}: attached but found no renderer page`);

    this.page.on('console', (m) => { if (m.type() === 'error') this.consoleErrors.push(m.text()); });
    this.page.on('pageerror', (e) => this.consoleErrors.push('pageerror: ' + e.message));

    await this.page.waitForSelector('body', { timeout: 30000 }).catch(() => {});
    await sleep(2500);
    await this.installToastRecorder();
    return this;
  }

  // Toasts auto-dismiss, so an assertion that reads the DOM after the fact
  // would be racing the timer. Record them as they are inserted instead.
  installToastRecorder() {
    return this.page.evaluate(() => {
      if (window.__saToasts) return;
      window.__saToasts = [];
      const seen = new WeakSet();
      const capture = (node) => {
        if (!node || node.nodeType !== 1 || seen.has(node)) return;
        if (!node.classList || !node.classList.contains('sa-toast')) return;
        seen.add(node);
        const tone = [...node.classList].find((c) => c.startsWith('sa-toast-'));
        // 1.9 Task 13: the words sit in the kit toast's .kit-toast__text.
        const body = node.querySelector('.kit-toast__text');
        window.__saToasts.push({ tone: tone || null, text: body ? body.textContent : node.textContent });
      };
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) {
          capture(n);
          if (n.querySelectorAll) n.querySelectorAll('.sa-toast').forEach(capture);
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
  }

  toasts() { return this.page.evaluate(() => window.__saToasts || []); }
  clearToasts() { return this.page.evaluate(() => { window.__saToasts = []; }); }

  async close() {
    try { if (this.browser) await this.browser.close(); } catch (_) { /* best effort */ }
    try { if (this.child) this.child.kill('SIGTERM'); } catch (_) { /* best effort */ }
    await sleep(1500);
  }

  async shot(name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    const file = path.join(SHOTS, `${this.who}-${name}.png`);
    await this.page.screenshot({ path: file, fullPage: false });
    console.log(`SHOT ${file}`);
    return file;
  }

  text() { return this.page.evaluate(() => document.body.innerText); }
  html() { return this.page.evaluate(() => document.documentElement.outerHTML); }

  identity() {
    return this.page.evaluate(async () => {
      const api = window.api && window.api.v2 && window.api.v2.identity;
      if (!api) return { noApi: true };
      const [describe, memberships, devices] = await Promise.all([
        api.describe(), api.memberships(), api.devices(),
      ]);
      return { describe, memberships, devices };
    });
  }
}

// ── Navigation, in the smoke harness's idiom ────────────────────────────────

function tryClick(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) { el.click(); return true; }
    return false;
  }, selector);
}

async function clickRouteButton(page, route) {
  const sel = `[data-action="route"][data-route="${route}"]`;
  if (await tryClick(page, sel)) return 'direct';
  if (await tryClick(page, '[data-action="account-menu-toggle"]')) {
    await page.waitForTimeout(400);
    if (await tryClick(page, sel)) return 'account-menu';
  }
  if (await tryClick(page, '[data-action="more-menu-toggle"]')) {
    await page.waitForTimeout(400);
    if (await tryClick(page, sel)) return 'more-menu';
  }
  return 'NOT-FOUND';
}

async function selectSegment(page, segment) {
  const clicked = await tryClick(page, `[data-action="subbar-select"][data-segment="${segment}"]`);
  if (!clicked) return { ok: false, detail: `segment "${segment}" not found` };
  await page.waitForTimeout(1800);
  const active = await page.evaluate(() => {
    const seg = document.querySelector('[data-action="subbar-select"][aria-current="true"]');
    return seg ? seg.getAttribute('data-segment') : null;
  });
  return active === segment ? { ok: true } : { ok: false, detail: `expected active segment "${segment}", got "${active}"` };
}

/** Navigate to `route`, then (optionally) self-assert a subbar section. */
async function goTo(instance, route, segment = null) {
  const how = await clickRouteButton(instance.page, route);
  if (how === 'NOT-FOUND') return { ok: false, detail: `no nav button for route "${route}"` };
  await instance.page.waitForTimeout(2000);
  if (!segment) return { ok: true, how };
  const seg = await selectSegment(instance.page, segment);
  return seg.ok ? { ok: true, how } : { ok: false, detail: seg.detail };
}

async function clickAction(instance, selector, settleMs = 2000) {
  const ok = await tryClick(instance.page, selector);
  if (ok) await instance.page.waitForTimeout(settleMs);
  return ok;
}

/**
 * Set a form field IN THE PAGE, the way `tryClick` clicks in the page.
 *
 * NOT `page.fill` / `page.selectOption`. Those run Playwright's actionability
 * machinery, which includes a "the element has not moved for two animation
 * frames" stability check — and this renderer re-renders whole screens from
 * `_paint(ctx)`, so a control can be replaced between the check and the act.
 * The shakedown run hit exactly that: `#tmc-invite-role` was present in the
 * dialog and `selectOption` still timed out after 30s waiting for it to settle.
 * The handlers read these fields with a plain `el.value` read
 * (cloud-handlers.js `_readInput`), so setting the value and firing the events
 * the app would have seen is the same input by the time anything reads it.
 */
function setField(instance, id, value) {
  return instance.page.evaluate(([elId, val]) => {
    const el = document.getElementById(elId);
    if (!el) return false;
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === val;
  }, [id, value]);
}

/** Bring a card into the viewport so the screenshot is evidence of it. */
async function scrollTo(instance, selector) {
  await instance.page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  }, selector);
  await instance.page.waitForTimeout(600);
}

/** Poll for a selector in the page without Playwright's actionability waits. */
async function waitForSelector(instance, selector, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await instance.page.evaluate((s) => !!document.querySelector(s), selector);
    if (found) return true;
    await sleep(250);
  }
  return false;
}

// ── Local database readback ─────────────────────────────────────────────────
function openLocal(who, readOnly = true) {
  const file = path.join(INSTANCES[who].dir, 'fanmetrics.sqlite');
  if (!fs.existsSync(file)) return null;
  return new DatabaseSync(file, { readOnly });
}

// A SWALLOWED QUERY ERROR IS THE EXACT LIE THIS WALKTHROUGH EXISTS TO CATCH,
// and the first draft of this harness told it about itself: the SELECT named
// `server_rev` and `sync_origin`, which are CLOUD columns the local
// `observations` table does not have, the throw was caught and turned into
// `null`, and the run reported "the observation did NOT land in her local
// database" while the row was sitting there. Errors are returned as a value
// now, and the caller reports them as failures rather than as absence.
function localMarkerObservation(who) {
  const { markerDedupKey } = require('../scripts/two-instance/marker.cjs');
  const db = openLocal(who);
  if (!db) return { error: 'no local database file' };
  try {
    return db.prepare(
      'SELECT id, dedup_key, value, org_id, subject_ref, subject_id, platform_key FROM observations WHERE dedup_key = ?',
    ).get(markerDedupKey(MARKER)) || null;
  } catch (err) {
    return { error: `local observations query failed: ${err.message}` };
  } finally { try { db.close(); } catch (_) { /* best effort */ } }
}

function localOutbox(who) {
  const db = openLocal(who);
  if (!db) return null;
  try {
    return db.prepare('SELECT status, COUNT(*) c FROM sync_outbox GROUP BY status').all();
  } catch (err) { return { error: err.message }; } finally { try { db.close(); } catch (_) { /* best effort */ } }
}

function localQuarantine(who) {
  const db = openLocal(who);
  if (!db) return null;
  try {
    return db.prepare(
      'SELECT reason_code, COUNT(*) c FROM sync_pull_quarantine GROUP BY reason_code',
    ).all();
  } catch (err) { return { error: err.message }; } finally { try { db.close(); } catch (_) { /* best effort */ } }
}

// ── Secret hygiene ──────────────────────────────────────────────────────────
async function assertNoSecretsInDom(instance, step, token = null, expectTokenAbsent = true) {
  const html = await instance.html();
  check(step, `${instance.who}: no JWT-shaped string in the DOM`, !/eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/.test(html));
  check(step, `${instance.who}: no service-key prefix in the DOM`, !html.includes('sbp_'));
  check(step, `${instance.who}: no anon/publishable key prefix in the DOM`, !html.includes('sb_publishable_'));
  if (token && expectTokenAbsent) {
    check(step, `${instance.who}: invitation token absent from the DOM`, !html.includes(token));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// --prepare : profile seeding, with both apps shut
// ═══════════════════════════════════════════════════════════════════════════

function prepare() {
  const { bootstrap, closeDatabase } = require('../electron/v2/db');
  const { acceptObservation } = require('../electron/v2/write-models/observations');
  const { markerAccountId, markerDraft, markerHandle, SLOT_BY_ROLE } = require('../scripts/two-instance/marker.cjs');

  // 1. Pin the owner profile to Mac B's install id (see OWNER_INSTALL_ID).
  const settingsFile = path.join(INSTANCES.owner.dir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  settings.syncInstallId = OWNER_INSTALL_ID;
  settings.deviceLabel = OWNER_DEVICE_LABEL;
  settings._revision = (Number(settings._revision) || 0) + 1;
  fs.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`PREPARED owner settings: syncInstallId pinned, deviceLabel="${OWNER_DEVICE_LABEL}"`);

  // NOTHING IS RESET ON THE TEAMMATE PROFILE, AND THAT IS THE POINT.
  //
  // An earlier cut of this harness cleared the teammate's cloud identity
  // between runs, to force the "fresh Mac" precondition. It was working around
  // GW-4 — a teammate who is removed and then re-invited had no UI route back,
  // because both enrolment controls render only while the identity is NOT
  // established. GW-4 is fixed in the product now (cloud-view.js's
  // `_selfDeviceEnrolNote`), so the walkthrough runs against whichever of the
  // two honest preconditions the profile is actually in, and asserts the right
  // one for each.

  // 2. The account fixture each device needs before a pulled row can land.
  //    `subject_id`/`platform_key` are device-local (migration 0005 drops them
  //    on the way up), so a pulled row only lands where the device can
  //    re-derive them from `subject_ref` against its OWN accounts. A real Mac
  //    already has those accounts; a sandboxed profile does not.
  for (const who of ['owner', 'zoe']) {
    const dbPath = path.join(INSTANCES[who].dir, 'fanmetrics.sqlite');
    const db = bootstrap(dbPath);
    try {
      const role = INSTANCES[who].role;
      const accountId = markerAccountId(MARKER, role);
      const now = new Date().toISOString();
      db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
        .run(accountId, `GUI walkthrough (${MARKER})`, now, now);
      db.prepare(
        'INSERT OR IGNORE INTO account_platforms (account_id, platform_key, base_platform, enabled, username, created_at, updated_at) '
        + 'VALUES (?, ?, ?, 1, ?, ?, ?)',
      ).run(accountId, SLOT_BY_ROLE[role], 'instagram', markerHandle(MARKER), now, now);
      console.log(`PREPARED ${who}: account fixture ${accountId} on ${SLOT_BY_ROLE[role]}`);

      // 3. The OWNER's capture. Seeded here rather than in the UI because the
      //    product has no "create an observation" control — observations come
      //    from captures. This is the harness standing in for a scrape; the
      //    PUBLISH (the thing under test) is still the UI's own Sync now.
      if (who === 'owner') {
        const accepted = acceptObservation(markerDraft(MARKER, role, ORG_ID), {
          db, receivedAt: new Date().toISOString(),
        });
        console.log(`PREPARED owner: observation ${accepted.observation_id} (${accepted.disposition})`);
      }
    } finally { try { closeDatabase(); } catch (_) { /* best effort */ } }
  }
  return 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// --probe
// ═══════════════════════════════════════════════════════════════════════════

async function probe() {
  for (const who of ['owner', 'zoe']) {
    const inst = new Instance(who);
    try {
      await inst.launch();
      const id = await inst.identity();
      console.log(`=== ${who} ===`);
      console.log(JSON.stringify(id, null, 2).replace(/eyJ[A-Za-z0-9_.\-]{10,}/g, '[REDACTED]'));
      console.log(`console errors: ${inst.consoleErrors.length}`);
      for (const e of inst.consoleErrors) console.log('  ' + e);
    } finally { await inst.close(); }
  }
  return 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// The walkthrough
// ═══════════════════════════════════════════════════════════════════════════

async function walkthrough() {
  fs.mkdirSync(SHOTS, { recursive: true });
  let owner = null;
  let zoe = null;
  let token = null;

  try {
    // ── STEP 1 — the owner's Account surface ────────────────────────────────
    owner = await new Instance('owner').launch();
    check('1', 'owner: zero console errors on boot', owner.consoleErrors.length === 0,
      owner.consoleErrors.join(' | '));

    let nav = await goTo(owner, 'settings', 'account');
    check('1', 'owner: Settings › Account reachable', nav.ok, nav.detail || '');
    await owner.shot('01-account');

    let vm = await owner.identity();
    note('1', 'describe', vm.describe);
    const acctText = await owner.text();

    check('1', 'owner: signed in (not the "not configured" state)',
      vm.describe && vm.describe.ok === true && vm.describe.identity.signedIn === true);
    check('1', 'owner: the signed-in email is the owner account',
      acctText.includes(OWNER_EMAIL), `email on screen: ${acctText.includes(OWNER_EMAIL)}`);
    check('1', 'owner: Account does NOT render the "not available in this build" state',
      !acctText.includes('Cloud sync is not available in this build'));
    check('1', 'owner: Account does NOT render the "sync is turned off" state',
      !acctText.includes('In-app sync is turned off'));
    check('1', 'owner: Account does NOT render the sign-in form',
      !/\bSign in with your Fanmetrics cloud account\b/.test(acctText));
    // FU-SY-5: an identity surface may say Signed in / Connected. It may never
    // say "synced" — that is a claim about a cycle nobody has run.
    check('1', 'owner: status wording never says "synced" (FU-SY-5)',
      !/\bsynced\b/i.test(acctText), _firstMatch(acctText, /[^.\n]*\bsynced\b[^.\n]*/i));
    await assertNoSecretsInDom(owner, '1');

    // ── STEP 1b — bind this Mac to the proof org, THROUGH THE UI ────────────
    if (vm.describe.identity.established !== true) {
      const chose = await clickAction(owner, `[data-action="identity-org-choose"][data-org-id="${ORG_ID}"]`, 9000);
      check('1b', 'owner: "Use this organization" control existed for the proof org', chose);
      await owner.shot('01b-established');
      vm = await owner.identity();
      note('1b', 'describe', vm.describe);
    }
    check('1b', 'owner: identity established against the proof org',
      vm.describe.identity.established === true && vm.describe.identity.orgId === ORG_ID,
      `orgId=${vm.describe.identity.orgId}`);
    check('1b', 'owner: this Mac resolves as the evidence writer',
      vm.describe.identity.isWriter === true);
    note('1b', 'deviceRowId', vm.describe.identity.deviceRowId);

    await gate('after-step-1', { describe: vm.describe, expectDeviceRowId: OWNER_DEVICE_ROW_ID });

    // ── STEP 2 — the cloud team roster ──────────────────────────────────────
    nav = await goTo(owner, 'data', 'devices');
    check('2', 'owner: Data › Devices & Sync reachable', nav.ok, nav.detail || '');
    await owner.shot('02-team');

    const team = await owner.page.evaluate(() => ({
      block: !!document.querySelector('.tmc-block'),
      header: !!document.querySelector('.tmc-header-card'),
      members: document.querySelectorAll('.tmc-member-row').length,
      devices: document.querySelectorAll('.tmc-device-row').length,
      writerBadges: [...document.querySelectorAll('.tmc-device-row')]
        .filter((r) => /Writer/.test(r.textContent))
        .map((r) => (r.querySelector('.tm-peer-name') || {}).textContent || ''),
      deviceNames: [...document.querySelectorAll('.tmc-device-row .tm-peer-name')].map((n) => n.textContent),
      inviteBtn: !!document.querySelector('[data-action="cloudteam-invite-open"]'),
    }));
    note('2', 'team', team);

    check('2', 'owner: the cloud team block renders', team.block && team.header);
    check('2', 'owner: the device roster lists the owner\'s Macs', team.devices >= 2,
      `devices=${team.devices} (${team.deviceNames.join(', ')})`);
    check('2', 'owner: exactly one device is badged Writer', team.writerBadges.length === 1,
      `writer=${team.writerBadges.join(', ')}`);
    check('2', 'owner: the writer badge is on this Mac', team.writerBadges[0] === OWNER_DEVICE_LABEL,
      `badge on "${team.writerBadges[0]}"`);
    check('2', 'owner: the Invite control is offered to an owner', team.inviteBtn);

    await gate('after-step-2', { team });

    // ── STEP 3 — issue the invitation, through the UI ───────────────────────
    await owner.clearToasts();
    const opened = await clickAction(owner, '[data-action="cloudteam-invite-open"]', 1200);
    check('3', 'owner: the invite dialog opens', opened);
    check('3', 'owner: the invite dialog offers an email field',
      await waitForSelector(owner, '#tmc-invite-email'));
    check('3', 'owner: the invite dialog offers a role field',
      await waitForSelector(owner, '#tmc-invite-role'));

    // GW-1 LIVE REGRESSION, with a REAL keystroke rather than a synthetic
    // event. Before the fix, app.js's `input` listener resolved this keystroke's
    // delegated target to the overlay (`data-action="cloudteam-invite-close"`)
    // and closed the dialog on the first character typed.
    await owner.page.evaluate(() => {
      const el = document.getElementById('tmc-invite-email');
      if (el) el.focus();
    });
    await owner.page.keyboard.type('z');
    await owner.page.waitForTimeout(800);
    check('3', 'owner: a REAL keystroke inside the dialog does not dismiss it (GW-1)',
      await owner.page.evaluate(() => !!document.querySelector('#tmc-invite-email')));
    // …and a real `change` on the role <select>, the other half of GW-1.
    await owner.page.evaluate(() => {
      const el = document.getElementById('tmc-invite-role');
      if (el) el.focus();
    });
    await owner.page.keyboard.press('ArrowDown');
    await owner.page.waitForTimeout(800);
    check('3', 'owner: a REAL role change inside the dialog does not dismiss it (GW-1)',
      await owner.page.evaluate(() => !!document.querySelector('#tmc-invite-role')));

    check('3', 'owner: the teammate email was entered', await setField(owner, 'tmc-invite-email', ZOE_EMAIL));
    check('3', 'owner: the manager role was chosen', await setField(owner, 'tmc-invite-role', 'manager'));
    check('3', 'owner: the dialog survives having its fields filled',
      await owner.page.evaluate(() => !!document.querySelector('[data-action="cloudteam-invite-submit"]')));
    await owner.shot('03a-invite-form');
    await clickAction(owner, '[data-action="cloudteam-invite-submit"]', 9000);

    // A LIVE INVITATION FROM AN EARLIER RUN IS A REAL SITUATION, AND THE UI HAS
    // A REAL ANSWER FOR IT. `invitation_issue` refuses with
    // E_INVITE_ACTIVE_EXISTS and names the blocking row; the dialog turns that
    // into one button. Taking it here exercises the recovery path rather than
    // sidestepping it with a hand-cleaned database.
    const blocked = await owner.page.evaluate(
      () => !!document.querySelector('[data-action="cloudteam-invite-revoke-retry"]'),
    );
    if (blocked) {
      note('3', 'recoveredFromActiveExists', true);
      check('3', 'owner: a live invitation is refused with an actionable recovery, not a dead end', true);
      await clickAction(owner, '[data-action="cloudteam-invite-revoke-retry"]', 12000);
    }
    const issued = await owner.page.evaluate(() => ({
      tokenNodes: document.querySelectorAll('.tmc-token').length,
      // The token itself is READ here and returned to the harness process only.
      // It is never logged, never written to disk, never screenshotted by name.
      token: (document.querySelector('.tmc-token') || {}).textContent || '',
      dialogText: (document.querySelector('.tm-pair-dialog') || {}).innerText || '',
      hasCopy: !!document.querySelector('[data-action="cloudteam-invite-copy"]'),
    }));
    token = issued.token || null;

    // THE ISSUED PANEL IS PHOTOGRAPHED WITH THE TOKEN BLANKED, AND ONLY AFTER
    // IT HAS BEEN READ.
    //
    // A screenshot of this dialog is a picture of a one-time secret. The
    // evidence worth keeping is the panel's SHAPE — one token node, the
    // re-invite warning, the SD-33 copy, the Copy and Done controls — none of
    // which needs the value. The value itself is asserted from `issued.token`
    // in this process and recorded nowhere.
    await owner.page.evaluate(() => {
      const el = document.querySelector('.tmc-token');
      if (el) el.textContent = '[one-time token — not captured]';
    });
    await owner.shot('03b-invite-issued-token-blanked');

    check('3', 'owner: the one-time token is displayed exactly once',
      issued.tokenNodes === 1, `nodes=${issued.tokenNodes}`);
    check('3', 'owner: a token was actually issued', !!token && token.length > 20,
      `length=${token ? token.length : 0}`);
    // Defect-3 fix: `reinvite:true` must SURFACE. Zoe already has a (suspended)
    // membership row, so 0008 reports reinvite and the dialog must warn that
    // redeeming CHANGES her role rather than adding a second member.
    check('3', 'owner: the re-invite warning surfaces (defect-3 fix)',
      /already belongs to a member of this organization/i.test(issued.dialogText),
      _firstMatch(issued.dialogText, /[^\n]*already belongs[^\n]*/i));
    check('3', 'owner: the re-invite warning names the role change',
      /CHANGES their role/i.test(issued.dialogText));
    // SD-33: no email is sent and the copy may not imply one was.
    check('3', 'owner: the copy does not claim an email was sent (SD-33)',
      /No email is sent/i.test(issued.dialogText)
      && !/we (have )?(e-?mailed|sent an e-?mail)/i.test(issued.dialogText));
    check('3', 'owner: the copy says the token is shown once and cannot be shown again',
      /shown once and cannot be shown again/i.test(issued.dialogText));
    note('3', 'dialogTextRedacted', issued.dialogText.replace(token || ' ', '[TOKEN]'));

    await gate('after-step-3', { tokenNodes: issued.tokenNodes, dialogTextRedacted: evidence.steps['3'].dialogTextRedacted });

    // Close the dialog: the token must not outlive the ceremony.
    await clickAction(owner, '[data-action="cloudteam-invite-done"]', 2500);
    await assertNoSecretsInDom(owner, '3', token);

    // ── STEP 4 — Zoe's instance, while she is revoked ───────────────────────
    zoe = await new Instance('zoe').launch();
    check('4', 'zoe: zero console errors on boot', zoe.consoleErrors.length === 0,
      zoe.consoleErrors.join(' | '));
    nav = await goTo(zoe, 'settings', 'account');
    check('4', 'zoe: Settings › Account reachable', nav.ok, nav.detail || '');
    await zoe.shot('04-account-revoked');

    const zoeVm = await zoe.identity();
    note('4', 'describe', zoeVm.describe);
    note('4', 'memberships', zoeVm.memberships);
    const zoeText = await zoe.text();
    check('4', 'zoe: signed in as herself',
      zoeVm.describe.identity.signedIn === true && zoeText.includes(ZOE_EMAIL));
    check('4', 'zoe: the cloud returns no ACTIVE membership while she is suspended',
      zoeVm.memberships.ok === true && zoeVm.memberships.memberships.length === 0);
    // TWO HONEST ANSWERS, AND WHICH ONE IS RIGHT DEPENDS ON THIS MAC'S HISTORY.
    //   · a Mac that never joined: "this account belongs to no organization"
    //   · a Mac that HAD joined and was removed: the access-removed state
    //     (GW-3), which is the stronger statement and the one this Mac can make
    //     because its own identity entry still names the org.
    // Exactly one of them must be on screen; a Mac that had joined may not fall
    // back to the weaker sentence, and one that never did may not claim a
    // removal that did not happen to it.
    const zoeEstablished = zoeVm.describe.identity.established === true;
    const saysNeverJoined = /belongs to no organization yet/i.test(zoeText);
    const saysAccessRemoved = /no longer lists for this account/i.test(zoeText);
    note('4', 'revokedStateShown', { zoeEstablished, saysNeverJoined, saysAccessRemoved });
    check('4', 'zoe: the Account surface reports her standing honestly',
      zoeEstablished ? saysAccessRemoved : saysNeverJoined,
      `established=${zoeEstablished} neverJoined=${saysNeverJoined} accessRemoved=${saysAccessRemoved}`);
    check('4', 'zoe: a Mac that was removed does NOT still read as Connected',
      !zoeEstablished || !/\bConnected\b/.test(zoeText),
      _firstMatch(zoeText, /[^\n]*Connected[^\n]*/));
    check('4', 'zoe: the Account surface is not blank',
      zoeText.trim().length > 200, `chars=${zoeText.trim().length}`);
    check('4', 'zoe: no false claim of an active membership in this org',
      !zoeText.includes(ORG_NAME));
    await assertNoSecretsInDom(zoe, '4', token);

    await gate('after-step-4', { describe: zoeVm.describe, memberships: zoeVm.memberships });

    // ── STEP 5 — Zoe accepts, through the UI ────────────────────────────────
    nav = await goTo(zoe, 'data', 'devices');
    check('5', 'zoe: Data › Devices & Sync reachable', nav.ok, nav.detail || '');
    await zoe.clearToasts();
    const acceptOpened = await clickAction(zoe, '[data-action="cloudteam-accept-open"]', 1200);
    check('5', 'zoe: the accept dialog opens', acceptOpened);
    check('5', 'zoe: the accept dialog offers a token field',
      await waitForSelector(zoe, '#tmc-accept-token'));
    check('5', 'zoe: the token was pasted', await setField(zoe, 'tmc-accept-token', token));
    check('5', 'zoe: the accept dialog survives having its field filled (GW-1)',
      await zoe.page.evaluate(() => !!document.querySelector('[data-action="cloudteam-accept-submit"]')));
    await clickAction(zoe, '[data-action="cloudteam-accept-submit"]', 12000);
    await zoe.shot('05-accepted');

    const acceptToasts = await zoe.toasts();
    note('5', 'toasts', acceptToasts);
    const joined = acceptToasts.find((t) => /Joined/i.test(t.text)) || null;
    check('5', 'zoe: the join is reported', !!joined, JSON.stringify(acceptToasts));
    // SYNC-21 / defect-3: `admitVerified` is reported HONESTLY. A verified
    // admission is a success toast naming the role; an unverified one is a WARN
    // that says the cloud did not confirm what it wrote. Either is acceptable —
    // silently upgrading the second into the first is not.
    if (joined) {
      const verified = joined.tone === 'sa-toast-success' && !/did not confirm/i.test(joined.text);
      const unverified = joined.tone === 'sa-toast-warn' && /did not confirm the membership it wrote/i.test(joined.text);
      check('5', 'zoe: admitVerified is reported honestly (defect-3 fix)', verified || unverified,
        `tone=${joined.tone} text=${joined.text}`);
      check('5', 'zoe: the role she joined as is named', /Manager/i.test(joined.text), joined.text);
      note('5', 'admitVerified', verified);
    }
    // The spent token must not be left sitting in the document.
    const tokenField = await zoe.page.evaluate(() => {
      const el = document.getElementById('tmc-accept-token');
      return el ? el.value : null;
    });
    check('5', 'zoe: the token field is cleared after submit', !tokenField, `value present=${!!tokenField}`);
    await assertNoSecretsInDom(zoe, '5', token);

    await gate('after-step-5', { toasts: acceptToasts });

    // ── STEP 6 — Zoe enrols her Mac, through the UI ─────────────────────────
    // TWO ROUTES, BOTH THROUGH THE UI, AND WHICH ONE THE APP OFFERS DEPENDS ON
    // WHETHER THIS MAC HAD JOINED BEFORE.
    //   · never joined  → Settings › Account's org chooser ("Use this
    //     organization"), which establishes and enrols in one step;
    //   · joined before → the identity is already established, so the chooser
    //     is not (and should not be) there; the Team screen's "Re-enrol this
    //     Mac" is the control (GW-4).
    // The walkthrough takes whichever the app offers and fails if it offers
    // neither — which is exactly what GW-4 was.
    nav = await goTo(zoe, 'settings', 'account');
    check('6', 'zoe: back on Settings › Account', nav.ok, nav.detail || '');
    let zoeChose = await clickAction(zoe, `[data-action="identity-org-choose"][data-org-id="${ORG_ID}"]`, 12000);
    let enrolRoute = zoeChose ? 'org-chooser' : null;
    if (!zoeChose) {
      nav = await goTo(zoe, 'data', 'devices');
      await clickAction(zoe, '[data-action="cloudteam-refresh"]', 6000);
      zoeChose = await clickAction(zoe, '[data-action="cloudteam-device-enroll"]', 12000);
      if (zoeChose) enrolRoute = 're-enrol';
    }
    note('6', 'enrolRoute', enrolRoute);
    check('6', 'zoe: the UI offered a way to enrol this Mac', zoeChose,
      'neither the org chooser nor a re-enrol control was present (GW-4)');
    await goTo(zoe, 'settings', 'account');
    await zoe.shot('06-enrolled');

    const zoeAfter = await zoe.identity();
    note('6', 'describe', zoeAfter.describe);
    const zoeEnrolText = await zoe.text();
    check('6', 'zoe: this Mac is enrolled', zoeAfter.describe.identity.established === true
      && zoeAfter.describe.identity.orgId === ORG_ID);
    check('6', 'zoe: she is NOT the evidence writer (0008 D-g)',
      zoeAfter.describe.identity.isWriter === false);
    check('6', 'zoe: the UI says pull-only in plain language',
      /Pull only/i.test(zoeEnrolText), _firstMatch(zoeEnrolText, /[^\n]*Pull only[^\n]*/i));
    // The roster she can read is her OWN devices only (0003
    // devices_select_member), and the UI must say so rather than presenting a
    // partial list as the whole organization.
    nav = await goTo(zoe, 'data', 'devices');
    const zoeTeamText = await zoe.text();
    check('6', 'zoe: the roster discloses that it may be only her own Macs',
      /only your own Macs|may be only your own/i.test(zoeTeamText));
    check('6', 'zoe: the UI does NOT claim the organization has no writer',
      !/No device in this organization is the evidence writer/i.test(zoeTeamText));
    await zoe.shot('06b-zoe-team');
    note('6', 'zoeTeamTextHead', zoeTeamText.slice(0, 1200));

    await gate('after-step-6', { describe: zoeAfter.describe });

    // ── STEP 7 — publish, then pull ─────────────────────────────────────────
    const zoeBefore = localMarkerObservation('zoe');
    check('7', 'zoe: the marker observation is NOT in her local database yet', zoeBefore === null,
      zoeBefore ? JSON.stringify(zoeBefore) : '');

    nav = await goTo(owner, 'data', 'sync');
    check('7', 'owner: Data › Sync reachable', nav.ok, nav.detail || '');
    await owner.clearToasts();
    const ranOwner = await clickAction(owner, '[data-action="sync-engine-run-now"]', 25000);
    check('7', 'owner: the "Sync now" control exists and was clicked', ranOwner);
    await scrollTo(owner, '[data-scroll-preserve="sync-engine-receipt"]');
    await owner.shot('07a-owner-sync');
    const ownerSyncText = await owner.page.evaluate(() => {
      const card = document.querySelector('[data-scroll-preserve="sync-engine-receipt"]');
      return card ? card.innerText : '';
    });
    note('7', 'ownerSyncReceipt', ownerSyncText);
    check('7', 'owner: the sync receipt renders', ownerSyncText.trim().length > 0);
    note('7', 'ownerOutbox', localOutbox('owner'));

    nav = await goTo(zoe, 'data', 'sync');
    check('7', 'zoe: Data › Sync reachable', nav.ok, nav.detail || '');
    await clickAction(zoe, '[data-action="sync-engine-run-now"]', 25000);
    await scrollTo(zoe, '[data-scroll-preserve="sync-engine-receipt"]');
    await zoe.shot('07b-zoe-sync');
    const zoeSyncText = await zoe.page.evaluate(() => {
      const card = document.querySelector('[data-scroll-preserve="sync-engine-receipt"]');
      return card ? card.innerText : '';
    });
    note('7', 'zoeSyncReceipt', zoeSyncText);

    const zoeRow = localMarkerObservation('zoe');
    note('7', 'zoeLocalRow', zoeRow);
    check('7', 'zoe: the observation landed in HER LOCAL database', !!(zoeRow && zoeRow.id),
      zoeRow ? JSON.stringify(zoeRow) : 'no row');
    if (zoeRow && zoeRow.id) {
      const ownerRow = localMarkerObservation('owner');
      // A cloud row alone is not a two-device proof: it has to be the SAME row.
      check('7', 'zoe: it is the SAME row the owner published (same id)',
        !!(ownerRow && ownerRow.id) && ownerRow.id === zoeRow.id,
        `owner=${ownerRow && ownerRow.id} zoe=${zoeRow.id}`);
      // …landed under HER OWN device-local ids, which is the seam 0005 exists
      // for: subject_id/platform_key are device-local and are re-derived from
      // the shared subject_ref against this device's own accounts.
      check('7', 'zoe: it landed under her own device-local subject ids',
        zoeRow.platform_key === 'instagram_5' && /two-instance-b-/.test(String(zoeRow.subject_id)),
        `platform_key=${zoeRow.platform_key} subject_id=${zoeRow.subject_id}`);
    }
    check('7', 'zoe: her sync receipt reports the pull', /Pull/i.test(zoeSyncText), zoeSyncText.slice(0, 200));

    // A quarantined row is a VISIBLE, enumerable refusal by design. If the pull
    // quarantined anything, the receipt has to say so — a silent quarantine is
    // a lost row that the screen reports as a clean cycle.
    const quarantine = localQuarantine('zoe');
    note('7', 'zoeQuarantine', quarantine);
    const quarantinedCount = Array.isArray(quarantine)
      ? quarantine.reduce((n, r) => n + Number(r.c || 0), 0)
      : 0;
    if (quarantinedCount > 0) {
      check('7', 'zoe: the receipt names the quarantine rather than hiding it',
        /quarantined/i.test(zoeSyncText), `${quarantinedCount} row(s) quarantined locally`);
    }

    await gate('after-step-7', { ownerSyncText, zoeSyncText, zoeRow, quarantine });

    // ── STEP 8 — the owner revokes Zoe, through the UI ──────────────────────
    nav = await goTo(owner, 'data', 'devices');
    check('8', 'owner: back on Data › Devices & Sync', nav.ok, nav.detail || '');
    await clickAction(owner, '[data-action="cloudteam-refresh"]', 6000);

    const zoeUserId = zoeAfter.describe.identity.uid;
    await owner.clearToasts();
    const revokeClicked = await clickAction(owner, `[data-action="cloudteam-member-revoke"][data-user-id="${zoeUserId}"]`, 1200);
    check('8', 'owner: the Remove control exists for the teammate', revokeClicked);
    const confirmText = await owner.page.evaluate(() => {
      // 1.9 Task 10: the confirm draws the kit modal in the confirm slot.
      const d = document.querySelector('#sa-confirm-root .sa-confirm-backdrop:not(.is-out) .kit-modal');
      return d ? d.innerText : '';
    });
    note('8', 'confirmText', confirmText);
    check('8', 'owner: the confirmation names the three effects of the one transaction',
      /membership is suspended/i.test(confirmText)
      && /device[s]? they enrolled (is|are) revoked/i.test(confirmText)
      && /seat is released/i.test(confirmText), confirmText);
    await owner.shot('08a-revoke-confirm');
    await clickAction(owner, '[data-action="confirm-modal-accept"]', 12000);
    await owner.shot('08b-revoked');

    const revokeToasts = await owner.toasts();
    note('8', 'toasts', revokeToasts);
    check('8', 'owner: the removal is reported', revokeToasts.some((t) => /Member removed/i.test(t.text)),
      JSON.stringify(revokeToasts));

    // Rows are identified by the device row id the roster stamps on its own
    // controls, never by label: the Mac Zoe enrolled in THIS run carries the
    // app's default device name, so a name filter would silently miss the one
    // row the revocation is actually about.
    const afterRevoke = await owner.page.evaluate(() => ({
      devices: [...document.querySelectorAll('.tmc-device-row')].map((r) => {
        const ctl = r.querySelector('[data-device-row-id]');
        return {
          rowId: ctl ? ctl.getAttribute('data-device-row-id') : null,
          name: (r.querySelector('.tm-peer-name') || {}).textContent || '',
          removed: /Removed/.test(r.textContent),
          writer: /Writer/.test(r.textContent),
        };
      }),
      members: [...document.querySelectorAll('.tmc-member-row')].map((r) => r.innerText),
      memberCount: document.querySelectorAll('.tmc-member-row').length,
    }));
    note('8', 'afterRevoke', afterRevoke);
    const zoeRowId = zoeAfter.describe.identity.deviceRowId;
    const zoeRosterRow = afterRevoke.devices.find((d) => d.rowId === zoeRowId)
      || afterRevoke.devices.find((d) => d.name && !/^Mac [AB]$/.test(d.name) && d.removed);
    check('8', 'owner: the Mac the teammate just enrolled shows as Removed',
      !!zoeRosterRow && zoeRosterRow.removed,
      `looked for rowId=${zoeRowId}; roster=${JSON.stringify(afterRevoke.devices)}`);
    check('8', 'owner: every previously-removed teammate Mac is still shown as Removed',
      afterRevoke.devices.filter((d) => /Zoe/i.test(d.name)).every((d) => d.removed));
    check('8', 'owner: this Mac still holds the writer designation',
      afterRevoke.devices.some((d) => d.name === OWNER_DEVICE_LABEL && d.writer));

    await gate('after-step-8-revoke', { afterRevoke, toasts: revokeToasts });

    // Zoe's next sync must name the revocation rather than fail generically.
    nav = await goTo(zoe, 'data', 'sync');
    await zoe.clearToasts();
    await clickAction(zoe, '[data-action="sync-engine-run-now"]', 25000);
    await scrollTo(zoe, '[data-scroll-preserve="sync-engine-receipt"]');
    await zoe.shot('08c-zoe-after-revoke');
    const zoeRevokedText = await zoe.page.evaluate(() => {
      const card = document.querySelector('[data-scroll-preserve="sync-engine-receipt"]');
      return (card ? card.innerText : '') + '\n' + (document.body.innerText.match(/[^\n]*revok[^\n]*/gi) || []).join('\n');
    });
    note('8', 'zoeRevokedReceipt', zoeRevokedText);
    check('8', 'zoe: her sync surface does not claim success after revocation',
      !/\bSynced\b/i.test(zoeRevokedText) || /revok|refus|denied|not entitled/i.test(zoeRevokedText),
      zoeRevokedText.slice(0, 300));
    check('8', 'zoe: the revocation is NAMED rather than reported as a generic failure',
      /revok|membership|not entitled|no longer/i.test(zoeRevokedText),
      zoeRevokedText.slice(0, 300));

    // The identity surfaces are the other place a revoked teammate could learn
    // the truth, and they hold evidence the sync receipt does not: the local
    // identity entry names an org that the cloud's own membership list no
    // longer contains.
    await goTo(zoe, 'settings', 'account');
    await zoe.shot('08e-zoe-account-after-revoke');
    const zoeAfterRevokeVm = await zoe.identity();
    const zoeAccountText = await zoe.text();
    note('8', 'zoeAccountAfterRevoke', {
      describe: zoeAfterRevokeVm.describe,
      memberships: zoeAfterRevokeVm.memberships,
      devices: zoeAfterRevokeVm.devices,
      text: zoeAccountText.slice(0, 1500),
    });
    const membershipsRead = zoeAfterRevokeVm.memberships && zoeAfterRevokeVm.memberships.ok === true;
    const stillListsOrg = membershipsRead
      && (zoeAfterRevokeVm.memberships.memberships || []).some((m) => m.orgId === ORG_ID);
    check('8', 'zoe: the cloud no longer lists the org among her memberships',
      membershipsRead && !stillListsOrg, JSON.stringify(zoeAfterRevokeVm.memberships));
    check('8', 'zoe: the Account surface does NOT still claim to be Connected to the org',
      !/\bConnected\b/.test(zoeAccountText)
      || /revoked|removed|no longer|lost access/i.test(zoeAccountText),
      _firstMatch(zoeAccountText, /[^\n]*Connected[^\n]*/));
    // The pattern is the SHAPE of the claim, not one phrasing of it. The first
    // cut of this assertion listed four phrasings and matched none of the
    // product's own honest copy ("the membership was removed, or its access was
    // withdrawn"), so it reported a defect where the screen was already telling
    // the truth. An assertion that only recognises the words its author
    // happened to imagine is a false-negative generator.
    check('8', 'zoe: the Account surface names the lost membership',
      /membership was removed|access was withdrawn|no longer lists|no longer has access|revoked/i.test(zoeAccountText),
      zoeAccountText.slice(0, 400));

    await goTo(zoe, 'data', 'devices');
    await zoe.shot('08f-zoe-team-after-revoke');
    const zoeTeamAfterText = await zoe.text();
    note('8', 'zoeTeamAfterRevoke', zoeTeamAfterText.slice(0, 1200));
    check('8', 'zoe: the Team surface does not present a healthy team after revocation',
      !/You are Manager/i.test(zoeTeamAfterText)
      || /revoked|removed|no longer/i.test(zoeTeamAfterText),
      _firstMatch(zoeTeamAfterText, /[^\n]*You are[^\n]*/));

    // The owner's own sync must be unaffected.
    nav = await goTo(owner, 'data', 'sync');
    await clickAction(owner, '[data-action="sync-engine-run-now"]', 25000);
    const ownerAfterText = await owner.page.evaluate(() => {
      const card = document.querySelector('[data-scroll-preserve="sync-engine-receipt"]');
      return card ? card.innerText : '';
    });
    note('8', 'ownerAfterReceipt', ownerAfterText);
    await scrollTo(owner, '[data-scroll-preserve="sync-engine-receipt"]');
    await owner.shot('08d-owner-sync-after');
    check('8', 'owner: sync still works after the revocation',
      ownerAfterText.trim().length > 0 && !/failed/i.test(ownerAfterText),
      ownerAfterText.slice(0, 300));

    await gate('after-step-8-sync', { zoeRevokedText, ownerAfterText });

    // ── STEP 9 — console + secret hygiene across the whole run ──────────────
    check('9', 'owner: zero console errors across the whole walkthrough',
      owner.consoleErrors.length === 0, owner.consoleErrors.join(' | '));
    check('9', 'zoe: zero console errors across the whole walkthrough',
      zoe.consoleErrors.length === 0, zoe.consoleErrors.join(' | '));
    await assertNoSecretsInDom(owner, '9', token);
    await assertNoSecretsInDom(zoe, '9', token);
  } finally {
    if (zoe) await zoe.close();
    if (owner) await owner.close();
  }

  // ── Verdict ───────────────────────────────────────────────────────────────
  const failed = checks.filter((c) => !c.ok);
  evidence.finishedAt = new Date().toISOString();
  evidence.tally = { total: checks.length, passed: checks.length - failed.length, failed: failed.length, gaps: gaps.length };
  evidence.checks = checks;
  evidence.gaps = gaps;
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, 'evidence.json'), JSON.stringify(evidence, null, 2));

  console.log('\n════════════════════════════════════════════════');
  console.log(`CHECKS ${checks.length - failed.length}/${checks.length} passed, ${gaps.length} gap(s)`);
  for (const f of failed) console.log(`  FAILED [${f.step}] ${f.name} — ${f.detail}`);
  for (const g of gaps) console.log(`  GAP    [${g.step}] ${g.name} — ${g.detail}`);
  console.log(`EVIDENCE ${path.join(SHOTS, 'evidence.json')}`);
  return failed.length === 0 ? 0 : 1;
}

function _firstMatch(text, re) {
  const m = String(text || '').match(re);
  return m ? m[0].slice(0, 160) : '';
}

async function main() {
  if (process.argv.includes('--prepare')) return prepare();
  if (process.argv.includes('--probe')) return probe();
  return walkthrough();
}

module.exports = { Instance, goTo, selectSegment, clickRouteButton, INSTANCES, ORG_ID, MARKER, SHOTS, GATE_DIR };

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    console.log('WALKTHROUGH_FAILED:', (e && e.stack) || e);
    process.exitCode = 1;
  });
}
