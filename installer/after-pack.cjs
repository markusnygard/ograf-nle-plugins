// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * electron-builder afterPack hook for the Linux and macOS renderer packages: swaps Electron's
 * default FFmpeg library (which includes patented codecs: H.264, HEVC, AAC) for Electron's
 * codec-free build of the same release (royalty-free codecs only; MP3 stays, its patents have
 * expired), so the packages can be distributed freely. It runs before signing and before the .deb/.dmg is made.
 *
 * The Windows installer does the same for ffmpeg.dll in installer/lib/renderer.ps1.
 *
 * The download is checked against the Electron release's SHASUMS256.txt and cached in
 * build-cache/electron-ffmpeg/<electron version>/.
 */
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

function libraryPath(context) {
	const { appOutDir, electronPlatformName: platform, packager } = context
	if (platform === 'linux') return path.join(appOutDir, 'libffmpeg.so')
	if (platform === 'darwin')
		return path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib')
	return null
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

async function download(url, file) {
	const res = await fetch(url)
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
	fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()))
	fs.renameSync(`${file}.part`, file)
}

async function codecFreeLibrary(electron, platform, arch, name) {
	const zipName = `ffmpeg-v${electron}-${platform}-${arch}.zip`
	const base = `https://github.com/electron/electron/releases/download/v${electron}`
	const cache = path.join(root, 'build-cache', 'electron-ffmpeg', electron)
	const zip = path.join(cache, zipName)
	fs.mkdirSync(cache, { recursive: true })
	if (!fs.existsSync(zip)) {
		console.log(`  • downloading ${zipName}`)
		await download(`${base}/${zipName}`, zip)
	}
	const res = await fetch(`${base}/SHASUMS256.txt`)
	if (!res.ok) throw new Error(`HTTP ${res.status} for Electron ${electron}'s SHASUMS256.txt`)
	const line = (await res.text()).split('\n').find((l) => l.trim().split(/\s+\*?/)[1] === zipName)
	if (!line) throw new Error(`${zipName} is not listed in Electron ${electron}'s SHASUMS256.txt`)
	const expected = line.trim().split(/\s+/)[0].toLowerCase()
	const actual = sha256(zip)
	if (actual !== expected) {
		fs.rmSync(zip, { force: true })
		throw new Error(`Checksum mismatch for ${zipName} (got ${actual}, expected ${expected}); the download was removed, run again`)
	}
	const dir = path.join(cache, `${platform}-${arch}`)
	fs.rmSync(dir, { recursive: true, force: true })
	// extract-zip comes with the electron package (it unpacks Electron itself on install).
	const extract = require(require.resolve('extract-zip', { paths: [path.dirname(require.resolve('electron/package.json', { paths: [root] }))] }))
	await extract(zip, { dir })
	const lib = path.join(dir, name)
	if (!fs.existsSync(lib)) throw new Error(`No ${name} in ${zipName}`)
	return lib
}

exports.default = async function afterPack(context) {
	const target = libraryPath(context)
	if (!target) return // Windows: installer/lib/renderer.ps1 swaps ffmpeg.dll after packing
	const arch = ARCH[context.arch]
	if (arch === 'universal') throw new Error('Universal macOS builds are not supported: build x64 and arm64 separately')
	if (!fs.existsSync(target)) throw new Error(`No ${path.basename(target)} in the packaged renderer (${target})`)
	const electron = context.packager.config.electronVersion || require(require.resolve('electron/package.json', { paths: [root] })).version
	const free = await codecFreeLibrary(electron, context.electronPlatformName, arch, path.basename(target))
	const before = fs.statSync(target).size
	fs.copyFileSync(free, target)
	if (sha256(target) !== sha256(free)) throw new Error(`${path.basename(target)} was not replaced`)
	const mb = (n) => (n / 1048576).toFixed(1)
	console.log(`  • codec-free ${path.basename(target)} from Electron ${electron} (SHA-256 checked): ${mb(before)} MB -> ${mb(fs.statSync(target).size)} MB`)
}
