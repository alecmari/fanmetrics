'use strict';

// Main-process guard for the media:cover proxy (xss-a-r2-5).
//
// media:cover fetches whatever http(s) artwork URL a release/post record holds.
// Those records can come from a capture or a synced edition, so the URL is
// untrusted: without a guard a hostile payload makes this Mac issue a GET to
// 127.0.0.1:<port>, a LAN admin endpoint, link-local cloud metadata, etc.
// (blind SSRF — the reply is only used when it is an image, but the request
// itself is the harm). The guard resolves the hostname first and refuses
// loopback / private / link-local / unspecified / CGNAT / multicast targets,
// and the fetch loop follows redirects by hand so every hop is re-checked.

const dns = require('node:dns');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const MAX_REDIRECTS = 3;

function _v4Blocked(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;           // this-net, RFC1918, loopback
  if (a === 100 && b >= 64 && b <= 127) return true;          // CGNAT 100.64/10
  if (a === 169 && b === 254) return true;                     // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;            // RFC1918
  if (a === 192 && b === 168) return true;                     // RFC1918
  if (a === 192 && b === 0 && p[2] === 0) return true;        // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true;       // benchmarking
  if (a >= 224) return true;                                   // multicast + reserved + broadcast
  return false;
}

// Expand an IPv6 literal to 8 16-bit groups (null when malformed). A trailing
// dotted quad is folded into two groups.
function _v6Groups(s) {
  let str = s;
  const dq = /(\d+\.\d+\.\d+\.\d+)$/.exec(str);
  if (dq) {
    const q = dq[1].split('.').map(Number);
    if (q.some((n) => !Number.isInteger(n) || n > 255)) return null;
    str = `${str.slice(0, dq.index)}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...(halves.length === 2 ? Array(fill).fill('0') : []), ...tail];
  const g = all.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return g.length === 8 && g.every((n) => Number.isInteger(n)) ? g : null;
}

function _v4FromGroups(hi, lo) {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

function _v6Blocked(ip) {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const g = _v6Groups(s);
  if (!g) return true;
  if (g.every((n) => n === 0) || (g.slice(0, 7).every((n) => n === 0) && g[7] === 1)) return true; // :: and ::1
  const zero5 = g.slice(0, 5).every((n) => n === 0);
  if (zero5 && (g[5] === 0xffff || g[5] === 0)) return _v4Blocked(_v4FromGroups(g[6], g[7])); // ::ffff:a.b.c.d, ::a.b.c.d
  if (g.slice(0, 4).every((n) => n === 0) && g[4] === 0xffff && g[5] === 0) {
    return _v4Blocked(_v4FromGroups(g[6], g[7]));                // ::ffff:0:a.b.c.d (IPv4-translated)
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) {                         // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    return g[2] === 1 ? true : _v4Blocked(_v4FromGroups(g[6], g[7]));
  }
  if (g[0] === 0x2002) return _v4Blocked(_v4FromGroups(g[1], g[2])); // 6to4 2002:a.b.c.d::/48
  if (g[0] === 0x2001 && g[1] === 0) return true;                  // Teredo 2001::/32
  if ((g[0] & 0xffc0) === 0xfe80) return true;                     // fe80::/10 link-local
  if ((g[0] & 0xfe00) === 0xfc00) return true;                     // fc00::/7 ULA
  if ((g[0] & 0xff00) === 0xff00) return true;                     // multicast
  return false;
}

/** True when an IP literal is loopback/private/link-local/etc. (or not an IP). */
function isBlockedAddress(ip) {
  const kind = net.isIP(String(ip).replace(/^\[|\]$/g, ''));
  if (kind === 4) return _v4Blocked(ip);
  if (kind === 6) return _v6Blocked(ip);
  return true;
}

/**
 * Resolve `url`'s host and decide whether it is a public http(s) target.
 * Returns { ok: true, url: URL } or { ok: false, reason }.
 * `lookup` is injectable for tests: async (hostname) => [{ address }].
 */
async function checkCoverTarget(url, { lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return { ok: false, reason: 'invalid url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid url' };
  }
  if (parsed.username || parsed.password) return { ok: false, reason: 'blocked host' };
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return { ok: false, reason: 'blocked host' };
  }
  if (net.isIP(host)) {
    return isBlockedAddress(host) ? { ok: false, reason: 'blocked host' } : { ok: true, url: parsed };
  }
  const resolve = lookup || ((h) => dns.promises.lookup(h, { all: true }));
  let addrs;
  try {
    addrs = await resolve(host);
  } catch (_) {
    return { ok: false, reason: 'host did not resolve' };
  }
  if (!Array.isArray(addrs) || addrs.length === 0) return { ok: false, reason: 'host did not resolve' };
  if (addrs.some((a) => isBlockedAddress(a && a.address))) return { ok: false, reason: 'blocked host' };
  return { ok: true, url: parsed };
}

/**
 * A fetch()-shaped request whose connection is pinned to a validated address:
 * the socket `lookup` re-checks every resolved address at connect time, so a
 * DNS answer that changes between checkCoverTarget() and the connect (rebinding)
 * is refused. No redirects are followed (the caller does that, hop by hop).
 */
function pinnedFetch(href, init = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(href);
    const mod = u.protocol === 'https:' ? https : http;
    const lookup = (hostname, opts, cb) => {
      dns.lookup(hostname, { ...opts, all: true }, (err, addrs) => {
        if (err) return cb(err);
        const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: 4 }];
        if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
          return cb(new Error('blocked host'));
        }
        if (opts && opts.all) return cb(null, list);
        return cb(null, list[0].address, list[0].family);
      });
    };
    const req = mod.request(u, { method: 'GET', headers: init.headers || {}, lookup, signal: init.signal }, (res) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) v.forEach((x) => headers.append(k, x)); else if (v != null) headers.set(k, String(v));
      }
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve(new Response(null, { status, headers }));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers })));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * fetch() that checks the target first and follows redirects manually,
 * re-checking every hop. Throws Error('blocked host' | ...) on a refused hop.
 */
// Apple's capture API returns a size template, not a fetchable image URL.
// Resolve only known Apple CDN hosts; validation/pinned DNS still applies.
function normalizeCoverUrl(raw) {
  if (typeof raw !== 'string') return raw;
  let u;
  try { u = new URL(raw); } catch (_) { return raw; }
  if (u.protocol !== 'https:' || !/(^|\.)mzstatic\.com$/i.test(u.hostname)) return raw;
  u.pathname = u.pathname.replace(/(?:\{|%7B)(w|h|c)(?:\}|%7D)/gi, (_, key) => key.toLowerCase() === 'c' ? 'bb' : '600');
  return u.href;
}

async function guardedCoverFetch(url, init, { fetchImpl = pinnedFetch, lookup } = {}) {
  let current = normalizeCoverUrl(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const check = await checkCoverTarget(current, { lookup });
    if (!check.ok) throw new Error(check.reason);
    const res = await fetchImpl(check.url.href, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      let next;
      try {
        next = new URL(res.headers.get('location'), check.url).href;
      } catch (_) {
        throw new Error('invalid redirect');
      }
      current = next;
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

module.exports = { isBlockedAddress, checkCoverTarget, guardedCoverFetch, pinnedFetch, normalizeCoverUrl };
