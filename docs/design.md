<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# OGraf NLE Renderer & Plugins — Design

Status: draft · 2026-11-14

## 1. Goal

Let editors use **non-realtime OGraf graphics** in Avid Media Composer and Adobe Premiere Pro. A graphic is rendered to a transparent PNG sequence. It sits on the timeline, and the editor can re-edit it later (open the form → change text → it re-renders in place).

DaVinci Resolve already supports OGraf natively, so it's out of scope. Legacy Propan/Caspar templates are also out of scope. Propan serves only as a reference architecture: Electron, one output folder per render, PNG frames, and an "idle frame" optimisation.

| Deliverable | Platforms | Tech |
|---|---|---|
| `ograf-render` renderer (GUI + CLI + local service) | Windows, macOS | Electron, Node |
| Premiere Pro panel | Windows, macOS | UXP |
| Media Composer effect | Windows | C++, AVX2 SDK (Yle has access) |

## 2. Base: ograf-devtool (MIT)

We fork the OGraf runtime parts of [SuperFlyTV/ograf-devtool](https://github.com/SuperFlyTV/ograf-devtool):

- `client/src/renderer/{Renderer,GraphicInstance,LayerHandler,ResourceProvider}.js`: loads the manifest and the graphic web component.
- `client/src/lib/VideoRenderer.js`: the non-realtime render session (`setActionsSchedule` → `goToTime({timestamp})` per frame).
- `client/src/lib/GDD/ograf-form.jsx` and the `ograf-form` package: the data-entry form generated from the manifest schema.
- `client/src/lib/graphic/verify.js`: manifest validation.

**Not reused:** the devtool's frame capture (`frameCapture.js`). It relies either on Chromium's experimental `html-in-canvas` flag or on `dom-to-image-more`, which is an approximation that breaks on WebGL, filters, blend modes and some fonts. We replace it with real compositor capture (§4.2).

### 2.1 Repository layout (as built)

```
packages/core     plain Node, unit-tested: formats, schedule, manifest, job store, roots/aliases, interlace weave
apps/renderer     Electron: runtime page (ported LayerHandler), static server, CDP capture, CLI
fixtures/graphics devtool sample graphics (MIT), used by integration tests
tools/            dev tools: contact-sheet, crop, field-diff
```

Capture uses Chromium's own compositor through the DevTools protocol (`Page.captureScreenshot` with transparent background override and `deviceScaleFactor` for UHD) in an offscreen window. Measured on a dev laptop: ~57 ms/frame at 1080, ~160 ms/frame at UHD; output is byte-identical across runs.

## 3. Core concept: the Job

Every graphic instance on a timeline is a **job**, stored as a folder:

```
<jobs-root>/<jobId>/
  job.json            # source of truth (see below)
  job.lock            # present while a GUI editor has the job open
  rev-0001/
  rev-0002/
    frames/000000.png …  # NLE-ready, timeline rate (i50: woven, upper field first)
    fields/000000.png …  # interlaced formats only: temporal samples at 50/s (Avid reads these per field)
    render.json          # what was rendered: format, frame count, hash, schedule, timings
                         # PNGs: straight (un-premultiplied) alpha, sRGB, 8-bit; held frames hard-linked
  rev-0003.partial/      # in-progress render, invisible to NLEs; renamed when complete
  current             # text file containing "rev-0002", rewritten atomically
```

`job.json`:

```json
{
  "jobId": "01JD…",               // ULID
  "graphic": { "id": "yle-l3rd-name", "version": "1.2.0", "libraryPath": "l3rd-name" },
  "data": { "name": "…", "title": "…" },
  "format": "1080i50",
  "durationFrames": 250,          // from the NLE clip/effect length
  "schedule": "auto",             // auto = in at 0, out placed to end on last frame
  "createdBy": "…", "modified": "…"
}
```

Rules:

- **Revisions are immutable.** Each re-render goes into a new `rev-N`. `current` is only switched after the render has completed, so an NLE never reads a half-written sequence. Older revisions are kept for undo and pruned by a cleanup command (keeping the last N, and never a revision a plugin reports as in use).
- **Duration-aware scheduling.** The plugin passes in the clip length. The renderer measures the out-action's duration and schedules it so the graphic finishes on the last frame. Trimming the clip triggers a re-render.
- **Cache key.** A render hash = graphic version + data + format + duration + schedule. If an existing revision already has the same hash, it is reused and no new render happens.
- **Locking.** `job.lock` (user, host, PID, timestamp) blocks two editors from opening the same job. A lock older than a timeout can be taken over.

### 3.1 Storage and path mapping

| Environment | jobs-root |
|---|---|
| Avid (NEXIS + Interplay) | A dedicated NEXIS workspace, e.g. `\\nexis\OGrafJobs` |
| Premiere, local | A per-project folder next to the `.prproj`, e.g. `<project>/OGrafJobs` |
| Premiere on NEXIS | The same NEXIS workspace as Avid |

The NLE only ever stores **`rootAlias + jobId`**, never an absolute path. A machine config maps each alias to a local path, for example:

```json
{ "roots": { "nexis": { "win": "\\\\nexis\\OGrafJobs", "mac": "/Volumes/OGrafJobs" },
             "project": { "relativeTo": "projectFile", "path": "OGrafJobs" } } }
```

That way a sequence opened on another workstation, or on another OS, still resolves its graphics.

**Graphics library.** Approved `.ograf` packages are kept in a versioned library folder (on NEXIS for shared use, or synced locally). Each job pins a graphic version, so updating the library never silently changes graphics already on a timeline.

## 4. Renderer (`apps/renderer`)

### 4.1 Interfaces (all share the same core)

- **CLI:** `ograf-render render --job <alias:jobId>`, `ograf-render edit --job … --duration 250 --format 1080i50`, `ograf-render prune`.
- **GUI:** the form (ograf-form), a frame-accurate preview scrubber, safe-area overlay, a render button and revision history. Opened with `edit`.
- **Local service:** HTTP + WebSocket on `127.0.0.1`, with a per-user token in the user config dir. It's used by the Premiere panel, because UXP cannot spawn processes. It runs as a tray app and starts on login.

### 4.2 Capture pipeline

1. A hidden `BrowserWindow` with `offscreen: true`, `transparent: true`, `backgroundColor: #00000000`, and a fixed viewport of the format's *layout* size.
2. Load the graphic through the forked runtime and call `load` with the job data.
3. `setActionsSchedule(schedule)`.
4. For each frame: `goToTime({ timestamp })` → wait for `document.fonts.ready` and two `requestAnimationFrame`s → `webContents.capturePage()` → raw BGRA.
5. Encode the PNG in a worker pool (libspng or sharp) and write it to `rev-N/`.
6. **Idle-frame optimisation:** if consecutive frames are byte-identical (hash compare), write the file once and hard-link the duplicates. This handles the static hold of a lower third cheaply, and the PNG sequence stays valid for importers.

Only graphics whose manifest declares non-realtime support (`goToTime`) are accepted. Realtime-only graphics are rejected with a clear message.

Timestamps are computed as `frameIndex * 1000 / fps` in exact rational form, so there is no drift.

### 4.2.1 Timing: out marker and self-timed graphics

**Out marker.** The job's `schedule` is either `"auto"` or `{ "outFrame": n }`:
- `"auto"`: the out-animation ends on the last frame.
- `{ "outFrame": n }`: the out-animation starts at timeline frame *n*.

The out-animation's length comes from the manifest (`actionDurations` → `stopAction`). If it's missing, 1 s is assumed; none of the third-party graphics we tested declare it. In the editor, the marker is set with **O** or *Set out* at the playhead, or by typing a frame. It's shown on the scrubber and stored in `render.json`, so restoring a revision brings it back. A custom action list (`schedule: [...]`) is still accepted and disables the marker.

**Self-timed graphics.** Some exporters, for example Streamshapers LowerThird_Ver08, implement `goToTime(t)` as "show frame *t* of my own built-in animation". Their in-animation and out-animation run back to back, they ignore `setActionsSchedule`, and their actions play in real time and block the seek. On a 10 s clip such a graphic is visible for about 1 s. The renderer detects this per graphic version by test-rendering *t* = 5 s twice: once with the stop scheduled far later, once with it already finished. Identical pictures, while the graphic was visible at 0.5 s, mean it's self-timed. This takes 1.5–3 s per graphic and is cached.

For a self-timed graphic, the in segment and out segment are read from Lottie markers in its files (`start`/`in` and `stop`/`out`; marker comments can be `"stop"`, `"name:stop"` or JSON). Time is then remapped: the in-animation plays, its last frame is held until the out marker, then the out segment plays. Actions are sent with `skipAnimation` so they don't block. The editor shows a "Compatibility mode" note. If no markers are found, the graphic renders as it plays by itself, and the editor says so.

Tested on 2026-11-14 against the demo library: OGraf DevTool samples, Loopic (lower-third, lower-third2, fullscreen, intro, weather-forecast) and the own fixture all follow the schedule; only Streamshapers LowerThird_Ver08 is self-timed. The OGraf spec expects `goToTime` to honour the schedule, so this is worth reporting to Streamshapers.

**Steps ("continue").** Graphics with `stepCount` > 1 get one more `playAction({ delta: 1 })` per step. The job stores `schedule.steps: [frame | null, …]`, where `null` means automatic: steps spaced evenly between the start and the out marker. In the editor, step markers are shown on the scrubber (**2**, **3**, …). **C** or *Set continue* moves the nearest one to the playhead, and each step also has its own frame field. CLI: `--steps 50,120` (`-` = auto). DaVinci Resolve doesn't offer this: it only ever schedules `playAction` at 0.

**Scrubbing backwards.** The runtime gives the graphic its schedule again when seeking backwards. That resets graphics whose scheduled actions run on a forward-only cursor, and is harmless for the others.

### 4.2.1b Realtime-only graphics: the virtual clock

Graphics that only declare `supportsRealTime` (SPX template packs, the EBU examples, DJHTMLCreator in the demo library) are rendered in **emulated** mode (`renderMode(manifest) === 'emulated'`). This is our own implementation, written for this project (`apps/renderer/runtime/virtual-time.js`, Apache-2.0); Resolve's approach was studied but none of its code was copied.

- **Clock.** Before the graphic's module loads, the page's `Date`, `performance.now`, `requestAnimationFrame`, `setTimeout`/`setInterval` and `Math.random` (seeded) are replaced. CSS animations and transitions and Web Animations are paused and driven by `currentTime`. Shadow roots (open and closed) are recorded via `attachShadow`, because `document.getAnimations()` doesn't see inside them. `document.hidden` is always `false` and `visibilitychange` events are dropped, because libraries such as anime.js pause while hidden. `Date` starts at the job's creation time, so on-screen clocks are the same on every render.
- **Advancing.** Animation frames run on a grid aligned with the output samples, measured from the timeline origin. Timers fire at their virtual due time. New animations are pinned at the step where they appear. Seeking backwards rebuilds the element and replays from 0.
- **Schedule.** play, continue and stop are called at their virtual time and not awaited, since virtual time can't move while we wait. Out markers and step markers therefore work for realtime graphics too. After loading, the graphic gets one `updateAction({ data, skipAnimation: true })`, as a live controller would send; SPX templates only apply their text there.
- **Nested template frames.** Templates that wrap an HTML page in an iframe (SPX) join the same clock. A DevTools-protocol hook (`Page.addScriptToEvaluateOnNewDocument`), set in the render windows and the editor, attaches each same-origin child frame at document start. Documents that replace `about:blank` in the same window are re-registered on every step.
- **Loading never lands on a frame.** After load, update and every scheduled action, the clock waits in real time (virtual time stopped) until stylesheets, images and web fonts have arrived. Layout is forced first, repeatedly, because fonts only start loading once text is laid out. Animations that started while loading are restarted at the timeline origin.
- **Chromium settings.** `--disable-threaded-animation` keeps animations on the main thread. Compositor-thread animations otherwise keep their own clock for a frame after being paused.
- **Determinism (tested).** The own fixture is byte-identical across runs and window counts. SPX Title 2 Steps is byte-identical across runs. Emulated graphics always render in one window: a window that starts mid-animation could differ slightly from continuous playback, which would show as a jump at the boundary.
- **Limits.** Cross-origin child frames, video playback and network data that changes between renders can't be controlled. Scrubbing backwards in the editor replays from the start, so it's slower for long clips.

### 4.2.2 Compared with DaVinci Resolve 21.1 (checked 2026-11-14)

Resolve 21.1 has native OGraf support: `Plugins/ograf.plugin` plus a CEF host (`ograf-cef-host.exe`), templates under `Fusion/Templates/Edit/Titles`, and developer docs in `ProgramData/.../Support/Developer/OGraf HTML Templates`. What we learned:
- **Timing model.** Resolve calls `load`, then `playAction()` directly, then `goToTime(t)` for every frame. The default schedule is only `[playAction @ 0]`, so there's no scheduled stop. The graphic times its own in, hold and out over `v_bmd.duration` seconds, which also sets the clip length (users can trim shorter or, as of 21.2, longer). We support both models: schedule-following graphics get our out and step markers, and self-timed ones are detected and held (§4.2.1). We also use `v_bmd.duration` as the default length when a graphic is picked standalone.
- **Determinism rules.** Their guide asks graphics to rebuild state from the schedule on every `goToTime` (any order, same timestamp gives the same pixels), with no timers and no `.play()`. Our fixtures follow that.
- **Realtime-only graphics.** Resolve renders them in an "emulated non-realtime" mode on a virtual clock (`Date`, `performance.now`, `requestAnimationFrame`, timers and a seeded `Math.random` all driven by the timeline). It advances that clock on forward seeks, and on backward seeks rebuilds the element and replays from 0. We now do the same with our own implementation (§4.2.1b), plus nested-frame support, resource settling and the schedule (continue and out markers).
- **Limits in Resolve:** 20 schema properties, 10 custom action buttons, colours via `gddType: "color-rrggbb"`. RCM converts sRGB to linear. Steps beyond the first and custom actions on the timeline aren't exposed.

**SPX rundowns in Resolve.** `OGraf_SPX_Import.py` asks the renderer for a rundown's titles (`POST /api/rundowns/:id/resolve-bin`) and imports them into a new Media Pool bin named after the rundown. Each item gets its own small manifest, with the item's texts as the schema defaults; items using the same graphic share one copy of its code.
- **Where the files go.** `<jobs folder>/resolve-titles/<rundown id>/<date-time>/`. The bin and the timelines only point to the manifests, and a title whose manifest is gone renders black. So every import gets a new folder, nothing is replaced, and the folder is outside `rundowns/<id>`, which removing a rundown deletes. Nothing cleans these folders up.
- **What a placed title keeps.** Its texts are stored in the project: a changed manifest doesn't change titles already on a timeline.
- **Resolve 21.2's API.** `MediaPool.ImportMedia` takes `.ograf.json` as plain paths; the `{"FilePath": …}` form imports nothing. The items are named after the file, and `SetName` renames them (`SetClipProperty("Clip Name", …)` doesn't).
- **Before.** Up to 1.3.3 the titles went to *Effects → Titles*, where they showed in every project and could need a restart of Resolve. That endpoint (`resolve-titles`) now answers 410, so an old script says to update it.

