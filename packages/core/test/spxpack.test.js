// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeZip } from './make-zip.js'
import { readZip, readSpxPack, matchLibraryGraphic, coerceToSchema, importSpxPack, RundownStore, rundownId, mergeRundown, dataText } from '../src/index.js'

const field = (field, value, ftype = 'textfield', title = field) => ({ field, ftype, value, title })

const NAME_MANIFEST = {
	name: 'Name Left Graphic',
	id: 'name-left-graphic',
	version: '1',
	main: 'NAME_LEFT.mjs',
	supportsRealTime: true,
	schema: { type: 'object', properties: { f0: { type: 'string' }, f1: { type: 'string' } } },
}
const TICKER_MANIFEST = {
	name: 'Ticker',
	id: 'ticker-graphic',
	version: '2',
	main: 'TICKER.mjs',
	supportsRealTime: true,
	schema: { type: 'object', properties: { f0: { type: 'string' }, f2: { type: 'number' }, f3: { type: 'boolean' } } },
}

function rundownJson(items) {
	return JSON.stringify({ projectFormat: 'OGRAF', project: 'Uutiset 18', rundown: '01', updated: '2026-11-16T10:00:00Z', templates: items })
}

function nameItem(itemID, nick, f0, f1 = 'Reporter') {
	return {
		itemID,
		steps: 1,
		out: 'manual',
		DataFields: [field('comment', nick), field('instruction', 'Leave empty for another style', 'instruction'), field('f0', f0), field('f1', f1)],
		ografProps: { id: 'name-left-graphic', version: '1' },
		relpath: '/softpix/pack/NAME_LEFT.ograf.json',
	}
}

const tickerItem = {
	itemID: '300',
	steps: 2,
	DataFields: [
		field('comment', '[ Item nickname ]'),
		field('f0', ''),
		field('f1', '/excel/news.xlsx', 'filelist', 'Excel'),
		field('f2', '10', 'number'),
		field('f3', 'true', 'checkbox'),
		field('f4', 'https://example.com/rss.xml', 'textfield', 'Feed'),
	],
	ografProps: { id: 'ticker-graphic', version: '2' },
	relpath: '/softpix/pack/TICKER.ograf.json',
}

function makePack(items = [nameItem('100', 'Haastattelu', 'Matti Meikäläinen'), nameItem('200', '[ Item nickname ]', 'Maija Mallikas'), tickerItem]) {
	return makeZip({
		'metadata.json': JSON.stringify({ author: 'tester' }),
		'DATAROOT/Uutiset 18/profile.json': '{}',
		'DATAROOT/Uutiset 18/data/01.json': rundownJson(items),
		'ASSETS/templates/softpix/pack/NAME_LEFT.ograf.json': JSON.stringify(NAME_MANIFEST),
		'ASSETS/templates/softpix/pack/NAME_LEFT.mjs': 'export default class {}',
		'ASSETS/templates/softpix/pack/TICKER.ograf.json': JSON.stringify(TICKER_MANIFEST),
		'ASSETS/templates/softpix/pack/TICKER.mjs': 'export default class {}',
		'ASSETS/templates/softpix/pack/resources/theme.css.stored': 'body{}',
	})
}

test('zip: stored and deflated entries, UTF-8 names', () => {
	const zip = readZip(makeZip({ 'a/ä.txt': 'hello', 'b.stored': 'plain' }))
	assert.deepEqual(zip.names.sort(), ['a/ä.txt', 'b.stored'])
	assert.equal(zip.readText('a/ä.txt'), 'hello')
	assert.equal(zip.readText('b.stored'), 'plain')
	assert.throws(() => zip.read('nope'), /Not in the zip/)
	assert.throws(() => readZip(Buffer.from('not a zip at all, just some text here')), /Not a zip/)
})

