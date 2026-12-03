// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import os from 'node:os'
import path from 'node:path'
import {
	readManifest,
	checkRenderable,
	planRender,
	renderHash,
	resolveRef,
	resolveConfiguredRef,
	splitGraphicRef,
	RENDERER_ABI,
	getFormat,
	graphicSupportsFormat,
	unsupportedFormatMessage,
	configuredFormats,
	dataText,
} from '@ograf-nle/core'
import { renderToDir, appendTail } from './capture.js'
import { detectTiming, planTiming } from './timing.js'

/** A graphic's length: at most 2 hours at 50p. */
export const MAX_DURATION_FRAMES = 360000
/** Transparent frames after the graphic (room to drag an NLE clip longer). At most 10 minutes at 50p. */
export const MAX_TAIL_FRAMES = 30000

/**
 * The frame counts to render, from job.json or render.json: files in a shared jobs folder that
 * others may write. Huge numbers would fill memory (the schedule) or the disk (tail frames), so
 * they get the same limits as the API (security-test.md R4). Throws if out of range.
 */
export function checkFrameCounts({ durationFrames, tailFrames }, source) {
	if (!(Number.isInteger(durationFrames) && durationFrames >= 1 && durationFrames <= MAX_DURATION_FRAMES))
		throw new Error(`${source}: the length must be 1 to ${MAX_DURATION_FRAMES} frames`)
	if (tailFrames !== undefined && tailFrames !== null && !(Number.isInteger(tailFrames) && tailFrames >= 0 && tailFrames <= MAX_TAIL_FRAMES))
		throw new Error(`${source}: tailFrames must be 0 to ${MAX_TAIL_FRAMES}`)
}

/**
 * strict: the ref comes from a request or a job file (which other people may write): only graphics
 * in configured folders (resolveConfiguredRef). The command-line tool may name any folder.
 */
export async function loadGraphic(config, graphicRef, opts = {}) {
	const { ref, manifestFile } = splitGraphicRef(graphicRef)
	const graphicDir = opts.strict ? resolveConfiguredRef(config, ref, opts) : resolveRef(config, ref, opts)
	const { manifest } = await readManifest(graphicDir, manifestFile)
	const problems = checkRenderable(manifest)
	if (problems.length) throw new Error(`Graphic cannot be rendered: ${problems.join(' ')}`)
	return { graphicDir, manifest }
}

/**
 * Restore an archived revision (JobStore.archiveRevision): render it again from its render.json,
 * the inputs it was made from (not the job as it is now), into the same folder, so NLE clips
 * pointing at it find their frames again. The graphic must still be in a library. If the graphic
 * has changed since, the frames are made with the graphic as it is now, and `changed` says so.
 * Returns { revision, dir, changed, info }, or { busy: true } when another restore of it runs.
 */
export async function restoreRevision({ store, jobId, revision, config, onProgress, log = () => {}, signal, projectFile, strictRefs = false }) {
	const old = await store.readRenderInfo(jobId, revision)
	if (!(await store.isArchived(jobId, revision))) return { revision, dir: path.join(store.jobDir(jobId), revision), changed: false, info: old, notArchived: true }
	const job = await store.read(jobId)
	const recipe = {
		graphic: { ref: old.graphicRef },
		data: old.data,
		format: old.format,
		durationFrames: old.graphicFrames ?? old.frames,
		schedule: old.jobSchedule ?? 'auto',
		tailFrames: old.tailFrames > 0 ? old.tailFrames : 0,
		created: job.created,
	}
	checkFrameCounts({ durationFrames: recipe.durationFrames, tailFrames: old.tailFrames }, `${revision}/render.json`)
	const { graphicDir, manifest } = await loadGraphic(config, old.graphicRef, { projectFile, strict: strictRefs })
	const timing = planTiming(old.timing)
	const hash = renderHash(recipe, manifest, timing)
	const changed = hash !== old.hash
	if (changed) log(`[restore] ${jobId}/${revision}: the graphic has changed since it was rendered (${old.graphic?.version} -> ${manifest.version}); restoring with the graphic as it is now`)

	const tmp = await store.beginRestore(jobId, revision)
	if (!tmp) return { busy: true, revision }
	const t0 = Date.now()
	try {
		const plan = planRender(manifest, recipe, timing)
		const result = await renderToDir({ graphicDir, manifest, data: recipe.data, plan, outDir: tmp.dir, onProgress, log, signal, epochMs: Date.parse(job.created) || undefined })
		await appendTail({ outDir: tmp.dir, plan, tailFrames: recipe.tailFrames })
		const info = {
			...old,
			...(changed ? { hash, graphic: { id: manifest.id, version: manifest.version, name: manifest.name } } : {}),
			frames: result.frames + recipe.tailFrames,
			graphicFrames: result.frames,
			samples: result.samples,
			uniqueSamples: result.uniqueSamples,
			restoredAt: new Date().toISOString(),
			restoredBy: `${os.userInfo().username}@${os.hostname()}`,
			restoreMs: Date.now() - t0,
			...(changed ? { restoredFrom: { hash: old.hash, graphicVersion: old.graphic?.version ?? null } } : {}),
		}
		const dir = await store.commitRestore(jobId, revision, info)
		log(`[restore] ${jobId}/${revision}: ${info.frames} frames in ${Math.round(info.restoreMs / 1000)} s`)
		return { revision, dir, changed, info }
	} catch (e) {
		await store.abortRestore(jobId, revision).catch(() => {})
		throw e
	}
}

