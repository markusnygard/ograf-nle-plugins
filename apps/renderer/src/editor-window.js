// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { BrowserWindow, app } from 'electron'
import fs from 'node:fs/promises'
import os from 'node:os'
import { JobStore, loadConfig, resolveRef, findJobRoot, isAliasRef } from '@ograf-nle/core'
import { CHILD_FRAME_BOOTSTRAP } from '../runtime/virtual-time.js'
import { deleteBackground } from './backgrounds.js'

const LOCK_OWNER = `${os.userInfo().username}@${os.hostname()}#editor`

/** Opens/focuses one editor window per job; holds the job's edit lock while open. */
export function createEditorManager({ service, configPath, log = () => {}, onOpened = () => {} }) {
	const windows = new Map()
	const backgrounds = new Map() // jobId -> timeline frame file shown in that job's editor

	/**
	 * discardIfEmpty: delete the job when the window closes and nothing was ever chosen or rendered
	 * (a "New graphic…" the user abandoned), so drafts don't pile up in the jobs folder.
	 */
	async function open({ jobsRef, jobId, project, durationFrames, format, closeWhenDone = true, renderInBackground = false, discardIfEmpty = false, background = null }) {
		const existing = find(jobId)
		if (existing) {
			// "Show editor" again: same frame. A different one isn't shown in an open editor.
			if (background && backgrounds.get(jobId) !== background) await deleteBackground(background)
			bringToFront(existing)
			return existing
		}

		const config = await loadConfig(configPath)
		// The job may have moved (saved locally while NEXIS was away, then moved to NEXIS).
		const found = await findJobRoot(config, jobsRef, jobId, { projectFile: project })
		if (found) jobsRef = found.jobsRef
		const key = `${jobsRef}|${jobId}`
		const store = new JobStore(found ? found.root : resolveRef(config, jobsRef, { projectFile: project }))
		await store.read(jobId) // throws if missing
		// Opened by this app on a folder path (command line): let the editor's requests use it.
		if (!isAliasRef(config, jobsRef)) service.allowJobsFolder?.(store.root)
		const lock = await store.lock(jobId, { owner: LOCK_OWNER })

		const q = new URLSearchParams({ token: service.token, jobs: jobsRef, job: jobId })
		if (project) q.set('project', project)
		if (durationFrames) q.set('duration', String(durationFrames))
		if (format) q.set('format', format)
		if (closeWhenDone) q.set('close', '1')
		// Save closes the editor right away; the render runs on in this app (the NLE waits for it only where it must).
		if (closeWhenDone && renderInBackground) q.set('bgrender', '1')
		if (!lock.ok) q.set('lockedBy', lock.holder?.owner || 'another user')
		if (background) {
			backgrounds.set(jobId, background)
			q.set('bg', '1')
		}

		const win = new BrowserWindow({
			width: 1440,
			height: 900,
			minWidth: 1000,
			minHeight: 640,
			show: false,
			title: 'OGraf Editor',
			backgroundColor: '#16181d',
			autoHideMenuBar: true,
			webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
		})
		windows.set(key, win)
		app.dock?.show()

		// The page asks to close itself after a successful render (window.close() is allowed for windows we opened).
		win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
		// Editor and preview (graphic) console output goes to the app log: graphic errors while
		// scrubbing or loading show up there.
		win.webContents.on('console-message', (e) => {
			const level = e.level ?? ''
			if (level === 'debug' || level === 'verbose') return
			if (String(e.message).includes('Electron Security Warning')) return // dev-only notice for the graphics runtime
			const where = e.sourceId ? ` (${String(e.sourceId).split('/').slice(-2).join('/')}:${e.lineNumber ?? ''})` : ''
			log(`[editor ${jobId.slice(-6)}] ${level} ${e.message}${where}`)
		})
		win.webContents.on('render-process-gone', (_e, d) => log(`[editor ${jobId.slice(-6)}] render process gone: ${d.reason}`))
		win.once('ready-to-show', () => bringToFront(win))
		win.on('page-title-updated', (e) => e.preventDefault())

		let refresh = null
		if (lock.ok) refresh = setInterval(() => store.refreshLock(jobId).catch(() => {}), 60_000)
		win.on('closed', async () => {
			windows.delete(key)
			clearInterval(refresh)
			// The timeline frame is only for the editor: gone with the window ("Save & render" or close).
			if (background && backgrounds.get(jobId) === background) {
				backgrounds.delete(jobId)
				await deleteBackground(background)
			}
			if (lock.ok) await store.unlock(jobId).catch(() => {})
			if (discardIfEmpty && lock.ok) {
				try {
					const job = await store.read(jobId)
					if (!job.graphic && (await store.revisions(jobId)).length === 0) {
						await fs.rm(store.jobDir(jobId), { recursive: true, force: true })
						log(`[editor] discarded empty draft ${jobId}`)
					}
				} catch {}
			}
			if (![...windows.values()].some((w) => !w.isDestroyed())) app.dock?.hide()
		})

		// Preview of realtime-only graphics: nested template iframes join the preview's virtual clock.
		// The bootstrap only acts in frames whose parent runs a virtual clock, so the editor itself is unaffected.
		try {
			// The protocol only answers once the window has a page, and the hook must exist before
			// the preview creates any frames: start from about:blank, set it up, then load the editor.
			await win.loadURL('about:blank')
			const dbg = win.webContents.debugger
			dbg.attach('1.3')
			const setup = (async () => {
				await dbg.sendCommand('Page.enable')
				await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: CHILD_FRAME_BOOTSTRAP })
			})()
			// Never let this block the editor from opening.
			await Promise.race([setup, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))])
		} catch (e) {
			log(`[editor] could not set up nested-frame clock: ${e.message}`)
		}
		await win.loadURL(`${service.url}/ui/editor.html?${q}`)
		log(`[editor] opened ${key}${lock.ok ? '' : ' (read-only, locked)'}`)
		Promise.resolve(onOpened({ jobsRef, jobId, project })).catch(() => {})
		return win
	}

	function find(jobId) {
		for (const [k, w] of windows) if (k.endsWith(`|${jobId}`) && !w.isDestroyed()) return w
		return null
	}

	/** The timeline frame shown in the job's open editor, or null. */
	function backgroundOf(jobId) {
		return find(jobId) ? (backgrounds.get(jobId) ?? null) : null
	}

	return { open, find, backgroundOf, windows }
}

function bringToFront(win) {
	if (win.isMinimized()) win.restore()
	win.show()
	// Windows applies the launcher's STARTUPINFO show flag (e.g. SW_HIDE from a plugin or a hidden
	// spawn) to a process's first ShowWindow call only. If that hid us, a second show() works.
	if (!win.isVisible()) win.show()
	// Windows focus-stealing prevention: briefly pin on top so the editor appears over the NLE.
	win.setAlwaysOnTop(true)
	win.focus()
	setTimeout(() => !win.isDestroyed() && win.setAlwaysOnTop(false), 300)
}
