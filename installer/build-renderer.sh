#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0
#
# Build the renderer-only package for Linux or macOS, the counterpart of build-renderer.ps1
# (Windows). Run it on the platform you build for:
#
#   Linux (x64):   public-dist/installer/OGrafRenderer-Linux-<version>.deb
#   macOS:         public-dist/installer/OGrafRenderer-macOS-AppleSilicon-<version>.dmg and
#                  OGrafRenderer-macOS-Intel-<version>.dmg
#
# The names say the OS first and the version last, like OGrafRenderer-Windows-<version>.exe.
#
# The OGraf renderer on its own (editor, standalone export, local service), without any NLE
# plugin. installer/after-pack.cjs swaps in Electron's codec-free FFmpeg (royalty-free codecs
# only), as the Windows installer does, so the package can be published.
#
# Needs Node.js 20+ and the repository's packages (npm ci). The macOS app is signed ad hoc, not
# with an Apple Developer ID, and isn't notarized: see docs/install-resolve.md.
#
# Usage: installer/build-renderer.sh [version]    (default: apps/renderer/package.json's version)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
version="${1:-$(node -p "require('./apps/renderer/package.json').version")}"

case "$(uname -s)" in
	Linux) script=pack:linux ;;
	Darwin) script=pack:mac; export CSC_IDENTITY_AUTO_DISCOVERY=false ;;
	*) echo "Run this on Linux or macOS. On Windows use installer/build-renderer.ps1." >&2; exit 1 ;;
esac

echo "== Renderer $version ($script)"
rm -rf apps/renderer/dist
npm run -w apps/renderer "$script" -- "-c.extraMetadata.version=$version"

mkdir -p public-dist/installer
shopt -s nullglob
built=(apps/renderer/dist/OGrafRenderer-"$version"-*.deb apps/renderer/dist/OGrafRenderer-"$version"-*.dmg)
[ ${#built[@]} -gt 0 ] || { echo "No package was built in apps/renderer/dist" >&2; exit 1; }
# electron-builder names them OGrafRenderer-<version>-<os>-<arch>.<ext>; publish them OS first,
# version last, with readable names for the Mac chips.
for f in "${built[@]}"; do
	case "$(basename "$f")" in
		*-linux-amd64.deb) name="OGrafRenderer-Linux-$version.deb" ;;
		*-mac-arm64.dmg) name="OGrafRenderer-macOS-AppleSilicon-$version.dmg" ;;
		*-mac-x64.dmg) name="OGrafRenderer-macOS-Intel-$version.dmg" ;;
		*) echo "Unexpected package $f" >&2; exit 1 ;;
	esac
	cp "$f" "public-dist/installer/$name"
	echo "Built public-dist/installer/$name ($(du -m "$f" | cut -f1) MB)"
done