### 4.3 Formats

| Format | Layout viewport | Output | Rendered as |
|---|---|---|---|
| 1080p25 | 1920×1080 | 1920×1080 @ 25 | 25 fps |
| 1080p50 | 1920×1080 | 1920×1080 @ 50 | 50 fps |
| 1080i50 | 1920×1080 | 1920×1080 @ 25 frames, interlaced | **50 fps, then fields woven** |
| 2160p25 / 2160p50 | 1920×1080 at `deviceScaleFactor: 2` (default) or native 3840×2160 | 3840×2160 | 25 / 50 fps |
| 1080x1920p25 / p50 (vertical 9:16) | 1080×1920 | 1080×1920 @ 25 / 50 | 25 / 50 fps |
| 1080x1080p25 / p50 (square 1:1) | 1080×1080 | 1080×1080 @ 25 / 50 | 25 / 50 fps |

**Social formats.** Graphics are made for 16:9, so every graphic can be used in a 16:9 format, but vertical and square formats list only graphics whose manifest declares a fitting size in `renderRequirements` (an entry whose `resolution` fits the layout: `exact`, or a `min`/`max` range; `ideal` and frame-rate constraints are ignored). A graphic that declares nothing is 16:9 only.

A site can enable a graphic for more formats in the renderer config without editing the vendor's files (a vendor update would overwrite such edits):

