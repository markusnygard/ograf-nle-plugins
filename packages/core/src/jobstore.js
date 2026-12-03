// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { getFormat } from './formats.js'
import { ulid, writeFileAtomic, renameRetry, stableStringify, sha256 } from './util.js'

export const RENDERER_ABI = 2 // bump when output changes for identical inputs

const REV_RE = /^rev-(\d{4,})$/
const PARTIAL_RE = /^rev-(\d{4,})(\.restore)?\.partial$/ // a render, or a restore (beginRestore), in progress
const revName = (n) => `rev-${String(n).padStart(4, '0')}`
const DAY = 24 * 3600_000

/**
 * A revision folder's "used" file: its time is when an NLE or the editor last used the revision
 * (Media Composer showed it, Premiere has it in an open project, the editor restored or exported it).
 * cleanRevisions keeps revisions used within the last days.
 */
export const USED_FILE = 'used'

/** Mark a revision folder ("<job>/rev-NNNN") as used now. False if it isn't one or can't be written. */
export async function markRevisionUsed(revisionDir) {
	if (!REV_RE.test(path.basename(revisionDir))) return false
	const file = path.join(revisionDir, USED_FILE)
	const now = new Date()
	try {
		await fs.utimes(file, now, now)
		return true
	} catch (e) {
		if (e.code !== 'ENOENT') return false
	}
	try {
		await fs.access(path.join(revisionDir, 'render.json')) // never create a folder that isn't a revision
		await fs.writeFile(file, '')
		return true
	} catch {
		return false
	}
}

/**
 * A folder of jobs:
 *   <root>/<jobId>/job.json
 *   <root>/<jobId>/rev-0001/{frames/,fields/,render.json}
 *   <root>/<jobId>/current          -> "rev-0001"
 *   <root>/<jobId>/job.lock
 */
/**
 * Bytes in a folder. seen: a Set of file ids; a file already in it isn't counted again, so frames
 * hard-linked to each other (identical frames are stored once) count once.
 */
async function sizeOf(dir, seen = null) {
	let total = 0
	let entries = []
	try {
		entries = await fs.readdir(dir, { withFileTypes: true })
	} catch {
		return 0
	}
	for (const e of entries) {
		const p = path.join(dir, e.name)
		if (e.isDirectory()) {
			total += await sizeOf(p, seen)
			continue
		}
		const st = await fs.stat(p, seen ? { bigint: true } : undefined).catch(() => null)
		if (!st) continue
		if (seen) {
			const key = `${st.dev}:${st.ino}`
			if (st.ino && seen.has(key)) continue
			seen.add(key)
		}
		total += Number(st.size)
	}
	return total
}

/**
 * A revision folder's "archived" file: its frames (frames/, fields/) were deleted to free disk
 * space, and render.json was kept, so the revision can be rendered again into the same folder
 * (restore). JSON: { at, bytes }.
 */
export const ARCHIVED_FILE = 'archived'
const FRAME_DIRS = ['frames', 'fields']

async function mtime(file) {
	try {
		return (await fs.stat(file)).mtimeMs
	} catch {
		return 0
	}
}

export class JobStore {
	constructor(root) {
		this.root = root
	}

	jobDir(id) {
		if (!/^[0-9A-Z]{26}$/.test(id)) throw new Error(`Invalid job id "${id}"`)
		return path.join(this.root, id)
	}

