// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Every Premiere Pro API call lives here (UXP API, Premiere 25.6+).
 * The rest of the panel only sees the plain objects this module returns.
 * Anything Premiere refuses is thrown as an Error with a readable message.
 */

const core = require('./core.js')

let ppro = null
function api() {
	if (!ppro) ppro = require('premierepro')
	return ppro
}

/** Run actions as one undoable step. make() creates the actions inside Premiere's lock. */
function transact(project, label, make) {
	let ok = false
	let error = null
	project.lockedAccess(() => {
		try {
			ok = project.executeTransaction((compound) => {
				for (const a of make()) compound.addAction(a)
			}, label)
		} catch (e) {
			error = e
		}
	})
	if (error) throw new Error(`${label}: ${error.message || error}`)
	if (ok === false) throw new Error(`Premiere refused: ${label}`)
}

async function activeProject() {
	const project = await api().Project.getActiveProject()
	if (!project) throw new Error('Open a Premiere project first.')
	return project
}

async function activeSequence(project) {
	const sequence = await project.getActiveSequence()
	if (!sequence) throw new Error('Open a sequence first.')
	return sequence
}

/** Settings of the active sequence plus the playhead. Raw values are kept for diagnostics. */
async function sequenceInfo() {
	const project = await activeProject()
	const sequence = await activeSequence(project)
	const settings = await sequence.getSettings()
	const frameRate = await settings.getVideoFrameRate()
	const fps = core.fpsOf(frameRate)
	const fieldType = await settings.getVideoFieldType()
	const rect = await settings.getVideoFrameRect()
	const width = rect.width ?? rect.right - rect.left
	const height = rect.height ?? rect.bottom - rect.top
	const playhead = await sequence.getPlayerPosition()
	const trackCount = await sequence.getVideoTrackCount()
	return {
		project,
		sequence,
		projectPath: project.path || null,
		sequenceName: sequence.name,
		fps,
		fieldType,
		// Premiere's sequence field type: 0 = progressive; other values are field orders.
		interlaced: Number(fieldType) > 0,
		width,
		height,
		playhead,
		playheadSeconds: playhead.seconds,
		trackCount,
		raw: { frameRate: { value: frameRate?.value, ticksPerFrame: frameRate?.ticksPerFrame }, fieldType, rect: { ...rect } },
	}
}

/**
 * The sequence's In and Out points and its end, as TickTimes plus seconds. What Premiere returns
 * when no In/Out is marked isn't documented; core.markedRange decides, and `raw` goes to the log.
 * Throws if this Premiere has no In/Out functions on Sequence.
 */
async function sequenceInOut(sequence) {
	if (typeof sequence.getInPoint !== 'function' || typeof sequence.getOutPoint !== 'function') {
		throw new Error('This Premiere has no Sequence.getInPoint/getOutPoint')
	}
	const inPoint = await sequence.getInPoint()
	const outPoint = await sequence.getOutPoint()
	let end = null
	try {
		if (typeof sequence.getEndTime === 'function') end = await sequence.getEndTime()
	} catch {}
	return {
		inPoint,
		outPoint,
		inSeconds: inPoint?.seconds,
		outSeconds: outPoint?.seconds,
		endSeconds: end?.seconds,
		raw: { in: inPoint?.seconds, out: outPoint?.seconds, end: end?.seconds },
	}
}

/** The plain ProjectItem each cast ClipProjectItem came from (some calls want the plain item). */
const plainItem = new WeakMap()
const plainOf = (clip) => {
	try {
		return plainItem.get(clip) || clip
	} catch {
		return clip
	}
}
function remember(clip, item) {
	try {
		if (clip && item && clip !== item) plainItem.set(clip, item)
	} catch {}
	return clip
}

async function clipItems(folder, depth = 2) {
	const out = []
	for (const item of await folder.getItems()) {
		let folderItem = null
		try {
			folderItem = api().FolderItem.cast(item)
		} catch {}
		if (folderItem && depth > 0 && typeof folderItem.getItems === 'function') {
			try {
				out.push(...(await clipItems(folderItem, depth - 1)))
				continue
			} catch {}
		}
		try {
			const clip = api().ClipProjectItem.cast(item)
			if (clip) out.push(remember(clip, item))
		} catch {}
	}
	return out
}

