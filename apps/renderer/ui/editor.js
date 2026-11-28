// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { buildForm } from './form.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
// The service token arrives in the address; keep it out of it (and of anything that could read the
// address) from here on. A reload finds it in this window's session storage.
const token = (() => {
	let t = params.get('token')
	try {
		if (t) sessionStorage.setItem('ograf.token', t)
		else t = sessionStorage.getItem('ograf.token')
	} catch {}
	params.delete('token')
	history.replaceState(null, '', `${location.pathname}?${params}`)
	return t
})()
const ctx = {
	token,
	jobs: params.get('jobs'),
	jobId: params.get('job'),
	project: params.get('project'),
	durationOverride: params.get('duration') ? parseInt(params.get('duration'), 10) : null,
	formatOverride: params.get('format'),
	closeWhenDone: params.get('close') === '1',
	renderInBackground: params.get('bgrender') === '1', // Save closes at once; the render runs on in the app
	lockedBy: params.get('lockedBy'),
	timelineFrame: params.get('bg') === '1', // the NLE passed the picture at its playhead
}

const state = {
	config: null,
	info: null, // job info from API
	graphic: null, // { ref, key, baseUrl, manifest, defaults, problems }
	form: null,
	format: null,
	durationFrames: null,
	schedule: 'auto', // 'auto' | { outFrame } (out marker) | custom action list
	plan: null,
	sample: 0,
	playing: false,
	busy: false,
}

// ---------------------------------------------------------------- API

