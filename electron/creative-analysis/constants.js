'use strict';

const PROVIDER = Object.freeze({
  ollama: 'ollama',
  embedded: 'embedded',
  mock: 'mock',
});

// Creative Analysis bundles the Gemma 4 E4B IT model (GGUF + vision projector).
// We pull from the unsloth community GGUF repo because Google's official repo
// only ships safetensors. The user is prompted to install on first analyze.
//
// Q4_K_M strikes the right quality/size balance for a 4B-effective-param model.
// The F16 mmproj is the smaller of the two viable projectors and works on both
// CPU and Metal — the F32 variant is only worth shipping if numerical drift
// becomes a real problem in practice.
//
// P0-09 (RUNTIME supply chain): this is a ~6 GB download from a third-party
// community repo that the inference sidecar then mmaps. Two things make it
// verifiable rather than merely hoped-for:
//
//   1. `revision` pins an immutable commit sha instead of the mutable `main`
//      branch, so a force-push / repo takeover cannot silently change what the
//      resolve URL serves.
//   2. `sha256` pins the exact file content. electron/creative-analysis/
//      model-verify.js hashes each artifact after download and BEFORE first
//      use; a mismatch deletes the file and refuses the install.
//
// Digests + sizes come from the Hugging Face paths-info API (`lfs.oid` is the
// file's sha256), read at the pinned revision:
//   curl -sS -X POST -H 'Content-Type: application/json' \
//     -d '{"paths":["<file>"]}' \
//     https://huggingface.co/api/models/<repo>/paths-info/<revision>
// Repin BOTH the revision and the digests together — never one without the other.
const CREATIVE_MODEL = Object.freeze({
  id: 'gemma-4-E4B-it',
  hfRepo: 'unsloth/gemma-4-E4B-it-GGUF',
  // Immutable commit sha of unsloth/gemma-4-E4B-it-GGUF (provenance:
  // huggingface.co/api/models/unsloth/gemma-4-E4B-it-GGUF, 2026-07-27).
  revision: 'bfc15c382204943c3a8fff0c750b94ae2364d7a3',
  weights: Object.freeze({
    file: 'gemma-4-E4B-it-Q4_K_M.gguf',
    sizeBytes: 4_977_171_584, // exact, from paths-info at the pinned revision
    sha256: '85a896a047553e842f25297ee5b031d64ff30147d9c4af17b1e4b394cd1fab87',
  }),
  mmproj: Object.freeze({
    file: 'mmproj-F16.gguf',
    sizeBytes: 990_372_672, // exact, from paths-info at the pinned revision
    sha256: 'ddf46c21d7078e95338cfc22306b19b276a29a5ad089023449dd54d4b6170a51',
  }),
  // Total bytes the user must download. Used for pre-flight UI copy and disk-
  // space checks before kicking off the install.
  totalSizeBytes: 5_967_544_256,
});

// Map a model filename → its pinned sha256. Returns undefined for anything not
// in the bundle, which model-verify.js treats as unpinned ⇒ refuse.
function creativeModelSha256(file) {
  if (file === CREATIVE_MODEL.weights.file) return CREATIVE_MODEL.weights.sha256;
  if (file === CREATIVE_MODEL.mmproj.file) return CREATIVE_MODEL.mmproj.sha256;
  return undefined;
}

function creativeModelHfUri(file) {
  // Use the unambiguous full HuggingFace HTTPS URL rather than the
  // shorthand hf:user/repo:file form. node-llama-cpp's URI parser is
  // picky about which separator (slash vs colon) marks the file qualifier
  // and the format has shifted across 3.x point releases. The resolve URL
  // is supported on every version we ship and is also what curl-style
  // smoke tests use, so failure modes are easier to reproduce.
  //
  // The revision segment is the pinned commit sha, NOT `main`: `main` is a
  // moving target and would defeat the sha256 pins below it.
  return `https://huggingface.co/${CREATIVE_MODEL.hfRepo}/resolve/${CREATIVE_MODEL.revision}/${file}`;
}

// Embedded inference sidecar (llama.cpp's llama-server). We bundle a
// per-platform binary; the sidecar loads the GGUF + mmproj from the model-
// install directory and exposes an OpenAI-compatible HTTP API on a
// localhost ephemeral port. Only the wire shape inside _post_ollama_chat
// changes; the rest of the Python pipeline is untouched.
const LLAMA_SERVER = Object.freeze({
  // Subdirectory under electron/creative-analysis/llama-server-bins/ that
  // holds the platform-specific binary. v1 ships only mac-arm64.
  binPlatformDir: process.platform === 'darwin' && process.arch === 'arm64'
    ? 'mac-arm64'
    : null,
  binExeName: process.platform === 'win32' ? 'llama-server.exe' : 'llama-server',

  // CLI defaults. Context size of 4096 is plenty for our prompts (single-
  // frame description + small JSON output); upstream's 32K recommendation
  // is for general chat. We can raise this later if synthesis prompts grow.
  ctxSize: 4096,

  // Full Metal offload is only safe when total RAM comfortably exceeds the
  // ~6 GB of weights + KV cache. On 8 GB Macs we drop to CPU to avoid
  // OOM/swap. Threshold expressed in bytes.
  gpuFullOffloadMinTotalMemBytes: 16 * 1024 * 1024 * 1024,

  // Health-poll timing during ensureRunning(). 60 s is generous for a cold
  // start on slow disks; once weights are in page cache the second start is
  // sub-second.
  healthTimeoutMs: 60_000,
  healthPollIntervalMs: 500,

  // Stop the sidecar after 30 min with no successful HTTP calls. Mirrors
  // the existing llama-engine convention but measures wall-clock since the
  // last successful request, not since spawn — long video analyses can
  // legitimately exceed 30 min.
  idleTimeoutMs: 30 * 60 * 1000,
  idleCheckIntervalMs: 60_000,

  // Graceful shutdown: SIGTERM, then SIGKILL after this much time.
  shutdownGraceMs: 5_000,
});

const MODE = Object.freeze({
  creativeTab: 'fast-creative-tab',
});

const SUPPORTED_BASES = Object.freeze(['instagram', 'facebook', 'tiktok', 'youtube']);

// Progress labels emitted by the local-lab CLI and the embedded llama-server
// sidecar. Kept as a shared list so the renderer chips can map them to human
// copy without string-matching provider internals.
const PROGRESS_STAGES = Object.freeze([
  'queued',
  'loading-model',     // emitted by llama-server.js during cold-start spawn + /health wait
  'resolving-source',
  'downloading',
  'extracting-frames',
  'analyzing-audio',   // emitted by the lab while running librosa / whisper
  'analyzing',
  'synthesizing',
  'validating',
  'writing-memory',
  'finalizing',
]);

// Defaults used when a setting is missing/unset. Read-only — the live value
// comes from settings.json through the service.
const DEFAULTS = Object.freeze({
  enabled: false,
  autoQueue: false,
  provider: PROVIDER.ollama,
  mode: MODE.creativeTab,
  model: 'gemma4:e4b',
  maxDurationSec: 180,
  maxFileMb: 500,
  labPath: '',
  pythonPath: '',
});

module.exports = {
  PROVIDER,
  MODE,
  SUPPORTED_BASES,
  PROGRESS_STAGES,
  DEFAULTS,
  CREATIVE_MODEL,
  creativeModelHfUri,
  creativeModelSha256,
  LLAMA_SERVER,
};
