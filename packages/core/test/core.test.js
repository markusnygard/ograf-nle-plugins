// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import {
	getFormat,
	sampleTimestamp,
	planRender,
	JobStore,
	markRevisionUsed,
	renderHash,
	weaveFields,
	resolveRef,
	parseRef,
	checkRenderable,
	defaultData,
	stableStringify,
	withDefaults,
	addLibrary,
	removeLibrary,
	loadConfig,
	renderMode,
	splitGraphicRef,
	graphicSupportsFormat,
	supportedFormats,
	configuredFormats,
	volumeOf,
	setReachable,
	chooseJobsRoot,
	findJobRoot,
	listSavedLocally,
	moveSavedLocally,
	refreshOfflineCopies,
	offlineCopyDir,
	writeFileAtomic,
	makePrivateDir,
} from '../src/index.js'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'ograf-core-'))

test('formats', () => {
	const i50 = getFormat('1080i50')
	assert.equal(i50.interlaced, true)
	assert.deepEqual(i50.sampleRate, [50, 1])
	const uhd = getFormat('2160p50')
	assert.equal(uhd.width, 3840)
	assert.equal(uhd.height, 2160)
	assert.equal(sampleTimestamp(3, [50, 1]), 60)
	assert.equal(sampleTimestamp(1, [30000, 1001]), 1001 / 30)
	assert.throws(() => getFormat('720p60'))
	const v = getFormat('1080x1920p50')
	assert.deepEqual([v.width, v.height, v.interlaced], [1080, 1920, false])
	assert.deepEqual([getFormat('1080x1080p25').width, getFormat('1080x1080p25').height], [1080, 1080])
})

test('social formats need a graphic that declares the size; 16:9 takes every graphic', () => {
	const none = { id: 'a' }
	const hd = { renderRequirements: [{ resolution: { width: { exact: 1920 }, height: { exact: 1080 } }, frameRate: { exact: 25 } }] }
	const vertical = { renderRequirements: [{ resolution: { width: { exact: 1080 }, height: { exact: 1920 } } }] }
	const flexible = { renderRequirements: [{ resolution: { width: { min: 600, max: 4000, ideal: 1920 } } }] }
	const onlyRate = { renderRequirements: [{ frameRate: { exact: 25 } }] }

	for (const m of [none, hd, vertical, flexible, onlyRate]) {
		assert.ok(graphicSupportsFormat(m, '1080i50'))
		assert.ok(graphicSupportsFormat(m, '2160p50'), 'frame-rate constraints are ignored')
	}
	assert.ok(!graphicSupportsFormat(none, '1080x1920p25'), 'no declaration: 16:9 only')
	assert.ok(!graphicSupportsFormat(hd, '1080x1080p25'))
	assert.ok(!graphicSupportsFormat(onlyRate, '1080x1920p25'), 'a requirement without a size is no declaration')
	assert.ok(graphicSupportsFormat(vertical, '1080x1920p50'))
	assert.ok(!graphicSupportsFormat(vertical, '1080x1080p25'))
	assert.ok(graphicSupportsFormat(flexible, '1080x1920p25'), 'a width range that fits counts')
	assert.ok(graphicSupportsFormat(flexible, '1080x1080p25'))
	assert.deepEqual(
		supportedFormats(vertical).filter((id) => id.startsWith('1080x')),
		['1080x1920p25', '1080x1920p50']
	)
})

test('config graphicFormats: shorthands, exact refs, folders and template packs', () => {
	const config = {
		graphicFormats: {
			'demo:graphics/Loopic/lower-third': ['square'],
			'demo:graphics/SPX/': ['square', '1080x1920p25', 'nonsense'],
			'demo:graphics/Other#ONE.ograf.json': 'vertical',
		},
	}
	assert.deepEqual(configuredFormats(config, 'demo:graphics/Loopic/lower-third'), ['1080x1080p25', '1080x1080p50'])
	assert.deepEqual(configuredFormats(config, 'demo:graphics/Loopic/lower-third2'), [], 'a name prefix is not a folder')
	assert.deepEqual(configuredFormats(config, 'demo:graphics/SPX/Template_Pack_1.4.0#NAME_LEFT.ograf.json'), ['1080x1080p25', '1080x1080p50', '1080x1920p25'])
	assert.deepEqual(configuredFormats(config, 'demo:graphics/Other#ONE.ograf.json'), ['1080x1920p25', '1080x1920p50'])
	assert.deepEqual(configuredFormats({}, 'demo:x'), [])

	const none = { id: 'vendor' }
	const extra = configuredFormats(config, 'demo:graphics/Loopic/lower-third')
	assert.ok(graphicSupportsFormat(none, '1080x1080p50', extra))
	assert.ok(!graphicSupportsFormat(none, '1080x1920p25', extra))
})