```json
"graphicFormats": {
  "library:Loopic/lower-third": ["square"],
  "library:SPX/Template_Pack_1.4.0#TICKER_RSS.ograf.json": ["square", "vertical"],
  "library:Partner": ["square"]
}
```

Keys are graphic refs as the library lists them (template packs with `#file`), or a folder that covers every graphic under it. Values are format ids or the shorthands `square` and `vertical` (both 25p and 50p). The library (`GET /api/library?format=`) filters by this, and rendering an undeclared graphic in a social format is refused. Graphic authors should keep in mind that platform UI covers about the bottom fifth of a vertical frame.

**Interlace (1080i50).** The renderer renders 50p and keeps those frames as the master. Field handling depends on the consumer:
- **Avid:** the AVX effect is called per field in interlaced projects. It takes p50 frame `2n` (field 1) or `2n+1` (field 2) directly, so no weaving is needed and the same render serves both p50 and i50.
- **Premiere:** the renderer additionally writes a woven 25-frame sequence (upper field first by default, configurable). The panel interprets the footage as upper field first.
- Optional **flicker filter** (a light vertical blur) for thin horizontal lines in i50. It's off by default and set per graphic.

**UHD.** Most OGraf graphics are authored at 1920×1080. By default, UHD renders that layout at `deviceScaleFactor: 2`, which gives true UHD sharpness for text and vectors. Graphics whose manifest declares native UHD get a 3840×2160 viewport. Expect roughly 4× the encode time and disk use, which the worker pool helps with.

