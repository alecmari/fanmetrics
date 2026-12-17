'use strict';

function nowIso() {
  // PLAN-TEAM-SYNC §5.3b: an owner tool run twice by team/bundle-run (working
  // copy, then live) writes the same time both runs.
  try {
    const at = require('../../../team/tool-sandbox').pinnedAt();
    if (at) return at;
  } catch (_) { /* no sandbox */ }
  return new Date().toISOString();
}

function toIso(d) {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString();
  if (typeof d === 'string') return d;
  return null;
}

function toDateKey(d) {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  if (isNaN(date.getTime())) return null;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

module.exports = { nowIso, toIso, toDateKey };