test('auto schedule ends out-animation on the last sample', () => {
	const manifest = { actionDurations: [{ type: 'stopAction', duration: 1100 }] }
	const plan = planRender(manifest, { format: '1080p50', durationFrames: 250 })
	assert.equal(plan.sampleCount, 250)
	assert.equal(plan.timestamps.at(-1), 4980)
	assert.deepEqual(
		plan.schedule.map((s) => [s.timestamp, s.action.type]),
		[
			[0, 'playAction'],
			[3880, 'stopAction'],
		]
	)
})

test('interlaced renders two samples per frame', () => {
	const plan = planRender({}, { format: '1080i50', durationFrames: 125 })
	assert.equal(plan.sampleCount, 250)
	assert.equal(plan.timestamps[1], 20)
	// default stop duration 1000ms
	assert.equal(plan.schedule[1].timestamp, 3980)
})

test('out marker places the out-animation start', () => {
	const plan = planRender({}, { format: '1080p25', durationFrames: 250, schedule: { outFrame: 100 } })
	assert.equal(plan.outAt, 4000)
	assert.equal(plan.schedule[1].timestamp, 4000)
	assert.equal(plan.schedule[1].action.type, 'stopAction')
	// interlaced: frame 100 = sample 200 = 4000 ms
	assert.equal(planRender({}, { format: '1080i50', durationFrames: 250, schedule: { outFrame: 100 } }).outAt, 4000)
	// beyond the clip: clamped to the last sample
	assert.equal(planRender({}, { format: '1080p25', durationFrames: 50, schedule: { outFrame: 999 } }).outAt, 1960)
	assert.throws(() => planRender({}, { format: '1080p25', durationFrames: 50, schedule: { outFrame: -1 } }))
})

test('multi-step graphics: continue markers', () => {
	const m = { stepCount: 3 }
	// No markers: steps 2 and 3 spaced evenly before the out-animation (auto out at 9960-1000).
	const auto = planRender(m, { format: '1080p25', durationFrames: 250 })
	assert.deepEqual(
		auto.schedule.map((s) => [s.timestamp, s.action.type, s.action.params.delta ?? null]),
		[
			[0, 'playAction', null],
			[2987, 'playAction', 1],
			[5973, 'playAction', 1],
			[8960, 'stopAction', null],
		]
	)
	assert.deepEqual(auto.steps.map((s) => [s.step, s.auto]), [[2, true], [3, true]])

	// Step 2 at frame 50 (2 s), step 3 still automatic, out marker at frame 200.
	const set = planRender(m, { format: '1080i50', durationFrames: 250, schedule: { outFrame: 200, steps: [50, null] } })
	assert.deepEqual(set.steps.map((s) => [s.step, s.at, s.auto]), [[2, 2000, false], [3, 5333, true]])
	assert.equal(set.outAt, 8000)

	// stepCount 1 ignores step markers.
	assert.equal(planRender({ stepCount: 1 }, { format: '1080p25', durationFrames: 50, schedule: { steps: [10] } }).schedule.length, 2)
	assert.throws(() => planRender(m, { format: '1080p25', durationFrames: 50, schedule: { steps: [-4] } }))
	// "auto" and {} mean the same
	assert.deepEqual(planRender(m, { format: '1080p25', durationFrames: 50, schedule: {} }).schedule, planRender(m, { format: '1080p25', durationFrames: 50 }).schedule)
})

test('self-timed graphics: hold the in-animation until the out marker', () => {
	// Like a Lottie with "start" 0-25 and "stop" 25-42 at 25 fps.
	const timing = { mode: 'self-timed', holdAt: 960, outStart: 1000, outDuration: 680 }
	const plan = planRender({}, { format: '1080p25', durationFrames: 250 }, timing)
	assert.equal(plan.mode, 'self-timed')
	assert.equal(plan.outAt, 9960 - 680)
	const at = (ms) => plan.timestamps[ms / 40]
	assert.equal(at(0), 0)
	assert.equal(at(480), 480) // in-animation plays normally
	assert.equal(at(2000), 960) // held on the last in-frame
	assert.equal(at(9000), 960)
	assert.equal(at(9280), 1000) // out marker: out segment starts
	assert.equal(at(9960), 1680) // ends on the last frame of the out segment
	assert.deepEqual(plan.schedule.map((s) => s.action.params.skipAnimation), [true])

	const marked = planRender({}, { format: '1080p25', durationFrames: 250, schedule: { outFrame: 100 } }, timing)
	assert.equal(marked.timestamps[99], 960)
	assert.equal(marked.timestamps[100], 1000)
	assert.equal(marked.timestamps[249], 1000 + (9960 - 4000))
})

test('short clip clamps stop to 0', () => {
	const plan = planRender({}, { format: '1080p25', durationFrames: 10 })
	assert.equal(plan.schedule[1].timestamp, 0)
})

test('custom schedule passes through sorted', () => {
	const plan = planRender({}, {
		format: '1080p25',
		durationFrames: 100,
		schedule: [
			{ timestamp: 2000, action: { type: 'stopAction' } },
			{ timestamp: 0, action: { type: 'playAction' } },
		],
	})
	assert.deepEqual(plan.schedule.map((s) => s.action.type), ['playAction', 'stopAction'])
})

