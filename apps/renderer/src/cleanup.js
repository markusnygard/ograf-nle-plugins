// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import path from 'node:path'
import { JobStore, loadConfig, resolveRef, isReachable, standaloneDirs } from '@ograf-nle/core'

const JOB_ID = /^[0-9A-Z]{26}$/
const LOCK_FRESH_MS = 5 * 60_000 // an open editor refreshes its lock more often than this
export const DEFAULT_KEEP_DAYS = 7

/**
 * Old revisions pile up: every Save & Render and every trim re-render is a full set of frames, and
 * only the newest is normally shown. This deletes revisions nothing has used for
 * config.revisionKeepDays (default 7; 0 keeps them all) in every jobs folder this computer can
 * reach, and folders left over from crashed renders. Jobs being rendered or open in the editor are
 * skipped. See JobStore.cleanRevisions for what is always kept.
 */
export async function cleanJobs({
	configPath,
	queue = null,
	log = () => {},
	now = Date.now(),
	documentsJobs = standaloneDirs().jobs,
	keepDays = null, // default: config.revisionKeepDays
	keepPrevious = true,
	archiveDays = null, // default: config.archiveAfterDays; 0 = don't archive
	localOnly = false, // only this computer's jobs folders, not NEXIS (other workstations use it)
	dryRun = false,
} = {}) {
	const config = await loadConfig(configPath)
	if (keepDays == null) keepDays = Number.isFinite(config.revisionKeepDays) ? config.revisionKeepDays : DEFAULT_KEEP_DAYS
	if (archiveDays == null) archiveDays = archiveAfterDays(config)

	const total = { jobs: 0, removed: 0, partials: 0, bytes: 0, archived: 0, archivedBytes: 0 }
	for (const { root, jobsRef } of jobsRootsOf(config, { localOnly, documentsJobs })) {
		if (!(await isReachable(root))) continue
		const rootArchiveDays = sharedArchiveDays(archiveDays, jobsRef)
		let entries
		try {
			entries = await fs.readdir(root)
		} catch {
			continue
		}
		const store = new JobStore(root)
		for (const id of entries.filter((e) => JOB_ID.test(e))) {
			const jobDir = store.jobDir(id)
			if (queue?.findActive((t) => path.resolve(t.meta?.jobDir || '') === path.resolve(jobDir))) continue
			if (await lockedNow(jobDir, now)) continue
			try {
				const r = await store.cleanRevisions(id, { keepDays, keepPrevious, now, dryRun })
				const a = await store.archiveIdle(id, { afterDays: rootArchiveDays, now, dryRun })
				if (!r.removed.length && !r.partials.length && !a.archived.length) continue
				total.bytes += r.bytes
				total.jobs++
				total.removed += r.removed.length
				total.partials += r.partials.length
				total.archived += a.archived.length
				total.archivedBytes += a.bytes
				if (!dryRun && (r.removed.length || r.partials.length)) log(`[cleanup] ${jobDir}: deleted ${[...r.removed, ...r.partials].join(', ')}`)
				if (!dryRun && a.archived.length) log(`[cleanup] ${jobDir}: archived ${a.archived.join(', ')} (unused for ${rootArchiveDays} days)`)
			} catch (e) {
				log(`[cleanup] ${jobDir}: ${e.message}`)
			}
		}
	}
	if (total.jobs && !dryRun)
		log(
			`[cleanup] ${total.removed} old revision(s) and ${total.partials} unfinished render(s) deleted, ${total.archived} revision(s) archived, in ${total.jobs} graphic(s); ` +
				`${((total.bytes + total.archivedBytes) / 1e6).toFixed(0)} MB freed (kept: used within ${keepDays} days; archived: unused for ${archiveDays || '∞'} days)`
		)
	return total
}

export const DEFAULT_ARCHIVE_DAYS = 30
/** Automatic archiving in a shared jobs folder waits at least this long (see sharedArchiveDays). */
export const MIN_SHARED_ARCHIVE_DAYS = 7

/**
 * Days after which a jobs folder's idle graphics are archived automatically. Every workstation
 * archives the jobs folders it can reach, each with its own config and clock: in a shared one
 * (NEXIS: anything but this computer's "local" folder and Documents\OGraf\Jobs), one computer's tiny
 * archiveAfterDays or wrong clock would archive everyone's graphics. There it is at least
 * MIN_SHARED_ARCHIVE_DAYS (security-test.md, section 5). 0 still means never.
 */
export function sharedArchiveDays(archiveDays, jobsRef) {
	if (!(archiveDays > 0) || jobsRef === 'local') return archiveDays
	return Math.max(archiveDays, MIN_SHARED_ARCHIVE_DAYS)
}

