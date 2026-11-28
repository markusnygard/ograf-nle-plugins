# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0

<#
.SYNOPSIS
  Build the renderer-only installer: OGrafRenderer-Windows-<version>.exe in public-dist\installer.

.DESCRIPTION
  The OGraf renderer on its own (editor, standalone export, local service), without any NLE
  plugin, so it contains nothing from the Avid or Adobe SDKs and can be published. Needs Node.js
  and Inno Setup 6, not the Avid SDK or Visual Studio.

  1. Packages the renderer as a standalone app (electron-builder, apps\renderer\dist\win-unpacked).
  2. Swaps in Electron's codec-free ffmpeg.dll (royalty-free codecs only: no H.264, HEVC or AAC),
     checked against the Electron release's SHASUMS256.txt. Graphics with MP4/H.264 video or AAC
     audio inside don't play their media; WebM (VP8/VP9/AV1), MP3 (its patents have expired),
     Opus, Vorbis and FLAC still do. Rendering itself doesn't use FFmpeg.
  3. Compiles installer\renderer\OGrafRenderer.iss with Inno Setup 6.

  It installs to C:\Program Files\OGraf NLE\Renderer, where NLE plugins look for the renderer. On
  a computer with the "OGraf NLE for Media Composer" installer it refuses to install: that one
  already contains the renderer.

.EXAMPLE
  .\installer\build-renderer.ps1
#>
param(
	[string]$Version
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'lib\renderer.ps1')

if (-not $Version) { $Version = (Get-Content (Join-Path $root 'apps\renderer\package.json') -Raw | ConvertFrom-Json).version }

$iscc = Find-Iscc

Write-Host "== 1/3 Renderer"
$unpacked = Invoke-RendererPack $root $Version

Write-Host "== 2/3 Codec-free FFmpeg"
$staged = New-CodecFreeRenderer $root $unpacked

Write-Host "== 3/3 Installer ($Version)"
& $iscc '/Q' "/DAppVersion=$Version" "/DRendererDir=$staged" (Join-Path $PSScriptRoot 'renderer\OGrafRenderer.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed (exit $LASTEXITCODE)" }
$out = Join-Path $root "public-dist\installer\OGrafRenderer-Windows-$Version.exe"
Write-Host ("Built {0} ({1:N0} MB)" -f $out, ((Get-Item $out).Length / 1MB))