### 4.4 Resident app, service API and editor (as built)

The renderer app has two modes. Plain CLI commands (`create`, `render`, `update`, `info`, `prune`, `adhoc`) run and exit. `serve` (or no arguments) and `edit` start a **single resident instance**: tray icon, localhost service, editor windows. A later `ograf-render edit …` forwards its arguments to the running instance and exits immediately (Electron single-instance lock, scoped per config folder). The Avid effect can therefore always just launch `edit` and poll the job folder.

**Discovery.** The service listens on `127.0.0.1:47800` (`servicePort` in the config; `0` = random). It writes `service.json` (`url`, `port`, `token`, `pid`) next to the config file. Plugins read the token from there.

**Security.** Every `/api/*` call except `/api/health` needs the `X-Ograf-Token` header (or `?token=`). Requests with a foreign `Host` header are rejected (421), which guards against DNS rebinding. No CORS headers are sent, so ordinary web pages can't read responses.

**API.** Job routes take `?jobs=<root ref>` and optionally `&project=<project file>` for project-relative roots.

| Method & path | Purpose |
|---|---|
| `GET /api/health` | Liveness check, no token needed |
| `GET /api/config` | Root aliases, default jobs root, library root, formats |
| `GET /api/library` | Graphics in the library, with portable `ref`s and thumbnail URLs |
| `GET /api/graphic?ref=` | Manifest, defaults, renderability problems |
| `POST /api/plan` | `{ref, format, durationFrames}` → schedule and sample count |
| `POST /api/jobs` | `{format, durationFrames, graphic?, data?}`; without `graphic` it creates a draft |
| `GET /api/jobs/:id` | Job, revisions (with their data), current revision and dir, lock holder |
| `PATCH /api/jobs/:id` | Change `graphic`, `data`, `format`, `durationFrames` |
| `POST /api/jobs/:id/render` | Queue a render, returns a task (`{force}` re-renders even if a matching revision exists) |
| `POST /api/jobs/:id/revert` | `{revision}`: make it current and restore its data into the job |
| `POST /api/jobs/:id/edit` | Open the editor window (`{durationFrames, format}` = values from the timeline) |
| `GET /api/tasks/:id` | Task state: `queued`, `running`, `done` or `error`; progress; result |
| `POST /api/jobs/:id/reveal` | Open the current revision's `frames/` folder in Explorer or Finder |
| `POST /api/jobs/:id/export` | `{dest?, revision?, reveal?}`: copy a revision's frames into `<dest>/<graphic> - <text> - <rev>/` as real files with a `README.txt`. Never overwrites: adds " (2)" and so on. Without `dest` it shows a folder picker |

