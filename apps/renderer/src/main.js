// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { app, Tray, Menu, nativeImage, shell, dialog, Notification, session, BrowserWindow, screen } from 'electron'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import {
	defaultConfigPath,
	loadConfig,
	isAliasRef,
	JobStore,
	resolveRef,
	addLibrary,
	chooseJobsRoot,
	findJobRoot,
	isReachable,
	resolveRoot,
	listSavedLocally,
	moveSavedLocally,
	refreshOfflineCopies,
	dataText,
} from '@ograf-nle/core'
import { runCli, emit, parseArgs } from './cli.js'
import { startService } from './service.js'
import { createEditorManager } from './editor-window.js'
import { createRenderMonitor } from './render-monitor.js'
import { createDiskWindow } from './disk-window.js'
import { startCleanup } from './cleanup.js'
import { cleanBackgrounds } from './backgrounds.js'
import { importRundownFile } from './rundowns.js'

// Editor windows often sit partly behind the NLE; don't let Windows occlusion tracking freeze their painting.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// Run CSS/Web animations on the main thread only. Compositor-thread animations keep their own clock
// for a frame after being paused, which made virtual-clock renders of realtime graphics racy.
app.commandLine.appendSwitch('disable-threaded-animation')

// Keep running when the last window closes (renders use hidden windows; the service lives in the tray).
app.on('window-all-closed', () => {})

// Graphics are third-party code running in our windows (preview, background renders): no permissions
// (camera, microphone, external protocols, notifications…), no new windows, and no page may leave
// our own local servers (http://127.0.0.1:<port>) or the app's files.
app.whenReady().then(() => {
	session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
	session.defaultSession.setPermissionCheckHandler(() => false)
})
app.on('web-contents-created', (_e, contents) => {
	contents.setWindowOpenHandler(() => ({ action: 'deny' }))
	contents.on('will-navigate', (e, url) => {
		if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url) && !url.startsWith('file:')) e.preventDefault()
	})
})

// Unpackaged: [electron, ".", ...args]; packaged: [exe, ...args]
const args = process.argv.slice(app.isPackaged ? 1 : 2)
// serve: silent background service (login item, plugins). edit: open a job. new / no arguments
// (started from the Start menu, Dock or a double-click): open the editor on a new graphic.
const APP_COMMANDS = new Set(['serve', 'edit', 'new'])

if (args.length === 0 || APP_COMMANDS.has(args[0])) runAppMode(args.length ? args : ['new'])
else runCliMode(args)

function runCliMode(args) {
	app.whenReady().then(async () => {
		let code = 0
		try {
			code = await runCli(args)
		} catch (e) {
			emit({ event: 'error', message: e.message })
			if (process.env.OGRAF_DEBUG) process.stderr.write(e.stack + '\n')
			code = 1
		}
		app.exit(code)
	})
}

/**
 * Resident app: localhost service + tray + editor windows. Single instance:
 * a second `ograf-render edit …` forwards its arguments here and exits.
 */
