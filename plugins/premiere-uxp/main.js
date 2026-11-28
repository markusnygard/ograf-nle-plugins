// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Panel UI. Follows the timeline selection:
 *   placeholder selected → pick a graphic, fill in the fields, Render (replaces the placeholder)
 *   OGraf clip selected  → its fields, Re-render (relinks the clip), Open editor
 * Runs in Premiere's UXP; the logic lives in flows.js.
 */

console.log('[ograf] main.js loaded')

// Register the panel explicitly; some hosts don't show a panel until its entrypoint is set up.
try {
	require('uxp').entrypoints.setup({
		panels: {
			ografPanel: {
				show() {
					console.log('[ograf] panel show')
				},
			},
		},
	})
} catch (e) {
	console.error('[ograf] entrypoints.setup failed', e)
}

/** Shows a startup error in the panel itself, so it's visible even without DevTools. */
function fatal(e) {
	console.error('[ograf] startup error', e)
	const show = () => {
		const el = document.getElementById('conn')
		if (el) {
			el.textContent = `Panel error: ${e && e.message ? e.message : e}`
			el.className = 'conn bad'
		}
	}
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show)
	else show()
}

let os, storage, core, fields, createClient, defaultConfigDir, defaultRendererApp, flows, pp, buildForm, h, clear
try {
	os = require('os')
	storage = require('uxp').storage
	core = require('./core.js')
	fields = require('./fields.js')
	;({ createClient, defaultConfigDir, defaultRendererApp } = require('./service.js'))
	flows = require('./flows.js')
	pp = require('./premiere.js')
	;({ buildForm, h, clear } = require('./form.js'))
} catch (e) {
	fatal(e)
	throw e
}

const $ = (id) => document.getElementById(id)
const SETTINGS_KEY = 'ograf.settings.v1'
const DEFAULTS = { jobsRoot: '', format: 'auto', durationFrames: 250, videoTrack: 2, configDir: '', autoRerender: true, tailSeconds: 10, rundownSeconds: 10, rendererApp: '' }
const POLL_MS = 1000
/** A trimmed length must hold this long before the automatic re-render starts (the editor may still be dragging). */
const TRIM_SETTLE_MS = 2000

function loadSettings() {
	try {
		return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }
	} catch {
		return { ...DEFAULTS }
	}
}
function saveSettings(s) {
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
	} catch {}
}
let settings = loadSettings()

/** The log is also kept in localStorage, so it survives a Premiere crash (shown again on the next start). */
const LOG_KEY = 'ograf.log.v1'
const LOG_KEEP = 400 // lines

function storedLog() {
	try {
		return JSON.parse(localStorage.getItem(LOG_KEY) || '[]')
	} catch {
		return []
	}
}

function log(line) {
	const el = $('log')
	const stamp = new Date().toTimeString().slice(0, 8)
	el.value += `${stamp}  ${line}\n`
	el.scrollTop = el.scrollHeight
	try {
		const lines = storedLog()
		lines.push(`${new Date().toISOString().slice(0, 10)} ${stamp}  ${line}`)
		localStorage.setItem(LOG_KEY, JSON.stringify(lines.slice(-LOG_KEEP)))
	} catch {}
}

function restoreLog() {
	const lines = storedLog()
	if (!lines.length) return
	$('log').value = `--- previous session (last ${Math.min(lines.length, 60)} lines) ---\n${lines.slice(-60).join('\n')}\n--- this session ---\n`
	try {
		localStorage.setItem(LOG_KEY, JSON.stringify([...lines, '--- panel started ---'].slice(-LOG_KEEP)))
	} catch {}
}

/** UXP's file APIs differ between versions; try the ways of reading an absolute path in turn. */
async function readText(absPath) {
	const fwd = absPath.replace(/\\/g, '/')
	const attempts = [
		() => require('fs').readFileSync(absPath, { encoding: 'utf-8' }),
		() => require('fs').readFileSync(`file:${fwd.startsWith('/') ? '' : '/'}${fwd}`, { encoding: 'utf-8' }),
		async () => (await storage.localFileSystem.getEntryWithUrl(`file:${fwd.startsWith('/') ? '' : '/'}${fwd}`)).read(),
	]
	let last
	for (const a of attempts) {
		try {
			const text = await a()
			if (typeof text === 'string' && text) return text
		} catch (e) {
			last = e
		}
	}
	throw last || new Error(`Cannot read ${absPath}`)
}

function configDir() {
	return settings.configDir || defaultConfigDir({ platform: os.platform(), homedir: os.homedir() })
}

let svc = createClient({ fetch: (...a) => fetch(...a), readText, configDir: configDir() })
let busy = false
let cancelled = false

function setBusy(on, label) {
	busy = on
	for (const b of document.querySelectorAll('button.action')) b.disabled = on
	$('checks').disabled = on
	$('cancel').hidden = !on || !label?.startsWith('Waiting for the editor')
	$('status').textContent = on ? label : ''
	$('status').className = 'status'
}

/** An error stays in the status line (not only in the log) until the next action. */
function showError(e) {
	$('status').textContent = e.message || String(e)
	$('status').className = 'status bad'
}

async function run(label, fn) {
	console.log(`[ograf] action: ${label}${busy ? ' (ignored, busy)' : ''}`)
	if (busy) return
	cancelTrimJob() // a button action wins over a background trim render
	cancelled = false
	setBusy(true, label)
	let error = null
	try {
		while (timelineBusy) await sleep(100) // a background render is being placed: let it finish
		await fn()
	} catch (e) {
		console.error('[ograf]', e)
		log(`ERROR  ${e.message || e}`)
		error = e
	} finally {
		setBusy(false)
		if (error) showError(error)
		refreshConnection()
		refreshSelection() // the clip under the selection may have changed
	}
}

// ---------------------------------------------------------------- Background renders

/**
 * Render (placeholder) and Place (rundown) start a render and return: the editor carries on while
 * the renderer works through its queue, and each graphic is put on the timeline when its render is
 * done. Timeline changes are made one at a time (withTimeline), never during a panel action (busy)
 * or while a trim render swaps its clip.
 */
