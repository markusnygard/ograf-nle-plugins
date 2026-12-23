// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Imported rundowns, kept in the jobs folder (on NEXIS when it's reachable, so every editor sees
// them):
//   <jobs root>/rundowns/<id>/rundown.json
//   <jobs root>/rundowns/<id>/templates/...   templates the libraries didn't have (from the pack)
//
// rundown.json: { id, title, source: { kind: 'spx', file, project, rundown, updated, author,
//   importedAt }, items: [{ itemId, index, name, nickname, description, template, graphic: { ref,
//   name } | null, steps, data, fields, warnings, used: [{ jobsRef, jobId, at }], changed,
//   removed }] }

import fs from 'node:fs/promises'
import path from 'node:path'
import { readSpxPack, matchLibraryGraphic, extractSpxTemplate, coerceToSchema } from './spxpack.js'
import { readManifest, splitGraphicRef } from './manifest.js'
import { writeFileAtomic, stableStringify, ensureRealDir } from './util.js'

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/

/** "ograf_templatepack" + "01" -> "spx-ograf_templatepack-01" */
export function rundownId(project, rundown) {
	const slug = (s) =>
		String(s)
			.normalize('NFKD')
			.replace(/[̀-ͯ]/g, '')
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 36) || 'x'
	return `spx-${slug(project)}-${slug(rundown)}`
}

export class RundownStore {
	/** root: a jobs folder (resolved). */
	constructor(root) {
		this.root = root
	}

	dir(id) {
		if (!ID_RE.test(id)) throw Object.assign(new Error(`Bad rundown id: ${id}`), { status: 400 })
		return path.join(this.root, 'rundowns', id)
	}

	async read(id) {
		return JSON.parse(await fs.readFile(path.join(this.dir(id), 'rundown.json'), 'utf8'))
	}

	async save(rundown) {
		await fs.mkdir(this.dir(rundown.id), { recursive: true })
		await writeFileAtomic(path.join(this.dir(rundown.id), 'rundown.json'), JSON.stringify(rundown, null, 2))
	}

	/** Summaries, newest import first. */
	async list() {
		let names = []
		try {
			names = await fs.readdir(path.join(this.root, 'rundowns'))
		} catch {
			return []
		}
		const out = []
		for (const id of names) {
			if (!ID_RE.test(id)) continue
			try {
				out.push(summary(await this.read(id)))
			} catch {}
		}
		return out.sort((a, b) => String(b.importedAt).localeCompare(String(a.importedAt)))
	}

	/**
	 * Remove an imported rundown, for everyone using this jobs folder. Graphics made from it keep
	 * working: jobs refer to their graphic, not to the rundown. The exception is templates that came
	 * with the pack (graphic.from 'pack'), which live under the rundown's folder: if an item using
	 * one was made into a graphic, its `templates/` folder stays and only the rundown is removed.
	 * Returns { keptTemplates }.
	 */
	async remove(id) {
		const r = await this.read(id).catch((e) => {
			if (e.code === 'ENOENT') throw Object.assign(new Error(`No rundown ${id}`), { status: 404 })
			throw e
		})
		const keptTemplates = r.items.some((i) => i.graphic?.from === 'pack' && i.used?.length)
		if (keptTemplates) await fs.rm(path.join(this.dir(id), 'rundown.json'), { force: true })
		else await fs.rm(this.dir(id), { recursive: true, force: true })
		return { keptTemplates }
	}

	/** Note that an item was made into a job (the editor shows it as used). */
	async markUsed(id, itemId, { jobsRef, jobId }) {
		const r = await this.read(id)
		const item = r.items.find((i) => i.itemId === itemId)
		if (!item) throw Object.assign(new Error(`No item ${itemId} in rundown ${id}`), { status: 404 })
		item.used = [...(item.used || []).filter((u) => u.jobId !== jobId), { jobsRef, jobId, at: new Date().toISOString() }]
		item.changed = false
		await this.save(r)
		return item
	}
}

export function summary(r) {
	return {
		id: r.id,
		title: r.title,
		importedAt: r.source?.importedAt ?? null,
		items: r.items.filter((i) => !i.removed).length,
		used: r.items.filter((i) => !i.removed && i.used?.length).length,
		missing: r.items.filter((i) => !i.removed && !i.graphic).length,
	}
}