**Standalone use.** Starting the app with no arguments (Start menu, Dock, double-click), or with `new`, opens the editor on a new draft job in the default jobs root. A second start does the same in the running instance. `serve` stays silent (login item, plugins). The tray menu has *New graphic…*, *Recent graphics* (last 10, labelled with graphic name and first text field), *Open jobs folder*, *Open graphics library folder* and *Open config folder*. A new graphic that's closed without a template chosen and nothing rendered is deleted.

Without a config file, the jobs root is `Documents/OGraf/Jobs` (alias `local`) and the library is `Documents/OGraf/Library` (alias `library`). Defaults for new graphics are `defaultFormat` (1080i50) and `defaultDurationFrames` (250). Anything set in the config wins.

Renders run one at a time through a queue. Each render splits its frames across up to 4 offscreen windows. Output is byte-identical to a single-window render; the measured speed-up is about 25%, because Chromium's GPU/compositor path is the bottleneck. Moving PNG encoding onto worker threads is a possible follow-up.

**Editor window.**
- **Picker:** a library picker with thumbnails. It opens automatically for draft jobs.
- **Form:** generated from the manifest's JSON schema (text, multi-line, number, boolean, enum, colour, nested objects, arrays).
- **Live preview:** runs the same runtime and Chromium engine as the renderer, double-buffered iframes so edits don't flicker.
- **Transport:** frame-accurate transport with timecode and field indicator for i50.
- **Display options:** checkerboard, black, grey or white backgrounds and EBU R95 safe areas.
- **Output settings:** format and duration, with a note when the NLE passed in a different clip length.
- **Revisions:** a list with Restore buttons.
- **Save & Render:** shows progress, and the window closes when the render is done if it was opened from an NLE.
- **Edit lock:** the window holds the job's edit lock (refreshed every minute). A second user gets a read-only view showing who holds it.

