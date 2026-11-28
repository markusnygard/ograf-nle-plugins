<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Installing OGraf for Media Composer (Windows) (waiting for approval from Avid)

For superusers who set up OGraf graphics on a Media Composer workstation or laptop. This guide covers everything, from download to the first graphic on the timeline. The installer (1.3.0) is not code-signed and comes in two editions (section 1). Finnish version: [install-mediacomposer.fi.md](install-mediacomposer.fi.md).

**Videos (YouTube):** [OGraf in Media Composer](https://youtu.be/c9JgTVN8DS8) · [OGraf Renderer and SPX Packs](https://youtu.be/YokLnq-AzaQ)

One installer puts both parts on the computer:

| Part | What it does | Where it goes |
|---|---|---|
| OGraf renderer | Editor window, renders graphics to image files | `C:\Program Files\OGraf NLE\Renderer` |
| Media Composer effect | *OGraf Graphic* effect in the Effect Palette | `C:\Program Files\Avid\AVX2_Plug-Ins\OGrafNLE.avx` |

Installing needs admin rights. Editors use everything without them. Details: [user-rights.md](user-rights.md).

## 1. Before you start

You need:

1. Windows 10 or 11, 64-bit.
2. Media Composer 25.12 or later.
3. The installer: download the newest from the [ograf-nle-yle Releases page](https://github.com/markusnygard/ograf-nle-yle/releases) on GitHub (the repository is private until Avid approves sharing the effect: ask Yle for access). Each release lists the file's SHA-256 checksum. There are two editions; they work the same way:
    - **Yle:** `OGrafNLE-MediaComposer-Yle-Setup-1.3.0.exe` (releases `mc-v…`), for Yle only.
    - **Partner:** `OGrafNLE-MediaComposer-Partner-Setup-1.3.0.exe` (releases `mc-partner-v…`), for organisations outside Yle. Its renderer uses royalty-free media codecs only: graphics that play video inside them should use WebM (VP8/VP9/AV1); MP4 (H.264) video plays only where the computer's graphics hardware decodes it. Rendering is otherwise the same.
4. Admin rights on the computer.
5. If the computer uses NEXIS: the paths of the OGraf workspaces, for example `\\nexis\OGrafJobs` (rendered graphics) and `\\nexis\OGrafLibrary` (the graphics library). Use the same workspaces on every workstation, so sequences open everywhere.

Node.js is not needed.

## 2. Install

1. **Quit Media Composer.** The installer checks this and waits until it is closed.
2. Run the installer.
    - Windows asks whether to allow an app from an **unknown publisher** (the installer isn't signed): click **Yes**.
    - If the file was downloaded, Windows SmartScreen may block it first: click **More info → Run anyway**.
3. Choose the language (English or Finnish).
4. Accept the install folder (`C:\Program Files\OGraf NLE`).
5. On the **Shared storage (NEXIS)** page:
    - **Rendered graphics (jobs):** the NEXIS folder for rendered graphics, for example `\\nexis\OGrafJobs`.
    - **Graphics library:** the NEXIS folder with the OGraf graphics, for example `\\nexis\OGrafLibrary`.
    - Type the paths or use **Browse**. **Leave both empty on a computer without NEXIS.**
    - If a folder can't be reached right now (a laptop away from the network), the installer asks *Use it anyway?*: answer **Yes** if the path is right.

    ![The installer's Shared storage (NEXIS) page with the two NEXIS folders filled in](images/mc-installer-nexis.png)

    - **Without NEXIS**, the next page, **Rendered graphics on this computer**, asks for a folder on this computer (default `C:\OGraf\Jobs`). Everyone who uses the computer saves there. Graphics made earlier in a user's `Documents\OGraf\Jobs` keep working. With NEXIS this page is skipped.

    ![The installer's Rendered graphics on this computer page with the default folder C:\OGraf\Jobs](images/mc-installer-local.png)

6. Click **Install**, then **Finish**.

The installer also adds **OGraf Renderer** to the Start menu. Editors don't need to start it: the effect starts the renderer when it's needed.

## 3. NEXIS, laptops and outages

Every computer works the same way; nothing to choose:

| Situation | What happens |
|---|---|
| No NEXIS paths given | Rendered graphics go to the folder chosen in the installer (default `C:\OGraf\Jobs`); the library is the user's `Documents\OGraf\Library`. |
| NEXIS can be reached | New graphics are saved on NEXIS. |
| NEXIS can't be reached (laptop away from the network, outage) | New graphics are saved on the computer (`Documents\OGraf\Jobs`). The OGraf editor shows a yellow note *Saved on this computer*. |
| NEXIS is back | The renderer asks: *"N graphics were saved on this computer… Move them to NEXIS?"* Choose **Move now**, or later from the tray icon: *Move N graphics to nexis…*. Sequences that use them keep working. |
| Graphics library offline | The renderer keeps a copy of the NEXIS graphics library on the computer, refreshed every 5 minutes while NEXIS can be reached. Without NEXIS the copy is used, so editors can still make graphics and trim them. |

NEXIS is checked every 30 seconds and whenever a new graphic is created. The tray icon's menu shows where new graphics go right now (*New graphics: nexis*, or *this computer*).

Graphics that were saved on NEXIS can't be shown while the computer is offline.

## 4. Check that it works

1. Start Media Composer. The Effect Palette has a category **OGraf** with the effect **OGraf Graphic**.
2. Open a sequence with video on V1, in a supported format: 1080i50, 1080p25/50, 2160p25/50, vertical 1080×1920 or square 1080×1080 (25 or 50 fps).
3. Add a video track V2. Make sure the track's monitor icon (the eye) is on **V2**.
4. Drag **OGraf Graphic** onto empty space (filler) on V2, above the video.
5. Select it and open the Effect Editor. Click **OGraf Editor**. The renderer starts (the first time takes a few seconds) and the OGraf editor opens. While it is open, a slim *Editing in OGraf* bar sits at the top of Media Composer: click it to bring the editor back to the front, or click its × to stop waiting.

    ![The Editing in OGraf bar: Editing in OGraf — Save & Render there, with Show editor and a close button](images/mc-editing-bar.png)

6. Pick a graphic, fill in the text, press **Save & Render**. The editor closes at once and the graphic renders in the background, so you can go on with the next graphic. A small *OGraf rendering* window in the bottom-right corner shows one bar per graphic, named by its text: the bar fills from orange through yellow to green and turns all green when the graphic is rendered. Re-renders after a trim show there too. Drag the window by its title to move it; its × hides it until the next render. Once it's rendered, it shows over V1 the next time Media Composer draws the frame (move the playhead).

    ![The OGraf rendering window: one graphic done (green), one at 80 % (orange to yellow), one waiting](images/ograf-rendering-window.png)

7. Play the sequence. If playback drops frames, render the effects: mark In/Out over the graphics and choose **Render In/Out** (or select the effects and render them). After that the graphics play smoothly. Rendering waits for graphics still rendering in the background, so when the effect's dot is gone, the finished graphic is in.

*[Image: Effect Palette with the OGraf category and the OGraf Graphic effect]*

**More graphics folders:** an editor can add their own folders: tray icon → *Graphics libraries → Add library folder…*, or *Add library folder…* in the editor's graphic picker.

## 5. Updating

1. Quit Media Composer.
2. Run the new installer. The NEXIS page shows the paths entered last time; change them if needed.

Graphics already on timelines keep working. Installing one edition over the other replaces it.

## 6. Uninstalling

1. Quit Media Composer.
2. *Settings → Apps → Installed apps* → **OGraf NLE for Media Composer** → **Uninstall**.

This removes the renderer, the effect and the machine settings. It keeps what belongs to users:

- their settings and logs: `%APPDATA%\ograf-nle`;
- graphics saved on the computer: `Documents\OGraf`;
- library copies: `%LOCALAPPDATA%\ograf-nle\library-copies` (safe to delete).

**Careful:** the jobs folders (`Documents\OGraf\Jobs`, the folder chosen in the installer and the NEXIS workspace) hold the rendered graphics that sequences use. Deleting them makes those graphics disappear from the timelines.

## 7. For IT: silent install

```
OGrafNLE-MediaComposer-Yle-Setup-1.3.0.exe /VERYSILENT /JOBS="\\nexis\OGrafJobs" /GRAPHICS="\\nexis\OGrafLibrary"
```

The partner edition takes the same options (`OGrafNLE-MediaComposer-Partner-Setup-1.3.0.exe`). Leave out `/JOBS` and `/GRAPHICS` for a computer without NEXIS. Without NEXIS, `/LOCALJOBS="D:\OGrafJobs"` sets the folder for rendered graphics (default `C:\OGraf\Jobs`). Media Composer must be closed. Uninstall silently with `"C:\Program Files\OGraf NLE\unins000.exe" /VERYSILENT`.

## 8. Settings files

| File | Written by | Holds |
|---|---|---|
| `C:\ProgramData\OGraf NLE\config.json` | The installer (rewritten on every install) | NEXIS paths for all users of the computer |
| `%APPDATA%\ograf-nle\config.json` | The renderer (graphics folders an editor adds) | One user's own additions; laid over the machine settings |

The NEXIS folders are always named `nexis` (jobs) and `nexis-graphics` (library) in these files. Sequences store those names, not paths, so a sequence opens on any computer installed with the same workspaces.

**Disk space.** Every *Save & Render* and every trim renders a graphic again, and each render is a folder of PNG frames. The renderer tidies up by itself every few hours, in every jobs folder it can reach:

- **Old renders** nothing has used for 7 days are deleted. The latest render of each graphic and the one before it always stay, and so does anything Media Composer has shown or a Premiere project uses. To keep them longer, set `"revisionKeepDays": 30` in a config file (`0` keeps everything).
- **Graphics nothing has used for 30 days are archived:** their frames are deleted, and what is needed to render them again is kept (a few kB). When a sequence uses the graphic again, it is restored automatically: rendered again into the same folder, usually in seconds. Until then Media Composer shows what is under the effect; *Render effect* waits for it. The graphic's template must still be in a graphics library. To change the 30 days, set `"archiveAfterDays"` in a config file (`0` never archives).
- **Tray icon → Disk usage…** lists every graphic by size and last use. Archive, restore or delete chosen ones by hand; *Select unused for more than N days* picks the old ones. Deleting is for good: clips that use the graphic go offline.

    To find it: the OGraf icon is a blue ring in the system tray, next to the clock. Windows often hides it: click the **^** arrow (*Show hidden icons*) and **right-click** the OGraf icon. Drag the icon onto the taskbar to keep it visible. (The OGraf icon on the taskbar itself, while the editor is open, only has Windows' own menu.)

    ![The OGraf tray menu, opened from the hidden icons next to the clock: New graphic…, Recent graphics, Import SPX Pack…, Open jobs folder, Disk usage…, Graphics libraries, Open config folder, Open log file, Service on port 47800, Quit OGraf renderer](images/ograf-tray-menu.png)

If the disk is getting full, **Remove old renders…** under *Revisions* in the OGraf editor keeps only the latest render of every graphic on this computer (not on NEXIS); anything used in the last 24 hours stays.

## 9. Troubleshooting

| Problem | What to check |
|---|---|
| *OGraf Graphic* missing from the Effect Palette | `C:\Program Files\Avid\AVX2_Plug-Ins\OGrafNLE.avx` exists and Media Composer was restarted after the install. The effect's log should have a line *registered plug-in*. |
| The graphic doesn't show on V2 | The monitor icon (eye) must be on V2, not V1. |
| "The OGraf renderer isn't running" | Start *OGraf Renderer* from the Start menu to see whether it starts. If it does, reinstall to repair the effect's link to it. A `rendererCommand` line in `%APPDATA%\ograf-nle\config.json` (left from a development setup) overrides the installed renderer: remove it. |
| "Can't be rendered for this sequence format" | The sequence format isn't supported (for example 29.97 fps or 720p). See step 4.2. |
| The graphic picker is empty | No graphics library: give one in the installer or add a folder (step 4). Vertical and square sequences list only graphics made for that size. |
| The editor window doesn't appear | It may be behind other windows or on another display. Click the *Editing in OGraf* bar at the top of Media Composer. |
| *Saved on this computer* in the editor | NEXIS couldn't be reached when the graphic was made. Move it when NEXIS is back (section 3). |
| Graphics weren't moved to NEXIS | Graphics open in the editor or still rendering are skipped. Close the editor and use the tray icon: *Move N graphics to nexis…*. |
| After a trim the graphic is briefly the old one | Normal during playback: the new length renders in the background (a few seconds) and shows when ready. |
| Playback drops frames on OGraf graphics | Render the effects: mark In/Out and choose **Render In/Out**, or select the effects and render them. Rendered effects play smoothly. Rendering waits for graphics still rendering in the background. |
| A graphic doesn't show yet after *Save & Render* | It is still rendering in the background (its bar in the *OGraf rendering* window isn't green yet). Move the playhead when it's done. While Media Composer plays an OGraf graphic, background rendering pauses. |

**Logs** (send these with a problem report):

- Effect: `%APPDATA%\ograf-nle\avid-avx.log`
- Renderer: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log` (tray icon → *Open log file*)
- Installer: `%TEMP%\Setup Log <date> #<n>.txt`

Building the installer from source (developers, in the private ograf-nle-yle repository): `installer\build-mediacomposer.ps1 -AvidSdk <folder> -Version 1.3.0`, add `-Partner` for the partner edition (needs Avid's AVX2 SDK, Visual Studio 2022, Node.js and Inno Setup 6).
