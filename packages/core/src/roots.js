// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic, makePrivateDir } from './util.js'

/**
 * Root aliases let NLE projects store "alias:jobId" instead of absolute paths,
 * so the same sequence resolves on any workstation / OS.
 *
 * Config file (JSON):
 * {
 *   "roots": {
 *     "nexis":   { "win32": "\\\\nexis\\OGrafJobs", "darwin": "/Volumes/OGrafJobs" },
 *     "library": { "win32": "\\\\nexis\\OGrafLibrary", "darwin": "/Volumes/OGrafLibrary" },
 *     "project": { "relativeTo": "projectFile", "path": "OGrafJobs" },
 *     "local":   "D:/OGrafJobs"
 *   },
 *   "defaultJobsRoot": "nexis",
 *   "libraryRoot": "library",
 *   "graphicFormats": { "library:Vendor/lower-third": ["square"] }   // see configuredFormats (formats.js)
 * }
 */

const ALIAS_RE = /^([a-z][a-z0-9_-]+):(.*)$/i // >=2 chars, so "C:\..." is never an alias

export function defaultConfigPath() {
	if (process.env.OGRAF_NLE_CONFIG) return process.env.OGRAF_NLE_CONFIG
	const base =
		process.platform === 'win32'
			? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
			: process.platform === 'darwin'
				? path.join(os.homedir(), 'Library', 'Application Support')
				: process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
	return path.join(base, 'ograf-nle', 'config.json')
}

/**
 * Machine-wide settings, written by the installer (NEXIS paths) or IT. The user's own config.json
 * is laid over it (mergeConfig). OGRAF_NLE_MACHINE_CONFIG overrides the location.
 */
export function machineConfigPath() {
	if (process.env.OGRAF_NLE_MACHINE_CONFIG) return process.env.OGRAF_NLE_MACHINE_CONFIG
	if (process.platform === 'win32') return path.join(process.env.ProgramData || 'C:\\ProgramData', 'OGraf NLE', 'config.json')
	if (process.platform === 'darwin') return '/Library/Application Support/OGraf NLE/config.json'
	return '/etc/ograf-nle/config.json'
}

const libraryList = (c) => (Array.isArray(c.libraryRoots) ? c.libraryRoots : c.libraryRoot ? [c.libraryRoot] : null)

/**
 * Lay a user's config over the machine config: plain keys from the user win; `roots` and
 * `graphicFormats` are merged per key (user wins); library lists are joined (machine first).
 */
export function mergeConfig(machine = {}, user = {}) {
	const out = { ...machine, ...user }
	for (const k of ['roots', 'graphicFormats']) {
		if (machine[k] || user[k]) out[k] = { ...(machine[k] || {}), ...(user[k] || {}) }
	}
	const lm = libraryList(machine)
	const lu = libraryList(user)
	if (lm || lu) {
		out.libraryRoots = [...new Set([...(lm || []), ...(lu || [])])]
		delete out.libraryRoot
	}
	return out
}

/** The machine config that goes with a user config file: only the default one gets it (tests pass their own). */
function machineFileFor(file) {
	return path.resolve(file) === path.resolve(defaultConfigPath()) ? machineConfigPath() : null
}

/** Where a standalone install keeps its jobs and graphics when nothing is configured. */
export function standaloneDirs(home = os.homedir()) {
	// OGRAF_NLE_STANDALONE_DIR: another folder instead of Documents/OGraf (tests: never the user's own)
	const base = process.env.OGRAF_NLE_STANDALONE_DIR || path.join(home, 'Documents', 'OGraf')
	return { jobs: path.join(base, 'Jobs'), library: path.join(base, 'Library') }
}

export const DEFAULT_FORMAT = '1080i50'
export const DEFAULT_DURATION_FRAMES = 250

/**
 * Read the config and fill in what a standalone install needs: if no jobs root or library is
 * configured, the "local" and "library" roots point at Documents/OGraf/{Jobs,Library}.
 * Explicitly configured values always win.
 */
export async function loadConfig(file = defaultConfigPath(), { machineFile = machineFileFor(file) } = {}) {
	const machine = machineFile ? await readRawConfig(machineFile) : {}
	return withDefaults(mergeConfig(machine, await readRawConfig(file)))
}

