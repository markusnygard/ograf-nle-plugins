// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { app, BrowserWindow } from 'electron'

/**
 * The disk usage window (tray → Disk usage…): ui/disk.html from the local service, like the editor.
 * One window; opening it again brings it to the front and counts again.
 */
export function createDiskWindow({ service, log = () => {} }) {
	let win = null
	return {
		open() {
			if (win && !win.isDestroyed()) {
				win.webContents.reload()
				win.show()
				win.focus()
				return
			}
			win = new BrowserWindow({
				width: 900,
				height: 640,
				minWidth: 640,
				minHeight: 400,
				show: false,
				title: 'OGraf disk usage',
				backgroundColor: '#16181d',
				autoHideMenuBar: true,
				webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
			})
			app.dock?.show()
			win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
			win.webContents.on('will-navigate', (e) => e.preventDefault())
			win.once('ready-to-show', () => win.show())
			win.on('closed', () => {
				win = null
				if (!BrowserWindow.getAllWindows().length) app.dock?.hide()
			})
			const q = new URLSearchParams({ token: service.token })
			// Electron's load errors name the whole address: not the token in the log.
			win.loadURL(`${service.url}/ui/disk.html?${q}`).catch((e) => log(`[disk] ${String(e.message).replace(/token=[^&\s'")]+/g, 'token=…')}`))
		},
	}
}