test('manifest helpers', () => {
	assert.equal(checkRenderable({ main: 'g.mjs', supportsNonRealTime: true }).length, 0)
	assert.equal(checkRenderable({ main: 'g.mjs', supportsRealTime: true }).length, 0, 'realtime-only graphics are emulated')
	assert.equal(renderMode({ supportsRealTime: true }), 'emulated')
	assert.equal(renderMode({ supportsNonRealTime: true, supportsRealTime: true }), 'non-realtime')
	assert.equal(checkRenderable({ main: 'g.mjs', supportsRealTime: false, supportsNonRealTime: false }).length, 1)
	assert.deepEqual(splitGraphicRef('lib:SPX/Pack#TITLE.ograf.json'), { ref: 'lib:SPX/Pack', manifestFile: 'TITLE.ograf.json' })
	assert.deepEqual(splitGraphicRef('lib:x'), { ref: 'lib:x', manifestFile: null })
	assert.deepEqual(defaultData({ schema: { properties: { a: { default: 1 }, b: {} } } }), { a: 1 })
})

test('refs and roots', () => {
	assert.deepEqual(parseRef('nexis:01ABC'), { alias: 'nexis', rest: '01ABC' })
	assert.equal(parseRef('C:\\jobs').alias, null)
	const cfg = {
		roots: {
			nexis: { win32: '\\\\nexis\\Jobs', darwin: '/Volumes/Jobs' },
			project: { relativeTo: 'projectFile', path: 'OGrafJobs' },
		},
	}
	assert.equal(resolveRef(cfg, 'nexis:X', { platform: 'darwin' }), path.join('/Volumes/Jobs', 'X'))
	assert.equal(
		resolveRef(cfg, 'project:X', { projectFile: path.join('/p', 'a.prproj') }),
		path.join('/p', 'OGrafJobs', 'X')
	)
	assert.throws(() => resolveRef(cfg, 'missing:X'))
	// a bare configured root name means that root
	assert.equal(resolveRef(cfg, 'nexis', { platform: 'darwin' }), '/Volumes/Jobs')
	assert.equal(resolveRef(cfg, 'notaroot'), path.resolve('notaroot'))
})

test('standalone defaults fill only what is missing', () => {
	const dirs = { jobs: '/home/u/Documents/OGraf/Jobs', library: '/home/u/Documents/OGraf/Library' }
	const empty = withDefaults({}, dirs)
	assert.equal(empty.defaultJobsRoot, 'local')
	assert.equal(resolveRef(empty, 'local'), dirs.jobs)
	assert.equal(empty.libraryRoot, 'library')
	assert.equal(empty.defaultFormat, '1080i50')
	const nexis = withDefaults({ roots: { nexis: '//n/jobs', lib: '//n/lib' }, defaultJobsRoot: 'nexis', libraryRoot: 'lib', defaultFormat: '1080p50' }, dirs)
	assert.equal(nexis.defaultJobsRoot, 'nexis')
	assert.equal(nexis.libraryRoot, 'lib')
	// The local folder is always there as the fallback for new jobs (laptops, NEXIS outages).
	assert.equal(nexis.roots.local, dirs.jobs)
	assert.deepEqual(nexis.jobsRoots, ['nexis', 'local'])
	assert.equal(nexis.defaultFormat, '1080p50')
})

test('libraries: add, dedupe, remove keeps the root for old jobs', async () => {
	const dir = await tmp()
	const file = path.join(dir, 'cfg', 'config.json') // folder doesn't exist yet
	const libA = path.join(dir, 'Shared Graphics')
	const libB = path.join(dir, 'My Graphics')

	const a = await addLibrary(file, libA)
	assert.equal(a, 'lib-shared-graphics')
	let cfg = await loadConfig(file)
	// The implicit Documents library is kept, the new one is added after it.
	assert.deepEqual(cfg.libraryRoots, ['library', 'lib-shared-graphics'])
	assert.equal(resolveRef(cfg, 'lib-shared-graphics:lower-third'), path.join(libA, 'lower-third'))

	assert.equal(await addLibrary(file, libA + path.sep), a, 'same folder is not added twice')
	const b = await addLibrary(file, libB)
	cfg = await loadConfig(file)
	assert.deepEqual(cfg.libraryRoots, ['library', a, b])

	await removeLibrary(file, a)
	cfg = await loadConfig(file)
	assert.deepEqual(cfg.libraryRoots, ['library', b])
	assert.equal(resolveRef(cfg, `${a}:lower-third`), path.join(libA, 'lower-third'), 'removed library still resolves for existing jobs')

	await removeLibrary(file, 'library')
	await removeLibrary(file, b)
	cfg = await loadConfig(file)
	assert.deepEqual(cfg.libraryRoots, [], 'an empty list stays empty instead of reverting to the default')

	// Older config with a single libraryRoot
	const old = withDefaults({ roots: { nexis: '//n/lib' }, libraryRoot: 'nexis' })
	assert.deepEqual(old.libraryRoots, ['nexis'])
})

