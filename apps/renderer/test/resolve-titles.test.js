// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// SPX rundown -> DaVinci Resolve OGraf titles (no rendering).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exportResolveTitles, itemManifest, safeName, categoryName, resolveTitlesDir, MARKER, REALTIME_ONLY } from '../src/resolve-titles.js'

let dir, config, titlesDir

const manifestA = {
	name: 'Name Left Graphic',
	id: 'name-left',
	version: '1',
	supportsRealTime: true,
	supportsNonRealTime: true,
	main: 'A.mjs',
	schema: {
		type: 'object',
		properties: {
			comment: { type: 'string', default: '[ nickname ]' },
			instruction: { type: 'string', v_spx: { ftype: 'instruction' }, default: 'Help text' },
			f0: { type: 'string', title: 'Fullname', default: 'Murph' },
			f1: { type: 'string', title: 'Title', default: 'Expert' },
		},
	},
}
const manifestB = { ...manifestA, name: 'Title 2 steps', id: 'two-steps', main: 'B.mjs', schema: { type: 'object', properties: { f0: { type: 'string', default: 'x' } } } }
// As the SPX template pack: realtime only.
const manifestC = { ...manifestB, name: 'Realtime', id: 'rt', main: 'C.mjs', supportsNonRealTime: false }

const rundown = (items) => ({ id: 'spx-proj-01', title: 'proj / 01', source: { kind: 'spx', project: 'proj', rundown: '01' }, items })

before(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-resolve-'))
	const pack = path.join(dir, 'lib', 'Pack')
	await fs.mkdir(path.join(pack, 'resources', 'themes'), { recursive: true })
	await fs.writeFile(path.join(pack, 'A.ograf.json'), JSON.stringify(manifestA))
	await fs.writeFile(path.join(pack, 'B.ograf.json'), JSON.stringify(manifestB))
	await fs.writeFile(path.join(pack, 'A.mjs'), 'export default class {}')
	await fs.writeFile(path.join(pack, 'B.mjs'), 'export default class {}')
	const rt = path.join(dir, 'lib', 'Rt')
	await fs.mkdir(rt, { recursive: true })
	await fs.writeFile(path.join(rt, 'C.ograf.json'), JSON.stringify(manifestC))
	await fs.writeFile(path.join(rt, 'C.mjs'), 'export default class {}')
	await fs.writeFile(path.join(pack, 'resources', 'themes', 'Default.css'), 'body{}')
	await fs.writeFile(path.join(pack, '.DS_Store'), '')
	config = { roots: { lib: path.join(dir, 'lib') } }
	titlesDir = path.join(dir, 'Titles')
})

after(() => fs.rm(dir, { recursive: true, force: true }))

const items = [
	{ itemId: 'a', index: 0, name: 'Murph Cooper', steps: 1, graphic: { ref: 'lib:Pack#A.ograf.json', from: 'library' }, data: { f0: 'Murph Cooper', f1: 'Gravity expert', comment: 'nick' }, warnings: [] },
	{ itemId: 'b', index: 1, name: 'Ilman grafiikkaa', graphic: null, data: {}, warnings: ['No graphic: X is in no library.'] },
	{ itemId: 'c', index: 2, name: 'Now: click continue?', steps: 2, graphic: { ref: 'lib:Pack#B.ograf.json', from: 'library' }, data: { f0: 'Step one' }, warnings: [] },
	{ itemId: 'd', index: 3, name: 'Gone', removed: true, graphic: { ref: 'lib:Pack#A.ograf.json' }, data: {} },
	{ itemId: 'e', index: 4, name: 'Live only', graphic: { ref: 'lib:Rt#C.ograf.json', from: 'library' }, data: { f0: 'y' }, warnings: [] },
]

test('one title per item, the texts as defaults, the template copied once', async () => {
	const r = await exportResolveTitles({ config, rundown: rundown(items), titlesDir, seconds: 15 })
	assert.equal(r.category, 'OGraf SPX - proj 01')
	assert.deepEqual(r.titles.map((t) => t.file), ['01 Murph Cooper.ograf.json', '03 Now click continue.ograf.json'])
	assert.deepEqual(r.skipped, [
		{ itemId: 'b', name: 'Ilman grafiikkaa', why: 'No graphic: X is in no library.' },
		{ itemId: 'e', name: 'Live only', why: REALTIME_ONLY },
	])
	assert.deepEqual(r.titles[1].notes, ['2 steps: Resolve shows only the first.'])

	const files = (await fs.readdir(r.dir)).sort()
	// One manifest per item at the top; the template folder (shared by both items) copied once into its
	// own subfolder, without its own manifests (each would be a title) or dotfiles; the realtime-only
	// template not at all.
	assert.deepEqual(files, [MARKER, '01 Murph Cooper.ograf.json', '03 Now click continue.ograf.json', 'Pack'].sort())
	assert.deepEqual((await fs.readdir(path.join(r.dir, 'Pack'))).sort(), ['A.mjs', 'B.mjs', 'resources'])
	assert.ok(await fs.stat(path.join(r.dir, 'Pack', 'resources', 'themes', 'Default.css')))

	const m = JSON.parse(await fs.readFile(path.join(r.dir, '01 Murph Cooper.ograf.json'), 'utf8'))
	assert.equal(m.name, '01 Murph Cooper')
	assert.equal(m.id, 'name-left--spx-proj-01--01')
	assert.equal(m.main, 'Pack/A.mjs')
	assert.equal(m.schema.properties.f0.default, 'Murph Cooper')
	assert.equal(m.schema.properties.f1.default, 'Gravity expert')
	assert.equal(m.schema.properties.comment.default, 'nick')
	assert.equal(m.schema.properties.instruction, undefined)
	assert.deepEqual(Object.keys(m.schema.properties), ['comment', 'f0', 'f1'], 'field order kept')
	assert.equal(m.v_bmd.duration, 15)
})

