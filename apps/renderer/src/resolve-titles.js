// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// An imported SPX rundown as native DaVinci Resolve OGraf titles: no rendering. Resolve 21.1 plays
// OGraf graphics itself (docs/design.md §4.2.2); what it lacks is the rundown. For each rundown item,
// a copy of the graphic's manifest is written with the item's name and its texts as the schema
// defaults, next to one copy of the template's code, in a category folder of Resolve's titles:
//
//   <Titles>/OGraf SPX - <project> <rundown>/
//     .ograf-spx.json             marker: made by this export (only such folders are replaced)
//     01 Headquarters.ograf.json  one manifest per item, in rundown order; "main" points into…
//     Template_Pack/…             …a copy of each template folder (its own *.ograf.json left out)
//
// Resolve lists each manifest as a title under that category in the Effects Library.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readManifest, splitGraphicRef, resolveConfiguredRef, graphicSupportsFormat, configuredFormats, getFormat } from '@ograf-nle/core'

export const MARKER = '.ograf-spx.json'
export const DEFAULT_SECONDS = 20
export const REALTIME_ONLY = 'Made for live playout only (realtime): Resolve can only play graphics that support non-realtime rendering.'

/** Resolve's per-user titles folder (no admin rights needed). */
export function resolveTitlesDir({ platform = process.platform, homedir = os.homedir(), appData = process.env.APPDATA } = {}) {
	if (platform === 'win32') return path.join(appData || path.join(homedir, 'AppData', 'Roaming'), 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'Fusion', 'Templates', 'Edit', 'Titles')
	if (platform === 'darwin') return path.join(homedir, 'Library', 'Application Support', 'Blackmagic Design', 'DaVinci Resolve', 'Fusion', 'Templates', 'Edit', 'Titles')
	return path.join(homedir, '.local', 'share', 'DaVinciResolve', 'Fusion', 'Templates', 'Edit', 'Titles')
}

/** A file or folder name: no characters Windows refuses, no trailing dots or spaces. */
export function safeName(s, max = 80) {
	const out = String(s ?? '')
		.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, max)
		.replace(/[. ]+$/, '')
	return out || 'untitled'
}

export const categoryName = (rundown) => safeName(`OGraf SPX - ${rundown.source?.project ?? ''} ${rundown.source?.rundown ?? rundown.title ?? rundown.id}`)

const num = (item) => String((item.index ?? 0) + 1).padStart(2, '0')

/**
 * The item's manifest for Resolve: same graphic, the item's name, its texts as defaults, a clip
 * length. Key order is kept (Resolve shows the fields in file order). SPX "instruction" fields are
 * help text for the SPX operator, not graphic fields: left out (Resolve shows at most 20 fields).
 */
export function itemManifest(manifest, item, rundown, { seconds = DEFAULT_SECONDS } = {}) {
	const m = structuredClone(manifest)
	m.name = `${num(item)} ${item.name || manifest.name || manifest.id}`
	m.id = `${manifest.id}--${rundown.id}--${num(item)}`
	m.description = `${rundown.title}, item ${num(item)}${manifest.name ? ` (${manifest.name})` : ''}`
	const props = m.schema?.properties
	if (props && typeof props === 'object') {
		for (const [key, p] of Object.entries(props)) {
			if (p?.v_spx?.ftype === 'instruction') delete props[key]
			else if (item.data && Object.hasOwn(item.data, key)) p.default = item.data[key]
		}
	}
	m.v_bmd = { ...(m.v_bmd || {}), duration: seconds }
	return m
}

/** Why an item can't become a title (in this format, when given), or null. */
export function itemProblem(item, manifest, { format, extraFormats = [] } = {}) {
	if (!item.graphic) return item.warnings?.find((w) => w.startsWith('No graphic')) || 'No graphic: the template is in no library and not in the pack.'
	if (format && !graphicSupportsFormat(manifest, format, extraFormats)) {
		const [w, h] = getFormat(format).layout
		return `Not made for ${format} (${w}×${h}).`
	}
	return null
}

