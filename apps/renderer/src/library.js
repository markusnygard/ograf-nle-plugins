// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import path from 'node:path'
import { readManifest, checkRenderable, renderMode, resolveRoot, supportedFormats, configuredFormats } from '@ograf-nle/core'

/**
 * Scan every graphics library (config.libraryRoots, root aliases) for OGraf graphics.
 * A graphic is any folder (max depth 3) containing a *.ograf.json manifest.
 * Each graphic's `ref` ("<alias>:<relative path>") is what jobs store, so it stays valid on
 * any machine where the alias points at the same library.
 *
 * Returns { libraries: [{ alias, name, path, available, error?, graphics: [...] }] }.
 */
export async function scanLibraries(config, opts = {}) {
	const libraries = []
	for (const alias of config.libraryRoots || []) {
		let dir
		try {
			dir = resolveRoot(config, alias, opts)
		} catch (e) {
			libraries.push({ alias, name: alias, path: null, available: false, error: e.message, graphics: [] })
			continue
		}
		const st = await fs.stat(dir).catch(() => null)
		if (!st?.isDirectory()) {
			libraries.push({ alias, name: path.basename(dir) || alias, path: dir, available: false, error: 'Folder not found or not reachable', graphics: [] })
			continue
		}
		const graphics = await scanFolder(dir, alias, config)
		libraries.push({ alias, name: path.basename(dir) || alias, path: dir, available: true, graphics })
	}
	return { libraries }
}

async function scanFolder(rootDir, alias, config) {
	const graphics = []
	async function walk(dir, depth) {
		let entries
		try {
			entries = await fs.readdir(dir, { withFileTypes: true })
		} catch {
			return
		}
		const manifests = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.ograf.json')).map((e) => e.name).sort()
		if (manifests.length) {
			const rel = path.relative(rootDir, dir).split(path.sep).join('/')
			// The folder the picker groups the graphic under ('' = the library's top level): a
			// template pack's own folder, otherwise the folder that holds the graphic's folder.
			const folder = manifests.length > 1 ? rel : path.posix.dirname(rel).replace(/^\.$/, '')
			// A template pack (several manifests in one folder) gets one entry per manifest.
			for (const file of manifests) {
				const ref = manifests.length > 1 ? `${alias}:${rel}#${file}` : `${alias}:${rel}`
				try {
					const { manifest } = await readManifest(dir, file)
					graphics.push({
						ref,
						dir,
						folder,
						id: manifest.id,
						name: manifest.name || manifest.id,
						version: manifest.version,
						description: manifest.description || '',
						problems: checkRenderable(manifest),
						mode: renderMode(manifest),
						stepCount: manifest.stepCount ?? 1,
						thumbnail: manifest.thumbnails?.[0]?.file || null,
						formats: supportedFormats(manifest, configuredFormats(config, ref)),
					})
				} catch (e) {
					graphics.push({ ref, dir, folder, name: `${path.basename(dir)} / ${file}`, problems: [`Invalid manifest: ${e.message}`] })
				}
			}
			return
		}
		if (depth >= 3) return
		for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) await walk(path.join(dir, e.name), depth + 1)
	}
	await walk(rootDir, 0)
	graphics.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name))
	return graphics
}
