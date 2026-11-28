#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev launcher: runs the renderer under Electron with a clean environment.
// ELECTRON_RUN_AS_NODE (set by VS Code and some hosts) would make Electron behave as plain Node.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electron = require('electron') // path to the binary when required from Node
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electron, [appDir, ...process.argv.slice(2)], {
	stdio: 'inherit',
	env,
	// Not windowsHide: on Windows that makes the child's first shown window (the editor) start hidden.
	cwd: process.env.INIT_CWD || process.cwd(), // npm -w changes cwd; keep the caller's for relative paths
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))

// On Linux and macOS, killing this launcher (Ctrl+C, a test's proc.kill()) would otherwise leave
// Electron running on its own, holding our stdout/stderr open. Pass the signal on; the 'exit'
// handler above then ends this process with it.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig))
