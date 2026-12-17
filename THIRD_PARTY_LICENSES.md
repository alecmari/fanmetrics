# Third-Party Licenses

Fanmetrics bundles the following third-party software inside the
distributed `.app` so end users don't have to install dependencies before
running Creative Analysis. Each entry below identifies the bundled artifact,
where it lives in the packaged bundle, the upstream source, and the license
under which it is redistributed.

---

## ffmpeg + ffprobe

**Bundled at:** `Contents/Resources/app.asar.unpacked/electron/creative-analysis/media-tools-bins/<platform-arch>/{ffmpeg,ffprobe}`

**Upstream:** [ffmpeg.org](https://ffmpeg.org/)

**Static-build source:** the [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) project's GitHub release `b6.1.1` (macOS arm64 and x64 builds), pinned in `build/fetch-media-tools.js` to the SHA-256 digests GitHub publishes for those release files (published 2025-11-14).

**Bundled version:** ffmpeg 6.0 (the binaries report `ffmpeg version 6.0`; `b6.1.1` is ffmpeg-static's own build tag, not the upstream ffmpeg version)

**License:** **GNU General Public License v3 (GPL-3.0)**

The bundled ffmpeg is a GPL build (ffmpeg-static ships `--enable-gpl` builds that
link libx264, libx265 and others) and the project's own release notes state
GPL-3.0. The `darwin-<arch>.LICENSE` and `.README` files in the `b6.1.1` release
list the exact build configuration. As a result the redistributed binary is
covered by the GPL-3.0, **not** the LGPL.

Distributing this `.app` therefore requires:

1. **Conveying the source code** of the ffmpeg version included, or providing
   a written offer to do so for the lifetime of the binary distribution.
   Source for ffmpeg 6.0 is available from
   <https://ffmpeg.org/download.html#release_6.0> (tag `n6.0`); the build
   recipe and library sources are in the ffmpeg-static `b6.1.1` release.
2. **Including the GPL-3.0 license text** with the distribution. The full
   text is reproduced at <https://www.gnu.org/licenses/gpl-3.0.html>.
3. **Stating the modifications**, if any. We redistribute the ffmpeg-static
   release binaries verbatim — no modifications.

**Action items before public distribution:**

- [ ] Include `LICENSE.GPL-3.0.txt` in the distributed bundle.
- [ ] Either include the `ffmpeg-6.0.tar.bz2` source archive in the bundle
      or provide a written offer to deliver source on request, valid for at
      least 3 years from the date of the binary distribution.
- [ ] Add a "Credits" section in the application UI or a top-level
      `CREDITS.txt` referencing this file.

---

## yt-dlp

**Bundled at:** `Contents/Resources/app.asar.unpacked/electron/creative-analysis/lab-vendor/yt_dlp/`

**Upstream:** <https://github.com/yt-dlp/yt-dlp>

**Bundled version:** 2025.10.14 (the version pinned at the time of build; bump via `YT_DLP_VERSION=...`)

**License:** **The Unlicense** (public-domain dedication)

The Unlicense imposes no obligations on redistribution. The full notice is
reproduced below for completeness:

> This is free and unencumbered software released into the public domain.
>
> Anyone is free to copy, modify, publish, use, compile, sell, or
> distribute this software, either in source code form or as a compiled
> binary, for any purpose, commercial or non-commercial, and by any means.
>
> In jurisdictions that recognize copyright laws, the author or authors of
> this software dedicate any and all copyright interest in the software to
> the public domain.  We make this dedication for the benefit of the
> public at large and to the detriment of our heirs and successors.  We
> intend this dedication to be an overt act of relinquishment in
> perpetuity of all present and future rights to this software under
> copyright law.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
> OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
> MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
> IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
> FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
> DEALINGS IN THE SOFTWARE.
>
> For more information, please refer to <https://unlicense.org/>

---

## llama.cpp (`llama-server`)

**Bundled at:** `Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/<platform-arch>/llama-server`

**Upstream:** <https://github.com/ggml-org/llama.cpp>

**Bundled tag:** see `electron/creative-analysis/llama-server-bins/<arch>/.fetch-marker.json`

**License:** **MIT License**

No additional obligations beyond preserving the copyright notice and
disclaimer in redistributed copies. The full notice is included with the
upstream binary archive (`LICENSE` file alongside the `llama-server`
binary).

---

## liquid-glass (`@glass-sdk/liquid-glass`) — sidebar pilot

**Bundled at:** `renderer/social/vendor/liquid-glass/` (one ESM bundle plus its map-encoder worker)

**Upstream:** [Glass-HQ/liquid-glass](https://github.com/Glass-HQ/liquid-glass)

**Bundled version:** 0.0.1, the React-free `/dom` entry, with its dependencies `vgpu` and `@lisse/core` inlined

**License:** MIT. The full text is in `renderer/social/vendor/liquid-glass/LICENSE`.

---

## Updating this file

When the bundled versions change, update the version numbers and any links
above. The underlying licenses don't change unless the upstream project
re-licenses, so monitor those projects' release notes.
