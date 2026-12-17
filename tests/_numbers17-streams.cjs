'use strict';
/* eslint-env node */

// tests/_numbers17-streams.cjs — builds the read model's combined-streams
// fields (combinedGain / combinedLifetime / lifetimeByPlatform /
// tracksCoverage) for renderer fixtures. numbers-17 U3, 2026-10-12.
//
// streams({ spotify: { lifetime, gain, span, from, to, through, tracks }, ... }, { coverageOf })
//   gain null  → the platform has a lifetime but no prior reading (excluded).
//   span       → days between its two readings (default 7).
//   tracks     → { read, measured, total } for an album.

const LABELS = {
  spotify: 'Spotify', applemusic: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora',
  youtube: 'YouTube', youtubemusic: 'YouTube Music', deezer: 'Deezer', tidal: 'Tidal',
};

function streams(per, opts = {}) {
  const keys = Object.keys(per);
  const lbp = keys.map((k) => {
    const p = per[k];
    const has = p.gain != null;
    return {
      platform: k,
      label: LABELS[k] || k,
      lifetime: p.lifetime == null ? null : p.lifetime,
      dataThrough: p.through || p.to || '2026-09-20',
      gain: has ? p.gain : null,
      spanDays: has ? (p.span || 7) : null,
      spanMinDays: has ? (p.span || 7) : null,
      spanMaxDays: has ? (p.span || 7) : null,
      perWeek: has ? Math.round((p.gain / (p.span || 7)) * 7) : null,
      fromDate: has ? (p.from || '2026-09-13') : null,
      toDate: has ? (p.to || p.through || '2026-09-20') : null,
      hasPrior: has,
      included: has,
      excludedReason: has ? null : 'first-reading',
      noGainReason: has ? null : 'first-reading',
      stale: false,
      tracks: p.tracks || { read: 1, fresh: 1, measured: has ? 1 : 0, total: 1 },
      spotifyOwn7d: p.own7d == null ? null : { value: p.own7d, day: p.through || '2026-09-20', fromDay: '2026-09-13' },
    };
  });
  const inc = lbp.filter((p) => p.included);
  const spans = inc.map((p) => p.spanDays);
  const gain = inc.length ? inc.reduce((s, p) => s + p.gain, 0) : null;
  const of = opts.coverageOf || keys.length;
  const withLife = lbp.filter((p) => p.lifetime != null);
  const life = withLife.reduce((s, p) => s + p.lifetime, 0);
  const dates = withLife.map((p) => p.dataThrough).sort();
  const total = opts.tracksTotal || 1;
  const withReading = opts.tracksWithReading == null ? total : opts.tracksWithReading;
  const combinedGain = {
    gain,
    spanRange: spans.length ? { min: Math.min(...spans), max: Math.max(...spans) } : null,
    everySpanIsWindow: spans.length > 0 && spans.every((s) => s === 7),
    perWeek: gain == null ? null : inc.reduce((s, p) => s + p.perWeek, 0),
    fromDate: inc.map((p) => p.fromDate).sort()[0] || null,
    toDate: inc.map((p) => p.toDate).sort().slice(-1)[0] || null,
    coverage: { n: inc.length, of },
    includedPlatforms: inc.map((p) => p.platform),
    excludedPlatforms: lbp.filter((p) => !p.included).map((p) => ({ platform: p.platform, label: p.label, reason: 'first-reading' })),
    tracks: {
      measured: opts.gainMeasured == null ? total : opts.gainMeasured,
      total,
      perService: { min: opts.gainMeasured == null ? total : opts.gainMeasured, max: opts.gainMeasured == null ? total : opts.gainMeasured },
      complete: (opts.gainMeasured == null ? total : opts.gainMeasured) >= total,
    },
    breakdown: inc.map((p) => ({ platform: p.platform, label: p.label, gain: p.gain })),
    pctReason: null,
  };
  const combinedLifetime = {
    value: withLife.length ? life : null,
    services: withLife.length,
    coverage: { n: withLife.length, of },
    dataThroughFrom: dates[0] || null,
    dataThroughTo: dates.slice(-1)[0] || null,
    dataThroughByPlatform: withLife.map((p) => ({ platform: p.platform, label: p.label, dataThrough: p.dataThrough })),
    tracks: { withReading, total },
  };
  return {
    combinedGain,
    combinedLifetime,
    lifetimeByPlatform: lbp,
    tracksCoverage: { n: withReading, of: total },
  };
}

module.exports = { streams };
