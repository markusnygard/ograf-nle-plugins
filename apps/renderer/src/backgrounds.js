// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The editor's "Timeline frame" background: a still of the picture at the NLE's playhead, written
// by the NLE plug-in to <temp>/ograf-nle/backgrounds when it opens the editor. It is only shown in
// the editor (never rendered) and deleted when the editor window closes.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const NAME = /^ograf-bg-[0-9a-f]{16}\.(jpg|png)$/

export function backgroundsDir() {
	return path.join(os.tmpdir(), 'ograf-nle', 'backgrounds')
}

/** A frame file a plug-in may hand us: <...>/ograf-nle/backgrounds/ograf-bg-<hex>.jpg, existing. */
export async function validBackground(file) {
	if (typeof file !== 'string' || !path.isAbsolute(file)) return null
	const abs = path.resolve(file)
	const dir = path.dirname(abs)
	if (!NAME.test(path.basename(abs))) return null
	if (path.basename(dir).toLowerCase() !== 'backgrounds' || path.basename(path.dirname(dir)).toLowerCase() !== 'ograf-nle') return null
	try {
		return (await fs.stat(abs)).isFile() ? abs : null
	} catch {
		return null
	}
}

export async function deleteBackground(file) {
	if (!(await validBackground(file))) return
	await fs.rm(file, { force: true }).catch(() => {})
}

/**
 * Leftovers of a crash. Only older files: a plug-in may have just written one and started us to
 * open the editor with it.
 */
export async function cleanBackgrounds({ olderThanMs = 10 * 60_000 } = {}) {
	const dir = backgroundsDir()
	let names = []
	try {
		names = await fs.readdir(dir)
	} catch {
		return 0
	}
	let removed = 0
	for (const name of names) {
		if (!NAME.test(name)) continue
		const file = path.join(dir, name)
		try {
			if (Date.now() - (await fs.stat(file)).mtimeMs < olderThanMs) continue
			await fs.rm(file, { force: true })
			removed++
		} catch {}
	}
	return removed
}
