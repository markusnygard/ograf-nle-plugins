<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Importing SPX Packs into DaVinci Resolve 21 (Windows, macOS, Linux)

For editors and superusers who want SPX rundowns in DaVinci Resolve. This guide covers everything, from download to the first title on the timeline. Suomeksi: [install-resolve.fi.md](install-resolve.fi.md).

**Video (YouTube):** [Importing SPX Packs into DaVinci Resolve](https://youtu.be/ZXUri6UvoIo). It shows release 1.3.3 or earlier, where the titles went to *Effects → Titles*; now they go to a Media Pool bin (section 6).

DaVinci Resolve 21 plays OGraf graphics itself, so it needs no plugin to show them. What it can't do is read an **SPX Pack** (`.spxpack`). This tool turns each graphic of an SPX rundown into a native Resolve title, with the rundown's texts already filled in. Nothing is rendered: the titles are live graphics you edit in Resolve's Inspector.

It has two parts:

| Part | What it does | Where it goes |
|---|---|---|
| OGraf Renderer | Reads the SPX Pack and writes the titles | Windows: `C:\Program Files\OGraf NLE\Renderer`. macOS: `/Applications/OGraf Renderer.app`. Linux: `/opt/OGraf Renderer` (installers, need admin rights) |
| Import script `OGraf_SPX_Import.py` | Adds **OGraf_SPX_Import** to Resolve's *Workspace → Scripts* menu | Resolve's scripts folder (no admin rights) |

## 1. Before you start

You need:

1. One of:
    - Windows 10 or 11, 64-bit.
    - macOS on Apple silicon or Intel. *Not yet tried on a real Mac.*
    - Linux: Ubuntu 22.04 or later (or Debian 12), 64-bit Intel/AMD, with a desktop. Resolve is the only supported editor that runs on Linux: Media Composer and Premiere Pro are Windows and macOS only.
2. DaVinci Resolve Studio 21 (tested with Studio 21 on Windows).
3. Admin rights (Linux: `sudo`), to install the renderer.
4. An SPX Pack (`.spxpack`) to import.

Python, Node.js and Git are not needed: Resolve's own Python runs the script.

## 2. Download

On the [ograf-nle-plugins Releases page](https://github.com/markusnygard/ograf-nle-plugins/releases), open the newest release and download two files under *Assets*:

- The renderer (it must be from the same release as the script, or newer):
    - Windows: `OGrafRenderer-Windows-<version>.exe`
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` (Apple silicon: M1 and later) or `OGrafRenderer-macOS-Intel-<version>.dmg` (Intel)
    - Linux: `OGrafRenderer-Linux-<version>.deb`
- `OGraf_SPX_Import.py`

## 3. Install the renderer

You don't need to start the renderer yourself after installing it: the script starts it when needed.

### Windows

If **OGraf NLE for Media Composer** of the same version or newer is installed on this computer, skip this: it contains the renderer.

1. Run `OGrafRenderer-Windows-<version>.exe`.
    - Windows asks whether to allow an app from an **unknown publisher** (the installer isn't signed): click **Yes**.
    - If Windows SmartScreen blocks it first: click **More info → Run anyway**.
2. Click through the installer and **Finish**.

### macOS

1. Open the `.dmg` and drag **OGraf Renderer** to **Applications**.
2. The app isn't signed with an Apple Developer ID, so macOS blocks it the first time ("Apple could not verify…"). Open it once by hand to allow it:
    - Double-click **OGraf Renderer** in *Applications*, click **Done** in the warning.
    - Open *System Settings → Privacy & Security*, scroll down to *"OGraf Renderer" was blocked…* and click **Open Anyway**, then confirm.
    - Or, in Terminal: `xattr -dr com.apple.quarantine "/Applications/OGraf Renderer.app"`
3. The renderer runs in the menu bar (an OGraf ring icon), not in the Dock.

### Linux (Ubuntu)

In a terminal:

```
sudo apt install ~/Downloads/OGrafRenderer-Linux-<version>.deb
```

`apt` also installs the libraries the renderer needs. The renderer goes to `/opt/OGraf Renderer`, with the command `ograf-renderer` and an *OGraf Renderer* entry in the applications menu. It shows a tray icon on desktops that have one (Ubuntu's default desktop does).

## 4. Install the script

1. Copy the downloaded `OGraf_SPX_Import.py` to Resolve's scripts folder, as below. Keep its name: Resolve shows it in the menu as *OGraf_SPX_Import*.
2. Restart Resolve if it was running.

The script is installed per user. Repeat this step for every user who imports SPX Packs.

### Windows

1. Press Win+R, paste this and press Enter:
    ```
    %APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility
    ```
    If Windows says the folder doesn't exist, open `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion` instead and create the folders `Scripts`, then `Utility` inside it.
2. Copy `OGraf_SPX_Import.py` into that folder.

### macOS

In Terminal:

```
mkdir -p ~/"Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility"
cp ~/Downloads/OGraf_SPX_Import.py ~/"Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility/"
```

### Linux (Ubuntu)

In a terminal:

```
mkdir -p ~/.local/share/DaVinciResolve/Fusion/Scripts/Utility
cp ~/Downloads/OGraf_SPX_Import.py ~/.local/share/DaVinciResolve/Fusion/Scripts/Utility/
```

Or with the Files app (the folder is hidden because `.local` starts with a dot):

1. In **Files**, press **Ctrl+L**, type `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility` and press Enter. If it says the folder doesn't exist, run the `mkdir` line above first.
2. Open a second window with **Ctrl+N**, go to **Downloads** and drag `OGraf_SPX_Import.py` into the first window.

To install it for every user of the machine, use `/opt/resolve/Fusion/Scripts/Utility` instead (needs `sudo`).

## 5. Import an SPX Pack

1. In Resolve, open the project and the timeline the graphics are for. The titles go into this project. The timeline's size decides which graphics fit: 1920×1080, 3840×2160, vertical 1080×1920 or square 1080×1080.
2. Choose **Workspace → Scripts → OGraf_SPX_Import**.
3. The first time, the renderer starts (a few seconds; an OGraf icon appears in the system tray, or on macOS in the menu bar).
4. A file dialog opens in front of Resolve (if it doesn't, look in the taskbar; macOS: the Dock or Cmd+Tab). Pick the `.spxpack` file.
5. A report window lists what was imported, per rundown, and which graphics weren't imported and why. Click **OK**.

## 6. Use the titles

1. In the **Media Pool**, open the new bin named after the rundown. It has one title per graphic, numbered in rundown order (`01 …`, `02 …`). Sort the bin by name to see them in that order.
2. Drag a title from the bin onto the timeline. Its texts are already filled in. Change them in the **Inspector**: the change applies to that clip only, not to the title in the bin or to other clips.
3. Titles are 20 seconds long when you add them. Trim them shorter or longer on the timeline.

The bin belongs to this project. To use the rundown in another project, import the SPX Pack there too.

### Only import packs you trust

A graphic is a small program, and Resolve runs it with few restrictions: it may be able to read files on your computer. Import SPX Packs only from people you trust. In a shared jobs folder, everyone who can write there can also change the imported titles.

### Where the files are

The bin and the timelines only point to the titles' files. **If the files are deleted or moved, the titles turn black.** They are in the jobs folder, under `resolve-titles`, in a folder of its own for every import. The graphic's whole folder is copied there, so don't keep private files in a graphic's folder:

```
<jobs folder>/resolve-titles/<rundown>/<date and time>/
```

The jobs folder is the one set in OGraf Renderer. If it's on shared storage, other computers that see it under the same path can open the project with its titles. If it's on this computer, the titles only work here.

### What isn't imported

The report says why for each one:

| Reason | What it means |
|---|---|
| Made for live playout only (realtime) | The SPX template only works in live playout. Resolve can play only graphics that support non-realtime rendering. Ask the template's maker for a non-realtime version. |
| Not made for this timeline's size | For example a landscape graphic on a vertical timeline. Import again from a timeline of the right size. |
| No graphic | The rundown item has no template. |

### Importing again

Import the same pack again after it has changed: you get a new bin, `<rundown> (2)`. The earlier bin and the titles already on timelines stay as they are. When you no longer need the old bin, delete it in the Media Pool; its files stay on disk.

### Removing titles

1. Delete the titles, or the whole bin, in the Media Pool.
2. The files can be deleted from `resolve-titles` in the jobs folder once **no project** uses that import. They are small (usually a few MB per import), so when in doubt, keep them.

Removing the rundown in OGraf Renderer doesn't delete these files.

### Titles from releases up to 1.3.3

Those releases put the titles in *Effects → Titles*, as **OGraf SPX - \<project\> \<rundown\>**. They keep working, and the new import doesn't touch them. They show in every project. To remove one:

1. Check that no timeline uses the title: without its folder it stops rendering.
2. Quit Resolve.
3. Delete the `OGraf SPX - …` folder from Resolve's titles folder:
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles`

Release 1.3.1 kept its files in an `OGraf SPX Titles` folder next to Resolve's `Fusion` folder instead (Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\OGraf SPX Titles`). Delete a project's folder there once no timeline uses its titles.

## 7. Updating

1. Install the new renderer over the old one: on Windows run the new `OGrafRenderer-Windows-<version>.exe`; on macOS quit OGraf Renderer (menu bar icon → *Quit*) and drag the new one to *Applications*, replacing the old; on Linux `sudo apt install ./OGrafRenderer-Linux-<version>.deb`.
2. Copy the release's `OGraf_SPX_Import.py` over the old one (section 4): the script and the renderer must be from the same release. If you still have `OGraf SPX Import.py` from release 1.2.1 or earlier, delete it: otherwise the menu lists the import twice.

## 8. Uninstalling

1. Delete `OGraf_SPX_Import.py` from Resolve's scripts folder (section 4):
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility`, or `/opt/resolve/Fusion/Scripts/Utility` if installed for all users
2. Remove the renderer:
    - Windows: *Settings → Apps → Installed apps* → **OGraf Renderer** → **Uninstall**. (Not if Media Composer uses it: then the renderer is part of **OGraf NLE for Media Composer**.)
    - macOS: quit OGraf Renderer and move it from *Applications* to the Trash. (Not if Premiere Pro's OGraf panel uses it.)
    - Linux: `sudo apt remove ograf-renderer`
3. The imported titles are kept, in `resolve-titles` in the jobs folder. Keep them while projects use them (section 6, *Removing titles*).

## 9. Troubleshooting

| Problem | What to check |
|---|---|
| *OGraf_SPX_Import* is missing from *Workspace → Scripts* | The file is in the `Utility` folder (section 4), ends in `.py`, and Resolve was restarted. |
| "The OGraf renderer is not running, and it isn't installed at …" | Install the renderer (section 3). |
| "This OGraf renderer is too old for this script" | Install the renderer from the same release as the script (section 3). |
| "This OGraf_SPX_Import.py is older than the OGraf renderer" | Install the script from the same release as the renderer (section 4). |
| "The OGraf renderer did not start within 40 seconds" | Start *OGraf Renderer* yourself (Windows: Start menu; macOS: *Applications*; Linux: applications menu or `ograf-renderer` in a terminal), then run the import again. On Linux, running `ograf-renderer` in a terminal also shows why it doesn't start. |
| macOS: "Apple could not verify…" / "is damaged" | Allow the app once (section 3, macOS). |
| Nothing happens after choosing the menu item | The file dialog is behind Resolve: look in the taskbar (macOS: the Dock). |
| The titles aren't in *Effects → Titles* | They're in the **Media Pool**, in a bin named after the rundown. |
| A title is black | Its files are missing or not reachable: check that the jobs folder's drive is connected (section 6, *Where the files are*). |
| Every graphic says *Not made for this timeline's size* | Open a timeline of the size the graphics are made for, then import again. |

**Logs** (send these with a problem report):

- The import: **Workspace → Console** in Resolve shows the script's messages.
- Renderer (tray icon → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
    - Linux: `~/.config/ograf-nle/electron-data/ograf-renderer.log`
