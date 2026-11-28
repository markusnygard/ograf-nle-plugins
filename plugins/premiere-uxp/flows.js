// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * What the panel's buttons do. Premiere (pp) and the service client (svc) are passed in,
 * so these flows run against fakes in Node tests.
 *
 * settings: { jobsRoot, format ('auto' | id), durationFrames, videoTrack (1-based) }
 */

const core = require('./core.js')

function queryFor(settings, projectPath) {
	return { jobs: settings.jobsRoot || undefined, project: projectPath || undefined }
}

/**
 * The format to render in: Settings, else the sequence's, else the same size at the closest
 * OGraf rate (a 23.976 fps sequence gets 1080p25; the panel says so, see rateWarning in main.js).
 */
function resolveFormat(settings, seq) {
	if (settings.format && settings.format !== 'auto') return settings.format
	const f = core.formatFromSequence(seq) || core.nearestFormat(seq)
	if (!f) {
		throw new Error(
			`OGraf renders 1920×1080, 3840×2160, 1080×1920 and 1080×1080; this sequence is ${seq.width}×${seq.height}. Pick a format in Settings.`
		)
	}
	return f
}

/** Import the job's current revision, interpret it, tag it and name it. Returns the project item. */
async function importRevision({ pp, project, info, jobRef, log }) {
	const r = info.render
	const framePath = core.firstFramePath(info.currentDir)
	log(`Importing ${framePath}`)
	const clip = await pp.importFrames(project, framePath)
	await pp.interpret(project, clip, { fps: r.frameRate[0] / r.frameRate[1], upperFieldFirst: !!r.interlaced && r.fieldOrder !== 'lower' })
	try {
		await pp.writeJobRef(project, clip, jobRef)
	} catch (e) {
		log(`Could not store the job in metadata (${e?.message || e}); the clip name carries it instead.`)
	}
	await pp.rename(project, clip, core.clipLabel({ graphicName: r.graphic?.name || r.graphic?.id, data: r.data, jobRef }))
	return clip
}

/** Open the editor for a job and wait until it closes. Refuses if someone already has it open. */
async function editAndWait({ svc, jobId, query, durationFrames, format, log, cancel }) {
	const before = await svc.api('GET', `/api/jobs/${jobId}`, undefined, query)
	if (core.lockIsLive(before.lock)) {
		throw new Error(`This graphic is already open in an editor (${before.lock.owner}). Close it there first.`)
	}
	await svc.api('POST', `/api/jobs/${jobId}/edit`, { durationFrames, format }, query)
	log('Editor open. Save & Render there; this panel continues when the editor closes.')
	const after = await svc.waitEditorClosed(jobId, query, { cancel })
	return { before, after, changed: !!after.current && after.current !== before.current }
}

/** "Add graphic": draft job → editor → import → place at the playhead (captured when the button was pressed). */
async function addGraphic({ svc, pp, settings, log, cancel }) {
	const seq = await pp.sequenceInfo()
	const format = resolveFormat(settings, seq)
	const at = seq.playhead
	const track = Math.max(1, settings.videoTrack | 0) - 1
	const query = queryFor(settings, seq.projectPath)

	const created = await svc.api('POST', '/api/jobs', { format, durationFrames: settings.durationFrames }, query)
	const jobRef = created.jobRef
	log(`New graphic ${jobRef} (${format}, ${settings.durationFrames} frames)`)

	const { after, changed } = await editAndWait({ svc, jobId: created.job.jobId, query, durationFrames: settings.durationFrames, format, log, cancel })
	if (!changed) {
		log('The editor closed without a render; nothing was placed.')
		return { placed: false, jobRef }
	}
	const clip = await importRevision({ pp, project: seq.project, info: after, jobRef, log })
	await pp.place(seq.project, seq.sequence, clip, at, track)
	log(`Placed on V${track + 1} at ${at.seconds.toFixed(2)} s (${after.current}, ${after.render.frames} frames).`)
	return { placed: true, jobRef, revision: after.current }
}

/** Work out which job a selected clip belongs to: metadata, then the name tag, then the frame path. */
async function identify({ pp, sel, settings, svc, projectPath }) {
	const fromMeta = core.parseJobRef(await pp.readJobRef(sel.clip))
	if (fromMeta) return { ...fromMeta, source: 'metadata' }
	const fromName = core.jobRefFromName(sel.name)
	if (fromName) return { ...fromName, source: 'name' }
	const jobId = core.jobIdFromMediaPath(sel.mediaPath)
	if (jobId) {
		let alias = settings.jobsRoot
		if (!alias) alias = (await svc.api('GET', '/api/config', undefined, { project: projectPath })).defaultJobsRoot
		if (alias) return { alias, jobId, ref: `${alias}:${jobId}`, source: 'path' }
	}
	return null
}

/** "Edit": selected clip → editor (with the clip's current length) → relink to the new revision. */
async function editSelected({ svc, pp, settings, log, cancel }) {
	const seq = await pp.sequenceInfo()
	const selected = await pp.selectedClips()
	if (!selected.length) throw new Error('Select an OGraf clip in the timeline first.')
	let sel = null
	let id = null
	for (const s of selected) {
		id = await identify({ pp, sel: s, settings, svc, projectPath: seq.projectPath })
		if (id) {
			sel = s
			break
		}
	}
	if (!sel) throw new Error('The selected clip is not an OGraf graphic.')

	const query = { jobs: id.alias, project: seq.projectPath || undefined }
	const job = (await svc.api('GET', `/api/jobs/${id.jobId}`, undefined, query)).job
	const clipFrames = core.secondsToFrames(sel.duration.seconds, core.formatFps(job.format) || seq.fps)
	log(`Editing ${id.ref} (found via ${id.source}); clip is ${clipFrames} frames.`)
	const { after, changed } = await editAndWait({ svc, jobId: id.jobId, query, durationFrames: clipFrames, format: job.format, log, cancel })
	if (!changed) {
		log('No new revision; the clip is unchanged.')
		return { changed: false }
	}

	return replaceClip({ pp, sel, seqFps: seq.fps, after, jobRef: id.ref, log })
}

