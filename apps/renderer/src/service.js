// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	JobStore,
	loadConfig,
	defaultConfigPath,
	resolveRef,
	chooseJobsRoot,
	findJobRoot,
	FORMATS,
	getFormat,
	defaultData,
	planRender,
	writeFileAtomic,
	makePrivateDir,
	sha256,
	readManifest,
	checkRenderable,
	addLibrary,
	removeLibrary,
	normalizeSchedule,
	splitGraphicRef,
	graphicSupportsFormat,
	supportedFormats,
	unsupportedFormatMessage,
	configuredFormats,
	markRevisionUsed,
	resolveConfiguredRef,
	isAliasRef,
	standaloneDirs,
} from '@ograf-nle/core'
import { serveFile, startStaticServer } from './server.js'
import { validBackground } from './backgrounds.js'
import { importRundownFile, listRundowns, findRundown } from './rundowns.js'
import { exportResolveTitles } from './resolve-titles.js'
import { scanLibraries } from './library.js'
import { renderJob, restoreRevision, loadGraphic, MAX_DURATION_FRAMES, MAX_TAIL_FRAMES } from './render-job.js'
import { setPlaybackSignal } from './capture.js'
import { TaskQueue } from './queue.js'
import { removeOldRenders, diskUsage, lockedNow, jobsRootsOf } from './cleanup.js'
import { exportRevision } from './export.js'
import { detectTiming, planTiming } from './timing.js'

export const DEFAULT_PORT = 47800
export const SERVICE_VERSION = 1

/** In a job folder while a render of it is queued or running (read by the AVX effect). */
export const PENDING_FILE = 'render.pending'
/** Next to config.json; touched by the AVX effect during real-time playback (renders pause). */
export const PLAYBACK_SIGNAL_FILE = 'nle-playing'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI_DIR = path.join(HERE, '..', 'ui')
const RUNTIME_DIR = path.join(HERE, '..', 'runtime')

export function serviceInfoPath(configPath = defaultConfigPath()) {
	return path.join(path.dirname(configPath), 'service.json')
}

/** Does a process with this pid exist? (Signal 0 only checks; EPERM means it exists but isn't ours.) */
function processAlive(pid) {
	try {
		process.kill(pid, 0)
		return true
	} catch (e) {
		return e.code === 'EPERM'
	}
}

class HttpError extends Error {
	constructor(status, message) {
		super(message)
		this.status = status
	}
}

async function readBody(req, limit = 2 * 1024 * 1024) {
	const chunks = []
	let size = 0
	for await (const c of req) {
		size += c.length
		if (size > limit) throw new HttpError(413, 'Body too large')
		chunks.push(c)
	}
	if (!size) return {}
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8'))
	} catch {
		throw new HttpError(400, 'Invalid JSON body')
	}
}

const REVISION_RE = /^rev-\d{4,}$/

/**
 * Paths in request bodies (import file, library folder, export destination) may not point at a
 * network share: opening one sends the user's Windows credentials to that server. Paths the user
 * picks in a dialog aren't checked.
 */
function noNetworkPath(p, what) {
	if (typeof p !== 'string' || /^[\\/]{2}/.test(p.trim())) throw new HttpError(400, `"${what}" must be a folder or file on this computer`)
}

/** `dir` if it is a real folder (not a link) whose real path lies inside `root`, else null. */
export async function realFolderInside(dir, root) {
	try {
		const st = await fs.lstat(dir)
		if (!st.isDirectory() || st.isSymbolicLink()) return null
		const [real, realRoot] = await Promise.all([fs.realpath(dir), fs.realpath(root)])
		return real.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep) ? real : null
	} catch {
		return null
	}
}

/** "<root>/<jobId>/rev-NNNN" for a path inside a revision (its frames, or the folder), else null. */
export function revisionDirOf(p) {
	let dir = path.resolve(p)
	for (let i = 0; i < 3; i++) {
		if (/^rev-\d{4,}$/.test(path.basename(dir)) && /^[0-9A-Z]{26}$/.test(path.basename(path.dirname(dir)))) return dir
		dir = path.dirname(dir)
	}
	return null
}

function validateTail(tailFrames) {
	if (tailFrames === undefined) return
	if (!(Number.isInteger(tailFrames) && tailFrames >= 0 && tailFrames <= MAX_TAIL_FRAMES)) throw new HttpError(400, `tailFrames must be an integer from 0 to ${MAX_TAIL_FRAMES}`)
}

function validateOutput({ format, durationFrames }, { partial = false } = {}) {
	if (format !== undefined || !partial) {
		try {
			getFormat(format)
		} catch (e) {
			throw new HttpError(400, e.message)
		}
	}
	if (durationFrames !== undefined || !partial) {
		if (!(Number.isInteger(durationFrames) && durationFrames > 0 && durationFrames <= MAX_DURATION_FRAMES))
			throw new HttpError(400, `durationFrames must be an integer from 1 to ${MAX_DURATION_FRAMES}`)
	}
}