## 5. Premiere Pro panel (`plugins/premiere-uxp`)

UXP panel, Windows and macOS.

The panel works like Essential Graphics: it follows the timeline selection. (A UXP panel cannot add a real effect or catch a double-click on a clip; a native-feeling effect would need a C++ plugin, or a MOGRT wrapping an After Effects effect, which is still an open question because effect text controls may not reach the Essential Graphics panel.)

- **Insert:** drag the **OGraf graphic** placeholder (a still the panel puts in the bin) onto the timeline and trim it → select it → choose a graphic from the library → fill in the form in the panel → the service renders at the placeholder's length → `importFiles` as numbered stills (field order set for i50) → overwrite the placeholder in place.
- **Identify:** the `rootAlias:jobId` is stored in the project item's metadata (and in the bin item name suffix as a fallback). The placeholder is recognised by its file name.
- **Re-edit:** select the clip → the panel shows its fields and length → **Re-render** → new revision → relink the project item's media to the new revision folder. If the duration changed, the clip end is adjusted. *Open editor* gives the full editor (preview, markers) for the same job.
- **Trim sync:** when a clip's duration differs from `durationFrames` (or it's trimmed at the head), the panel re-renders it at the clip length once the trim has settled for ~2 s, using the saved values. It's a panel setting (on by default); with it off, the panel only offers **Re-render**. Clips can't be dragged longer than their image sequence, so lengthening goes through the panel's length field.
- **Service down:** the panel shows a "start renderer" prompt (it uses `shell.openExternal` on a registered `ograf-render://` URL scheme to launch it).

**Phase 0 risk.** We need to confirm that the current UXP API supports importing numbered stills, setting the field order, relinking or replacing media for image sequences, and storing custom metadata. **Fallback:** a C++ Premiere Importer plugin that opens a small `.ogrjob` file as a clip and serves frames from `current`. That gives the same live re-edit behaviour as Avid, but needs Windows and macOS C++ builds.

## 6. Media Composer effect

The effect's source (`plugins/avid-avx`) and the Media Composer installer build are in the private repository [ograf-nle-yle](https://github.com/markusnygard/ograf-nle-yle). The installer is published in this repository's releases. This section documents the design.

AVX2 plugin, Windows.

- **Type:** a generator effect (no input) applied on an upper video track. It outputs RGBA, so it composites over the lower tracks.
- **Parameters:** `rootAlias:jobId` (hidden or custom data parameter), the rendered revision, and an "Edit graphic…" button.
- **Edit:** launches `ograf-render edit --job … --duration <effect length> --format <project format>` and waits (polls `current` or uses a named pipe). When the new revision lands, it updates the parameter. Changing the parameter invalidates Avid's render cache, so the effect re-renders in place.
- **New graphic:** applying the effect to an empty segment with no job ID opens the renderer in "new" mode.
- **Frame serving:** it maps the effect-relative frame or field to a p50/p25 frame index, decodes the PNG (WIC or libspng) with an LRU cache of decoded frames and read-ahead, and handles premultiply and colour levels to match Avid's expectations (verified in Phase 0).
- **Interplay / NEXIS:** the jobs-root is a NEXIS workspace, so any workstation with the plugin installed and the alias mapped renders the same graphic. When the effect is rendered (precompute), the result is checked into Interplay as normal MXF.
- **Bake to MXF:** for sequences leaving the plugin environment (AAF export, other facilities), a command renders the job to DNxHR 444 with alpha in MXF OP-Atom via ffmpeg, ready to import or check in as normal media.

