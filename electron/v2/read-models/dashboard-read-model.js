'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — MAX(snapshot_date) subqueries and first-reading dates (tracking-start markers) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots'); // 1.6 B5 corrections seam
// FU-IMPORT F2/F3: rows the history import wrote are told apart (importedSql) and
// their rounded metrics read (approxSeamSql, paired with snapshotsFrom on the same
// alias). An imported reading is never a capture: it never moves lastScrapedAt or a
// card's scrapedAt, and it is its own source in the Δ7d change (it never baselines a
// captured reading). A K/M import is marked like followers_source 'rounded' (≈).
const { IMPORT_PROVENANCE } = require('../import/history/preview');
function _approxList(row) {
  return row && typeof row.approx_metrics === 'string' ? row.approx_metrics.split(',') : [];
}

const { tryDb } = require('../db/helpers/db-safe');
const visualAssetsReadModel = require('./post-visual-assets');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
// HARD-008 / HARD-019: view capability lives in one shared module
// (./_metric-capability) so the policy can never diverge per-surface, and it is
// keyed by (base_platform, post_type, value) rather than by platform name. A
// stored integer 0 passes every downstream null guard, so it must be recognized
// as the fabrication it is HERE — on a shape that cannot report views at all
// (Bluesky, IG static images, FB photo/text posts) and on a lifetime counter
// that read 0.
const { measuredViews } = require('./_metric-capability');
// optimize-16 w0-3 (2026-09-25): the Δ7d follower change is computed by the ONE
// audience-change primitive (./presentation/audience-change). It replaced the
// rank-equality rule that lived here (graph/exact both "4", a NULL source read
// as "rounded"), which disagreed with the renderer's same-source rule: exact
// source strings now. A NULL / empty followers_source is one "untagged" source;
// the legacy store's literal 'unknown' is a RECORDED label and stays its own
// source, distinct from untagged (same as the helper and Audience's
// chainedIndex).
const { audienceChange, markChangeExactness } = require('./presentation/audience-change');
// release-18 insights: the 90-day vs 365-day long trend per core metric
// (additive `longTrends`; every existing field is untouched).
const { longTrendsFromDb } = require('./_long-trends');
const { centralTodayKey } = require('./_date-utils');
// 1.9 Plan E task 7 (B9): each platform tile carries the facts of the snapshot
// its headline figure comes from.
const { sourceFactsForSnapshot, peerLabels } = require('./presentation/source-facts');

const EMPTY = Object.freeze({
  artist: null,
  platformCards: [],
  recentPosts: [],
  recentPostGroups: [],
  // AI anomalies are intentionally excluded — callers should fetch from ai:get-anomalies separately.
  anomalies: null,
  postsIndexed: 0,
  lastIndexedAt: null,
});

// Max posts per platform_key tab on the dashboard "Recent posts" section. Older
// rows naturally roll off this window as fresher metric captures land; the raw
// posts rows stay in the archive (post-history / calendar read models).
const RECENT_PER_PLATFORM_LIMIT = 20;


// The base-aware reach value lives in ./reach (hardening #6); the list of
// listener-reporting services it reads is the platform registry's
// isForArtistsService (1.9 Plan E N3), so the dashboard cards, the workspace
// audience list and the Trends streaming/social routing can never diverge.
const { reachValue, reachReading } = require('./reach');

// A finite reading, or null when the row carries no usable audience metric.
function _reach(row) {
  return reachValue(row.base_platform, row.followers, row.monthly_listeners, row.listeners);
}

function _caption(row) {
  return row.caption || row.title || row.description || 'Untitled post';
}

// HARD-030: surface a numeric payload metric only when it is genuinely present.
// A missing/non-finite value stays null so the renderer shows "—" rather than a
// fabricated 0. Note this intentionally keeps a real measured 0 (Number.isFinite(0)
// is true) — honesty cuts both ways.
function _finiteOrNull(v) {
  return Number.isFinite(v) ? v : null;
}