test('jobs roots: NEXIS when it can be reached, else local; jobs found wherever they are', async () => {
	assert.equal(volumeOf('N:\\OGrafJobs'), 'N:\\')
	assert.equal(volumeOf('n:/x'), 'N:\\')
	assert.equal(volumeOf('\\\\nexis\\OGrafJobs\\sub'), '\\\\nexis\\OGrafJobs')
	assert.equal(volumeOf('//nexis/OGrafJobs'), '\\\\nexis\\OGrafJobs')
	assert.equal(volumeOf('/Volumes/OGrafJobs/x'), '/Volumes/OGrafJobs')
	assert.equal(volumeOf('/home/editor/OGraf'), null)

	const dir = await tmp()
	const nexis = '\\\\nexis-test\\OGrafJobs'
	const cfg = withDefaults({ roots: { nexis }, defaultJobsRoot: 'nexis' }, { jobs: path.join(dir, 'local'), library: path.join(dir, 'lib') })

	setReachable(nexis, false)
	assert.deepEqual(await chooseJobsRoot(cfg), { jobsRef: 'local', preferred: 'nexis', fallback: true })
	setReachable(nexis, true)
	assert.deepEqual(await chooseJobsRoot(cfg), { jobsRef: 'nexis', preferred: 'nexis', fallback: false })
	// No NEXIS configured: local, and that's not a fallback
	assert.deepEqual(await chooseJobsRoot(withDefaults({}, { jobs: dir, library: dir })), { jobsRef: 'local', preferred: 'local', fallback: false })

	// A job saved locally while the sequence refers to NEXIS (or the other way round) is still found
	setReachable(nexis, false)
	const job = await new JobStore(cfg.roots.local).create({ graphic: null, format: '1080p25', durationFrames: 10 })
	assert.deepEqual(await findJobRoot(cfg, 'nexis', job.jobId), { jobsRef: 'local', root: cfg.roots.local })
	assert.deepEqual(await findJobRoot(cfg, 'local', job.jobId), { jobsRef: 'local', root: cfg.roots.local })
	assert.equal(await findJobRoot(cfg, 'nexis', '01ZZZZZZZZZZZZZZZZZZZZZZZZ'), null)

	// "local" set to another folder (installer): a graphic made before, in Documents/OGraf/Jobs, still opens
	const docs = path.join(dir, 'documents-jobs')
	const moved = withDefaults({ roots: { local: path.join(dir, 'chosen') } }, { jobs: docs, library: dir })
	const old = await new JobStore(docs).create({ graphic: null, format: '1080p25', durationFrames: 10 })
	assert.deepEqual(await findJobRoot(moved, 'local', old.jobId, { documentsJobs: docs }), { jobsRef: docs, root: docs })
	assert.equal(await findJobRoot(moved, 'local', old.jobId, { documentsJobs: path.join(dir, 'elsewhere') }), null)
})

test('offline: graphics saved locally move to NEXIS; library copy used while NEXIS is away', async () => {
	const dir = await tmp()
	const nexisDir = path.join(dir, 'nexis') // stands in for NEXIS (same drive, so "reachable")
	const cfg = withDefaults({ roots: { nexis: nexisDir, 'nexis-graphics': path.join(dir, 'lib') }, defaultJobsRoot: 'nexis', libraryRoots: ['nexis-graphics'], offlineCopies: ['nexis-graphics'] }, { jobs: path.join(dir, 'local'), library: path.join(dir, 'unused') })
	const local = new JobStore(cfg.roots.local)

	// A job saved locally while NEXIS was away, with a held frame (hard link), and one that is open in an editor
	const job = await local.create({ graphic: null, format: '1080p25', durationFrames: 10 })
	await local.update(job.jobId, { savedLocallyFrom: 'nexis' })
	const frames = path.join(local.jobDir(job.jobId), 'rev-0001', 'frames')
	await fs.mkdir(frames, { recursive: true })
	await fs.writeFile(path.join(frames, '000000.png'), 'frame')
	await fs.link(path.join(frames, '000000.png'), path.join(frames, '000001.png'))
	const busy = await local.create({ graphic: null, format: '1080p25', durationFrames: 10 })
	await local.update(busy.jobId, { savedLocallyFrom: 'nexis' })
	await local.lock(busy.jobId)
	const mine = await local.create({ graphic: null, format: '1080p25', durationFrames: 10 }) // not a fallback: stays

	assert.deepEqual((await listSavedLocally(cfg)).map((j) => j.jobId).sort(), [job.jobId, busy.jobId].sort())
	const r = await moveSavedLocally(cfg)
	assert.equal(r.moved, 1)
	assert.deepEqual(r.skipped, [{ jobId: busy.jobId, reason: 'open in an editor' }])
	const moved = path.join(nexisDir, job.jobId)
	assert.equal(JSON.parse(await fs.readFile(path.join(moved, 'job.json'), 'utf8')).savedLocallyFrom, undefined)
	const a = await fs.stat(path.join(moved, 'rev-0001', 'frames', '000000.png'), { bigint: true })
	const b = await fs.stat(path.join(moved, 'rev-0001', 'frames', '000001.png'), { bigint: true })
	assert.equal(a.ino, b.ino, 'held frames stay hard links')
	await assert.rejects(fs.access(local.jobDir(job.jobId)), 'local copy removed')
	await fs.access(local.jobDir(mine.jobId))
	// The sequence still says "local": the job is found on NEXIS
	assert.deepEqual(await findJobRoot(cfg, 'local', job.jobId), { jobsRef: 'nexis', root: nexisDir })

	// Library copy: refreshed while reachable, used while not
	process.env.OGRAF_NLE_OFFLINE_DIR = path.join(dir, 'copies')
	try {
		await fs.mkdir(path.join(dir, 'lib', 'lower-third'), { recursive: true })
		await fs.writeFile(path.join(dir, 'lib', 'lower-third', 'graphic.ograf.json'), '{}')
		await refreshOfflineCopies(cfg)
		const copy = offlineCopyDir('nexis-graphics')
		await fs.access(path.join(copy, 'lower-third', 'graphic.ograf.json'))
		assert.equal(resolveRef(cfg, 'nexis-graphics:lower-third'), path.join(dir, 'lib', 'lower-third'))
		setReachable(path.join(dir, 'lib'), false)
		assert.equal(resolveRef(cfg, 'nexis-graphics:lower-third'), path.join(copy, 'lower-third'), 'offline: the copy')
		setReachable(path.join(dir, 'lib'), true)
		// Removed upstream: removed from the copy
		await fs.rm(path.join(dir, 'lib', 'lower-third'), { recursive: true })
		await refreshOfflineCopies(cfg)
		await assert.rejects(fs.access(path.join(copy, 'lower-third')))
	} finally {
		delete process.env.OGRAF_NLE_OFFLINE_DIR
	}
})

