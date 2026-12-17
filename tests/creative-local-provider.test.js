'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const provider = require('../electron/creative-analysis/local-lab-provider');

test('local creative provider uses packaged lab and safe module spawn args', () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-provider-'));
  try {
    const invocation = provider._buildInvocation({
      postUrl: 'https://www.instagram.com/p/example',
      postId: 42,
      jobId: 'job-123',
      provider: 'mock',
      userDataDir,
    });

    assert.equal(invocation.args[0], '-m');
    assert.equal(invocation.args[1], 'gemma_video_lab.cli');
    assert.ok(invocation.args.includes('--url'));
    assert.ok(invocation.args.includes('https://www.instagram.com/p/example'));
    assert.ok(invocation.args.includes('--analysis-preset'));
    assert.ok(invocation.args.includes('fast-creative-tab'));
    assert.ok(invocation.args.includes('--provider'));
    assert.ok(invocation.args.includes('mock'));
    assert.ok(invocation.args.includes('--model'));
    assert.ok(invocation.args.includes('gemma4:e4b'));
    assert.ok(invocation.args.includes('--save-evidence'));
    assert.match(invocation.env.PYTHONPATH, /electron[\/\\]creative-analysis[\/\\]lab[\/\\]src/);
    assert.match(invocation.cwd, /electron[\/\\]creative-analysis[\/\\]lab$/);
    assert.equal(invocation.outputDir, path.join(userDataDir, 'creative-analysis', 'runs', '42'));
    assert.equal(invocation.tempDir, path.join(userDataDir, 'creative-analysis', 'tmp', 'job-123'));
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

// --- _loadResult: pipeline telemetry surfacing -------------------------------
// The quality gate in service.js depends on result.pipelineValidationOk being
// a tri-state (true / false / null). The lab has historically written its
// pipeline telemetry into three different locations across versions; the
// provider must read all three so the gate works regardless of which lab
// version produced the run.

function _seedRun({ payload, evidence }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-loadresult-'));
  fs.writeFileSync(path.join(dir, 'creative-tab-payload.json'), JSON.stringify(payload));
  fs.writeFileSync(path.join(dir, 'creative-memory.json'), JSON.stringify({}));
  fs.writeFileSync(path.join(dir, 'pipeline-evidence.json'), JSON.stringify(evidence));
  return dir;
}

test('_loadResult reads pipelineValidationOk=false from evidence.telemetry', () => {
  const dir = _seedRun({
    payload: { status: { analysisStatus: 'complete' }, creativeVerdict: { summary: 'real' } },
    evidence: { telemetry: { validationOk: false }, finalValidation: { ok: true, errors: [] } },
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.pipelineValidationOk, false);
    assert.equal(result.finalValidationOk, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_loadResult falls back to evidence.pipelineTelemetry when evidence.telemetry is absent', () => {
  const dir = _seedRun({
    payload: { status: { analysisStatus: 'complete' } },
    evidence: { pipelineTelemetry: { validationOk: true }, finalValidation: { ok: true } },
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.pipelineValidationOk, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_loadResult falls back to payload._pipelineTelemetry as third location', () => {
  const dir = _seedRun({
    payload: {
      status: { analysisStatus: 'complete' },
      _pipelineTelemetry: { validationOk: false },
    },
    evidence: { finalValidation: { ok: true } },
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.pipelineValidationOk, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_loadResult returns pipelineValidationOk=null when telemetry is absent everywhere', () => {
  const dir = _seedRun({
    payload: { status: { analysisStatus: 'complete' } },
    evidence: { finalValidation: { ok: true } },
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.pipelineValidationOk, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- _loadResult: first-frame visual asset ----------------------------------
// The lab writes the earliest extracted frame to output_dir/first-frame.jpg
// (see lab/src/gemma_video_lab/cli.py). The provider reads it into a Buffer
// (≤300 KB) and attaches it to labResult.visualAsset. Bytes never travel
// through telemetry — only on the top-level field.

function _seedRunWithFrame({ payload, evidence, frameBytes }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-frame-'));
  fs.writeFileSync(path.join(dir, 'creative-tab-payload.json'), JSON.stringify(payload));
  fs.writeFileSync(path.join(dir, 'creative-memory.json'), JSON.stringify({}));
  fs.writeFileSync(path.join(dir, 'pipeline-evidence.json'), JSON.stringify(evidence));
  if (frameBytes) fs.writeFileSync(path.join(dir, 'first-frame.jpg'), frameBytes);
  return dir;
}

test('_loadResult attaches visualAsset when first-frame.jpg exists', () => {
  const frame = Buffer.alloc(512, 0xab);
  frame[0] = 0xff; frame[1] = 0xd8; frame[2] = 0xff; frame[3] = 0xe0;
  const dir = _seedRunWithFrame({
    payload: { status: { analysisStatus: 'complete' } },
    evidence: { finalValidation: { ok: true } },
    frameBytes: frame,
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.ok(result.visualAsset, 'visualAsset should be present');
    assert.equal(result.visualAsset.assetType, 'creative_first_frame');
    assert.equal(result.visualAsset.mimeType, 'image/jpeg');
    assert.equal(result.visualAsset.byteSize, frame.length);
    assert.equal(result.visualAsset.source, 'creative-analysis');
    assert.ok(Buffer.isBuffer(result.visualAsset.bytes));
    assert.equal(result.visualAsset.bytes.length, frame.length);
    assert.equal(result.telemetry.bytes, undefined, 'bytes must not appear in telemetry');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_loadResult returns visualAsset=null when first-frame.jpg is missing', () => {
  const dir = _seedRunWithFrame({
    payload: { status: { analysisStatus: 'complete' } },
    evidence: { finalValidation: { ok: true } },
    frameBytes: null,
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.visualAsset, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_loadResult skips first-frame.jpg larger than 1 MB', () => {
  // 154-3 (A5): cap raised from 300 KB to 1 MB alongside MAX_FRAME_SIDE
  // going from 512px to 1024px (local-lab-provider.js) — a bigger frame
  // needs a bigger cap or it gets silently dropped by this same guard.
  const big = Buffer.alloc(1024 * 1024 + 1, 0xcd);
  big[0] = 0xff; big[1] = 0xd8;
  const dir = _seedRunWithFrame({
    payload: { status: { analysisStatus: 'complete' } },
    evidence: { finalValidation: { ok: true } },
    frameBytes: big,
  });
  try {
    const result = provider._loadResult(dir, 'mock', 'gemma4:e4b');
    assert.equal(result.visualAsset, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
