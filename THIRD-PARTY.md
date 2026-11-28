<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Third-party components

Everything OGraf NLE uses that it did not write, with version, licence and source. The project's own code is Apache-2.0 (`LICENSE`) and its documentation CC-BY-4.0 (`LICENSES/CC-BY-4.0.txt`); attributions are in `NOTICE`. Rules for adding a component: permissive licences (MIT, BSD, Apache-2.0 and the like) are fine; LGPL only as a separately replaceable library that we link dynamically and don't modify (as Electron's FFmpeg); no GPL or other strong copyleft in what we ship; non-open-source code only from the NLE vendors' SDKs, built against locally and never committed.

Checked 2026-11-14 (licences compared with each upstream LICENSE file). Update this file when a dependency is added, removed or upgraded.

## 1. Inside what the project ships

| Component | Version | Licence | Source | Where it ends up |
|---|---|---|---|---|
| Electron | 39.8.10 | MIT | https://github.com/electron/electron | Runtime of the packaged renderer app (not in git; installed from npm) |
| Chromium (inside Electron) | as bundled by Electron 39 | BSD-3-Clause plus the licences of its components (`LICENSES.chromium.html` in the Electron distribution) | https://www.chromium.org | Packaged renderer app |
| Node.js (inside Electron) | as bundled by Electron 39 | MIT plus the licences of its bundled components | https://nodejs.org | Packaged renderer app |
| FFmpeg library (inside Electron, `ffmpeg.dll` / `libffmpeg.so` / `libffmpeg.dylib`) | as bundled by Electron 39 | **LGPL-2.1-or-later** | https://github.com/electron/electron | Packaged renderer app, dynamically linked by Chromium; we do not call it. LGPL: unmodified, dynamically linked and replaceable (users may swap in their own build of `ffmpeg.dll`); its source is available from the Electron and Chromium projects. Two builds: the Yle installer keeps Electron's default `ffmpeg.dll`, which includes patented codecs (H.264, HEVC, AAC) and is for internal use; the partner installer (`build-mediacomposer.ps1 -Partner`, in the private ograf-nle-yle repository) and the renderer-only installer (`build-renderer.ps1`) swap in Electron's codec-free `ffmpeg-v<version>-win32-x64.zip` build (royalty-free codecs only; MP3 is included, its patents have expired). The Linux `.deb` and macOS `.dmg` renderer packages (`build-renderer.sh`) swap in the matching `ffmpeg-v<version>-linux-x64.zip` / `-darwin-<arch>.zip` build the same way (`installer/after-pack.cjs`). All are still LGPL FFmpeg. |
| pngjs | 7.0.0 | MIT | https://github.com/pngjs/pngjs | Renderer (interlace weaving) and dev tools |
| OGraf DevTool renderer code | `main` as of 2026-11-14 | MIT | https://github.com/SuperFlyTV/ograf-devtool | Adapted in `apps/renderer/runtime/render.js` (file header `Apache-2.0 AND MIT`) |

## 2. Test fixtures (in git, not shipped)

| Component | Version | Licence | Source | Use |
|---|---|---|---|---|
| "headline" sample graphic (Mike and Nico, streamshapers.com) | from OGraf DevTool `server/ograf-samples` | MIT (`fixtures/graphics/LICENSE-ograf-devtool`) | https://github.com/SuperFlyTV/ograf-devtool | Integration tests (Lottie-based graphic, interlacing) |
| lottie-web | 5.12.2 (esm.sh build, inside the fixture) | MIT | https://github.com/airbnb/lottie-web | Part of the "headline" fixture |
| "lower-third" graphic | 1.0.0 | Apache-2.0 (our own) | this repository | Integration tests and demos |

Removed 2026-11-14: OGraf DevTool's "l3rd-name" sample, because it bundles **GSAP 3.12.5** under GreenSock's "Standard License", which is not an open-source licence.

## 3. NLE SDKs and APIs (not in git)

| Component | Licence | What it means for sharing |
|---|---|---|
| **Avid AVX2 SDK** (`AVX2SDK_1016`, Extended Interfaces, Partner Connectivity) | **Proprietary**, Avid developer agreement held by Yle | The SDK headers and samples must never be committed or sent to partners; `.gitignore` excludes them and the build points at a local SDK folder. Partners who want to *build* the Avid plugin need their own Avid SDK access. Whether Yle may give the *compiled* plugin (`.avx`) to EBU partners is decided by Yle's Avid agreement and must be checked before the first external release. The plugin's own source stays Apache-2.0. Until Avid approves, the plugin's source and the Media Composer installer are kept in the private ograf-nle-yle repository, not here. |
| **Adobe Premiere Pro UXP APIs** | Provided by the host application under the Adobe Developer terms | Nothing from Adobe is bundled; the panel calls APIs that Premiere provides at run time. Distribution as a `.ccx` package (sideloaded or via Adobe Exchange) follows Adobe's developer terms. |

## 4. Development only (not shipped)

| Component | Version | Licence | Source | Use |
|---|---|---|---|---|
| Visual Studio 2022 Build Tools (MSVC v143, Windows SDK) | 17.x | Microsoft licence (build tool) | https://visualstudio.microsoft.com | Builds the Avid `.avx`; MSVC runtime redistribution follows Microsoft's redistributable terms |
| Node.js | v24.13.1 on the dev machine | MIT | https://nodejs.org | Runs tests and the dev launcher |
