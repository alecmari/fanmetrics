// screens/today/brief/categorize.js — 2026-09-27 optimize-16 figure-first.
// A small, Today-only classifier so the Coverage row can group a source's
// `sourceDot` under social | streaming | pitching (the owner's own grouping
// of the capture surfaces, connections-adapter.js CAPTURE_PLATFORMS). This
// does not recompute anything the read model measured — it only sorts a
// platform KEY (a name the brief already gave the chip) into one of three
// buckets so the row reads left-to-right by kind instead of grade order.
const STREAMING = new Set(['spotify', 'apple', 'applemusic', 'amazon', 'pandora', 'youtubemusic', 'soundcloud']);
const PITCHING = new Set(['groover', 'submithub', 'dailyplaylists']);

/** classifyPlatform(key) → 'streaming' | 'pitching' | 'social' (the default bucket). */
export function classifyPlatform(key) {
  const k = String(key || '').toLowerCase().replace(/_\d+$/, '');
  if (STREAMING.has(k)) return 'streaming';
  if (PITCHING.has(k)) return 'pitching';
  return 'social';
}

export const CATEGORY_ORDER = Object.freeze(['social', 'streaming', 'pitching']);
export const CATEGORY_LABEL = Object.freeze({ social: 'Social', streaming: 'Streaming', pitching: 'Pitching' });

/** groupChipsByCategory(chips) → [{ category, label, chips }] in a fixed order; empty buckets omitted. */
export function groupChipsByCategory(chips) {
  const list = Array.isArray(chips) ? chips : [];
  const byCat = new Map();
  for (const c of list) {
    if (c.lane === 'import') continue; // imports are one-off files, not a live source (read model note)
    const cat = classifyPlatform(c.platform);
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(c);
  }
  return CATEGORY_ORDER.filter((cat) => byCat.has(cat)).map((cat) => ({ category: cat, label: CATEGORY_LABEL[cat], chips: byCat.get(cat) }));
}

/** chipDotState(chip) → the sourceDot state for a coverage chip's grade. */
export function chipDotState(chip) {
  const g = chip && chip.grade;
  if (g === 'current') return 'ok';
  if (g === 'incomplete') return 'aging';
  if (g === 'stopped') return 'off';
  return 'stale'; // missing
}

/**
 * chipTileState(chip) → the coverage TILE's three-way state (mock legend:
 * Current / Needs capture / Stopped). 'missing' and 'incomplete' both read as
 * "needs capture" — a capture is what fixes either; 'stopped' keeps its own
 * striped state (a pattern, not only a hue).
 */
export function chipTileState(chip) {
  const g = chip && chip.grade;
  if (g === 'current') return 'current';
  if (g === 'stopped') return 'stopped';
  return 'needs';
}
export const TILE_STATE_LABEL = Object.freeze({ current: 'Current', needs: 'Needs capture', stopped: 'Stopped' });