	/**
	 * Before anything in a job folder is deleted or moved: the job folder, and the revision folder
	 * when one is named, must be real folders (not links) right inside the jobs folder. A shared jobs
	 * folder is writable by others, who could put a junction there in place of a job or revision
	 * folder; following it would delete frames somewhere else (security-test.md R3). Throws if not.
	 */
	async assertRealFolders(id, revision = null) {
		const job = this.jobDir(id)
		this._realRoot ??= await fs.realpath(this.root)
		const check = async (dir, parentReal) => {
			const st = await fs.lstat(dir)
			if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Not a real folder: ${dir}`)
			const real = await fs.realpath(dir)
			if (path.dirname(real) !== parentReal) throw new Error(`${dir} leads outside ${this.root}`)
			return real
		}
		const realJob = await check(job, this._realRoot)
		if (revision) await check(path.join(job, revision), realJob)
	}

	async create({ graphic, data = {}, format, durationFrames, schedule = 'auto', createdBy = os.userInfo().username }) {
		getFormat(format) // validate
		const id = ulid()
		const now = new Date().toISOString()
		const job = { jobId: id, graphic, data, format, durationFrames, schedule, createdBy, created: now, modified: now }
		await fs.mkdir(this.jobDir(id), { recursive: true })
		await this._writeJob(job)
		return job
	}

	async read(id) {
		return JSON.parse(await fs.readFile(path.join(this.jobDir(id), 'job.json'), 'utf8'))
	}

	async update(id, patch) {
		const job = { ...(await this.read(id)), ...patch, jobId: id, modified: new Date().toISOString() }
		if (patch.format) getFormat(patch.format)
		await this._writeJob(job)
		return job
	}

	async _writeJob(job) {
		await writeFileAtomic(path.join(this.jobDir(job.jobId), 'job.json'), JSON.stringify(job, null, 2))
	}

	/** Completed revisions, oldest first. */
	async revisions(id) {
		// Real folders only: a link named like a revision is never one (security-test.md R3).
		const entries = await fs.readdir(this.jobDir(id), { withFileTypes: true })
		return entries.filter((e) => e.isDirectory() && REV_RE.test(e.name)).map((e) => e.name).sort()
	}

	async current(id) {
		try {
			const name = (await fs.readFile(path.join(this.jobDir(id), 'current'), 'utf8')).trim()
			return REV_RE.test(name) ? name : null
		} catch (e) {
			if (e.code === 'ENOENT') return null
			throw e
		}
	}

	async currentDir(id) {
		const name = await this.current(id)
		return name ? path.join(this.jobDir(id), name) : null
	}

	async setCurrent(id, name) {
		if (!REV_RE.test(name)) throw new Error(`Invalid revision "${name}"`)
		await fs.access(path.join(this.jobDir(id), name))
		await writeFileAtomic(path.join(this.jobDir(id), 'current'), name)
	}

	/**
	 * Claim the next revision number by exclusively creating "<rev>.partial".
	 * Safe across machines on shared storage (mkdir is atomic).
	 */
	async beginRevision(id) {
		const dir = this.jobDir(id)
		const entries = await fs.readdir(dir)
		let n = 1 + Math.max(0, ...entries.map((e) => /^rev-(\d+)/.exec(e)).filter(Boolean).map((m) => +m[1]))
		for (;;) {
			const name = revName(n)
			try {
				await fs.access(path.join(dir, name))
				n++
				continue
			} catch {}
			try {
				await fs.mkdir(path.join(dir, `${name}.partial`))
				return { name, dir: path.join(dir, `${name}.partial`) }
			} catch (e) {
				if (e.code !== 'EEXIST') throw e
				n++
			}
		}
	}

	/** Finalise a revision: write render.json, rename .partial -> final, point current at it. */
	async commitRevision(id, name, renderInfo) {
		const dir = this.jobDir(id)
		const partial = path.join(dir, `${name}.partial`)
		await fs.writeFile(path.join(partial, 'render.json'), JSON.stringify(renderInfo, null, 2))
		await renameRetry(partial, path.join(dir, name))
		await this.setCurrent(id, name)
		return path.join(dir, name)
	}

	async abortRevision(id, name) {
		await fs.rm(path.join(this.jobDir(id), `${name}.partial`), { recursive: true, force: true })
	}

	async readRenderInfo(id, name) {
		if (!REV_RE.test(String(name))) throw Object.assign(new Error(`Invalid revision "${name}"`), { code: 'ENOENT' })
		return JSON.parse(await fs.readFile(path.join(this.jobDir(id), name, 'render.json'), 'utf8'))
	}

	/** Newest completed revision whose render hash matches. */
	async findRevisionByHash(id, hash) {
		for (const name of (await this.revisions(id)).reverse()) {
			try {
				if ((await this.readRenderInfo(id, name)).hash === hash) return name
			} catch {}
		}
		return null
	}

	/**
	 * Tidy a job's folder (run by the renderer on its own):
	 * - a revision is deleted when nothing has used it for keepDays (its "used" file, or when it was
	 *   rendered). Always kept: the current one, the one before it, and the newest. An NLE clip may
	 *   still point at an older one (Premiere clips name their revision): those are marked used.
	 * - "rev-NNNN.partial" folders untouched for staleMs are left over from a crash: deleted.
	 * keepPrevious: false keeps only the current one (the editor's "Remove old renders").
	 * dryRun: delete nothing, just say what would go.
	 * Returns { removed, partials } (folder names) and bytes (their size).
	 */
	async cleanRevisions(id, { keepDays = 7, keepPrevious = true, staleMs = DAY, now = Date.now(), dryRun = false } = {}) {
		const dir = this.jobDir(id)
		await this.assertRealFolders(id)
		const out = { removed: [], partials: [], bytes: 0 }
		const remove = async (name) => {
			out.bytes += await sizeOf(path.join(dir, name))
			if (!dryRun) await fs.rm(path.join(dir, name), { recursive: true, force: true })
		}
		const entries = await fs.readdir(dir)
		for (const e of entries.filter((x) => PARTIAL_RE.test(x))) {
			const st = await fs.stat(path.join(dir, e)).catch(() => null)
			if (!st || now - st.mtimeMs < staleMs) continue
			await remove(e)
			out.partials.push(e)
		}
		if (!(keepDays > 0)) return out
		const revs = entries.filter((x) => REV_RE.test(x)).sort()
		const cur = await this.current(id)
		if (!cur || !revs.includes(cur)) return out // something is off: delete nothing
		const keep = new Set(keepPrevious ? [cur, revs[revs.indexOf(cur) - 1], revs.at(-1)] : [cur])
		for (const r of revs) {
			if (keep.has(r)) continue
			const last = Math.max(await mtime(path.join(dir, r, USED_FILE)), await mtime(path.join(dir, r, 'render.json')), 0)
			if (!last || now - last < keepDays * DAY) continue // no time at all: rather keep it
			await remove(r)
			out.removed.push(r)
		}
		return out
	}

	// ---------------------------------------------------------------- archive and restore

	/** A regular file only: a folder or link called "archived" isn't the marker (the Media Composer effect agrees). */
	async isArchived(id, name) {
		const st = await fs.lstat(path.join(this.jobDir(id), name, ARCHIVED_FILE)).catch(() => null)
		return !!st?.isFile()
	}

	/**
	 * When the job was last used: its newest "used" file, render (render.json, which a restore
	 * rewrites) or edit (job.json). 0 if none can be read.
	 */
	async lastUsed(id) {
		const dir = this.jobDir(id)
		let last = await mtime(path.join(dir, 'job.json'))
		for (const r of await this.revisions(id).catch(() => [])) {
			last = Math.max(last, await mtime(path.join(dir, r, USED_FILE)), await mtime(path.join(dir, r, 'render.json')))
		}
		return last
	}

	/**
	 * Archive a revision: delete its frames to free disk space, keep render.json (what to render)
	 * and write the "archived" file. The revision stays where it is, so a restore renders it into
	 * the same folder and NLE clips pointing at it find their frames again.
	 * Returns { archived: false } when it already was. Throws for a revision without render.json.
	 */
	async archiveRevision(id, name, { now = Date.now(), dryRun = false } = {}) {
		if (!REV_RE.test(String(name))) throw new Error(`Invalid revision "${name}"`)
		const dir = path.join(this.jobDir(id), name)
		await this.assertRealFolders(id, name)
		await fs.access(path.join(dir, 'render.json')) // never archive what can't be rendered again
		if (await this.isArchived(id, name)) return { archived: false, bytes: 0 }
		const seen = new Set()
		let bytes = 0
		for (const d of FRAME_DIRS) bytes += await sizeOf(path.join(dir, d), seen)
		if (!dryRun) {
			// The marker first: an NLE that finds frames missing also finds why.
			await writeFileAtomic(path.join(dir, ARCHIVED_FILE), JSON.stringify({ at: new Date(now).toISOString(), bytes }))
			for (const d of FRAME_DIRS) await fs.rm(path.join(dir, d), { recursive: true, force: true })
		}
		return { archived: true, bytes }
	}

	/**
	 * Archive every revision of a job nothing has used for afterDays (see lastUsed). 0 or less: off.
	 * Returns { archived: [names], bytes }.
	 */
	async archiveIdle(id, { afterDays, now = Date.now(), dryRun = false } = {}) {
		const out = { archived: [], bytes: 0 }
		if (!(afterDays > 0)) return out
		const last = await this.lastUsed(id)
		if (!last || now - last < afterDays * DAY) return out // no time at all: rather keep it
		for (const r of await this.revisions(id)) {
			const res = await this.archiveRevision(id, r, { now, dryRun }).catch(() => null)
			if (res?.archived) {
				out.archived.push(r)
				out.bytes += res.bytes
			}
		}
		return out
	}

	/**
	 * Start restoring an archived revision: claims "<rev>.restore.partial" (atomic mkdir, so two
	 * computers on NEXIS don't both restore it). Returns { dir } to render into, or null when
	 * another restore is already running.
	 */
	async beginRestore(id, name) {
		if (!REV_RE.test(String(name))) throw new Error(`Invalid revision "${name}"`)
		const dir = path.join(this.jobDir(id), `${name}.restore.partial`)
		await this.assertRealFolders(id, name)
		try {
			await fs.mkdir(dir)
		} catch (e) {
			if (e.code === 'EEXIST') return null
			throw e
		}
		return { dir }
	}

	/**
	 * Finish a restore: move the rendered frames into the revision, update its render.json and
	 * remove the "archived" file. renderInfo: render.json as it should be now.
	 */
	async commitRestore(id, name, renderInfo) {
		const rev = path.join(this.jobDir(id), name)
		const partial = path.join(this.jobDir(id), `${name}.restore.partial`)
		await this.assertRealFolders(id, name)
		for (const d of FRAME_DIRS) {
			const from = path.join(partial, d)
			if (!(await mtime(from))) continue
			await fs.rm(path.join(rev, d), { recursive: true, force: true })
			await renameRetry(from, path.join(rev, d))
		}
		await writeFileAtomic(path.join(rev, 'render.json'), JSON.stringify(renderInfo, null, 2))
		await fs.rm(path.join(rev, ARCHIVED_FILE), { force: true })
		await fs.rm(partial, { recursive: true, force: true })
		await markRevisionUsed(rev)
		return rev
	}

	async abortRestore(id, name) {
		await fs.rm(path.join(this.jobDir(id), `${name}.restore.partial`), { recursive: true, force: true })
	}

	/**
	 * Disk use of a job, for the disk usage window: { jobId, bytes, lastUsed, current, revisions:
	 * [{ name, bytes, archived }], archived (every revision is), info (the current revision's
	 * render.json, or the newest one's) }. Hard-linked frames count once within a revision.
	 * sizeCache: a Map kept between calls; a revision's frames change only when it's archived or
	 * restored (which rewrites render.json), so its size is counted again only then.
	 */
	async usage(id, { sizeCache = null } = {}) {
		const dir = this.jobDir(id)
		const revs = await this.revisions(id)
		const revisions = []
		let bytes = 0
		for (const name of revs) {
			const revDir = path.join(dir, name)
			const archived = await this.isArchived(id, name)
			const key = `${await mtime(path.join(revDir, 'render.json'))}|${archived}`
			let b = sizeCache?.get(revDir)?.key === key ? sizeCache.get(revDir).bytes : null
			if (b == null) {
				b = await sizeOf(revDir, new Set())
				sizeCache?.set(revDir, { key, bytes: b })
			}
			bytes += b
			revisions.push({ name, bytes: b, archived })
		}
		const current = await this.current(id)
		const infoRev = current && revs.includes(current) ? current : revs.at(-1)
		const info = infoRev ? await this.readRenderInfo(id, infoRev).catch(() => null) : null
		return {
			jobId: id,
			bytes,
			lastUsed: await this.lastUsed(id),
			current,
			revisions,
			archived: revisions.length > 0 && revisions.every((r) => r.archived),
			info,
		}
	}

	/** Delete old revisions, keeping the newest `keep` and always the current one. */
	async prune(id, keep = 5) {
		await this.assertRealFolders(id)
		const revs = await this.revisions(id)
		const cur = await this.current(id)
		const doomed = revs.slice(0, Math.max(0, revs.length - keep)).filter((r) => r !== cur)
		for (const r of doomed) await fs.rm(path.join(this.jobDir(id), r), { recursive: true, force: true })
		return doomed
	}

	/**
	 * Exclusive edit lock. Returns { ok: true } or { ok: false, holder }.
	 * Locks older than staleMs (not refreshed) may be taken over.
	 */
	async lock(id, { owner = `${os.userInfo().username}@${os.hostname()}`, staleMs = 5 * 60_000 } = {}) {
		const file = path.join(this.jobDir(id), 'job.lock')
		const body = JSON.stringify({ owner, pid: process.pid, since: new Date().toISOString() })
		try {
			await fs.writeFile(file, body, { flag: 'wx' })
			return { ok: true }
		} catch (e) {
			if (e.code !== 'EEXIST') throw e
		}
		let holder = null
		try {
			holder = JSON.parse(await fs.readFile(file, 'utf8'))
		} catch {}
		const st = await fs.stat(file).catch(() => null)
		const stale = !st || Date.now() - st.mtimeMs > staleMs
		if (stale || holder?.owner === owner) {
			await writeFileAtomic(file, body)
			return { ok: true, tookOver: stale ? holder : undefined }
		}
		return { ok: false, holder }
	}

	async refreshLock(id) {
		const file = path.join(this.jobDir(id), 'job.lock')
		const now = new Date()
		await fs.utimes(file, now, now)
	}

	async unlock(id) {
		await fs.rm(path.join(this.jobDir(id), 'job.lock'), { force: true })
	}
}

/** Hash of everything that affects rendered pixels. */
export function renderHash(job, manifest, timing = null) {
	return sha256(
		stableStringify({
			abi: RENDERER_ABI,
			graphicId: manifest.id,
			graphicVersion: manifest.version,
			data: job.data,
			format: job.format,
			durationFrames: job.durationFrames,
			schedule: job.schedule,
			timing,
			// Only when set, so renders without a tail keep their old hashes.
			...(job.tailFrames > 0 ? { tailFrames: job.tailFrames } : {}),
		})
	)
}