/** The config file as written (no defaults), or {} if there is none. */
export async function readRawConfig(file = defaultConfigPath()) {
	try {
		return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^﻿/, ''))
	} catch (e) {
		if (e.code !== 'ENOENT') throw new Error(`Could not read config ${file}: ${e.message}`)
		return {}
	}
}

/**
 * Fill in what a standalone install needs. Explicitly configured values always win.
 * - jobs: `jobsRoots`, where new jobs go, in order of preference: the first one that can be reached
 *   is used (chooseJobsRoot). It always ends with "local" (Documents/OGraf/Jobs), so a laptop away
 *   from NEXIS, or a workstation during an outage, still works. Older configs give only
 *   `defaultJobsRoot`: then the list is [defaultJobsRoot, "local"].
 * - graphics libraries: `libraryRoots` (list of root aliases, shown in the picker in this order).
 *   Older configs with a single `libraryRoot` still work. Default: "library" -> Documents/OGraf/Library.
 */
export function withDefaults(config, dirs = standaloneDirs()) {
	const c = { ...config, roots: { ...(config.roots || {}) } }
	c.roots.local ??= dirs.jobs // always there: the fallback for new jobs
	const preferred = Array.isArray(c.jobsRoots) && c.jobsRoots.length ? c.jobsRoots : [c.defaultJobsRoot || 'local']
	c.jobsRoots = [...new Set([...preferred, 'local'])]
	c.defaultJobsRoot = c.jobsRoots[0] // kept for older readers: the preferred one
	if (!Array.isArray(c.libraryRoots)) {
		if (!c.libraryRoot) {
			c.roots.library ??= dirs.library
			c.libraryRoot = 'library'
		}
		c.libraryRoots = [c.libraryRoot]
	}
	c.libraryRoot = c.libraryRoots[0] ?? null // kept for older readers
	c.defaultFormat ??= DEFAULT_FORMAT
	c.defaultDurationFrames ??= DEFAULT_DURATION_FRAMES
	return c
}

async function writeRawConfig(file, raw) {
	await makePrivateDir(path.dirname(file))
	await writeFileAtomic(file, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 })
}

/**
 * Make the effective library list explicit in the raw config, so editing it doesn't drop the
 * implicit default (Documents/OGraf/Library) that existing jobs may still reference.
 */
function explicitLibraries(raw, eff, machine = {}) {
	raw.roots = { ...(raw.roots || {}) }
	const machineRoots = machine.roots || {}
	const machineLibs = libraryList(machine) || []
	// Libraries and roots that come from the machine config stay there (IT may change them later).
	for (const a of eff.libraryRoots) {
		if (raw.roots[a] === undefined && eff.roots[a] !== undefined && machineRoots[a] === undefined) raw.roots[a] = eff.roots[a]
	}
	raw.libraryRoots = eff.libraryRoots.filter((a) => !machineLibs.includes(a))
	delete raw.libraryRoot
}

async function machineFor(file) {
	const mf = machineFileFor(file)
	return mf ? readRawConfig(mf) : {}
}

/**
 * Add a graphics library folder. Returns its alias (an existing one if the folder is already a library).
 * The alias is what jobs store ("<alias>:<graphic folder>"), so it never changes once created.
 */
export async function addLibrary(file, dir, { platform = process.platform, machine } = {}) {
	const abs = path.resolve(dir)
	const raw = await readRawConfig(file)
	machine ??= await machineFor(file)
	const eff = withDefaults(mergeConfig(machine, raw))
	const same = (a) => {
		try {
			return path.resolve(resolveRoot(eff, a, { platform })).toLowerCase() === abs.toLowerCase()
		} catch {
			return false
		}
	}
	const existing = Object.keys(eff.roots).find(same)
	explicitLibraries(raw, eff, machine)
	if (existing) {
		if (!raw.libraryRoots.includes(existing)) raw.libraryRoots.push(existing)
		await writeRawConfig(file, raw)
		return existing
	}
	const base = (path.basename(abs).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'graphics').slice(0, 30)
	let alias = `lib-${base}`
	for (let n = 2; raw.roots[alias] !== undefined || eff.roots[alias] !== undefined; n++) alias = `lib-${base}-${n}`
	raw.roots[alias] = abs
	raw.libraryRoots.push(alias)
	await writeRawConfig(file, raw)
	return alias
}