/** The graphic's length in a render (without the transparent tail frames). */
const graphicFrames = (r) => r.graphicFrames ?? r.frames
const renderFps = (r) => r.frameRate[0] / r.frameRate[1]
/** The shortest graphic the panel renders (a single frame would import as a 5 s still). */
const MIN_FRAMES = 2

/**
 * How close a clip's length must be to its graphic's to count as the same. Premiere cuts clip edges
 * down to the sequence's frames, so a 25p graphic in a 30 fps sequence lands up to 0.8 of a sequence
 * frame short. Just under one sequence frame: a trim by one frame still counts.
 */
function tolerance(seqFps) {
	return 0.97 / (seqFps > 0 ? seqFps : 25)
}

/** The bin item for a revision: the one already imported (same frames folder), or a new import. */
async function revisionClip({ pp, project, info, jobRef, log }) {
	if (typeof pp.findClipByMediaPath === 'function') {
		const existing = await pp.findClipByMediaPath(project, core.firstFramePath(info.currentDir))
		if (existing) return existing
	}
	return importRevision({ pp, project, info, jobRef, log })
}

/**
 * Put a revision on the timeline in place of sel (an OGraf clip or the placeholder): same start, same
 * track, the graphic's length. Import and overwrite only; media already on the timeline is never
 * relinked (Premiere 27.0 stretched relinked clips and crashed after a relink).
 *
 * The bin item's out point is set at the end of the graphic, so the transparent tail after it stays
 * available: the editor can drag the clip longer, and trim sync re-renders it at the new length.
 * The old clip is first shortened to one sequence frame, so the overwrite covers all of it (lengths
 * don't match exactly when the graphic's frame rate differs from the sequence's).
 */
async function replaceClip({ pp, sel, seqFps, after, jobRef, log }) {
	const r = after.render
	const fps = renderFps(r)
	const frames = graphicFrames(r)
	const project = sel.project
	const clip = await revisionClip({ pp, project, info: after, jobRef, log })
	try {
		await ensureFrameRate({ pp, project, clip, render: r, log })
	} catch (e) {
		log(`Warning: could not set the frame rate of the bin item (${e.message}); placing it anyway.`)
	}
	// Without an out point the overwrite would place the tail too, over whatever follows on the track.
	if (r.tailFrames > 0) await pp.setSourceRange(project, clip, frames / fps)

	const oldSeconds = sel.duration.seconds
	await pp.setTrackItemLength(project, sel, 1, seqFps || fps)
	log(`Placing ${after.current} on V${sel.trackIndex + 1} at ${sel.start.seconds.toFixed(2)} s…`)
	let how
	try {
		how = await pp.place(project, sel.sequence, clip, sel.start, sel.trackIndex)
	} catch (e) {
		await pp.setTrackItemLength(project, sel, oldSeconds, 1).catch(() => {}) // give the old clip its length back
		throw e
	}
	if (how?.failed?.length) log(`Placed (${how.how}) after Premiere refused: ${how.failed.join('; ')}.`)
	const placed = await checkPlaced({ pp, sel, seqFps, frames, fps, mediaFrames: r.frames, log })
	const newFrames = core.firstFramePath(after.currentDir)
	if (placed && placed.mediaPath && !(core.samePath(placed.mediaPath, newFrames) || core.sameFramesDir(placed.mediaPath, newFrames))) {
		throw new Error(`Premiere did not replace the clip: V${sel.trackIndex + 1} at ${sel.start.seconds.toFixed(2)} s still shows ${placed.mediaPath}. The new revision is in the bin; drag it over the old clip.`)
	}
	log(`Clip replaced with ${after.current} (${frames} frames = ${(frames / fps).toFixed(2)} s${r.tailFrames ? `, can be dragged ${(r.tailFrames / fps).toFixed(0)} s longer` : ''}).`)
	await removeUnusedRevisions({ pp, project, jobId: core.parseJobRef(jobRef)?.jobId, keep: newFrames, log })
	return { changed: true, revision: after.current, replaced: true, sel: placed }
}

/**
 * Replace leaves the old revision in the bin. Remove this job's revisions that no sequence in the
 * project uses any more (other media and other jobs are never touched). Never fails the replace.
 */
async function removeUnusedRevisions({ pp, project, jobId, keep, log }) {
	if (!jobId || typeof pp.jobItems !== 'function' || typeof pp.removeItems !== 'function') {
		log(`Note: bin tidy skipped (${jobId ? 'Premiere module without bin functions' : 'no job id'}).`)
		return
	}
	try {
		const items = await pp.jobItems(project, jobId)
		const used = await pp.usedMediaPaths(project)
		const isUsed = (p) => used.some((u) => core.samePath(u, p) || core.sameFramesDir(u, p))
		const unused = items.filter((it) => !core.sameFramesDir(it.mediaPath, keep) && !core.samePath(it.mediaPath, keep) && !isUsed(it.mediaPath))
		const revOf = (p) => (/rev-\d+/i.exec(p) || [p])[0]
		const usedRevs = [...new Set(used.filter((u) => core.jobIdFromMediaPath(u) === String(jobId).toUpperCase()).map(revOf))]
		log(`Bin: ${items.length} item(s) of this graphic (${items.map((it) => revOf(it.mediaPath)).join(', ') || 'none'}); in use: ${usedRevs.join(', ') || 'none'} (${used.length} clips read from the sequences).`)
		if (!unused.length) return
		await pp.removeItems(project, unused.map((it) => it.clip))
		log(`Removed ${unused.length} unused revision${unused.length === 1 ? '' : 's'} of this graphic from the bin.`)
	} catch (e) {
		log(`Note: could not tidy the bin (${e?.message || e}).`)
	}
}

