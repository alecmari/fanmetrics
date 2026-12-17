function idsFor(runs, activeArtistId, { includeGlobal = false } = {}) {
  const ids = new Set();
  const arr = Array.isArray(runs) ? runs : [];
  for (const run of arr) {
    if (!run || !run.id) continue;
    if (!activeArtistId
      || run.accountId === activeArtistId
      || (includeGlobal && run.accountId == null)) {
      ids.add(run.id);
    }
  }
  return ids;
}

function lostAny(priorIds, nextIds) {
  for (const id of priorIds) {
    if (!nextIds.has(id)) return true;
  }
  return false;
}

export function activityRefreshBoundaries({ priorActivity, nextActivity, activeArtistId } = {}) {
  const prior = priorActivity || {};
  const next = nextActivity || {};

  const priorPlatforms = idsFor(prior.platformsInFlight, activeArtistId);
  const nextPlatforms = idsFor(next.platformsInFlight, activeArtistId);
  const priorComments = idsFor(prior.commentsInFlight, activeArtistId);
  const nextComments = idsFor(next.commentsInFlight, activeArtistId);
  const priorInFlight = idsFor(prior.inFlight, activeArtistId, { includeGlobal: true });
  const nextInFlight = idsFor(next.inFlight, activeArtistId, { includeGlobal: true });

  const nextGlobalInFlight = idsFor(next.inFlight, null);
  const nextGlobalComments = idsFor(next.commentsInFlight, null);
  const nextGlobalPlatforms = idsFor(next.platformsInFlight, null);

  const platformsDoneBoundary = lostAny(priorPlatforms, nextPlatforms) && nextPlatforms.size === 0;
  const commentsDoneBoundary = lostAny(priorComments, nextComments) && nextComments.size === 0;
  const activeScrapeEnded = (priorInFlight.size > 0 || priorComments.size > 0 || priorPlatforms.size > 0)
    && nextInFlight.size === 0
    && nextComments.size === 0
    && nextPlatforms.size === 0;
  const scrapeEnded = nextGlobalInFlight.size === 0
    && nextGlobalComments.size === 0
    && nextGlobalPlatforms.size === 0;

  return {
    platformsDoneBoundary,
    commentsDoneBoundary,
    activeScrapeEnded,
    scrapeEnded,
    shouldReloadRouteData: platformsDoneBoundary || commentsDoneBoundary || activeScrapeEnded || scrapeEnded,
  };
}
