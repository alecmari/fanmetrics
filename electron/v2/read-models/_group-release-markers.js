'use strict';

// _group-release-markers.js — shared release-marker derivation with group awareness.
//
// PROBLEM: a raw SELECT * FROM releases gives every member track its own row,
// so a 5-track EP stamped the same date produces 5 separate "Release" markers
// on the chart tooltip labeled as lone singles.
//
// SOLUTION: resolve manual group membership first, then:
//   1. Group members → suppressed from the flat list; the GROUP row emits one
//      marker labeled "<Group title> · <type> · N tracks".
//   2. Group rows without a release_date use the ANCHOR DATE rule (see below).
//   3. Ungrouped same-date releases → collapsed to one marker: "N releases"
//      (tooltip lists titles, capped at 5 + " and N more").
//   4. Lone ungrouped release → today's behavior (title as label).
//
// ── ANCHOR DATE RULE (dateless group parents with mixed-date members) ─────────
// When a group parent has no release_date and its members carry DIFFERENT dates:
//
//   a. If the group itself has a release_date → use it (unchanged, rule 2a).
//   b. If any member's canonical title matches the group title (the "title track"),
//      use that member's date as the anchor. Comparison uses trackKey() from
//      electron/shared/title-key.js.
//   c. Otherwise, use the MODAL (most-common) member date.
//      Ties → latest of the tied dates.
//
// The ANCHOR-DATE marker is labeled as the group:
//   "<Group title> · <EP|Album> · N tracks"
// When some members fall outside the anchor date, honest context is appended:
//   "4 of 5 tracks" instead of "5 tracks" — the full N is on the parent, not
//   the marker subset.
//
// Members on OTHER dates keep their own per-date markers labeled with their
// track titles (the advance-single case: an early single later included on the
// EP stays at its original date with just the track title).
// When several outlier members share a date, they are listed together (the
// existing cap behavior applies).
//
// All-members-share-one-date and group-has-own-date behaviors are unchanged.
//
// ── derivedGroupDates ─────────────────────────────────────────────────────────
// The second export `derivedGroupDates(rawRows)` returns a Map<groupId, string>
// mapping dateless group parent IDs to their derived anchor date (YYYY-MM-DD).
// This is NOT wired into the discography read model in this pass — it is exposed
// here so a future pass can fill a dateless group's display date consistently.
//
// House rules:
//   - Never claim membership that isn't in the group payload (honest only).
//   - Calls escapeHtml on all title strings that reach the label.
//   - release_type is normalized to a display word (ep, album → EP/Album).

const { trackKey } = require('../../shared/title-key');

/**
 * groupReleaseMarkers(rawRows) → [{ id, date, label, title, memberCount? }]
 *
 * @param {Array<{id:string, title:string, date:string, release_type?:string, payload_json?:string}>} rawRows
 *   Flat array of release rows for ONE account, already window-filtered and
 *   ordered however the caller wants (order is preserved for output).
 *   Each row must carry:
 *     id           — release UUID
 *     title        — release title
 *     date         — 'YYYY-MM-DD'
 *   Optional:
 *     release_type — 'single' | 'ep' | 'album' | etc.
 *     payload_json — JSON string; group parents carry { grouping: 'manual' }
 *     members      — pre-resolved [{id, title, date, release_type?}] (for tests
 *                    that inject synthetic data; if absent the caller must have
 *                    resolved membership before passing in rows — see wiring note
 *                    below).
 *
 * The caller is responsible for resolving which releases are group parents and
 * which are members BEFORE calling this function, by injecting the `members`
 * array on each group-parent row. The read model layer does this via
 * _memberIdsByParent (see trends-hub-read-model.js wiring).
 *
 * Returns an array of marker objects in the same date order as the input
 * (deduped by group), each having:
 *   { id, date, label }
 * where `label` is safe for direct HTML insertion (escapeHtml applied).
 */

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _typeWord(releaseType) {
  if (!releaseType) return null;
  const t = String(releaseType).toLowerCase().trim();
  if (t === 'ep') return 'EP';
  if (t === 'album') return 'Album';
  if (t === 'single') return 'Single';
  return null; // omit unknown types from the label
}

function _parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