function loadDashboard(accountId, { personaId, asOfDate, longTrends: wantLongTrends = false } = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const account = db.prepare(
    'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  // W4: asOfDate caps every query so the report reflects the state as of that
  // date. null = current behavior (no cap). Must be a 'YYYY-MM-DD' string.
  // Validated at the IPC boundary (validateAsOfDate) before it reaches here.
  const dateFilter = (typeof asOfDate === 'string' && asOfDate) ? asOfDate : null;

  // Persona scope (shared with the trends/calendar/post-history read models —
  // see ./_persona-scope). null = no filter (today's artist-total behavior,
  // byte-for-byte). A real persona → its enabled platform_keys (may be []).
  const personaKeys = resolvePersonaPlatformKeys(db, accountId, personaId);
  const personaKeySet = personaKeys ? new Set(personaKeys) : null;

  // Enabled platforms for this account. We also pull label/username/profile_url
  // so the dashboard tab strip can disambiguate compound accounts (e.g.
  // `instagram` vs `instagram_2`) instead of rendering two identical tabs.
  // When a persona filter is active, restrict to that persona's platform_keys.
  const allPlatformRows = db.prepare(
    `SELECT platform_key, base_platform, label, username, profile_url
       FROM account_platforms
      WHERE account_id = ? AND enabled = 1
      ORDER BY base_platform, platform_key`
  ).all(accountId);
  const platformRows = personaKeySet
    ? allPlatformRows.filter(r => personaKeySet.has(r.platform_key))
    : allPlatformRows;
  const enabledPlatforms = platformRows.map(r => r.platform_key);
  const platformMetaByKey = {};
  for (const r of platformRows) platformMetaByKey[r.platform_key] = r;

  // Latest snapshot per platform_key for this account.
  // 3.2.0 (Gemini A/B fix): also pull `payload_json` so we can surface
  // `followers_source` / `followers_displayed` / `followers_graph_error`
  // to the dashboard card. The discrete columns above only carry the
  // headline integer — without the payload, an exact Graph value renders
  // indistinguishable from a rounded DOM scrape.
  // When asOfDate is set, cap to the latest snapshot_date <= asOfDate so the
  // report shows only data from that week (honest: no future data leaking in).
  const snapDateCap = dateFilter ? ' AND snapshot_date <= ?' : '';
  const snapDateCapParams = dateFilter ? [dateFilter] : [];
  const snapRowsAll = db.prepare(`
    SELECT s.platform_key, s.base_platform, s.snapshot_date,
           s.followers, s.monthly_listeners, s.listeners,
           s.scraped_at, s.total_posts, s.payload_json,
           ${correctedCol(db, 's')} AS corrected_metrics,
           ${IMPORT_PROVENANCE.approxSeamSql(db, 's')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('s')} AS imported
    FROM ${snapshotsFrom(db, 's')}
    JOIN (
      SELECT platform_key, MAX(snapshot_date) AS d
      FROM daily_snapshots WHERE account_id = ?${snapDateCap} GROUP BY platform_key
    ) m ON m.platform_key = s.platform_key AND m.d = s.snapshot_date
    WHERE s.account_id = ?
    ORDER BY s.scraped_at ASC
  `).all(accountId, ...snapDateCapParams, accountId);
  // Multiple scrapes can land on the same snapshot_date; the loop below keeps
  // the LAST row per platform_key, and the ASC scraped_at order makes that the
  // freshest one (so a later scrape's avatar/provenance wins, not an arbitrary
  // earlier row).
  // Persona scope: keep only snapshots for the persona's platform_keys. When no
  // persona is active this is the full artist set (unchanged behavior). totalReach
  // / lastScrapedAt below derive from this scoped set so a persona's reach is its
  // own platforms only, never the artist total.
  const snapRows = personaKeySet
    ? snapRowsAll.filter(r => personaKeySet.has(r.platform_key))
    : snapRowsAll;
  const snapByPlatform = {};
  for (const r of snapRows) snapByPlatform[r.platform_key] = r;

  // Cheap parse helper. payload_json is the full normalized scrape result;
  // we only need three fields. Tolerate malformed rows (legacy entries)
  // by returning empty.
  function _payloadMeta(row) {
    if (!row || !row.payload_json) return {};
    try {
      const parsed = JSON.parse(row.payload_json);
      return {
        followers_source: typeof parsed.followers_source === 'string' ? parsed.followers_source : null,
        followers_displayed: Number.isFinite(parsed.followers_displayed) ? parsed.followers_displayed : null,
        followers_graph_error: typeof parsed.followers_graph_error === 'string' ? parsed.followers_graph_error : null,
        // Profile avatar URL (http(s) only). Warmed via the media:cover proxy
        // in the renderer, same path as post covers.
        avatar: typeof parsed.avatar === 'string' && /^https?:\/\//i.test(parsed.avatar) ? parsed.avatar : null,
        // HARD-030: Spotify (and other streaming) account-level period metrics.
        // The sync worker now persists these into daily_snapshots.payload_json
        // (upsertDailySnapshot JSON-stringifies the whole snapshot); they have
        // no dedicated column. We surface them honestly: a metric the capture
        // didn't carry stays null (never a fabricated 0), so the renderer shows
        // "—". streams = period stream total, saves, playlist_adds, monthly
        // active listeners, streams-per-listener.
        streams: _finiteOrNull(parsed.streams),
        saves: _finiteOrNull(parsed.saves),
        playlistAdds: _finiteOrNull(parsed.playlist_adds),
        monthlyActiveListeners: _finiteOrNull(parsed.monthly_active_listeners),
        streamsPerListener: _finiteOrNull(parsed.streams_per_listener),
      };
    } catch (_) {
      return {};
    }
  }

  // Rolling 30-day follower history per platform for delta7d. Anchor the
  // window on the account's most-recent snapshot_date, not wall-clock today —
  // imported / slightly stale workspaces may have no rows within the last 30
  // days relative to now, which previously caused delta7d to collapse to null
  // even when a valid 7-day comparison existed inside the available history.
  // Anchor the 30-day history window. When asOfDate is set, cap to snapshots
  // at or before that date so the delta lookback is relative to the as-of anchor,
  // not wall-clock today. Default (no asOfDate): anchor on the latest snapshot.
  const latestSnapRow = db.prepare(
    `SELECT MAX(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ?${snapDateCap}`
  ).get(accountId, ...snapDateCapParams);
  const anchorDateStr = (latestSnapRow && latestSnapRow.d)
    ? latestSnapRow.d
    : (dateFilter || new Date().toISOString().slice(0, 10));
  const anchor = new Date(anchorDateStr + 'T00:00:00Z');
  anchor.setUTCDate(anchor.getUTCDate() - 30);
  const thirtyDaysAgo = anchor.toISOString().slice(0, 10);
  // FLIP-FLOP FIX: also pull followers_source so the Δ7d delta can refuse to
  // difference a rounded endpoint against an exact one (a fake "+600" step that
  // is really a rounding artifact — 13,602 exact vs "13K"→13000 rounded).
  const histRows = db.prepare(`
    SELECT platform_key, base_platform, snapshot_date,
           followers, monthly_listeners, listeners, followers_source,
           ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
    FROM ${snapshotsFrom(db)}
    WHERE account_id = ? AND snapshot_date >= ?${snapDateCap}
    ORDER BY platform_key, snapshot_date ASC
  `).all(accountId, thirtyDaysAgo, ...snapDateCapParams);
  const histByPlatform = {};
  for (const r of histRows) {
    // Base-aware so the Δ7d delta uses the same metric as the headline/card
    // (streaming → monthly listeners), keeping the card internally consistent.
    // A row with no usable metric is a MISSING reading: it is left out, never
    // read as 0 (w0-3: Apple rows with every audience column NULL).
    const reading = reachReading(r.base_platform, r.followers, r.monthly_listeners, r.listeners);
    if (!reading) continue;
    if (!histByPlatform[r.platform_key]) histByPlatform[r.platform_key] = [];
    const point = { date: r.snapshot_date, value: reading.value, measure: reading.measure };
    // followers_source describes the FOLLOWERS column only. It rides on
    // follower / subscriber readings; a listener gauge carries no provenance
    // key at all (so a follower-source change never cuts a listener series).
    if (reading.measure === 'followers' || reading.measure === 'subscribers') {
      point.source = r.followers_source == null ? null : r.followers_source;
    }
    // FU-IMPORT F2: an imported reading is its own source family ('imported'),
    // follower or listener alike, so a captured end is never differenced against
    // a file's figure (and a captured listener gauge keeps carrying no key).
    if (r.imported) point.source = 'imported';
    // F3: the stored column of this measure was a K/M figure in the file.
    if (r.imported && _approxList(r).includes(reading.measure === 'subscribers' ? 'followers' : reading.measure)) point.approx = true;
    histByPlatform[r.platform_key].push(point);
  }

  // totalReach: kept ONLY for Export's "Total reach" tile until the Export
  // unit retires it (owner decision 10 drops cross-platform sums; Roster and
  // Workspace no longer receive one). optimize-16 w0-3 fix round (2026-09-25):
  // when no platform holds a usable reading it is null, never a fabricated 0 —
  // an absent total is not a total of zero.
  let totalReach = null;
  let lastScrapedAt = null;
  for (const r of snapRows) {
    const v = _reach(r);
    if (v != null) totalReach = (totalReach == null ? 0 : totalReach) + v;
    if (!r.imported && r.scraped_at && (!lastScrapedAt || r.scraped_at > lastScrapedAt)) lastScrapedAt = r.scraped_at;
  }

  // Iteration 15 (deep audit, performance): one grouped query for per-platform
  // post counts instead of running `SELECT COUNT(*) ... WHERE platform_key = ?`
  // inside the .map() (was N queries per dashboard load — 8 IPC-blocking
  // SQLite prepares for an artist with 8 enabled platforms; reduces to 1).
  // The (account_id, platform_key) prefix of the UNIQUE
  // (account_id, platform_key, external_post_id) index covers this group-by
  // so the planner can serve the entire query from the index.
  const postCountRows = db.prepare(`
    SELECT platform_key, COUNT(*) AS n
    FROM posts
    WHERE account_id = ? AND deleted_at IS NULL
    GROUP BY platform_key
  `).all(accountId);
  const postCountByPlatform = {};
  for (const r of postCountRows) postCountByPlatform[r.platform_key] = r.n;

  // w2a1i (2026-09-25, DESIGN-1.6 §5.3 Content coverage): READ-ONLY facts the
  // Content "Posts saved in the app" disclosure prints per account.
  //   · the oldest saved (non-removed) post's day — the true start of "All";
  //   · saved posts marked removed (count + the newest day one was marked);
  //   · the profile's own post count as the newest snapshot that READ one
  //     states it (capped by asOfDate like every snapshot here). A later
  //     snapshot that did not read the count never hides an earlier reading.
  // No denominator is decided here: Facebook's page-size 20 and Twitch's 0
  // are passed through and the renderer refuses them as denominators.
  const oldestPostRows = db.prepare(`
    SELECT platform_key, MIN(substr(published_at, 1, 10)) AS d
    FROM posts
    WHERE account_id = ? AND deleted_at IS NULL AND published_at IS NOT NULL
    GROUP BY platform_key
  `).all(accountId);
  const oldestPostByPlatform = {};
  for (const r of oldestPostRows) oldestPostByPlatform[r.platform_key] = r.d || null;
  const removedRows = db.prepare(`
    SELECT platform_key, COUNT(*) AS n, MAX(substr(deleted_at, 1, 10)) AS last_day
    FROM posts
    WHERE account_id = ? AND deleted_at IS NOT NULL
    GROUP BY platform_key
  `).all(accountId);
  const removedByPlatform = {};
  for (const r of removedRows) removedByPlatform[r.platform_key] = r;
  const profileCountRows = db.prepare(`
    SELECT s.platform_key, s.snapshot_date, s.total_posts
    FROM ${snapshotsFrom(db, 's')}
    JOIN (
      SELECT platform_key, MAX(snapshot_date) AS d
      FROM daily_snapshots
      WHERE account_id = ? AND total_posts IS NOT NULL${snapDateCap}
      GROUP BY platform_key
    ) m ON m.platform_key = s.platform_key AND m.d = s.snapshot_date
    WHERE s.account_id = ? AND s.total_posts IS NOT NULL
    ORDER BY s.scraped_at ASC
  `).all(accountId, ...snapDateCapParams, accountId);
  const profileCountByPlatform = {};
  for (const r of profileCountRows) profileCountByPlatform[r.platform_key] = r; // last (freshest) row wins

  const peerLabel = peerLabels(db);
  const platformCards = platformRows.map(pRow => {
    const snap = snapByPlatform[pRow.platform_key];
    // HARD-038: an enabled platform with NO daily_snapshots row has unknown
    // followers — emit null (not 0) so the adapter's existing `== null` guard
    // renders "—". Returning 0 fabricated a confident "0 followers" for a
    // platform we simply haven't scraped yet.
    const followers = snap ? _reach(snap) : null;
    const latestReading = snap
      ? reachReading(snap.base_platform, snap.followers, snap.monthly_listeners, snap.listeners)
      : null;
    // D9 (2026-05-30): the card renders ABSOLUTE follower deltas (+1,200), so
    // we expose the raw count difference (delta7dAbs) alongside the percentage
    // (delta7d, which additionally needs a baseline > 0). Both null when there
    // is no honest 7-day comparison — never a fabricated 0.
    //
    // optimize-16 w0-3 (2026-09-25): computed by audienceChange():
    //   · the measure is NAMED (`measure`, `change7d.measure`): Spotify's figure
    //     is monthly listeners, never "followers";
    //   · the baseline is the newest reading AT OR BEFORE latest − 7 days that
    //     carries the SAME source string as the latest (exact match; a NULL
    //     source is one untagged source, and 'unknown' is its own recorded
    //     source, never merged with untagged) and the SAME measure;
    //   · the window is anchored on the capture dates, never the wall clock;
    //   · a latest snapshot with no usable metric has no change at all.
    let delta7d = null;
    let delta7dAbs = null;
    let change7d = null;
    if (latestReading) {
      const hist = (histByPlatform[pRow.platform_key] || [])
        .filter((pt) => pt.measure === latestReading.measure);
      // w1f integration (2026-09-25): exactness is marked from the same
      // readings — an untagged end reading that looks display-rounded
      // (presentation/audience-change.js approxReadingStep) makes the change
      // `rounded`, so the menu bar and cards print "≈".
      // 2026-09-27 optimize-16 u211 outbound-parity fix: the base reading must
      // pick up anything at least 6 days back (Rule W's BASE_MIN_DAYS, the
      // same rule the weekly brief's usual.js weeklyComparison uses), not
      // strictly 7 — tests/opt-w0bi-audience-family.test.js already proves
      // `windowDays: 6` + 'at-or-before' is the definition byte-identical to
      // Rule W ("Rule W ≡ at-or-before 6 days"). At 7 a same-day-every-day
      // series missed its own natural 6-day-back reading (Delia Marsh's
      // Instagram: Sep 21 → Sep 27 has a reading every day, so Sep 21 is 6
      // days back and the correct base; strictly-7 walked past it to Sep 14,
      // a false 13-day "gap" the brief never saw).
      const ch = markChangeExactness(audienceChange(hist, {
        measure: latestReading.measure,
        windowDays: 6,
        baseline: 'at-or-before',
        platformKey: pRow.platform_key,
      }), hist);
      // F3: an end that is a rounded import is ≈ too (markChangeExactness only
      // infers rounding for untagged captures).
      if (ch.ok) {
        const approxAt = (end) => !!end && end.source === 'imported'
          && hist.some((pt) => pt.approx && pt.date === end.date && pt.value === end.value);
        const fromApprox = approxAt(ch.from);
        const toApprox = approxAt(ch.to);
        if (fromApprox || toApprox) ch.rounded = true;
      }
      // Only a change whose anchor IS the card's latest reading describes it.
      if (ch.to && snap && ch.to.date === snap.snapshot_date) {
        if (ch.ok) {
          delta7dAbs = ch.change;
          delta7d = ch.pctChange;
        }
        change7d = {
          measure: ch.measure,
          noun: ch.noun,
          windowDays: ch.windowDays,
          ok: ch.ok,
          reason: ch.reason,
          from: ch.from,
          to: ch.to,
          change: ch.change,
          pctChange: ch.pctChange,
          sourceChanged: ch.sourceChanged,
          step: ch.step,
          // w1f: true when either end looks display-rounded ("≈"); the
          // inferred step of each end (0 = exact / not inferred).
          rounded: !!ch.rounded,
          fromStep: ch.fromStep || 0,
          toStep: ch.toStep || 0,
        };
      }
    }
    const meta = _payloadMeta(snap);
    // A corrected followers cell is an exact number a person typed: the scrape's
    // 'rounded'/'og_likes' tag and "13K" display describe the OLD reading.
    if (snap && isCorrected(snap, 'followers')) {
      if (meta.followers_source === 'rounded') meta.followers_source = 'manual';
      meta.followers_displayed = null;
    }
    // F3: the headline cell is an imported K/M figure — ≈, the way a 'rounded'
    // followers reading is marked (approxSeamSql already drops a corrected cell).
    const headlineCol = latestReading
      ? (latestReading.measure === 'monthly_listeners' ? 'monthly_listeners'
        : latestReading.measure === 'listeners' ? 'listeners' : 'followers')
      : null;
    const headlineApprox = !!(snap && snap.imported && headlineCol && _approxList(snap).includes(headlineCol));
    if (headlineApprox && headlineCol === 'followers' && !meta.followers_source) meta.followers_source = 'rounded';
    // B9: null when the tile has no headline reading.
    const sourceFacts = latestReading ? sourceFactsForSnapshot(snap, {
      peerLabel, corrected: isCorrected(snap, headlineCol), approx: headlineApprox,
    }) : null;
    return {
      platform: pRow.platform_key,
      basePlatform: pRow.base_platform,
      label: pRow.label || null,
      username: pRow.username || null,
      profileUrl: pRow.profile_url || null,
      followers,
      // w0-3: what `followers` (and the Δ7d figures) actually measure —
      // 'followers' | 'subscribers' | 'monthly_listeners' | 'listeners' — or
      // null when there is no reading. Every label derives its noun from this.
      measure: latestReading ? latestReading.measure : null,
      // D18: true when the headline cell (this platform's newest snapshot,
      // this measure's column) carries an active value correction.
      ...(snap && latestReading && isCorrected(snap, latestReading.measure === 'monthly_listeners' ? 'monthly_listeners'
        : latestReading.measure === 'listeners' ? 'listeners' : 'followers') ? { corrected: true } : {}),
      // F3: the headline is a rounded imported figure (≈); only present when true.
      ...(headlineApprox ? { approx: true } : {}),
      delta7d,
      delta7dAbs,
      // w0-3: the full change record behind delta7d/delta7dAbs (dates, sources,
      // reason when absent, step flag). null when there is no latest reading.
      change7d,
      postCount: postCountByPlatform[pRow.platform_key] || 0,
      // w2a1i: Content coverage facts (see the queries above). null = not on file.
      oldestPostDay: oldestPostByPlatform[pRow.platform_key] || null,
      profilePostCount: profileCountByPlatform[pRow.platform_key] ? Number(profileCountByPlatform[pRow.platform_key].total_posts) : null,
      profilePostCountDay: profileCountByPlatform[pRow.platform_key] ? profileCountByPlatform[pRow.platform_key].snapshot_date : null,
      removedPostCount: removedByPlatform[pRow.platform_key] ? removedByPlatform[pRow.platform_key].n : 0,
      removedPostDay: removedByPlatform[pRow.platform_key] ? removedByPlatform[pRow.platform_key].last_day : null,
      // 3.2.0: provenance metadata so the dashboard can mark rounded /
      // graph / manual followers visibly. `null` (or missing source) means
      // legacy / unknown — the card defaults to the plain integer with
      // no badge.
      followersSource: meta.followers_source || null,
      followersDisplayed: meta.followers_displayed != null ? meta.followers_displayed : null,
      followersGraphError: meta.followers_graph_error || null,
      // Account profile picture (from the latest snapshot's payload_json).
      // null when the platform/scrape produced none.
      avatarUrl: meta.avatar || null,
      // This platform's OWN last-scrape timestamp (persisted in the snapshot), so
      // the Scrapers row can show a per-platform "last run" that survives
      // restarts and a single-platform scrape — not the artist-wide time.
      // FU-IMPORT F2: an imported latest reading is not a scrape.
      scrapedAt: snap && !snap.imported ? (snap.scraped_at || null) : null,
      // HARD-030: Spotify/streaming account-level period metrics from the latest
      // snapshot's payload_json. null when the platform/capture didn't provide
      // them (e.g. social platforms, or a Spotify capture taken before these
      // fields were collected) — never a fabricated 0, so the renderer shows "—".
      streams: meta.streams != null ? meta.streams : null,
      saves: meta.saves != null ? meta.saves : null,
      playlistAdds: meta.playlistAdds != null ? meta.playlistAdds : null,
      monthlyActiveListeners: meta.monthlyActiveListeners != null ? meta.monthlyActiveListeners : null,
      streamsPerListener: meta.streamsPerListener != null ? meta.streamsPerListener : null,
      sourceFacts,
    };
  });

  // Recent posts — grouped per platform_key, capped at RECENT_PER_PLATFORM_LIMIT
  // per group. Each tab on the dashboard represents one platform_key (so
  // compound keys like `instagram` and `instagram_2` stay separate). Ordering
  // prefers the latest metric capture, then indexed_at, then published_at —
  // that way posts refreshed in the newest scrape wave float to the top, and
  // stale rows naturally roll off the tab's 20-post window while remaining in
  // the archive (post-history / calendar read models).
  const recentClause = personaPlatformClause(personaKeys, 'p');
  // W4: when asOfDate is set, only posts published on or before that date are
  // surfaced in the Top-posts section so the weekly report doesn't leak
  // future posts into a prior-week snapshot. Posts with NULL published_at pass
  // through (their date can't be confirmed; better to include than to hide).
  const recentDateClause = dateFilter ? ' AND (p.published_at IS NULL OR substr(p.published_at,1,10) <= ?)' : '';
  const recentDateParams = dateFilter ? [dateFilter] : [];
  const recentPostRows = db.prepare(`
    WITH ranked AS (
      SELECT p.id, p.platform_key, p.base_platform, p.external_post_id, p.post_type,
             p.caption, p.title, p.description, p.published_at, p.indexed_at, p.url,
             json_extract(p.payload_json, '$.cover') AS cover_url,
             mp.likes                 AS likes,
             mp.comments              AS comments,
             mp.views                 AS views,
             mp.captured_at           AS last_captured,
             ROW_NUMBER() OVER (
               PARTITION BY p.platform_key
               ORDER BY COALESCE(mp.captured_at, p.indexed_at, p.published_at) DESC,
                        p.published_at DESC,
                        p.indexed_at DESC,
                        p.id DESC
             ) AS rn
      FROM posts p
      LEFT JOIN (
        SELECT pm.post_id, pm.likes, pm.comments, pm.views, pm.captured_at
        FROM post_metric_points pm
        JOIN (
          -- PERF (036): account-scoped so the latest-per-post scan uses
          -- idx_pmp_account_post_captured instead of sweeping every tenant.
          SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
          WHERE account_id = ?
          GROUP BY post_id
        ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ) mp ON mp.post_id = p.id
      WHERE p.account_id = ? AND p.deleted_at IS NULL${recentClause.sql}${recentDateClause}
        AND p.base_platform NOT IN ('spotify', 'youtubemusic')
    )
    SELECT id, platform_key, base_platform, external_post_id, post_type,
           caption, title, description, published_at, indexed_at, url,
           cover_url, likes, comments, views, last_captured
    FROM ranked
    WHERE rn <= ?
    ORDER BY platform_key, rn
  `).all(accountId, accountId, ...recentClause.params, ...recentDateParams, RECENT_PER_PLATFORM_LIMIT);
  // ^ U-15: spotify/youtubemusic rows in `posts` are CATALOG TRACKS (scraper
  // legacy), not social posts — their `views` carry lifetime stream counts.
  // Including them turned "Top posts" into a stream leaderboard and inflated
  // the views KPI. Catalog surfaces own them (discography); the posts SCREEN
  // still shows them deliberately (release enrichment) — only the dashboard
  // rollups exclude them.

  const groupMap = {};
  function _ensureGroup(platformKey, basePlatform) {
    let group = groupMap[platformKey];
    if (group) return group;
    const meta = platformMetaByKey[platformKey] || null;
    group = {
      platformKey,
      basePlatform: basePlatform || (meta ? meta.base_platform : null) || platformKey,
      label: meta ? (meta.label || null) : null,
      username: meta ? (meta.username || null) : null,
      profileUrl: meta ? (meta.profile_url || null) : null,
      lastSeenAt: null,
      count: 0,
      posts: [],
    };
    groupMap[platformKey] = group;
    return group;
  }

  // Seed one group per enabled platform so the tab strip still renders empty
  // tabs for platforms that haven't produced posts yet. The product requirement
  // is "show all enabled platforms" — omitting a platform because it's silent
  // would hide the fact that we're tracking it at all.
  for (const row of platformRows) _ensureGroup(row.platform_key, row.base_platform);

  // Bounded thumbnail lookup — only for the recent rows above (≤ RECENT_PER_PLATFORM_LIMIT
  // × number of platforms). Broader queries (history/calendar) never load BLOBs.
  const recentPostIds = recentPostRows.map((r) => r.id);
  const thumbByPostId = recentPostIds.length
    ? visualAssetsReadModel.loadRecentPostThumbnails(recentPostIds)
    : new Map();

  for (const row of recentPostRows) {
    const group = _ensureGroup(row.platform_key, row.base_platform);
    // HARD-008: Bluesky reports no impressions, so for that base we emit
    // views=null and let the renderer render "—" instead of "0 views". Facebook
    // is NO LONGER in PLATFORMS_NO_VIEWS — it genuinely reports views (DOM scrape
    // + null-honest Graph path), so a real FB view count now flows through and an
    // absent one stays null via the raw-nullable SELECT below.
    // HARD-002: likes/comments are emitted raw-nullable (the SELECT no longer
    // wraps them in COALESCE(...,0)); an absent metric point stays null end-to-end.
    const post = {
      id: row.id,
      platform: row.platform_key,
      basePlatform: row.base_platform,
      externalPostId: row.external_post_id,
      caption: _caption(row),
      publishedAt: row.published_at || null,
      indexedAt: row.indexed_at || null,
      lastCapturedAt: row.last_captured || null,
      url: row.url || null,
      likes: row.likes,
      comments: row.comments,
      // HARD-019: shape+value capability, not a platform-name Set. An IG static
      // image and an FB photo post can no more report views than a Bluesky post
      // can, and a 0 on a lifetime counter is a failed read.
      views: measuredViews(row),
      // Raw external CDN thumbnail (TikTok/IG/etc) from the post payload. The
      // renderer warms it through the media:cover proxy (it can't hotlink CDN
      // images). This is the real source for dashboard "Top posts" covers —
      // post_visual_assets is empty in practice, so thumbnailDataUrl is null.
      coverUrl: row.cover_url || null,
      thumbnailDataUrl: thumbByPostId.get(row.id) || null,
    };
    group.posts.push(post);
    group.count += 1;
    const stamp = post.lastCapturedAt || post.indexedAt || post.publishedAt;
    if (stamp && (!group.lastSeenAt || stamp > group.lastSeenAt)) {
      group.lastSeenAt = stamp;
    }
  }

  // Stable ordering: groups with the freshest activity first, then by
  // platform_key for deterministic output when activity is tied/absent.
  const recentPostGroups = Object.values(groupMap).sort((a, b) => {
    if (a.lastSeenAt && b.lastSeenAt) {
      if (a.lastSeenAt > b.lastSeenAt) return -1;
      if (a.lastSeenAt < b.lastSeenAt) return 1;
    } else if (a.lastSeenAt) return -1;
    else if (b.lastSeenAt) return 1;
    return a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0;
  });

  // Flat fallback list — union of all groups preserving group order. Keeps
  // any legacy/flat callers (tests, post lookup) working without a second
  // query.
  const recentPosts = recentPostGroups.flatMap(g => g.posts);

  const indexedClause = personaPlatformClause(personaKeys, 'posts');
  const indexedRow = db.prepare(`
    SELECT COUNT(*) AS n, MAX(indexed_at) AS last_indexed
    FROM posts WHERE account_id = ? AND deleted_at IS NULL${indexedClause.sql}
  `).get(accountId, ...indexedClause.params);

  // U-9: a REAL "views gained over the last 7 days" figure. Per post:
  //   latest views − the most recent metric point at/before (anchor − 7d).
  //   A post with no prior point but PUBLISHED inside the window contributes
  //   its full latest views (it's new — everything it has was gained now).
  //   A post with no prior point and an older publish date is honestly
  //   EXCLUDED (we cannot know its 7d share) and tracked as uncovered.
  // Anchor = the account's freshest metric capture (NOT wall clock), matching
  // the followers delta7d convention above — a stale account yields a stale
  // window rather than a fabricated zero. Catalog rows excluded as above.
  // Negative per-post diffs (platform re-statements) clamp to 0.
  const viewsClause = personaPlatformClause(personaKeys, 'p');
  const viewsRow = db.prepare(`
    WITH latest AS (
      SELECT pm.post_id, pm.views, pm.captured_at
      FROM post_metric_points pm
      JOIN (SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
            WHERE account_id = ? GROUP BY post_id) lm
        ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    ),
    anchor AS (
      SELECT MAX(l.captured_at) AS at FROM latest l
      JOIN posts p ON p.id = l.post_id
      WHERE p.account_id = ? AND p.deleted_at IS NULL
        AND p.base_platform NOT IN ('spotify', 'youtubemusic')${viewsClause.sql}
    ),
    prior AS (
      SELECT pm.post_id, pm.views
      FROM post_metric_points pm
      JOIN (
        SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
        WHERE account_id = ?
          AND captured_at <= (SELECT datetime(at, '-7 days') FROM anchor)
        GROUP BY post_id
      ) pr ON pr.post_id = pm.post_id AND pr.c = pm.captured_at
    )
    SELECT
      SUM(CASE
            WHEN pp.post_id IS NOT NULL THEN MAX(l.views - pp.views, 0)
            WHEN p.published_at >= (SELECT datetime(at, '-7 days') FROM anchor) THEN l.views
            ELSE NULL
          END) AS gained,
      COUNT(*) AS eligible,
      SUM(CASE
            WHEN pp.post_id IS NOT NULL
              OR p.published_at >= (SELECT datetime(at, '-7 days') FROM anchor) THEN 1
            ELSE 0
          END) AS covered
    FROM posts p
    JOIN latest l ON l.post_id = p.id
    LEFT JOIN prior pp ON pp.post_id = p.id
    WHERE p.account_id = ? AND p.deleted_at IS NULL
      AND p.base_platform NOT IN ('spotify', 'youtubemusic')${viewsClause.sql}
  `).get(accountId, accountId, ...viewsClause.params, accountId, accountId, ...viewsClause.params);
  // ^ bind order tracks SQL text order: latest(accountId) → anchor(accountId +
  //   persona) → prior(accountId) → outer WHERE (accountId + persona).
  const viewsGained7d = (viewsRow && viewsRow.covered > 0 && viewsRow.gained != null)
    ? { value: Number(viewsRow.gained), coveredPosts: viewsRow.covered, eligiblePosts: viewsRow.eligible }
    : null;

  // Tracking-start markers for the "Total reach over time" chart. Group enabled
  // platforms by the date of their FIRST snapshot that has a follower-equivalent
  // value. The renderer uses these to annotate the chart with a dashed vertical
  // line so the reach cliff (new big platforms starting to be tracked) is
  // self-explanatory rather than alarming.
  //
  // Logic:
  //   1. Query the earliest snapshot_date per platform_key where the platform
  //      has a meaningful follower-equivalent (followers IS NOT NULL, or
  //      monthly_listeners IS NOT NULL, or listeners IS NOT NULL).
  //   2. DEEP-054: group by platform_key (NOT base_platform). Compound accounts
  //      (instagram, instagram_2) are DISTINCT accounts that can begin tracking
  //      on different dates; collapsing them to base_platform via MIN() dropped
  //      the later-starting _2 account's first-tracking milestone entirely. The
  //      renderer labels each marker from its platform_key via getPlatformMeta.
  //   3. Group by that first date; platforms that all share a date collapse into
  //      one marker entry so simultaneous onboarding produces one label.
  //   4. Skip the EARLIEST date overall — a marker at the chart's left edge
  //      (origin) says nothing useful. With only one distinct date, skip it too.
  //
  // Persona scope: intentionally NOT persona-scoped — the cliff is about when
  // tracking began for the artist, not a persona subset.
  let trackingStartMarkers = [];
  {
    const firstSnapRows = db.prepare(`
      SELECT platform_key, MIN(snapshot_date) AS first_date
      FROM daily_snapshots
      WHERE account_id = ?
        AND (followers IS NOT NULL OR monthly_listeners IS NOT NULL OR listeners IS NOT NULL)
      GROUP BY platform_key
    `).all(accountId);

    if (firstSnapRows.length >= 2) {
      // Build: date → [platform_key, ...]
      const dateMap = new Map();
      for (const row of firstSnapRows) {
        const d = row.first_date;
        if (!d) continue;
        if (!dateMap.has(d)) dateMap.set(d, []);
        dateMap.get(d).push(row.platform_key);
      }
      const sortedDates = Array.from(dateMap.keys()).sort();
      // Skip the earliest date — a marker at the chart origin says nothing.
      const markerDates = sortedDates.slice(1);
      for (const date of markerDates) {
        trackingStartMarkers.push({
          date,
          platformKeys: dateMap.get(date),
        });
      }
    }
  }

  // release-18 insights — ADDITIVE and OPT-IN. The long trend (last 90 days'
  // average vs the last 365 days'), hidden per metric until 180 days of history
  // exist. Only Explore > Audience draws it, so only a caller that passes
  // `{ longTrends: true }` pays for the year of snapshots it reads; Today,
  // Content, the menubar and every other dashboard read get `longTrends: null`
  // (null = not read). A failure here never costs the dashboard its other
  // fields.
  let longTrends = null;
  if (wantLongTrends === true) {
    try {
      longTrends = longTrendsFromDb(db, accountId, {
        personaKeys, asOfDate: dateFilter, today: centralTodayKey(),
      });
    } catch (_) {
      longTrends = null;
    }
  }

  return {
    artist: {
      id: account.id,
      name: account.name,
      enabledPlatforms,
      totalReach,
      lastScrapedAt,
    },
    platformCards,
    recentPosts,
    recentPostGroups,
    viewsGained7d,
    trackingStartMarkers,
    longTrends,
    anomalies: null,
    postsIndexed: indexedRow ? indexedRow.n : 0,
    lastIndexedAt: indexedRow ? indexedRow.last_indexed || null : null,
  };
}

module.exports = { loadDashboard };