test('machine config (installer, IT) under the user config', async () => {
	const dir = await tmp()
	const machineFile = path.join(dir, 'machine.json')
	const file = path.join(dir, 'user', 'config.json')
	const machine = { roots: { nexis: '\\\\nexis\\OGrafJobs', 'nexis-graphics': '\\\\nexis\\OGrafLibrary' }, defaultJobsRoot: 'nexis', libraryRoots: ['nexis-graphics'] }
	await fs.writeFile(machineFile, JSON.stringify(machine))

	// No user file: the machine settings apply as they are
	let cfg = await loadConfig(file, { machineFile })
	assert.equal(cfg.defaultJobsRoot, 'nexis')
	assert.deepEqual(cfg.libraryRoots, ['nexis-graphics'])

	// The user adds a folder: it joins the machine's list; the machine's roots are not copied to the user file
	const mine = path.join(dir, 'My Graphics')
	const alias = await addLibrary(file, mine, { machine })
	cfg = await loadConfig(file, { machineFile })
	assert.deepEqual(cfg.libraryRoots, ['nexis-graphics', alias])
	const raw = JSON.parse(await fs.readFile(file, 'utf8'))
	assert.deepEqual(Object.keys(raw.roots), [alias])
	assert.deepEqual(raw.libraryRoots, [alias])

	// IT moves the shared graphics later: users follow, because their files don't hold the old path
	await fs.writeFile(machineFile, JSON.stringify({ ...machine, roots: { ...machine.roots, 'nexis-graphics': '\\\\nexis2\\Lib' } }))
	cfg = await loadConfig(file, { machineFile })
	assert.equal(cfg.roots['nexis-graphics'], '\\\\nexis2\\Lib')

	// User keys win over machine keys
	await fs.writeFile(file, JSON.stringify({ ...raw, defaultJobsRoot: 'local', roots: { ...raw.roots, local: 'D:/Jobs' } }))
	cfg = await loadConfig(file, { machineFile })
	assert.equal(cfg.defaultJobsRoot, 'local')
	assert.equal(cfg.roots.nexis, '\\\\nexis\\OGrafJobs', 'machine roots stay available')

	// A config passed explicitly (tests, --config) gets no machine config unless asked
	cfg = await loadConfig(file)
	assert.equal(cfg.roots.nexis, undefined)
})

test('stableStringify ignores key order', () => {
	assert.equal(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] }), stableStringify({ a: [1, { c: 3, d: 2 }], b: 1 }))
})

