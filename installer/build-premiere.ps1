# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0

<#
.SYNOPSIS
  Build the Premiere Pro panel setup: OGraf-Premiere-Setup-<version>.exe in public-dist\installer.

.DESCRIPTION
  1. Packages the panel as public-dist\premiere\OGraf-Premiere-<version>.ccx
     (tools\build-premiere-ccx.js).
  2. Compiles installer\premiere\OGrafPremiere.iss with Inno Setup 6: a per-user setup that
     contains the .ccx and installs it for the Windows user who runs it, without admin rights.

  Needs Node.js and Inno Setup 6, no Adobe SDK.

.EXAMPLE
  .\installer\build-premiere.ps1 -Version 1.3.0
#>
param(
	[string]$Version
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'lib\renderer.ps1')

if (-not $Version) { $Version = (Get-Content (Join-Path $root 'plugins\premiere-uxp\manifest.json') -Raw | ConvertFrom-Json).version }

$iscc = Find-Iscc

Write-Host "== 1/2 Panel package ($Version)"
& node (Join-Path $root 'tools\build-premiere-ccx.js') --version $Version
if ($LASTEXITCODE -ne 0) { throw "build-premiere-ccx.js failed (exit $LASTEXITCODE)" }
$ccx = Join-Path $root "public-dist\premiere\OGraf-Premiere-$Version.ccx"

Write-Host "== 2/2 Setup"
& $iscc '/Q' "/DAppVersion=$Version" "/DCcxFile=$ccx" (Join-Path $PSScriptRoot 'premiere\OGrafPremiere.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed (exit $LASTEXITCODE)" }
$out = Join-Path $root "public-dist\installer\OGraf-Premiere-Setup-$Version.exe"
Write-Host ("Built {0} ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB))
