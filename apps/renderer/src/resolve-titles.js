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
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readManifest, splitGraphicRef, resolveConfiguredRef, graphicSupportsFormat, configuredFormats, getFormat } from '@ograf-nle/core'
import { jobsRootsOf } from './cleanup.js'

export const MARKER = '.ograf-spx.json'
export const DEFAULT_SECONDS = 20
// What one export may copy, all templates together. SPX templates are a few MB; a rundown file
// that someone else changed could point at a whole jobs folder (security-test.md R2).
export const COPY_LIMITS = { bytes: 500 * 1024 * 1024, files: 10000 }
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

/**
 * Copy a template folder's files, except its manifests (each would be a title of its own), dotfiles
 * and links: a link would be recreated in Resolve's titles pointing anywhere (security-test.md R5).
 * budget ({ bytes, files }, shared by the whole export) is used up as files are copied; past it the
 * copy stops with an error.
 */
async function copyTemplate(fromDir, toDir, budget) {
	await fs.cp(fromDir, toDir, {
		recursive: true,
		force: true,
		filter: (src) => {
			if (path.resolve(src) === path.resolve(fromDir)) return true
			const name = path.basename(src)
			if (name.startsWith('.') || name.toLowerCase().endsWith('.ograf.json')) return false
			const st = fsSync.lstatSync(src)
			if (st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) return false
			if (st.isFile()) {
				budget.bytes -= st.size
				budget.files -= 1
				if (budget.bytes < 0 || budget.files < 0) throw new Error(`The templates are larger than ${COPY_LIMITS.bytes / 1024 / 1024} MB or ${COPY_LIMITS.files} files`)
			}
			return true
		},
	})
}

const realOrSelf = (p) => {
	try {
		return fsSync.realpathSync(p)
	} catch {
		return path.resolve(p)
	}
}
const isInside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)

/**
 * Why a graphic folder must not be copied, or null. In a jobs folder, only this rundown's own
 * templates (rundowns/<id>/templates, written by the SPX import) are graphics; anything else there
 * is jobs and frames, which a changed rundown.json could point at (security-test.md R2).
 */
function jobsFolderProblem(graphicDir, jobsRoots, rundownId) {
	const real = realOrSelf(graphicDir)
	// The id is read from rundown.json, which others may write: the same rule as RundownStore.dir.
	const okId = /^[a-z0-9][a-z0-9._-]{0,80}$/.test(String(rundownId ?? ''))
	for (const root of jobsRoots) {
		const realRoot = realOrSelf(root)
		if (!isInside(real, realRoot)) continue
		if (!okId || !isInside(real, path.join(realRoot, 'rundowns', rundownId, 'templates')))
			return 'The graphic is in a jobs folder but not among this rundown\'s templates.'
	}
	return null
}

/**
 * Write a rundown's titles. Returns { category, dir, titles: [{ itemId, name, file, notes }],
 * skipped: [{ itemId, name, why }] }. A category folder that this export didn't make is never
 * touched; one it made is replaced, so a re-import updates the titles.
 * rundownRoot: the jobs folder the rundown was read from (RundownStore.root).
 */
export async function exportResolveTitles({ config, rundown, rundownRoot, format, seconds = DEFAULT_SECONDS, titlesDir = resolveTitlesDir(), ctx = {}, now = new Date(), limits = COPY_LIMITS }) {
	const jobsRoots = [...new Set([...jobsRootsOf(config).map((r) => r.root), ...(rundownRoot ? [path.resolve(rundownRoot)] : [])])]
	const budget = { ...limits }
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
				const problem = jobsFolderProblem(graphicDir, jobsRoots, rundown.id)
				if (problem) throw new Error(problem)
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
			try {
				await copyTemplate(graphicDir, path.join(dir, sub), budget)
			} catch (e) {
				await fs.rm(path.join(dir, sub), { recursive: true, force: true })
				skipped.push({ itemId: item.itemId, name, why: `The graphic could not be copied: ${e.message}` })
				continue
			}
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
