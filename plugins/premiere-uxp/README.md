<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# OGraf panel for Premiere Pro (UXP)

A docked panel that adds OGraf graphics to a Premiere sequence and re-edits them in place. It needs Premiere Pro 25.6 or later and a running OGraf renderer (`ograf-render serve`, or the tray app).

## Install

For normal use, install the packaged panel. Nothing else from this folder is needed, and neither is Adobe's UXP Developer Tool or developer mode. Windows only for now: the panel code has macOS paths, but there's no macOS build of the renderer.

The panel installs **per Windows user**, into the profile of whoever runs the install (`%APPDATA%\Adobe\UXP\Plugins\External`), without admin rights. So each editor installs it under their own login. Don't use *Run as administrator*: the panel would then go to the admin account, and the editor wouldn't see it.

1. Install the OGraf Renderer: `OGrafRenderer-Windows-<version>.exe` from the newest [release](https://github.com/markusnygard/ograf-nle-plugins/releases) (*Assets*). It is installed once per computer, with admin rights. Skip this if *OGraf NLE for Media Composer* is already installed on the computer: it includes the renderer.
2. Install the panel: download `OGraf-Premiere-Setup-<version>.exe` from the same release and double-click it, logged in to Windows as the editor. It installs the panel for that user only, without admin rights. If Windows SmartScreen stops it, click *More info → Run anyway*.
3. Start (or restart) Premiere Pro: *Window → UXP Plugins → OGraf*.

On macOS (not yet tried on a real Mac): the renderer is `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` or `OGrafRenderer-macOS-Intel-<version>.dmg`, and the panel installs from `OGraf-Premiere-<version>.ccx` by double-clicking it, per user (`~/Library/Application Support/Adobe/UXP/Plugins/External`). See [docs/install-premiere.md](../../docs/install-premiere.md).

Step-by-step guide for superusers, renderer included: [docs/install-premiere.md](../../docs/install-premiere.md).

To build: `.\installer\build-premiere.ps1 -Version X.Y.Z` (Node.js and Inno Setup 6). It writes `public-dist\premiere\OGraf-Premiere-<version>.ccx` and `public-dist\installer\OGraf-Premiere-Setup-<version>.exe`; attach both to the release. The setup contains the `.ccx` and installs it with Adobe's `UnifiedPluginInstallerAgent`. Editors shouldn't double-click the `.ccx` itself: Creative Cloud then asks for admin rights and fails without them (error 1002).

## Load it for development

Only for changing the panel's code. Editors use the setup (above).

1. Install **Adobe UXP Developer Tool** (UDT) 2.2 or later from the Creative Cloud app (*Apps → Categories → Developer tools*).
2. Start the renderer: `node apps/renderer/bin/ograf-render.js serve`.
3. Start Premiere Pro and open a project with a sequence.
4. In UDT: *Add Plugin* → choose `plugins/premiere-uxp/manifest.json` → in its row, **Load**. If Premiere asks, turn on *Settings → Plugins → Enable developer mode* and restart Premiere.
5. In Premiere: *Window → UXP Plugins → OGraf*. If the menu item is ticked but no panel shows, look on your other display: the panel may open there as a floating window. Drag it by its tab into a panel group to dock it.

After changing the code: **Reload** in UDT. **Debug** in UDT opens DevTools for the panel (console, network).

## How editors use it

The panel follows the timeline selection (it checks about once a second). It needs the OGraf renderer running: when it isn't, **Start renderer** next to *Renderer: not running* opens the installed app (`C:\Program Files\OGraf NLE\Renderer\OGrafRenderer.exe`, or `/Applications/OGraf Renderer.app`; another path in *Settings → Renderer app*). Premiere asks once whether the panel may open it (manifest permission `launchProcess`).

1. **Add a placeholder.** Drag **OGraf graphic** from the project bin onto the timeline, or click *Add placeholder at playhead* in the panel. The panel adds the placeholder to the bin the first time. Trim it to the length the graphic should have.
2. **Pick and fill in.** Select the placeholder. The panel lists the library's graphics. Pick one and fill in its fields.
3. **Render.** A job is rendered at the placeholder's length in the sequence's format (or the format set in Settings). The frames are imported as numbered stills (25 or 50 fps, upper field first for 1080i50, straight alpha), named `<graphic> – <text> [ograf alias:jobId]`, tagged in project metadata, and overwrite the placeholder in place.
4. **Re-edit.** Select a rendered graphic. The panel shows its fields and length. Change them and click **Re-render**. The new revision replaces the clip at the same start and track (see *Replace, not relink*). The panel then checks the new clip: the bin item must read the frames at the render's rate, and the clip must show the whole render; it logs what Premiere shows (*On the timeline: … frames, media frames …*) and fits the clip once if not. It keeps watching the new clip, so trimming it works without selecting it first.
5. **Trim to change the length.** Trim a rendered graphic shorter (at either end). Once its length has stayed the same for about 2 seconds, the panel re-renders it at the new length with its saved values and fits the clip; the out animation lands at the new end, and out and step markers move with the trim. Only the latest length is rendered: trimming again cancels a trim render that is still running (in the renderer too), and the panel stays usable while it renders. This works for every OGraf graphic in the open sequence, selected or not (Premiere's trim tool doesn't select what it trims): every 2 seconds the panel compares each clip with the revision it shows, and re-renders trimmed ones one at a time. A copy of a graphic that still shows an older revision is left alone. It can be switched off in *Settings*. To make a graphic longer, drag its end: each render has transparent frames after the graphic (*Settings → Room to drag longer*, 10 s by default), and the clip is placed with the bin item's out point at the end of the graphic, so the clip can be dragged up to that much longer. Beyond that, type a length in the panel and click **Re-render**. Lengths are counted in the graphic's frames; in a sequence of another frame rate (a 25p graphic in a 30 fps sequence) a difference of less than one sequence frame isn't a trim, because Premiere can't place the clip more exactly. Trims to less than 2 frames are ignored. If the render fails (for example because the graphic is open in an editor), the panel doesn't retry the same trim; use **Re-render**.
6. **Open editor** opens the full editor window (preview, out and step markers) for the selected graphic, with the clip's length, and relinks the same way when it closes.

**Background rendering.** *Render* (placeholder) and *Place* (rundown) return at once: the graphic is listed under the panel with its progress, and the editor carries on (the next placeholder, the next In/Out) while the renderer works through its queue. Each graphic goes on the timeline when its render is done, one at a time, never in the middle of another panel action. A placeholder moved meanwhile gets the graphic where it is now. If the placeholder was deleted, or an OGraf graphic now starts at a rundown item's spot, the graphic is put in the project bin only and the list says so in red (✕ dismisses it). A second *Place* at a spot a render is still on its way to is refused. *Re-render* and *Open editor* still wait for their render.

**From an SPX rundown.** Rundowns imported from an SPX Pack (`.spxpack`, *Import SPX Pack…* in the panel or the renderer's tray menu) are listed in the panel, one folding section per rundown, items in rundown order with a ✓ once used:

- With nothing selected, each item has **Place**: mark an In/Out in the sequence (or park the playhead), click *Place*, and the graphic is rendered with the rundown's texts and placed on the placeholder track at the In/Out, with the In/Out's length. Without an In/Out it goes at the playhead, 10 s long (*Settings → Rundown graphic length without In/Out*). The panel refuses to place a graphic where an OGraf graphic already starts on that track (an In/Out left from the previous item would otherwise overwrite it): mark the next In/Out first.
- With a placeholder selected, the picker lists the rundowns above the library; **Use** fills the fields with the item's texts, and *Render* ticks the item.

Items whose graphic isn't made for the sequence's size are disabled. *Premiere checks* logs the In/Out exactly as Premiere reports it (how an unmarked In/Out is reported isn't documented).

In a vertical (1080×1920) or square (1080×1080) sequence at 25p or 50p, the picker lists only graphics made for that size (declared in their manifest); see [design.md §4.3](../../docs/design.md).

The panel finds a clip's job from its metadata, then the name tag, then the frame path. It recognises the placeholder by its file name (`ograf-placeholder.png`). Unsaved field edits are kept per clip while you click around the timeline.

A copy-pasted graphic shares the job: re-rendering one copy replaces only that copy on the timeline, but both edit the same saved values. For a second graphic with different text, start from a new placeholder.

**Premiere checks** Runs a scripted test of every Premiere API the panel relies on: import as numbered stills, interpretation, metadata, rename, placement, relink. It reports PASS/FAIL per step, and *Copy report* puts the result on the clipboard. Use a scratch sequence.

## Layout

| File | Role |
|---|---|
| `premiere.js` | Every Premiere API call. Fixes for Premiere quirks go here. |
| `flows.js` | What the panel does: describe the selection, render a placeholder, re-render, open the editor, checks. Takes the Premiere module and the service client as parameters. |
| `service.js` | Client for the renderer's localhost service. Reads the token from `service.json`. |
| `core.js` | Pure helpers: format matching, job references, placeholder recognition, metadata XML, paths. |
| `fields.js` | Pure schema rules for the field form (same rules as the editor's form). |
| `form.js` | Builds the field form with elements UXP supports (no colour picker: colours are hex text). |
| `main.js`, `index.html`, `panel.css` | Panel UI. |
| `assets/ograf-placeholder.png` | The placeholder still. Regenerate with `node tools/make-placeholder.js`. |

Tests run in Node without Premiere: `npm test` covers `core`, `fields` and `flows` (fake Premiere), and `npm run test:render` covers the client against the real service.

UXP lacks some HTML: there's no `<details>` (sections are toggled by buttons) and no `<input type="color">`.

## Replace, not relink

A new revision reaches the timeline by **replace**: it's imported as its own bin item (or the existing one is reused), its out point is set at the end of the graphic, the old clip is shortened to one sequence frame, and the new one overwrites it at the same start and track. The panel never relinks (`changeMediaFilePath`) or fits a clip on the timeline: in Premiere Pro 27.0 Premiere crashed with an access violation 2 s after a relink, and once with a `nullptr` error while fitting a just-placed clip (2026-11-15). The relink is only exercised by *Premiere checks*. Consequences of replace: one bin item per revision, and copies of a graphic on the timeline are independent clips. After each replace the panel removes that graphic's revisions that no sequence in the project uses any more, so the bin keeps one item per revision in use; other media is never touched.

Premiere 27.0 answers `Invalid parameter` when `createOverwriteItemAction` or the metadata calls get a `ClipProjectItem.cast(...)` object; they need the plain `ProjectItem` it was cast from. `premiere.js` keeps that pairing (`plainOf`).

## Known risks (confirm with *Premiere checks*)

- Plain `http://` fetches from UXP: forum reports say Premiere 25.6.x sometimes refuses them, or refuses IP addresses. The client tries `localhost` first, then `127.0.0.1`.
- `changeMediaFilePath` on an image sequence may relink only one still. The fallback (import and overwrite) covers that, but it creates a new project item for each revision.
- The metadata schema type `2` (text) and the XMP format are undocumented. If it fails, the name tag still identifies the clip.
- The placeholder is imported from the plugin's own folder. If that folder changes (the plugin is moved, or an update installs it elsewhere), the placeholder goes offline in old projects; it is still recognised, and rendering replaces it anyway.
- The setup installs the `.ccx` per user, without admin rights (`UnifiedPluginInstallerAgent /install`, Premiere 27.0), into a folder named after the version (`%APPDATA%\Adobe\UXP\Plugins\External\org.ograf-nle.premiere_<version>`). Not yet confirmed: that the installed panel opens in Premiere. Double-clicking the `.ccx` itself fails for users without admin rights (Creative Cloud, error 1002 `ERR_PERMISSION_ISSUE`).
- Selection is polled, because the UXP selection events are not confirmed in Premiere 25.6 yet.
