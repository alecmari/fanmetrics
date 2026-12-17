// screens/music/pitching.js — the release-scoped pitching surface, RETIRED
// (DESIGN-1.6 §5.4; optimize-16 w2b1, unit u25, 2026-09-25).
//
// Music › Pitching is ONE screen now: Follow-ups | Curators | Log
// (screens/music/pitching/view.js). The U-42 release-scoped lanes, pager and
// credit strip that used to render here are gone; "this release" is answered
// by the Log's song filter and by Playlists' song switcher.
//
// This module stays only because screens/music/view.js (unit 2.3's file)
// still routes the "release" pitching scope here. Until that call is removed,
// the release scope renders the same one screen, so the reader never sees two
// different Pitching surfaces. `vm` (the release-scoped VM) is ignored.
import { renderPlaylistingView } from './pitching/view.js';

export function renderMusicPitching(_vm, ctx = {}) {
  return renderPlaylistingView(ctx.playlisting || null, ctx);
}
