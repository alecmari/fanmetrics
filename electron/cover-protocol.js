// ---------------------------------------------------------------------------
// COVERS AS RESOURCES (154-6 A1)
//
// Post/release cover art used to travel to the renderer as a full-resolution
// base64 data URI and land INSIDE the rendered HTML string. On the Content
// route that measured 10.5 MB of HTML per render and 79.7 MP of decoded pixels
// for 3.1 MP of displayed pixels (26x), with a scroll p50 of 56 ms/frame.
//
// This module makes a cover an addressable RESOURCE instead of a payload:
//
//   • the bytes are downscaled once, at fetch time, to <= COVER_MAX_EDGE on the
//     long edge (Electron's own nativeImage — sharp is NOT a dependency and
//     must not become one), and the small variant is cached separately in
//     `userData/cover-cache-small/` (the verbatim original stays in
//     `userData/cover-cache/`, unchanged, for the export/report surfaces);
//   • the renderer references it as `sa-cover://<sha1>` — 55 bytes of HTML
//     instead of megabytes — and the browser fetches, decodes and caches it
//     out of band, lazily, at the size it is actually painted.
//
// The protocol is READ-ONLY and resolves ONLY inside the cover-cache dirs. The
// request name must be a bare sha1-shaped token: `../`, absolute paths, and
// anything that is not 40 lowercase hex characters are refused before any path
// is built, and the built path is containment-checked afterwards regardless.
//
// Everything below the Electron seam is a pure function so a plain-node test
// can execute it (tests/cover-protocol.test.js). `require('electron')` outside
// an Electron runtime resolves to the binary path string rather than the API
// object, so nothing here may touch `electron.*` at require time.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let _electron = null;
try { _electron = require('electron'); } catch (_) { _electron = null; }

const SCHEME = 'sa-cover';
// The long-edge budget. Cover art is painted at <= 160 CSS px on every surface
// that draws it (cards, rails, table thumbs); 640 leaves headroom for a 2x-3x
// display and for the release-detail hero without carrying a 4000px master.
const COVER_MAX_EDGE = 640;
// A hard ceiling on what the small variant may weigh, independent of what the
// encoder decides. A 640px JPEG is ~40-120 KB; anything past this cap is
// re-encoded at a lower quality rather than cached and served.
const SMALL_MAX_BYTES = 1024 * 1024; // 1 MB
const SMALL_DIR = 'cover-cache-small';
const ORIGINAL_DIR = 'cover-cache';
// A cache key is exactly sha1-hex. Nothing else is a name this protocol knows.
const KEY_RE = /^[0-9a-f]{40}$/;

// ---------------------------------------------------------------------------
// Keys and paths
// ---------------------------------------------------------------------------

// The SAME key the media:cover handler uses for the on-disk original, so the
// two variants of one cover sit under one name in two directories.
function coverKey(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex');
}

function isSafeCoverKey(name) {
  return typeof name === 'string' && KEY_RE.test(name);
}

function coverUrlFor(key) {
  return `${SCHEME}://${key}`;
}