/** Stop showing a library in the picker. Its root stays defined so jobs that use its graphics keep working. */
export async function removeLibrary(file, alias, { machine } = {}) {
	const raw = await readRawConfig(file)
	machine ??= await machineFor(file)
	const eff = withDefaults(mergeConfig(machine, raw))
	explicitLibraries(raw, eff, machine)
	raw.libraryRoots = raw.libraryRoots.filter((a) => a !== alias)
	await writeRawConfig(file, raw)
}

/** Where this computer keeps its copy of a graphics library (config.offlineCopies; not roaming: it can be large). */
export function offlineCopyDir(alias, base = process.env.OGRAF_NLE_OFFLINE_DIR) {
	const root =
		base ||
		(process.platform === 'win32'
			? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ograf-nle', 'library-copies')
			: path.join(os.homedir(), '.cache', 'ograf-nle', 'library-copies'))
	return path.join(root, alias.replace(/[^a-z0-9_-]/gi, '_'))
}

/**
 * Resolve an alias to an absolute directory for this machine. A library listed in
 * config.offlineCopies resolves to its local copy while its own folder is known to be unreachable
 * (realPath: always the folder itself).
 */
export function resolveRoot(config, alias, opts = {}) {
	const p = resolveRootPath(config, alias, opts)
	if (!opts.realPath && config?.offlineCopies?.includes(alias) && !knownReachable(p)) {
		const copy = offlineCopyDir(alias)
		if (fsSync.existsSync(copy)) return copy
	}
	return p
}

function resolveRootPath(config, alias, { projectFile, platform = process.platform } = {}) {
	const def = config?.roots?.[alias]
	if (def === undefined) throw new Error(`Unknown root alias "${alias}". Configure it in ${defaultConfigPath()}`)
	if (typeof def === 'string') return def
	if (def.relativeTo === 'projectFile') {
		if (!projectFile) throw new Error(`Root "${alias}" is project-relative but no project file was given`)
		return path.join(path.dirname(projectFile), def.path || '')
	}
	const p = def[platform]
	if (!p) throw new Error(`Root "${alias}" has no path for platform ${platform}`)
	return p
}

// ---------------------------------------------------------------------------------------------
// Reachability: NEXIS (a mapped drive or a network share) may be away (laptops, outages).

/**
 * The volume a path lives on: "N:\" for a drive, "\\server\share" for a network share,
 * "/Volumes/X" on macOS. Null for other local paths (always there).
 */
export function volumeOf(p) {
	const s = String(p || '')
	let m = /^([a-zA-Z]):([\\/]|$)/.exec(s)
	if (m) return `${m[1].toUpperCase()}:\\`
	m = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(s)
	if (m) return `\\\\${m[1]}\\${m[2]}`
	m = /^\/Volumes\/[^/]+/.exec(s)
	if (m) return m[0]
	return null
}

const reach = new Map() // volume -> { ok, at }

/**
 * Can the volume holding `dir` be reached? Checked with a timeout (an offline share can hang for
 * many seconds) and remembered for maxAgeMs. A folder that doesn't exist yet on a reachable volume
 * counts as reachable: it is created when needed.
 */
export async function isReachable(dir, { timeoutMs = 2500, maxAgeMs = 30_000 } = {}) {
	const vol = volumeOf(dir)
	if (!vol) return true
	const cached = reach.get(vol)
	if (cached && Date.now() - cached.at < maxAgeMs) return cached.ok
	let timer
	const ok = await Promise.race([
		fs.stat(vol).then(() => true, () => false),
		new Promise((r) => {
			timer = setTimeout(() => r(false), timeoutMs)
			timer.unref?.()
		}),
	])
	clearTimeout(timer)
	reach.set(vol, { ok, at: Date.now() })
	return ok
}

/** Last known state (no waiting); unknown volumes count as reachable. */
export function knownReachable(dir) {
	const vol = volumeOf(dir)
	return !vol || reach.get(vol)?.ok !== false
}

/** For tests and for the renderer's monitor: set what is known about a volume. */
export function setReachable(dir, ok) {
	const vol = volumeOf(dir)
	if (vol) reach.set(vol, { ok, at: Date.now() })
}