async function api(method, path, body, { job = true } = {}) {
	const url = new URL(path, location.origin)
	if (job) {
		url.searchParams.set('jobs', ctx.jobs)
		if (ctx.project) url.searchParams.set('project', ctx.project)
	}
	const res = await fetch(url, {
		method,
		headers: { 'X-Ograf-Token': ctx.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	const json = await res.json().catch(() => ({}))
	if (!res.ok) throw new Error(json.error || `${res.status} ${res.statusText}`)
	return json
}

// ---------------------------------------------------------------- Preview

/**
 * Calls into a preview frame. The frame runs third-party graphic code, so it is on another origin
 * (the service's preview server: no /api, no token) and sandboxed; we only talk by messages.
 */
let previewOrigin = null
const frameCalls = new Map() // id -> { resolve, reject }
const frameReady = new Map() // frame window -> resolve
let nextCallId = 1
window.addEventListener('message', (e) => {
	if (e.origin !== previewOrigin || !e.data || typeof e.data !== 'object') return
	if (e.data.ograf === 'ready') {
		frameReady.get(e.source)?.()
		return
	}
	const call = e.data.ograf === 'result' && frameCalls.get(e.data.id)
	if (!call || call.source !== e.source) return
	frameCalls.delete(e.data.id)
	if (e.data.error) call.reject(new Error(e.data.error))
	else call.resolve(e.data.result)
})
function callFrame(frame, method, ...args) {
	const w = frame?.contentWindow
	if (!w) return Promise.resolve()
	const id = nextCallId++
	return new Promise((resolve, reject) => {
		frameCalls.set(id, { resolve, reject, source: w })
		w.postMessage({ ograf: 'call', id, method, args }, previewOrigin)
	})
}

/** Double-buffered iframes running the same runtime as the renderer. */
class Preview {
	constructor(container) {
		this.container = container
		this.active = null
		this.gen = 0
		this.seeking = false
		this.pendingTs = null
	}

	async load({ mainUrl, data, frameRate, schedule, timestamp, emulate, epochMs }) {
		const gen = ++this.gen
		if (!previewOrigin) previewOrigin = new URL((await api('GET', '/api/config', undefined, { job: false })).previewUrl).origin
		const frame = document.createElement('iframe')
		frame.setAttribute('sandbox', 'allow-scripts allow-same-origin') // its own origin, not ours: no top navigation, popups or forms
		frame.referrerPolicy = 'no-referrer'
		frame.src = `${previewOrigin}/runtime/render.html`
		this.container.append(frame)
		this._applyScale(frame)
		try {
			await new Promise((resolve, reject) => {
				const t = setTimeout(() => reject(new Error('Failed to load runtime')), 10000)
				frame.onerror = () => reject(new Error('Failed to load runtime'))
				frameReady.set(frame.contentWindow, () => (clearTimeout(t), resolve()))
			})
			frameReady.delete(frame.contentWindow)
			const [width, height] = layoutSize()
			// mainUrl is a path ("/g/<key>/..."): the frame resolves it on the preview origin.
			await callFrame(frame, 'load', { mainUrl, data, width, height, frameRate, emulate, epochMs, sampleRate: frameRate })
			await callFrame(frame, 'setSchedule', schedule)
			await callFrame(frame, 'seek', timestamp)
		} catch (e) {
			frame.remove()
			if (gen === this.gen) throw e
			return
		}
		if (gen !== this.gen) {
			frame.remove() // superseded by a newer load
			return
		}
		const old = this.active
		this.active = frame
		frame.classList.add('active')
		if (old) {
			callFrame(old, 'dispose').catch(() => {})
			old.remove()
		}
	}

	/** Seek, coalescing rapid requests (scrubbing) to the latest timestamp. */
	async seek(ts) {
		if (!this.active) return
		if (this.seeking) {
			this.pendingTs = ts
			return
		}
		this.seeking = true
		try {
			let next = ts
			while (next !== null) {
				this.pendingTs = null
				if (this.active) await callFrame(this.active, 'seek', next)
				next = this.pendingTs
			}
		} catch (e) {
			showBanner(`Graphic error while seeking: ${e.message}`, true)
		} finally {
			this.seeking = false
		}
	}

	setScale(scale) {
		this.scale = scale
		for (const f of this.container.querySelectorAll('iframe')) this._applyScale(f)
	}

	_applyScale(f) {
		const [w, h] = layoutSize()
		f.style.width = `${w}px`
		f.style.height = `${h}px`
		f.style.transform = `scale(${this.scale || 0.5})`
	}
}

const preview = new Preview($('frames'))

/** CSS size the graphic is laid out in: 1920×1080, or 1080×1920 / 1080×1080 for social formats. */
const layoutSize = () => fmtInfo()?.layout ?? [1920, 1080]

function layoutViewport() {
	const [w, h] = layoutSize()
	const stage = $('stage').getBoundingClientRect()
	const scale = Math.min(stage.width / w, stage.height / h)
	$('viewport').style.width = `${Math.floor(w * scale)}px`
	$('viewport').style.height = `${Math.floor(h * scale)}px`
	preview.setScale(scale)
}
new ResizeObserver(layoutViewport).observe($('stage'))

// ---------------------------------------------------------------- Time helpers

const fmtInfo = () => state.config?.formats.find((f) => f.id === state.format)
const sampleRate = () => state.plan?.format.sampleRate ?? [25, 1]
/** Graphic time for sample i: exactly what the renderer seeks to (self-timed graphics are remapped). */
const sampleTs = (i) => {
	if (state.plan?.timestamps) return state.plan.timestamps[Math.max(0, Math.min(i, state.plan.timestamps.length - 1))]
	const [n, d] = sampleRate()
	return (i * 1000 * d) / n
}
const fieldsPerFrame = () => (state.plan?.format.interlaced ? 2 : 1)
const timelineFps = () => {
	const [n, d] = state.plan?.format.frameRate ?? [25, 1]
	return n / d
}

function timecode(frames, fps) {
	const f = Math.round(fps)
	const pad = (n) => String(n).padStart(2, '0')
	const ff = frames % f
	const s = Math.floor(frames / f)
	return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`
}

function updateTimeDisplay() {
	const interlaced = state.plan?.format.interlaced
	const frame = interlaced ? Math.floor(state.sample / 2) : state.sample
	const field = interlaced ? `.${(state.sample % 2) + 1}` : ''
	const total = state.plan ? state.plan.durationFrames : 0
	$('tc').textContent = `${timecode(frame, timelineFps())}${field} / ${timecode(total, timelineFps())}`
	$('scrub').value = String(state.sample)
}

async function seekSample(i) {
	if (!state.plan) return
	state.sample = Math.max(0, Math.min(state.plan.sampleCount - 1, i))
	updateTimeDisplay()
	await preview.seek(sampleTs(state.sample))
}

// ---------------------------------------------------------------- Transport

function setPlaying(on) {
	state.playing = on
	$('play').textContent = on ? '❚❚' : '▶'
	if (!on) return
	if (state.sample >= state.plan.sampleCount - 1) state.sample = 0
	const startSample = state.sample
	const t0 = performance.now()
	const [n, d] = sampleRate()
	const tick = async () => {
		if (!state.playing) return
		const i = startSample + Math.floor(((performance.now() - t0) / 1000) * (n / d))
		if (i >= state.plan.sampleCount) {
			await seekSample(state.plan.sampleCount - 1)
			setPlaying(false)
			return
		}
		await seekSample(i)
		requestAnimationFrame(tick)
	}
	requestAnimationFrame(tick)
}

$('play').onclick = () => setPlaying(!state.playing)
$('toStart').onclick = () => (setPlaying(false), seekSample(0))
$('toEnd').onclick = () => (setPlaying(false), seekSample(Infinity))
$('stepBack').onclick = () => (setPlaying(false), seekSample(state.sample - 1))
$('stepFwd').onclick = () => (setPlaying(false), seekSample(state.sample + 1))
$('scrub').oninput = (e) => (setPlaying(false), seekSample(parseInt(e.target.value, 10)))

document.addEventListener('keydown', (e) => {
	if (!$('picker').hidden) {
		if (e.key === 'Escape' && state.graphic) closePicker()
		return
	}
	if (e.target?.closest?.('input, textarea, select')) return
	if (e.key === ' ') (e.preventDefault(), setPlaying(!state.playing))
	else if (e.key === 'ArrowLeft') (setPlaying(false), seekSample(state.sample - (e.shiftKey ? 10 : 1)))
	else if (e.key === 'ArrowRight') (setPlaying(false), seekSample(state.sample + (e.shiftKey ? 10 : 1)))
	else if (e.key === 'Home') (setPlaying(false), seekSample(0))
	else if (e.key === 'End') (setPlaying(false), seekSample(Infinity))
	else if ((e.key === 'o' || e.key === 'O') && !e.ctrlKey && !e.metaKey && !$('setOut').disabled) {
		setPlaying(false)
		setOutFrame(Math.floor(state.sample / fieldsPerFrame()))
	} else if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !$('setStep').hidden && !ctx.lockedBy) {
		setPlaying(false)
		setNearestStep()
	}
})

$('bg').onchange = (e) => {
	const v = e.target.value
	$('viewport').className = `viewport bg-${v}`
	$('viewport').style.backgroundImage = v === 'timeline' && timelineFrameUrl ? `url("${timelineFrameUrl}")` : ''
	// The timeline frame is there only when the NLE passed one: not remembered as the preference.
	if (v === 'timeline') return
	try {
		localStorage.setItem('ograf.bg', v)
	} catch {}
}

let timelineFrameUrl = null // blob: URL of the timeline frame (fetched with the token header, never in a URL)

/**
 * "Timeline frame": the NLE's picture at the playhead, only shown here (never rendered). Listed
 * after Checkerboard and chosen by default when the NLE passed one.
 */
async function addTimelineFrame() {
	if (!ctx.timelineFrame) return false
	try {
		const res = await fetch(`/api/jobs/${ctx.jobId}/background`, { headers: { 'X-Ograf-Token': ctx.token } })
		if (!res.ok) return false
		timelineFrameUrl = URL.createObjectURL(await res.blob())
	} catch {
		return false
	}
	const opt = new Option('Timeline frame', 'timeline')
	$('bg').insertBefore(opt, $('bg').options[1] ?? null)
	return true
}
$('safeToggle').onchange = (e) => {
	$('safe').style.display = e.target.checked ? '' : 'none' // SVG elements ignore the .hidden property
	try {
		localStorage.setItem('ograf.safe', e.target.checked ? '1' : '0')
	} catch {}
}

// ---------------------------------------------------------------- UI state

function showBanner(msg, error = false) {
	const b = $('banner')
	b.hidden = !msg
	b.textContent = msg || ''
	b.classList.toggle('error', error)
}

function setStatus(msg, kind = '') {
	$('status').textContent = msg || ''
	$('status').className = `status ${kind}`
}

function currentData() {
	return state.form ? state.form.getValue() : {}
}

function isDirty() {
	const job = state.info?.job
	if (!job) return false
	return (
		job.graphic?.ref !== state.graphic?.ref ||
		job.format !== state.format ||
		job.durationFrames !== state.durationFrames ||
		JSON.stringify(job.schedule ?? 'auto') !== JSON.stringify(state.schedule) ||
		JSON.stringify(job.data) !== JSON.stringify(currentData()) ||
		!state.info.current
	)
}

function refreshDirty() {
	if (state.busy) return
	if (ctx.lockedBy) return setStatus(`Read-only: being edited by ${ctx.lockedBy}`, 'error')
	if (!state.graphic) return setStatus('Choose a graphic to start.')
	if (state.graphic.problems?.length) return setStatus('This graphic cannot be rendered.', 'error')
	if (isDirty()) setStatus(state.info.current ? 'Unsaved changes' : 'Not rendered yet', 'dirty')
	else setStatus(`Up to date (${state.info.current})`, 'ok')
	updateSaveButton()
}

function updateSaveButton() {
	$('save').disabled = state.busy || !!ctx.lockedBy || !state.graphic || !!state.graphic.problems?.length
	const rendered = !!state.info?.current && !state.busy
	$('reveal').disabled = !rendered
	$('export').disabled = !rendered
}

function renderHeader() {
	const m = state.graphic?.manifest
	$('graphicName').textContent = m ? m.name || m.id : 'No graphic selected'
	$('graphicMeta').textContent = m ? `v${m.version ?? '?'}` : ''
	const f = fmtInfo()
	$('formatPill').textContent = f ? `${f.id} · ${f.width}×${f.height}` : ''
	$('durationPill').textContent = state.plan ? `${timecode(state.durationFrames, timelineFps())} (${state.durationFrames} fr)` : ''
	$('jobPill').textContent = ctx.jobId
	// Saved locally because the shared storage (NEXIS) couldn't be reached when it was created.
	const from = state.info?.job?.savedLocallyFrom
	const local = from && state.info.jobsRef !== from
	$('storagePill').hidden = !local
	if (local) {
		$('storagePill').textContent = `Saved on this computer: ${from} can't be reached`
		$('storagePill').title = `Other workstations can't open this graphic yet. When ${from} is back, the OGraf renderer offers to move it there.`
	}
}

function renderRevisions() {
	const list = $('revisions')
	const info = state.info
	if (!info.revisions.length) {
		list.innerHTML = '<li class="muted">No renders yet</li>'
		return
	}
	list.replaceChildren(
		...[...info.revisions].reverse().map((r) => {
			const li = document.createElement('li')
			const when = r.renderedAt ? new Date(r.renderedAt).toLocaleString() : ''
			const summary = r.data ? Object.values(r.data).filter((v) => typeof v === 'string' && v).join(' · ') : ''
			li.innerHTML = `<span class="rev-name"></span><span class="rev-meta"></span>`
			li.querySelector('.rev-name').textContent = r.name
			li.querySelector('.rev-meta').textContent = [summary, when].filter(Boolean).join(' — ')
			li.title = `${r.format ?? ''} · ${r.frames ?? '?'} frames · ${r.renderedBy ?? ''}`
			if (r.name === info.current) {
				const b = document.createElement('span')
				b.className = 'badge'
				b.textContent = 'current'
				li.append(b)
			} else {
				const btn = document.createElement('button')
				btn.className = 'secondary small'
				btn.textContent = 'Restore'
				btn.disabled = !!ctx.lockedBy
				btn.onclick = () => restoreRevision(r.name)
				li.append(btn)
			}
			return li
		})
	)
}

function buildContentForm(data) {
	const schema = state.graphic?.manifest?.schema
	let timer = null
	state.form = buildForm(schema, data, () => {
		refreshDirty()
		clearTimeout(timer)
		timer = setTimeout(reloadPreview, 350)
	})
	$('form').replaceChildren(state.form.el)
	if (ctx.lockedBy) $('form').querySelectorAll('input, textarea, select, button').forEach((el) => (el.disabled = true))
}

function renderOutputSettings() {
	$('format').replaceChildren(
		...state.config.formats.map((f) => {
			const o = document.createElement('option')
			o.value = f.id
			o.textContent = `${f.id} — ${f.width}×${f.height}${f.interlaced ? ' interlaced' : ''}`
			return o
		})
	)
	$('format').value = state.format
	$('duration').value = String(state.durationFrames)
	const job = state.info.job
	const notes = []
	if (ctx.durationOverride && ctx.durationOverride !== job.durationFrames) notes.push(`Clip length from the timeline: ${ctx.durationOverride} frames (was ${job.durationFrames}).`)
	if (ctx.formatOverride && ctx.formatOverride !== job.format) notes.push(`Project format: ${ctx.formatOverride} (was ${job.format}).`)
	$('durationHelp').textContent = notes.join(' ')
	$('format').disabled = $('duration').disabled = !!ctx.lockedBy
	layoutViewport() // the format decides the preview's shape
}

$('format').onchange = async (e) => {
	state.format = e.target.value
	layoutViewport()
	await replan()
}
$('duration').onchange = async (e) => {
	const v = parseInt(e.target.value, 10)
	if (!(v > 0)) return (e.target.value = String(state.durationFrames))
	state.durationFrames = v
	const s = sched()
	const notes = []
	if (s.outFrame >= v) {
		delete s.outFrame
		notes.push('out marker')
	}
	if (s.steps?.some((f) => f !== null && f >= v)) {
		s.steps = s.steps.map((f) => (f !== null && f >= v ? null : f))
		notes.push('step markers')
	}
	if (notes.length) {
		setSched(s)
		setStatus(`The ${notes.join(' and ')} were after the new end, so they are back on Auto.`, 'dirty')
	}
	await replan()
}

// ---------------------------------------------------------------- Out marker

const hasCustomSchedule = () => Array.isArray(state.schedule)

/** The timing choice as an object ({ outFrame?, steps? }); "auto" = {}. */
const sched = () => (state.schedule && typeof state.schedule === 'object' && !Array.isArray(state.schedule) ? { ...state.schedule } : {})
function setSched(s) {
	if (s.steps && s.steps.every((v) => v === null || v === undefined)) delete s.steps
	state.schedule = Object.keys(s).length ? s : 'auto'
}

function renderOutMarker() {
	const plan = state.plan
	const auto = sched().outFrame === undefined
	$('outAuto').checked = auto
	$('outAuto').disabled = $('outFrame').disabled = $('setOut').disabled = !!ctx.lockedBy || hasCustomSchedule() || !plan
	if (!plan || plan.outAt == null) {
		$('outMarker').hidden = true
		$('outTc').textContent = ''
		return
	}
	const [n, d] = plan.format.frameRate
	const outFrame = Math.round((plan.outAt / 1000) * (n / d))
	$('outFrame').value = String(outFrame)
	$('outFrame').readOnly = auto
	$('outTc').textContent = timecode(outFrame, timelineFps())
	// Marker over the scrubber: position of the out sample along the track.
	const outSample = outFrame * fieldsPerFrame()
	const pct = plan.sampleCount > 1 ? outSample / (plan.sampleCount - 1) : 0
	$('outMarker').hidden = false
	$('outMarker').style.left = `calc(8px + (100% - 16px) * ${pct.toFixed(5)} - 1px)`
	$('outMarker').title = `Out-animation starts at ${timecode(outFrame, timelineFps())}${auto ? ' (auto)' : ''}`
	$('outMarker').classList.toggle('auto', auto)
	const secs = (plan.outDuration / 1000).toFixed(2)
	$('scheduleInfo').textContent = `Out at ${timecode(outFrame, timelineFps())} (${auto ? 'auto' : 'marker'}), out-animation ${secs} s`
}

async function setOutFrame(frame) {
	const s = sched()
	if (frame === 'auto') delete s.outFrame
	else s.outFrame = Math.max(0, Math.min(state.durationFrames - 1, frame))
	setSched(s)
	await replan()
}

// ---------------------------------------------------------------- Step markers ("continue")

const stepCount = () => state.plan?.stepCount ?? 1
const frameOf = (ms) => {
	const [n, d] = state.plan.format.frameRate
	return Math.round((ms / 1000) * (n / d))
}

function renderStepMarkers() {
	const plan = state.plan
	const steps = plan?.steps || []
	const show = !!plan && stepCount() > 1 && !hasCustomSchedule() && plan.mode !== 'self-timed'
	$('stepsField').hidden = !show
	$('stepMarkers').replaceChildren()
	$('setStep').hidden = !show
	if (!show) return
	const rows = steps.map((s, k) => {
		const frame = frameOf(s.at)
		const row = document.createElement('div')
		row.className = 'row step-row'
		row.innerHTML = `<span class="step-label">Step ${s.step}</span><input type="number" min="0" step="1" /><span class="muted small"></span><label class="checkbox inline"><input type="checkbox" /> Auto</label>`
		const [num, auto] = row.querySelectorAll('input')
		num.value = String(frame)
		num.readOnly = s.auto
		num.disabled = auto.disabled = !!ctx.lockedBy
		auto.checked = s.auto
		row.querySelector('.muted').textContent = timecode(frame, timelineFps())
		num.onchange = () => {
			const v = parseInt(num.value, 10)
			if (Number.isInteger(v) && v >= 0) setStepFrame(k, v)
		}
		auto.onchange = () => setStepFrame(k, auto.checked ? null : frame)

		// Marker on the scrubber
		const m = document.createElement('div')
		m.className = 'step-marker' + (s.auto ? ' auto' : '')
		const pct = plan.sampleCount > 1 ? (frame * fieldsPerFrame()) / (plan.sampleCount - 1) : 0
		m.style.left = `calc(8px + (100% - 16px) * ${pct.toFixed(5)} - 1px)`
		m.title = `Step ${s.step} (continue) at ${timecode(frame, timelineFps())}${s.auto ? ' (auto)' : ''}`
		m.innerHTML = `<span>${s.step}</span>`
		$('stepMarkers').append(m)
		return row
	})
	$('stepRows').replaceChildren(...rows)
}

async function setStepFrame(index, frame) {
	const s = sched()
	const n = stepCount() - 1
	const steps = Array.from({ length: n }, (_, k) => s.steps?.[k] ?? null)
	steps[index] = frame === null ? null : Math.max(0, Math.min(state.durationFrames - 1, frame))
	s.steps = steps
	setSched(s)
	await replan()
}

/** C / "Set continue": move the step marker nearest the playhead to the playhead. */
async function setNearestStep() {
	const steps = state.plan?.steps || []
	if (!steps.length) return
	const frame = Math.floor(state.sample / fieldsPerFrame())
	let best = 0
	for (let k = 1; k < steps.length; k++) if (Math.abs(frameOf(steps[k].at) - frame) < Math.abs(frameOf(steps[best].at) - frame)) best = k
	await setStepFrame(best, frame)
}
$('setStep').onclick = () => setNearestStep()

$('outAuto').onchange = (e) => {
	if (e.target.checked) setOutFrame('auto')
	else setOutFrame(parseInt($('outFrame').value, 10) || 0)
}
$('outFrame').onchange = (e) => {
	const v = parseInt(e.target.value, 10)
	if (Number.isInteger(v) && v >= 0) setOutFrame(v)
}
$('setOut').onclick = () => setOutFrame(Math.floor(state.sample / fieldsPerFrame()))

// ---------------------------------------------------------------- Graphic / plan / preview

async function selectGraphic(ref, { keepData, fromPicker = false } = {}) {
	$('loading').hidden = false
	try {
		const g = await api('GET', `/api/graphic?ref=${encodeURIComponent(ref)}`, null, { job: true })
		state.graphic = g
		const base = { ...g.defaults }
		// Keep values for fields with the same name when switching graphics.
		const prev = keepData ?? {}
		for (const k of Object.keys(g.manifest?.schema?.properties ?? {})) if (k in prev) base[k] = prev[k]
		buildContentForm(keepData && keepData === state.info.job.data ? { ...base, ...keepData } : base)
		showBanner(g.problems?.length ? g.problems.join(' ') : '', !!g.problems?.length)
		if (fromPicker) {
			// Markers belong to the previous graphic's animation.
			state.schedule = 'auto'
			// Standalone (no clip length from a timeline): use the graphic's declared length (DaVinci Resolve's v_bmd.duration).
			const secs = g.manifest?.v_bmd?.duration
			const f = state.config.formats.find((x) => x.id === state.format)
			if (!ctx.durationOverride && typeof secs === 'number' && secs > 0 && f) {
				state.durationFrames = Math.max(1, Math.round((secs * f.frameRate[0]) / f.frameRate[1]))
				$('duration').value = String(state.durationFrames)
			}
		}
		await replan({ toHold: fromPicker })
	} finally {
		$('loading').hidden = true
	}
}

/** A sample where the graphic is fully on screen: 2 s in, or just before the out marker if that is earlier. */
function holdSample() {
	const p = state.plan
	const [n, d] = p.format.sampleRate
	const perMs = n / d / 1000
	const outAt = p.outAt ?? Infinity
	const t = Math.max(0, Math.min(2000, outAt - 300))
	return Math.min(p.sampleCount - 1, Math.round(t * perMs))
}

function timingNote() {
	const t = state.plan?.timing
	if (t?.mode === 'self-timed') {
		return 'Compatibility mode: this graphic plays its own in and out animation and ignores the OGraf schedule. It is held between them so it fits the clip, and the out marker works as usual.'
	}
	if (t?.mode === 'self-timed-unknown') return t.note
	if (state.plan?.emulate) {
		return 'Emulated: this graphic only supports live (real-time) playout. It runs on a virtual clock here, so every frame is exact, but scrubbing backwards replays it from the start and can be slower.'
	}
	return ''
}

async function replan({ toHold = false } = {}) {
	if (!state.graphic || state.graphic.problems?.length) {
		renderHeader()
		refreshDirty()
		return
	}
	$('loading').hidden = false
	try {
		state.plan = await api('POST', '/api/plan', {
			ref: state.graphic.ref,
			format: state.format,
			durationFrames: state.durationFrames,
			schedule: state.schedule,
			data: currentData(),
		})
	} catch (e) {
		showBanner(e.message, true)
		$('loading').hidden = true
		return
	}
	$('scrub').max = String(state.plan.sampleCount - 1)
	$('durationTc').textContent = timecode(state.durationFrames, timelineFps())
	renderOutMarker()
	renderStepMarkers()
	renderHeader()
	refreshDirty()
	if (toHold) state.sample = holdSample()
	if (state.sample >= state.plan.sampleCount) state.sample = state.plan.sampleCount - 1
	await reloadPreview()
}

async function reloadPreview() {
	if (!state.graphic || !state.plan) return
	const [n, d] = state.plan.format.sampleRate
	$('loading').hidden = false
	try {
		await preview.load({
			mainUrl: `${state.graphic.baseUrl}${state.graphic.manifest.main}`,
			data: currentData(),
			frameRate: n / d,
			schedule: state.plan.schedule,
			timestamp: sampleTs(state.sample),
			emulate: !!state.plan.emulate,
			epochMs: Date.parse(state.info?.job?.created) || undefined,
		})
		if (!state.graphic.problems?.length) showBanner(timingNote(), state.plan?.timing?.mode === 'self-timed-unknown')
	} catch (e) {
		showBanner(`Graphic failed to load: ${e.message}`, true)
	} finally {
		$('loading').hidden = true
	}
	updateTimeDisplay()
}

// ---------------------------------------------------------------- Picker

let pickerLibraries = []

const el = (tag, cls, text) => {
	const e = document.createElement(tag)
	if (cls) e.className = cls
	if (text !== undefined) e.textContent = text
	return e
}

async function openPicker() {
	$('picker').hidden = false
	$('pickerClose').hidden = !state.graphic
	$('pickerSearch').value = ''
	await loadLibraries()
	$('pickerSearch').focus()
}

async function loadLibraries(note = '') {
	$('pickerCards').replaceChildren(el('p', 'muted', 'Loading libraries…'))
	try {
		const [lib] = await Promise.all([api('GET', '/api/library', null), loadRundowns()])
		pickerLibraries = lib.libraries
		$('pickerRoot').textContent =
			note ||
			(pickerLibraries.length
				? 'Graphics are read from the folders below. Add a folder to use graphics from another place, such as a shared NEXIS workspace.'
				: 'No graphics libraries yet. Add a folder that contains OGraf graphics.')
		renderPicker()
	} catch (e) {
		$('pickerCards').replaceChildren()
		$('pickerRoot').textContent = `Could not read the libraries: ${e.message}`
	}
}

// ---- Rundowns (imported SPX Packs): one folding section each, items in rundown order

let pickerRundowns = [] // [{ jobsRef, rundown }]

async function loadRundowns() {
	try {
		const { rundowns } = await api('GET', '/api/rundowns', null, { job: false })
		const full = await Promise.all(
			rundowns.map((s) => api('GET', `/api/rundowns/${s.id}?jobs=${encodeURIComponent(s.jobsRef)}`, null, { job: false }).catch(() => null))
		)
		pickerRundowns = full.filter(Boolean)
	} catch {
		pickerRundowns = []
	}
}

/**
 * Which folding sections of the picker are open, remembered per section (rundowns by id,
 * libraries by alias, folders by alias and path). `dflt` applies until the editor toggles one.
 */
function isOpen(store, id, dflt) {
	try {
		const v = JSON.parse(localStorage.getItem(store) || '{}')[id]
		if (typeof v === 'boolean') return v
	} catch {}
	return dflt
}

function setOpen(store, id, open) {
	try {
		const v = JSON.parse(localStorage.getItem(store) || '{}')
		v[id] = open
		localStorage.setItem(store, JSON.stringify(v))
	} catch {}
}

// Rundowns: by default only the newest import is open.
const rundownOpen = (id, index) => isOpen('ograf.rundownsOpen', id, index === 0)
const setRundownOpen = (id, open) => setOpen('ograf.rundownsOpen', id, open)

function rundownSection({ jobsRef, rundown }, index, q) {
	const items = rundown.items.filter((i) => !i.removed || i.used?.length)
	const match = (i) => !q || `${i.name} ${i.graphic?.name ?? ''} ${Object.values(i.data ?? {}).join(' ')}`.toLowerCase().includes(q)
	const shown = items.filter(match)
	const open = q ? shown.length > 0 : rundownOpen(rundown.id, index)

	const sec = el('section', 'lib rundown fold' + (open ? ' open' : ''))
	const head = el('div', 'lib-head fold-head')
	const title = el('button', 'lib-title')
	title.type = 'button'
	title.title = open ? 'Close' : 'Open'
	const used = items.filter((i) => i.used?.length).length
	const when = rundown.source?.importedAt ? new Date(rundown.source.importedAt).toLocaleString() : ''
	title.append(
		el('span', 'arrow', '▸'),
		el('span', 'lib-name', rundown.title),
		el('span', 'lib-path', `SPX rundown · ${items.length} graphic${items.length === 1 ? '' : 's'}${used ? ` · ${used} used` : ''}${when ? ` · imported ${when}` : ''}`)
	)
	title.onclick = () => {
		setRundownOpen(rundown.id, !open)
		renderPicker()
	}
	const rm = el('button', 'link danger', 'Remove')
	rm.title = 'Remove this imported rundown. Graphics already made from it keep working.'
	rm.onclick = () => removeRundown(jobsRef, rundown)
	const tools = el('div', 'lib-tools')
	tools.append(rm)
	head.append(title, tools)
	sec.append(head)
	if (!open) return sec
	if (!shown.length) {
		sec.append(el('p', 'lib-note', q ? 'No matches in this rundown.' : 'This rundown has no graphics.'))
		return sec
	}

	const list = el('ol', 'rd-items')
	for (const item of shown) {
		const row = el('li')
		const b = el('button', 'rd-item')
		b.type = 'button'
		const lib = item.graphic && pickerLibraries.flatMap((l) => l.graphics).find((g) => g.ref === item.graphic.ref)
		const wrongFormat = lib && !fitsFormat(lib)
		const mine = state.rundownPick?.itemId === item.itemId && state.rundownPick?.id === rundown.id
		const thisGraphic = item.used?.some((u) => u.jobId === ctx.jobId)
		b.disabled = !item.graphic || wrongFormat || !!lib?.problems?.length
		if (mine || thisGraphic) b.classList.add('selected')
		b.append(
			el('span', 'rd-num', String(item.index + 1)),
			el('span', 'rd-check', item.used?.length ? '✓' : ''),
			el('span', 'rd-name', item.name),
			el('span', 'rd-graphic', item.graphic ? item.graphic.name : 'No graphic')
		)
		const notes = []
		if (item.changed) notes.push(['changed', 'Changed in SPX after it was used'])
		if (item.removed) notes.push(['removed', 'Removed from the rundown in SPX'])
		if (wrongFormat) notes.push(['', `Not made for ${state.format}`])
		for (const [cls, text] of notes) b.append(el('span', `rd-badge ${cls}`, text))
		const tips = [...(item.warnings || [])]
		if (item.used?.length) tips.unshift(`Used ${item.used.length} time${item.used.length === 1 ? '' : 's'}${thisGraphic ? ' (also for this graphic)' : ''}.`)
		if (tips.length) b.title = tips.join('\n')
		if (item.warnings?.length) b.append(el('span', 'rd-warn', '⚠'))
		b.onclick = async () => {
			closePicker()
			state.rundownPick = { id: rundown.id, jobsRef, itemId: item.itemId, name: item.name }
			// The rundown's texts, over the graphic's defaults (only fields the graphic has).
			await selectGraphic(item.graphic.ref, { keepData: item.data, fromPicker: true })
			setStatus(`From the rundown: ${item.name}`)
		}
		row.append(b)
		list.append(row)
	}
	sec.append(list)
	return sec
}

async function importPack() {
	$('pickerImport').disabled = true
	try {
		const r = await api('POST', '/api/rundowns/import', {}, { job: false })
		if (r.cancelled) return
		for (const x of r.rundowns) setRundownOpen(x.id, true)
		const lines = r.rundowns.map((x) => `${x.title}: ${x.items} graphic${x.items === 1 ? '' : 's'}${x.missing ? `, ${x.missing} without a graphic` : ''}${x.created ? '' : ' (updated)'}`)
		const warn = r.rundowns.reduce((n, x) => n + x.warnings.length, 0)
		await loadLibraries(`Imported ${lines.join('; ')}.` + (warn ? ` ${warn} warning${warn === 1 ? '' : 's'}: see ⚠ in the list.` : ''))
	} catch (e) {
		$('pickerRoot').textContent = `Could not import the SPX Pack: ${e.message}`
	} finally {
		$('pickerImport').disabled = false
	}
}

function closePicker() {
	$('picker').hidden = true
}

async function addLibrary() {
	try {
		const r = await api('POST', '/api/libraries', { jobId: ctx.jobId }, { job: false })
		if (!r.cancelled) await loadLibraries()
	} catch (e) {
		$('pickerRoot').textContent = `Could not add the folder: ${e.message}`
	}
}

async function removeLibrary(lib) {
	await api('DELETE', `/api/libraries/${encodeURIComponent(lib.alias)}`, null, { job: false })
	await loadLibraries()
}

/** Remove an imported SPX rundown. It's in the jobs folder, so on NEXIS it goes for every editor. */
async function removeRundown(jobsRef, rundown) {
	const ok = window.confirm(
		`Remove the rundown "${rundown.title}"?\n\n` +
			'It is removed for everyone who uses this jobs folder. Graphics already made from it keep working. ' +
			'To get it back, import the SPX Pack again.'
	)
	if (!ok) return
	try {
		await api('DELETE', `/api/rundowns/${encodeURIComponent(rundown.id)}?jobs=${encodeURIComponent(jobsRef)}`, null, { job: false })
		await loadLibraries(`Removed the rundown ${rundown.title}.`)
	} catch (e) {
		$('pickerRoot').textContent = `Could not remove the rundown: ${e.message}`
	}
}

function renderPicker() {
	const q = $('pickerSearch').value.trim().toLowerCase()
	const match = (g) => !q || `${g.name} ${g.description} ${g.id}`.toLowerCase().includes(q)
	const rundownSections = pickerRundowns.map((r, i) => rundownSection(r, i, q))
	const sections = pickerLibraries.map((lib) => librarySection(lib, q, match))
	$('pickerCards').replaceChildren(...rundownSections, ...sections)
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`

/**
 * A library: a folding section (open by default), with one folding section per folder in it
 * (graphics at its top level come first, without one). While searching, sections with matches
 * open and the rest close.
 */
function librarySection(lib, q, match) {
	// Vertical and square formats list only graphics that declare the size.
	const forFormat = lib.graphics.filter(fitsFormat)
	const hidden = lib.graphics.length - forFormat.length
	const items = forFormat.filter(match)
	const open = !lib.available || (q ? items.length > 0 : isOpen('ograf.librariesOpen', lib.alias, true))

	const sec = el('section', 'lib fold' + (open ? ' open' : ''))
	const head = el('div', 'lib-head fold-head')
	const title = el('button', 'lib-title')
	title.type = 'button'
	title.title = open ? 'Close' : 'Open'
	const count = !lib.available ? 'not reachable' : q ? (items.length ? plural(items.length, 'match') : 'no matches') : plural(forFormat.length, 'graphic')
	title.append(el('span', 'arrow', '▸'), el('span', 'lib-name', lib.name), el('span', 'lib-count', count), el('span', 'lib-path', lib.path || lib.alias))
	title.onclick = () => {
		setOpen('ograf.librariesOpen', lib.alias, !open)
		renderPicker()
	}
	const tools = el('div', 'lib-tools')
	if (lib.available) {
		const reveal = el('button', 'link', 'Open folder')
		reveal.onclick = () => api('POST', `/api/libraries/${encodeURIComponent(lib.alias)}/reveal`, {}, { job: false }).catch(() => {})
		tools.append(reveal)
	}
	const rm = el('button', 'link danger', 'Remove')
	rm.title = 'Stop showing this folder here. Graphics already made from it keep working.'
	rm.onclick = () => removeLibrary(lib)
	tools.append(rm)
	head.append(title, tools)
	sec.append(head)
	if (!open) return sec

	if (!lib.available) sec.append(el('p', 'lib-note warn', `${lib.error}. Check that the drive or NEXIS workspace is mounted.`))
	else if (!lib.graphics.length) sec.append(el('p', 'lib-note', 'No graphics in this folder yet. Copy OGraf graphics into it: each graphic is a folder with a .ograf.json file.'))
	else if (!items.length) sec.append(el('p', 'lib-note', hidden && !forFormat.length ? `No graphics here are made for ${state.format}.` : 'No matches in this library.'))
	else {
		const groups = new Map()
		for (const g of items) {
			const f = g.folder ?? ''
			if (!groups.has(f)) groups.set(f, [])
			groups.get(f).push(g)
		}
		const only = groups.size === 1
		for (const [folder, gs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
			sec.append(folder ? folderSection(lib, folder, gs, q, only) : cardsFor(gs))
		}
	}
	if (hidden && forFormat.length) sec.append(el('p', 'lib-note', `${hidden} graphic${hidden === 1 ? ' is' : 's are'} hidden: not made for ${state.format}.`))
	return sec
}

/** A folder in a library (or a template pack): closed by default, unless it is the library's only folder or holds the current graphic. */
function folderSection(lib, folder, graphics, q, only) {
	const id = `${lib.alias}:${folder}`
	const open = q ? true : isOpen('ograf.foldersOpen', id, only || graphics.some((g) => g.ref === state.graphic?.ref))
	const sec = el('section', 'sub fold' + (open ? ' open' : ''))
	const head = el('button', 'sub-head fold-head')
	head.type = 'button'
	head.title = open ? 'Close' : 'Open'
	head.append(el('span', 'arrow', '▸'), el('span', 'sub-name', folder), el('span', 'lib-count', plural(graphics.length, q ? 'match' : 'graphic')))
	head.onclick = () => {
		setOpen('ograf.foldersOpen', id, !open)
		renderPicker()
	}
	sec.append(head)
	if (open) sec.append(cardsFor(graphics))
	return sec
}

const fitsFormat = (g) => !g.formats || g.formats.includes(state.format)

function cardsFor(items) {
	const grid = el('div', 'cards')
	grid.append(
		...items.map((g) => {
			const card = document.createElement('button')
			card.className = 'card' + (g.ref === state.graphic?.ref ? ' selected' : '')
			card.disabled = !!g.problems?.length
			card.innerHTML = `<div class="thumb"></div><div class="card-body"><div class="card-title"></div><div class="card-desc"></div></div>`
			const thumb = card.querySelector('.thumb')
			if (g.thumbnailUrl) {
				const img = document.createElement('img')
				img.src = g.thumbnailUrl
				img.alt = ''
				thumb.append(img)
			} else thumb.textContent = 'No thumbnail'
			card.querySelector('.card-title').textContent = `${g.name}  v${g.version ?? '?'}`
			card.querySelector('.card-desc').textContent = g.description
			if (g.problems?.length) {
				const p = document.createElement('div')
				p.className = 'card-problem'
				p.textContent = g.problems[0]
				card.querySelector('.card-body').append(p)
			}
			card.onclick = async () => {
				closePicker()
				state.rundownPick = null
				await selectGraphic(g.ref, { keepData: state.form ? currentData() : {}, fromPicker: true })
			}
			return card
		})
	)
	return grid
}

$('pickerSearch').oninput = renderPicker
$('pickerClose').onclick = closePicker
$('pickerAdd').onclick = addLibrary
$('pickerImport').onclick = importPack
$('graphicBtn').onclick = () => !ctx.lockedBy && openPicker()

// ---------------------------------------------------------------- Save / render / restore

async function pollTask(task) {
	$('progress').hidden = false
	for (;;) {
		const t = await api('GET', `/api/tasks/${task.id}`, null, { job: false })
		const pct = t.progress?.total ? (100 * t.progress.done) / t.progress.total : 0
		$('progressBar').style.width = `${pct}%`
		if (t.state === 'running') setStatus(`Rendering… ${t.progress.done}/${t.progress.total}`)
		if (t.state === 'queued') setStatus('Waiting for other renders…')
		if (t.state === 'done' || t.state === 'error' || t.state === 'cancelled') {
			$('progress').hidden = true
			if (t.state === 'error') throw new Error(t.error)
			if (t.state === 'cancelled') throw new Error('The render was cancelled (a newer render of this graphic replaced it).')
			return t.result
		}
		await new Promise((r) => setTimeout(r, 250))
	}
}

/** Chosen from a rundown: tick the item there (best effort; the graphic is saved either way). */
async function markRundownUsed() {
	if (!state.rundownPick) return
	const p = state.rundownPick
	await api('POST', `/api/rundowns/${p.id}/used?jobs=${encodeURIComponent(p.jobsRef)}`, { itemId: p.itemId, jobsRef: state.info?.jobsRef ?? ctx.jobs, jobId: ctx.jobId }, { job: false }).catch(
		(e) => console.warn(`Could not mark rundown item ${p.itemId} as used: ${e.message}`)
	)
	state.rundownPick = null
}

async function save() {
	if ($('save').disabled) return
	setPlaying(false)
	state.busy = true
	updateSaveButton()
	try {
		setStatus('Saving…')
		state.info = await api('PATCH', `/api/jobs/${ctx.jobId}`, {
			graphic: state.graphic.ref,
			data: currentData(),
			format: state.format,
			durationFrames: state.durationFrames,
			schedule: state.schedule,
		})
		// supersede: a render of this job started earlier (e.g. by a trim) may use old values.
		const task = await api('POST', `/api/jobs/${ctx.jobId}/render`, { supersede: true })
		if (ctx.renderInBackground) {
			// The app renders on; the NLE shows the graphic when it's done (failures: the app's tray).
			await markRundownUsed()
			setStatus('Saved. Rendering in the background…', 'ok')
			setTimeout(() => window.close(), 300)
			return
		}
		const result = await pollTask(task)
		state.info = await api('GET', `/api/jobs/${ctx.jobId}`)
		renderRevisions()
		await markRundownUsed()
		state.busy = false
		setStatus(result.reused ? `Done — reused ${result.revision}` : `Rendered ${result.revision} in ${(result.info.renderMs / 1000).toFixed(1)} s`, 'ok')
		updateSaveButton()
		if (ctx.closeWhenDone) setTimeout(() => window.close(), 700)
	} catch (e) {
		state.busy = false
		setStatus(`Failed: ${e.message}`, 'error')
		updateSaveButton()
	}
}

async function restoreRevision(name) {
	setPlaying(false)
	try {
		state.info = await api('POST', `/api/jobs/${ctx.jobId}/revert`, { revision: name })
		const job = state.info.job
		state.format = job.format
		state.durationFrames = job.durationFrames
		state.schedule = job.schedule ?? 'auto'
		renderOutputSettings()
		if (job.graphic?.ref !== state.graphic?.ref) await selectGraphic(job.graphic.ref)
		buildContentForm(job.data)
		renderRevisions()
		await replan()
		setStatus(`Restored ${name}`, 'ok')
	} catch (e) {
		setStatus(`Restore failed: ${e.message}`, 'error')
	}
}

$('save').onclick = save
$('cancel').onclick = () => window.close()

$('reveal').onclick = async () => {
	try {
		await api('POST', `/api/jobs/${ctx.jobId}/reveal`, {})
	} catch (e) {
		setStatus(`Could not open the folder: ${e.message}`, 'error')
	}
}

$('export').onclick = async () => {
	$('export').disabled = true
	try {
		const r = await api('POST', `/api/jobs/${ctx.jobId}/export`, { reveal: true })
		if (!r.cancelled) setStatus(`Exported ${r.frames} frames to ${r.dir}`, 'ok')
	} catch (e) {
		setStatus(`Export failed: ${e.message}`, 'error')
	} finally {
		updateSaveButton()
	}
}
// Free disk space: every graphic on this computer keeps only its latest render (service: /api/old-renders).
$('removeOld').onclick = async () => {
	const btn = $('removeOld')
	btn.disabled = true
	const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`)
	try {
		setStatus('Looking for old renders…')
		const plan = await api('GET', '/api/old-renders', undefined, { job: false })
		if (!plan.removed && !plan.partials) return setStatus('No old renders to remove on this computer.', 'ok')
		const n = plan.removed + plan.partials
		const ok = window.confirm(
			`Remove ${n} old render${n === 1 ? '' : 's'} of ${plan.jobs} graphic${plan.jobs === 1 ? '' : 's'} on this computer (${mb(plan.bytes)})?\n\n` +
				'The latest render of every graphic stays, and so does anything used in the last 24 hours. ' +
				'Premiere clips that still show an older version of a graphic will go offline.'
		)
		if (!ok) return setStatus('')
		const r = await api('POST', '/api/old-renders', {}, { job: false })
		setStatus(`Removed ${r.removed + r.partials} old render${r.removed + r.partials === 1 ? '' : 's'}, ${mb(r.bytes)} freed.`, 'ok')
	} catch (e) {
		setStatus(`Could not remove old renders: ${e.message}`, 'error')
	} finally {
		btn.disabled = false
	}
}

document.addEventListener('keydown', (e) => {
	if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') save()
})

// ---------------------------------------------------------------- Init

async function init() {
	try {
		const bg = localStorage.getItem('ograf.bg')
		if (bg) $('bg').value = bg
		$('safeToggle').checked = localStorage.getItem('ograf.safe') === '1'
	} catch {}
	$('bg').dispatchEvent(new Event('change'))
	$('safeToggle').dispatchEvent(new Event('change'))
	layoutViewport()
	addTimelineFrame().then((ok) => {
		if (!ok) return
		$('bg').value = 'timeline'
		$('bg').dispatchEvent(new Event('change'))
	})

	try {
		state.config = await api('GET', '/api/config', null, { job: false })
		state.info = await api('GET', `/api/jobs/${ctx.jobId}`)
	} catch (e) {
		showBanner(`Could not open job: ${e.message}`, true)
		$('save').disabled = true
		return
	}
	const job = state.info.job
	state.format = ctx.formatOverride || job.format
	state.durationFrames = ctx.durationOverride || job.durationFrames
	state.schedule = job.schedule ?? 'auto'
	renderOutputSettings()
	renderRevisions()
	renderHeader()

	if (job.graphic?.ref) {
		try {
			await selectGraphic(job.graphic.ref, { keepData: job.data })
		} catch (e) {
			showBanner(`Graphic not found (${job.graphic.ref}): ${e.message}`, true)
		}
	} else {
		await openPicker()
	}
	refreshDirty()
	window.__editorReady = true
}

init()
