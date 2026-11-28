// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers for the Premiere panel: no UXP, no Premiere, no network.
 * Everything here is unit-tested in Node (test/core.test.js).
 */

const FORMAT_IDS = ['1080i50', '1080p25', '1080p50', '2160p25', '2160p50', '1080x1920p25', '1080x1920p50', '1080x1080p25', '1080x1080p50']

/** Premiere's tick rate (ticks per second). */
const TICKS_PER_SECOND = 254016000000

/** Name of our field in Premiere's project metadata. */
const META_FIELD = 'OGrafJob'
const META_NS = 'http://ns.adobe.com/premierePrivateProjectMetaData/1.0/'
const META_PREFIX = 'premierePrivateProjectMetaData'

/** The placeholder still the panel puts in the bin; recognised by its file name wherever it lives. */
const PLACEHOLDER_FILE = 'ograf-placeholder.png'
const PLACEHOLDER_NAME = 'OGraf graphic'

function isPlaceholder(mediaPath) {
	return String(mediaPath || '').replace(/\\/g, '/').split('/').pop().toLowerCase() === PLACEHOLDER_FILE
}

const ULID = '[0-9A-HJKMNP-TV-Z]{26}'
const JOBREF_RE = new RegExp(`^([a-z][a-z0-9_-]+):(${ULID})$`, 'i')
const TAG_RE = new RegExp(`\\[ograf ([a-z][a-z0-9_-]+:${ULID})\\]`, 'i')
const PATH_RE = new RegExp(`[\\\\/](${ULID})[\\\\/]rev-\\d{4,}[\\\\/]frames[\\\\/]`, 'i')

/**
 * Pick the OGraf format matching a Premiere sequence.
 * seq: { width, height, fps, interlaced }. Returns a format id, or null if nothing fits.
 */
function formatFromSequence({ width, height, fps, interlaced }) {
	const rate = Math.round(fps * 100) / 100
	if (height === 2160 && width === 3840) {
		if (rate === 25) return '2160p25'
		if (rate === 50) return '2160p50'
		return null
	}
	if (height === 1080 && width === 1920) {
		if (rate === 25) return interlaced ? '1080i50' : '1080p25'
		if (rate === 50) return '1080p50'
	}
	// Social media: vertical and square are progressive only.
	if (width === 1080 && (height === 1920 || height === 1080) && !interlaced) {
		if (rate === 25 || rate === 50) return `1080x${height}p${rate}`
	}
	return null
}

/**
 * For a sequence at a frame rate OGraf has no format for (23.976, 24, 29.97, 30, 59.94, 60 fps):
 * the format of the same size at the closest rate (25 or 50 fps; interlaced 1080 stays 1080i50).
 * Premiere conforms the clip on playback. Returns null for sizes OGraf doesn't render.
 */
function nearestFormat({ width, height, fps, interlaced }) {
	const fifty = fps > 37.5
	if (width === 1920 && height === 1080) return interlaced ? '1080i50' : fifty ? '1080p50' : '1080p25'
	if (width === 3840 && height === 2160) return fifty ? '2160p50' : '2160p25'
	if (width === 1080 && (height === 1920 || height === 1080)) return `1080x${height}p${fifty ? 50 : 25}`
	return null
}

/** Frames per second of an OGraf format id: 1080p25 → 25, 1080x1920p50 → 50, 1080i50 → 25 (frames, not fields). */
function formatFps(id) {
	const m = /([pi])(\d+)$/.exec(String(id || ''))
	if (!m) return NaN
	return m[1] === 'i' ? Number(m[2]) / 2 : Number(m[2])
}

/** Frames per second from a Premiere FrameRate-like object ({ ticksPerFrame } or { value }). */
function fpsOf(frameRate) {
	if (!frameRate) return NaN
	if (typeof frameRate === 'number') return frameRate
	if (frameRate.ticksPerFrame > 0) return TICKS_PER_SECOND / frameRate.ticksPerFrame
	return Number(frameRate.value)
}

function secondsToFrames(seconds, fps) {
	return Math.round(seconds * fps)
}

function parseJobRef(ref) {
	const m = JOBREF_RE.exec(String(ref || '').trim())
	return m ? { alias: m[1], jobId: m[2].toUpperCase(), ref: `${m[1]}:${m[2].toUpperCase()}` } : null
}

/** "[ograf local:01J…]" appended to the bin item name, as a fallback identifier. */
function nameTag(jobRef) {
	return `[ograf ${jobRef}]`
}

function jobRefFromName(name) {
	const m = TAG_RE.exec(String(name || ''))
	return m ? parseJobRef(m[1]) : null
}

/** Job id from a frame path like …/<jobId>/rev-0002/frames/000000.png (alias unknown). */
function jobIdFromMediaPath(p) {
	const m = PATH_RE.exec(String(p || ''))
	return m ? m[1].toUpperCase() : null
}

/** First frame of a revision directory, in the directory's own path style. */
function firstFramePath(revisionDir) {
	const sep = revisionDir.includes('\\') && !revisionDir.includes('/') ? '\\' : '/'
	return revisionDir.replace(/[\\/]+$/, '') + sep + 'frames' + sep + '000000.png'
}

/** Compare file paths across slash styles and (on Windows-style paths) case. */
function samePath(a, b) {
	const norm = (p) => {
		let s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
		if (/^[a-z]:\//i.test(s) || s.startsWith('//')) s = s.toLowerCase()
		return s
	}
	return norm(a) === norm(b)
}

/** True when two paths point into the same frames folder (numbered stills may report any frame). */
function sameFramesDir(a, b) {
	const dir = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '')
	return samePath(dir(a), dir(b))
}

