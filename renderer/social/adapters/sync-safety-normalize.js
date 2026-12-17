// adapters/sync-safety-normalize.js — keep the 1.8.3 safety-net fields of the
// edition status (service.status() verbatim) in one small, plain shape.
//
// A LEAF module on purpose: it imports nothing, so edition-sync-adapter.js can
// use it without an import cycle. Pure; never throws; every missing source is [].
// Partition and key strings are validated here, so nothing downstream ever
// builds a selector or a label from an arbitrary string.

const PART_RE = /^(org|artist:[A-Za-z0-9_.-]{1,80}(:[a-z0-9_-]{1,32})?)$/;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const CAP = 50;

const _obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const _num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const _date = (v) => (typeof v === 'string' && v ? v.slice(0, 40) : null);
const _part = (v) => (typeof v === 'string' && PART_RE.test(v) ? v : null);
const _key = (v) => (typeof v === 'string' && KEY_RE.test(v) ? v : null);
const _list = (v) => (Array.isArray(v) ? v : []);

function _mode(v) { return v === 'enforce' ? 'enforce' : 'warn'; }

function _shrink(x) {
  const o = _obj(x);
  const partition = _part(o.partition);
  if (!partition) return null;
  return {
    partition,
    serverKey: _key(o.serverKey),
    seq: _num(o.seq),
    before: _num(o.before),
    after: _num(o.after),
    lost: _num(o.lost),
    pct: _num(o.pct),
    mode: _mode(o.mode),
    at: _date(o.at),
  };
}

function _declinedFrom(parts, out, seen) {
  for (const [k, raw] of Object.entries(_obj(parts))) {
    const p = _obj(raw);
    const code = _obj(p.lastError).code;
    if (code !== 'E_EDITION_DECLINED') continue;
    const serverKey = _key(k);
    const partition = _part(p.localPartition) || _part(p.partition) || _part(k);
    if (!serverKey || !partition || seen.has(serverKey)) continue;
    seen.add(serverKey);
    out.push({ serverKey, partition, seq: _num(_obj(p.lastError).seq), at: _date(_obj(p.lastError).at) });
  }
}

/** normalizeSafety(raw) → { shrinkBlocks, shrinkWarnings, verifyFailures, localShrink, declined } */
export function normalizeSafety(raw) {
  const r = _obj(raw);
  const shrinkBlocks = [];
  for (const x of _list(r.shrinkBlocks)) {
    const s = _shrink(x);
    if (s) shrinkBlocks.push({ ...s, kept: _date(_obj(x).kept) });
  }
  const shrinkWarnings = [];
  for (const x of _list(r.shrinkWarnings)) {
    const s = _shrink(x);
    if (s) shrinkWarnings.push(s);
  }
  const verifyFailures = [];
  for (const x of _list(r.verifyFailures)) {
    const o = _obj(x);
    const serverKey = _key(o.serverKey);
    if (!serverKey) continue;
    verifyFailures.push({
      serverKey,
      kind: typeof o.kind === 'string' ? o.kind.slice(0, 40) : null,
      partition: _part(o.partition),
      seq: _num(o.seq),
      at: _date(o.at),
    });
  }
  const localShrink = [];
  const seenL = new Set();
  const pushL = (e) => {
    if (!e.partition || seenL.has(e.partition)) return;
    seenL.add(e.partition);
    localShrink.push(e);
  };
  for (const w of Object.values(_obj(_obj(r.publisher).shrinkWarnings))) {
    const o = _obj(w);
    pushL({
      partition: _part(o.partition),
      blocked: o.blocked === true,
      acked: o.acked === true,
      mode: _mode(o.mode),
      lost: _num(o.lost),
      pct: _num(o.pct),
      at: _date(o.at),
    });
  }
  const svcPub = _obj(_obj(_obj(r.serviceEditions).publisher).partitions);
  for (const [k, v] of Object.entries(svcPub)) {
    const err = _obj(v).error;
    const code = typeof err === 'string' ? err : _obj(err).code;
    if (code !== 'E_EDITION_SHRINK_LOCAL') continue;
    pushL({ partition: _part(k), blocked: true, acked: false, mode: 'enforce', lost: null, pct: null, at: _date(_obj(err).at) });
  }
  const declined = [];
  const seenD = new Set();
  _declinedFrom(_obj(r.receiver).partitions, declined, seenD);
  _declinedFrom(_obj(_obj(r.serviceEditions).receiver).partitions, declined, seenD);
  return {
    shrinkBlocks: shrinkBlocks.slice(0, CAP),
    shrinkWarnings: shrinkWarnings.slice(0, CAP),
    verifyFailures: verifyFailures.slice(0, CAP),
    localShrink: localShrink.slice(0, CAP),
    declined: declined.slice(0, CAP),
  };
}