async function findClipByMediaPath(project, framePath) {
	const root = await project.getRootItem()
	for (const clip of await clipItems(root)) {
		let p = null
		try {
			p = await clip.getMediaFilePath()
		} catch {}
		if (p && (core.samePath(p, framePath) || core.sameFramesDir(p, framePath))) return clip
	}
	return null
}

/** Import a frames folder as numbered stills into the project root. Returns the new ClipProjectItem. */
async function importFrames(project, framePath) {
	const root = await project.getRootItem()
	const ok = await project.importFiles([framePath], true, root, true)
	if (!ok) throw new Error(`Premiere could not import ${framePath} as numbered stills`)
	const clip = await findClipByMediaPath(project, framePath)
	if (!clip) throw new Error(`Imported ${framePath}, but could not find it in the project`)
	return clip
}

/** Bin items (root and two levels of bins) whose media lies under a job folder: [{ clip, mediaPath }]. */
async function jobItems(project, jobId) {
	const root = await project.getRootItem()
	const out = []
	for (const clip of await clipItems(root)) {
		let p = null
		try {
			p = await clip.getMediaFilePath()
		} catch {}
		if (p && core.jobIdFromMediaPath(p) === String(jobId).toUpperCase()) out.push({ clip, mediaPath: p })
	}
	return out
}

/** Media paths used by any video clip in any sequence of the project. */
async function usedMediaPaths(project) {
	const used = []
	const sequences = typeof project.getSequences === 'function' ? await project.getSequences() : [await project.getActiveSequence()]
	const CLIP = api().Constants?.TrackItemType?.CLIP ?? 1
	for (const sequence of sequences) {
		if (!sequence) continue
		const count = await sequence.getVideoTrackCount()
		for (let i = 0; i < count; i++) {
			const track = await sequence.getVideoTrack(i)
			for (const trackItem of await track.getTrackItems(CLIP, false)) {
				try {
					const clip = api().ClipProjectItem.cast(await trackItem.getProjectItem())
					const p = await clip.getMediaFilePath()
					if (p) used.push(p)
				} catch {}
			}
		}
	}
	return used
}

/** Remove bin items from the project (they must not be used in a sequence). */
async function removeItems(project, clips) {
	const root = await project.getRootItem()
	const folderOf = async (item) => {
		try {
			if (typeof item.getParent === 'function') {
				const parent = api().FolderItem.cast(await item.getParent())
				if (parent && typeof parent.createRemoveItemAction === 'function') return parent
			}
		} catch {}
		return api().FolderItem.cast(root) || root
	}
	const actions = []
	for (const clip of clips) {
		const item = plainOf(clip)
		const folder = await folderOf(item)
		actions.push(() => folder.createRemoveItemAction(item))
	}
	if (actions.length) transact(project, 'Remove unused OGraf revisions', () => actions.map((make) => make()))
}

/** Absolute path of the placeholder still shipped in the plugin's assets folder. */
async function placeholderPath() {
	const plugin = await require('uxp').storage.localFileSystem.getPluginFolder()
	let entry
	try {
		entry = await plugin.getEntry(`assets/${core.PLACEHOLDER_FILE}`)
	} catch {
		entry = await (await plugin.getEntry('assets')).getEntry(core.PLACEHOLDER_FILE)
	}
	return entry.nativePath
}

async function findPlaceholder(project) {
	const root = await project.getRootItem()
	for (const clip of await clipItems(root)) {
		let p = null
		try {
			p = await clip.getMediaFilePath()
		} catch {}
		if (core.isPlaceholder(p)) return clip
	}
	return null
}