function _isManualGroup(row) {
  // A row is a manual group parent when its payload carries grouping:'manual'.
  if (row.members && row.members.length > 0) return true; // pre-resolved by caller
  return _parsePayload(row.payload_json).grouping === 'manual';
}

function _isValidDate(d) {
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d);
}

/**
 * Derive the anchor date for a dateless group parent using the anchor-date rule:
 *   a. Title-track match: member whose trackKey(title) === trackKey(group.title).
 *   b. Modal (most-common) date among members; ties → latest.
 *
 * Returns the anchor date string ('YYYY-MM-DD') or null if no member has a date.
 */
function _deriveAnchorDate(group, members) {
  // a. Title-track: find a member whose canonical title matches the group title.
  const groupKey = trackKey(group.title);
  if (groupKey) {
    for (const m of members) {
      if (_isValidDate(m.date) && trackKey(m.title) === groupKey) {
        return m.date;
      }
    }
  }

  // b. Modal date (most common member date); ties → latest.
  const freq = new Map(); // date → count
  for (const m of members) {
    if (!_isValidDate(m.date)) continue;
    freq.set(m.date, (freq.get(m.date) || 0) + 1);
  }
  if (freq.size === 0) return null;

  let maxCount = 0;
  for (const count of freq.values()) { if (count > maxCount) maxCount = count; }
  // All dates that tie for the maximum frequency.
  const tied = Array.from(freq.entries())
    .filter(([, c]) => c === maxCount)
    .map(([d]) => d)
    .sort(); // lexicographic = chronological for ISO dates
  return tied[tied.length - 1]; // latest of the ties
}

/**
 * groupReleaseMarkers — see module-level doc above.
 */
