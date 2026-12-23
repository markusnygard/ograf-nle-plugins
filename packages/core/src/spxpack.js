// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// SPX rundowns from an .spxpack export (SPX Pack): a zip with
//   metadata.json                               author, date, instructions
//   DATAROOT/<project>/profile.json             project settings
//   DATAROOT/<project>/data/<rundown>.json      the rundown: templates[] = the items, in order
//   ASSETS/templates/<relpath>                  the OGraf templates the items use
// The pack is the only source we use: a rundown on a cloud SPX can be exported but not read.

import fs from 'node:fs/promises'
import path from 'node:path'
import { readZip } from './zip.js'
import { ensureRealDir } from './util.js'

const RUNDOWN_RE = /^DATAROOT\/([^/]+)\/data\/([^/]+)\.json$/
/** SPX field types that are notes for the operator, not graphic data. */
const NOTE_TYPES = new Set(['instruction', 'caption', 'divider', 'spacer'])
/** SPX's "nickname" field: the item's name in the rundown, not shown in the graphic. */
const NICKNAME_FIELD = 'comment'
const PLACEHOLDER_RE = /^\s*\[.*\]\s*$/ // "[ Item nickname ]"

/** Open an .spxpack (path or Buffer). Returns { metadata, rundowns, zip }. */
export async function readSpxPack(fileOrBuffer) {
	const buf = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : await fs.readFile(fileOrBuffer)
	let zip
	try {
		zip = readZip(buf)
	} catch (e) {
		throw new Error(`Not an SPX pack: ${e.message}`)
	}
	const metadata = zip.has('metadata.json') ? parseJson(zip.readText('metadata.json'), 'metadata.json') : {}
	const rundowns = []
	for (const name of zip.names.sort()) {
		const m = RUNDOWN_RE.exec(name)
		if (!m) continue
		const json = parseJson(zip.readText(name), name)
		if (!Array.isArray(json.templates)) continue
		rundowns.push({
			project: json.project || m[1],
			rundown: json.rundown || m[2],
			projectFormat: json.projectFormat || null,
			updated: json.updated || null,
			items: parseSpxRundown(json, { hasAsset: (p) => zip.has(`ASSETS${p.startsWith('/') ? '' : '/'}${p}`) }),
		})
	}
	if (!rundowns.length) throw new Error('The SPX pack has no rundowns (DATAROOT/<project>/data/*.json)')
	return { metadata, rundowns, zip }
}

/**
 * The items of an SPX rundown file. hasAsset(path): whether a file from SPX's ASSETS folder is in
 * the pack (for warnings).
 */
export function parseSpxRundown(json, { hasAsset = () => false } = {}) {
	return (json.templates || []).map((t, index) => {
		const fields = (t.DataFields || []).map((f) => ({ id: String(f.field ?? ''), title: f.title || f.field || '', ftype: f.ftype || 'textfield', value: f.value ?? '' }))
		const nick = String(fields.find((f) => f.id === NICKNAME_FIELD)?.value ?? '').trim()
		const nickname = nick && !PLACEHOLDER_RE.test(nick) ? nick : ''
		const data = {}
		for (const f of fields) if (f.id && f.id !== NICKNAME_FIELD && !NOTE_TYPES.has(f.ftype)) data[f.id] = f.value
		if (nickname) data[NICKNAME_FIELD] = nickname // names the job (see dataText); the graphic doesn't show it
		const firstText = fields.find((f) => f.id !== NICKNAME_FIELD && /^text(field|area)$/.test(f.ftype) && isNameLike(f.value))
		const relpath = t.relpath || (t.ografProps?.graphicPath ? t.ografProps.graphicPath.replace(/\.m?js$/i, '.ograf.json') : null)
		const id = t.ografProps?.id || null
		return {
			itemId: String(t.itemID ?? index),
			index,
			name: nickname || (firstText ? oneLine(firstText.value) : '') || id || `Item ${index + 1}`,
			nameFromTemplate: !nickname && !firstText, // the import puts the graphic's name here
			nickname,
			description: t.description || '',
			template: { id, version: t.ografProps?.version != null ? String(t.ografProps.version) : null, relpath },
			steps: Number(t.steps) > 0 ? Number(t.steps) : 1,
			data,
			fields: fields.filter((f) => f.id !== NICKNAME_FIELD && !NOTE_TYPES.has(f.ftype)).map(({ id, title, ftype }) => ({ id, title, ftype })),
			warnings: warningsFor(fields, hasAsset),
		}
	})
}