/**
 * The bin item must read the frames at the render's rate. If Premiere reads them at another rate the
 * clip plays slowed down or sped up, and the end of the graphic (the out animation) is cut off.
 */
async function ensureFrameRate({ pp, project, clip, render, log }) {
	if (typeof pp.readInterpretation !== 'function') return
	const fps = render.frameRate[0] / render.frameRate[1]
	let got
	try {
		got = (await pp.readInterpretation(clip)).fps
	} catch {
		return
	}
	if (Math.abs(got - fps) < 0.01) return
	log(`The bin item reads the frames at ${got} fps, not ${fps}; setting ${fps} fps.`)
	await pp.interpret(project, clip, { fps, upperFieldFirst: !!render.interlaced && render.fieldOrder !== 'lower' })
	await waitForFrameRate(pp, clip, fps, log)
}

/**
 * After the overwrite: find the new clip and log what Premiere shows. Never edits it (fitting a just
 * placed clip crashed Premiere once). Returns the new clip (selectedClips() shape) or null.
 */
async function checkPlaced({ pp, sel, seqFps, frames, fps, mediaFrames, log }) {
	if (typeof pp.trackItemAt !== 'function') return null
	let placed
	try {
		placed = await pp.trackItemAt(sel.project, sel.sequence, sel.trackIndex, sel.start)
	} catch (e) {
		log(`Could not find the new clip on the timeline (${e.message}).`)
		return null
	}
	if (!placed) {
		log(`Could not find the new clip on V${sel.trackIndex + 1} at ${sel.start.seconds.toFixed(2)} s.`)
		return null
	}
	const f = (x) => core.secondsToFrames(x.seconds, fps)
	let rate = ''
	try {
		if (typeof pp.readInterpretation === 'function') rate = `, bin item at ${(await pp.readInterpretation(placed.clip)).fps} fps`
	} catch {}
	log(`On the timeline: ${f(placed.duration)} frames, media frames ${f(placed.inPoint)}–${f(placed.inPoint) + f(placed.duration) - 1} of 0–${mediaFrames - 1}${rate}.`)
	const tol = tolerance(seqFps)
	if (Math.abs(placed.duration.seconds - frames / fps) > tol || placed.inPoint.seconds > tol) {
		log(`Warning: the new clip doesn't show exactly the graphic's ${frames} frames.`)
	}
	return placed
}