test('job store: create, revisions, current, hash, prune', async () => {
	const store = new JobStore(await tmp())
	const job = await store.create({ graphic: { ref: 'x' }, data: { name: 'A' }, format: '1080p50', durationFrames: 50 })
	assert.match(job.jobId, /^[0-9A-Z]{26}$/)
	assert.equal(await store.current(job.jobId), null)

	const manifest = { id: 'g', version: '1' }
	const h1 = renderHash(job, manifest)

	const r1 = await store.beginRevision(job.jobId)
	assert.equal(r1.name, 'rev-0001')
	const r2 = await store.beginRevision(job.jobId) // concurrent claim gets next number
	assert.equal(r2.name, 'rev-0002')
	await store.abortRevision(job.jobId, r2.name)

	// partial revisions are invisible
	assert.deepEqual(await store.revisions(job.jobId), [])
	await store.commitRevision(job.jobId, r1.name, { hash: h1 })
	assert.equal(await store.current(job.jobId), 'rev-0001')
	assert.equal(await store.findRevisionByHash(job.jobId, h1), 'rev-0001')

	const job2 = await store.update(job.jobId, { data: { name: 'B' } })
	const h2 = renderHash(job2, manifest)
	assert.notEqual(h1, h2)
	assert.equal(await store.findRevisionByHash(job.jobId, h2), null)

	for (let i = 0; i < 3; i++) {
		const r = await store.beginRevision(job.jobId)
		await store.commitRevision(job.jobId, r.name, { hash: `h${i}` })
	}
	await store.setCurrent(job.jobId, 'rev-0001') // e.g. undo
	const pruned = await store.prune(job.jobId, 1)
	assert.ok(!pruned.includes('rev-0001'), 'current is never pruned')
	assert.deepEqual(await store.revisions(job.jobId), ['rev-0001', 'rev-0004']) // aborted rev-0002 number was reused
})

test('job store: cleanRevisions deletes revisions unused for keepDays, keeps current, previous, newest and used ones', async () => {
	const store = new JobStore(await tmp())
	const { jobId } = await store.create({ graphic: { ref: 'x' }, format: '1080p50', durationFrames: 50 })
	for (let i = 1; i <= 6; i++) {
		const r = await store.beginRevision(jobId)
		await fs.mkdir(path.join(r.dir, 'frames'))
		await store.commitRevision(jobId, r.name, { hash: `h${i}` })
	}
	await store.setCurrent(jobId, 'rev-0004') // restored in the editor: rev-0005 and rev-0006 are newer
	const dir = store.jobDir(jobId)
	const DAY = 24 * 3600_000
	const old = new Date(Date.now() - 10 * DAY)
	for (const r of await store.revisions(jobId)) await fs.utimes(path.join(dir, r, 'render.json'), old, old)
	assert.equal(await markRevisionUsed(path.join(dir, 'rev-0001')), true) // e.g. a Premiere clip still shows it
	assert.equal(await markRevisionUsed(path.join(dir, 'frames')), false) // not a revision folder
	const stale = await store.beginRevision(jobId) // a crash left this behind
	await fs.utimes(stale.dir, old, old)
	const fresh = await store.beginRevision(jobId) // rendering right now

	assert.deepEqual((await store.cleanRevisions(jobId, { keepDays: 0 })).partials, ['rev-0007.partial'])
	const r = await store.cleanRevisions(jobId, { keepDays: 7 })
	assert.deepEqual([r.removed, r.partials], [['rev-0002', 'rev-0005'], []])
	assert.deepEqual(await store.revisions(jobId), ['rev-0001', 'rev-0003', 'rev-0004', 'rev-0006'])
	await fs.access(fresh.dir)
	// Within keepDays nothing goes
	assert.deepEqual((await store.cleanRevisions(jobId, { keepDays: 30 })).removed, [])
	// "Remove old renders": only the current one stays, unless used within a day; dryRun deletes nothing
	const dry = await store.cleanRevisions(jobId, { keepDays: 1, keepPrevious: false, dryRun: true })
	assert.deepEqual(dry.removed, ['rev-0003', 'rev-0006']) // rev-0001 was used just now
	assert.deepEqual(await store.revisions(jobId), ['rev-0001', 'rev-0003', 'rev-0004', 'rev-0006'])
	// rev-0001 is used again later than 7 days ago: then it goes too
	assert.deepEqual((await store.cleanRevisions(jobId, { keepDays: 7, now: Date.now() + 8 * DAY })).removed, ['rev-0001'])
})

