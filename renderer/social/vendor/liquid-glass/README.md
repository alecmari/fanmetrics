# vendor/liquid-glass — PILOT

`@glass-sdk/liquid-glass` 0.0.1 (MIT, https://github.com/Glass-HQ/liquid-glass),
the React-free `/dom` entry only, bundled to one ESM file. Used by
`components/glass-pilot.js` for the sidebar pilot (2026-10-08). Nothing else
imports it, and it is loaded only when the pilot is switched on.

The library renders material maps with WebGPU (WGSL) and applies them as SVG
filters to ONE explicit content layer (here `#ambient`). It does not sample the
page backdrop.

Two changes from the published package, both made at bundle time:

- The map encoder worker is a plain file (`lg-map-encoder.worker.js`) instead
  of a blob URL, because the renderer CSP (`script-src 'self'`) blocks blob
  workers.
- `vgpu` and `@lisse/core` are inlined, since the renderer has no bundler.
- The first-paint map cache the library writes to localStorage
  (`liquid-glass:first-paint`) is capped at 200,000 characters instead of
  3,000,000 (`ym=2e5` in the bundle). localStorage is one ~5 MB quota shared by
  the whole app on the file:// origin; at the upstream cap the library could
  fill most of it and make the app's own saves (theme, sidebar width, the
  pilot switch) fail silently. Re-apply this edit after any rebuild:
  `sed -i '' 's/,ym=3e6/,ym=2e5/' liquid-glass-dom.js`.

Rebuild (in a scratch folder, never inside the repo):

```
npm i --ignore-scripts @glass-sdk/liquid-glass@0.0.1 esbuild
node build.mjs <this folder>   # .sa-work/liquid-glass-spike/build.mjs
```

Then extract the worker source string from
`dist/map-encoder.worker-*.js` into `lg-map-encoder.worker.js`.
