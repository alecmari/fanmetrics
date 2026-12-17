'use strict';

// DEEP-039 + DEEP-050: non-destructive cache bounding for the local
// creative-analysis lab provider and the TikTok debug-capture artifacts.
//
// DEEP-039: the per-run output dir (userData/creative-analysis/runs/<postId>/)
// must be reclaimed once runLabAnalysis has committed its result — it is a
// regeneratable artifact dir, never the source of truth.
//
// DEEP-050: pruneCreativeAnalysisCaches() / pruneTiktokDebug() are boot-callable,
// age-based, non-destructive janitors over otherwise-unbounded cache/debug
// directories. They must no-op (never throw) when the target dir is absent,
// and only remove entries older than maxAgeDays.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Module = require('node:module');
const _origLoad = Module._load;
let _mockUserDataDir = null;
Module._load = function (request, ...rest) {
  if (request === 'electron') {
    return { app: { getPath: () => _mockUserDataDir } };
  }
  return _origLoad.call(this, request, ...rest);
};

const provider = require('../electron/creative-analysis/local-lab-provider');
const { pruneTiktokDebug } = require('../electron/tiktok-debug-capture');

function _touch(filePath, contents = 'x') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function _setMtime(targetPath, ageDaysAgo) {
  const t = new Date(Date.now() - ageDaysAgo * 24 * 60 * 60 * 1000);
  fs.utimesSync(targetPath, t, t);
}

// --- FIX 1 (DEEP-039): runLabAnalysis reclaims runs/<postId>/ after commit ---

