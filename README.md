<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# OGraf Renderer for NLEs

[OGraf](https://ograf.ebu.io) graphics in editing software: fill in a graphic, and it appears on the timeline with transparency. Also imports SPX rundowns (`.spxpack`). For Media Composer and Premiere Pro on Windows (Premiere also on macOS), and DaVinci Resolve on Windows, macOS and Linux.

![The OGraf Renderer's editor with the "Lower 3rd - Name" graphic: a red lower third reading "John Doe" and "Ograf expert" over a transparent checkerboard, a timeline with the out point at 8:24, and on the right the Name and Title fields, output format 1080p25, duration 250 frames, its revisions and Save & Render](docs/images/ograf-renderer-editor.png)

*The OGraf Renderer's editor: pick a graphic, fill in its texts, set the length and the out-animation, and **Save & Render**. The rendered frames go to the timeline of your editing software.*

## Install

Pick your editing software. Each guide goes from download to the first graphic on the timeline. The renderer, the Premiere panel and the Resolve script are free to download from this repository's [releases](https://github.com/markusnygard/ograf-nle-plugins/releases). The Media Composer installer is in a private repository until Avid approves sharing the effect.

**Tutorial videos (YouTube):** start with [OGraf Renderer and SPX Packs](https://youtu.be/YokLnq-AzaQ), then the one for your editing software below.

### Avid Media Composer (waiting for approval from Avid)

One installer contains everything: the *OGraf Graphic* effect and the OGraf Renderer. It is built and released from the private repository [ograf-nle-yle](https://github.com/markusnygard/ograf-nle-yle) until Avid approves sharing the compiled effect.

1. Download the installer from the [ograf-nle-yle Releases](https://github.com/markusnygard/ograf-nle-yle/releases): Yle `OGrafNLE-MediaComposer-Yle-Setup-<version>.exe` (`mc-v…`), partners outside Yle `OGrafNLE-MediaComposer-Partner-Setup-<version>.exe` (`mc-partner-v…`).
2. Quit Media Composer, run the installer (admin), enter the NEXIS folders or leave them empty.
3. Drag **OGraf Graphic** onto filler on V2 and click **OGraf Editor**.

Video: [OGraf in Media Composer](https://youtu.be/c9JgTVN8DS8)

Full guide: [docs/install-mediacomposer.md](docs/install-mediacomposer.md) (suomeksi: [install-mediacomposer.fi.md](docs/install-mediacomposer.fi.md))

### Adobe Premiere Pro (Windows, macOS)

**Pilot:** the panel works in Premiere Pro 27.0 on Windows. The panel installed by its setup hasn't been opened in Premiere yet. macOS hasn't been tried on a real Mac yet.

1. Install the renderer from this repository's newest [release](https://github.com/markusnygard/ograf-nle-plugins/releases) (admin, once per computer):
    - Windows: `OGrafRenderer-Windows-<version>.exe`
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` or `OGrafRenderer-macOS-Intel-<version>.dmg`, drag to *Applications*, allow it once in *System Settings → Privacy & Security*.
2. Install the panel, logged in as the editor. It installs for that user only, without admin rights, so each editor installs it under their own login.
    - Windows: double-click `OGraf-Premiere-Setup-<version>.exe` from the same release.
    - macOS: double-click `OGraf-Premiere-<version>.ccx` from the same release; the Creative Cloud app installs it.
3. In Premiere: *Window → UXP Plugins → OGraf*.

Video: [OGraf in Premiere Pro](https://youtu.be/VPChZj0eSaU)

Full guide: [docs/install-premiere.md](docs/install-premiere.md) (suomeksi: [install-premiere.fi.md](docs/install-premiere.fi.md))

### DaVinci Resolve 21: SPX Pack import (Windows, macOS, Linux)

Resolve plays OGraf graphics itself. This adds the import of SPX rundowns as native Resolve titles. Resolve is the only supported editor that also runs on Linux.

1. Install the renderer from this repository's newest [release](https://github.com/markusnygard/ograf-nle-plugins/releases) (admin):
    - Windows: `OGrafRenderer-Windows-<version>.exe` (1.1.0 or later)
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` (Apple silicon) or `OGrafRenderer-macOS-Intel-<version>.dmg` (Intel), drag to *Applications*. Not signed with an Apple Developer ID: allow it once in *System Settings → Privacy & Security*. Not yet tried on a real Mac.
    - Linux (Ubuntu 22.04+): `sudo apt install ./OGrafRenderer-Linux-<version>.deb`
2. Download `OGraf_SPX_Import.py` from the same release and copy it, as it is, to Resolve's scripts folder:
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility`
3. In Resolve: **Workspace → Scripts → OGraf_SPX_Import**, pick the `.spxpack`. Each rundown becomes a timeline of the open project, *OGraf SPX - …*, with its titles in order. The titles belong to that project only: *Effects → Titles* stays clean.

Video: [Importing SPX Packs into DaVinci Resolve](https://youtu.be/ZXUri6UvoIo)

Full guide: [docs/install-resolve.md](docs/install-resolve.md) (suomeksi: [install-resolve.fi.md](docs/install-resolve.fi.md))

---

## For developers

Design: [docs/design.md](docs/design.md). Security audit and its fixes: [security-test.md](security-test.md).

| Part | Status |
|---|---|
| `packages/core`: formats, scheduling, job store, path aliases, interlacing | Working, unit-tested |
| `apps/renderer`: Electron renderer + CLI | Working, integration-tested (1080p25/p50/i50, 2160p25/p50, vertical 1080×1920 and square 1080×1080 at p25/p50) |
| Editor window + localhost service (tray app) | Working, API integration-tested, editor driven end-to-end |
| Standalone use (new graphic from tray or Start menu, export to folder) | Working, integration-tested |
| Timing: out marker, multi-step "continue" markers, self-timed (Resolve-style) graphics | Working, integration-tested |
| Realtime-only graphics (SPX, EBU examples) via the virtual clock | Working, deterministic, integration-tested |
| Avid AVX2 effect (waiting for approval from Avid) | Released (1.3.0), source and builds in the private [ograf-nle-yle](https://github.com/markusnygard/ograf-nle-yle) |
| Premiere UXP panel (`plugins/premiere-uxp`) | Pilot: works in Premiere 27.0, per-user setup |
| DaVinci Resolve SPX import (`plugins/davinci-resolve`) | Released with renderer 1.1.0 |

The cloud/Docker edition of the renderer for Open Live is a separate project, [ograf-renderer](https://github.com/markusnygard/ograf-renderer). It isn't used by any of the above.

### Quick start

```sh
npm install
npm test               # unit tests
npm run test:render    # end-to-end renders with Electron (~30 s)

# Render a sample straight to a folder
node apps/renderer/bin/ograf-render.js adhoc --graphic fixtures/graphics/lower-third \
  --out out/lower-third --format 1080i50 --duration 125 --data '{"name":"Jane Doe","title":"Reporter"}'

# Job workflow (what the NLE plugins use)
node apps/renderer/bin/ograf-render.js create --jobs D:/OGrafJobs --graphic fixtures/graphics/lower-third --format 1080p50 --duration 250
node apps/renderer/bin/ograf-render.js render --jobs D:/OGrafJobs --job <jobId>
node apps/renderer/bin/ograf-render.js update --jobs D:/OGrafJobs --job <jobId> --data '{"name":"New"}' --render
node apps/renderer/bin/ograf-render.js help
```

### Editor and service

```sh
# Config with a jobs root and a graphics library (see packages/core/src/roots.js for all options)
# %APPDATA%/ograf-nle/config.json  or  ~/Library/Application Support/ograf-nle/config.json
{ "roots": { "jobs": "D:/OGrafJobs", "library": "D:/OGrafLibrary" },
  "defaultJobsRoot": "jobs", "libraryRoot": "library" }

node apps/renderer/bin/ograf-render.js serve                       # tray app + API on 127.0.0.1:47800
node apps/renderer/bin/ograf-render.js create --jobs jobs --format 1080i50 --duration 250   # draft job
node apps/renderer/bin/ograf-render.js edit --jobs jobs --job <jobId> --duration 250        # opens the editor
```

API reference: [docs/design.md §4.4](docs/design.md). `tools/editor-e2e.sh` drives the editor through the debug API (`OGRAF_DEBUG=1`).

`--data` accepts JSON or `@file.json`. Output is JSON lines on stdout (`progress`, `done`, `error`).

Only graphics whose manifest declares `"supportsNonRealTime": true` can be rendered.

### Building the installers

| Script | Output | Contents |
|---|---|---|
| `installer\build-renderer.ps1` (Windows) | `public-dist\installer\OGrafRenderer-Windows-<version>.exe` | The renderer alone (editor, standalone export, local service) with Electron's codec-free FFmpeg. No NLE plugin, nothing from the Avid or Adobe SDKs. Needs Node.js and Inno Setup 6. |
| `installer/build-renderer.sh [version]` (Linux, macOS) | Linux: `public-dist/installer/OGrafRenderer-Linux-<version>.deb`. macOS: `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` and `OGrafRenderer-macOS-Intel-<version>.dmg` | The same renderer for Linux and macOS, with Electron's codec-free FFmpeg (`installer/after-pack.cjs`). Run it on the platform you build for, after `npm ci`. The macOS app is signed ad hoc (no Apple Developer ID) and not notarized. The *Renderer packages* GitHub Actions workflow runs it on Ubuntu and macOS: by hand, or on a `v<version>` tag, when it also uploads the packages to that release. |
| `installer\build-premiere.ps1 -Version <x.y.z>` | `public-dist\installer\OGraf-Premiere-Setup-<version>.exe` and `public-dist\premiere\OGraf-Premiere-<version>.ccx` | The Premiere panel: a per-user setup (no admin) that contains the `.ccx`, and the `.ccx` alone for the Adobe Admin Console. Needs Node.js and Inno Setup 6. |

A release of this repository (tag `v<version>`) has `OGrafRenderer-Windows-<version>.exe`, `OGrafRenderer-Linux-<version>.deb`, `OGrafRenderer-macOS-AppleSilicon-<version>.dmg`, `OGrafRenderer-macOS-Intel-<version>.dmg`, `OGraf-Premiere-Setup-<version>.exe`, `OGraf-Premiere-<version>.ccx` and `OGraf_SPX_Import.py`.

The Media Composer installer (waiting for approval from Avid) is built in the private [ograf-nle-yle](https://github.com/markusnygard/ograf-nle-yle), which includes this repository as a git submodule and builds the renderer from it.

### Notes

- The launcher (`bin/ograf-render.js`) clears `ELECTRON_RUN_AS_NODE`, which VS Code and some hosts set; with it set Electron runs as plain Node.
- Root aliases (`nexis:…`, `project:…`) are configured in `%APPDATA%/ograf-nle/config.json` / `~/Library/Application Support/ograf-nle/config.json`; see `packages/core/src/roots.js`.
- Runtime code in `apps/renderer/runtime/` is adapted from [SuperFlyTV/ograf-devtool](https://github.com/SuperFlyTV/ograf-devtool) (MIT).

## Licence

Code is Apache-2.0 ([LICENSE](LICENSE)), documentation CC-BY-4.0 ([LICENSES/CC-BY-4.0.txt](LICENSES/CC-BY-4.0.txt)). Every file carries an SPDX header (checked by `npm test`). Attributions are in [NOTICE](NOTICE). [THIRD-PARTY.md](THIRD-PARTY.md) lists every third-party component, and the terms for the Avid and Adobe SDKs.

The Avid AVX2 SDK is proprietary and is never committed, here or in ograf-nle-yle.