// Parse `sa-cover://<key>` -> key, or null when the request is not a bare,
// hash-shaped name. This is the ONLY place a request string becomes a name,
// and it refuses before any path exists: traversal segments, absolute paths,
// query/fragment smuggling and non-hex names all land here.
function parseCoverRequest(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:`) return null;
  // The name lives in the authority. A path component is never part of a key,
  // so anything beyond a bare `/` is a refusal rather than something to strip.
  if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.search || parsed.hash) return null;
  const host = decodeURIComponent(parsed.hostname || '');
  return isSafeCoverKey(host) ? host : null;
}

function smallCoverDir(userDataDir) {
  return path.join(userDataDir, SMALL_DIR);
}

function originalCoverPath(userDataDir, key) {
  return path.join(userDataDir, ORIGINAL_DIR, key);
}

// The small variant is stored with the extension of whatever it was encoded
// as, so the protocol can answer with a truthful content-type without a
// sidecar file.
function smallCoverPath(userDataDir, key, contentType) {
  const ext = /png/i.test(String(contentType || '')) ? '.png' : '.jpg';
  return path.join(smallCoverDir(userDataDir), `${key}${ext}`);
}

// Resolve a request to an absolute file inside the small-cover dir, or null.
// Belt AND braces: the name is validated, then the built path is checked for
// containment, so a future change to the name rule cannot silently open a
// traversal.
function resolveCoverFile(rawUrl, userDataDir, { fsImpl = fs } = {}) {
  const key = parseCoverRequest(rawUrl);
  if (!key) return null;
  if (typeof userDataDir !== 'string' || !userDataDir) return null;
  const base = path.resolve(smallCoverDir(userDataDir));
  for (const ext of ['.jpg', '.png']) {
    const candidate = path.resolve(base, `${key}${ext}`);
    if (candidate !== base && !candidate.startsWith(base + path.sep)) continue;
    try {
      if (fsImpl.existsSync(candidate)) {
        return { file: candidate, contentType: ext === '.png' ? 'image/png' : 'image/jpeg', key };
      }
    } catch (_) { /* unreadable -> treat as absent */ }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Downscale
// ---------------------------------------------------------------------------

// Returns { buffer, contentType, width, height } or null when the bytes cannot
// be decoded (nativeImage refuses SVG and anything malformed). A null answer is
// never fatal: the caller keeps the original on disk and simply has no small
// variant to serve for that cover.
function downscaleCoverBuffer(buf, contentType, opts = {}) {
  const maxEdge = Number.isFinite(opts.maxEdge) && opts.maxEdge > 0 ? opts.maxEdge : COVER_MAX_EDGE;
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : SMALL_MAX_BYTES;
  const nativeImage = opts.nativeImage || (_electron && _electron.nativeImage) || null;
  if (!buf || !buf.length || !nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null;

  let img;
  try { img = nativeImage.createFromBuffer(buf); } catch (_) { return null; }
  if (!img) return null;
  try { if (typeof img.isEmpty === 'function' && img.isEmpty()) return null; } catch (_) { return null; }

  let size;
  try { size = img.getSize(); } catch (_) { return null; }
  if (!size || !size.width || !size.height) return null;

  let out = img;
  let width = size.width;
  let height = size.height;
  const longEdge = Math.max(size.width, size.height);
  if (longEdge > maxEdge) {
    const spec = size.width >= size.height
      ? { width: maxEdge, quality: 'good' }
      : { height: maxEdge, quality: 'good' };
    try { out = img.resize(spec); } catch (_) { return null; }
    const scale = maxEdge / longEdge;
    width = Math.max(1, Math.round(size.width * scale));
    height = Math.max(1, Math.round(size.height * scale));
  }

  const wantPng = /png/i.test(String(contentType || ''));
  let bytes = null;
  let type = wantPng ? 'image/png' : 'image/jpeg';
  try {
    bytes = wantPng ? out.toPNG() : out.toJPEG(80);
  } catch (_) {
    bytes = null;
  }
  // The cap is honoured by re-encoding, never by serving something oversized:
  // a PNG that blew the budget becomes a JPEG, and a JPEG becomes a lower-
  // quality JPEG. If even that will not fit, there is no small variant.
  if (bytes && bytes.length > maxBytes) {
    try {
      const retry = out.toJPEG(55);
      if (retry && retry.length && retry.length <= maxBytes) {
        bytes = retry;
        type = 'image/jpeg';
      } else {
        bytes = null;
      }
    } catch (_) {
      bytes = null;
    }
  }
  if (!bytes || !bytes.length) return null;
  return { buffer: Buffer.from(bytes), contentType: type, width, height };
}

// Persist the small variant next to (not inside) the original cache. Never
// throws: a cover that fails to cache small simply has no small variant.
function writeSmallCover(userDataDir, key, small, { fsImpl = fs } = {}) {
  if (!isSafeCoverKey(key) || !small || !small.buffer) return null;
  const target = smallCoverPath(userDataDir, key, small.contentType);
  try {
    fsImpl.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fsImpl.writeFileSync(tmp, small.buffer);
    fsImpl.renameSync(tmp, target);
    return target;
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Electron wiring (the only two functions main.js calls)
// ---------------------------------------------------------------------------

// Must run BEFORE app 'ready'. Standard + secure so the renderer can reference
// it from <img src> under the page CSP; no fetch/stream privileges are granted
// because nothing but the image loader needs to read it.
function registerCoverScheme(electron = _electron) {
  const protocol = electron && electron.protocol;
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') return false;
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: false,
      corsEnabled: false,
      stream: false,
    },
  }]);
  return true;
}

// Must run AFTER app 'ready'. Read-only: every request is a name lookup inside
// the small-cover dir, and anything else is a 400/404 with no disk touched.
function installCoverProtocol(opts = {}) {
  const electron = opts.electron || _electron;
  const protocol = electron && electron.protocol;
  const app = electron && electron.app;
  if (!protocol || typeof protocol.handle !== 'function') return false;
  const getUserDataDir = opts.getUserDataDir || (() => app.getPath('userData'));
  const logger = opts.log || null;

  protocol.handle(SCHEME, async (request) => {
    let hit = null;
    try {
      hit = resolveCoverFile(request && request.url, getUserDataDir());
    } catch (err) {
      if (logger && logger.warn) logger.warn('[sa-cover] resolve failed:', err && err.message);
      hit = null;
    }
    if (!hit) return new Response('', { status: 404 });
    try {
      const bytes = await fs.promises.readFile(hit.file);
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': hit.contentType,
          // The bytes at a key never change (the key IS sha1 of the source
          // URL and the encode is deterministic), so the renderer may keep
          // them for the life of the session and beyond.
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    } catch (err) {
      if (logger && logger.warn) logger.warn('[sa-cover] read failed:', err && err.message);
      return new Response('', { status: 404 });
    }
  });
  return true;
}

module.exports = {
  SCHEME,
  COVER_MAX_EDGE,
  SMALL_MAX_BYTES,
  SMALL_DIR,
  ORIGINAL_DIR,
  coverKey,
  coverUrlFor,
  isSafeCoverKey,
  parseCoverRequest,
  resolveCoverFile,
  smallCoverDir,
  smallCoverPath,
  originalCoverPath,
  downscaleCoverBuffer,
  writeSmallCover,
  registerCoverScheme,
  installCoverProtocol,
};