const queue = [] // { label, status, error, spot, placeholderKey }
let timelineBusy = false
let timelineChain = Promise.resolve()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function withTimeline(fn) {
	const p = timelineChain.then(async () => {
		while (busy || trimJob?.applying) await sleep(200)
		timelineBusy = true
		try {
			return await fn()
		} finally {
			timelineBusy = false
		}
	})
	timelineChain = p.catch(() => {})
	return p
}

function renderQueue() {
	const el = $('queue')
	clear(el)
	el.hidden = !queue.length
	for (const q of queue) {
		const dismiss = () => {
			queue.splice(queue.indexOf(q), 1)
			renderQueue()
		}
		el.appendChild(
			h('div', { class: `queue-item${q.error ? ' failed' : ''}`, title: q.error || '' }, [
				h('div', { class: 'grow' }, [h('div', { class: 'pick-name', text: q.label }), h('div', { class: `hint${q.error ? ' bad' : ''}`, text: q.error || q.status })]),
				q.error ? h('button', { class: 'quiet', text: '✕', title: 'Dismiss', onclick: dismiss }) : null,
			])
		)
	}
}

/** Spots on the timeline that renders still running will be placed at (a second Place there is refused). */
const reservedSpots = () => queue.filter((q) => !q.error && q.spot).map((q) => q.spot)
const placeholderPending = (key) => queue.some((q) => !q.error && q.placeholderKey === key)

/**
 * Start a background render. start() creates the job and queues its render, returning
 * { taskId, apply, spot? } (flows.startPlaceholderRender / startRundownPlace).
 */
function background(label, start, extra = {}) {
	run(`Starting "${label}"…`, async () => {
		const job = await start()
		const q = { label, status: 'Waiting for other renders…', error: null, spot: job.spot ?? null, ...extra }
		queue.push(q)
		renderQueue()
		finishInBackground(q, job) // runs on; the panel is free again
	})
}

async function finishInBackground(q, job) {
	try {
		await svc.waitTask(job.taskId, {
			onProgress: (t) => {
				q.status = t.state === 'running' && t.progress?.total ? `Rendering… ${t.progress.done}/${t.progress.total}` : t.state === 'running' ? 'Rendering…' : 'Waiting for other renders…'
				renderQueue()
			},
		})
		q.status = 'Placing…'
		renderQueue()
		const res = await withTimeline(() => job.apply())
		queue.splice(queue.indexOf(q), 1)
		log(`"${q.label}" is on the timeline.`)
		if (res?.sel && !watched) await followNewClip(res.sel) // trimming it re-renders without selecting it first
	} catch (e) {
		q.error = e.message || String(e)
		log(`ERROR  "${q.label}": ${q.error}`)
	} finally {
		renderQueue()
		refreshSelection()
	}
}

/** "Lower third – Anna Virtanen": the graphic's name and its first text. */
function labelFor(name, data) {
	const text = Object.values(data || {}).find((v) => typeof v === 'string' && v.trim())
	return text ? `${name} – ${text.trim().slice(0, 40)}` : name
}

/** Transparent frames rendered after the graphic, so the clip can be dragged longer (Settings). */
const tailFramesFor = (fps) => Math.max(0, Math.round((Number(settings.tailSeconds) || 0) * (fps > 0 ? fps : 25)))

const progress = (t) => {
	if (t.state === 'queued') $('status').textContent = 'Waiting for other renders…'
	else if (t.state === 'running' && t.progress?.total) $('status').textContent = `Rendering… ${t.progress.done}/${t.progress.total}`
}

// ---------------------------------------------------------------- Renderer connection

let connected = false
let starting = false
async function refreshConnection() {
	try {
		const c = await svc.connect()
		$('conn').textContent = `Renderer: connected (${c.url.replace('http://', '')})`
		$('conn').className = 'conn grow ok'
		$('conn').title = ''
		$('startRenderer').hidden = true
		if (!connected) {
			connected = true
			refreshSelection()
		}
		await fillJobsRoots()
	} catch (e) {
		connected = false
		if (!starting) $('conn').textContent = 'Renderer: not running'
		$('conn').title = e.message
		$('conn').className = 'conn grow bad'
		$('startRenderer').hidden = starting
	}
}

const rendererApp = () => settings.rendererApp || defaultRendererApp({ platform: os.platform() })

/**
 * Start the installed renderer app (Premiere asks once whether the panel may open it). The
 * renderer is single-instance, so a second start does no harm. Waits up to 30 s for it to answer.
 */
async function startRenderer() {
	const app = rendererApp()
	if (!app) {
		log('Start the OGraf renderer by hand: no default install location on this system (Settings → Renderer app).')
		return
	}
	starting = true
	$('startRenderer').hidden = true
	$('conn').textContent = 'Renderer: starting…'
	try {
		log(`Starting ${app}`)
		const err = await require('uxp').shell.openPath(app, 'Starts the OGraf renderer, which renders the graphics for this panel.')
		if (err) throw new Error(err)
		for (let i = 0; i < 60 && !connected; i++) {
			await new Promise((r) => setTimeout(r, 500))
			await refreshConnection()
		}
		if (!connected) log('The renderer did not answer within 30 s. Check the tray, or start "OGraf Renderer" from the Start menu.')
	} catch (e) {
		log(`ERROR  Could not start ${app}: ${e.message || e}. Start "OGraf Renderer" from the Start menu, or set its path in Settings → Renderer app.`)
	} finally {
		starting = false
		if (!connected) await refreshConnection()
	}
}

let rootsFilled = false
async function fillJobsRoots() {
	if (rootsFilled) return
	const cfg = await svc.api('GET', '/api/config')
	const sel = $('jobsRoot')
	clear(sel)
	sel.appendChild(h('option', { value: '', text: `Default (${cfg.defaultJobsRoot || 'none'})` }))
	for (const r of cfg.roots) sel.appendChild(h('option', { value: r, text: r }))
	sel.value = settings.jobsRoot
	rootsFilled = true
}