test('job store: archive a revision (frames go, render.json stays), restore it into the same folder, usage', async () => {
	const store = new JobStore(await tmp())
	const { jobId } = await store.create({ graphic: { ref: 'x' }, format: '1080i50', durationFrames: 3 })
	const dir = store.jobDir(jobId)
	const DAY = 24 * 3600_000
	const r = await store.beginRevision(jobId)
	await fs.mkdir(path.join(r.dir, 'frames'))
	await fs.mkdir(path.join(r.dir, 'fields'))
	await fs.writeFile(path.join(r.dir, 'frames', '000000.png'), Buffer.alloc(1000))
	await fs.link(path.join(r.dir, 'frames', '000000.png'), path.join(r.dir, 'frames', '000001.png')) // an identical frame: stored once
	await fs.writeFile(path.join(r.dir, 'fields', '000000.png'), Buffer.alloc(500))
	await store.commitRevision(jobId, r.name, { hash: 'h1', frames: 2 })
	const rev = path.join(dir, 'rev-0001')

	const u0 = await store.usage(jobId)
	assert.deepEqual([u0.bytes >= 1500, u0.bytes < 2500, u0.archived, u0.current, u0.info.hash], [true, true, false, 'rev-0001', 'h1'])

	// Not idle yet: nothing archived; 31 days later (default 30 in the renderer): archived
	assert.deepEqual((await store.archiveIdle(jobId, { afterDays: 30 })).archived, [])
	assert.deepEqual((await store.archiveIdle(jobId, { afterDays: 0, now: Date.now() + 99 * DAY })).archived, [], '0: off')
	const dry = await store.archiveIdle(jobId, { afterDays: 30, now: Date.now() + 31 * DAY, dryRun: true })
	assert.deepEqual(dry.archived, ['rev-0001'])
	await fs.access(path.join(rev, 'frames', '000000.png')) // dry run: still there
	const a = await store.archiveIdle(jobId, { afterDays: 30, now: Date.now() + 31 * DAY })
	assert.deepEqual(a.archived, ['rev-0001'])
	assert.equal(a.bytes, 1500, 'the hard-linked frame counts once')
	await assert.rejects(fs.access(path.join(rev, 'frames')))
	await assert.rejects(fs.access(path.join(rev, 'fields')))
	assert.equal((await store.readRenderInfo(jobId, 'rev-0001')).hash, 'h1') // what to render stays
	assert.equal(await store.isArchived(jobId, 'rev-0001'), true)
	assert.deepEqual(await store.archiveRevision(jobId, 'rev-0001'), { archived: false, bytes: 0 }, 'already archived')
	const u1 = await store.usage(jobId)
	assert.deepEqual([u1.archived, u1.bytes < 1000], [true, true])

	// Restore: one at a time (NEXIS: another computer may be at it), frames moved into the revision
	const t = await store.beginRestore(jobId, 'rev-0001')
	assert.equal(await store.beginRestore(jobId, 'rev-0001'), null)
	await fs.mkdir(path.join(t.dir, 'frames'))
	await fs.writeFile(path.join(t.dir, 'frames', '000000.png'), Buffer.alloc(700))
	await store.commitRestore(jobId, 'rev-0001', { hash: 'h1', frames: 1, restoredAt: 'now' })
	assert.equal((await fs.stat(path.join(rev, 'frames', '000000.png'))).size, 700)
	assert.equal(await store.isArchived(jobId, 'rev-0001'), false)
	assert.equal((await store.readRenderInfo(jobId, 'rev-0001')).restoredAt, 'now')
	await fs.access(path.join(rev, 'used')) // a restore counts as use
	assert.deepEqual(await fs.readdir(dir).then((e) => e.filter((x) => x.includes('partial'))), [])
	// A crashed restore is cleaned up like a crashed render
	const crashed = await store.beginRestore(jobId, 'rev-0001')
	const old = new Date(Date.now() - 2 * DAY)
	await fs.utimes(crashed.dir, old, old)
	assert.deepEqual((await store.cleanRevisions(jobId, { keepDays: 7 })).partials, ['rev-0001.restore.partial'])

	// usage: sizes kept in sizeCache until the revision changes (archive or restore)
	const cache = new Map()
	assert.equal((await store.usage(jobId, { sizeCache: cache })).bytes, (await store.usage(jobId)).bytes)
	assert.equal(cache.size, 1)
	cache.set(rev, { ...cache.get(rev), bytes: 42 })
	assert.equal((await store.usage(jobId, { sizeCache: cache })).bytes, 42, 'from the cache')
	await store.archiveRevision(jobId, 'rev-0001')
	assert.ok((await store.usage(jobId, { sizeCache: cache })).bytes < 1000, 'counted again after archiving')
	await assert.rejects(store.archiveRevision(jobId, 'rev-9999'))
	await assert.rejects(store.archiveRevision(jobId, '../evil'), /Invalid revision/)
	// A folder called "archived" is not the marker (security-test.md R8: the effect agrees)
	await fs.rm(path.join(rev, 'archived'))
	await fs.mkdir(path.join(rev, 'archived'))
	assert.equal(await store.isArchived(jobId, 'rev-0001'), false)
})

