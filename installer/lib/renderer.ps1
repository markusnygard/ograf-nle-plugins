# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0

# Shared by build-renderer.ps1 and, in the private ograf-nle-yle repo (this repo is its submodule),
# build-mediacomposer.ps1. Dot-source this file; keep the function names and parameters stable.

# Packages the renderer as a standalone app: apps\renderer\dist\win-unpacked (electron-builder).
# $version (optional): the app's own version (app.getVersion(), the log's "[app] start", the .exe's
# file version) instead of apps\renderer\package.json's. Pass the installer's version.
function Invoke-RendererPack([string]$root, [string]$version) {
	Push-Location $root
	try {
		$prev = $ErrorActionPreference
		$ErrorActionPreference = 'Continue' # npm writes progress to stderr
		$extra = if ($version) { @('--', "-c.extraMetadata.version=$version") } else { @() }
		& npm run -w apps/renderer pack @extra 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match 'packaging|error|⨯' } | Write-Host
		$ErrorActionPreference = $prev
		if ($LASTEXITCODE -ne 0) { throw "Renderer packaging failed (exit $LASTEXITCODE)" }
	} finally { Pop-Location }
	return (Join-Path $root 'apps\renderer\dist\win-unpacked')
}

# Electron's codec-free FFmpeg (ffmpeg-v<electron>-win32-x64.zip on its GitHub release), cached in build-cache.
function Get-FreeFfmpeg([string]$root) {
	$electron = (Get-Content (Join-Path $root 'node_modules\electron\package.json') -Raw | ConvertFrom-Json).version
	$zipName = "ffmpeg-v$electron-win32-x64.zip"
	$base = "https://github.com/electron/electron/releases/download/v$electron"
	$cache = Join-Path $root "build-cache\electron-ffmpeg\$electron"
	$zip = Join-Path $cache $zipName
	$dll = Join-Path $cache 'ffmpeg.dll'
	New-Item -ItemType Directory -Force $cache | Out-Null
	if (-not (Test-Path $zip)) {
		Write-Host "   downloading $zipName"
		Invoke-WebRequest "$base/$zipName" -OutFile "$zip.part" -UseBasicParsing
		Move-Item "$zip.part" $zip -Force
	}
	$sums = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing).Content
	if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) } # GitHub serves it as octet-stream
	$line = ($sums -split "`n") | Where-Object { $_ -match "\s\*?$([regex]::Escape($zipName))\s*$" } | Select-Object -First 1
	if (-not $line) { throw "$zipName is not listed in Electron $electron's SHASUMS256.txt" }
	$expected = ($line -split '\s+')[0].ToLower()
	$actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
	if ($actual -ne $expected) {
		Remove-Item $zip -Force
		throw "Checksum mismatch for $zipName (got $actual, expected $expected); the download was removed, run again"
	}
	Remove-Item $dll -Force -ErrorAction SilentlyContinue
	Add-Type -AssemblyName System.IO.Compression.FileSystem
	$z = [IO.Compression.ZipFile]::OpenRead($zip)
	try {
		$entry = $z.Entries | Where-Object { $_.Name -eq 'ffmpeg.dll' } | Select-Object -First 1
		if (-not $entry) { throw "No ffmpeg.dll in $zipName" }
		[IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dll, $true)
	} finally { $z.Dispose() }
	Write-Host "   codec-free ffmpeg.dll from Electron $electron (SHA-256 checked)"
	return $dll
}

# A copy of the packaged renderer with the codec-free ffmpeg.dll, so dist\win-unpacked stays the
# Yle build. Returns the copy's folder (apps\renderer\dist\win-unpacked-codecfree).
function New-CodecFreeRenderer([string]$root, [string]$unpacked) {
	$staged = Join-Path $root 'apps\renderer\dist\win-unpacked-codecfree'
	if (Test-Path $staged) { Remove-Item $staged -Recurse -Force }
	Copy-Item $unpacked $staged -Recurse
	$free = Get-FreeFfmpeg $root
	$target = Join-Path $staged 'ffmpeg.dll'
	if (-not (Test-Path $target)) { throw "No ffmpeg.dll in the packaged renderer ($staged)" }
	$before = (Get-Item $target).Length
	Copy-Item $free $target -Force
	if ((Get-FileHash $target).Hash -ne (Get-FileHash $free).Hash) { throw 'ffmpeg.dll was not replaced' }
	Write-Host ("   ffmpeg.dll {0:N1} MB -> {1:N1} MB" -f ($before / 1MB), ((Get-Item $target).Length / 1MB))
	return $staged
}

# Inno Setup 6's compiler.
function Find-Iscc {
	$iscc = @(
		"$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
		"${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
		"$env:ProgramFiles\Inno Setup 6\ISCC.exe"
	) | Where-Object { Test-Path $_ } | Select-Object -First 1
	if (-not $iscc) { throw 'Inno Setup 6 not found. Install it: winget install JRSoftware.InnoSetup' }
	return $iscc
}