function bindSettings() {
	const fmt = $('format')
	for (const id of ['auto', ...core.FORMAT_IDS]) fmt.appendChild(h('option', { value: id, text: id === 'auto' ? 'From sequence' : id }))
	fmt.value = settings.format
	$('track').value = String(settings.videoTrack)
	$('autoRerender').checked = !!settings.autoRerender
	$('tailSeconds').value = String(settings.tailSeconds)
	$('rundownSeconds').value = String(settings.rundownSeconds)
	$('configDir').value = settings.configDir
	$('configDir').placeholder = defaultConfigDir({ platform: os.platform(), homedir: os.homedir() })
	$('rendererApp').value = settings.rendererApp
	$('rendererApp').placeholder = defaultRendererApp({ platform: os.platform() })

	const update = () => {
		const track = parseInt($('track').value, 10)
		const newConfigDir = $('configDir').value.trim()
		settings = {
			...settings,
			jobsRoot: $('jobsRoot').value,
			format: fmt.value,
			videoTrack: track > 0 ? track : DEFAULTS.videoTrack,
			autoRerender: !!$('autoRerender').checked,
			tailSeconds: Math.max(0, Math.min(600, Number($('tailSeconds').value) || 0)),
			rundownSeconds: Math.max(1, Math.min(600, Number($('rundownSeconds').value) || DEFAULTS.rundownSeconds)),
			rendererApp: $('rendererApp').value.trim(),
		}
		if (newConfigDir !== settings.configDir) {
			settings.configDir = newConfigDir
			svc = createClient({ fetch: (...a) => fetch(...a), readText, configDir: configDir() })
			rootsFilled = false
			refreshConnection()
		}
		saveSettings(settings)
	}
	for (const id of ['jobsRoot', 'format', 'track', 'autoRerender', 'tailSeconds', 'rundownSeconds', 'rendererApp', 'configDir']) $(id).addEventListener('change', update)
}

// ---------------------------------------------------------------- Selection-driven context view

/** Unsaved edits per clip, so clicking another clip and back doesn't lose them. */
const drafts = new Map()
let selectionKey = null
let polling = false
let libraryCache = null

const keyOf = (selected) => selected.map((s) => `${s.trackIndex}@${s.start?.seconds}+${s.duration?.seconds}:${s.mediaPath}`).join('|')
const draftKey = (target) => (target.kind === 'graphic' ? target.id.ref : `ph:${target.sel.trackIndex}@${target.sel.start.seconds}`)

async function pollSelection() {
	if (polling || busy || timelineBusy) return
	polling = true
	try {
		let selected
		try {
			selected = await pp.selectedClips()
		} catch (e) {
			// No project or sequence open.
			const key = `err:${e.message}`
			if (key !== selectionKey) {
				selectionKey = key
				showMessage(e.message)
			}
			return
		}
		const key = keyOf(selected)
		if (key === selectionKey) return
		selectionKey = key
		await showSelection(selected)
	} catch (e) {
		console.error('[ograf] selection', e)
		showMessage(`Could not read the selection: ${e.message}`)
	} finally {
		polling = false
	}
}

function refreshSelection() {
	selectionKey = null
	pollSelection()
}

function showMessage(text, actions = []) {
	const ctx = $('context')
	clear(ctx)
	ctx.appendChild(h('p', { class: 'hint', text }))
	if (actions.length) ctx.appendChild(h('div', { class: 'row' }, actions))
}

const placeholderButton = () =>
	h('button', { class: 'action', text: 'Add placeholder at playhead', onclick: () => run('Adding placeholder…', () => flows.placePlaceholder({ pp, settings, log })) })

/** Counts selection views, so a slow one (rundowns over NEXIS) doesn't add to a newer one. */
let showGen = 0

async function showSelection(selected) {
	const gen = ++showGen
	if (!connected) {
		showMessage('Start the OGraf renderer to edit graphics.')
		return
	}
	const target = await flows.describeSelection({ pp, svc, settings, selected })
	console.log('[ograf] selection:', target.kind)
	if (target.kind === 'none' || target.kind === 'other') {
		showMessage(
			target.kind === 'none'
				? `Select an OGraf clip in the timeline. To add one, drag "${core.PLACEHOLDER_NAME}" from the project bin onto the timeline and select it, or place one from a rundown below.`
				: 'The selected clip is not an OGraf graphic.',
			[placeholderButton()]
		)
		let seq = null
		try {
			seq = await pp.sequenceInfo()
		} catch {
			return // no sequence: nothing to place into
		}
		const box = await rundownList({ seq, mode: 'place' })
		if (gen === showGen) $('context').appendChild(box)
	} else if (target.kind === 'placeholder') {
		if (placeholderPending(draftKey(target))) {
			showMessage('This placeholder is rendering in the background (see the list below). The graphic replaces it when it is done; carry on with the next one meanwhile.')
			return
		}
		const draft = drafts.get(draftKey(target))
		if (draft?.ref) await showPlaceholderForm(target, draft.ref)
		else await showPicker(target)
	} else {
		showGraphicForm(target)
	}
}