function runAppMode(args) {
	// One resident instance per config: the single-instance lock is keyed on userData, so put it next to the config.
	const configForLock = parseArgs(args).opts.config || defaultConfigPath()
	app.setPath('userData', path.join(path.dirname(path.resolve(configForLock)), 'electron-data'))
	if (!app.requestSingleInstanceLock({ argv: args, cwd: process.cwd() })) {
		emit({ event: 'done', forwarded: true })
		app.exit(0)
		return
	}
	app.dock?.hide()

	const { opts: firstOpts } = parseArgs(args)
	const configPath = firstOpts.config || defaultConfigPath()
	const logFile = path.join(app.getPath('userData'), 'ograf-renderer.log')
	const log = createLog(logFile, firstOpts.verbose || process.env.OGRAF_DEBUG)
	log(`[app] start ${app.getVersion?.() ?? ''} pid ${process.pid} config ${configPath}`)
	// Renders run while the editor works in the NLE (render in the background): the NLE's playback must
	// win the CPU. Below normal is inherited by the processes Chromium starts after this on Windows.
	lowerPriority([process.pid])
	let service
	let editors
	let diskWindow
	let tray
	let recent
	let lastExportDir = null
	// Shared storage: where new graphics go right now, graphics saved locally waiting for NEXIS.
	let storage = { jobsRef: null, preferred: null, fallback: false }
	let waiting = []
	let askedFor = 0 // how many were waiting when the user was last asked
	let copiesAt = 0

	/** Every 30 s: can NEXIS be reached? Offer to move graphics saved locally; refresh library copies. */
	async function checkStorage() {
		const config = await loadConfig(configPath)
		for (const alias of [...config.jobsRoots, ...(config.offlineCopies || [])]) {
			try {
				await isReachable(resolveRoot(config, alias, { realPath: true }), { maxAgeMs: 0 })
			} catch {}
		}
		const before = storage
		storage = await chooseJobsRoot(config)
		if (before.jobsRef && before.jobsRef !== storage.jobsRef) {
			log(storage.fallback ? `[storage] ${storage.preferred} can't be reached: new graphics are saved on this computer` : `[storage] ${storage.preferred} is back`)
		}
		waiting = storage.fallback ? [] : await listSavedLocally(config)
		if (Date.now() - copiesAt > 5 * 60_000 && (config.offlineCopies || []).length) {
			copiesAt = Date.now()
			refreshOfflineCopies(config, { log }).catch((e) => log(`[offline] ${e.message}`))
		}
		await updateTrayMenu()
		if (waiting.length > askedFor) {
			askedFor = waiting.length
			await offerMove()
		}
		if (!waiting.length) askedFor = 0
	}

	async function offerMove() {
		const n = waiting.length
		if (!n) return
		const r = await dialog.showMessageBox({
			type: 'question',
			buttons: ['Move now', 'Later'],
			defaultId: 0,
			cancelId: 1,
			title: 'OGraf renderer',
			message: `${n} graphic${n === 1 ? ' was' : 's were'} saved on this computer while ${storage.preferred} couldn't be reached.`,
			detail: `Move ${n === 1 ? 'it' : 'them'} to ${storage.preferred} so other workstations can open ${n === 1 ? 'it' : 'them'}? Sequences that use ${n === 1 ? 'it' : 'them'} keep working.`,
		})
		if (r.response !== 0) return
		const result = await moveSavedLocally(await loadConfig(configPath), { log })
		waiting = await listSavedLocally(await loadConfig(configPath))
		askedFor = waiting.length
		await updateTrayMenu()
		if (result.skipped.length) {
			await dialog.showMessageBox({
				type: 'info',
				title: 'OGraf renderer',
				message: `Moved ${result.moved}. Not moved yet: ${result.skipped.length}.`,
				detail: result.skipped.map((s) => `${s.jobId}: ${s.reason}`).join('\n') + '\n\nThey can be moved later from the tray menu.',
			})
		}
	}

	async function updateTrayMenu() {
		const items = await recent.list()
		const run = (fn) => () => fn().catch((e) => log(`[tray] ${e.message}`))
		const config = await loadConfig(configPath)
		const libs = config.libraryRoots.map((alias) => {
			let dir = null
			try {
				dir = resolveRef(config, alias)
			} catch {}
			return { alias, dir }
		})
		tray.setContextMenu(
			Menu.buildFromTemplate([
				{ label: 'New graphic…', click: run(newGraphic) },
				...(storage.jobsRef && storage.preferred !== 'local'
					? [
							{
								label: storage.fallback
									? `New graphics: this computer (${storage.preferred} can't be reached)`
									: `New graphics: ${storage.preferred}`,
								enabled: false,
							},
						]
					: []),
				...(waiting.length
					? [{ label: `Move ${waiting.length} graphic${waiting.length === 1 ? '' : 's'} to ${storage.preferred}…`, click: run(offerMove) }]
					: []),
				{
					label: 'Recent graphics',
					enabled: items.length > 0,
					submenu: items.length
						? items.map((r) => ({ label: r.label, click: run(() => editors.open({ jobsRef: r.jobsRef, jobId: r.jobId, project: r.project, closeWhenDone: false })) }))
						: [{ label: 'None yet', enabled: false }],
				},
				{ label: 'Import SPX Pack…', click: run(importRundown) },
				{ type: 'separator' },
				{ label: 'Open jobs folder', click: run(() => openFolder('jobs')) },
				{ label: 'Disk usage…', click: run(async () => diskWindow.open()) },
				{
					label: 'Graphics libraries',
					submenu: [
						...libs.map((l) => ({
							label: l.dir || `${l.alias} (not available on this computer)`,
							enabled: !!l.dir,
							click: run(async () => {
								await fs.mkdir(l.dir, { recursive: true })
								await shell.openPath(l.dir)
							}),
						})),
						...(libs.length ? [{ type: 'separator' }] : []),
						{
							label: 'Add library folder…',
							click: run(async () => {
								const r = await dialog.showOpenDialog({ title: 'Add a graphics library folder', properties: ['openDirectory', 'createDirectory'] })
								if (r.canceled || !r.filePaths[0]) return
								await addLibrary(configPath, r.filePaths[0])
								await updateTrayMenu()
							}),
						},
					],
				},
				{ label: 'Open config folder', click: run(() => shell.openPath(path.dirname(configPath))) },
				{ label: 'Open log file', click: run(() => shell.openPath(logFile)) },
				{ type: 'separator' },
				{ label: `Service on port ${service.port}`, enabled: false },
				{ label: 'Quit OGraf renderer', click: () => app.quit() },
			])
		)
	}

	async function handle(argv, cwd) {
		const { cmd, opts } = parseArgs(argv.length ? argv : ['new'])
		if (cmd === 'new') {
			const { jobId } = await newGraphic()
			return { event: 'done', editing: jobId }
		}
		if (cmd !== 'edit') return { event: 'done' }
		if (!opts.jobs || !opts.job) throw new Error('edit needs --jobs and --job')
		// Relative job roots are relative to the caller's cwd, not ours.
		const config = await loadConfig(configPath)
		const jobsRef = isAliasRef(config, opts.jobs) ? opts.jobs : path.resolve(cwd, opts.jobs)
		await editors.open({
			jobsRef,
			jobId: opts.job,
			project: opts.project ? path.resolve(cwd, opts.project) : undefined,
			durationFrames: opts.duration ? Number(opts.duration) : undefined,
			format: typeof opts.format === 'string' ? opts.format : undefined,
			closeWhenDone: opts['keep-open'] ? false : true,
		})
		return { event: 'done', editing: opts.job }
	}

	/** Standalone use: a draft job in the default jobs root, edited in a window that stays open. */
	async function newGraphic() {
		const config = await loadConfig(configPath)
		const choice = await chooseJobsRoot(config)
		const jobsRef = choice.jobsRef
		const store = new JobStore(resolveRef(config, jobsRef))
		const job = await store.create({ graphic: null, format: config.defaultFormat, durationFrames: config.defaultDurationFrames })
		if (choice.fallback) await store.update(job.jobId, { savedLocallyFrom: choice.preferred })
		await editors.open({ jobsRef, jobId: job.jobId, closeWhenDone: false, discardIfEmpty: true })
		return { jobId: job.jobId }
	}

	/**
	 * A file dialog asked for by an NLE script (Resolve's SPX import): we're a background tray app, so
	 * Windows would open our dialog behind the NLE or only flash it in the taskbar. Owning it with a
	 * tiny always-on-top window, centred where the mouse is, puts it in front.
	 */
	async function openDialogInFront(options) {
		const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
		const owner = new BrowserWindow({
			width: 1,
			height: 1,
			x: Math.round(area.x + area.width / 2),
			y: Math.round(area.y + area.height / 2),
			frame: false,
			transparent: true,
			resizable: false,
			skipTaskbar: true,
			alwaysOnTop: true,
			show: false,
		})
		try {
			if (process.platform === 'darwin') app.focus({ steal: true })
			owner.show()
			if (!owner.isVisible()) owner.show() // see bringToFront in editor-window.js
			owner.setAlwaysOnTop(true, 'pop-up-menu')
			owner.focus()
			return await dialog.showOpenDialog(owner, options)
		} finally {
			owner.destroy()
		}
	}

	/** Tray: pick an .spxpack, import its rundowns, say what came in. */
	async function importRundown() {
		const r = await dialog.showOpenDialog({ title: 'Import SPX Pack', properties: ['openFile'], filters: [{ name: 'SPX pack', extensions: ['spxpack'] }] })
		if (r.canceled || !r.filePaths[0]) return
		const file = r.filePaths[0]
		let rundowns
		try {
			rundowns = await importRundownFile(await loadConfig(configPath), file)
		} catch (e) {
			log(`[rundowns] import of ${file} failed: ${e.message}`)
			await dialog.showMessageBox({ type: 'error', title: 'OGraf renderer', message: `Couldn't import ${path.basename(file)}`, detail: e.message })
			return
		}
		log(`[rundowns] imported ${file}: ${rundowns.map((x) => `${x.id} (${x.items} items, ${x.missing} without graphic)`).join(', ')}`)
		const lines = rundowns.map(
			(x) => `${x.title}: ${x.items} graphic${x.items === 1 ? '' : 's'}${x.missing ? `, ${x.missing} without a graphic` : ''}${x.created ? '' : ' (updated)'}`
		)
		const warnings = rundowns.flatMap((x) => x.warnings)
		await dialog.showMessageBox({
			type: warnings.length ? 'warning' : 'info',
			title: 'OGraf renderer',
			message: `Imported ${path.basename(file)}`,
			detail: lines.join('\n') + (warnings.length ? `\n\nCheck:\n• ${warnings.join('\n• ')}` : ''),
		})
	}

	/**
	 * Renders run on after the editor closes ("render in the background"): the tray tooltip shows how
	 * many are left, and a failed one is reported here since no editor is open to show it.
	 */
	function watchRenders(queue) {
		let loweredAt = 0
		queue.onChange((t) => {
			if (t.kind !== 'render') return
			// Every process of the app (render windows, GPU) below normal, also any started before us.
			if (t.state === 'running' && Date.now() - loweredAt > 2000) {
				loweredAt = Date.now()
				lowerPriority(app.getAppMetrics().map((m) => m.pid))
			}
			let active = 0
			for (const o of queue.tasks.values()) if (o.kind === 'render' && (o.state === 'queued' || o.state === 'running')) active++
			tray?.setToolTip(active ? `OGraf renderer: rendering ${active} graphic${active === 1 ? '' : 's'}` : 'OGraf renderer')
			if (t.state !== 'error') return
			log(`[render] job ${t.meta.jobId} failed: ${t.error}`)
			if (editors.find(t.meta.jobId)) return // its editor is open and shows the error
			if (Notification.isSupported())
				new Notification({ title: 'OGraf: a graphic failed to render', body: `${t.error}\nOpen it again from the NLE to fix it.` }).show()
		})
	}

	async function openFolder(kind) {
		const config = await loadConfig(configPath)
		const dir = resolveRef(config, kind === 'library' ? config.libraryRoot : (await chooseJobsRoot(config)).jobsRef)
		await fs.mkdir(dir, { recursive: true })
		await shell.openPath(dir)
	}

	app.on('second-instance', (_e, _argv, _cwd, data) => {
		handle(data?.argv ?? [], data?.cwd || process.cwd()).catch((e) => log(`[app] ${e.message}`))
	})

	app.whenReady().then(async () => {
		if (process.platform === 'win32') app.setAppUserModelId('org.ograf-nle.renderer') // Windows shows notifications only with this
		try {
			service = await startService({
				configPath,
				log,
				hooks: {
					openEditor: (o) => editors.open(o),
					backgroundOf: (jobId) => editors?.backgroundOf(jobId) ?? null,
					librariesChanged: () => tray && updateTrayMenu().catch(() => {}),
					chooseFile: async ({ title, filters }) => {
						const r = await openDialogInFront({ title, properties: ['openFile'], filters })
						return r.canceled ? null : (r.filePaths[0] ?? null)
					},
					reveal: async (dir) => {
						// openPath on something that isn't a folder runs it (or a planted "<name>.cmd"):
						// only ever open existing folders.
						const st = await fs.stat(dir).catch(() => null)
						if (!st?.isDirectory()) throw new Error(`Not a folder: ${dir}`)
						const err = await shell.openPath(dir)
						if (err) throw new Error(err)
					},
					chooseFolder: async ({ jobId, title }) => {
						const parent = editors.find(jobId) || undefined
						const r = await dialog.showOpenDialog(parent, {
							title,
							defaultPath: lastExportDir || app.getPath('documents'),
							properties: ['openDirectory', 'createDirectory'],
						})
						if (r.canceled || !r.filePaths[0]) return null
						lastExportDir = r.filePaths[0]
						return lastExportDir
					},
					debugRoutes: process.env.OGRAF_DEBUG ? (HttpError) => debugRoutes(HttpError, () => editors) : undefined,
				},
			})
			recent = createRecentList(path.join(app.getPath('userData'), 'recent.json'), configPath, () => tray && updateTrayMenu())
			editors = createEditorManager({ service, configPath, log, onOpened: (o) => recent.add(o) })
			diskWindow = createDiskWindow({ service, log })
			cleanBackgrounds()
				.then((n) => n && log(`[app] deleted ${n} old timeline frame(s)`))
				.catch(() => {})
			tray = new Tray(trayIcon())
			tray.setToolTip('OGraf renderer')
			tray.on('double-click', () => newGraphic().catch((e) => log(`[app] ${e.message}`)))
			watchRenders(service.queue)
			createRenderMonitor({ queue: service.queue, log })
			startCleanup({ configPath, queue: service.queue, log }) // old revisions, crashed renders
			// Chromium starts its GPU process above normal on its own: bring it down too.
			setTimeout(() => lowerPriority(app.getAppMetrics().map((m) => m.pid)), 3000).unref?.()
			await updateTrayMenu()
			const check = () => checkStorage().catch((e) => log(`[storage] ${e.message}`))
			check()
			setInterval(check, 30_000).unref?.()
			emit({ event: 'ready', url: service.url, pid: process.pid })
			emit(await handle(args, process.cwd()))
		} catch (e) {
			emit({ event: 'error', message: e.message })
			app.exit(1)
		}
	})

	app.on('before-quit', async () => {
		tray?.destroy()
		await service?.close()
	})
}

