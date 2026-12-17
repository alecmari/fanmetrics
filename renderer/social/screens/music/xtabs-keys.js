// screens/music/xtabs-keys.js — A192 gave Music's `#music-xtabs` an actually
// working tablist (roving tabindex, ArrowLeft/ArrowRight/Home/End). F-2 lifted
// that engine into the shared `components/xtabs-keys.js` module once Content
// turned out to emit the identical `.xtabs` markup with the identical defect
// (screens/content/filters.js:renderViewTabs) — see that module's header for
// the full defect writeup and the WAI-ARIA "Tabs with Manual Activation"
// rationale, which is unchanged.
//
// THIS FILE IS NOW A RE-EXPORT, not a second implementation. Music's own
// import (`import { initMusicXtabsKeys } from './xtabs-keys.js'` in
// handlers.js) keeps working unmodified — the boot call stays Music-scoped
// (per the cross-screen-installer ruling, Music's own load() is still what
// arms the engine for a reader who routes to Music first) — but the engine
// itself lives in exactly one place now, shared with Content's own boot call
// in screens/content/handlers.js.
export { initXtabsKeys as initMusicXtabsKeys } from '../../components/xtabs-keys.js';
