// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { sha256, linkOrCopy, WeavePool } from '@ograf-nle/core'
import { startStaticServer } from './server.js'
import { CHILD_FRAME_BOOTSTRAP } from '../runtime/virtual-time.js'

const RUNTIME_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtime')

const frameName = (i) => `${String(i).padStart(6, '0')}.png`
const pngSize = (buf) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) })

// Renders run in the background while the editor works in the NLE. While the NLE plays one of our
// effects, the effect touches this file (every 300 ms) and rendering waits between samples, so it
// doesn't take CPU, GPU and disk from playback. Set by the service (next to config.json).
let playbackSignal = null
const PLAYING_MS = 1500 // touched this recently = still playing
const MAX_PAUSE_MS = 10 * 60_000

export function setPlaybackSignal(file) {
	playbackSignal = file
}

async function nlePlaying() {
	if (!playbackSignal) return false
	try {
		return Date.now() - (await fs.stat(playbackSignal)).mtimeMs < PLAYING_MS
	} catch {
		return false
	}
}

async function yieldToPlayback(signal, log) {
	if (!(await nlePlaying())) return
	const t0 = Date.now()
	log('[pause] the NLE is playing: rendering waits')
	while (!signal?.aborted && Date.now() - t0 < MAX_PAUSE_MS && (await nlePlaying())) await new Promise((r) => setTimeout(r, 200))
	log(`[pause] rendering again after ${((Date.now() - t0) / 1000).toFixed(1)} s`)
}

/** Parallel capture windows: enough to keep the GPU busy without starving the machine. */
export function defaultParallelism() {
	if (process.env.OGRAF_PARALLEL) return Math.max(1, parseInt(process.env.OGRAF_PARALLEL, 10) || 1)
	return Math.max(1, Math.min(4, Math.floor(os.cpus().length / 3)))
}

/**
 * Render a planned graphic into outDir.
 *
 * Output:
 *   outDir/frames/000000.png …  timeline-rate frames (interlaced formats: woven)
 *   outDir/fields/000000.png …  interlaced formats only: the temporal samples (= p50 master)
 *
 * Samples are split into contiguous chunks rendered by parallel offscreen windows. This relies
 * on the OGraf non-realtime contract: goToTime(t) renders the state at t regardless of seek order.
 * Within a chunk, held (identical) frames are hard-linked to the previous file.
 */
export async function renderToDir({
	graphicDir,
	manifest,
	data,
	plan,
	outDir,
	onProgress = () => {},
	log = () => {},
	signal,
	parallel = defaultParallelism(),
	epochMs, // emulated graphics: wall-clock time the virtual clock starts at (fixed per job)
}) {
	const fmt = plan.format
	const samplesDir = path.join(outDir, fmt.interlaced ? 'fields' : 'frames')
	const framesDir = path.join(outDir, 'frames')
	await fs.mkdir(samplesDir, { recursive: true })
	await fs.mkdir(framesDir, { recursive: true })

	const total = plan.sampleCount + (fmt.interlaced ? plan.durationFrames : 0)
	let done = 0
	const tick = () => onProgress({ done: ++done, total })

	// Chunk boundaries fall on frame boundaries so each field pair stays within one chunk.
	const step = fmt.fieldsPerFrame
	const frames = plan.sampleCount / step
	// No point splitting tiny renders. Emulated (realtime-only) graphics always use one window: a
	// window that jumps straight into the middle of a live template's animation can differ slightly
	// from continuous playback, which would show as a jump at the window boundary.
	const n = plan.emulate ? 1 : Math.max(1, Math.min(parallel, Math.ceil(frames / 25)))
	const chunks = []
	for (let c = 0; c < n; c++) {
		const a = Math.floor((c * frames) / n) * step
		const b = Math.floor(((c + 1) * frames) / n) * step
		if (b > a) chunks.push([a, b])
	}

	const server = await startStaticServer({ '/runtime/': RUNTIME_DIR, '/graphic/': graphicDir })
	const pool = fmt.interlaced ? new WeavePool() : null
	const abort = new AbortController()
	const onAbort = () => abort.abort()
	signal?.addEventListener('abort', onAbort)
	const t0 = performance.now()
	try {
		const results = await Promise.all(
			chunks.map(([a, b], idx) =>
				renderChunk({ server, manifest, data, plan, epochMs, a, b, samplesDir, framesDir, pool, tick, log: (m) => log(`[w${idx}] ${m}`), signal: abort.signal }).catch(
					(e) => {
						abort.abort() // stop sibling windows
						throw e
					}
				)
			)
		)
		const unique = results.reduce((s, r) => s + r.unique, 0)
		const ms = performance.now() - t0
		log(`[timing] ${plan.sampleCount} samples in ${(ms / 1000).toFixed(1)}s with ${chunks.length} window(s): ${(ms / plan.sampleCount).toFixed(1)} ms/sample`)
		return { samples: plan.sampleCount, frames: plan.durationFrames, uniqueSamples: unique, windows: chunks.length }
	} finally {
		signal?.removeEventListener('abort', onAbort)
		await pool?.close()
		log('[teardown] pool closed')
		await server.close()
		log('[teardown] server closed')
	}
}