/** The "OGraf graphic" placeholder in the project bin: found, or imported now. */
async function ensurePlaceholder(project) {
	const found = await findPlaceholder(project)
	if (found) return { clip: found, created: false }
	const file = await placeholderPath()
	const root = await project.getRootItem()
	const ok = await project.importFiles([file], true, root, false)
	if (!ok) throw new Error(`Premiere could not import ${file}`)
	const clip = await findPlaceholder(project)
	if (!clip) throw new Error(`Imported ${file}, but could not find it in the project`)
	await rename(project, clip, core.PLACEHOLDER_NAME)
	return { clip, created: true }
}

function fiConst(interp, name) {
	const FI = api().FootageInterpretation
	return interp?.[name] ?? FI?.[name]
}

/** Frame rate, field order and straight alpha for an OGraf frame sequence. */
async function interpret(project, clip, { fps, upperFieldFirst }) {
	const interp = await clip.getFootageInterpretation()
	interp.setFrameRate(fps)
	interp.setFieldType(fiConst(interp, upperFieldFirst ? 'FIELD_TYPE_UPPERFIRST' : 'FIELD_TYPE_PROGRESSIVE'))
	interp.setAlphaUsage(fiConst(interp, 'ALPHACHANNEL_STRAIGHT'))
	transact(project, 'Interpret OGraf graphic', () => [clip.createSetFootageInterpretationAction(interp)])
}

async function readInterpretation(clip) {
	const interp = await clip.getFootageInterpretation()
	const named = (value, names) => names.find((n) => fiConst(interp, n) === value) || String(value)
	return {
		fps: interp.getFrameRate(),
		fieldType: named(interp.getFieldType(), ['FIELD_TYPE_PROGRESSIVE', 'FIELD_TYPE_UPPERFIRST', 'FIELD_TYPE_LOWERFIRST', 'FIELD_TYPE_DEFAULT']),
		alpha: named(interp.getAlphaUsage(), ['ALPHACHANNEL_STRAIGHT', 'ALPHACHANNEL_PREMULTIPLIED', 'ALPHACHANNEL_IGNORE', 'ALPHACHANNEL_NONE']),
	}
}

async function rename(project, clip, name) {
	transact(project, 'Name OGraf graphic', () => [clip.createSetNameAction(name)])
}

/** Store the job reference in the item's project metadata (our own schema field). */
async function writeJobRef(project, clip, jobRef) {
	const Metadata = api().Metadata
	try {
		await Metadata.addPropertyToProjectMetadataSchema(core.META_FIELD, 'OGraf job', 2) // 2 = text
	} catch {} // already in the schema
	const errors = []
	for (const item of [...new Set([plainOf(clip), clip])]) {
		try {
			const xml = await Metadata.getProjectMetadata(item)
			const next = core.setMetaField(xml, jobRef)
			transact(project, 'Tag OGraf graphic', () => [Metadata.createSetProjectMetadataAction(item, next, [core.META_FIELD])])
			return
		} catch (e) {
			errors.push(e?.message || String(e))
		}
	}
	throw new Error(errors.join('; '))
}

async function readJobRef(clip) {
	for (const item of [...new Set([plainOf(clip), clip])]) {
		try {
			const ref = core.getMetaField(await api().Metadata.getProjectMetadata(item))
			if (ref) return ref
		} catch {}
	}
	return null
}