/** Notes for a title that works, but not fully, in Resolve. */
export function itemNotes(item, manifest) {
	const notes = []
	if ((item.steps ?? 1) > 1) notes.push(`${item.steps} steps: Resolve shows only the first.`)
	const fields = Object.values(manifest.schema?.properties || {}).filter((p) => p?.v_spx?.ftype !== 'instruction').length
	if (fields > 20) notes.push(`${fields} fields: Resolve shows the first 20.`)
	return notes
}

/** Copy a template folder's files, except its manifests (each would be a title of its own). */
async function copyTemplate(fromDir, toDir) {
	await fs.cp(fromDir, toDir, {
		recursive: true,
		force: true,
		filter: (src) => {
			const name = path.basename(src)
			if (path.resolve(src) === path.resolve(fromDir)) return true
			return !name.startsWith('.') && !name.toLowerCase().endsWith('.ograf.json')
		},
	})
}

/**
 * Write a rundown's titles. Returns { category, dir, titles: [{ itemId, name, file, notes }],
 * skipped: [{ itemId, name, why }] }. A category folder that this export didn't make is never
 * touched; one it made is replaced, so a re-import updates the titles.
 */
export async function exportResolveTitles({ config, rundown, format, seconds = DEFAULT_SECONDS, titlesDir = resolveTitlesDir(), ctx = {}, now = new Date() }) {
	const category = categoryName(rundown)
	const dir = path.join(titlesDir, category)
	const existing = await fs.readdir(dir).catch(() => null)
	if (existing) {
		const ours = await fs.stat(path.join(dir, MARKER)).then(() => true, () => false)
		if (!ours) throw new Error(`${dir} exists and wasn't made by the OGraf SPX export; rename or remove it first.`)
		await fs.rm(dir, { recursive: true, force: true })
	}

	const titles = []
	const skipped = []
	const copied = new Map() // template folder -> its subfolder in the category
	const usedSubs = new Set()
	const items = [...rundown.items].filter((i) => !i.removed).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
	for (const item of items) {
		const name = item.name || item.itemId
		let manifest = null
		let graphicDir = null
		if (item.graphic) {
			try {
				const parts = splitGraphicRef(item.graphic.ref)
				graphicDir = resolveConfiguredRef(config, parts.ref, ctx)
				;({ manifest } = await readManifest(graphicDir, parts.manifestFile))
			} catch (e) {
				skipped.push({ itemId: item.itemId, name, why: `The graphic could not be read: ${e.message}` })
				continue
			}
		}
		const why = itemProblem(item, manifest, { format, extraFormats: item.graphic ? configuredFormats(config, item.graphic.ref) : [] })
		if (why) {
			skipped.push({ itemId: item.itemId, name, why })
			continue
		}
		// Resolve plays titles non-realtime (goToTime per frame); a realtime-only graphic (the SPX
		// template pack: its load() refuses anything else) shows nothing there.
		if (manifest.supportsNonRealTime !== true) {
			skipped.push({ itemId: item.itemId, name, why: REALTIME_ONLY })
			continue
		}
		// Each template folder gets a subfolder of its own (graphics made one per folder all have a
		// "graphic.mjs"); the item manifests sit at the category's top level and point into it.
		const key = path.resolve(graphicDir)
		if (!copied.has(key)) {
			const base = safeName(path.basename(graphicDir), 40)
			let sub = base
			for (let n = 2; usedSubs.has(sub.toLowerCase()); n++) sub = `${base} ${n}`
			usedSubs.add(sub.toLowerCase())
			await fs.mkdir(path.join(dir, sub), { recursive: true })
			await copyTemplate(graphicDir, path.join(dir, sub))
			copied.set(key, sub)
		}
		const m = itemManifest(manifest, item, rundown, { seconds })
		m.main = `${copied.get(key)}/${String(manifest.main).replace(/^\.?\//, '')}`
		const file = `${safeName(m.name)}.ograf.json`
		await fs.writeFile(path.join(dir, file), JSON.stringify(m, null, 4))
		titles.push({ itemId: item.itemId, name: m.name, file, notes: itemNotes(item, manifest) })
	}

	if (titles.length) {
		await fs.writeFile(path.join(dir, MARKER), JSON.stringify({ rundownId: rundown.id, title: rundown.title, format: format ?? null, seconds, exportedAt: now.toISOString(), titles: titles.map((t) => t.file) }, null, 2))
	}
	return { category, dir: titles.length ? dir : null, titles, skipped }
}