/** Graphic picker for a selected placeholder. */
async function showPicker(target) {
	const ctx = $('context')
	clear(ctx)
	ctx.appendChild(h('div', { class: 'ctx-title', text: `New graphic · ${target.clipFrames} frames` }))
	ctx.appendChild(h('p', { class: 'hint', text: 'Pick a graphic for the selected placeholder, from a rundown or the library, or make it in the editor.' }))
	ctx.appendChild(h('div', { class: 'stack' }, [openEditorButton(target, {})]))
	const rundownSlot = h('div')
	ctx.appendChild(rundownSlot)
	const list = h('div', { class: 'picker' })
	ctx.appendChild(list)
	rundownList({
		seq: target.seq,
		mode: 'pick',
		onPick: (item, rundown) => {
			drafts.set(draftKey(target), { ref: item.graphic.ref, data: item.data, rundown })
			showPlaceholderForm(target, item.graphic.ref).catch((e) => log(`ERROR  ${e.message}`))
		},
	}).then((box) => rundownSlot.appendChild(box))
	ctx.appendChild(
		h('button', {
			class: 'quiet',
			text: 'Reload library',
			onclick: () => {
				libraryCache = null
				showPicker(target)
			},
		})
	)
	let format
	try {
		format = flows.resolveFormat(settings, target.seq)
	} catch (e) {
		list.appendChild(h('p', { class: 'hint bad', text: e.message }))
		return
	}
	let lib
	try {
		lib = await libraryFor(format, target.seq)
	} catch (e) {
		list.appendChild(h('p', { class: 'hint bad', text: `Could not read the library: ${e.message}` }))
		return
	}
	const hidden = (lib.libraries || []).reduce((n, l) => n + (l.hidden || 0), 0)
	if (!lib.graphics.length) {
		list.appendChild(h('p', { class: 'hint', text: hidden ? `No graphics are made for ${format}. Vertical and square graphics must declare their size in the manifest.` : 'The library is empty. Add a library folder in the OGraf renderer.' }))
	} else if (hidden) {
		ctx.insertBefore(h('p', { class: 'hint', text: `${format}: ${hidden} graphic${hidden === 1 ? ' is' : 's are'} hidden (not made for this size).` }), list)
	}
	for (const g of lib.graphics) {
		const thumb = g.thumbnailUrl && svc.url ? h('img', { class: 'thumb', src: `${svc.url}${g.thumbnailUrl}` }) : h('div', { class: 'thumb' })
		const item = h('div', { class: `pick${g.problems?.length ? ' problem' : ''}`, title: g.problems?.join(' ') || g.description || '' }, [
			thumb,
			h('div', { class: 'pick-text' }, [h('div', { class: 'pick-name', text: g.name || g.id }), h('div', { class: 'hint', text: g.library || '' })]),
		])
		item.addEventListener('click', () => {
			drafts.set(draftKey(target), { ref: g.ref })
			showPlaceholderForm(target, g.ref).catch((e) => log(`ERROR  ${e.message}`))
		})
		list.appendChild(item)
	}
}

/**
 * "Open editor" for a placeholder: the full editor (preview, out and step markers) on a new
 * graphic at the placeholder's length; with graphicRef, starting from the graphic and texts in
 * the panel. The graphic replaces the placeholder when the editor closes with a render.
 */
function openEditorButton(target, { graphicRef, data, durationFrames, rundown, key } = {}) {
	return h('button', {
		class: 'action',
		text: 'Open editor',
		title: 'Full editor with preview, out and step markers',
		onclick: () =>
			run('Waiting for the editor…', async () => {
				const res = await flows.editPlaceholder({
					svc,
					pp,
					settings,
					target,
					graphicRef,
					data: data?.(),
					durationFrames: durationFrames?.(),
					tailFrames: tailFramesFor(target.fps),
					rundown,
					log,
					cancel: () => cancelled,
				})
				if (res.placed) {
					if (key) drafts.delete(key)
					await followNewClip(res.sel)
				}
			}),
	})
}

/** The library listed for a format (vertical and square sequences list only graphics made for that size). */
async function libraryFor(format, seq) {
	if (libraryCache?.format !== format) libraryCache = { format, lib: await svc.api('GET', '/api/library', undefined, { project: seq.projectPath || undefined, format }) }
	return libraryCache.lib
}

// ---------------------------------------------------------------- Rundowns (SPX Pack imports)

/** Which rundown sections are open: remembered per rundown; by default only the newest import. */
const RUNDOWNS_OPEN_KEY = 'ograf.rundownsOpen.v1'
function rundownOpen(id, index) {
	try {
		const v = JSON.parse(localStorage.getItem(RUNDOWNS_OPEN_KEY) || '{}')[id]
		if (typeof v === 'boolean') return v
	} catch {}
	return index === 0
}
function setRundownOpen(id, open) {
	try {
		const v = JSON.parse(localStorage.getItem(RUNDOWNS_OPEN_KEY) || '{}')
		v[id] = open
		localStorage.setItem(RUNDOWNS_OPEN_KEY, JSON.stringify(v))
	} catch {}
}

/**
 * The imported rundowns, one folding section each, items in rundown order with a ✓ when used.
 *   mode 'place': each item has Place (sequence In/Out, or the playhead).
 *   mode 'pick':  each item has Use: onPick(item, { id, jobsRef, itemId, name }) fills a placeholder.
 * Never throws: problems are shown in the returned element.
 */