function groupReleaseMarkers(rawRows) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) return [];

  // ── Step 1: classify rows ─────────────────────────────────────────────────
  // group-parent rows, keyed by id
  const groupParents = new Map(); // id → row with .members
  // member release IDs (suppressed from the flat list)
  const memberIds = new Set();

  for (const row of rawRows) {
    if (_isManualGroup(row) && Array.isArray(row.members) && row.members.length > 0) {
      groupParents.set(row.id, row);
      for (const m of row.members) memberIds.add(String(m.id));
    }
  }

  // ── Step 2: expand group parents into one-or-more markers ─────────────────
  const groupMarkers = []; // { id, date, label } for each group

  for (const [, group] of groupParents) {
    const members = group.members;
    const typeWord = _typeWord(group.release_type);
    const totalCount = members.length; // total members in the group (honest denominator)

    // Determine effective release date for the group row itself.
    const groupDate = _isValidDate(group.date) ? group.date : null;

    if (groupDate) {
      // Simple case: the group row carries a release_date — one marker.
      const countSuffix = totalCount === 1 ? '1 track' : `${totalCount} tracks`;
      const base = escapeHtml(group.title || 'Untitled');
      const label = typeWord
        ? `${base} · ${typeWord} · ${countSuffix}`
        : `${base} · ${countSuffix}`;
      groupMarkers.push({ id: group.id, date: groupDate, label });
    } else {
      // No date on the group row — derive from members using the anchor-date rule.
      // Collect distinct member dates (only valid dates).
      const datedMembers = members.filter((m) => _isValidDate(m.date));

      if (datedMembers.length === 0) {
        // No member dates — skip this group's marker (honest: we can't place it).
        continue;
      }

      const byDate = new Map(); // date → [member title, ...]
      for (const m of datedMembers) {
        if (!byDate.has(m.date)) byDate.set(m.date, []);
        byDate.get(m.date).push(m.title || 'Untitled');
      }

      if (byDate.size === 1) {
        // All members share one date → single group marker (unchanged behavior).
        const [[date]] = byDate.entries();
        const countSuffix = totalCount === 1 ? '1 track' : `${totalCount} tracks`;
        const base = escapeHtml(group.title || 'Untitled');
        const label = typeWord
          ? `${base} · ${typeWord} · ${countSuffix}`
          : `${base} · ${countSuffix}`;
        groupMarkers.push({ id: group.id, date, label });
      } else {
        // ── Anchor-date rule: mixed dates ─────────────────────────────────
        // Derive the anchor date using the refined rule (title track → modal →
        // latest tie). The anchor date gets the group label; other dates get
        // per-date member-title markers.
        const anchorDate = _deriveAnchorDate(group, datedMembers);
        const base = escapeHtml(group.title || 'Untitled');

        for (const [date, titles] of byDate.entries()) {
          if (date === anchorDate) {
            // Anchor date: labeled as the group.
            // Count how many members are ON the anchor date vs total dated members.
            const anchorCount = (byDate.get(anchorDate) || []).length;
            const datedTotal = datedMembers.length;
            const isPartial = anchorCount < datedTotal;
            // "4 of 5 tracks" when partial (honest context), otherwise plain count.
            const countSuffix = isPartial
              ? `${anchorCount} of ${totalCount} tracks`
              : (totalCount === 1 ? '1 track' : `${totalCount} tracks`);
            const label = typeWord
              ? `${base} · ${typeWord} · ${countSuffix}`
              : `${base} · ${countSuffix}`;
            groupMarkers.push({ id: group.id, date: anchorDate, label });
          } else {
            // Non-anchor dates: labeled with their member titles (advance-single
            // case — honest, shows exactly what was released on that date).
            const dateTitles = titles.map(escapeHtml).join(', ');
            const label = typeWord
              ? `${base} · ${typeWord} · ${dateTitles}`
              : `${base} · ${dateTitles}`;
            groupMarkers.push({ id: `${group.id}::${date}`, date, label });
          }
        }
      }
    }
  }

  // ── Step 3: collect ungrouped rows ────────────────────────────────────────
  // Rows that are NOT group parents and NOT members of a group.
  const ungrouped = rawRows.filter(
    (r) => !groupParents.has(r.id) && !memberIds.has(String(r.id))
  );

  // ── Step 4: collapse same-date ungrouped releases ─────────────────────────
  const ungroupedByDate = new Map(); // date → [row, ...]
  for (const row of ungrouped) {
    const d = row.date;
    if (!d) continue;
    if (!ungroupedByDate.has(d)) ungroupedByDate.set(d, []);
    ungroupedByDate.get(d).push(row);
  }

  const ungroupedMarkers = [];
  for (const [date, rows] of ungroupedByDate.entries()) {
    if (rows.length === 1) {
      // Lone release — today's behavior.
      ungroupedMarkers.push({ id: rows[0].id, date, label: escapeHtml(rows[0].title || 'Untitled') });
    } else {
      // Multiple releases on the same date — collapse.
      const CAP = 5;
      const shown = rows.slice(0, CAP).map((r) => escapeHtml(r.title || 'Untitled'));
      const overflow = rows.length - CAP;
      const titleList = overflow > 0
        ? `${shown.join(', ')} and ${overflow} more`
        : shown.join(', ');
      ungroupedMarkers.push({
        id: rows[0].id, // representative id (first by input order)
        date,
        label: `${rows.length} releases · ${titleList}`,
      });
    }
  }

  // ── Step 5: merge and sort by date ───────────────────────────────────────
  const all = [...groupMarkers, ...ungroupedMarkers];
  all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return all;
}

/**
 * derivedGroupDates(rawRows) → Map<groupId, string>
 *
 * For each dateless manual-group parent in rawRows, computes the anchor date
 * (same rule as groupReleaseMarkers) and returns a Map<id → 'YYYY-MM-DD'>.
 *
 * Purpose: allows the discography read model (or any other caller) to fill a
 * dateless group's display date consistently with what the trend-chart markers
 * show. NOT wired into the discography read model in this pass — exported for
 * future use.
 *
 * @param {Array} rawRows — same shape as groupReleaseMarkers input
 * @returns {Map<string, string>}
 */
function derivedGroupDates(rawRows) {
  const result = new Map();
  if (!Array.isArray(rawRows)) return result;

  for (const row of rawRows) {
    // Skip rows that already have a date (nothing to derive).
    if (_isValidDate(row.date)) continue;
    // Must be a manual group parent with pre-resolved members.
    if (!_isManualGroup(row)) continue;
    if (!Array.isArray(row.members) || row.members.length === 0) continue;

    const datedMembers = row.members.filter((m) => _isValidDate(m.date));
    if (datedMembers.length === 0) continue;

    const anchor = _deriveAnchorDate(row, datedMembers);
    if (anchor) result.set(row.id, anchor);
  }

  return result;
}

module.exports = { groupReleaseMarkers, derivedGroupDates };
