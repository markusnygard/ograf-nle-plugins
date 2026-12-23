// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// SPX rundown -> DaVinci Resolve OGraf titles (no rendering).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exportResolveTitles, itemManifest, safeName, binName, mainInside, TITLES_FOLDER, REALTIME_ONLY } from '../src/resolve-titles.js'

let dir, config, jobsDir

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
	jobsDir = path.join(dir, 'myjobs')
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
	const r = await exportResolveTitles({ config, rundown: rundown(items), rundownRoot: jobsDir, seconds: 15 })
	assert.equal(r.bin, '01')
	assert.equal(path.dirname(r.dir), path.join(jobsDir, TITLES_FOLDER, 'spx-proj-01'))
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
	assert.deepEqual(files, ['01 Murph Cooper.ograf.json', '03 Now click continue.ograf.json', 'Pack'].sort())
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

test('every import gets a new folder: the files of earlier titles stay', async () => {
	const now = new Date('2026-12-23T10:00:00Z')
	const first = await exportResolveTitles({ config, rundown: rundown(items), rundownRoot: jobsDir, now })
	assert.equal(path.basename(first.dir), '20261223-100000')
	const before = (await fs.readdir(first.dir)).sort()
	const second = await exportResolveTitles({ config, rundown: rundown(items.filter((i) => i.itemId !== 'c')), rundownRoot: jobsDir, now })
	assert.equal(path.basename(second.dir), '20261223-100000-2')
	assert.ok(!(await fs.readdir(second.dir)).includes('03 Now click continue.ograf.json'))
	assert.deepEqual((await fs.readdir(first.dir)).sort(), before)

	// Nothing usable (e.g. the wrong timeline size): no new folder, and the earlier ones stay.
	const none = await exportResolveTitles({ config, rundown: rundown([items[1]]), rundownRoot: jobsDir, now })
	assert.deepEqual([none.dir, none.titles], [null, []])
	assert.ok(await fs.stat(first.dir))
	assert.ok(!(await fs.readdir(path.dirname(first.dir))).includes('20261223-100000-3'))
})

test('items not made for the format are skipped with the reason', async () => {
	const r = await exportResolveTitles({ config: { ...config, graphicFormats: { 'lib:Pack#B.ograf.json': ['vertical'] } }, rundown: { ...rundown(items), source: { project: 'p', rundown: 'v' } }, rundownRoot: jobsDir, format: '1080x1920p25' })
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
		rundownRoot: jobsDir,
	})
	assert.equal(r.skipped.length, 0, JSON.stringify(r.skipped))
	const mains = []
	for (const t of r.titles) mains.push(JSON.parse(await fs.readFile(path.join(r.dir, t.file), 'utf8')).main)
	assert.deepEqual(mains, ['Fullscreen/graphic.mjs', 'Score/graphic.mjs', 'Fullscreen/graphic.mjs', 'Score 2/graphic.mjs'])
	assert.match(await fs.readFile(path.join(r.dir, 'Score 2', 'graphic.mjs'), 'utf8'), /score2/)
	assert.ok(!(await fs.readdir(path.join(r.dir, 'Score'))).includes('manifest.ograf.json'))
})