async function rundownList({ seq, mode, onPick }) {
	const box = h('div', { class: 'rundowns' })
	const importButton = h('button', { class: 'quiet', text: 'Import SPX Pack…', onclick: importPack })
	let all
	try {
		all = await flows.loadRundowns({ svc })
	} catch (e) {
		box.appendChild(h('p', { class: 'hint bad', text: `Could not read the rundowns: ${e.message}` }))
		return box
	}
	if (!all.length) {
		box.appendChild(h('div', { class: 'row' }, [h('span', { class: 'hint grow', text: 'No SPX rundowns imported.' }), importButton]))
		return box
	}
	let format = null
	let lib = null
	try {
		format = flows.resolveFormat(settings, seq)
		lib = await libraryFor(format, seq)
	} catch {} // no format: Place says so; no library: the renderer checks when rendering

	box.appendChild(h('div', { class: 'row' }, [h('div', { class: 'ctx-title grow', text: 'Rundowns' }), importButton]))
	if (settings.format !== 'auto' && format) {
		box.appendChild(h('p', { class: 'hint bad', text: `Format ${format} is fixed in Settings (not taken from this sequence). Set Settings → Format to "From sequence" to use the sequence's.` }))
	}
	if (mode === 'place') {
		box.appendChild(h('p', { class: 'hint', text: `Place puts the graphic at the sequence In/Out, or at the playhead for ${settings.rundownSeconds} s when none is marked, on V${settings.videoTrack}.` }))
	}
	all.forEach(({ jobsRef, rundown }, index) => {
		const items = rundown.items.filter((i) => !i.removed || i.used?.length)
		const used = items.filter((i) => i.used?.length).length
		const title = `${rundown.title} · ${items.length} graphic${items.length === 1 ? '' : 's'}${used ? `, ${used} used` : ''}`
		let open = rundownOpen(rundown.id, index)
		const list = h('div', { class: 'rd-items' })
		list.hidden = !open
		const head = h('button', { class: 'toggle quiet', text: `${open ? '▾' : '▸'} ${title}` })
		head.addEventListener('click', () => {
			open = !open
			list.hidden = !open
			head.textContent = `${open ? '▾' : '▸'} ${title}`
			setRundownOpen(rundown.id, open)
		})
		box.appendChild(head)
		box.appendChild(list)
		if (!items.length) list.appendChild(h('p', { class: 'hint', text: 'This rundown has no graphics.' }))
		for (const item of items) {
			const problem = format ? flows.rundownItemProblem(item, lib, format) : null
			const notes = [item.graphic?.name || 'No graphic', problem]
			if (item.changed) notes.push('changed in SPX since it was used')
			if (item.removed) notes.push('removed from the rundown in SPX')
			if (item.warnings?.length) notes.push('⚠')
			const tips = [...(item.warnings || [])]
			if (item.used?.length) tips.unshift(`Used ${item.used.length} time${item.used.length === 1 ? '' : 's'}.`)
			const ref = { id: rundown.id, jobsRef, itemId: item.itemId, name: item.name }
			const button = h('button', {
				// Only usable items get "action": run() re-enables every action button when it ends.
				class: problem || !item.graphic ? '' : 'action',
				text: mode === 'place' ? 'Place' : 'Use',
				disabled: !!problem,
				title: problem || '',
				onclick: () => (mode === 'place' ? placeItem(item, ref, format) : onPick(item, ref)),
			})
			list.appendChild(
				h('div', { class: `rd-item${item.used?.length ? ' used' : ''}`, title: tips.join('\n') }, [
					h('span', { class: 'rd-num', text: String(item.index + 1) }),
					h('span', { class: 'rd-check', text: item.used?.length ? '✓' : '' }),
					h('div', { class: 'grow' }, [h('div', { class: 'pick-name', text: item.name }), h('div', { class: `hint${problem ? ' bad' : ''}`, text: notes.filter(Boolean).join(' · ') })]),
					button,
				])
			)
		}
		list.appendChild(removeRundownRow(rundown, jobsRef))
	})
	return box
}

/**
 * "Remove rundown" at the end of an open rundown. UXP has no confirm dialog, so it takes two
 * clicks: the first asks (the rundown goes for everyone using the jobs folder, on NEXIS every
 * editor), a second within 5 s removes it. The list is drawn again when the action ends.
 */
function removeRundownRow(rundown, jobsRef) {
	let armed = null
	const hint = h('span', { class: 'hint grow', text: '' })
	const button = h('button', { class: 'quiet', text: 'Remove rundown' })
	const disarm = () => {
		clearTimeout(armed)
		armed = null
		button.textContent = 'Remove rundown'
		button.className = 'quiet'
		hint.textContent = ''
	}
	button.addEventListener('click', () => {
		if (!armed) {
			button.textContent = 'Remove for everyone?'
			button.className = 'quiet bad'
			hint.textContent = 'Click again to remove it from the jobs folder (on NEXIS for every editor). Graphics made from it keep working.'
			armed = setTimeout(disarm, 5000)
			return
		}
		disarm()
		run(`Removing the rundown ${rundown.title}…`, () => flows.removeRundown({ svc, rundown, jobsRef, log }))
	})
	return h('div', { class: 'row rd-remove' }, [hint, button])
}

function placeItem(item, rundown, format) {
	background(item.name, () => flows.startRundownPlace({ svc, pp, settings, rundown, item, tailFrames: tailFramesFor(core.formatFps(format)), reserved: reservedSpots(), log }))
}

/** The renderer asks for the .spxpack file (its own file dialog). */
function importPack() {
	run('Importing SPX Pack (choose the file in the OGraf renderer)…', async () => {
		const r = await svc.api('POST', '/api/rundowns/import', {})
		if (r.cancelled) return
		for (const x of r.rundowns) {
			setRundownOpen(x.id, true)
			log(`Imported ${x.title}: ${x.items} graphic${x.items === 1 ? '' : 's'}${x.missing ? `, ${x.missing} without a graphic` : ''}${x.created ? '' : ' (updated)'}.`)
			for (const w of x.warnings) log(`  ⚠ ${w}`)
		}
	})
}

/** Length in frames, with the same length in seconds shown under it (fps: the sequence's frame rate). */
function lengthField(frames, note, fps) {
	const input = h('input', { type: 'number', min: 1 })
	input.value = String(frames)
	const secs = h('span', { class: 'hint' })
	const showSeconds = () => {
		const n = fields.parseNumber(input.value, 'integer')
		secs.textContent = n > 0 && fps > 0 ? `= ${(n / fps).toFixed(2)} s at ${Math.round(fps * 100) / 100} fps` : ''
	}
	input.addEventListener('input', showSeconds)
	input.addEventListener('change', showSeconds)
	showSeconds()
	const el = h('div', { class: 'form-field' }, [h('span', { class: 'form-label', text: 'Length (frames)' }), input, secs, note ? h('p', { class: 'hint', text: note }) : null])
	return { el, get: () => fields.parseNumber(input.value, 'integer') }
}

/** The graphic's frame rate differs from the sequence's (a format picked in Settings): say so. */
function rateWarning(ctx, target) {
	const seqFps = Math.round(target.seq.fps * 100) / 100
	const fps = Math.round(target.fps * 100) / 100
	if (!(fps > 0) || Math.abs(seqFps - fps) < 0.01) return
	const why = settings.format !== 'auto' ? 'Settings → Format' : 'OGraf renders at 25 or 50 fps'
	ctx.appendChild(h('p', { class: 'hint bad', text: `The sequence is ${seqFps} fps; the graphic is ${fps} fps (${why}). Lengths are in ${fps} fps frames; Premiere converts on playback.` }))
}