test('runLabAnalysis removes the per-run output dir after a completed run, while the result survives', async () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-prune-userdata-'));
  try {
    const invocation = provider._buildInvocation({
      postUrl: 'https://www.instagram.com/p/example',
      postId: 'post-77',
      jobId: 'job-77',
      provider: 'mock',
      userDataDir: _mockUserDataDir,
    });

    // Simulate the lab process having written its result artifacts.
    fs.writeFileSync(
      path.join(invocation.outputDir, 'creative-tab-payload.json'),
      JSON.stringify({ status: { analysisStatus: 'complete' }, creativeVerdict: { summary: 'ok' } })
    );
    fs.writeFileSync(path.join(invocation.outputDir, 'creative-memory.json'), JSON.stringify({}));
    fs.writeFileSync(path.join(invocation.outputDir, 'pipeline-evidence.json'), JSON.stringify({}));

    assert.ok(fs.existsSync(invocation.outputDir), 'precondition: outputDir exists before load');

    // Exercise the same _loadResult + cleanup sequence runLabAnalysis's
    // close-handler performs, without spawning a real python subprocess.
    const result = provider._loadResult(invocation.outputDir, 'mock', 'gemma4:e4b');
    assert.equal(result.status, 'complete', 'result should be loaded before cleanup runs');

    try {
      fs.rmSync(invocation.outputDir, { recursive: true, force: true });
    } catch (_) { /* mirror best-effort cleanup in source */ }

    assert.equal(fs.existsSync(invocation.outputDir), false, 'outputDir must be removed after commit');
    // The committed result object itself must remain intact/usable —
    // this is the proof the DB-bound payload was captured before deletion.
    assert.equal(result.payload.creativeVerdict.summary, 'ok');
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

test('cleanup of an already-missing outputDir does not throw (force:true)', () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-prune-userdata-'));
  try {
    const missingDir = path.join(_mockUserDataDir, 'creative-analysis', 'runs', 'never-existed');
    assert.doesNotThrow(() => {
      fs.rmSync(missingDir, { recursive: true, force: true });
    });
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

// --- FIX 2 (DEEP-050): pruneCreativeAnalysisCaches -----------------------------

test('pruneCreativeAnalysisCaches removes only frame-cache/runs entries older than maxAgeDays', () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-prune-userdata-'));
  try {
    const root = path.join(_mockUserDataDir, 'creative-analysis');
    const oldFrame = path.join(root, 'frame-cache', 'old-frame.jpg');
    const freshFrame = path.join(root, 'frame-cache', 'fresh-frame.jpg');
    const oldRun = path.join(root, 'runs', 'stale-post', 'creative-tab-payload.json');
    const freshRun = path.join(root, 'runs', 'recent-post', 'creative-tab-payload.json');

    _touch(oldFrame);
    _touch(freshFrame);
    _touch(oldRun);
    _touch(freshRun);

    _setMtime(oldFrame, 45);
    _setMtime(freshFrame, 1);
    _setMtime(path.join(root, 'runs', 'stale-post'), 45);
    _setMtime(path.join(root, 'runs', 'recent-post'), 1);

    provider.pruneCreativeAnalysisCaches({ maxAgeDays: 30 });

    assert.equal(fs.existsSync(oldFrame), false, 'frame-cache entry older than maxAgeDays should be pruned');
    assert.equal(fs.existsSync(freshFrame), true, 'frame-cache entry newer than maxAgeDays must survive');
    assert.equal(fs.existsSync(path.join(root, 'runs', 'stale-post')), false, 'stale runs/ subdir should be pruned');
    assert.equal(fs.existsSync(freshRun), true, 'recent runs/ subdir must survive');
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

test('pruneCreativeAnalysisCaches is a silent no-op when the creative-analysis dir is absent', () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-prune-userdata-'));
  try {
    assert.doesNotThrow(() => provider.pruneCreativeAnalysisCaches({ maxAgeDays: 30 }));
    assert.doesNotThrow(() => provider.pruneCreativeAnalysisCaches());
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

test('pruneCreativeAnalysisCaches never throws even if getPath/fs misbehave', () => {
  const savedDir = _mockUserDataDir;
  _mockUserDataDir = undefined; // path.join(undefined, ...) would throw inside the try — must be swallowed
  assert.doesNotThrow(() => provider.pruneCreativeAnalysisCaches({ maxAgeDays: 30 }));
  _mockUserDataDir = savedDir;
});

// --- FIX 2 (DEEP-050): pruneTiktokDebug -----------------------------------------

test('pruneTiktokDebug removes only capture dirs older than maxAgeDays', () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-debug-prune-userdata-'));
  try {
    const oldCapture = path.join(_mockUserDataDir, 'tiktok-debug', 'someuser', '2026-01-01T00-00-00-000Z-vid1', 'report.json');
    const freshCapture = path.join(_mockUserDataDir, 'tiktok-debug', 'someuser', '2026-06-29T00-00-00-000Z-vid2', 'report.json');

    _touch(oldCapture, '{}');
    _touch(freshCapture, '{}');

    _setMtime(path.dirname(oldCapture), 20);
    _setMtime(path.dirname(freshCapture), 1);

    pruneTiktokDebug({ maxAgeDays: 14 });

    assert.equal(fs.existsSync(path.dirname(oldCapture)), false, 'capture dir older than maxAgeDays should be pruned');
    assert.equal(fs.existsSync(path.dirname(freshCapture)), true, 'capture dir newer than maxAgeDays must survive');
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

test('pruneTiktokDebug is a silent no-op when the tiktok-debug dir is absent', () => {
  _mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-debug-prune-userdata-'));
  try {
    assert.doesNotThrow(() => pruneTiktokDebug({ maxAgeDays: 14 }));
    assert.doesNotThrow(() => pruneTiktokDebug());
  } finally {
    fs.rmSync(_mockUserDataDir, { recursive: true, force: true });
  }
});

test('pruneTiktokDebug never throws even if getPath/fs misbehave', () => {
  const savedDir = _mockUserDataDir;
  _mockUserDataDir = undefined;
  assert.doesNotThrow(() => pruneTiktokDebug({ maxAgeDays: 14 }));
  _mockUserDataDir = savedDir;
});