/** Below-normal CPU priority for these processes (once each; best effort). */
function lowerPriority(pids) {
	// Called while the module loads (runAppMode runs above): no module-level const here.
	const lowered = (lowerPriority.done ??= new Set())
	for (const pid of pids) {
		if (lowered.has(pid)) continue
		lowered.add(pid)
		try {
			os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
		} catch {}
	}
}

/**
 * Append-only log file (timestamped lines). Started fresh when it grows past 5 MB, the previous one
 * kept as .old. Also echoed to stderr with --verbose / OGRAF_DEBUG.
 */
function createLog(file, echo) {
	let fd = null
	try {
		fsSync.mkdirSync(path.dirname(file), { recursive: true })
		if ((fsSync.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 5 * 1024 * 1024) fsSync.renameSync(file, `${file}.old`)
		fd = fsSync.openSync(file, 'a')
	} catch {}
	return (m) => {
		const line = `${new Date().toISOString()} ${m}\n`
		if (fd !== null) {
			try {
				fsSync.writeSync(fd, line)
			} catch {}
		}
		if (echo) process.stderr.write(line)
	}
}

/**
 * Recently opened jobs (newest first, max 10), kept in userData/recent.json.
 * Labels are read from the job when the list is shown, so renamed/re-rendered jobs stay current.
 */
function createRecentList(file, configPath, onChange) {
	const MAX = 10
	const read = async () => {
		try {
			return JSON.parse(await fs.readFile(file, 'utf8'))
		} catch {
			return []
		}
	}
	return {
		async add({ jobsRef, jobId, project }) {
			const items = (await read()).filter((r) => !(r.jobsRef === jobsRef && r.jobId === jobId))
			items.unshift({ jobsRef, jobId, project, at: new Date().toISOString() })
			await fs.mkdir(path.dirname(file), { recursive: true })
			await fs.writeFile(file, JSON.stringify(items.slice(0, MAX), null, 2))
			onChange()
		},
		async list() {
			const config = await loadConfig(configPath)
			const out = []
			for (const r of await read()) {
				try {
					const found = await findJobRoot(config, r.jobsRef, r.jobId, { projectFile: r.project })
					if (!found) continue // job deleted or its folder unavailable (e.g. NEXIS away)
					const store = new JobStore(found.root)
					const job = await store.read(r.jobId)
					const info = job.graphic?.id ? await currentRenderInfo(store, r.jobId) : null
					const name = job.graphic?.id ? info?.graphic?.name || job.graphic.id : 'New graphic'
					const text = info?.text ?? dataText(job.data) // renders before render.json had text: values only
					out.push({ ...r, label: [name, text].filter(Boolean).join(' — ').slice(0, 60) })
				} catch {
					// job deleted or root unavailable (e.g. NEXIS not mounted): skip
				}
			}
			return out
		},
	}
}

async function currentRenderInfo(store, jobId) {
	const cur = await store.current(jobId)
	if (!cur) return null
	return store.readRenderInfo(jobId, cur).catch(() => null)
}

/** 32x32 tray icon drawn in code (no asset files needed). */
function trayIcon() {
	const s = 32
	const png = new PNG({ width: s, height: s })
	for (let y = 0; y < s; y++)
		for (let x = 0; x < s; x++) {
			const d = Math.hypot(x - 15.5, y - 15.5)
			const i = (y * s + x) * 4
			const ring = d > 9 && d < 14
			png.data[i] = 0x2f
			png.data[i + 1] = 0x8f
			png.data[i + 2] = 0xff
			png.data[i + 3] = ring ? 255 : d <= 9 ? 70 : 0
		}
	return nativeImage.createFromBuffer(PNG.sync.write(png))
}

/** Debug-only API (OGRAF_DEBUG=1): screenshot an editor window, run JS in it. */
function debugRoutes(HttpError, getEditors) {
	const win = (url) => {
		const w = getEditors()?.find(url.searchParams.get('job'))
		if (!w) throw new HttpError(404, 'No editor window for that job')
		return w
	}
	return [
		[
			'GET',
			/^\/api\/debug\/editor-screenshot$/,
			async (req, url) => {
				const img = await win(url).webContents.capturePage()
				return { png: img.toPNG().toString('base64') }
			},
		],
		[
			'POST',
			/^\/api\/debug\/editor-eval$/,
			async (req, url, body) => ({ result: await win(url).webContents.executeJavaScript(body.js, true) }),
		],
	]
}
