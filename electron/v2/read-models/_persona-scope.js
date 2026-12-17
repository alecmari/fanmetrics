'use strict';

// Shared persona-scoping helper for the social read models (dashboard / trends /
// calendar / post-history). Personas are a SOCIAL-ONLY layer that sits ABOVE the
// existing compound-account model: a persona maps to a set of platform accounts
// (account_platforms rows) via the `persona_id` column added in migration 005.
//
// "All personas" === the artist total === today's behavior. There is no row for
// "All personas"; it is the ABSENCE of a filter. So:
//   - personaId == null            → return null (no scoping; byte-for-byte today)
//   - personaId names a real persona → return its enabled platform_keys (may be
//                                       [], an honest empty scoped result)
//   - personaId names a missing one → return null (fall back to artist total)
//
// We always scope on the CONCRETE platform_key (`instagram`, `instagram_2`),
// never on base_platform — compound accounts stay distinct, matching the rest of
// the read side. Streaming/releases are NOT persona-scoped (artist-level); this
// helper is for the four social read models only.

// Resolve an optional persona filter to its set of enabled platform_keys.
// Returns null when there is no active persona filter (so callers can branch to
// their unchanged artist-total path) or the array of platform_keys otherwise.
function resolvePersonaPlatformKeys(db, accountId, personaId) {
  if (personaId == null) return null;
  const persona = db.prepare(
    'SELECT id FROM personas WHERE id = ? AND account_id = ?'
  ).get(personaId, accountId);
  if (!persona) return null; // unknown persona → fall back to artist total
  const rows = db.prepare(
    `SELECT platform_key FROM account_platforms
      WHERE account_id = ? AND persona_id = ? AND enabled = 1`
  ).all(accountId, persona.id);
  return rows.map(r => r.platform_key);
}

// Build a SQL fragment + bound params that scope a posts/snapshots query by a
// persona's platform_keys. `alias` is the table alias used in the query (e.g.
// 'p' for posts, 's' for daily_snapshots). When no persona is active the clause
// is empty and params are unchanged so the query text/bindings are byte-for-byte
// identical to the pre-persona behavior (no regression). An active persona with
// zero platforms yields `AND 1 = 0`, an honest empty set (never the artist
// total).
//
//   const clause = personaPlatformClause(personaKeys, 'p');
//   db.prepare(`... WHERE ...${clause.sql}`).all(accountId, ...clause.params, ...);
function personaPlatformClause(personaKeys, alias) {
  if (personaKeys == null) return { sql: '', params: [] };
  if (personaKeys.length === 0) return { sql: ' AND 1 = 0', params: [] };
  const ph = personaKeys.map(() => '?').join(',');
  return { sql: ` AND ${alias}.platform_key IN (${ph})`, params: personaKeys.slice() };
}

module.exports = { resolvePersonaPlatformKeys, personaPlatformClause };