// security-test.md R2 and R5: a changed rundown.json must not copy a jobs folder, the copy has a
// budget, and links in a template folder aren't copied.
test('security: only the rundown\'s own templates from a jobs folder, a copy budget, no links', async () => {
	const jobs = path.join(dir, 'jobs')
	const id = 'spx-sec-01'
	const tpl = path.join(jobs, 'rundowns', id, 'templates', 'Pack')
	await fs.mkdir(tpl, { recursive: true })
	await fs.writeFile(path.join(tpl, 'B.ograf.json'), JSON.stringify(manifestB))
	await fs.writeFile(path.join(tpl, 'B.mjs'), 'export default class {}')
	// A link to a folder outside (a junction: needs no rights on Windows).
	const outside = path.join(dir, 'outside')
	await fs.mkdir(outside, { recursive: true })
	await fs.writeFile(path.join(outside, 'secret.txt'), 'SECRET')
	await fs.symlink(outside, path.join(tpl, 'linked'), 'junction')
	// What an attacker plants: a manifest at the top of the jobs folder, next to a job's frames.
	await fs.writeFile(path.join(jobs, 'evil.ograf.json'), JSON.stringify(manifestB))
	await fs.mkdir(path.join(jobs, '01JOBJOBJOBJOBJOBJOBJOBJOB', 'rev-0001', 'frames'), { recursive: true })
	await fs.writeFile(path.join(jobs, '01JOBJOBJOBJOBJOBJOBJOBJOB', 'rev-0001', 'frames', '000000.png'), 'png')

	const cfg = { roots: { jobs, lib: path.join(dir, 'lib') } }
	const item = (n, ref) => ({ itemId: String(n), index: n, name: `I${n}`, graphic: { ref }, data: {}, warnings: [] })
	const rd = { id, title: 'sec / 01', source: { project: 'sec', rundown: '01' }, items: [item(0, `jobs:rundowns/${id}/templates/Pack#B.ograf.json`), item(1, 'jobs:#evil.ograf.json'), item(2, 'jobs#evil.ograf.json')] }
	const r = await exportResolveTitles({ config: cfg, rundown: rd, rundownRoot: jobs })
	assert.deepEqual(r.titles.map((t) => t.itemId), ['0'])
	assert.deepEqual(r.skipped.map((s) => s.itemId), ['1', '2'])
	for (const s of r.skipped) assert.match(s.why, /not among this rundown's templates/)
	assert.deepEqual((await fs.readdir(r.dir)).sort(), ['01 I0.ograf.json', 'Pack'].sort(), 'no job folder copied')
	assert.deepEqual(await fs.readdir(path.join(r.dir, 'Pack')), ['B.mjs'], 'the link is not copied')

	// A bad id in rundown.json is refused: it's part of the folder's path.
	await assert.rejects(exportResolveTitles({ config: cfg, rundown: { ...rd, id: '../x', source: { project: 'sec', rundown: '02' } }, rundownRoot: jobs }), /Bad rundown id/)

	// Past the budget the item is skipped and its partial copy removed.
	const small = await exportResolveTitles({ config: cfg, rundown: { ...rd, items: [rd.items[0]], source: { project: 'sec', rundown: '03' } }, rundownRoot: jobs, limits: { bytes: 5, files: 100 } })
	assert.deepEqual(small.titles, [])
	assert.match(small.skipped[0].why, /could not be copied: The templates are larger/)
	assert.equal(small.dir, null)

	// A link planted where the titles go doesn't lead them out of the jobs folder.
	const linked = path.join(dir, 'jobs-linked')
	await fs.mkdir(linked, { recursive: true })
	await fs.symlink(outside, path.join(linked, TITLES_FOLDER), 'junction')
	await assert.rejects(exportResolveTitles({ config, rundown: rundown(items), rundownRoot: linked }), /is a link or not a folder/)
	assert.deepEqual(await fs.readdir(outside), ['secret.txt'], 'nothing made behind the link')
})

test('security: a jobs folder in another case, or a folder holding it, is not copied', async () => {
	const docs = path.join(dir, 'Docs')
	const jobs = path.join(docs, 'OGraf', 'Jobs')
	await fs.mkdir(path.join(jobs, 'JOB1', 'frames'), { recursive: true })
	for (const p of [path.join(jobs, 'JOB1'), docs]) await fs.writeFile(path.join(p, 'x.ograf.json'), JSON.stringify(manifestB))
	const cfg = { roots: { docs, jobs }, jobsRoots: ['jobs'] }
	const refs = ['docs:OGraf/Jobs/JOB1', 'docs']
	if (process.platform !== 'linux') refs.push('docs:ograf/JOBS/JOB1')
	const rd = { id: 'spx-case-01', title: 'c', source: { rundown: '01' }, items: refs.map((ref, i) => ({ itemId: String(i), index: i, name: ref, graphic: { ref }, data: {}, warnings: [] })) }
	const r = await exportResolveTitles({ config: cfg, rundown: rd, rundownRoot: jobs })
	assert.deepEqual(r.titles, [])
	for (const s of r.skipped) assert.match(s.why, /could not be read: The graphic( is in a jobs folder|'s folder contains a jobs folder)/)
	// Nothing imported: no empty folder is left for the rundown.
	assert.deepEqual(await fs.readdir(path.join(jobs, TITLES_FOLDER)), [])
})

test('security: a manifest whose "main" leaves its folder is not imported', async () => {
	for (const main of ['../x.mjs', 'a/../../x.mjs', '..\\..\\x.mjs', '/x.mjs', 'C:\\x.mjs', 'https://e.example/x.mjs', '', undefined]) assert.equal(mainInside({ main }), null, String(main))
	assert.equal(mainInside({ main: './lib\\g.mjs' }), 'lib/g.mjs')
	const evil = path.join(dir, 'lib', 'Evil')
	await fs.mkdir(evil, { recursive: true })
	await fs.writeFile(path.join(evil, 'e.ograf.json'), JSON.stringify({ ...manifestB, main: '../../x.mjs' }))
	const r = await exportResolveTitles({ config, rundown: { ...rundown([{ ...items[0], graphic: { ref: 'lib:Evil' } }]), id: 'spx-evil-01' }, rundownRoot: jobsDir })
	assert.deepEqual(r.titles, [])
	assert.match(r.skipped[0].why, /inside its own folder/)
})

test('helpers', () => {
	assert.equal(safeName('a/b: c?. '), 'a b c')
	assert.equal(safeName(''), 'untitled')
	assert.equal(binName({ id: 'spx-a-b', title: 'a / b', source: { project: 'a', rundown: 'Evening: 1' } }), 'Evening 1')
	assert.equal(binName({ id: 'spx-a-b', title: 'a / b' }), 'a b')
	const m = itemManifest(manifestA, { index: 9, name: 'X', data: { f0: 'Y', nope: 1 } }, { id: 'r', title: 'R' })
	assert.equal(m.name, '10 X')
	assert.equal(m.schema.properties.nope, undefined)
	assert.equal(manifestA.schema.properties.f0.default, 'Murph', 'the original is not changed')
})
