'use strict';

// ICS / iCalendar export (INTEGRATIONS-SPEC §a) — pure string assembly, no I/O.
// One VEVENT per release that has a release_date, all-day (DTSTART;VALUE=DATE) so
// there is zero TZ ambiguity, plus a -P7D display VALARM ("Release in 7 days").
// RFC 5545: CRLF line endings, TEXT escaping (\ ; , and newlines), 75-octet folding.

// Escape a TEXT value per RFC 5545 §3.3.11 (backslash first, then ; , and newline).
function _escapeText(s) {
  return String(s == null ? '' : s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// Bare 'YYYY-MM-DD' (or ISO) → 'YYYYMMDD' for a VALUE=DATE field. Date portion only,
// so the local time zone never shifts the day (TZ-safe all-day handling).
function _dateCompact(iso) { return String(iso).slice(0, 10).replace(/-/g, ''); }

// All-day DTEND is exclusive — the day AFTER the release date (UTC-safe arithmetic).
function _plusOneDayCompact(iso) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

// now → 'YYYYMMDDTHHmmssZ' (UTC DTSTAMP).
function _stamp(now) {
  const d = now instanceof Date ? now : new Date(now || Date.now());
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function _titleCase(s) {
  const t = String(s || '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

// Fold a content line to ≤75 octets per RFC 5545 §3.1 (continuation = CRLF + space).
// Approximates octets by chars (content is ASCII-dominant); over-folding is harmless.
function _fold(line) {
  if (line.length <= 75) return line;
  const out = [];
  let rest = line;
  out.push(rest.slice(0, 75));
  rest = rest.slice(75);
  while (rest.length > 74) { out.push(` ${rest.slice(0, 74)}`); rest = rest.slice(74); }
  if (rest.length) out.push(` ${rest}`);
  return out.join('\r\n');
}

/**
 * buildReleaseCalendar(releases, opts?) → RFC 5545 VCALENDAR string (CRLF lines).
 *
 * @param {Array} releases - [{ id, title, releaseType, releaseDate, sources?:[platformKey] }]
 *                           Releases with a null/empty releaseDate are SKIPPED.
 * @param {object} [opts]
 * @param {string} [opts.artistName='']
 * @param {Date|string|number} [opts.now] - DTSTAMP source (default now)
 */
function buildReleaseCalendar(releases, { artistName = '', now } = {}) {
  const stamp = _stamp(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fanmetrics//Release Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || !r.releaseDate) continue; // only dated releases get a VEVENT
    const platforms = Array.isArray(r.sources) ? r.sources.join(', ') : String(r.platforms || '');
    const typeWord = _titleCase(r.releaseType) || 'Release';
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${r.id}@fanmetrics`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART;VALUE=DATE:${_dateCompact(r.releaseDate)}`);
    lines.push(`DTEND;VALUE=DATE:${_plusOneDayCompact(r.releaseDate)}`);
    lines.push(`SUMMARY:${_escapeText(`${r.title} — ${typeWord} Release`)}`);
    lines.push(`DESCRIPTION:${_escapeText(`Artist: ${artistName}\nPlatforms: ${platforms}`)}`);
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push('TRIGGER:-P7D');
    lines.push(`DESCRIPTION:${_escapeText(`Release in 7 days: ${r.title}`)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(_fold).join('\r\n')}\r\n`;
}

module.exports = { buildReleaseCalendar, _escapeText };