/** Overwrite-edit the item into the sequence at time (TickTime) on a video track (0-based). */
async function place(project, sequence, clip, time, videoTrackIndex) {
	const count = await sequence.getVideoTrackCount()
	if (videoTrackIndex >= count) throw new Error(`The sequence has no video track V${videoTrackIndex + 1}. Add one, or pick another track.`)
	let audioCount = '?'
	try {
		audioCount = await sequence.getAudioTrackCount()
	} catch {}
	const editor = api().SequenceEditor.getEditor(sequence)
	// Premiere 27 answers "Invalid parameter" to some overwrites. Try the plain bin item as well as the
	// cast clip, and audio track 0 as well as -1 (a sequence may have no audio tracks; stills have no
	// audio), and report what was refused.
	const plain = plainOf(clip)
	const items = plain !== clip ? [['plain item', plain], ['clip item', clip]] : [['clip item', clip]]
	const audios = audioCount === 0 ? [-1, 0] : [0, -1]
	const errors = []
	for (const [itemHow, item] of items) {
		for (const audio of audios) {
			const how = `${itemHow}, audio ${audio}`
			try {
				transact(project, 'Place OGraf graphic', () => [editor.createOverwriteItemAction(item, time, videoTrackIndex, audio)])
				return { how, failed: errors }
			} catch (e) {
				errors.push(`${how}: ${e.message || e}`)
			}
		}
	}
	throw new Error(
		`Premiere refused to place "${clip?.name}" at ${time?.seconds} s on V${videoTrackIndex + 1} (sequence: ${count} video, ${audioCount} audio tracks) — ${errors.join('; ')}`
	)
}

/** Video track items currently selected in the active sequence, with their project items. */
async function selectedClips() {
	const project = await activeProject()
	const sequence = await activeSequence(project)
	const selection = await sequence.getSelection()
	const out = []
	for (const trackItem of await selection.getTrackItems()) {
		let clip = null
		try {
			const item = await trackItem.getProjectItem()
			clip = remember(api().ClipProjectItem.cast(item), item)
		} catch {}
		if (!clip) continue
		let mediaPath = null
		try {
			mediaPath = await clip.getMediaFilePath()
		} catch {}
		out.push({
			project,
			sequence,
			trackItem,
			clip,
			name: clip.name,
			mediaPath,
			start: await trackItem.getStartTime(),
			end: await trackItem.getEndTime(),
			duration: await trackItem.getDuration(),
			inPoint: await trackItem.getInPoint(),
			trackIndex: await trackItem.getTrackIndex(),
		})
	}
	return out
}

/**
 * Every OGraf clip (media in a job's revision folder) on the active sequence's video tracks,
 * shaped like selectedClips() entries. Timing is read only for OGraf clips.
 */
async function ografClips() {
	const project = await activeProject()
	const sequence = await activeSequence(project)
	const CLIP = api().Constants?.TrackItemType?.CLIP ?? 1
	const out = []
	const count = await sequence.getVideoTrackCount()
	for (let i = 0; i < count; i++) {
		const track = await sequence.getVideoTrack(i)
		for (const trackItem of await track.getTrackItems(CLIP, false)) {
			let clip = null
			let mediaPath = null
			try {
				const item = await trackItem.getProjectItem()
				clip = remember(api().ClipProjectItem.cast(item), item)
				mediaPath = await clip.getMediaFilePath()
			} catch {}
			if (!core.jobIdFromMediaPath(mediaPath)) continue
			out.push({
				project,
				sequence,
				trackItem,
				clip,
				name: clip.name,
				mediaPath,
				start: await trackItem.getStartTime(),
				end: await trackItem.getEndTime(),
				duration: await trackItem.getDuration(),
				inPoint: await trackItem.getInPoint(),
				trackIndex: i,
			})
		}
	}
	return out
}

/**
 * The clip that starts at `time` on a video track (e.g. the one an overwrite just placed), shaped like
 * a selectedClips() entry. Returns null if there is none.
 */
async function trackItemAt(project, sequence, videoTrackIndex, time) {
	const track = await sequence.getVideoTrack(videoTrackIndex)
	const CLIP = api().Constants?.TrackItemType?.CLIP ?? 1
	const items = await track.getTrackItems(CLIP, false)
	const halfFrame = 0.01
	for (const trackItem of items) {
		const start = await trackItem.getStartTime()
		if (Math.abs(start.seconds - time.seconds) > halfFrame) continue
		let clip = null
		try {
			clip = api().ClipProjectItem.cast(await trackItem.getProjectItem())
		} catch {}
		let mediaPath = null
		try {
			mediaPath = await clip.getMediaFilePath()
		} catch {}
		return {
			project,
			sequence,
			trackItem,
			clip,
			name: clip?.name,
			mediaPath,
			start,
			end: await trackItem.getEndTime(),
			duration: await trackItem.getDuration(),
			inPoint: await trackItem.getInPoint(),
			trackIndex: videoTrackIndex,
		}
	}
	return null
}

