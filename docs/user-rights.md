<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# User rights: what needs an administrator

Status: 2026-11-16, Windows. Applies to the Media Composer effect, the Premiere Pro panel and the OGraf renderer.

**In short:** using OGraf in Media Composer and Premiere needs no admin rights. Installing the plug-ins does, once per machine, so IT deploys them.

| Part | Install | Use |
|---|---|---|
| Media Composer effect (`OGrafNLE.avx`) | **Admin.** The Media Composer installer, once per machine. | No admin. |
| Premiere Pro panel | **No admin**: `OGraf-Premiere-Setup-<version>.exe`, per Windows user. IT can also deploy it with Creative Cloud. | No admin. |
| OGraf renderer | **Admin**, once per computer: `OGrafRenderer-Windows-<version>.exe`, or on Media Composer computers the Media Composer installer. | No admin. |

## Media Composer effect (waiting for approval from Avid)

**Install: admin.** Media Composer loads AVX plug-ins from `C:\Program Files\Avid\AVX2_Plug-Ins`. Normal users can only read and run files there, not write them. As far as we know, Media Composer has no per-user plug-in folder. The installer (`OGrafNLE-MediaComposer-Yle-Setup-<version>.exe`, or `…-Partner-Setup-…` for partners) installs the effect and the renderer, once per workstation and again for each update; it waits until Media Composer is closed. See [install-mediacomposer.md](install-mediacomposer.md).

**Use: no admin.** While Media Composer runs, the effect:

- reads and writes only in the user's own folders: `%APPDATA%\ograf-nle` (config, log) and the jobs folder (by default `Documents\OGraf\Jobs`, or a NEXIS workspace, or a folder on the computer chosen in the installer, which gives all users modify rights to it);
- talks to the renderer on the same machine (`127.0.0.1:47800`), which opens no firewall port;
- starts the renderer as the same user when it isn't running.

**Tested:** the effect's smoke test (renderer connection, config, job folders, frame decoding) passed with the admin group switched off (`runas /trustlevel:0x20000`).

## Premiere Pro panel

**Developers: admin.** During development the panel is loaded with Adobe's UXP Developer Tool. Its *developer mode* needs admin rights: it writes `%CommonProgramFiles%\Adobe\UXP\Developer\settings.json` ([Adobe: developer tools](https://developer.adobe.com/premiere-pro/uxp/introduction/essentials/dev-tools)). That is fine for developers, not for editors.

**For editors: a `.ccx` package.** Adobe offers three ways to install it ([Adobe: install a UXP plugin](https://developer.adobe.com/premiere-pro/uxp/plugins/distribution/install)):

1. Double-click the `.ccx`. The Creative Cloud app installs it, after a warning because the plug-in isn't from Adobe's Marketplace.
2. Command line: `UnifiedPluginInstallerAgent.exe /install <file>.ccx`.
3. In companies: IT adds the `.ccx` to a Creative Cloud package in the Adobe Admin Console, and it installs with the Adobe apps ([Adobe: enterprise distribution](https://developer.adobe.com/premiere-pro/uxp/plugins/distribution/enterprise-distribution)). Editors install nothing themselves.

**Tested 2026-11-27, as a normal domain user (not in Administrators):**

- Option 1 **fails**: the Creative Cloud app asks Windows for admin rights before it installs, and without them shows error 1002 (`ERR_PERMISSION_ISSUE`, log: `AdminPrivilegeFailed`).
- Option 2 works: it installs per user (`%APPDATA%\Adobe\UXP\Plugins\External\org.ograf-nle.premiere_<version>`) without admin rights or developer mode.

So editors install with `OGraf-Premiere-Setup-<version>.exe`, a per-user setup (Inno Setup, `PrivilegesRequired=lowest`) that runs option 2 and checks the result. It shows in *Installed apps* as *OGraf for Premiere Pro*, and uninstalling it removes the panel. Install, update and uninstall were tested.

**Background:** Adobe only says admin "may be required", depending on the permissions the plug-in asks for. Ours asks for full file system access (to read the renderer's `service.json` and the rendered frames) and network access (the renderer on `127.0.0.1`).

**Use: no admin.**

## OGraf renderer

**Install: admin**, once per computer, because it goes to `C:\Program Files\OGraf NLE\Renderer`: `OGrafRenderer-Windows-<version>.exe`, or on Media Composer computers the Media Composer installer.

**Use: no admin.** The renderer writes to `%APPDATA%\ograf-nle` and the user's Documents, and listens only on `127.0.0.1:47800`.

## Shared storage (NEXIS)

Each user needs read and write access to the jobs workspace (for example `\\nexis\OGrafJobs`) and read access to the graphics library. Those are normal share rights, not admin rights.

## Still to check on a real non-admin account

The tests so far ran on a developer machine as an administrator, apart from the smoke test above.

- [x] Double-click install of the panel's `.ccx`: fails without admin (error 1002), hence the per-user setup.
- [ ] The Media Composer effect starting the renderer itself (in the test above, the renderer was already running).
- [ ] Jobs and library on NEXIS with the user's own share rights.
- [ ] The Media Composer installer run by an admin, then Media Composer used by a normal user (the effect starting the installed renderer).