// security-test.md R3: a junction planted in a shared jobs folder, in place of a revision or a job
// folder, must not make archiving, restoring or cleaning delete frames somewhere else.
test('security: job store never follows a junction in place of a job or revision folder', async () => {
	const base = await tmp()
	const DAY = 24 * 3600_000
	const later = Date.now() + 40 * DAY
	// The victim's own revision, outside the shared jobs folder
	const victimRev = path.join(base, 'victim', 'rev-0007')
	await fs.mkdir(path.join(victimRev, 'frames'), { recursive: true })
	await fs.writeFile(path.join(victimRev, 'frames', '000000.png'), 'frame')
	await fs.writeFile(path.join(victimRev, 'render.json'), '{}')
	const victimJob = path.join(base, 'victim-job')
	await fs.mkdir(path.join(victimJob, 'rev-0001', 'frames'), { recursive: true })
	await fs.writeFile(path.join(victimJob, 'rev-0001', 'frames', '000000.png'), 'frame')
	await fs.writeFile(path.join(victimJob, 'rev-0001', 'render.json'), '{}')
	for (let i = 2; i <= 9; i++) await fs.mkdir(path.join(victimJob, `rev-000${i}`)) // old revisions cleanRevisions would delete
	await fs.writeFile(path.join(victimJob, 'current'), 'rev-0009')
	await fs.writeFile(path.join(victimJob, 'job.json'), '{}')

	const shared = path.join(base, 'shared')
	await fs.mkdir(shared)
	const store = new JobStore(shared)
	// 1. A real job folder whose rev-0001 is a junction to the victim's revision
	const a = '01AAAAAAAAAAAAAAAAAAAAAAAA'
	await fs.mkdir(path.join(shared, a))
	await fs.writeFile(path.join(shared, a, 'job.json'), '{}')
	await fs.symlink(victimRev, path.join(shared, a, 'rev-0001'), 'junction')
	assert.deepEqual(await store.revisions(a), [], 'a link is not a revision')
	assert.deepEqual((await store.archiveIdle(a, { afterDays: 30, now: later })).archived, [])
	await assert.rejects(store.archiveRevision(a, 'rev-0001'), /Not a real folder/)
	await assert.rejects(store.beginRestore(a, 'rev-0001'), /Not a real folder/)
	await assert.rejects(store.commitRestore(a, 'rev-0001', {}), /Not a real folder/)
	// 2. A job folder that is itself a junction to the victim's job
	const b = '01BBBBBBBBBBBBBBBBBBBBBBBB'
	await fs.symlink(victimJob, path.join(shared, b), 'junction')
	await assert.rejects(store.archiveRevision(b, 'rev-0001'), /Not a real folder/)
	await assert.rejects(store.cleanRevisions(b, { keepDays: 1, now: later }), /Not a real folder/)
	await assert.rejects(store.prune(b, 1), /Not a real folder/)
	assert.deepEqual((await store.archiveIdle(b, { afterDays: 30, now: later })).archived, [])

	// Nothing of the victim's is gone
	await fs.access(path.join(victimRev, 'frames', '000000.png'))
	await fs.access(path.join(victimJob, 'rev-0001', 'frames', '000000.png'))
	assert.equal((await fs.readdir(victimJob)).filter((e) => e.startsWith('rev-')).length, 9)
	await fs.rm(base, { recursive: true, force: true })
})

test('job store: locks', async () => {
	const store = new JobStore(await tmp())
	const job = await store.create({ graphic: {}, format: '1080p25', durationFrames: 1 })
	assert.equal((await store.lock(job.jobId, { owner: 'a' })).ok, true)
	const denied = await store.lock(job.jobId, { owner: 'b' })
	assert.equal(denied.ok, false)
	assert.equal(denied.holder.owner, 'a')
	assert.equal((await store.lock(job.jobId, { owner: 'b', staleMs: -1 })).ok, true, 'stale lock taken over')
	await store.unlock(job.jobId)
	assert.equal((await store.lock(job.jobId, { owner: 'c' })).ok, true)
})

test('weaveFields interleaves rows by field order', () => {
	const mk = (v) => {
		const p = new PNG({ width: 2, height: 4 })
		p.data.fill(v)
		return PNG.sync.write(p)
	}
	const rowVals = (buf) => {
		const p = PNG.sync.read(buf)
		return Array.from({ length: p.height }, (_, y) => p.data[y * p.width * 4])
	}
	assert.deepEqual(rowVals(weaveFields(mk(10), mk(200), 'upper')), [10, 200, 10, 200])
	assert.deepEqual(rowVals(weaveFields(mk(10), mk(200), 'lower')), [200, 10, 200, 10])
})

// security-test.md R6: on Linux and macOS the config folder (with service.json and its token) is
// for its owner only. Windows ignores the modes (%APPDATA% is private already).
test('security: config folder 0700 and private files 0600 (Linux, macOS)', async () => {
	const base = await tmp()
	try {
		const own = path.join(base, 'cfg', 'ograf-nle')
		await makePrivateDir(own)
		await writeFileAtomic(path.join(own, 'service.json'), '{}', { mode: 0o600 })
		const other = path.join(base, 'other')
		await fs.mkdir(other, { mode: 0o755 })
		await makePrivateDir(other) // not ours by name: an existing folder is left as it is
		if (process.platform === 'win32') return
		const mode = async (p) => (await fs.stat(p)).mode & 0o777
		assert.equal(await mode(own), 0o700)
		assert.equal(await mode(path.join(own, 'service.json')), 0o600)
		// An "ograf-nle" folder made 0755 by an older version is tightened
		await fs.chmod(own, 0o755)
		await makePrivateDir(own)
		assert.equal(await mode(own), 0o700)
		assert.equal(await mode(other), 0o755)
	} finally {
		await fs.rm(base, { recursive: true, force: true })
	}
})