test('spxpack: items in rundown order, with names, data and warnings', async () => {
	const pack = await readSpxPack(makePack())
	assert.equal(pack.metadata.author, 'tester')
	assert.equal(pack.rundowns.length, 1)
	const { project, rundown, items } = pack.rundowns[0]
	assert.equal(project, 'Uutiset 18')
	assert.equal(rundown, '01')
	assert.deepEqual(
		items.map((i) => [i.itemId, i.name]),
		[
			['100', 'Haastattelu'], // the SPX nickname
			['200', 'Maija Mallikas'], // placeholder nickname: the first text
			['300', 'ticker-graphic'], // no text (a URL or a path isn't a name): the template id, until the import has the graphic's name
		]
	)
	// The instruction isn't data; a real nickname is kept (it names the job), a placeholder isn't.
	assert.deepEqual(items[0].data, { f0: 'Matti Meikäläinen', f1: 'Reporter', comment: 'Haastattelu' })
	assert.deepEqual(items[1].data, { f0: 'Maija Mallikas', f1: 'Reporter' })
	assert.deepEqual(items[0].template, { id: 'name-left-graphic', version: '1', relpath: '/softpix/pack/NAME_LEFT.ograf.json' })
	assert.equal(items[2].steps, 2)
	assert.equal(items[2].warnings.length, 2)
	assert.match(items[2].warnings[0], /\/excel\/news\.xlsx.*isn't in the pack/)
	assert.match(items[2].warnings[1], /example\.com/)
	await assert.rejects(readSpxPack(makeZip({ 'metadata.json': '{}' })), /no rundowns/)
	await assert.rejects(readSpxPack(Buffer.from('x'.repeat(40))), /Not an SPX pack/)
})

test('dataText: the nickname, else the first text that names something', () => {
	// An SPX graphic's schema, with the editor's defaults filled in.
	const manifest = {
		schema: {
			properties: {
				comment: { type: 'string', default: '[ Item nickname ]' },
				instruction: { type: 'string', v_spx: { ftype: 'instruction' } },
				f0: { type: 'string' },
				f99: { type: 'string', v_spx: { ftype: 'filelist' } },
			},
		},
	}
	const data = { comment: '[ Item nickname ]', instruction: 'This is an example', f0: '  John\nBrand ', f99: 'Default' }
	assert.equal(dataText(data, manifest), 'John Brand')
	assert.equal(dataText({ ...data, comment: 'Interview' }, manifest), 'Interview')
	assert.equal(dataText({ f99: 'Default', instruction: 'Note' }, manifest), '')
	assert.equal(dataText({ a: 'https://x.y/z', b: './theme.css', c: 'Anna' }), 'Anna') // no manifest: values only
	assert.equal(dataText(null), '')
})

test('spxpack: library match by id, preferring the same version and renderable', () => {
	const item = { template: { id: 'name-left-graphic', version: '1' } }
	const graphics = [
		{ ref: 'lib:old', id: 'name-left-graphic', version: '0', name: 'Old', problems: [] },
		{ ref: 'lib:broken', id: 'name-left-graphic', version: '1', name: 'Broken', problems: ['x'] },
		{ ref: 'lib:good', id: 'name-left-graphic', version: '1', name: 'Good', problems: [] },
		{ ref: 'lib:other', id: 'other', version: '1', name: 'Other', problems: [] },
	]
	assert.deepEqual(matchLibraryGraphic(item, graphics), { ref: 'lib:good', name: 'Good', exactVersion: true })
	assert.equal(matchLibraryGraphic(item, graphics.slice(0, 1)).exactVersion, false)
	assert.equal(matchLibraryGraphic({ template: { id: 'nope' } }, graphics), null)
})

test('spxpack: values converted to the schema types', () => {
	assert.deepEqual(coerceToSchema({ f0: 'x', f2: '10', f3: 'true', f9: '5' }, TICKER_MANIFEST), { f0: 'x', f2: 10, f3: true, f9: '5' })
	assert.deepEqual(coerceToSchema({ f2: 'abc' }, TICKER_MANIFEST), { f2: 'abc' })
})

test('rundowns: import (library and pack templates), re-import keeps what editors used', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-rd-'))
	const libDir = path.join(root, 'lib', 'names')
	await fs.mkdir(libDir, { recursive: true })
	await fs.writeFile(path.join(libDir, 'NAME_LEFT.ograf.json'), JSON.stringify(NAME_MANIFEST))
	const graphics = [{ ref: 'library:names', dir: libDir, id: 'name-left-graphic', version: '1', name: 'Name Left Graphic', problems: [] }]
	const jobsRoot = path.join(root, 'jobs')

	const [res] = await importSpxPack({ buffer: makePack(), file: 'C:/x/show.spxpack', graphics, jobsRef: 'nexis', root: jobsRoot })
	assert.equal(res.id, rundownId('Uutiset 18', '01'))
	assert.equal(res.id, 'spx-uutiset-18-01')
	assert.equal(res.created, true)
	assert.equal(res.items, 3)
	assert.equal(res.missing, 0)
	const store = new RundownStore(jobsRoot)
	let r = await store.read(res.id)
	assert.equal(r.source.file, 'show.spxpack')
	assert.equal(r.items[0].graphic.ref, 'library:names')
	// The ticker isn't in the library: its template comes from the pack, under the rundown, by alias.
	assert.equal(r.items[2].graphic.ref, `nexis:rundowns/${res.id}/templates/softpix/pack#TICKER.ograf.json`)
	assert.equal(r.items[2].graphic.from, 'pack')
	assert.equal(r.items[2].name, 'Ticker') // the graphic's name
	assert.equal(r.items[2].nameFromTemplate, undefined)
	const extracted = path.join(jobsRoot, 'rundowns', res.id, 'templates', 'softpix', 'pack')
	assert.equal(await fs.readFile(path.join(extracted, 'resources', 'theme.css.stored'), 'utf8'), 'body{}')
	assert.deepEqual(r.items[2].data, { f0: '', f1: '/excel/news.xlsx', f2: 10, f3: true, f4: 'https://example.com/rss.xml' })
	assert.deepEqual(await store.list().then((l) => l.map((s) => [s.id, s.items, s.used])), [[res.id, 3, 0]])

	// An editor uses items 100 and 200; SPX then changes 100, removes 200 and adds 400.
	await store.markUsed(res.id, '100', { jobsRef: 'nexis', jobId: '01JOB000000000000000000001' })
	await store.markUsed(res.id, '200', { jobsRef: 'nexis', jobId: '01JOB000000000000000000002' })
	const next = makePack([nameItem('100', 'Haastattelu', 'Matti Meikäläinen', 'Toimittaja'), tickerItem, nameItem('400', '', 'Uusi Nimi')])
	const [again] = await importSpxPack({ buffer: next, graphics, jobsRef: 'nexis', root: jobsRoot })
	assert.equal(again.created, false)
	r = await store.read(res.id)
	const byId = Object.fromEntries(r.items.map((i) => [i.itemId, i]))
	assert.equal(byId['100'].changed, true)
	assert.equal(byId['100'].used.length, 1)
	assert.equal(byId['100'].data.f1, 'Toimittaja')
	assert.equal(byId['200'].removed, true)
	assert.equal(byId['300'].changed, false)
	assert.equal(byId['400'].name, 'Uusi Nimi')
	assert.equal(again.items, 3) // removed items don't count
	await assert.rejects(store.markUsed(res.id, 'nope', { jobsRef: 'nexis', jobId: 'x' }), /No item/)
	assert.throws(() => store.dir('../evil'), /Bad rundown id/)
})