async function showPlaceholderForm(target, ref) {
	const ctx = $('context')
	clear(ctx)
	ctx.appendChild(h('p', { class: 'hint', text: 'Loading…' }))
	const g = await svc.api('GET', '/api/graphic', undefined, { ref, project: target.seq.projectPath || undefined })
	const key = draftKey(target)
	const draft = drafts.get(key) || { ref }
	const defaults = g.defaults ?? fields.defaultFor(g.manifest?.schema)
	// A rundown's texts go over the graphic's defaults (the rundown may not have every field).
	const start = draft.rundown ? { ...defaults, ...draft.data } : draft.data ?? defaults

	clear(ctx)
	const change = h('button', {
		class: 'quiet',
		text: 'Change',
		onclick: () => {
			drafts.delete(key)
			showPicker(target)
		},
	})
	ctx.appendChild(h('div', { class: 'row' }, [h('div', { class: 'ctx-title grow', text: g.manifest?.name || ref }), change]))
	if (g.problems?.length) ctx.appendChild(h('p', { class: 'hint bad', text: g.problems.join(' ') }))
	if (draft.rundown) ctx.appendChild(h('p', { class: 'hint', text: `From the rundown: ${draft.rundown.name}` }))

	const form = buildForm(g.manifest?.schema, start, () => drafts.set(key, { ref, data: form.getValue(), rundown: draft.rundown }))
	ctx.appendChild(form.el)
	const len = lengthField(target.clipFrames, 'From the placeholder on the timeline.', target.fps)
	ctx.appendChild(len.el)
	rateWarning(ctx, target)
	ctx.appendChild(
		h('div', { class: 'stack' }, [
			h('button', {
				class: 'action primary',
				text: 'Render',
				title: 'Renders in the background; the graphic replaces this placeholder when it is done.',
				onclick: () => {
					const data = form.getValue()
					const durationFrames = len.get()
					background(
						labelFor(g.manifest?.name || ref, data),
						async () => {
							const job = await flows.startPlaceholderRender({ svc, pp, settings, target, graphicRef: ref, data, durationFrames, tailFrames: tailFramesFor(target.fps), rundown: draft.rundown, log })
							drafts.delete(key)
							return job
						},
						{ placeholderKey: key }
					)
				},
			}),
			openEditorButton(target, { graphicRef: ref, data: () => form.getValue(), durationFrames: () => len.get(), rundown: draft.rundown, key }),
		])
	)
}

function showGraphicForm(target) {
	const ctx = $('context')
	clear(ctx)
	const { info, graphic, id } = target
	const r = info.render
	const key = draftKey(target)
	const saved = info.job.data || {}
	const start = drafts.get(key)?.data ?? saved

	const name = graphic?.manifest?.name || r?.graphic?.name || info.job.graphic?.id || 'OGraf graphic'
	ctx.appendChild(h('div', { class: 'ctx-title', text: name }))
	const gf = r ? flows.graphicFrames(r) : 0
	ctx.appendChild(h('p', { class: 'hint', text: `${info.current || 'not rendered'}${r ? ` · ${gf} frames (${((gf * r.frameRate[1]) / r.frameRate[0]).toFixed(2)} s) · ${info.job.format}` : ''} · ${id.ref}` }))
	if (core.lockIsLive(info.lock)) ctx.appendChild(h('p', { class: 'hint bad', text: `Open in an editor (${info.lock.owner}).` }))

	let form = null
	if (graphic) {
		if (graphic.problems?.length) ctx.appendChild(h('p', { class: 'hint bad', text: graphic.problems.join(' ') }))
		form = buildForm(graphic.manifest?.schema, start, () => {
			const data = form.getValue()
			if (fields.sameData(data, saved)) drafts.delete(key)
			else drafts.set(key, { data })
		})
		ctx.appendChild(form.el)
	} else {
		ctx.appendChild(h('p', { class: 'hint bad', text: `Cannot show the fields: ${target.graphicError}` }))
	}

	watchForTrim(target)
	const differs = flows.lengthMismatch(target)
	const note = !differs
		? ''
		: settings.autoRerender
			? `The clip is ${target.clipFrames} frames; the graphic is ${gf}. Re-rendering to fit…`
			: `The clip is ${target.clipFrames} frames; the graphic is ${gf}. Re-render to match.`
	const len = lengthField(target.clipFrames, note, target.fps)
	ctx.appendChild(len.el)
	rateWarning(ctx, target)

	ctx.appendChild(
		h('div', { class: 'stack' }, [
			form &&
				h('button', {
					class: 'action primary',
					text: 'Re-render',
					onclick: () =>
						run('Rendering…', async () => {
							const res = await flows.rerender({ svc, pp, target, data: form.getValue(), durationFrames: len.get(), tailFrames: tailFramesFor(target.fps), log, onProgress: progress })
							markRendered(target, res)
							drafts.delete(key)
						}),
				}),
			h('button', {
				class: 'action',
				text: 'Open editor',
				title: 'Full editor with preview, out and step markers',
				onclick: () =>
					run('Waiting for the editor…', async () => {
						const res = await flows.editSelected({ svc, pp, settings, log, cancel: () => cancelled })
						markRendered(target, res)
					}),
			}),
		])
	)
}

// ---------------------------------------------------------------- Trim sync

/**
 * The last OGraf clip shown in the panel stays watched after it's deselected (trimming in Premiere
 * doesn't always select the clip). When its length on the timeline stops matching its render and
 * stays the same for TRIM_SETTLE_MS, it is re-rendered at the new length.
 *
 * Only the latest length is rendered: any further change cancels a trim render that is still
 * running (in the renderer too), and a render that finishes after a newer change is not shown.
 * Trim renders run in the background; the panel stays usable.
 */
let watched = null // { target, pending: { key, since } | null, failedKey }
let trimChecking = false
let trimJob = null // { key, cancelled }

