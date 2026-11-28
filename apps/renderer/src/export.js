// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import path from 'node:path'

/** Folder name for an export: "<graphic> - <first text field> - <revision>", safe on Windows and macOS. */
export function exportFolderName(info, revision) {
	const firstText = Object.values(info.data || {}).find((v) => typeof v === 'string' && v.trim())
	const parts = [info.graphic?.name || info.graphic?.id || 'OGraf', firstText, revision].filter(Boolean)
	return parts
		.join(' - ')
		.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120)
		.replace(/[. ]+$/, '')
}

/**
 * Copy a revision's NLE-ready frames into <destParent>/<name>/ as real files (hard links in the
 * job folder become independent copies). Never overwrites: adds " (2)", " (3)"… if the folder exists.
 * Returns { dir, frames }.
 */
export async function exportRevision({ revisionDir, info, revision, destParent }) {
	const base = exportFolderName(info, revision)
	let dir = path.join(destParent, base)
	for (let n = 2; ; n++) {
		try {
			await fs.mkdir(dir) // not recursive: fails if it exists
			break
		} catch (e) {
			if (e.code === 'ENOENT') {
				await fs.mkdir(destParent, { recursive: true })
				continue
			}
			if (e.code !== 'EEXIST') throw e
			dir = path.join(destParent, `${base} (${n})`)
		}
	}
	const src = path.join(revisionDir, 'frames')
	// The graphic only: the transparent tail frames are room for the NLE clip, not part of the graphic.
	const all = (await fs.readdir(src)).filter((f) => f.endsWith('.png')).sort()
	const files = info.graphicFrames > 0 ? all.slice(0, info.graphicFrames) : all
	for (const f of files) await fs.copyFile(path.join(src, f), path.join(dir, f))
	// A small readme so the folder explains itself when it travels without the job.
	const fr = info.frameRate ? `${info.frameRate[0] / info.frameRate[1]} fps` : ''
	await fs.writeFile(
		path.join(dir, 'README.txt'),
		[
			`${info.graphic?.name ?? 'OGraf graphic'} ${revision}`,
			`${info.width}x${info.height} ${fr}${info.interlaced ? `, interlaced (${info.fieldOrder} field first)` : ', progressive'}`,
			`${files.length} frames, PNG with straight alpha, sRGB`,
			`Import as an image sequence (numbered stills).`,
			'',
		].join('\r\n')
	)
	return { dir, frames: files.length }
}