/**
 * Where a new job goes: the first of config.jobsRoots whose volume can be reached. The last one
 * ("local") is used without a check. Returns { jobsRef, preferred, fallback }.
 */
export async function chooseJobsRoot(config, ctx = {}) {
	const list = config.jobsRoots?.length ? config.jobsRoots : [config.defaultJobsRoot || 'local']
	for (let i = 0; i < list.length; i++) {
		const alias = list[i]
		if (i === list.length - 1) return { jobsRef: alias, preferred: list[0], fallback: i > 0 }
		let dir
		try {
			dir = resolveRef(config, alias, ctx)
		} catch {
			continue // e.g. project-relative without a project
		}
		if (await isReachable(dir)) return { jobsRef: alias, preferred: list[0], fallback: i > 0 }
	}
	return { jobsRef: 'local', preferred: list[0], fallback: list[0] !== 'local' }
}

/**
 * Find a job by id: first under `jobsRef` (what the NLE stored), then under every jobs root. Job ids
 * are unique, so a job moved from the local folder to NEXIS (or opened on another workstation) is
 * still found. Returns { jobsRef, root } or null.
 */
export async function findJobRoot(config, jobsRef, jobId, ctx = {}) {
	// Last: the user's Documents/OGraf/Jobs, the default "local" folder. When "local" is set to
	// another folder (the installer's "on this computer" field), graphics made before still open.
	const docs = ctx.documentsJobs ?? standaloneDirs().jobs
	const candidates = [...new Set([jobsRef, ...(config.jobsRoots || []), config.defaultJobsRoot, docs].filter(Boolean))]
	for (const ref of candidates) {
		let root
		try {
			root = resolveRef(config, ref, ctx)
		} catch {
			continue
		}
		if (!(await isReachable(root))) continue
		try {
			await fs.access(path.join(root, jobId, 'job.json'))
			return { jobsRef: ref, root }
		} catch {}
	}
	return null
}

/** "alias:rest" -> { alias, rest } ; absolute paths -> { alias: null, rest: path } */
export function parseRef(ref) {
	const m = ALIAS_RE.exec(ref)
	return m ? { alias: m[1], rest: m[2] } : { alias: null, rest: ref }
}

/** True if `ref` should resolve through the config (an "alias:" ref or a bare configured root name). */
export function isAliasRef(config, ref) {
	return !!parseRef(ref).alias || Object.hasOwn(config?.roots ?? {}, ref)
}

/**
 * Resolve to an absolute path:
 *   "alias:relative/path" -> root + relative path
 *   "alias"               -> root itself, when "alias" is a configured root name
 *   anything else         -> path (resolved against cwd)
 */
export function resolveRef(config, ref, opts) {
	if (Object.hasOwn(config?.roots ?? {}, ref)) return resolveRoot(config, ref, opts)
	const { alias, rest } = parseRef(ref)
	if (!alias) return path.resolve(rest)
	return path.join(resolveRoot(config, alias, opts), rest)
}

/**
 * resolveRef for refs that come from requests or from files other people can write (job.json in a
 * shared jobs folder, sequences): only a configured root ("alias") or a folder inside one
 * ("alias:sub/path"). Never an absolute or network path, never "..", and no link inside the root
 * may lead out of it. Throws otherwise. The command-line tool keeps plain resolveRef.
 */
export function resolveConfiguredRef(config, ref, opts) {
	ref = String(ref ?? '')
	const { alias, rest } = parseRef(ref)
	const name = alias ?? ref
	const bad = (msg) => Object.assign(new Error(msg), { status: 400 })
	if (!Object.hasOwn(config?.roots ?? {}, name)) throw bad(`Not a configured folder: ${ref}`)
	if (alias && (path.isAbsolute(rest) || /^[a-z]:/i.test(rest) || rest.split(/[\\/]/).includes('..')))
		throw bad(`Invalid path in ${ref}`)
	const root = resolveRoot(config, name, opts)
	const dir = alias ? path.join(root, rest) : root
	if (alias && rest) {
		let real = null
		let realRoot = null
		try {
			real = fsSync.realpathSync(dir)
			realRoot = fsSync.realpathSync(root)
		} catch {} // not there (yet): nothing to follow
		if (real && real !== realRoot && !real.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep))
			throw bad(`${ref} leads outside ${name}`)
	}
	return dir
}