function validateSchedule(schedule) {
	if (schedule === undefined || Array.isArray(schedule)) return
	try {
		normalizeSchedule(schedule)
	} catch (e) {
		throw new HttpError(400, `schedule must be "auto", { "outFrame"?, "steps"? } or an action list (${e.message})`)
	}
}

function sendJson(res, status, obj) {
	const body = JSON.stringify(obj)
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
	res.end(body)
}

/**
 * Start the localhost service.
 * hooks.openEditor({ jobsRef, jobId, project, durationFrames, format, background }) opens an editor window.
 * hooks.backgroundOf(jobId) gives the timeline frame file shown in that job's open editor.
 */
export async function startService({ configPath = defaultConfigPath(), port, hooks = {}, log = () => {} } = {}) {
	const token = crypto.randomBytes(24).toString('hex')
	const queue = new TaskQueue()
	// The AVX effect touches this while Media Composer plays it; renders wait meanwhile.
	setPlaybackSignal(path.join(path.dirname(configPath), PLAYBACK_SIGNAL_FILE))
	const graphicDirs = new Map() // key -> absolute graphic dir
	const getConfig = () => loadConfig(configPath) // re-read so config edits apply without restart

	const registerGraphic = (dir) => {
		const key = sha256(path.resolve(dir)).slice(0, 16)
		graphicDirs.set(key, path.resolve(dir))
		return key
	}

	const ctxOf = (url) => ({ projectFile: url.searchParams.get('project') || undefined })

	// Jobs folders given as plain paths that this app opened itself (the command line's
	// `edit --jobs <folder>`). Requests may name only these or a configured root: a path from a request
	// (or from a sequence someone sent) must not make us read or write anywhere, or reach out to a
	// network share.
	const folderKey = (p) => path.resolve(p).toLowerCase()
	// The user's own Documents\OGraf\Jobs: where graphics were made before a "local" folder was set.
	const allowedJobsFolders = new Set([folderKey(standaloneDirs().jobs)])

	/** The folder for a ?jobs= value, or HttpError 400. */
	function jobsFolder(config, given, ctx) {
		try {
			if (isAliasRef(config, given)) return resolveConfiguredRef(config, given, ctx)
		} catch (e) {
			throw new HttpError(400, e.message)
		}
		if (allowedJobsFolders.has(folderKey(given))) return path.resolve(given)
		throw new HttpError(400, `Unknown jobs folder: ${given}`)
	}

	/**
	 * The jobs folder for a request. With a job id the job is looked up in every jobs root when it
	 * isn't under ?jobs= (moved to NEXIS, saved locally while NEXIS was away, another workstation).
	 */
	async function storeOf(url, id) {
		const config = await getConfig()
		const given = url.searchParams.get('jobs') || config.defaultJobsRoot
		if (!given) throw new HttpError(400, 'Missing ?jobs= (and no defaultJobsRoot configured)')
		const dir = jobsFolder(config, given, ctxOf(url))
		if (id) {
			const found = await findJobRoot(config, isAliasRef(config, given) ? given : dir, id, ctxOf(url))
			if (found) return { config, jobsRef: found.jobsRef, store: new JobStore(found.root) }
		}
		return { config, jobsRef: given, store: new JobStore(dir) }
	}

	async function readLock(store, id) {
		try {
			return JSON.parse(await fs.readFile(path.join(store.jobDir(id), 'job.lock'), 'utf8'))
		} catch {
			return null
		}
	}

	async function jobInfo(store, id) {
		let job
		try {
			job = await store.read(id)
		} catch (e) {
			if (e.code === 'ENOENT') throw new HttpError(404, `Job ${id} not found`)
			throw e
		}
		const current = await store.current(id)
		const revisions = []
		for (const r of await store.revisions(id)) {
			let info = null
			try {
				info = await store.readRenderInfo(id, r)
			} catch {}
			revisions.push({ name: r, renderedAt: info?.renderedAt, renderedBy: info?.renderedBy, frames: info?.graphicFrames ?? info?.frames, format: info?.format, data: info?.data })
		}
		return {
			job,
			current,
			currentDir: await store.currentDir(id),
			render: current ? await store.readRenderInfo(id, current).catch(() => null) : null,
			revisions,
			lock: await readLock(store, id),
		}
	}

	/**
	 * Queue a render. Without supersede, an active render of the same job is returned as is.
	 * supersede: cancel that render (it may use old values) and render the job as it is now.
	 */
	function startRender({ store, config, jobId, force, project, supersede = false }) {
		const jobDir = store.jobDir(jobId)
		const existing = queue.findActive((t) => t.meta.jobDir === jobDir)
		if (existing && !supersede) return existing
		if (existing) queue.cancel(existing.id)
		const task = queue.add('render', { jobId, jobDir }, ({ onProgress, signal }) =>
			renderJob({ store, jobId, config, force, onProgress, signal, log, projectFile: project, strictRefs: true })
		)
		if (task.state === 'queued' || task.state === 'running') markPending(jobDir, task.id)
		return task
	}

	/**
	 * Queue the restore of an archived revision (restoreRevision): rendered again into its own
	 * folder. One restore per revision at a time.
	 */
	function startRestore({ store, config, jobId, revision, project }) {
		const jobDir = store.jobDir(jobId)
		const existing = queue.findActive((t) => t.kind === 'restore' && t.meta.jobDir === jobDir && t.meta.revision === revision)
		if (existing) return existing
		log(`[restore] ${jobId}/${revision}: queued`)
		return queue.add('restore', { jobId, jobDir, revision }, ({ onProgress, signal }) =>
			restoreRevision({ store, jobId, revision, config, onProgress, signal, log, projectFile: project, strictRefs: true })
		)
	}

	/** A job someone is working on right now (rendering, restoring, open in an editor) isn't archived or deleted. */
	async function busyJob(store, id) {
		const jobDir = store.jobDir(id)
		if (queue.findActive((t) => t.meta?.jobDir === jobDir)) return 'it is being rendered'
		if (await lockedNow(jobDir, Date.now())) return 'it is open in an editor'
		if ((await fs.readdir(jobDir).catch(() => [])).some((e) => e.endsWith('.partial'))) return 'it is being rendered on another computer'
		return null
	}

	// Sizes of revisions already counted, for the disk usage window (see JobStore.usage).
	const sizeCache = new Map()

	// <jobDir>/render.pending while a render of the job is queued or running, so the NLE plugins can
	// tell "a render is on its way" (before its rev-NNNN.partial folder exists) from "nothing coming".
	// One chain for all marker writes keeps a remove from overtaking the next write.
	let markers = Promise.resolve()
	const pendingFile = (jobDir) => path.join(jobDir, PENDING_FILE)
	function markPending(jobDir, taskId) {
		const body = JSON.stringify({ taskId, pid: process.pid, host: os.hostname(), at: new Date().toISOString() })
		markers = markers.then(() => fs.writeFile(pendingFile(jobDir), body)).catch((e) => log(`[render] ${pendingFile(jobDir)}: ${e.message}`))
	}
	queue.onChange((t) => {
		if (t.kind !== 'render' || t.state === 'queued' || t.state === 'running') return
		if (queue.findActive((o) => o.meta.jobDir === t.meta.jobDir)) return // a newer render of the job is on its way
		markers = markers.then(() => fs.rm(pendingFile(t.meta.jobDir), { force: true })).catch(() => {})
	})

	async function graphicPayload(config, ref, ctx) {
		const parts = splitGraphicRef(ref)
		const graphicDir = (() => { try { return resolveConfiguredRef(config, parts.ref, ctx) } catch (e) { throw new HttpError(404, e.message) } })()
		const { manifest } = await readManifest(graphicDir, parts.manifestFile).catch((e) => {
			throw new HttpError(404, e.message)
		})
		const key = registerGraphic(graphicDir)
		return { ref, key, baseUrl: `/g/${key}/`, manifest, defaults: defaultData(manifest), problems: checkRenderable(manifest), formats: supportedFormats(manifest, configuredFormats(config, ref)) }
	}

	const routes = [
		['GET', /^\/api\/health$/, async () => ({ ok: true, version: SERVICE_VERSION, pid: process.pid })],

		[
			'GET',
			/^\/api\/config$/,
			async () => {
				const config = await getConfig()
				return {
					roots: Object.keys(config.roots || {}),
					defaultJobsRoot: config.defaultJobsRoot || null,
					libraryRoot: config.libraryRoot || null,
					libraryRoots: config.libraryRoots,
					formats: Object.keys(FORMATS).map((id) => {
						const f = getFormat(id)
						return { id, width: f.width, height: f.height, layout: f.layout, frameRate: f.frameRate, interlaced: f.interlaced }
					}),
					configPath,
					previewUrl: preview.url,
				}
			},
		],

		[
			'GET',
			/^\/api\/library$/,
			async (req, url) => {
				const config = await getConfig()
				const { libraries } = await scanLibraries(config, ctxOf(url))
				// ?format= lists only graphics that can be rendered in that format (vertical/square need a declaration).
				const format = url.searchParams.get('format')
				if (format && !FORMATS[format]) throw new HttpError(400, `Unknown format "${format}"`)
				const fits = (g) => !format || !g.formats || g.formats.includes(format)
				const withUrls = libraries.map((lib) => ({
					...lib,
					hidden: lib.graphics.filter((g) => !fits(g)).length,
					graphics: lib.graphics.filter(fits).map((g) => {
						const key = registerGraphic(g.dir)
						return { ...g, dir: undefined, key, library: lib.alias, thumbnailUrl: g.thumbnail ? `/g/${key}/${g.thumbnail}` : null }
					}),
				}))
				// `graphics` (all libraries, flat) is kept for simple clients such as the NLE plugins.
				return { libraries: withUrls, graphics: withUrls.flatMap((l) => l.graphics) }
			},
		],

		[
			// An NLE reports the rendered frames its open project uses (e.g. Premiere: one path per
			// clip, ".../<jobId>/rev-NNNN/frames/000000.png"). Their revisions are marked used, so
			// the cleanup keeps them (JobStore.cleanRevisions).
			'POST',
			/^\/api\/revisions\/used$/,
			async (req, url, body) => {
				const paths = Array.isArray(body.paths) ? body.paths.filter((p) => typeof p === 'string').slice(0, 2000) : null
				if (!paths) throw new HttpError(400, 'Missing "paths"')
				// Only revisions in the jobs folders this computer is set up for (NEXIS included): the
				// paths come from a project someone may have handed over, and touching a file on any
				// other server would send the user's Windows credentials there (security-test.md,
				// section 5: older than 1.3.0). The cleanup only looks at these folders anyway.
				const config = await getConfig()
				const keyOf = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
				const roots = new Map(jobsRootsOf(config).map((r) => [keyOf(r.root), r.root]))
				const dirs = new Map() // revision folder -> its jobs folder
				for (const p of paths) {
					const dir = revisionDirOf(p)
					const root = dir && roots.get(keyOf(path.resolve(path.dirname(path.dirname(dir)))))
					if (root) dirs.set(dir, root)
				}
				let marked = 0
				for (const dir of dirs.keys()) if (await markRevisionUsed(dir)) marked++
				// Archived revisions an open project uses are rendered again right away.
				const restoring = []
				for (const [dir, root] of dirs) {
					const store = new JobStore(root)
					const jobId = path.basename(path.dirname(dir))
					const revision = path.basename(dir)
					if (!(await store.isArchived(jobId, revision))) continue
					const task = startRestore({ store, config, jobId, revision })
					restoring.push({ jobId, revision, taskId: task.id })
				}
				return { marked, restoring }
			},
		],

		// Disk usage window (ui/disk.html): every graphic with its size, last use and archive state.
		['GET', /^\/api\/disk-usage$/, async () => diskUsage({ configPath, queue, sizeCache })],

		[
			// Archive a graphic: delete its frames, keep what's needed to render them again (restore).
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/archive$/,
			async (req, url, body, [id]) => {
				const { store } = await storeOf(url, id)
				await store.read(id).catch(() => {
					throw new HttpError(404, `Job ${id} not found`)
				})
				const busy = await busyJob(store, id)
				if (busy) throw new HttpError(409, `Not archived: ${busy}`)
				const out = { archived: [], bytes: 0 }
				for (const r of await store.revisions(id)) {
					const res = await store.archiveRevision(id, r).catch(() => null)
					if (res?.archived) {
						out.archived.push(r)
						out.bytes += res.bytes
					}
				}
				log(`[archive] ${id}: ${out.archived.join(', ') || 'nothing'} (${(out.bytes / 1e6).toFixed(0)} MB)`)
				return out
			},
		],

		[
			// Restore an archived graphic: body.revision, or its current revision.
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/restore$/,
			async (req, url, body, [id]) => {
				const { store, config } = await storeOf(url, id)
				const revision = body.revision || (await store.current(id))
				if (!revision || !REVISION_RE.test(String(revision))) throw new HttpError(400, 'Invalid revision')
				await store.readRenderInfo(id, revision).catch(() => {
					throw new HttpError(404, `Revision ${revision} not found`)
				})
				if (!(await store.isArchived(id, revision))) return { revision, notArchived: true }
				const task = startRestore({ store, config, jobId: id, revision, project: url.searchParams.get('project') || undefined })
				return { revision, taskId: task.id, state: task.state }
			},
		],

		[
			// Delete a graphic for good (the disk usage window). NLE clips using it go offline.
			'DELETE',
			/^\/api\/jobs\/([0-9A-Z]{26})$/,
			async (req, url, body, [id]) => {
				const { store } = await storeOf(url, id)
				await store.read(id).catch(() => {
					throw new HttpError(404, `Job ${id} not found`)
				})
				const busy = await busyJob(store, id)
				if (busy) throw new HttpError(409, `Not deleted: ${busy}`)
				const { bytes } = await store.usage(id)
				await fs.rm(store.jobDir(id), { recursive: true, force: true })
				log(`[delete] ${id}: deleted for good (${(bytes / 1e6).toFixed(0)} MB)`)
				return { ok: true, bytes }
			},
		],

		[
			// The editor's "Remove old renders": GET says what would go, POST removes it (cleanup.js).
			'GET',
			/^\/api\/old-renders$/,
			async () => removeOldRenders({ configPath, queue, log, dryRun: true }),
		],
		[
			'POST',
			/^\/api\/old-renders$/,
			async () => removeOldRenders({ configPath, queue, log }),
		],

		[
			'POST',
			/^\/api\/libraries$/,
			async (req, url, body) => {
				// No path given: ask the user (folder picker).
				let dir = body.path
				if (dir) noNetworkPath(dir, 'path')
				if (!dir) {
					if (!hooks.chooseFolder) throw new HttpError(400, 'Missing "path"')
					dir = await hooks.chooseFolder({ jobId: body.jobId, title: 'Add a graphics library folder' })
					if (!dir) return { cancelled: true }
				}
				const st = await fs.stat(dir).catch(() => null)
				if (!st?.isDirectory()) throw new HttpError(400, `Not a folder: ${dir}`)
				const alias = await addLibrary(configPath, dir)
				hooks.librariesChanged?.()
				return { alias, path: path.resolve(dir) }
			},
		],

		[
			'DELETE',
			/^\/api\/libraries\/([a-z][a-z0-9_-]+)$/i,
			async (req, url, body, [alias]) => {
				await removeLibrary(configPath, alias)
				hooks.librariesChanged?.()
				return { ok: true }
			},
		],

		[
			'POST',
			/^\/api\/libraries\/([a-z][a-z0-9_-]+)\/reveal$/i,
			async (req, url, body, [alias]) => {
				const config = await getConfig()
				const dir = resolveRef(config, alias, ctxOf(url))
				await fs.mkdir(dir, { recursive: true })
				if (!hooks.reveal) throw new HttpError(501, 'Not available')
				await hooks.reveal(dir)
				return { ok: true, dir }
			},
		],

		[
			'GET',
			/^\/api\/graphic$/,
			async (req, url) => {
				const ref = url.searchParams.get('ref')
				if (!ref) throw new HttpError(400, 'Missing ?ref=')
				return graphicPayload(await getConfig(), ref, ctxOf(url))
			},
		],

		[
			'POST',
			/^\/api\/plan$/,
			async (req, url, body) => {
				const config = await getConfig()
				const { graphicDir, manifest } = await loadGraphic(config, body.ref, { ...ctxOf(url), strict: true })
				validateSchedule(body.schedule)
				const known = !!FORMATS[body.format]
				if (known && !graphicSupportsFormat(manifest, body.format, configuredFormats(config, body.ref))) throw new HttpError(400, unsupportedFormatMessage(manifest, body.format))
				const layout = known ? getFormat(body.format).layout : undefined
				const timing = await detectTiming({ graphicDir, manifest, data: body.data ?? defaultData(manifest), layout, log })
				let plan
				try {
					plan = planRender(manifest, { format: body.format, durationFrames: body.durationFrames, schedule: body.schedule ?? 'auto' }, planTiming(timing))
				} catch (e) {
					throw new HttpError(400, e.message)
				}
				const f = plan.format
				return {
					format: { id: f.id, layout: f.layout, frameRate: f.frameRate, sampleRate: f.sampleRate, interlaced: f.interlaced },
					durationFrames: plan.durationFrames,
					sampleCount: plan.sampleCount,
					schedule: plan.schedule,
					// Graphic time for each sample: the preview seeks to exactly what the renderer captures.
					timestamps: plan.timestamps,
					outAt: plan.outAt,
					outDuration: plan.outDuration,
					steps: plan.steps || [],
					stepCount: Number.isInteger(manifest.stepCount) ? manifest.stepCount : 1,
					mode: plan.mode,
					emulate: !!plan.emulate,
					timing,
				}
			},
		],

		[
			'POST',
			/^\/api\/jobs$/,
			async (req, url, body) => {
				const config = await getConfig()
				// No ?jobs=: the first jobs root that can be reached (NEXIS, else this computer).
				let jobsRef = url.searchParams.get('jobs')
				let choice = null
				if (!jobsRef) {
					choice = await chooseJobsRoot(config, ctxOf(url))
					jobsRef = choice.jobsRef
					if (choice.fallback) log(`[service] ${choice.preferred} can't be reached: new job saved in ${jobsRef}`)
				}
				const store = new JobStore(jobsFolder(config, jobsRef, ctxOf(url)))
				validateOutput(body)
				validateTail(body.tailFrames)
				let graphic = null
				let data = body.data
				if (body.graphic) {
					const { manifest } = await loadGraphic(config, body.graphic, { ...ctxOf(url), strict: true })
					graphic = { ref: body.graphic, id: manifest.id, version: manifest.version }
					data ??= defaultData(manifest)
				}
				const job = await store.create({ graphic, data: data ?? {}, format: body.format, durationFrames: body.durationFrames })
				const extra = {}
				if (body.tailFrames > 0) extra.tailFrames = body.tailFrames
				// Marked so the renderer can offer to move it to NEXIS once NEXIS is back.
				if (choice?.fallback) extra.savedLocallyFrom = choice.preferred
				if (Object.keys(extra).length) Object.assign(job, await store.update(job.jobId, extra))
				return { jobsRef, jobRef: `${jobsRef}:${job.jobId}`, job, savedLocally: !!choice?.fallback, preferredJobsRef: choice?.preferred ?? null }
			},
		],

		[
			'GET',
			/^\/api\/jobs\/([0-9A-Z]{26})$/,
			async (req, url, body, [id]) => {
				const { config, jobsRef, store } = await storeOf(url, id)
				// jobsRef: where the job actually is (the NLE may hold an older reference).
				return { ...(await jobInfo(store, id)), jobsRef, preferredJobsRef: config.jobsRoots?.[0] ?? null }
			},
		],

		[
			'PATCH',
			/^\/api\/jobs\/([0-9A-Z]{26})$/,
			async (req, url, body, [id]) => {
				const { config, store } = await storeOf(url, id)
				const patch = {}
				if (body.graphic !== undefined) {
					const { manifest } = await loadGraphic(config, body.graphic, { ...ctxOf(url), strict: true })
					patch.graphic = { ref: body.graphic, id: manifest.id, version: manifest.version }
				}
				for (const k of ['data', 'format', 'durationFrames', 'schedule', 'tailFrames']) if (body[k] !== undefined) patch[k] = body[k]
				validateOutput(patch, { partial: true })
				validateTail(patch.tailFrames)
				validateSchedule(patch.schedule)
				await store.update(id, patch)
				return jobInfo(store, id)
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/render$/,
			async (req, url, body, [id]) => {
				const { config, store } = await storeOf(url, id)
				await store.read(id)
				return startRender({ store, config, jobId: id, force: !!body.force, supersede: !!body.supersede, project: ctxOf(url).projectFile })
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/revert$/,
			async (req, url, body, [id]) => {
				if (!REVISION_RE.test(String(body.revision))) throw new HttpError(400, 'Invalid revision')
				const { store } = await storeOf(url, id)
				const info = await store.readRenderInfo(id, body.revision).catch(() => {
					throw new HttpError(404, `Revision ${body.revision} not found`)
				})
				const patch = { format: info.format, durationFrames: info.graphicFrames ?? info.frames, tailFrames: info.tailFrames ?? 0 }
				if (info.data !== undefined) patch.data = info.data
				if (info.jobSchedule !== undefined) patch.schedule = info.jobSchedule
				if (info.graphicRef) patch.graphic = { ref: info.graphicRef, id: info.graphic.id, version: info.graphic.version }
				await store.update(id, patch)
				await store.setCurrent(id, body.revision)
				await markRevisionUsed(path.join(store.jobDir(id), body.revision))
				return jobInfo(store, id)
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/edit$/,
			async (req, url, body, [id]) => {
				const { jobsRef, store } = await storeOf(url, id)
				await store.read(id)
				if (!hooks.openEditor) throw new HttpError(501, 'Editor not available')
				// The timeline frame at the NLE's playhead (a file the plug-in wrote), shown as a background.
				const background = body.background ? await validBackground(body.background) : null
				if (body.background && !background) log(`[service] ignored background ${body.background}`)
				await hooks.openEditor({
					jobsRef,
					jobId: id,
					project: ctxOf(url).projectFile,
					durationFrames: body.durationFrames,
					format: body.format,
					closeWhenDone: body.closeWhenDone ?? true,
					renderInBackground: !!body.renderInBackground,
					background,
				})
				// background: true = we own the file now (deleted when the editor closes).
				// renderInBackground: true = this renderer can close the editor on Save and render after it.
				return { ok: true, background: !!background && hooks.backgroundOf?.(id) === background, renderInBackground: !!body.renderInBackground }
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/reveal$/,
			async (req, url, body, [id]) => {
				const { store } = await storeOf(url, id)
				const dir = await store.currentDir(id)
				if (!dir) throw new HttpError(409, 'Nothing rendered yet')
				if (!hooks.reveal) throw new HttpError(501, 'Not available')
				// Only a real folder inside the jobs folder: Windows "opens" a missing "frames" by
				// running a "frames.cmd"/".exe" planted next to it (jobs folders can be shared).
				const frames = await realFolderInside(path.join(dir, 'frames'), store.root)
				if (!frames) throw new HttpError(404, 'The frames folder is missing')
				await hooks.reveal(frames)
				return { ok: true, dir: frames }
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/export$/,
			async (req, url, body, [id]) => {
				const { store } = await storeOf(url, id)
				const revision = body.revision || (await store.current(id))
				if (!revision) throw new HttpError(409, 'Nothing rendered yet')
				if (!REVISION_RE.test(String(revision))) throw new HttpError(400, 'Invalid revision')
				const info = await store.readRenderInfo(id, revision).catch(() => {
					throw new HttpError(404, `Revision ${revision} not found`)
				})
				// No destination given: ask the user (folder picker). Callers like plugins pass one.
				let destParent = body.dest
				if (destParent) noNetworkPath(destParent, 'dest')
				if (!destParent) {
					if (!hooks.chooseFolder) throw new HttpError(400, 'Missing "dest"')
					destParent = await hooks.chooseFolder({ jobId: id, title: 'Export frames to folder' })
					if (!destParent) return { cancelled: true }
				}
				await markRevisionUsed(path.join(store.jobDir(id), revision))
				const res = await exportRevision({ revisionDir: path.join(store.jobDir(id), revision), info, revision, destParent })
				if (body.reveal && hooks.reveal) await hooks.reveal(res.dir)
				return { ...res, revision }
			},
		],

		[
			'POST',
			/^\/api\/jobs\/([0-9A-Z]{26})\/lock$/,
			async (req, url, body, [id]) => {
				const { store } = await storeOf(url, id)
				return body.release ? (await store.unlock(id), { ok: true }) : store.lock(id, { owner: body.owner })
			},
		],

		// Rundowns (SPX .spxpack). body.file: the pack; without it the user is asked (file picker).
		[
			'POST',
			/^\/api\/rundowns\/import$/,
			async (req, url, body) => {
				let file = body.file
				if (file) noNetworkPath(file, 'file')
				if (!file) {
					if (!hooks.chooseFile) throw new HttpError(400, 'Missing "file"')
					file = await hooks.chooseFile({ title: 'Import SPX Pack', filters: [{ name: 'SPX pack', extensions: ['spxpack'] }] })
					if (!file) return { cancelled: true }
				}
				const config = await getConfig()
				try {
					const rundowns = await importRundownFile(config, file, ctxOf(url))
					log(`[rundowns] imported ${file}: ${rundowns.map((r) => `${r.id} (${r.items} items, ${r.missing} without graphic)`).join(', ')}`)
					hooks.rundownsChanged?.()
					return { rundowns }
				} catch (e) {
					if (e.code === 'ENOENT') throw new HttpError(404, `File not found: ${file}`)
					throw new HttpError(400, e.message)
				}
			},
		],

		['GET', /^\/api\/rundowns$/, async (req, url) => ({ rundowns: await listRundowns(await getConfig(), ctxOf(url)) })],

		[
			'GET',
			/^\/api\/rundowns\/([a-z0-9][a-z0-9._-]{0,80})$/,
			async (req, url, body, [id]) => {
				const found = await findRundown(await getConfig(), id, url.searchParams.get('jobs'), ctxOf(url))
				if (!found) throw new HttpError(404, `No rundown ${id}`)
				return { jobsRef: found.jobsRef, rundown: found.rundown }
			},
		],

		// Remove an imported rundown (for everyone using that jobs folder). Graphics made from it keep
		// working; see RundownStore.remove.
		[
			'DELETE',
			/^\/api\/rundowns\/([a-z0-9][a-z0-9._-]{0,80})$/,
			async (req, url, body, [id]) => {
				const found = await findRundown(await getConfig(), id, url.searchParams.get('jobs'), ctxOf(url))
				if (!found) throw new HttpError(404, `No rundown ${id}`)
				const { keptTemplates } = await found.store.remove(id)
				log(`[rundowns] removed ${id} from ${found.jobsRef}${keptTemplates ? ' (kept its templates: graphics use them)' : ''}`)
				hooks.rundownsChanged?.()
				return { ok: true, jobsRef: found.jobsRef, keptTemplates }
			},
		],

		[
			'POST',
			/^\/api\/rundowns\/([a-z0-9][a-z0-9._-]{0,80})\/used$/,
			async (req, url, body, [id]) => {
				if (!body.itemId || !body.jobId) throw new HttpError(400, 'Missing "itemId" or "jobId"')
				const found = await findRundown(await getConfig(), id, url.searchParams.get('jobs'), ctxOf(url))
				if (!found) throw new HttpError(404, `No rundown ${id}`)
				const item = await found.store.markUsed(id, String(body.itemId), { jobsRef: body.jobsRef ?? null, jobId: String(body.jobId) })
				return { jobsRef: found.jobsRef, item }
			},
		],

		// A rundown as DaVinci Resolve OGraf titles (resolve-titles.js), in a new folder in the jobs
		// folder the rundown is in (not settable here). Resolve's script puts them in a Media Pool bin.
		[
			'POST',
			/^\/api\/rundowns\/([a-z0-9][a-z0-9._-]{0,80})\/resolve-bin$/,
			async (req, url, body, [id]) => {
				const config = await getConfig()
				const found = await findRundown(config, id, url.searchParams.get('jobs'), ctxOf(url))
				if (!found) throw new HttpError(404, `No rundown ${id}`)
				if (body.format) {
					try {
						getFormat(body.format)
					} catch {
						throw new HttpError(400, `Unknown format ${body.format}`)
					}
				}
				const seconds = body.seconds === undefined ? undefined : Number(body.seconds)
				if (seconds !== undefined && !(Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600)) throw new HttpError(400, '"seconds" must be 1-3600')
				try {
					return await exportResolveTitles({ config, rundown: found.rundown, rundownRoot: found.store.root, format: body.format || undefined, seconds, ctx: ctxOf(url) })
				} catch (e) {
					throw new HttpError(409, e.message)
				}
			},
		],

		// OGraf_SPX_Import.py up to 1.3.3 asks for titles in Effects > Titles: say what to do instead.
		[
			'POST',
			/^\/api\/rundowns\/[^/]+\/resolve-titles$/,
			async () => {
				throw new HttpError(410, 'This OGraf_SPX_Import.py is older than the OGraf renderer. Install the script from the same release as the renderer.')
			},
		],

		[
			'GET',
			/^\/api\/tasks\/([0-9A-Z]{26})$/,
			async (req, url, body, [id]) => {
				const t = queue.get(id)
				if (!t) throw new HttpError(404, 'Unknown task')
				return t
			},
		],

		[
			'POST',
			/^\/api\/tasks\/([0-9A-Z]{26})\/cancel$/,
			async (req, url, body, [id]) => {
				const t = queue.cancel(id)
				if (!t) throw new HttpError(404, 'Unknown task')
				return t
			},
		],
	]

	if (hooks.debugRoutes) routes.push(...hooks.debugRoutes(HttpError))

	// The editor's preview: the runtime page and graphic folders on their own port (another origin),
	// with no /api. Graphic code runs there, so it can't read the editor's token or call the API.
	const preview = await startStaticServer(
		{ '/runtime/': RUNTIME_DIR },
		{
			resolve: (p) => {
				const g = /^\/g\/([0-9a-f]{16})\/(.*)$/.exec(p)
				const dir = g && graphicDirs.get(g[1])
				return dir ? [dir, g[2]] : null
			},
		}
	)

	const server = http.createServer(async (req, res) => {
		const host = (req.headers.host || '').toLowerCase()
		if (host !== `127.0.0.1:${actualPort}` && host !== `localhost:${actualPort}`) {
			res.writeHead(421).end() // DNS-rebinding guard
			return
		}
		let url
		try {
			url = new URL(req.url, `http://${host}`)
			url.pathname = decodeURIComponent(url.pathname)
		} catch {
			res.writeHead(400).end()
			return
		}
		const p = url.pathname

		// Static: editor UI and registered graphic folders (thumbnails, manifests). Graphic *code* never
		// runs on this origin: the editor's preview loads the runtime from the preview server.
		if (req.method === 'GET' && p.startsWith('/ui/')) return serveFile(res, UI_DIR, p.slice(4))
		const g = /^\/g\/([0-9a-f]{16})\/(.*)$/.exec(p)
		if (req.method === 'GET' && g) {
			const dir = graphicDirs.get(g[1])
			if (!dir) return res.writeHead(404).end()
			return serveFile(res, dir, g[2])
		}

		if (!p.startsWith('/api/')) return res.writeHead(404).end()
		if (p !== '/api/health') {
			const given = req.headers['x-ograf-token'] // header only: a token in a URL can leak (history, referrers, logs)
			const ok = typeof given === 'string' && given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))
			if (!ok) return sendJson(res, 401, { error: 'Missing or invalid token' })
		}

		// The timeline frame of a job's open editor (an image, not JSON).
		const bg = /^\/api\/jobs\/([0-9A-Z]{26})\/background$/.exec(p)
		if (bg && req.method === 'GET') {
			const file = hooks.backgroundOf?.(bg[1])
			if (!file) return sendJson(res, 404, { error: 'No timeline frame' })
			return serveFile(res, path.dirname(file), path.basename(file))
		}

		for (const [method, re, handler] of routes) {
			const m = re.exec(p)
			if (!m || method !== req.method) continue
			try {
				const body = method === 'GET' ? {} : await readBody(req)
				sendJson(res, 200, await handler(req, url, body, m.slice(1)))
			} catch (e) {
				const status = e.status || (e.code === 'ENOENT' ? 404 : 500)
				if (status === 500) log(`[service] ${req.method} ${p}: ${e.stack}`)
				sendJson(res, status, { error: e.message })
			}
			return
		}
		sendJson(res, 404, { error: 'Not found' })
	})

	const config = await getConfig()
	const wanted = port ?? config.servicePort ?? DEFAULT_PORT
	const infoFile = serviceInfoPath(configPath)
	// A renderer that was killed leaves its service.json (old token) behind. Remove it before we answer on
	// the same port, so no client pairs our /api/health with a stale token. Not when another renderer
	// still owns the port: listen fails below and its file must stay.
	const stale = await fs.readFile(infoFile, 'utf8').then(JSON.parse, () => null)
	if (stale?.pid && stale.pid !== process.pid && !processAlive(stale.pid)) await fs.rm(infoFile, { force: true }).catch(() => {})
	await new Promise((resolve, reject) => {
		server.once('error', (e) =>
			reject(e.code === 'EADDRINUSE' ? new Error(`Port ${wanted} is in use (set "servicePort" in ${configPath})`) : e)
		)
		server.listen(wanted, '127.0.0.1', resolve)
	})
	const actualPort = server.address().port
	const url = `http://127.0.0.1:${actualPort}`

	// The token protects the API: service.json is for this user only (security-test.md R6).
	await makePrivateDir(path.dirname(infoFile))
	await writeFileAtomic(infoFile, JSON.stringify({ url, port: actualPort, token, pid: process.pid, version: SERVICE_VERSION, started: new Date().toISOString() }, null, 2), { mode: 0o600 })

	return {
		url,
		port: actualPort,
		token,
		queue,
		registerGraphic,
		previewUrl: preview.url,
		/** A jobs folder named by path that this app opened itself (command line): requests may use it. */
		allowJobsFolder: (dir) => allowedJobsFolders.add(folderKey(dir)),
		async close() {
			await preview.close()
			await new Promise((r) => server.close(r))
			try {
				const cur = JSON.parse(await fs.readFile(infoFile, 'utf8'))
				if (cur.pid === process.pid) await fs.rm(infoFile, { force: true })
			} catch {}
		},
	}
}
