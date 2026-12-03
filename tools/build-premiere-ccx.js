// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Packages the Premiere Pro panel (plugins/premiere-uxp) as a .ccx file: a zip with manifest.json
 * at its root, which Creative Cloud installs on double-click, or IT with
 * UnifiedPluginInstallerAgent.exe /install <file>.ccx.
 *
 *   node tools/build-premiere-ccx.js [--version X.Y.Z] [--out <folder>]
 *
 * --version also sets the manifest's version in the package (the source manifest is not changed).
 * Output: public-dist/premiere/OGraf-Premiere-<version>.ccx (no Adobe SDK code: publishable).
 * installer/build-premiere.ps1 runs this, then wraps the .ccx in the per-user setup
 * OGraf-Premiere-Setup-<version>.exe, which is what editors install.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL = path.join(ROOT, 'plugins', 'premiere-uxp')

/** What goes into the package, relative to the panel folder. Tests, Node files and docs stay out. */
export const EXCLUDE = /^(test\/|node_modules\/|package\.json$|README\.md$)|(^|\/)\.|\.log$/

/**
 * The files git tracks in a folder (relative, "/"-separated), or null outside a git checkout.
 * A file that is only in the working tree (a stray log, a local test file) never ships.
 */
export function trackedFiles(dir = PANEL) {
	try {
		const out = execFileSync('git', ['ls-files', '-z', '--', '.'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
		return new Set(out.split('\0').filter(Boolean))
	} catch {
		return null
	}
}

function walk(dir, base) {
	const out = []
	for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
		const rel = base ? `${base}/${e.name}` : e.name
		if (EXCLUDE.test(e.isDirectory() ? `${rel}/` : rel)) continue
		if (e.isDirectory()) out.push(...walk(dir, rel))
		else if (e.isFile()) out.push(rel)
	}
	return out
}

/** The panel's files for the package: tracked by git (when in a checkout), minus EXCLUDE. */
export function panelFiles(dir = PANEL, { tracked = trackedFiles(dir) } = {}) {
	const files = walk(dir, '')
	if (!tracked) {
		process.emitWarning(`${dir} is not in a git checkout: packaging every file found there`)
		return files.sort()
	}
	return files.filter((f) => tracked.has(f)).sort()
}

/** A zip archive (deflate, UTF-8 names, fixed timestamps so the same input gives the same bytes). */
export function makeZip(entries) {
	const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1
	const locals = [], centrals = []
	let offset = 0
	for (const { name, data } of entries) {
		const nameBuf = Buffer.from(name, 'utf8')
		const deflated = zlib.deflateRawSync(data, { level: 9 })
		const stored = deflated.length >= data.length
		const body = stored ? data : deflated
		const crc = zlib.crc32(data)
		const local = Buffer.alloc(30)
		local.writeUInt32LE(0x04034b50, 0)
		local.writeUInt16LE(20, 4)
		local.writeUInt16LE(0x0800, 6) // UTF-8 names
		local.writeUInt16LE(stored ? 0 : 8, 8)
		local.writeUInt16LE(DOS_TIME, 10)
		local.writeUInt16LE(DOS_DATE, 12)
		local.writeUInt32LE(crc, 14)
		local.writeUInt32LE(body.length, 18)
		local.writeUInt32LE(data.length, 22)
		local.writeUInt16LE(nameBuf.length, 26)
		local.writeUInt16LE(0, 28)
		const central = Buffer.alloc(46)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(20, 4)
		central.writeUInt16LE(20, 6)
		central.writeUInt16LE(0x0800, 8)
		central.writeUInt16LE(stored ? 0 : 8, 10)
		central.writeUInt16LE(DOS_TIME, 12)
		central.writeUInt16LE(DOS_DATE, 14)
		central.writeUInt32LE(crc, 16)
		central.writeUInt32LE(body.length, 20)
		central.writeUInt32LE(data.length, 24)
		central.writeUInt16LE(nameBuf.length, 28)
		central.writeUInt32LE(offset, 42)
		locals.push(local, nameBuf, body)
		centrals.push(central, nameBuf)
		offset += local.length + nameBuf.length + body.length
	}
	const cd = Buffer.concat(centrals)
	const end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0)
	end.writeUInt16LE(entries.length, 8)
	end.writeUInt16LE(entries.length, 10)
	end.writeUInt32LE(cd.length, 12)
	end.writeUInt32LE(offset, 16)
	return Buffer.concat([...locals, cd, end])
}

export function buildCcx({ version, outDir = path.join(ROOT, 'public-dist', 'premiere') } = {}) {
	const manifest = JSON.parse(fs.readFileSync(path.join(PANEL, 'manifest.json'), 'utf8'))
	if (version) {
		if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`--version must be X.Y.Z, got "${version}"`)
		manifest.version = version
	}
	const entries = panelFiles().map((name) => ({
		name,
		data: name === 'manifest.json' ? Buffer.from(JSON.stringify(manifest, null, 2) + '\n') : fs.readFileSync(path.join(PANEL, name)),
	}))
	// Apache-2.0 asks for the licence and notices to go with the code.
	for (const f of ['LICENSE', 'NOTICE']) entries.push({ name: f, data: fs.readFileSync(path.join(ROOT, f)) })
	fs.mkdirSync(outDir, { recursive: true })
	const file = path.join(outDir, `OGraf-Premiere-${manifest.version}.ccx`)
	fs.writeFileSync(file, makeZip(entries))
	return { file, version: manifest.version, files: entries.map((e) => e.name) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const arg = (name) => {
		const i = process.argv.indexOf(name)
		return i > 0 ? process.argv[i + 1] : undefined
	}
	const res = buildCcx({ version: arg('--version'), outDir: arg('--out') && path.resolve(arg('--out')) })
	console.log(`${res.file}\n${res.files.length} files, version ${res.version}`)
}
