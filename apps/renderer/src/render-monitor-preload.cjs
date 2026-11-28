// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The render progress window's only link to the app: updates in, its size and the x out.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('renders', {
	onUpdate: (cb) => ipcRenderer.on('renders:update', (_e, list) => cb(list)),
	size: (h) => ipcRenderer.send('renders:size', h),
	close: () => ipcRenderer.send('renders:close'),
})
