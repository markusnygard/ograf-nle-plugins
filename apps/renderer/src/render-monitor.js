// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { BrowserWindow, ipcMain, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JobStore, dataText } from '@ograf-nle/core'

const here = path.dirname(fileURLToPath(import.meta.url))
const WIDTH = 360
const MARGIN = 16
const KEEP_DONE_MS = 6000 // a finished render stays green this long
const KEEP_FAILED_MS = 30000
const SEND_EVERY_MS = 100 // progress arrives per frame: the window needs far less

/**
 * A small always-on-top window listing renders in progress: one bar per graphic, named by its
 * text (e.g. the name in a name title), filling like a level meter and turning green when done.
 * Covers every render of the queue: Save & Render from the editor and re-renders after a trim.
 * It never takes focus (the editor keeps working in the NLE) and hides when nothing is left.
 */
export function createRenderMonitor({ queue, log = () => {} }) {
	const rows = new Map() // jobDir -> { id, label, name, state, done, total, error, until }
	let win = null
	let ready = false
	let dismissed = false // the x hides the window until a new render starts
	let moved = null // where the user dragged it, for this session
	let sendTimer = null
	let height = 0
	let keys = 0

	function ensureWindow() {
		if (win && !win.isDestroyed()) return win
		ready = false
		win = new BrowserWindow({
			width: WIDTH,
			height: 80,
			show: false,
			frame: false,
			resizable: false,
			maximizable: false,
			minimizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			focusable: false,
			alwaysOnTop: true,
			title: 'OGraf renders',
			transparent: true, // rounded corners: the page draws the panel
			backgroundColor: '#00000000',
			webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(here, 'render-monitor-preload.cjs') },
		})
		win.setAlwaysOnTop(true, 'floating')
		win.on('moved', () => {
			const [x, y] = win.getPosition()
			moved = { x, y }
		})
		win.on('closed', () => {
			win = null
			ready = false
		})
		win.webContents.on('did-finish-load', () => {
			ready = true
			send()
		})
		win.loadFile(path.join(here, '..', 'ui', 'renders.html'))
		return win
	}

	function place(h) {
		if (!win || win.isDestroyed()) return
		if (moved) {
			win.setBounds({ x: moved.x, y: moved.y, width: WIDTH, height: h })
			return
		}
		const area = screen.getPrimaryDisplay().workArea
		win.setBounds({ x: area.x + area.width - WIDTH - MARGIN, y: area.y + area.height - h - MARGIN, width: WIDTH, height: h })
	}

	ipcMain.on('renders:size', (e, h) => {
		if (!win || e.sender !== win.webContents) return
		height = Math.max(40, Math.min(600, Math.ceil(Number(h) || 0)))
		place(height)
		if (rows.size && !dismissed && !win.isVisible()) win.showInactive()
	})
	ipcMain.on('renders:close', (e) => {
		if (!win || e.sender !== win.webContents) return
		dismissed = true
		win.hide()
	})

	function send() {
		if (sendTimer) return
		sendTimer = setTimeout(() => {
			sendTimer = null
			if (!rows.size) {
				if (win && !win.isDestroyed()) win.hide()
				return
			}
			if (dismissed) return
			ensureWindow()
			if (!ready) return // did-finish-load sends
			const list = [...rows.values()].map(({ until, id, ...r }) => r)
			win.webContents.send('renders:update', list)
		}, SEND_EVERY_MS)
	}

	async function labelOf(row, jobDir, jobId) {
		try {
			const job = await new JobStore(path.dirname(jobDir)).read(jobId)
			const g = job.graphic || {}
			const ref = String(g.ref || '')
			row.name = g.name || g.id || ref.split(/[/\\:#]/).pop().replace(/\.ograf\.json$/i, '') || ''
			row.label = dataText(job.data) || row.name || 'Graphic'
			if (row.label === row.name) row.name = ''
		} catch (e) {
			row.label = 'Graphic'
			log(`[renders] no label for ${jobId}: ${e.message}`)
		}
		send()
	}

	function prune() {
		const now = Date.now()
		let changed = false
		for (const [key, r] of rows)
			if (r.until && r.until <= now) {
				rows.delete(key)
				changed = true
			}
		if (!changed) return
		if (!rows.size) dismissed = false
		send()
	}
	const pruneTimer = setInterval(prune, 500)
	pruneTimer.unref?.()

	queue.onChange((t) => {
		if (t.kind !== 'render' && t.kind !== 'restore') return // a restore renders an archived graphic again
		const { jobDir, jobId } = t.meta || {}
		if (!jobDir) return
		let row = rows.get(jobDir)
		if (t.state === 'cancelled') {
			// Cancelled, or superseded by a newer render of the same job (which may be queued right
			// after this and then takes the bar over): drop the bar shortly unless a newer render owns it.
			if (row && row.id === t.id) row.until = Date.now() + 1500
			send()
			return
		}
		if (!row || (row.id !== t.id && (t.state === 'queued' || t.state === 'running'))) {
			if (!row) dismissed = false // a new graphic brings the window back
			// key: the bar on screen. A re-render of the same graphic (after a trim) keeps its bar.
			row = { key: row?.key || ++keys, id: t.id, label: row?.label || '', name: row?.name || '', state: t.state, done: 0, total: 0, error: null, until: 0 }
			rows.set(jobDir, row)
			if (!row.label) labelOf(row, jobDir, jobId)
		}
		if (row.id !== t.id) return // an older task finishing late
		row.state = t.state
		row.done = t.progress?.done || 0
		row.total = t.progress?.total || 0
		row.error = t.error || null
		row.until = t.state === 'done' ? Date.now() + KEEP_DONE_MS : t.state === 'error' ? Date.now() + KEEP_FAILED_MS : 0
		send()
	})

	return {
		close() {
			clearInterval(pruneTimer)
			if (win && !win.isDestroyed()) win.destroy()
		},
	}
}