**SDK findings (AVX2 SDK 2016, `D:\AvidSDK`), checked 2026-11-14:**
- **Toolchain:** the SDK builds with Visual Studio 2022 (toolset v143, x64) without source changes. Verified by building the `AVX2ColorRectGPU` sample into a `.avx`. Our plugin gets its own CMake/vcxproj and does not use the 2005–2012 sample project files.
- **Effect type:** a 1-input filter, applied to a filler segment on an upper track. Over filler the host passes transparent-black filler as input (`AVXATTR_Effect_SupportNoInputData` describes this), so the effect composites the graphic *over* its input. It therefore also works when applied directly on a clip.
- **Pixel format:** 8-bit BGRA interleaved with alpha is guaranteed on every host (alpha 255 = opaque). We register only this format and let the host convert as needed. The alpha convention Media Composer expects (straight or premultiplied) is undocumented, so it's a switch in the plugin and the first thing to test.
- **Fields:** register `AVXATTR_Effect_BothFieldsAtOnce`. The render context says which field to process, or that the frame is progressive or merged. Field requests map to `fields/` sample `2·frame + (F2 ? 1 : 0)`; whole-frame requests read `frames/`.
- **Storing the job reference:** a static, hidden custom (byte-array) parameter. The host persists it with the sequence, and the plugin versions the blob. A visible read-only string parameter shows the graphic name or revision in the Effect Editor.
- **Edit graphic…:** a modal custom UI (`AVXATTR_Effect_ModalUI` + `IAVXModalUI::DoDialog`). Media Composer blocks while `DoDialog` runs. `DoDialog` launches `ograf-render edit … --duration <effect length>`, waits until the editor releases the job lock, then writes the new revision into the parameter so Media Composer invalidates its render cache.
- **Effect length:** the number of frames comes from the effect context, so the clip length reaches the editor and a trimmed effect can be detected at render time (a length mismatch shows a "needs re-render" slate).

**Phase 0 risks to verify against the SDK:**
- A generator outputting alpha over lower tracks.
- The parameter type for storing the job ID.
- Per-field render calls.
- Cache invalidation on a parameter change.
- Launching an external process from the effect UI.
- Behaviour on Interplay check-in and check-out.

## 7. Phases

| # | Phase | Exit criteria |
|---|---|---|
| 0 | **Spikes** | (a) Electron capture is pixel-identical to the browser on devtool samples, including WebGL. (b) The AVX2 generator shows a PNG with alpha over V1, stores a job ID, re-renders on parameter change, and handles i50 fields. (c) UXP imports a numbered still sequence, relinks it and stores metadata. Go/no-go on the Premiere Importer fallback. |
| 1 | Runtime + CLI | `render --job` produces correct sequences for all formats in §4.3. Golden-frame tests run in CI. |
| 2 | Renderer GUI + service | Form, preview, revisions, locking, duration-aware schedule, path aliases, idle-frame dedupe. |
| 3 | Premiere panel | Insert, re-edit and trim-sync on Windows and macOS, both local and on NEXIS. |
| 4 | Avid AVX | Insert, re-edit, i50, Interplay workflow, bake to MXF. |
| 5 | Packaging | Windows and macOS installers, macOS signing and notarization, Avid plugin signing, UXP distribution, auto-update, bundled fonts, documentation. |

Phase 3 comes before Phase 4 on purpose. The Premiere panel is cheaper to build and runs on both platforms, so it validates the job model and the renderer before the C++ work starts.

## 8. Open questions

- The graphics library: who publishes approved graphics, and does it need approval or versioning beyond folder versions?
- The retention policy for old revisions on NEXIS.
- The exact NEXIS workspace and the macOS mount paths.
- Whether we need a "bake to ProRes 4444" option for Premiere interchange.