test('rundowns: remove deletes the rundown; templates from the pack stay while graphics use them', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-rd-rm-'))
	const libDir = path.join(root, 'lib', 'names')
	await fs.mkdir(libDir, { recursive: true })
	await fs.writeFile(path.join(libDir, 'NAME_LEFT.ograf.json'), JSON.stringify(NAME_MANIFEST))
	const graphics = [{ ref: 'library:names', dir: libDir, id: 'name-left-graphic', version: '1', name: 'Name Left Graphic', problems: [] }]
	const jobsRoot = path.join(root, 'jobs')
	const store = new RundownStore(jobsRoot)
	const dir = (id) => path.join(jobsRoot, 'rundowns', id)
	const exists = (p) => fs.stat(p).then(() => true, () => false)

	// Nothing made from it: the whole folder goes, templates and all.
	const [a] = await importSpxPack({ buffer: makePack(), graphics, jobsRef: 'nexis', root: jobsRoot })
	assert.equal(await exists(path.join(dir(a.id), 'templates')), true)
	assert.deepEqual(await store.remove(a.id), { keptTemplates: false })
	assert.equal(await exists(dir(a.id)), false)
	assert.deepEqual(await store.list(), [])

	// A library item was used: still nothing under the rundown is needed.
	const [b] = await importSpxPack({ buffer: makePack(), graphics, jobsRef: 'nexis', root: jobsRoot })
	await store.markUsed(b.id, '100', { jobsRef: 'nexis', jobId: '01JOB000000000000000000001' })
	assert.deepEqual(await store.remove(b.id), { keptTemplates: false })
	assert.equal(await exists(dir(b.id)), false)

	// The ticker (a template from the pack) was used: its graphic needs templates/, so that stays.
	const [c] = await importSpxPack({ buffer: makePack(), graphics, jobsRef: 'nexis', root: jobsRoot })
	await store.markUsed(c.id, '300', { jobsRef: 'nexis', jobId: '01JOB000000000000000000003' })
	assert.deepEqual(await store.remove(c.id), { keptTemplates: true })
	assert.equal(await exists(path.join(dir(c.id), 'rundown.json')), false)
	assert.equal(await exists(path.join(dir(c.id), 'templates', 'softpix', 'pack', 'TICKER.ograf.json')), true)
	assert.deepEqual(await store.list(), [])

	// Importing it again brings it back next to the kept templates.
	const [d] = await importSpxPack({ buffer: makePack(), graphics, jobsRef: 'nexis', root: jobsRoot })
	assert.equal(d.created, true)
	assert.deepEqual((await store.list()).map((s) => s.id), [c.id])

	await assert.rejects(store.remove('spx-nothing-here'), (e) => e.status === 404)
	assert.throws(() => store.dir('../evil'), /Bad rundown id/)
})