/**
 * Render a job into a new revision (or reuse an identical existing one) and make it current.
 * Returns { revision, reused, dir, info }.
 */
export async function renderJob({ store, jobId, config, force = false, onProgress, log, signal, projectFile, strictRefs = false }) {
	const job = await store.read(jobId)
	if (!job.graphic?.ref) throw new Error('Job has no graphic selected yet (open it in the editor first)')
	checkFrameCounts(job, 'job.json')
	const { graphicDir, manifest } = await loadGraphic(config, job.graphic.ref, { projectFile, strict: strictRefs })
	if (!graphicSupportsFormat(manifest, job.format, configuredFormats(config, job.graphic.ref))) throw new Error(unsupportedFormatMessage(manifest, job.format))
	const timing = await detectTiming({ graphicDir, manifest, data: job.data, layout: getFormat(job.format).layout, log })
	const hash = renderHash(job, manifest, planTiming(timing))

	if (!force) {
		const existing = await store.findRevisionByHash(jobId, hash)
		if (existing) {
			await store.setCurrent(jobId, existing)
			return { revision: existing, reused: true, dir: await store.currentDir(jobId), info: await store.readRenderInfo(jobId, existing) }
		}
	}

	const plan = planRender(manifest, job, planTiming(timing))
	const rev = await store.beginRevision(jobId)
	const t0 = Date.now()
	try {
		const epochMs = Date.parse(job.created) || undefined // emulated graphics: their clock starts at job creation
		const result = await renderToDir({ graphicDir, manifest, data: job.data, plan, outDir: rev.dir, onProgress, log, signal, epochMs })
		const tailFrames = job.tailFrames > 0 ? job.tailFrames : 0
		await appendTail({ outDir: rev.dir, plan, tailFrames })
		const f = plan.format
		const info = {
			hash,
			rendererAbi: RENDERER_ABI,
			graphic: { id: manifest.id, version: manifest.version, name: manifest.name },
			graphicRef: job.graphic.ref,
			data: job.data, // lets the editor restore the form when reverting to this revision
			text: dataText(job.data, manifest), // names the content in labels (NLE clip, recent jobs)
			format: f.id,
			width: f.width,
			height: f.height,
			frameRate: f.frameRate,
			interlaced: f.interlaced,
			fieldOrder: f.interlaced ? f.fieldOrder : null,
			// frames counts every file in frames/; the graphic is the first graphicFrames, then tailFrames
			// transparent frames (room to drag the NLE clip longer).
			frames: result.frames + tailFrames,
			graphicFrames: result.frames,
			tailFrames,
			samples: result.samples,
			uniqueSamples: result.uniqueSamples,
			framesPattern: 'frames/%06d.png',
			fieldsPattern: f.interlaced ? 'fields/%06d.png' : null,
			schedule: plan.schedule,
			outAt: plan.outAt,
			jobSchedule: job.schedule ?? 'auto', // restores the out marker when reverting to this revision
			timing,
			emulated: !!plan.emulate,
			alpha: 'straight',
			colorSpace: 'sRGB',
			renderedAt: new Date().toISOString(),
			renderedBy: `${os.userInfo().username}@${os.hostname()}`,
			renderMs: Date.now() - t0,
		}
		const dir = await store.commitRevision(jobId, rev.name, info)
		return { revision: rev.name, reused: false, dir, info }
	} catch (e) {
		await store.abortRevision(jobId, rev.name).catch(() => {})
		throw e
	}
}