async function renderChunk({ server, manifest, data, plan, epochMs, a, b, samplesDir, framesDir, pool, tick, log, signal }) {
	const fmt = plan.format
	const [lw, lh] = fmt.layout
	const win = new BrowserWindow({
		show: false,
		width: lw,
		height: lh,
		useContentSize: true,
		frame: false,
		transparent: true,
		backgroundColor: '#00000000',
		webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false },
	})
	const wc = win.webContents
	wc.setFrameRate(240) // offscreen max; shortens the rAF waits after each seek
	wc.on('console-message', (e) => {
		if (String(e.message).includes('Electron Security Warning')) return // dev-only notice
		log(`[graphic:${e.level ?? ''}] ${e.message}`)
	})
	const pageErrors = []
	wc.on('render-process-gone', (_e, d) => pageErrors.push(`Render process gone: ${d.reason}`))
	const frameTasks = []

	const call = async (fn, arg) => {
		if (signal?.aborted) throw new Error('Render cancelled')
		if (pageErrors.length) throw new Error(pageErrors.join('; '))
		return wc.executeJavaScript(`window.__ograf.${fn}(${arg === undefined ? '' : JSON.stringify(arg)})`, true)
	}

	try {
		await win.loadURL(`${server.url}/runtime/render.html${process.env.OGRAF_VT_DEBUG ? '?vtdebug' : ''}`)
		const dbg = wc.debugger
		dbg.attach('1.3')
		// Same-origin child frames (templates wrapping an HTML page) join the virtual clock at document start.
		if (plan.emulate) {
			await dbg.sendCommand('Page.enable')
			await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: CHILD_FRAME_BOOTSTRAP })
		}
		await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: lw, height: lh, deviceScaleFactor: fmt.scale, mobile: false })
		await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })

		const [num, den] = fmt.sampleRate
		await call('load', {
			mainUrl: `${server.url}/graphic/${manifest.main}`,
			data,
			width: lw,
			height: lh,
			frameRate: num / den,
			emulate: !!plan.emulate,
			epochMs,
			sampleRate: num / den,
		})
		await call('setSchedule', plan.schedule)

		let prevHash = null
		let prevFile = null
		let prevPair = null
		let unique = 0
		const files = {}
		const hashes = {}

		for (let i = a; i < b; i++) {
			await yieldToPlayback(signal, log) // between samples: the virtual clock makes a pause invisible in the result
			await call('seek', plan.timestamps[i])
			const { data: b64 } = await dbg.sendCommand('Page.captureScreenshot', {
				format: 'png',
				fromSurface: true,
				captureBeyondViewport: false,
				optimizeForSpeed: true,
			})
			const buf = Buffer.from(b64, 'base64')
			if (i === a) {
				const sz = pngSize(buf)
				if (sz.width !== fmt.width || sz.height !== fmt.height) throw new Error(`Captured ${sz.width}x${sz.height}, expected ${fmt.width}x${fmt.height}`)
			}
			const hash = sha256(buf)
			const file = path.join(samplesDir, frameName(i))
			if (hash === prevHash) await linkOrCopy(prevFile, file)
			else {
				await fs.writeFile(file, buf)
				unique++
			}
			prevHash = hash
			prevFile = file
			files[i] = file
			hashes[i] = hash
			tick()

			// Interlaced: weave frame f from samples 2f, 2f+1 on the worker pool while capture continues.
			if (fmt.interlaced && i % 2 === 1) {
				const f = (i - 1) / 2
				const s0 = i - 1
				const pair = `${hashes[s0]}:${hashes[i]}`
				const out = path.join(framesDir, frameName(f))
				let task
				if (pair === prevPair) {
					const prevOut = path.join(framesDir, frameName(f - 1))
					task = frameTasks.at(-1).then(() => linkOrCopy(prevOut, out))
				} else if (hashes[s0] === hashes[i]) task = linkOrCopy(files[s0], out) // identical fields: woven == sample
				else task = pool.weave(files[s0], files[i], out, fmt.fieldOrder)
				prevPair = pair
				frameTasks.push(task.then(tick))
			}
		}
		await Promise.all(frameTasks)
		log('[teardown] frames done')
		// A graphic's dispose() must never hold up a finished render.
		await withTimeout(call('dispose'), 2000).catch((e) => log(`[teardown] dispose: ${e.message}`))
		log('[teardown] disposed')
		return { unique }
	} finally {
		await Promise.allSettled(frameTasks)
		try {
			wc.debugger.detach()
		} catch {}
		win.destroy()
		log('[teardown] window destroyed')
	}
}