function watchForTrim(target) {
	if (watched?.target.id.ref === target.id.ref) {
		// Same graphic (Premiere may hand out a new wrapper for the same clip). Keep the info of what
		// the clip shows until a new render reaches it: a running trim render may already have
		// changed the job's length and markers.
		const keepInfo = trimJob && watched.target.info.current === target.info.current
		watched.target = keepInfo ? { ...target, info: watched.target.info } : target
	} else {
		cancelTrimJob()
		watched = { target, pending: null, failedKey: null, justRendered: false, baselineKey: null }
	}
}

/** After a manual Re-render of the watched graphic: what Premiere shows next is the starting point. */
async function markRendered(target, res) {
	if (res?.replaced) {
		await followNewClip(res.sel)
		return
	}
	if (watched?.target.id.ref !== target.id.ref) return
	watched.justRendered = true
	watched.pending = null
}

/**
 * After a replace the old track item is gone (never call Premiere on it again). Watch the new clip
 * instead, so trimming it works without selecting it first.
 */
async function followNewClip(sel) {
	cancelTrimJob()
	watched = null
	if (!sel) return
	try {
		const t = await flows.describeSelection({ pp, svc, settings, selected: [sel] })
		if (t.kind === 'graphic') watched = { target: t, pending: null, failedKey: null, justRendered: true, baselineKey: null }
	} catch (e) {
		console.error('[ograf] follow new clip', e)
	}
}

// ---------------------------------------------------------------- Trim sync for every OGraf clip

/**
 * Premiere's trim tool doesn't select the clip it trims, so watching only the graphic last shown in
 * the panel misses trims of the others. Every SCAN_MS the panel lists all OGraf clips of the active
 * sequence and hands the first trimmed one to the watcher above (which waits for the length to
 * settle, renders and swaps). Clips the watcher decided not to render are not handed over again.
 */
const SCAN_MS = 2000
const ignoredForScan = new Set()
const scanKey = (s) => `${s.mediaPath}|${s.trackIndex}@${s.start.seconds}+${s.duration.seconds}@${s.inPoint.seconds}`
const ignoreForScan = (sel) => {
	try {
		ignoredForScan.add(scanKey(sel))
	} catch {}
}
let scanning = false

async function scanForTrims() {
	if (!settings.autoRerender || !connected || busy || timelineBusy || trimJob || trimChecking || scanning || watched?.pending) return
	scanning = true
	try {
		const clips = await pp.ografClips()
		if (!clips.length) return
		const seq = await pp.sequenceInfo()
		const infos = new Map()
		const infoOf = (jobId) => {
			if (!infos.has(jobId)) infos.set(jobId, svc.api('GET', `/api/jobs/${jobId}`, undefined, { project: seq.projectPath || undefined }))
			return infos.get(jobId)
		}
		const w = watched?.target.sel
		const isWatched = (s) => w && s.trackIndex === w.trackIndex && core.samePath(s.mediaPath, w.mediaPath)
		const sel = await flows.findTrimmed({ clips, seqFps: seq.fps, infoOf, skip: (s) => isWatched(s) || ignoredForScan.has(scanKey(s)) })
		if (!sel || busy || trimJob || watched?.pending) return
		const t = await flows.describeSelection({ pp, svc, settings, selected: [sel] })
		if (t.kind !== 'graphic') return
		log(`"${sel.name}" (V${sel.trackIndex + 1} at ${sel.start.seconds.toFixed(2)} s) was trimmed; it re-renders once its length stays the same for ${TRIM_SETTLE_MS / 1000} s.`)
		watchForTrim(t)
		watched.justRendered = false
	} catch (e) {
		console.error('[ograf] trim scan', e)
	} finally {
		scanning = false
	}
}

function cancelTrimJob(message) {
	if (!trimJob) return
	trimJob.cancelled = true
	trimJob = null
	if (message) log(message)
}

async function checkTrim() {
	if (!settings.autoRerender || busy || timelineBusy || !watched || trimChecking || !connected) return
	trimChecking = true
	try {
		let t
		try {
			t = await flows.refreshTarget({ pp, target: watched.target })
		} catch {
			cancelTrimJob()
			watched = null // the clip was deleted or replaced
			return
		}
		// While a trim render replaces the clip, the old clip is briefly one frame long (see replaceClip):
		// that's the panel's own doing, not a trim. Look again once the new clip is placed.
		if (trimJob?.applying) return
		const key = `${t.sel.start.seconds}+${t.sel.duration.seconds}@${t.sel.inPoint.seconds}`
		if (trimJob && trimJob.key !== key) cancelTrimJob('The clip changed again: cancelled that render; waiting for the new length.')
		if (trimJob) return // the render for this exact length is running
		if (!flows.lengthMismatch(t)) {
			watched.pending = null
			watched.justRendered = false
			watched.baselineKey = null
			return
		}
		// Right after the panel's own render, a mismatch is Premiere's doing, not a trim. Take it as the
		// new starting point instead of rendering again (that would feed back and grow the clip).
		if (watched.justRendered) {
			watched.justRendered = false
			watched.baselineKey = key
			ignoreForScan(t.sel)
			const r = t.info.render
			log(
				`Note: after rendering ${flows.graphicFrames(r)} frames, Premiere shows the clip as ${t.clipFrames} frames ` +
					`(from media frame ${Math.round(t.sel.inPoint.seconds * (r.frameRate[0] / r.frameRate[1]))}). ` +
					'Not re-rendering automatically; trim the clip or use Re-render.'
			)
			return
		}
		if (watched.baselineKey === key) return // unchanged since the panel's own render
		// An image-sequence clip can't be dragged past its media (graphic + transparent tail), so a clip
		// longer than that was not trimmed by the editor. Never re-render that automatically.
		if (t.clipFrames > t.info.render.frames) {
			watched.baselineKey = key
			ignoreForScan(t.sel)
			log(`Note: Premiere shows the clip as ${t.clipFrames} frames, longer than its ${t.info.render.frames} frames of media. Not re-rendering automatically; to make it longer, type a length and use Re-render.`)
			return
		}
		if (t.clipFrames < flows.MIN_FRAMES) {
			watched.baselineKey = key
			ignoreForScan(t.sel)
			log(`Note: the clip is ${t.clipFrames} frame(s); graphics are at least ${flows.MIN_FRAMES} frames. Not re-rendering.`)
			return
		}
		if (watched.failedKey === key) return // don't retry the same trim; the error is in the log
		if (watched.pending?.key !== key) {
			watched.pending = { key, since: Date.now() }
			return
		}
		if (Date.now() - watched.pending.since < TRIM_SETTLE_MS) return
		watched.pending = null
		startTrimJob(t, key)
	} finally {
		trimChecking = false
	}
}