/** Re-read a selected clip's timing and track (after a trim or a move). Throws if the track item is gone. */
async function refreshTiming(sel) {
	const t = sel.trackItem
	let trackIndex = sel.trackIndex
	try {
		trackIndex = await t.getTrackIndex()
	} catch {}
	return { ...sel, start: await t.getStartTime(), end: await t.getEndTime(), duration: await t.getDuration(), inPoint: await t.getInPoint(), trackIndex }
}

/** Point an existing project item at another revision's frames. Not undoable in Premiere. */
async function relink(clip, framePath) {
	if (typeof clip.canChangeMediaPath === 'function' && !(await clip.canChangeMediaPath())) return { ok: false, reason: 'canChangeMediaPath() is false' }
	const ok = await clip.changeMediaFilePath(framePath, true)
	const now = await clip.getMediaFilePath().catch(() => null)
	return { ok: !!ok && (core.samePath(now, framePath) || core.sameFramesDir(now, framePath)), returned: ok, mediaPath: now }
}

/**
 * Mark in = 0 and out = outSeconds on a bin item, so an overwrite places only that part (the
 * graphic) and the media after it (the tail) stays available for dragging the clip longer.
 * Throws if this Premiere has no way to set them.
 */
async function setSourceRange(project, clip, outSeconds) {
	const TickTime = api().TickTime
	const zero = TickTime.createWithSeconds(0)
	const out = TickTime.createWithSeconds(outSeconds)
	const errors = []
	const tries = [
		['createSetInOutPointsAction', (c) => [c.createSetInOutPointsAction(zero, out)]],
		['createSetInPointAction + createSetOutPointAction', (c) => [c.createSetInPointAction(zero), c.createSetOutPointAction(out)]],
	]
	for (const item of [...new Set([clip, plainOf(clip)])]) {
		for (const [name, make] of tries) {
			try {
				transact(project, 'Mark OGraf graphic', () => make(item))
				return name
			} catch (e) {
				errors.push(`${name}: ${e.message || e}`)
			}
		}
	}
	throw new Error(`Could not mark the graphic's length on the bin item (${errors.join('; ')})`)
}

/** Shorten a track item to durationFrames (from its start), e.g. before a shorter clip overwrites it. */
async function setTrackItemLength(project, sel, durationFrames, fps) {
	// A fresh TickTime: never call add() on sel.start, which the overwrite uses afterwards.
	const end = api().TickTime.createWithSeconds(sel.start.seconds + durationFrames / fps)
	transact(project, 'Shorten OGraf graphic', () => [sel.trackItem.createSetEndAction(end)])
}

/** Make a track item show the whole graphic: in point 0, length = durationFrames. */
async function fitTrackItem(project, sel, durationFrames, fps) {
	const TickTime = api().TickTime
	const length = TickTime.createWithSeconds(durationFrames / fps)
	const zero = TickTime.createWithSeconds(0)
	const end = TickTime.createWithSeconds(sel.start.seconds + durationFrames / fps)
	transact(project, 'Fit OGraf graphic', () => [
		sel.trackItem.createSetInPointAction(zero),
		sel.trackItem.createSetOutPointAction(length),
		sel.trackItem.createSetEndAction(end),
	])
}

function seconds(tickTime) {
	return tickTime?.seconds
}

module.exports = {
	sequenceInfo,
	sequenceInOut,
	activeProject,
	importFrames,
	findClipByMediaPath,
	jobItems,
	usedMediaPaths,
	removeItems,
	ensurePlaceholder,
	interpret,
	readInterpretation,
	rename,
	writeJobRef,
	readJobRef,
	place,
	selectedClips,
	ografClips,
	trackItemAt,
	refreshTiming,
	relink,
	fitTrackItem,
	setTrackItemLength,
	setSourceRange,
	seconds,
}
