; SPDX-FileCopyrightText: 2026 Yle
; SPDX-License-Identifier: Apache-2.0
;
; Per-user setup for the OGraf panel for Premiere Pro: one file the editor double-clicks, without
; admin rights. Built by installer/build-premiere.ps1 with Inno Setup 6.
;
; It contains OGraf-Premiere-<version>.ccx and installs it with Adobe's
; UnifiedPluginInstallerAgent (UPIA), into the Windows user's own profile. Not by double-clicking
; the .ccx: Creative Cloud then asks for admin rights and fails without them (error 1002,
; ERR_PERMISSION_ISSUE). Not through PowerShell either: a script can be blocked by the execution
; policy. UPIA exits 0 even when the install fails, so the result is checked with /list all.
;
; Uninstalling (Settings > Apps) removes the panel with UPIA /remove.
; Silent install, in the user's context (not SYSTEM): OGraf-Premiere-Setup-x.y.z.exe /VERYSILENT

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef CcxFile
  #define CcxFile "..\..\public-dist\premiere\OGraf-Premiere-" + AppVersion + ".ccx"
#endif
#define CcxName "OGraf-Premiere-" + AppVersion + ".ccx"
#define Upia "{commoncf64}\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe"

[Setup]
AppId={{08B88D81-16B6-4F7E-9120-29D316CE46BA}
AppName=OGraf for Premiere Pro
AppVersion={#AppVersion}
AppPublisher=Yle
AppComments=OGraf panel for Premiere Pro (needs the OGraf Renderer)
DefaultDirName={autopf}\OGraf NLE\Premiere
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\public-dist\installer
OutputBaseFilename=OGraf-Premiere-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=OGraf for Premiere Pro
SetupLogging=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "fi"; MessagesFile: "compiler:Languages\Finnish.isl"

[CustomMessages]
en.NoUpia=Adobe's plug-in installer was not found on this computer.%n%nInstall the Creative Cloud desktop app and Premiere Pro first, then run this setup again.
fi.NoUpia=Adoben laajennusten asennusohjelmaa ei löytynyt tältä tietokoneelta.%n%nAsenna ensin Creative Cloud -työpöytäsovellus ja Premiere Pro ja aja tämä asennus sitten uudelleen.
en.IsSystem=This setup installs the panel for the Windows user who runs it. It is running as SYSTEM, so no editor would see the panel.%n%nRun it in the editor's own session.
fi.IsSystem=Tämä asennus asentaa paneelin sen ajavalle Windows-käyttäjälle. Se on käynnissä SYSTEM-tilillä, jolloin yksikään editoija ei näkisi paneelia.%n%nAja se editoijan omassa istunnossa.
en.InstallFailed=Premiere Pro doesn't list the OGraf panel %1 after the install.%n%nAdobe's installer said:%n%2
fi.InstallFailed=Premiere Pro ei näytä OGraf-paneelia %1 asennuksen jälkeen.%n%nAdoben asennusohjelma vastasi:%n%2
en.Done=The OGraf panel is installed for %1.%n%nStart (or restart) Premiere Pro and open Window > UXP Plugins > OGraf.%n%nThe panel also needs the OGraf Renderer, installed once per computer.
fi.Done=OGraf-paneeli on asennettu käyttäjälle %1.%n%nKäynnistä Premiere Pro (tai käynnistä se uudelleen) ja avaa Window > UXP Plugins > OGraf.%n%nPaneeli tarvitsee myös OGraf Rendererin, joka asennetaan kerran tietokonetta kohden.

[InstallDelete]
; An update leaves only its own .ccx.
Type: files; Name: "{app}\OGraf-Premiere-*.ccx"

[Files]
; The .ccx stays next to the uninstaller, so IT can reinstall it from there.
Source: "{#CcxFile}"; DestDir: "{app}"; DestName: "{#CcxName}"; Flags: ignoreversion
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\NOTICE"; DestDir: "{app}"; Flags: ignoreversion

[UninstallRun]
Filename: "{#Upia}"; Parameters: "/remove OGraf"; Flags: runhidden waituntilterminated skipifdoesntexist; RunOnceId: "RemovePanel"

[Code]
function UpiaExe: String;
begin
  Result := ExpandConstant('{#Upia}');
end;

// Runs UPIA with its output in a file (it writes plain ASCII) and returns that output.
function RunUpia(const Params: String): String;
var
  OutFile: String;
  Code: Integer;
  Text: AnsiString;
begin
  Result := '';
  OutFile := ExpandConstant('{tmp}\upia-out.txt');
  DeleteFile(OutFile);
  if Exec(ExpandConstant('{cmd}'), '/C ""' + UpiaExe + '" ' + Params + ' > "' + OutFile + '" 2>&1"',
          '', SW_HIDE, ewWaitUntilTerminated, Code) then
    if LoadStringFromFile(OutFile, Text) then
      Result := String(Text);
  Log('UPIA ' + Params + ':' + #13#10 + Result);
end;

// The OGraf version Premiere Pro lists for this user, or '' if none. /list all prints one block
// per product ("1 extension installed for Premiere Pro (ver 27.0.0)", a header, then rows of
// status, name, version).
function InstalledVersion: String;
var
  Lines: TArrayOfString;
  I, P: Integer;
  Line, Status, Name: String;
  InPremiere: Boolean;
begin
  Result := '';
  InPremiere := False;
  Lines := [];
  if not LoadStringsFromFile(ExpandConstant('{tmp}\upia-out.txt'), Lines) then Exit;
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    Line := Trim(Lines[I]);
    if Pos(' installed for ', Line) > 0 then
    begin
      InPremiere := Pos(' installed for Premiere Pro', Line) > 0;
      Continue;
    end;
    if not InPremiere then Continue;
    // Status, then name, then version, separated by spaces.
    P := Pos(' ', Line);
    if P = 0 then Continue;
    Status := Copy(Line, 1, P - 1);
    Line := Trim(Copy(Line, P + 1, MaxInt));
    P := Pos(' ', Line);
    if P = 0 then Continue;
    Name := Copy(Line, 1, P - 1);
    if Name = 'OGraf' then
    begin
      Result := Trim(Copy(Line, P + 1, MaxInt));
      Log('Premiere Pro lists OGraf ' + Result + ' (' + Status + ')');
      Exit;
    end;
  end;
end;

function InitializeSetup: Boolean;
begin
  Result := False;
  if CompareText(GetUserNameString, 'SYSTEM') = 0 then
    SuppressibleMsgBox(CustomMessage('IsSystem'), mbError, MB_OK, IDOK)
  else if not FileExists(UpiaExe) then
    SuppressibleMsgBox(CustomMessage('NoUpia'), mbError, MB_OK, IDOK)
  else
    Result := True;
end;

// Install the panel before any files are copied, from the copy Setup extracts to {tmp}. If it
// fails, Setup stops with Adobe's message and leaves nothing behind.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Output: String;
begin
  Result := '';
  ExtractTemporaryFile('{#CcxName}');
  Output := RunUpia('/install "' + ExpandConstant('{tmp}\{#CcxName}') + '"');
  RunUpia('/list all');
  if InstalledVersion <> '{#AppVersion}' then
    Result := FmtMessage(CustomMessage('InstallFailed'), ['{#AppVersion}', Trim(Output)]);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpFinished then
    WizardForm.FinishedLabel.Caption := FmtMessage(CustomMessage('Done'), [GetUserNameString]);
end;