function warningsFor(fields, hasAsset) {
	const out = []
	for (const f of fields) {
		const v = String(f.value ?? '').trim()
		if (/^https?:\/\//i.test(v)) out.push(`"${f.title}" loads ${v} from the internet; it may need SPX's own server and may not render here.`)
		else if (f.ftype === 'filelist' && v.startsWith('/') && !hasAsset(v)) out.push(`"${f.title}" uses ${v} from SPX's ASSETS folder, which isn't in the pack.`)
	}
	return out
}

/**
 * The library graphic for an item: same OGraf id, preferably the same version and renderable.
 * graphics: [{ ref, id, version, name, problems }]. Returns { ref, name, exactVersion } or null.
 */
export function matchLibraryGraphic(item, graphics) {
	const id = item.template?.id
	if (!id) return null
	const same = graphics.filter((g) => g.id === id)
	if (!same.length) return null
	const score = (g) => (String(g.version ?? '') === String(item.template.version ?? '') ? 2 : 0) + (g.problems?.length ? 0 : 1)
	const best = same.reduce((a, b) => (score(b) > score(a) ? b : a))
	return { ref: best.ref, name: best.name, exactVersion: String(best.version ?? '') === String(item.template.version ?? '') }
}

/**
 * Copy the folder of an item's template from the pack to destRoot (keeping SPX's folder layout,
 * so a template pack's shared resources come along). Links below destRoot are refused. Returns
 * { dir, manifestFile }.
 */
export async function extractSpxTemplate(zip, relpath, destRoot) {
	const rel = String(relpath || '').replace(/^\/+/, '')
	if (!rel || rel.split('/').some((s) => s === '..' || s === '')) throw new Error(`Bad template path in the rundown: ${relpath}`)
	const manifestFile = path.posix.basename(rel)
	const folder = path.posix.dirname(rel)
	const prefix = `ASSETS/templates/${folder === '.' ? '' : folder + '/'}`
	if (!zip.has(prefix + manifestFile)) throw new Error(`Template ${relpath} isn't in the pack`)
	const dir = await ensureRealDir(destRoot, ...folder.split('/').filter((s) => s !== '.'))
	for (const name of zip.names) {
		if (!name.startsWith(prefix) || name.endsWith('/')) continue
		const sub = name.slice(prefix.length)
		if (sub.split('/').some((s) => s === '..')) continue
		const parts = sub.split('/').filter((s) => s && s !== '.')
		const file = parts.pop()
		const out = path.join(await ensureRealDir(dir, ...parts), file)
		if ((await fs.lstat(out).catch(() => null))?.isSymbolicLink()) throw new Error(`${out} is a link`)
		await fs.writeFile(out, zip.read(name))
	}
	return { dir, manifestFile }
}

/**
 * SPX keeps every value as text. Convert to what the graphic's schema declares (number, integer,
 * boolean), so a graphic gets the same data as from SPX's OGraf player.
 */
export function coerceToSchema(data, manifest) {
	const props = manifest?.schema?.properties ?? {}
	const out = {}
	for (const [k, v] of Object.entries(data)) {
		const type = props[k]?.type
		if ((type === 'number' || type === 'integer') && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) out[k] = Number(v)
		else if (type === 'boolean' && typeof v === 'string') out[k] = v === 'true' || v === '1'
		else out[k] = v
	}
	return out
}

/**
 * The text that names a job's content, for labels like "Name Right Graphic — Anna Smith": an SPX
 * nickname if it is set, else the first string field that can name something. Skipped: SPX notes and
 * file pickers (from the schema's v_spx.ftype), placeholders like "[ Item nickname ]", addresses and
 * paths. manifest is optional (without it only the values are checked). Returns '' when nothing fits.
 */
export function dataText(data, manifest) {
	if (!data || typeof data !== 'object') return ''
	const props = manifest?.schema?.properties || {}
	const usable = (key) => {
		const v = data[key]
		if (typeof v !== 'string' || !isNameLike(v) || PLACEHOLDER_RE.test(v)) return false
		const ftype = props[key]?.v_spx?.ftype
		return !ftype || !(NOTE_TYPES.has(ftype) || ftype === 'filelist')
	}
	if (usable(NICKNAME_FIELD)) return oneLine(data[NICKNAME_FIELD])
	// Schema order first (the form's order), then any other keys.
	const keys = [...new Set([...Object.keys(props), ...Object.keys(data)])]
	const key = keys.find((k) => k !== NICKNAME_FIELD && usable(k))
	return key ? oneLine(data[key]) : ''
}

/** Text that can name an item: not empty, not a web address or a file path. */
function isNameLike(v) {
	const s = String(v ?? '').trim()
	return !!s && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^(\.{0,2}\/|[A-Za-z]:\\)/.test(s)
}

function oneLine(s) {
	return String(s).replace(/\s+/g, ' ').trim().slice(0, 80)
}

function parseJson(text, name) {
	try {
		return JSON.parse(text)
	} catch (e) {
		throw new Error(`${name} in the SPX pack is not valid JSON: ${e.message}`)
	}
}