/**
 * Render a few timestamps at the format's layout (scale 1) and report, per timestamp, a hash and
 * whether the frame is fully transparent. Used to find out how a graphic reacts to time (see timing.js).
 */
/**
 * Append tailFrames fully transparent frames after the graphic (and their fields for interlaced
 * formats), numbered on from the last one. They give the NLE clip room to be dragged longer than
 * the graphic; the editor never sees them unless it extends the clip. One file, the rest hard links.
 */
export async function appendTail({ outDir, plan, tailFrames }) {
	if (!(tailFrames > 0)) return
	const fmt = plan.format
	const png = new PNG({ width: fmt.width, height: fmt.height }) // zero-filled: transparent black
	const blank = PNG.sync.write(png)
	const write = async (dir, from, count) => {
		const first = path.join(dir, frameName(from))
		await fs.writeFile(first, blank)
		for (let i = 1; i < count; i++) await linkOrCopy(first, path.join(dir, frameName(from + i)))
	}
	await write(path.join(outDir, 'frames'), plan.durationFrames, tailFrames)
	if (fmt.interlaced) await write(path.join(outDir, 'fields'), plan.sampleCount, tailFrames * fmt.fieldsPerFrame)
}

export async function probeVisibility({ graphicDir, manifest, data, schedule, timestamps, layout = [1920, 1080], seekTimeoutMs = 8000 }) {
	const [width, height] = layout
	const server = await startStaticServer({ '/runtime/': RUNTIME_DIR, '/graphic/': graphicDir })
	const win = new BrowserWindow({
		show: false,
		width,
		height,
		useContentSize: true,
		frame: false,
		transparent: true,
		backgroundColor: '#00000000',
		webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false },
	})
	const wc = win.webContents
	wc.setFrameRate(240)
	const call = (fn, arg) => wc.executeJavaScript(`window.__ograf.${fn}(${arg === undefined ? '' : JSON.stringify(arg)})`, true)
	try {
		await win.loadURL(`${server.url}/runtime/render.html`)
		const dbg = wc.debugger
		dbg.attach('1.3')
		await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
		await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
		await withTimeout(call('load', { mainUrl: `${server.url}/graphic/${manifest.main}`, data, width, height, frameRate: 25 }), 20000)
		await withTimeout(call('setSchedule', schedule), seekTimeoutMs)
		const out = []
		for (const ts of timestamps) {
			await withTimeout(call('seek', ts), seekTimeoutMs)
			const { data: b64 } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true, optimizeForSpeed: true })
			const buf = Buffer.from(b64, 'base64')
			out.push({ ts, hash: sha256(buf), empty: isTransparent(buf) })
		}
		return out
	} finally {
		try {
			wc.debugger.detach()
		} catch {}
		win.destroy()
		await server.close()
	}
}

function isTransparent(pngBuf) {
	const img = PNG.sync.read(pngBuf)
	for (let i = 3; i < img.data.length; i += 4) if (img.data[i] !== 0) return false
	return true
}

function withTimeout(promise, ms) {
	let t
	return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`timeout after ${ms} ms`)), ms)))]).finally(() =>
		clearTimeout(t)
	)
}
