<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Installing OGraf for Premiere Pro (Windows, macOS)

For superusers who set up OGraf graphics on a Premiere Pro workstation. This guide covers everything, from download to the first graphic on the timeline. Suomeksi: [install-premiere.fi.md](install-premiere.fi.md).

**Videos (YouTube):** [OGraf in Premiere Pro](https://youtu.be/VPChZj0eSaU) · [OGraf Renderer and SPX Packs](https://youtu.be/YokLnq-AzaQ)

**Status (2026-11-28): pilot.** The panel works in Premiere Pro 27.0 on Windows. It now installs with its own setup program, which has been tested, but the panel installed that way hasn't been opened in Premiere yet. Some features of the newest panel version haven't been tried in Premiere either. **macOS: not yet tried on a real Mac**, neither the renderer nor the panel. Report anything that doesn't work (see *Logs* at the end).

A Premiere workstation needs two parts:

| Part | Installed | By whom | Admin rights |
|---|---|---|---|
| OGraf Renderer | Once per computer. Windows: `C:\Program Files\OGraf NLE\Renderer`. macOS: `/Applications/OGraf Renderer.app` | You (superuser) | Yes |
| OGraf panel | Once per **user**, into that user's own profile. Windows: with `OGraf-Premiere-Setup-<version>.exe`. macOS: from `OGraf-Premiere-<version>.ccx` | Each editor under their own login, or IT for everyone (section 4) | No |

The renderer is an editor window that renders graphics to image files. The panel is the *OGraf* panel in Premiere, next to the timeline. Editors use both without admin rights.

## 1. Before you start

You need:

1. One of:
    - Windows 10 or 11, 64-bit.
    - macOS on Apple silicon or Intel. *Not yet tried on a real Mac.*
2. Premiere Pro 25.6 or later (tested with 27.0 on Windows), and the Creative Cloud desktop app.
3. Admin rights on the computer, for the renderer.

Node.js and Git are not needed.

## 2. Download

On the [ograf-nle-plugins Releases page](https://github.com/markusnygard/ograf-nle-plugins/releases), open the newest release and download under *Assets*:

| | Windows | macOS |
|---|---|---|
| **Renderer** | `OGrafRenderer-Windows-<version>.exe` | `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` (Apple silicon: M1 and later) or `OGrafRenderer-macOS-Intel-<version>.dmg` (Intel) |
| **Panel** | `OGraf-Premiere-Setup-<version>.exe` | `OGraf-Premiere-<version>.ccx` |

(On Windows, only IT needs the `.ccx`, for the Adobe Admin Console: see section 4.)

## 3. Install the renderer

Close Premiere Pro first. You don't need to start the renderer when the computer starts: the panel has a **Start renderer** button.

### Windows

If **OGraf NLE for Media Composer** is already installed on this computer, skip this: it contains the renderer. (The renderer installer refuses to install over it.)

1. Run `OGrafRenderer-Windows-<version>.exe`.
    - Windows asks whether to allow an app from an **unknown publisher** (the installer isn't signed): click **Yes**.
    - If Windows SmartScreen blocks it first: click **More info → Run anyway**.
2. Click through the installer and **Finish**. It installs to `C:\Program Files\OGraf NLE\Renderer` and adds **OGraf Renderer** to the Start menu.

The renderer runs in the system tray.

### macOS

1. Open the `.dmg` and drag **OGraf Renderer** to **Applications**.
2. The app isn't signed with an Apple Developer ID, so macOS blocks it the first time ("Apple could not verify…"). Open it once by hand to allow it:
    - Double-click **OGraf Renderer** in *Applications*, click **Done** in the warning.
    - Open *System Settings → Privacy & Security*, scroll down to *"OGraf Renderer" was blocked…* and click **Open Anyway**, then confirm.
    - Or, in Terminal: `xattr -dr com.apple.quarantine "/Applications/OGraf Renderer.app"`

The renderer runs in the menu bar (an OGraf ring icon), not in the Dock.

## 4. Install the panel

The panel installs for **one user**: the one who runs the install. It goes into that user's profile (Windows: `%APPDATA%\Adobe\UXP\Plugins\External`; macOS: `~/Library/Application Support/Adobe/UXP/Plugins/External`). Install it as the editor, not as yourself: logged in as the editor who will use it, once for each editor on each computer.

### Windows

- Don't use *Run as administrator*. The panel would then go to the admin account, and the editor wouldn't see it.

As the editor:

1. Close Premiere Pro.
2. Double-click `OGraf-Premiere-Setup-<version>.exe`.
    - If Windows SmartScreen stops it (the setup isn't signed): click **More info → Run anyway**.
    - Windows doesn't ask for an admin password. If it does, cancel: the setup was started as another user.
3. Click **Install**, then **Finish**. The last page says which Windows user the panel was installed for.

The setup installs the panel with Adobe's own plug-in installer and checks that Premiere Pro lists it. If that fails, it stops with Adobe's message, for example when the Creative Cloud desktop app is missing. You don't choose a folder, and you don't need Adobe's UXP Developer Tool.

Don't double-click the `.ccx` file instead: the Creative Cloud app then asks for admin rights, and fails without them (error 1002).

### macOS

There is no setup program for macOS: the panel installs from the `.ccx` with Adobe's own plug-in installer. As the editor:

1. Close Premiere Pro.
2. Double-click `OGraf-Premiere-<version>.ccx`. The Creative Cloud desktop app opens and asks whether to install the plug-in: click **Install** (the plug-in isn't from the Adobe Marketplace, so it warns about that; continue).
3. If the Creative Cloud app refuses, install it from Terminal with the same installer:
    ```
    "/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent" --install ~/Downloads/OGraf-Premiere-<version>.ccx
    ```

### For many editors or computers

IT can add the `.ccx` to a Creative Cloud package in the Adobe Admin Console, on Windows and macOS. It then installs with the Adobe apps for every user, and editors install nothing themselves ([Adobe: enterprise distribution](https://developer.adobe.com/premiere-pro/uxp/plugins/distribution/enterprise-distribution)). On Windows, IT can also run `OGraf-Premiere-Setup-<version>.exe /VERYSILENT` in a logon script, or in Intune or SCCM set to install in the **user's** context. (Their default, SYSTEM, would install it for nobody, and the setup refuses to run as SYSTEM.)

## 5. Open the panel in Premiere

1. Start Premiere Pro and open a project.
2. *Window → UXP Plugins → OGraf*. If the menu item is ticked but no panel shows, look on your other display: the panel may open there as a floating window. Drag it by its tab into a panel group to dock it.

## 6. Graphics and where renders go

By default:

- graphics are read from `Documents/OGraf/Library` in the user's home folder;
- rendered graphics ("jobs") are saved in `Documents/OGraf/Jobs`.

**Add a graphics folder:** tray icon (macOS: menu bar icon) → *Graphics libraries → Add library folder…*, or *Add library folder…* in the editor's graphic picker. Choose a folder that contains OGraf graphics (folders with a `.ograf.json` file).

### Shared storage (NEXIS)

Skip this on a computer without NEXIS.

When several workstations should open the same projects, keep jobs and graphics on a shared workspace. The renderer installer doesn't ask for these paths, so create the file `config.json` for all users of the computer (needs admin rights):

- Windows: `C:\ProgramData\OGraf NLE\config.json`
- macOS: `/Library/Application Support/OGraf NLE/config.json`

with:

```json
{
  "roots": {
    "nexis": { "win32": "\\\\nexis\\OGrafJobs", "darwin": "/Volumes/OGrafJobs" },
    "nexis-graphics": { "win32": "\\\\nexis\\OGrafLibrary", "darwin": "/Volumes/OGrafLibrary" }
  },
  "jobsRoots": ["nexis", "local"],
  "libraryRoots": ["nexis-graphics"],
  "offlineCopies": ["nexis-graphics"]
}
```

- Replace the paths with your workspaces: `win32` is the Windows path, `darwin` the path where the workspace is mounted on a Mac. The same file works on both. In JSON, every `\` is written `\\`. (A plain string instead of `{ "win32": …, "darwin": … }` is used on every OS.)
- Keep the names `nexis` and `nexis-graphics` exactly. Media Composer computers use the same names, and projects store the names, not the paths, so a project opens on Windows and Mac computers alike.
- Each editor needs read and write access to the jobs workspace and read access to the graphics.
- The renderer reads the file on each request: no restart needed.

When NEXIS can't be reached (a laptop away from the network, an outage):

- new graphics are saved on the computer (`Documents/OGraf/Jobs`), and the OGraf editor shows *Saved on this computer*;
- when NEXIS is back, the renderer asks whether to move them there (or later: tray icon → *Move N graphics to nexis…*). Projects that use them keep working;
- a copy of the graphics library is kept on the computer, refreshed every 5 minutes while NEXIS can be reached.

### Disk space

Every render is a folder of PNG frames, and the renderer tidies up by itself every few hours. Old renders nothing has used for 7 days are deleted (the latest two of each graphic always stay, and so does anything an open Premiere project uses). **Graphics nothing has used for 30 days are archived:** their frames are deleted, and what is needed to render them again is kept. When you open a project that uses one, the panel notices within seconds and the renderer restores it into the same folder; the panel log says *Restoring … archived OGraf graphics*. If a clip still shows *Media Offline* afterwards, select it in the bin and use *File → Link Media* (the frames are back where they were), or close and reopen the project. The graphic's template must still be in a graphics library. `"archiveAfterDays"` in `config.json` changes the 30 days (`0` never archives). On NEXIS it is at least 7 days, whatever a computer's config says: every workstation archives there.

**Tray icon (macOS: menu bar icon) → Disk usage…** lists every graphic by size and last use, to archive, restore or delete chosen ones by hand. Deleting is for good: clips that use the graphic go offline.

To find it: the OGraf icon is a blue ring in the system tray, next to the clock. Windows often hides it: click the **^** arrow (*Show hidden icons*) and **right-click** the OGraf icon. Drag the icon onto the taskbar to keep it visible. (The OGraf icon on the taskbar itself, while the editor is open, only has Windows' own menu.) On macOS the OGraf icon is in the menu bar at the top of the screen.

![The OGraf tray menu, opened from the hidden icons next to the clock: New graphic…, Recent graphics, Import SPX Pack…, Open jobs folder, Disk usage…, Graphics libraries, Open config folder, Open log file, Service on port 47800, Quit OGraf renderer](images/ograf-tray-menu.png)

## 7. Check that it works

1. Open a sequence in a supported format: 1080i50, 1080p25/50, 2160p25/50, vertical 1080×1920 or square 1080×1080 (25 or 50 fps).
2. In the OGraf panel: if it says *Renderer: not running*, click **Start renderer**. The first time, Premiere asks whether the panel may open it: allow it.
3. Click *Add placeholder at playhead*. A placeholder clip appears on the timeline and an *OGraf graphic* item in the bin.
4. Select the placeholder. Pick a graphic, fill in the text, click **Render**. The placeholder is replaced by the graphic when it's rendered.
5. Select the graphic, change the text, click **Re-render**. The clip is replaced with the new version.
6. Trim the graphic shorter. After about 2 seconds the panel renders it again at the new length.

## 8. Using it

- **New graphic:** drag **OGraf graphic** from the bin onto the timeline (or *Add placeholder at playhead*), trim it to the length you want, select it, pick a graphic, fill in, **Render**.
- **Change a graphic:** select it, change the fields, **Re-render**. **Open editor** opens the full editor (preview, out and step markers).
- **Length:** trim it shorter, and it re-renders by itself. To make it longer, drag its end: each render has 10 s of spare transparent frames (*Settings → Room to drag longer*). For more, type a length in the panel and **Re-render**.
- **SPX rundowns:** *Import SPX Pack…* in the panel. Each rundown is listed with its items. Mark an In/Out (or park the playhead) and click **Place**. To remove a rundown you no longer need, open it and click **Remove rundown** at the end of its list, then again to confirm. It goes for everyone who uses the jobs folder (on NEXIS, every editor), but graphics already made from it keep working. Import the pack again to get it back.

Rendering happens in the background: you can carry on while graphics render.

## 9. Updating

1. **Renderer:** close Premiere.
    - Windows: run the new `OGrafRenderer-Windows-<version>.exe`. It installs over the old one.
    - macOS: quit OGraf Renderer (menu bar icon → *Quit*) and drag the new one to *Applications*, replacing the old.
2. **Panel:** like installing, once per editor under their own login (or IT through the Admin Console). Close Premiere, then run the new release's `OGraf-Premiere-Setup-<version>.exe` (Windows) or double-click its `.ccx` (macOS). It replaces the old version.

Graphics already on timelines keep working.

## 10. Uninstalling

1. **Panel**, as each editor under their own login:
    - Windows: *Settings → Apps → Installed apps* → **OGraf for Premiere Pro** → **Uninstall**.
    - macOS: in the Creative Cloud desktop app, open the plug-in list (*Manage plugins*), and next to **OGraf** choose **Uninstall**.
2. **Renderer**, once:
    - Windows: *Settings → Apps → Installed apps* → **OGraf Renderer** → **Uninstall**.
    - macOS: quit OGraf Renderer and move it from *Applications* to the Trash.
3. Users' settings and logs stay in `%APPDATA%\ograf-nle` (Windows) or `~/Library/Application Support/ograf-nle` (macOS); safe to delete.

**Careful:** `Documents/OGraf/Jobs` (or the NEXIS jobs workspace) holds the rendered graphics that projects use. Deleting it makes those graphics go offline.

## 11. Troubleshooting

| Problem | What to check |
|---|---|
| *Renderer: not running* and **Start renderer** does nothing | Start *OGraf Renderer* yourself (Windows: Start menu; macOS: *Applications*). If it isn't there, install it (section 3). |
| macOS: "Apple could not verify…" / "is damaged" | Allow the renderer once (section 3, macOS). |
| OGraf is missing from *Window → UXP Plugins* | The panel is installed per user: was it installed under another account (yours, or an admin's)? Logged in as the editor, check that OGraf is listed and turned on in the Creative Cloud app's plug-in list (*Manage plugins*); on Windows also that *Settings → Apps → Installed apps* lists **OGraf for Premiere Pro**. If not, install it as the editor (section 4) and restart Premiere. |
| The setup says Adobe's plug-in installer was not found | Install the Creative Cloud desktop app and Premiere Pro first. |
| Error 1002 from the Creative Cloud app | Windows: the `.ccx` was double-clicked by a user without admin rights. Use `OGraf-Premiere-Setup-<version>.exe` instead (section 4). macOS: use the Terminal command in section 4. |
| The panel opens but is nowhere to be seen | It may be floating on another display. |
| The graphic picker is empty | Add a graphics folder (section 6). Vertical and square sequences list only graphics made for that size. |
| The sequence format isn't supported | For example 29.97 fps or 720p. The panel's *Settings* can set the format graphics are rendered in. |
| The editor window doesn't appear | It may be behind Premiere or on another display. |

**Logs** (send these with a problem report):

- Renderer (tray or menu bar icon → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
- Panel: `PluginsStorage/PPRO/<version>/External/org.ograf-nle.premiere/LocalStorage` in Adobe's UXP folder: Windows `%APPDATA%\Adobe\UXP\`, macOS `~/Library/Application Support/Adobe/UXP/` (`Developer` instead of `External` when the panel is loaded with the UXP Developer Tool).
- *Premiere checks* in the panel tests every Premiere feature the panel uses on a scratch sequence. *Copy report* puts the result on the clipboard.
