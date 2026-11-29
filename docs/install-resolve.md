<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Importing SPX Packs into DaVinci Resolve 21 (Windows, macOS, Linux)

For editors and superusers who want SPX rundowns in DaVinci Resolve. This guide covers everything, from download to the first title on the timeline. Suomeksi: [install-resolve.fi.md](install-resolve.fi.md).

**Video (YouTube):** [Importing SPX Packs into DaVinci Resolve](https://youtu.be/ZXUri6UvoIo)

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

- The renderer (version 1.2.1 or later for macOS and Linux, 1.1.0 or later for Windows):
    - Windows: `OGrafRenderer-Windows-<version>.exe`
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<version>.dmg` (Apple silicon: M1 and later) or `OGrafRenderer-macOS-Intel-<version>.dmg` (Intel)
    - Linux: `OGrafRenderer-Linux-<version>.deb`
- `OGraf_SPX_Import.py`

## 3. Install the renderer

You don't need to start the renderer yourself after installing it: the script starts it when needed.

### Windows

If **OGraf NLE for Media Composer** 1.1.0 or later is installed on this computer, skip this: it contains the renderer.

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

1. In Resolve, open the project and the timeline the graphics are for. The timeline's size decides which graphics fit: 1920×1080, 3840×2160, vertical 1080×1920 or square 1080×1080.
2. Choose **Workspace → Scripts → OGraf_SPX_Import**.
3. The first time, the renderer starts (a few seconds; an OGraf icon appears in the system tray, or on macOS in the menu bar).
4. A file dialog opens. **It may open behind Resolve**: if nothing appears, look in the taskbar (macOS: the Dock or Cmd+Tab). Pick the `.spxpack` file.
5. A report window lists what was imported, per rundown, and which graphics weren't imported and why. Click **OK**.

## 6. Use the titles

1. In the **Media Pool**, open the timeline **OGraf SPX - \<project\> \<rundown\>**. Each rundown gets its own timeline in the project you imported into, with the same size as the timeline that was open. The items are in rundown order (`01 …`, `02 …`). Your own timeline stays open.
2. Copy a title from there to your edit. Its texts are already filled in. Change them in the **Inspector**.
3. Titles are 20 seconds long. Trim them shorter on the timeline. They can't be made longer than 20 s.

The titles belong to that project only: they don't appear under *Effects → Titles*, so other projects don't see them. Their files are kept in a folder Resolve doesn't list (section 8).

If a rundown couldn't be put on a timeline, the report says why, and its titles are under **Effects → Titles → OGraf SPX - …** instead, as in release 1.3.0 and earlier. If that category is missing, restart Resolve.

### What isn't imported

The report says why for each one:

| Reason | What it means |
|---|---|
| Made for live playout only (realtime) | The SPX template only works in live playout. Resolve can play only graphics that support non-realtime rendering. Ask the template's maker for a non-realtime version. |
| Not made for this timeline's size | For example a landscape graphic on a vertical timeline. Import again from a timeline of the right size. |
| No graphic | The rundown item has no template. |

### Importing again

Import the same pack again after it has changed: you get a new timeline, **OGraf SPX - … 2**. Titles you already used from the earlier timeline keep working; delete that timeline if you no longer need it.

### Removing titles from Effects → Titles

Resolve has no way to remove a title in Resolve itself: right-clicking a title in the Effects library only offers *Add to Favorites*. Resolve lists every title in its titles folders on disk, in every project. To remove a title, delete its folder there. This covers OGraf graphics installed by hand and titles imported with release 1.3.0 or earlier (`OGraf SPX - …` folders).

1. Check that no timeline uses the title. A title on a timeline only points to the folder: if the folder is gone, the title stops rendering.
2. Quit Resolve.
3. Open the folder where the title is. It's one of these:

    | | For all users (needs admin rights) | Just you |
    |---|---|---|
    | Windows | `C:\Program Files\Blackmagic Design\DaVinci Resolve\Fusion\Templates\Edit\Titles`<br>`C:\ProgramData\Blackmagic Design\DaVinci Resolve\Fusion\Templates\Edit\Titles` | `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles` |
    | macOS | `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles` | `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles` |
    | Linux | `/opt/resolve/Fusion/Templates/Edit/Titles` | `~/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles` |

4. Delete the title's folder, for example `Breaking-News`. In the folders for all users, Windows asks for admin rights (macOS and Linux: your password).
5. Start Resolve. The title is gone from *Effects → Titles*.

## 7. Updating

1. Install the new renderer over the old one: on Windows run the new `OGrafRenderer-Windows-<version>.exe`; on macOS quit OGraf Renderer (menu bar icon → *Quit*) and drag the new one to *Applications*, replacing the old; on Linux `sudo apt install ./OGrafRenderer-Linux-<version>.deb`.
2. If the release has a new `OGraf_SPX_Import.py`, copy it over the old one (section 4). If you still have `OGraf SPX Import.py` from release 1.2.1 or earlier, delete it: otherwise the menu lists the import twice.

## 8. Uninstalling

1. Delete `OGraf_SPX_Import.py` from Resolve's scripts folder (section 4):
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility`, or `/opt/resolve/Fusion/Scripts/Utility` if installed for all users
2. Remove the renderer:
    - Windows: *Settings → Apps → Installed apps* → **OGraf Renderer** → **Uninstall**. (Not if Media Composer uses it: then the renderer is part of **OGraf NLE for Media Composer**.)
    - macOS: quit OGraf Renderer and move it from *Applications* to the Trash. (Not if Premiere Pro's OGraf panel uses it.)
    - Linux: `sudo apt remove ograf-renderer`
3. The imported titles' files are kept, in `OGraf SPX Titles\<Resolve project>\<timeline>`. Keep them while projects use those titles; a project's folder can go when the project is deleted:
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\OGraf SPX Titles`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/OGraf SPX Titles`
    - Linux: `~/.local/share/DaVinciResolve/OGraf SPX Titles`

    Titles imported with release 1.3.0 or earlier are `OGraf SPX - …` folders in Resolve's titles folder (`…\Fusion\Templates\Edit\Titles`). They show up under *Effects → Titles* in every project. Delete those folders once no project uses them (section 6, *Removing titles from Effects → Titles*).

## 9. Troubleshooting

| Problem | What to check |
|---|---|
| *OGraf_SPX_Import* is missing from *Workspace → Scripts* | The file is in the `Utility` folder (section 4), ends in `.py`, and Resolve was restarted. |
| "The OGraf renderer is not running, and it isn't installed at …" | Install the renderer (section 3). |
| "This OGraf renderer is too old for Resolve titles" | Install renderer 1.1.0 or later. |
| "The OGraf renderer did not start within 40 seconds" | Start *OGraf Renderer* yourself (Windows: Start menu; macOS: *Applications*; Linux: applications menu or `ograf-renderer` in a terminal), then run the import again. On Linux, running `ograf-renderer` in a terminal also shows why it doesn't start. |
| macOS: "Apple could not verify…" / "is damaged" | Allow the app once (section 3, macOS). |
| Nothing happens after choosing the menu item | The file dialog is behind Resolve: look in the taskbar (macOS: the Dock). |
| The report says *could not put them on a timeline* | The titles are under *Effects → Titles* instead: restart Resolve, then import again to get them on a timeline. |
| The titles don't appear in *Effects → Titles* | They are on a timeline in the Media Pool (section 6). Titles that couldn't go on a timeline: restart Resolve. |
| Every graphic says *Not made for this timeline's size* | Open a timeline of the size the graphics are made for, then import again. |

**Logs** (send these with a problem report):

- The import: **Workspace → Console** in Resolve shows the script's messages.
- Renderer (tray icon → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
    - Linux: `~/.config/ograf-nle/electron-data/ograf-renderer.log`