function startTrimJob(t, key) {
	const job = { key, cancelled: false, applying: false }
	trimJob = job
	const w = watched
	$('status').textContent = `Re-rendering to ${t.clipFrames} frames…`
	flows
		.rerenderToClipLength({
			svc,
			pp,
			target: t,
			tailFrames: tailFramesFor(t.fps),
			log,
			onProgress: (p) => !job.cancelled && progress(p),
			cancel: () => job.cancelled,
			onApply: () => (job.applying = true),
		})
		.then(async (res) => {
			if (res.superseded) return
			// Once replaced, the old clip is gone: always watch the new one, or later trims are missed.
			if (res.replaced) {
				if (watched === w || !watched) await followNewClip(res.sel)
				return
			}
			if (job.cancelled || watched !== w) return
			w.target = res.target
			w.justRendered = true
		})
		.catch((e) => {
			if (job.cancelled || e.code === 'CANCELLED') return
			w.failedKey = key
			ignoreForScan(t.sel)
			console.error('[ograf] trim', e)
			log(`ERROR  ${e.message || e}`)
			job.error = e
		})
		.finally(() => {
			if (trimJob !== job) return // a newer change took over
			trimJob = null
			if (!busy) {
				if (job.error) showError(job.error)
				else $('status').textContent = ''
			}
			refreshSelection()
		})
}

// ---------------------------------------------------------------- Checks, init

function report(results) {
	const lines = results.map((r) => `${r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'INFO'}  ${r.name}${r.detail ? `: ${r.detail}` : ''}`)
	let host = ''
	try {
		const hst = require('uxp').host
		host = `${hst.name} ${hst.version}, UXP ${require('uxp').versions?.uxp || '?'}, ${os.platform()}`
	} catch {}
	return `OGraf Premiere checks ${new Date().toISOString()}\n${host}\n\n${lines.join('\n')}\n`
}

let lastReport = ''

function init() {
	console.log('[ograf] init')
	restoreLog()
	bindSettings()
	for (const t of document.querySelectorAll('button.toggle')) {
		t.addEventListener('click', () => {
			const box = $(t.getAttribute('data-section'))
			box.hidden = !box.hidden
			t.textContent = `${box.hidden ? '▸' : '▾'} ${t.textContent.slice(2)}`
		})
	}
	$('checks').addEventListener('click', () =>
		run('Running checks…', async () => {
			log('--- Premiere checks ---')
			lastReport = report(await flows.runChecks({ svc, pp, settings, log }))
			$('copy').hidden = false
		})
	)
	$('cancel').addEventListener('click', () => {
		cancelled = true
		log('Stopped waiting. The editor stays open; select the clip again later.')
	})
	$('copy').addEventListener('click', async () => {
		try {
			if (navigator.clipboard?.setContent) await navigator.clipboard.setContent({ 'text/plain': lastReport })
			else await navigator.clipboard.writeText(lastReport)
			log('Report copied to the clipboard.')
		} catch (e) {
			log(`Could not copy (${e.message}); select the log text instead.`)
		}
	})
	$('clear').addEventListener('click', () => ($('log').value = ''))
	$('startRenderer').addEventListener('click', () => startRenderer().catch((e) => log(`ERROR  ${e.message || e}`)))
	showMessage('Connecting…')
	refreshConnection()
	setInterval(pollSelection, POLL_MS)
	setInterval(() => checkTrim().catch((e) => console.error('[ograf] trim', e)), POLL_MS)
	setInterval(() => scanForTrims(), SCAN_MS)
	setInterval(() => !busy && refreshConnection(), 10_000)
	setInterval(() => reportUsed(), 10_000)
}

// The renderer deletes OGraf revisions nothing has used for a week, and archives graphics nothing has
// used for longer (their frames are deleted until a project needs them again). The open project's
// clips point at theirs: report them every hour, and within seconds of another project being opened,
// so archived ones are restored (rendered again into the same folders) before the editor needs them.
const REPORT_EVERY_MS = 3600_000
let reportedAt = 0
let reportedProject = null
async function reportUsed() {
	if (!connected || busy || timelineBusy) return
	let project
	try {
		project = await pp.activeProject()
	} catch {
		return // no project open
	}
	const id = project.guid || project.path || project.name
	if (id === reportedProject && Date.now() - reportedAt < REPORT_EVERY_MS) return
	reportedProject = id
	reportedAt = Date.now()
	let report
	try {
		report = await flows.reportUsedRevisions({ pp, svc })
	} catch (e) {
		console.error('[ograf] report used revisions', e) // an older renderer has no such route: harmless
		return
	}
	const n = report.restoring.length
	if (!n) return
	log(`Restoring ${n} archived OGraf graphic${n === 1 ? '' : 's'} this project uses (their frames were deleted to free disk space)…`)
	const r = await flows.waitForRestores({ svc, restoring: report.restoring })
	if (r.done) {
		log(
			`Restored ${r.done} graphic${r.done === 1 ? '' : 's'}. If a clip still shows Media Offline, select it in the bin and use ` +
				'File → Link Media (the frames are back in the same folder), or close and reopen the project.'
		)
	}
	for (const f of r.failed) log(`ERROR  Could not restore ${f}`)
}

function safeInit() {
	try {
		init()
	} catch (e) {
		fatal(e)
	}
}

// The DOM may already be parsed when this script runs; don't wait for an event that has passed.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', safeInit)
else safeInit()
