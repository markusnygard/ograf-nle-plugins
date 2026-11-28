; SPDX-FileCopyrightText: 2026 Yle
; SPDX-License-Identifier: Apache-2.0
;
; Installer for the OGraf renderer alone (packaged Electron app, no NLE plugin): the editor,
; standalone export and the local service that NLE plugins use. Built by
; installer/build-renderer.ps1 with Inno Setup 6, always with Electron's codec-free FFmpeg.
; Silent install: OGrafRenderer-Windows-x.y.z.exe /VERYSILENT
;
; Installs where NLE plugins look for the renderer: C:\Program Files\OGraf NLE\Renderer, and
; HKLM\SOFTWARE\OGraf NLE\RendererExe. Same AppId as the "OGraf NLE for Media Composer"
; installer (renderer plus Avid effect), so that installer updates this one in place. This one
; refuses to install over it, as it already contains the renderer.

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef RendererDir
  #define RendererDir "..\..\apps\renderer\dist\win-unpacked-codecfree"
#endif

[Setup]
AppId={{DE4BFF12-D656-49B4-9B40-F7FC2EB4E08A}
AppName=OGraf Renderer
AppVersion={#AppVersion}
AppPublisher=Yle
AppComments=Renders OGraf broadcast graphics to transparent PNG sequences
DefaultDirName={autopf}\OGraf NLE
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\public-dist\installer
OutputBaseFilename=OGrafRenderer-Windows-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=OGraf Renderer
UninstallDisplayIcon={app}\Renderer\OGrafRenderer.exe
CloseApplications=yes
RestartApplications=no
SetupLogging=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "fi"; MessagesFile: "compiler:Languages\Finnish.isl"

[CustomMessages]
en.HasMC=OGraf NLE for Media Composer is installed on this computer, and it already contains the OGraf Renderer.%n%nUpdate it with the Media Composer installer instead.
fi.HasMC=Tälle tietokoneelle on asennettu OGraf NLE for Media Composer, joka sisältää jo OGraf Rendererin.%n%nPäivitä se Media Composerin asennusohjelmalla.
en.RendererRunning=OGraf Renderer is running. Setup closes it to continue.%n%nFinish or close any graphics open in the OGraf editor first (let Save & Render complete), then click OK.
fi.RendererRunning=OGraf Renderer on käynnissä. Asennusohjelma sulkee sen jatkaakseen.%n%nViimeistele tai sulje ensin OGraf-editorissa avoinna olevat grafiikat (anna Save & Render -toiminnon valmistua) ja napsauta sitten OK.
en.RendererRunningUninstall=OGraf Renderer is running. It is closed before it's removed.%n%nFinish or close any graphics open in the OGraf editor first (let Save & Render complete), then click OK.
fi.RendererRunningUninstall=OGraf Renderer on käynnissä. Se suljetaan ennen poistamista.%n%nViimeistele tai sulje ensin OGraf-editorissa avoinna olevat grafiikat (anna Save & Render -toiminnon valmistua) ja napsauta sitten OK.
en.RendererShortcut=OGraf Renderer
fi.RendererShortcut=OGraf Renderer
en.StartRenderer=Start OGraf Renderer
fi.StartRenderer=Käynnistä OGraf Renderer

[Files]
Source: "{#RendererDir}\*"; DestDir: "{app}\Renderer"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\NOTICE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\THIRD-PARTY.md"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
; NLE plugins find the renderer here.
Root: HKLM; Subkey: "SOFTWARE\OGraf NLE"; ValueType: string; ValueName: "RendererExe"; ValueData: "{app}\Renderer\OGrafRenderer.exe"; Flags: uninsdeletekey
Root: HKLM; Subkey: "SOFTWARE\OGraf NLE"; ValueType: string; ValueName: "Version"; ValueData: "{#AppVersion}"
Root: HKLM; Subkey: "SOFTWARE\OGraf NLE"; ValueType: string; ValueName: "Edition"; ValueData: "renderer"

[Icons]
Name: "{autoprograms}\{cm:RendererShortcut}"; Filename: "{app}\Renderer\OGrafRenderer.exe"

[Run]
Filename: "{app}\Renderer\OGrafRenderer.exe"; Description: "{cm:StartRenderer}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[UninstallRun]
; Stop every running renderer first, as StopRenderer does for setup (see [Code]). The user was
; warned in InitializeUninstall.
Filename: "{sys}\taskkill.exe"; Parameters: "/F /T /IM OGrafRenderer.exe"; Flags: runhidden waituntilterminated; RunOnceId: "StopRenderer"

[Code]
// A Media Composer install already has the renderer. Installing this over it would rename the
// shared uninstall entry and hide the effect behind it. Edition is "yle" or "partner" there;
// older installers wrote no Edition, so the installed effect counts too.
function HasMediaComposerInstall: Boolean;
var
  Edition: String;
begin
  if RegQueryStringValue(HKLM, 'SOFTWARE\OGraf NLE', 'Edition', Edition) then
    Result := Edition <> 'renderer'
  else
    Result := FileExists(ExpandConstant('{commonpf64}\Avid\AVX2_Plug-Ins\OGrafNLE.avx'));
end;

// Every running renderer (the tray app, any user's). Windows' Restart Manager can't close the
// tray app, so an update would stop with "unable to close"; its files can't be replaced or removed
// while it runs. A render in progress stays a .partial folder, which NLEs never read.
procedure StopRenderer;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM OGrafRenderer.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRenderer;
  Result := '';
end;

function IsProcessRunning(const Name: String): Boolean;
var
  Locator, Service, Found: Variant;
begin
  Result := False;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Found := Service.ExecQuery('SELECT ProcessId FROM Win32_Process WHERE Name = ''' + Name + '''');
    Result := Found.Count > 0;
  except
    Result := False;
  end;
end;

// Before StopRenderer closes a running renderer, give the user a chance to finish what's open in
// the editor (it closes without saving). Never asks in silent mode: deployments must not wait.
function RendererMayClose(const Msg: String; Silent: Boolean): Boolean;
begin
  Result := True;
  if not Silent and IsProcessRunning('OGrafRenderer.exe') then
    Result := MsgBox(CustomMessage(Msg), mbConfirmation, MB_OKCANCEL) = IDOK;
end;

function InitializeSetup: Boolean;
begin
  Result := True;
  if HasMediaComposerInstall then
  begin
    SuppressibleMsgBox(CustomMessage('HasMC'), mbInformation, MB_OK, IDOK);
    Result := False;
  end;
end;

// Install on the Ready page. Cancel stays on the page, so the user can save and click Install again.
function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpReady then
    Result := RendererMayClose('RendererRunning', WizardSilent);
end;

function InitializeUninstall: Boolean;
begin
  Result := RendererMayClose('RendererRunningUninstall', UninstallSilent);
end;
