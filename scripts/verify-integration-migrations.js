'use strict';
// Phase-B acceptance: confirm every migration (incl. the new 018-024) applies
// cleanly in filename order on a FRESH db, the new tables exist, and an
// idempotent re-run applies nothing new.
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-verify-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

const DB_PATH = path.join(BASE, 'fresh.sqlite');
bootstrap(DB_PATH);
let db = getDb();

const applied = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map((r) => r.name);
const newOnes = ['018_release_insights.sql', '019_groover_band_stats.sql', '020_amazon_album_pitches.sql',
  '021_submithub_song_artist_stats.sql', '022_release_sources.sql', '024_release_geo.sql'];
const missing = newOnes.filter((n) => !applied.includes(n));

const tables = ['release_insights', 'pitch_band_stats', 'amazon_album_pitches', 'pitch_song_stats',
  'pitch_artist_stats', 'release_sources', 'release_geo'];
const present = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
const missingTables = tables.filter((t) => !present.includes(t));

// Idempotent re-run on the SAME db file: count must not grow.
const countBefore = applied.length;
closeDatabase();
bootstrap(DB_PATH);
db = getDb();
const countAfter = db.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n;
closeDatabase();
try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) {}

const ok = missing.length === 0 && missingTables.length === 0 && countBefore === countAfter;
console.log('applied migrations:', applied.length);
console.log('new migrations applied:', newOnes.filter((n) => applied.includes(n)).join(', '));
console.log('missing new migrations:', missing.length ? missing.join(', ') : '(none)');
console.log('missing new tables:', missingTables.length ? missingTables.join(', ') : '(none)');
console.log('idempotent re-run: before=' + countBefore + ' after=' + countAfter + (countBefore === countAfter ? ' (no-op ✓)' : ' (GREW ✗)'));
console.log(ok ? 'MIGRATION VERIFY: PASS' : 'MIGRATION VERIFY: FAIL');
process.exit(ok ? 0 : 1);