test('rundowns: merge without earlier use is a plain replace', () => {
	const fresh = { id: 'a', items: [{ itemId: '1', data: { f0: 'b' }, used: [] }] }
	assert.equal(mergeRundown(null, fresh), fresh)
	assert.deepEqual(mergeRundown({ id: 'a', items: [{ itemId: '1', data: { f0: 'a' }, used: [] }] }, fresh), fresh)
})

test('readZip: a zip bomb (an entry larger than it says) is refused, a normal entry reads', () => {
	const zip = makeZip({ 'ok.txt': 'hello', 'bomb.bin': Buffer.alloc(10 * 1024 * 1024) })
	// Make "bomb.bin" claim 1000 bytes in the central directory: it unpacks to 10 MB.
	const cd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
	zip.writeUInt32LE(1000, cd + 24)
	const z = readZip(zip)
	assert.equal(z.readText('ok.txt'), 'hello')
	assert.throws(() => z.read('bomb.bin'), /larger than it says/)
})

// security-test.md section 7: links planted in a shared jobs folder don't lead the import elsewhere.
test('security: the import does not write through planted links', async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-spx-links-'))
	try {
		const buffer = makeZip({
			'DATAROOT/Uutiset 18/data/01.json': rundownJson([{ ...nameItem('1', 'Anna', 'Anna'), relpath: '/Pack/NAME_LEFT.ograf.json' }]),
			'ASSETS/templates/Pack/NAME_LEFT.ograf.json': JSON.stringify(NAME_MANIFEST),
			'ASSETS/templates/Pack/lib/x.js': 'x',
		})
		const id = rundownId('Uutiset 18', '01')
		const run = async (n, parent, link) => {
			const root = path.join(dir, `jobs${n}`)
			const victim = path.join(dir, `victim${n}`)
			await fs.mkdir(victim)
			await fs.mkdir(path.join(root, parent), { recursive: true })
			await fs.symlink(victim, path.join(root, parent, link), 'junction')
			const r = await importSpxPack({ buffer, graphics: [], jobsRef: 'jobs', root }).catch((e) => e)
			assert.deepEqual(await fs.readdir(victim), [], `${parent}/${link}`)
			return r
		}
		assert.match((await run(1, 'rundowns', id)).message, /is a link/)
		for (const [n, parent, link] of [[2, `rundowns/${id}`, 'templates'], [3, `rundowns/${id}/templates`, 'Pack'], [4, `rundowns/${id}/templates/Pack`, 'lib']]) {
			const [r] = await run(n, parent, link)
			assert.equal(r.missing, 1)
			assert.match(r.warnings.join(), /is a link/)
		}
		// Without links the same pack imports, twice.
		for (let i = 0; i < 2; i++) assert.equal((await importSpxPack({ buffer, graphics: [], jobsRef: 'jobs', root: path.join(dir, 'ok') }))[0].missing, 0)
	} finally {
		await fs.rm(dir, { recursive: true, force: true })
	}
})