/**
 * Re-import: the new rundown, keeping what editors did with the old one. Items are matched by
 * SPX's item id; an item already used whose graphic or texts changed is marked `changed`. Items gone
 * from SPX are dropped, unless used (then kept, marked `removed`).
 */
export function mergeRundown(old, fresh) {
	if (!old) return fresh
	const before = new Map(old.items.map((i) => [i.itemId, i]))
	const items = fresh.items.map((i) => {
		const o = before.get(i.itemId)
		before.delete(i.itemId)
		if (!o?.used?.length) return i
		const same = stableStringify(o.data) === stableStringify(i.data) && o.graphic?.ref === i.graphic?.ref
		return { ...i, used: o.used, changed: !same || !!o.changed }
	})
	for (const o of before.values()) if (o.used?.length) items.push({ ...o, removed: true })
	return { ...fresh, items }
}

/**
 * Import every rundown of an .spxpack into a jobs folder.
 * graphics: the libraries' graphics ([{ ref, id, version, name, dir, problems }], from the
 * renderer's library scan). jobsRef/root: where to store (see chooseJobsRoot).
 * Returns [{ id, title, items, missing, warnings, created }].
 */
export async function importSpxPack({ file, buffer, graphics, jobsRef, root, now = new Date() }) {
	const pack = await readSpxPack(buffer ?? file)
	const store = new RundownStore(root)
	const results = []
	for (const rd of pack.rundowns) {
		const id = rundownId(rd.project, rd.rundown)
		store.dir(id) // checks the id
		await ensureRealDir(root, 'rundowns', id)
		const old = await store.read(id).catch(() => null)
		const items = []
		for (const item of rd.items) {
			let graphic = null
			let manifest = null
			const match = matchLibraryGraphic(item, graphics)
			if (match) {
				graphic = { ref: match.ref, name: match.name, from: 'library' }
				const g = graphics.find((x) => x.ref === match.ref)
				if (g?.dir) manifest = await readManifest(g.dir, splitGraphicRef(match.ref).manifestFile).then((m) => m.manifest).catch(() => null)
				if (!match.exactVersion) item.warnings.push(`The library has another version of ${item.template.id} than SPX used (${item.template.version}).`)
			} else if (item.template.relpath) {
				try {
					const t = await extractSpxTemplate(pack.zip, item.template.relpath, await ensureRealDir(root, 'rundowns', id, 'templates'))
					manifest = (await readManifest(t.dir, t.manifestFile)).manifest
					const rel = path.relative(root, t.dir).split(path.sep).join('/')
					graphic = { ref: `${refBase(jobsRef, root)}${rel}#${t.manifestFile}`, name: manifest.name || manifest.id, from: 'pack' }
				} catch (e) {
					item.warnings.push(`No graphic: ${item.template.id || item.template.relpath} is in no library, and the pack doesn't have it (${e.message}).`)
				}
			}
			const { nameFromTemplate, ...rest } = item
			items.push({
				...rest,
				name: nameFromTemplate && graphic?.name ? graphic.name : item.name,
				data: manifest ? coerceToSchema(item.data, manifest) : item.data,
				graphic,
				used: [],
				changed: false,
			})
		}
		const rundown = mergeRundown(old, {
			id,
			title: `${rd.project} / ${rd.rundown}`,
			source: {
				kind: 'spx',
				file: file ? path.basename(file) : null,
				project: rd.project,
				rundown: rd.rundown,
				updated: rd.updated,
				author: pack.metadata.author ?? null,
				importedAt: now.toISOString(),
			},
			items,
		})
		await store.save(rundown)
		results.push({ ...summary(rundown), jobsRef, created: !old, warnings: rundown.items.flatMap((i) => i.warnings.map((w) => `${i.name}: ${w}`)) })
	}
	return results
}

/**
 * How a graphic under the jobs root is referred to: "alias:rundowns/..." for an alias jobs root
 * (valid on every machine), else the absolute folder.
 */
function refBase(jobsRef, root) {
	if (/^[A-Za-z][\w-]+$/.test(jobsRef)) return `${jobsRef}:`
	if (/^[A-Za-z][\w-]+:/.test(jobsRef) && !/^[A-Za-z]:[\\/]/.test(jobsRef)) return `${jobsRef.replace(/\/+$/, '')}/`
	return root.split(path.sep).join('/').replace(/\/?$/, '/')
}