/** A readable clip name: "<graphic> – <first text> [ograf alias:id]". */
function clipLabel({ graphicName, data, jobRef }) {
	let text = ''
	for (const v of Object.values(data || {})) {
		if (typeof v === 'string' && v.trim()) {
			text = v.trim().replace(/\s+/g, ' ')
			break
		}
	}
	if (text.length > 40) text = text.slice(0, 39) + '…'
	const head = [graphicName || 'OGraf', text].filter(Boolean).join(' – ')
	return `${head} ${nameTag(jobRef)}`
}

function escapeXml(s) {
	return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function unescapeXml(s) {
	return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** Read our field from the XMP string returned by Metadata.getProjectMetadata. */
function getMetaField(xml, field = META_FIELD) {
	const re = new RegExp(`<${META_PREFIX}:${field}>([\\s\\S]*?)</${META_PREFIX}:${field}>`)
	const m = re.exec(String(xml || ''))
	if (m) return unescapeXml(m[1].trim())
	const attr = new RegExp(`${META_PREFIX}:${field}="([^"]*)"`).exec(String(xml || ''))
	return attr ? unescapeXml(attr[1]) : null
}

/**
 * Return the XMP string with our field set. Handles an empty string, an rdf:Description
 * with or without our namespace, self-closing descriptions, and an existing value.
 */
function setMetaField(xml, value, field = META_FIELD) {
	const el = `<${META_PREFIX}:${field}>${escapeXml(value)}</${META_PREFIX}:${field}>`
	let s = String(xml || '')
	if (!s.includes('<rdf:Description')) {
		return (
			'<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
			'<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
			'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
			`<rdf:Description rdf:about="" xmlns:${META_PREFIX}="${META_NS}">\n` +
			`${el}\n` +
			'</rdf:Description>\n</rdf:RDF>\n</x:xmpmeta>\n<?xpacket end="w"?>'
		)
	}
	const existing = new RegExp(`<${META_PREFIX}:${field}>[\\s\\S]*?</${META_PREFIX}:${field}>|<${META_PREFIX}:${field}\\s*/>`)
	if (existing.test(s)) return s.replace(existing, el)
	const attr = new RegExp(`\\s${META_PREFIX}:${field}="[^"]*"`)
	s = s.replace(attr, '')

	// Prefer the description that already declares our namespace; else the first one.
	const descs = [...s.matchAll(/<rdf:Description\b[^>]*?(\/?)>/g)]
	const target = descs.find((m) => m[0].includes(`xmlns:${META_PREFIX}=`)) || descs[0]
	let open = target[0]
	const selfClosing = target[1] === '/'
	if (!open.includes(`xmlns:${META_PREFIX}=`)) {
		open = open.replace(/<rdf:Description\b/, `<rdf:Description xmlns:${META_PREFIX}="${META_NS}"`)
	}
	const replacement = selfClosing ? open.replace(/\s*\/>$/, '>') + `\n${el}\n</rdf:Description>` : `${open}\n${el}`
	return s.slice(0, target.index) + replacement + s.slice(target.index + target[0].length)
}

/**
 * Move a job's markers with a trim. oldFrames: the render's length; headFrames: frames trimmed off
 * the start; newFrames: the clip's new length.
 * - The out marker keeps its distance to the end (the out animation stays at the clip's end).
 * - Step ("continue") markers keep their place on the timeline (shift by the head trim).
 * - A marker that falls outside the new clip goes back to automatic.
 * "auto" and custom (array) schedules are returned unchanged.
 */
function shiftSchedule(schedule, { oldFrames, newFrames, headFrames = 0 }) {
	if (!schedule || schedule === 'auto' || Array.isArray(schedule) || typeof schedule !== 'object') return schedule ?? 'auto'
	const out = {}
	if (Number.isInteger(schedule.outFrame)) {
		const o = newFrames - (oldFrames - schedule.outFrame)
		if (o > 0 && o < newFrames) out.outFrame = o
	}
	if (Array.isArray(schedule.steps)) {
		const limit = out.outFrame ?? newFrames
		const steps = schedule.steps.map((s) => (Number.isInteger(s) && s - headFrames > 0 && s - headFrames < limit ? s - headFrames : null))
		if (steps.some((s) => s !== null)) out.steps = steps
	}
	return Object.keys(out).length ? out : 'auto'
}

/**
 * The sequence's In/Out as a range to place a graphic in, or null when none is marked.
 * Premiere reports unmarked points as 0 and the sequence end (or as an empty or negative range);
 * all of those count as "not marked". Seconds in, { inSeconds, outSeconds } out.
 */
function markedRange({ inSeconds, outSeconds, endSeconds }) {
	const i = Number(inSeconds)
	const o = Number(outSeconds)
	if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o - i < 0.001) return null
	const end = Number(endSeconds)
	if (i < 0.001 && Number.isFinite(end) && end > 0 && o >= end - 0.001) return null
	return { inSeconds: i, outSeconds: o }
}

/** A lock is live if present and refreshed within staleMs (the editor refreshes it every minute). */
function lockIsLive(lock, now = Date.now(), staleMs = 5 * 60_000) {
	if (!lock) return false
	const since = Date.parse(lock.since)
	return !Number.isFinite(since) || now - since < staleMs
}

module.exports = {
	FORMAT_IDS,
	TICKS_PER_SECOND,
	META_FIELD,
	PLACEHOLDER_FILE,
	PLACEHOLDER_NAME,
	isPlaceholder,
	formatFromSequence,
	nearestFormat,
	fpsOf,
	formatFps,
	secondsToFrames,
	parseJobRef,
	nameTag,
	jobRefFromName,
	jobIdFromMediaPath,
	firstFramePath,
	samePath,
	sameFramesDir,
	clipLabel,
	getMetaField,
	setMetaField,
	lockIsLive,
	shiftSchedule,
	markedRange,
}
