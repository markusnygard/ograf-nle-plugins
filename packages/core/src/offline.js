// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Working without NEXIS (laptops, outages):
 * - jobs saved locally because NEXIS couldn't be reached (job.savedLocallyFrom) are moved to NEXIS
 *   once it is back, after the user agrees (the renderer asks);
 * - graphics libraries listed in config.offlineCopies are copied to this computer whenever their
 *   folder can be reached, and resolveRoot uses the copy while it can't (roots.js).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { resolveRef, resolveRoot, isReachable, offlineCopyDir } from './roots.js'

const JOB_ID = /^[0-9A-Z]{26}$/

/** Local jobs waiting to go to the preferred jobs root: [{ jobId, root, to }]. */
export async function listSavedLocally(config) {
	const preferred = config.jobsRoots?.[0]
	if (!preferred || preferred === 'local') return []
	let localRoot
	try {
		localRoot = resolveRef(config, 'local')
	} catch {
		return []
	}
	let entries = []
	try {
		entries = await fs.readdir(localRoot)
	} catch {
		return []
	}
	const out = []
	for (const name of entries) {
		if (!JOB_ID.test(name)) continue
		try {
			const job = JSON.parse(await fs.readFile(path.join(localRoot, name, 'job.json'), 'utf8'))
			if (job.savedLocallyFrom) out.push({ jobId: name, root: localRoot, to: job.savedLocallyFrom })
		} catch {}
	}
	return out
}

/** Copy a folder tree. Files that are hard links of each other (held frames) stay linked when the target allows it. */
export async function copyTree(src, dst, seen = new Map()) {
	await fs.mkdir(dst, { recursive: true })
	for (const e of await fs.readdir(src, { withFileTypes: true })) {
		const s = path.join(src, e.name)
		const d = path.join(dst, e.name)
		if (e.isDirectory()) {
			await copyTree(s, d, seen)
			continue
		}
		const st = await fs.stat(s, { bigint: true })
		const key = `${st.dev}:${st.ino}`
		const first = seen.get(key)
		if (first) {
			try {
				await fs.link(first, d)
				continue
			} catch {} // no hard links on the target: plain copy
		}
		await fs.copyFile(s, d)
		seen.set(key, d)
	}
}

/**
 * Move one job folder to another jobs root. Skipped while it is open in an editor (job.lock) or
 * being rendered (rev-*.partial). The copy is complete before it appears under its real name, and
 * the local folder is removed only after that. Returns { moved, reason? }.
 */
export async function moveJob(fromRoot, toRoot, jobId) {
	const src = path.join(fromRoot, jobId)
	const dst = path.join(toRoot, jobId)
	const entries = await fs.readdir(src)
	if (entries.includes('job.lock')) return { moved: false, reason: 'open in an editor' }
	if (entries.some((e) => e.endsWith('.partial'))) return { moved: false, reason: 'rendering' }
	try {
		await fs.access(dst)
		return { moved: false, reason: 'already there' }
	} catch {}
	const tmp = `${dst}.moving-${process.pid}`
	await fs.rm(tmp, { recursive: true, force: true })
	await copyTree(src, tmp)
	const jobFile = path.join(tmp, 'job.json')
	const job = JSON.parse(await fs.readFile(jobFile, 'utf8'))
	delete job.savedLocallyFrom
	await fs.writeFile(jobFile, JSON.stringify(job, null, 2))
	await fs.rename(tmp, dst)
	await fs.rm(src, { recursive: true, force: true })
	return { moved: true }
}

/** Move every job saved locally to its preferred root, if that root can be reached. */
export async function moveSavedLocally(config, { log = () => {} } = {}) {
	const result = { moved: 0, skipped: [] }
	for (const item of await listSavedLocally(config)) {
		let to
		try {
			to = resolveRef(config, item.to)
		} catch {
			result.skipped.push({ jobId: item.jobId, reason: `unknown root ${item.to}` })
			continue
		}
		if (!(await isReachable(to, { maxAgeMs: 0 }))) {
			result.skipped.push({ jobId: item.jobId, reason: `${item.to} can't be reached` })
			continue
		}
		try {
			await fs.mkdir(to, { recursive: true })
			const r = await moveJob(item.root, to, item.jobId)
			if (r.moved) {
				result.moved++
				log(`[offline] moved ${item.jobId} to ${item.to}`)
			} else result.skipped.push({ jobId: item.jobId, reason: r.reason })
		} catch (e) {
			result.skipped.push({ jobId: item.jobId, reason: e.message })
			log(`[offline] moving ${item.jobId} failed: ${e.message}`)
		}
	}
	return result
}

// ---------------------------------------------------------------------------------------------
// Local copies of graphics libraries

/**
 * Make `dst` a copy of `src`: new and changed files (size or modification time) are copied,
 * files gone from `src` are removed. Returns { copied, removed }.
 */
export async function mirrorTree(src, dst) {
	const stats = { copied: 0, removed: 0 }
	async function walk(s, d) {
		await fs.mkdir(d, { recursive: true })
		const here = new Set()
		for (const e of await fs.readdir(s, { withFileTypes: true })) {
			here.add(e.name)
			const sp = path.join(s, e.name)
			const dp = path.join(d, e.name)
			if (e.isDirectory()) {
				await walk(sp, dp)
				continue
			}
			if (!e.isFile()) continue
			const ss = await fs.stat(sp)
			const ds = await fs.stat(dp).catch(() => null)
			if (ds && ds.size === ss.size && Math.abs(ds.mtimeMs - ss.mtimeMs) < 2000) continue
			await fs.copyFile(sp, dp)
			await fs.utimes(dp, ss.atime, ss.mtime)
			stats.copied++
		}
		for (const name of await fs.readdir(d)) {
			if (here.has(name)) continue
			await fs.rm(path.join(d, name), { recursive: true, force: true })
			stats.removed++
		}
	}
	await walk(src, dst)
	return stats
}

/** Refresh the local copy of every library in config.offlineCopies whose folder can be reached. */
export async function refreshOfflineCopies(config, { log = () => {} } = {}) {
	for (const alias of config.offlineCopies || []) {
		let src
		try {
			src = resolveRoot(config, alias, { realPath: true }) // the library itself, never the copy
		} catch {
			continue
		}
		if (!(await isReachable(src))) continue
		try {
			await fs.access(src)
			const r = await mirrorTree(src, offlineCopyDir(alias))
			if (r.copied || r.removed) log(`[offline] library ${alias}: ${r.copied} copied, ${r.removed} removed`)
		} catch (e) {
			log(`[offline] library ${alias} not copied: ${e.message}`)
		}
	}
}