test('a re-export replaces its own folder; a folder it did not make is left alone', async () => {
	const fewer = items.filter((i) => i.itemId !== 'c')
	const r = await exportResolveTitles({ config, rundown: rundown(fewer), titlesDir })
	assert.ok(!(await fs.readdir(r.dir)).includes('03 Now click continue.ograf.json'))

	const foreign = { ...rundown(items), source: { project: 'other', rundown: '02' } }
	await fs.mkdir(path.join(titlesDir, categoryName(foreign)), { recursive: true })
	await assert.rejects(exportResolveTitles({ config, rundown: foreign, titlesDir }), /wasn't made by the OGraf SPX export/)
})

test('items not made for the format are skipped with the reason', async () => {
	const r = await exportResolveTitles({ config: { ...config, graphicFormats: { 'lib:Pack#B.ograf.json': ['vertical'] } }, rundown: { ...rundown(items), source: { project: 'p', rundown: 'v' } }, titlesDir, format: '1080x1920p25' })
	assert.deepEqual(r.titles.map((t) => t.itemId), ['c'])
	assert.match(r.skipped.find((s) => s.itemId === 'a').why, /Not made for 1080x1920p25/)
})

test('graphics made one per folder (manifest.ograf.json + graphic.mjs) don\'t clash', async () => {
	const lib = path.join(dir, 'lib2')
	for (const [folder, id] of [['Fullscreen', 'fs'], ['Score', 'score'], ['x/Score', 'score2']]) {
		await fs.mkdir(path.join(lib, folder), { recursive: true })
		await fs.writeFile(path.join(lib, folder, 'manifest.ograf.json'), JSON.stringify({ ...manifestB, id, main: './graphic.mjs' }))
		await fs.writeFile(path.join(lib, folder, 'graphic.mjs'), `export default class { id = '${id}' }`)
	}
	const g = (n, folder) => ({ itemId: String(n), index: n - 1, name: `G${n}`, graphic: { ref: `lib2:${folder}` }, data: {}, warnings: [] })
	const r = await exportResolveTitles({
		config: { roots: { lib2: lib } },
		rundown: { id: 'spx-l-l', title: 'l / l', source: { project: 'l', rundown: 'l' }, items: [g(1, 'Fullscreen'), g(2, 'Score'), g(3, 'Fullscreen'), g(4, 'x/Score')] },
		titlesDir,
	})
	assert.equal(r.skipped.length, 0, JSON.stringify(r.skipped))
	const mains = []
	for (const t of r.titles) mains.push(JSON.parse(await fs.readFile(path.join(r.dir, t.file), 'utf8')).main)
	assert.deepEqual(mains, ['Fullscreen/graphic.mjs', 'Score/graphic.mjs', 'Fullscreen/graphic.mjs', 'Score 2/graphic.mjs'])
	assert.match(await fs.readFile(path.join(r.dir, 'Score 2', 'graphic.mjs'), 'utf8'), /score2/)
	assert.ok(!(await fs.readdir(path.join(r.dir, 'Score'))).includes('manifest.ograf.json'))
})

test('helpers', () => {
	assert.equal(safeName('a/b: c?. '), 'a b c')
	assert.equal(safeName(''), 'untitled')
	assert.match(resolveTitlesDir({ platform: 'win32', appData: 'C:\\U\\AppData\\Roaming' }), /Support[\\/]Fusion[\\/]Templates[\\/]Edit[\\/]Titles$/)
	const m = itemManifest(manifestA, { index: 9, name: 'X', data: { f0: 'Y', nope: 1 } }, { id: 'r', title: 'R' })
	assert.equal(m.name, '10 X')
	assert.equal(m.schema.properties.nope, undefined)
	assert.equal(manifestA.schema.properties.f0.default, 'Murph', 'the original is not changed')
})