/** Diagnostics for the log: where the clip sits and which part of its media it shows. Returns the timing. */
async function logTiming(pp, sel, fps, log, label) {
	if (typeof pp.refreshTiming !== 'function') return null
	try {
		const t = await pp.refreshTiming(sel)
		const f = (x) => core.secondsToFrames(x.seconds, fps)
		log(`Clip ${label}: starts at ${t.start.seconds.toFixed(2)} s, ${f(t.duration)} frames, shows media frames ${f(t.inPoint)}–${f(t.inPoint) + f(t.duration) - 1}.`)
		return t
	} catch {
		return null
	}
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * After a relink Premiere may briefly read the new frames at another rate; changing it back to ours
 * rescales clips that use it. Wait until the interpretation reads back our rate before fitting.
 */
async function waitForFrameRate(pp, clip, fps, log, { tries = 10, ms = 150 } = {}) {
	if (typeof pp.readInterpretation !== 'function') return
	let got = null
	for (let i = 0; i < tries; i++) {
		try {
			got = (await pp.readInterpretation(clip)).fps
		} catch {
			return
		}
		if (Math.abs(got - fps) < 0.01) return
		await pause(ms)
	}
	log(`Warning: Premiere still reads the frames at ${got} fps, not ${fps}.`)
}

// ---------------------------------------------------------------- Selection-driven panel

/**
 * What the timeline selection means for the panel:
 *   none        nothing selected
 *   placeholder an "OGraf graphic" placeholder: pick a graphic, fill in, render
 *   graphic     a rendered OGraf clip: its job, graphic schema and current values
 *   other       clips that aren't OGraf
 * selected: pp.selectedClips() result, when the caller already has it.
 */
async function describeSelection({ pp, svc, settings, selected }) {
	selected = selected ?? (await pp.selectedClips())
	if (!selected.length) return { kind: 'none' }
	const seq = await pp.sequenceInfo()
	// Lengths are counted in the graphic's frames, which may differ from the sequence's (a 25p
	// graphic in a 30 fps sequence): a 10 s clip is 250 graphic frames, not 300.
	const framesOf = (sel, fps) => core.secondsToFrames(sel.duration.seconds, fps)

	const ph = selected.find((s) => core.isPlaceholder(s.mediaPath))
	if (ph) {
		let fps = seq.fps
		try {
			fps = core.formatFps(resolveFormat(settings, seq)) || seq.fps
		} catch {} // no matching format: the picker says so
		return { kind: 'placeholder', sel: ph, seq, fps, clipFrames: framesOf(ph, fps) }
	}

	for (const sel of selected) {
		const id = await identify({ pp, sel, settings, svc, projectPath: seq.projectPath })
		if (!id) continue
		const query = { jobs: id.alias, project: seq.projectPath || undefined }
		const info = await svc.api('GET', `/api/jobs/${id.jobId}`, undefined, query)
		let graphic = null
		let graphicError = null
		const ref = info.job.graphic?.ref
		if (ref) {
			try {
				graphic = await svc.api('GET', '/api/graphic', undefined, { ref, project: seq.projectPath || undefined })
			} catch (e) {
				graphicError = e.message
			}
		} else {
			graphicError = 'This job has no graphic yet.'
		}
		const r = info.render
		const fps = r ? r.frameRate[0] / r.frameRate[1] : core.formatFps(info.job.format) || seq.fps
		return { kind: 'graphic', sel, seq, fps, id, query, info, graphic, graphicError, clipFrames: framesOf(sel, fps) }
	}
	return { kind: 'other', count: selected.length }
}

/** Put the placeholder in the bin (if missing) and drop it at the playhead on the settings track. */
async function placePlaceholder({ pp, settings, log }) {
	const seq = await pp.sequenceInfo()
	const { clip, created } = await pp.ensurePlaceholder(seq.project)
	if (created) log(`Added "${core.PLACEHOLDER_NAME}" to the project bin.`)
	const track = Math.max(1, settings.videoTrack | 0) - 1
	await pp.place(seq.project, seq.sequence, clip, seq.playhead, track)
	log(`Placed a placeholder on V${track + 1} at ${seq.playhead.seconds.toFixed(2)} s. Trim it to length, then pick a graphic.`)
}

const isOGrafClip = (c) => !!(c && (core.jobIdFromMediaPath(c.mediaPath) || core.jobRefFromName(c.name)))

/**
 * A render that finished after its spot on the timeline was taken or removed: put the graphic in
 * the project bin only, and say so (thrown, so the panel shows it).
 */
async function binOnly({ pp, project, info, jobRef, log, why }) {
	const clip = await revisionClip({ pp, project, info, jobRef, log })
	throw new Error(`${why} The graphic is in the project bin ("${clip?.name || jobRef}"): drag it onto the timeline.`)
}

/**
 * Background rendering, step 1 for a placeholder: new job with this graphic and data, render queued.
 * Returns at once with { jobRef, taskId, apply }. apply() (after the render is done) overwrites the
 * placeholder where it is now: it may have been moved meanwhile; if it is gone, the graphic goes to
 * the bin only. rundown: { id, jobsRef, itemId } when picked from a rundown (ticked as used).
 */
async function startPlaceholderRender({ svc, pp, settings, target, graphicRef, data, durationFrames, tailFrames = 0, rundown, log }) {
	const { sel, seq } = target
	const format = resolveFormat(settings, seq)
	const frames = durationFrames > 0 ? durationFrames : target.clipFrames
	if (frames < MIN_FRAMES) throw new Error(`A graphic must be at least ${MIN_FRAMES} frames long.`)
	const query = queryFor(settings, seq.projectPath)
	const created = await svc.api('POST', '/api/jobs', { format, durationFrames: frames, tailFrames, graphic: graphicRef, data }, query)
	log(`New graphic ${created.jobRef} (${format}, ${frames} frames). Rendering…`)
	const task = await svc.api('POST', `/api/jobs/${created.job.jobId}/render`, {}, query)

	const apply = async () => {
		const info = await svc.api('GET', `/api/jobs/${created.job.jobId}`, undefined, query)
		const now = await placeholderNow({ pp, sel })
		if (!now) return binOnly({ pp, project: sel.project, info, jobRef: created.jobRef, log, why: 'The placeholder is no longer on the timeline.' })
		if (Math.abs(now.start.seconds - sel.start.seconds) > 0.001 || now.trackIndex !== sel.trackIndex) {
			log(`The placeholder was moved to V${now.trackIndex + 1} at ${now.start.seconds.toFixed(2)} s; placing the graphic there.`)
		}
		const res = await replaceClip({ pp, sel: now, seqFps: seq.fps, after: info, jobRef: created.jobRef, log })
		if (rundown) await markRundownUsed({ svc, rundown, created, log })
		return { jobRef: created.jobRef, revision: info.current, sel: res.sel }
	}
	return { jobRef: created.jobRef, taskId: task.id, apply }
}

/** The placeholder's current timing and track, or null if it's no longer on the timeline. */
async function placeholderNow({ pp, sel }) {
	if (typeof pp.refreshTiming !== 'function') return sel
	let now
	try {
		now = await pp.refreshTiming(sel)
	} catch {
		return null
	}
	// A deleted track item may still answer; check that the placeholder really is there.
	if (typeof pp.trackItemAt === 'function') {
		const there = await pp.trackItemAt(sel.project, sel.sequence, now.trackIndex, now.start).catch(() => null)
		if (!there || !core.isPlaceholder(there.mediaPath)) return null
	}
	return now
}

/**
 * Placeholder → new job (with the graphic and texts picked in the panel, if any) → the full editor
 * at the placeholder's length → when it closes with a render, overwrite the placeholder.
 */
async function editPlaceholder({ svc, pp, settings, target, graphicRef, data, durationFrames, tailFrames = 0, rundown, log, cancel }) {
	const { sel, seq } = target
	const format = resolveFormat(settings, seq)
	const frames = durationFrames > 0 ? durationFrames : target.clipFrames
	if (frames < MIN_FRAMES) throw new Error(`A graphic must be at least ${MIN_FRAMES} frames long.`)
	const query = queryFor(settings, seq.projectPath)
	const body = { format, durationFrames: frames, tailFrames }
	if (graphicRef) Object.assign(body, { graphic: graphicRef, data })
	const created = await svc.api('POST', '/api/jobs', body, query)
	log(`New graphic ${created.jobRef} (${format}, ${frames} frames).`)
	const { after, changed } = await editAndWait({ svc, jobId: created.job.jobId, query, durationFrames: frames, format, log, cancel })
	if (!changed) {
		log('The editor closed without a render; the placeholder is unchanged.')
		return { placed: false }
	}
	const now = await placeholderNow({ pp, sel })
	if (!now) return binOnly({ pp, project: sel.project, info: after, jobRef: created.jobRef, log, why: 'The placeholder is no longer on the timeline.' })
	const res = await replaceClip({ pp, sel: now, seqFps: seq.fps, after, jobRef: created.jobRef, log })
	if (rundown) await markRundownUsed({ svc, rundown, created, log })
	return { placed: true, jobRef: created.jobRef, revision: after.current, sel: res.sel }
}

/** Placeholder → render → overwrite the placeholder, waiting for the render (see startPlaceholderRender). */
async function renderPlaceholder(args) {
	const job = await startPlaceholderRender(args)
	await args.svc.waitTask(job.taskId, { onProgress: args.onProgress })
	return job.apply()
}

// ---------------------------------------------------------------- Rundowns (SPX Pack imports)

/** Every imported rundown with its items, newest import first: [{ jobsRef, rundown }]. */
async function loadRundowns({ svc }) {
	const { rundowns } = await svc.api('GET', '/api/rundowns')
	const full = await Promise.all(rundowns.map((s) => svc.api('GET', `/api/rundowns/${s.id}`, undefined, { jobs: s.jobsRef }).catch(() => null)))
	return full.filter(Boolean).map((r) => ({ jobsRef: r.jobsRef, rundown: r.rundown }))
}

/**
 * Remove an imported rundown from its jobs folder (on NEXIS: for every editor). Graphics already
 * made from it keep working; the renderer keeps templates from the pack that they use.
 */
async function removeRundown({ svc, rundown, jobsRef, log = () => {} }) {
	const r = await svc.api('DELETE', `/api/rundowns/${encodeURIComponent(rundown.id)}`, undefined, { jobs: jobsRef })
	log(`Removed the rundown ${rundown.title}. Graphics already made from it keep working; import the SPX Pack again to get it back.`)
	return r
}

/**
 * Why a rundown item can't be used in this sequence, or null if it can. lib: the library listed
 * for the sequence's format (graphics not made for that size are left out of it). Graphics that
 * came with the pack aren't in the library; the renderer checks those when rendering.
 */
function rundownItemProblem(item, lib, format) {
	if (!item.graphic) return 'No graphic'
	if (!lib || item.graphic.from === 'pack') return null
	const g = lib.graphics.find((x) => x.ref === item.graphic.ref)
	if (!g) return `Not made for ${formatDescription(format)}`
	if (g.problems?.length) return g.problems.join(' ')
	return null
}

/** "1080x1920p25 (vertical, from Settings → Format)": says which size it is, so 1080x1920p25 isn't read as 1080p25. */
function formatDescription(format) {
	const shape = /^1080x1920/.test(format) ? 'vertical' : /^1080x1080/.test(format) ? 'square' : null
	return shape ? `${format} (${shape})` : format
}

/** Tick a rundown item as used (best effort: the graphic is placed either way). */
async function markRundownUsed({ svc, rundown, created, log }) {
	try {
		await svc.api('POST', `/api/rundowns/${rundown.id}/used`, { itemId: rundown.itemId, jobsRef: created.jobsRef, jobId: created.job.jobId }, { jobs: rundown.jobsRef })
	} catch (e) {
		log(`Note: could not tick the rundown item as used (${e.message}).`)
	}
}

/**
 * Where a rundown item goes: the sequence In/Out when one is marked, else the playhead with the
 * default length. Returns { at (TickTime), frames (graphic frames), how }.
 */
async function rundownPlacement({ pp, seq, fps, defaultSeconds, log }) {
	try {
		const io = await pp.sequenceInOut(seq.sequence)
		log(`Sequence In/Out as Premiere reports it: in ${io.raw.in} s, out ${io.raw.out} s, sequence end ${io.raw.end} s.`)
		const range = core.markedRange(io)
		if (range) return { at: io.inPoint, frames: core.secondsToFrames(range.outSeconds - range.inSeconds, fps), how: 'In/Out' }
	} catch (e) {
		log(`Could not read the sequence In/Out (${e.message}); placing at the playhead.`)
	}
	const seconds = Number(defaultSeconds) > 0 ? Number(defaultSeconds) : 10
	return { at: seq.playhead, frames: core.secondsToFrames(seconds, fps), how: 'playhead' }
}

/**
 * Background rendering, step 1 for a rundown item: new job with its graphic and texts at the
 * sequence In/Out (or the playhead, settings.rundownSeconds long) on the settings track, render
 * queued. Returns at once with { jobRef, taskId, how, spot, apply }; apply() places it and ticks the
 * item as used. rundown: { id, jobsRef }.
 *
 * Refuses when an OGraf graphic already starts at that spot, or another render is on its way to it
 * (reserved: spots of renders still running), since an In/Out left from the previous item would
 * otherwise replace it. apply() checks again: if an OGraf graphic was placed there meanwhile, the
 * graphic goes to the bin only.
 */
async function startRundownPlace({ svc, pp, settings, rundown, item, tailFrames = 0, reserved = [], log }) {
	if (!item.graphic) throw new Error(`"${item.name}" has no graphic.`)
	const seq = await pp.sequenceInfo()
	const format = resolveFormat(settings, seq)
	const fps = core.formatFps(format)
	const track = Math.max(1, settings.videoTrack | 0) - 1
	const where = await rundownPlacement({ pp, seq, fps, defaultSeconds: settings.rundownSeconds, log })
	if (where.frames < MIN_FRAMES) throw new Error(`The In/Out is ${where.frames} frame(s); a graphic must be at least ${MIN_FRAMES} frames.`)
	const spot = { sequenceName: seq.sequenceName, track, seconds: where.at.seconds }
	const at = `V${track + 1} at ${where.at.seconds.toFixed(2)} s`
	const next = `Mark a new ${where.how === 'In/Out' ? 'In/Out' : 'playhead position'} first`

	if (reserved.some((r) => r.sequenceName === spot.sequenceName && r.track === track && Math.abs(r.seconds - spot.seconds) < 0.01)) {
		throw new Error(`A graphic is already rendering for ${at}. ${next}.`)
	}
	const occupant = async () => (typeof pp.trackItemAt === 'function' ? pp.trackItemAt(seq.project, seq.sequence, track, where.at).catch(() => null) : null)
	const before = await occupant()
	if (isOGrafClip(before)) throw new Error(`${at} already has an OGraf graphic ("${before.name}"). ${next}, or select that clip to change it.`)

	const query = queryFor(settings, seq.projectPath)
	const created = await svc.api('POST', '/api/jobs', { format, durationFrames: where.frames, tailFrames, graphic: item.graphic.ref, data: item.data ?? {} }, query)
	log(`"${item.name}": new graphic ${created.jobRef} (${format}, ${where.frames} frames at the ${where.how}). Rendering…`)
	const task = await svc.api('POST', `/api/jobs/${created.job.jobId}/render`, {}, query)

	const apply = async () => {
		const info = await svc.api('GET', `/api/jobs/${created.job.jobId}`, undefined, query)
		const r = info.render
		const there = await occupant()
		if (isOGrafClip(there)) return binOnly({ pp, project: seq.project, info, jobRef: created.jobRef, log, why: `"${item.name}" wasn't placed: ${at} now has "${there.name}".` })
		const clip = await importRevision({ pp, project: seq.project, info, jobRef: created.jobRef, log })
		// Without an out point the overwrite would place the transparent tail too.
		if (r.tailFrames > 0) await pp.setSourceRange(seq.project, clip, graphicFrames(r) / renderFps(r))
		await pp.place(seq.project, seq.sequence, clip, where.at, track)
		log(`Placed "${item.name}" on ${at} (${graphicFrames(r)} frames).`)
		await markRundownUsed({ svc, rundown: { ...rundown, itemId: item.itemId }, created, log })
		const placed = await checkPlaced({ pp, sel: { project: seq.project, sequence: seq.sequence, trackIndex: track, start: where.at }, seqFps: seq.fps, frames: graphicFrames(r), fps: renderFps(r), mediaFrames: r.frames, log })
		return { jobRef: created.jobRef, revision: info.current, how: where.how, sel: placed }
	}
	return { jobRef: created.jobRef, taskId: task.id, how: where.how, spot, apply }
}

/** Rundown item → render → place, waiting for the render (see startRundownPlace). */
async function placeRundownItem(args) {
	const job = await startRundownPlace(args)
	await args.svc.waitTask(job.taskId, { onProgress: args.onProgress })
	return job.apply()
}

/** Rendered clip → save the edited fields and length → render → relink (or replace) the clip. */
/** onApply(): called once the render is done and the timeline is about to change (no cancelling after that). */
async function rerender({ svc, pp, target, data, durationFrames, tailFrames, log, onProgress, cancel = () => false, onApply = () => {} }) {
	const { sel, id, query } = target
	// target.info is what the clip shows (the last render that reached the timeline). A superseded
	// run may already have changed the job's length and markers, so trims are measured from this.
	const shown = target.info
	const r0 = shown?.render
	if (r0) await logTiming(pp, sel, renderFps(r0), log, `before (graphic ${graphicFrames(r0)} frames)`)
	const frames = durationFrames > 0 ? durationFrames : target.clipFrames
	if (frames < MIN_FRAMES) throw new Error(`A graphic must be at least ${MIN_FRAMES} frames long.`)
	const before = await svc.api('GET', `/api/jobs/${id.jobId}`, undefined, query)
	if (core.lockIsLive(before.lock)) throw new Error(`This graphic is open in an editor (${before.lock.owner}). Close it there first.`)
	const patch = { data, durationFrames: frames }
	if (tailFrames !== undefined && tailFrames !== (before.job.tailFrames ?? 0)) patch.tailFrames = tailFrames
	// Markers follow the trim: out keeps its distance to the end, steps keep their place on the timeline.
	const shownSchedule = shown?.job?.schedule ?? before.job.schedule ?? 'auto'
	const oldFrames = r0 ? graphicFrames(r0) : before.job.durationFrames
	const tol = tolerance(target.seq?.fps)
	const headFrames = r0 && sel.inPoint.seconds > tol ? core.secondsToFrames(sel.inPoint.seconds, renderFps(r0)) : 0
	const schedule = oldFrames !== frames || headFrames !== 0 ? core.shiftSchedule(shownSchedule, { oldFrames, newFrames: frames, headFrames }) : shownSchedule
	if (JSON.stringify(schedule) !== JSON.stringify(before.job.schedule ?? 'auto')) {
		patch.schedule = schedule
		if (JSON.stringify(schedule) !== JSON.stringify(shownSchedule)) log(`Markers moved with the trim: ${JSON.stringify(shownSchedule)} → ${JSON.stringify(schedule)}.`)
	}
	if (cancel()) return { superseded: true }
	await svc.api('PATCH', `/api/jobs/${id.jobId}`, patch, query)
	log(`Rendering ${id.ref} (${frames} frames)…`)
	// supersede: a render of this job that's still running used older values; replace it.
	const task = await svc.api('POST', `/api/jobs/${id.jobId}/render`, { supersede: true }, query)
	await svc.waitTask(task.id, { onProgress, cancel })
	if (cancel()) return { superseded: true } // finished just as a newer change came in: don't show it
	onApply()
	const after = await svc.api('GET', `/api/jobs/${id.jobId}`, undefined, query)
	if (after.current === (shown?.current ?? before.current)) {
		// Same render (identical inputs), but the clip may still be trimmed away from it.
		if (lengthMismatch({ ...target, info: after })) {
			const res = await replaceClip({ pp, sel, seqFps: target.seq?.fps, after, jobRef: id.ref, log })
			return { ...res, changed: false, fitted: true }
		}
		log('Nothing changed: the clip already shows these values.')
		return { changed: false }
	}
	return replaceClip({ pp, sel, seqFps: target.seq?.fps, after, jobRef: id.ref, log })
}

/**
 * Has a rendered clip been trimmed away from its graphic (other length, or trimmed at the head)?
 * Compared in seconds, within half a sequence frame (see tolerance).
 */
function lengthMismatch(target) {
	const r = target.info?.render
	if (!r) return false
	const tol = tolerance(target.seq?.fps)
	return Math.abs(target.sel.duration.seconds - graphicFrames(r) / renderFps(r)) > tol || target.sel.inPoint.seconds > tol
}

/**
 * Trim sync for every OGraf clip in the sequence: the first clip (ografClips() shape) whose length no
 * longer matches the revision it shows, or null. Only clips showing their job's current revision
 * count: a copy of the graphic still showing an older revision is left alone (re-rendering it would
 * make the copies set each other off). infoOf(jobId): the job's info; skip(clip): already handled.
 */
async function findTrimmed({ clips, seqFps, infoOf, skip = () => false }) {
	for (const sel of clips) {
		if (skip(sel)) continue
		const rev = /rev-\d+/i.exec(sel.mediaPath || '')?.[0]
		let info
		try {
			info = await infoOf(core.jobIdFromMediaPath(sel.mediaPath))
		} catch {
			continue
		}
		if (!rev || !info?.render || rev.toLowerCase() !== String(info.current).toLowerCase()) continue
		if (lengthMismatch({ info, seq: { fps: seqFps }, sel })) return sel
	}
	return null
}

/** The same target with the clip's current timing (after a trim). Throws if the clip is gone. */
async function refreshTarget({ pp, target }) {
	const sel = await pp.refreshTiming(target.sel)
	return { ...target, sel, clipFrames: core.secondsToFrames(sel.duration.seconds, target.fps ?? target.seq.fps) }
}

/**
 * Trim sync: re-render a trimmed clip at its new length with its saved values (unsaved panel edits
 * are left alone), then refresh the job info so the same trim isn't rendered twice.
 */
async function rerenderToClipLength({ svc, pp, target, tailFrames, log, onProgress, cancel = () => false, onApply }) {
	log(`${target.id.ref} was trimmed to ${target.clipFrames} frames; re-rendering to fit.`)
	const res = await rerender({ svc, pp, target, data: target.info.job.data, durationFrames: target.clipFrames, tailFrames, log, onProgress, cancel, onApply })
	if (res.superseded) return res
	return { ...res, target: await afterRender({ svc, target, res }) }
}

/**
 * The target after a render reached the timeline: fresh job info and, after a replace, the new clip
 * (null if it couldn't be found; the caller then stops watching).
 */
async function afterRender({ svc, target, res }) {
	const info = await svc.api('GET', `/api/jobs/${target.id.jobId}`, undefined, target.query)
	if (!res.replaced) return { ...target, info }
	if (!res.sel) return null
	return { ...target, info, sel: res.sel, clipFrames: core.secondsToFrames(res.sel.duration.seconds, target.fps ?? target.seq.fps) }
}

/**
 * Premiere checks for the trial: does each API we rely on work as documented?
 * Uses the first graphic in the library, renders 2 s, imports, places, re-renders and relinks.
 * Returns a list of { name, ok, detail }. ok: true | false | null (= information only).
 */
async function runChecks({ svc, pp, settings, log }) {
	const results = []
	const record = (name, ok, detail) => {
		results.push({ name, ok, detail })
		log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'INFO'}  ${name}${detail ? `: ${detail}` : ''}`)
	}
	const step = async (name, fn) => {
		try {
			const r = await fn()
			record(name, r?.ok ?? true, r?.detail ?? '')
			return r?.value
		} catch (e) {
			record(name, false, e.message || String(e))
			return undefined
		}
	}

	const conn = await step('Reach the renderer service', async () => {
		const c = await svc.connect()
		return { detail: `${c.url} (service v${c.version})`, value: c }
	})
	if (!conn) return results

	const seq = await step('Read the active sequence', async () => {
		const s = await pp.sequenceInfo()
		return { detail: `${s.sequenceName}: ${s.width}×${s.height}, ${s.fps} fps, fieldType ${s.fieldType}, ${s.trackCount} video tracks, raw ${JSON.stringify(s.raw)}`, value: s }
	})
	if (!seq) return results
	await step('Read the sequence In/Out (rundown Place)', async () => {
		const io = await pp.sequenceInOut(seq.sequence)
		const range = core.markedRange(io)
		return {
			ok: null,
			detail: `in ${io.raw.in} s, out ${io.raw.out} s, end ${io.raw.end} s → ${range ? `marked, ${(range.outSeconds - range.inSeconds).toFixed(3)} s` : 'not marked'}. Run once with In/Out marked and once cleared.`,
		}
	})
	const format = await step('Match an OGraf format', async () => {
		const f = resolveFormat(settings, seq)
		return { detail: f, value: f }
	})
	if (!format) return results
	const query = queryFor(settings, seq.projectPath)

	const graphic = await step('Find a graphic in the library', async () => {
		const lib = await svc.api('GET', '/api/library', undefined, { project: seq.projectPath, format })
		const g = lib.graphics.find((x) => !x.problems?.length) || lib.graphics[0]
		if (!g) throw new Error('The library is empty')
		return { detail: `${g.name || g.id} (${g.ref})`, value: g }
	})
	if (!graphic) return results

	const durationFrames = format.endsWith('50') && !format.includes('i') ? 100 : 50
	const job = await step('Create and render a 2 s test job', async () => {
		const created = await svc.api('POST', '/api/jobs', { format, durationFrames, graphic: graphic.ref }, query)
		const task = await svc.api('POST', `/api/jobs/${created.job.jobId}/render`, {}, query)
		await svc.waitTask(task.id)
		const info = await svc.api('GET', `/api/jobs/${created.job.jobId}`, undefined, query)
		return { detail: `${created.jobRef} → ${info.current}, ${info.render.frames} frames`, value: { ...created, info } }
	})
	if (!job) return results

	const firstFrame = core.firstFramePath(job.info.currentDir)
	const clip = await step('Import frames as numbered stills', async () => {
		const c = await pp.importFrames(seq.project, firstFrame)
		return { detail: `"${c.name}" → ${await c.getMediaFilePath()}`, value: c }
	})
	if (!clip) return results

	const r = job.info.render
	const fps = r.frameRate[0] / r.frameRate[1]
	await step('Set frame rate, field order and alpha', async () => {
		await pp.interpret(seq.project, clip, { fps, upperFieldFirst: !!r.interlaced })
		const got = await pp.readInterpretation(clip)
		const wantField = r.interlaced ? 'FIELD_TYPE_UPPERFIRST' : 'FIELD_TYPE_PROGRESSIVE'
		const ok = Math.abs(got.fps - fps) < 0.01 && got.fieldType === wantField && got.alpha === 'ALPHACHANNEL_STRAIGHT'
		return { ok, detail: `wanted ${fps} fps ${wantField} straight; read back ${JSON.stringify(got)}` }
	})

	await step('Store the job in project metadata', async () => {
		await pp.writeJobRef(seq.project, clip, job.jobRef)
		const back = await pp.readJobRef(clip)
		return { ok: back === job.jobRef, detail: `read back ${JSON.stringify(back)}` }
	})

	await step('Rename the project item', async () => {
		const label = core.clipLabel({ graphicName: r.graphic?.name, data: r.data, jobRef: job.jobRef })
		await pp.rename(seq.project, clip, label)
		return { ok: clip.name === label || core.jobRefFromName(clip.name)?.ref === job.jobRef, detail: clip.name }
	})

	const track = Math.max(1, settings.videoTrack | 0) - 1
	await step(`Place at the playhead on V${track + 1}`, async () => {
		await pp.place(seq.project, seq.sequence, clip, seq.playhead, track)
		return { detail: `at ${seq.playhead.seconds.toFixed(2)} s; select the new clip and check its length is ${r.frames} frames` }
	})

	const rev2 = await step('Render a second revision', async () => {
		const task = await svc.api('POST', `/api/jobs/${job.job.jobId}/render`, { force: true }, query)
		await svc.waitTask(task.id)
		const info = await svc.api('GET', `/api/jobs/${job.job.jobId}`, undefined, query)
		return { ok: info.current !== job.info.current, detail: info.current, value: info }
	})
	if (!rev2) return results

	await step('Relink the project item to the new revision', async () => {
		const res = await pp.relink(clip, core.firstFramePath(rev2.currentDir))
		return { ok: res.ok, detail: `changeMediaFilePath returned ${res.returned}; media path now ${res.mediaPath}${res.reason ? `; ${res.reason}` : ''}` }
	})

	await step('Find the clip again by media path', async () => {
		const again = await pp.findClipByMediaPath(seq.project, core.firstFramePath(rev2.currentDir))
		return { ok: !!again, detail: again ? `"${again.name}"` : 'not found' }
	})

	record('Manual check', null, 'Scrub the placed clip: the graphic should play with transparency, at full length, without stutter. Then open its Interpret Footage dialog.')
	return results
}

/**
 * Tell the renderer which OGraf revisions the open project's sequences use. Premiere clips point at
 * one revision each ("<job>/rev-NNNN/frames/..."), and the renderer deletes revisions nothing has
 * used for a week: reported ones are kept. Returns how many revisions were marked (0 when none).
 */
async function reportUsedRevisions({ pp, svc }) {
	const project = await pp.activeProject()
	const paths = [...new Set((await pp.usedMediaPaths(project)).filter((p) => core.jobIdFromMediaPath(p)))]
	if (!paths.length) return { marked: 0, restoring: [] }
	const r = await svc.api('POST', '/api/revisions/used', { paths })
	// restoring: graphics the renderer had archived (frames deleted to free space), now being
	// rendered again into the same folders. Older renderers don't say.
	return { marked: r?.marked ?? 0, restoring: Array.isArray(r?.restoring) ? r.restoring : [] }
}

/**
 * Wait for the renderer's restores (reportUsedRevisions) to finish. Returns { done, failed: [message] }.
 * Never throws: a renderer that went away counts as failed.
 */
async function waitForRestores({ svc, restoring, pollMs = 1000, timeoutMs = 30 * 60_000, sleepFn = pause }) {
	const out = { done: 0, failed: [] }
	const pending = new Map(restoring.map((r) => [r.taskId, r]))
	const until = Date.now() + timeoutMs
	while (pending.size && Date.now() < until) {
		for (const [id, r] of [...pending]) {
			let t
			try {
				t = await svc.api('GET', `/api/tasks/${id}`)
			} catch (e) {
				out.failed.push(`${r.jobId}: ${e.message}`)
				pending.delete(id)
				continue
			}
			if (t.state === 'done') {
				out.done++
				pending.delete(id)
			} else if (t.state === 'error' || t.state === 'cancelled') {
				out.failed.push(`${r.jobId}: ${t.error || t.state}`)
				pending.delete(id)
			}
		}
		if (pending.size) await sleepFn(pollMs)
	}
	for (const r of pending.values()) out.failed.push(`${r.jobId}: still restoring`)
	return out
}

module.exports = {
	reportUsedRevisions,
	waitForRestores,
	graphicFrames,
	MIN_FRAMES,
	addGraphic,
	editSelected,
	runChecks,
	identify,
	resolveFormat,
	describeSelection,
	placePlaceholder,
	renderPlaceholder,
	rerender,
	lengthMismatch,
	findTrimmed,
	refreshTarget,
	rerenderToClipLength,
	afterRender,
	loadRundowns,
	removeRundown,
	rundownItemProblem,
	placeRundownItem,
	startPlaceholderRender,
	startRundownPlace,
	editPlaceholder,
}