/** config.archiveAfterDays: graphics nothing has used for this many days are archived; 0 = never. */
export function archiveAfterDays(config) {
	return Number.isFinite(config.archiveAfterDays) && config.archiveAfterDays >= 0 ? config.archiveAfterDays : DEFAULT_ARCHIVE_DAYS
}

/** The jobs folders this computer looks after: [{ jobsRef, root, label }], each folder once. */
export function jobsRootsOf(config, { localOnly = false, documentsJobs = standaloneDirs().jobs } = {}) {
	const out = new Map()
	const aliases = localOnly ? ['local'] : [...new Set([...(config.jobsRoots || []), config.defaultJobsRoot, 'local'].filter(Boolean))]
	for (const alias of aliases) {
		try {
			const root = path.resolve(resolveRef(config, alias))
			if (!out.has(root)) out.set(root, { jobsRef: alias, root, label: alias })
		} catch {} // e.g. project-relative: nothing to clean without a project
	}
	const docs = path.resolve(documentsJobs)
	// Documents\OGraf\Jobs, where graphics went before a jobs folder was set up. Not the "local" alias
	// when that points elsewhere (e.g. C:\OGraf\Jobs): labelled as itself. Its jobs are still found
	// with ?jobs=local (the service looks in every jobs folder for a job id).
	if (!out.has(docs)) out.set(docs, { jobsRef: 'local', root: docs, label: 'Documents' })
	return [...out.values()]
}

/**
 * The disk usage window's list: every graphic in the jobs folders this computer can reach, with
 * its size, when it was last used and whether it's archived. sizeCache: see JobStore.usage.
 * Returns { archiveAfterDays, roots: [{ jobsRef, root, reachable, bytes, jobs: [...] }] }.
 */
export async function diskUsage({ configPath, queue = null, sizeCache = null, documentsJobs } = {}) {
	const config = await loadConfig(configPath)
	const roots = []
	for (const { jobsRef, root, label } of jobsRootsOf(config, documentsJobs ? { documentsJobs } : {})) {
		const entry = { jobsRef, label, root, reachable: await isReachable(root), bytes: 0, jobs: [] }
		roots.push(entry)
		if (!entry.reachable) continue
		const store = new JobStore(root)
		const ids = (await fs.readdir(root).catch(() => [])).filter((e) => JOB_ID.test(e))
		for (const id of ids) {
			try {
				const u = await store.usage(id, { sizeCache })
				const jobDir = store.jobDir(id)
				const restoring = (await fs.readdir(jobDir).catch(() => [])).some((e) => e.endsWith('.restore.partial'))
				entry.bytes += u.bytes
				entry.jobs.push({
					jobsRef,
					folder: label,
					jobId: id,
					text: u.info?.text || '',
					graphic: u.info?.graphic?.name || u.info?.graphic?.id || '',
					format: u.info?.format || '',
					bytes: u.bytes,
					lastUsed: u.lastUsed ? new Date(u.lastUsed).toISOString() : null,
					revisions: u.revisions.length,
					archivedRevisions: u.revisions.filter((r) => r.archived).length,
					archived: u.archived,
					busy: !!queue?.findActive((t) => path.resolve(t.meta?.jobDir || '') === path.resolve(jobDir)) || restoring || (await lockedNow(jobDir, Date.now())),
				})
			} catch {} // a half-written or foreign folder: not listed
		}
		entry.jobs.sort((a, b) => b.bytes - a.bytes)
	}
	return { archiveAfterDays: archiveAfterDays(config), roots }
}

/**
 * The editor's "Remove old renders" (the disk is getting full): on this computer only, every
 * revision except the current one of each graphic, unless it was used or rendered in the last day
 * (an NLE showing it right now). Premiere clips that show an older revision go offline.
 */
export const removeOldRenders = (opts) => cleanJobs({ ...opts, keepDays: 1, keepPrevious: false, archiveDays: 0, localOnly: true })

/** Runs cleanJobs a little after start, then every few hours. */
export function startCleanup({ configPath, queue, log, firstMs = 2 * 60_000, everyMs = 6 * 3600_000 }) {
	let running = false
	const run = () => {
		if (running) return
		running = true
		cleanJobs({ configPath, queue, log })
			.catch((e) => log(`[cleanup] ${e.message}`))
			.finally(() => (running = false))
	}
	const first = setTimeout(run, firstMs)
	const every = setInterval(run, everyMs)
	first.unref?.()
	every.unref?.()
	return () => {
		clearTimeout(first)
		clearInterval(every)
	}
}

export async function lockedNow(jobDir, now) {
	try {
		return now - (await fs.stat(path.join(jobDir, 'job.lock'))).mtimeMs < LOCK_FRESH_MS
	} catch {
		return false
	}
}
