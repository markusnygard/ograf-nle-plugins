// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The panel's flows against a fake Premiere and a fake service.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const flows = require('../flows.js')
const core = require('../core.js')
const { defaultConfigDir, defaultRendererApp, joinPath } = require('../service.js')

const ID = '01JD3Z8K7Q4N5R6S7T8V9W0XYZ'
const tick = (s) => ({ seconds: s, add: (o) => tick(s + o.seconds) })

function render(frames, rev = 'rev-0001') {
	return {
		current: rev,
		currentDir: `C:\\Jobs\\${ID}\\${rev}`,
		render: { frames, frameRate: [25, 1], interlaced: true, fieldOrder: 'upper', graphic: { id: 'l3', name: 'Lower third' }, data: { name: 'Anna' } },
		lock: null,
		job: { jobId: ID, format: '1080i50', durationFrames: frames },
	}
}

function fakeService({ beforeEdit, afterEdit }) {
	const calls = []
	let edited = false
	return {
		calls,
		connect: async () => ({ url: 'http://localhost:47800', version: 1 }),
		api: async (method, path, body, query) => {
			calls.push({ method, path, body, query })
			if (method === 'POST' && path === '/api/jobs') return { jobRef: `local:${ID}`, job: { jobId: ID } }
			if (method === 'POST' && path.endsWith('/edit')) {
				edited = true
				return { ok: true }
			}
			if (method === 'GET' && path === `/api/jobs/${ID}`) return edited ? afterEdit : beforeEdit
			if (method === 'GET' && path === '/api/config') return { defaultJobsRoot: 'local' }
			throw new Error(`unexpected ${method} ${path}`)
		},
		waitEditorClosed: async () => afterEdit,
	}
}

function fakePremiere({ selected = [], relinkOk = true } = {}) {
	const ops = []
	const clip = { name: '000000.png', meta: null }
	return {
		ops,
		clip,
		sequenceInfo: async () => ({ project: 'P', sequence: 'S', projectPath: 'C:\\p.prproj', width: 1920, height: 1080, fps: 25, interlaced: true, playhead: tick(10) }),
		importFrames: async (project, path) => (ops.push(['import', path]), clip),
		interpret: async (project, c, o) => ops.push(['interpret', o]),
		writeJobRef: async (project, c, ref) => ((c.meta = ref), ops.push(['meta', ref])),
		readJobRef: async (c) => c.meta,
		rename: async (project, c, name) => ((c.name = name), ops.push(['rename', name])),
		place: async (project, seq, c, at, track) => ops.push(['place', at.seconds, track]),
		selectedClips: async () => selected,
		relink: async (c, path) => (ops.push(['relink', path]), relinkOk ? { ok: true } : { ok: false, reason: 'nope' }),
		fitTrackItem: async (project, sel, frames) => ops.push(['fit', frames]),
		setTrackItemLength: async (project, sel, frames) => ops.push(['shorten', frames]),
	}
}

const settings = { jobsRoot: '', format: 'auto', durationFrames: 250, videoTrack: 2 }

test('add graphic: draft job, editor, import, interpret, tag, place at the captured playhead', async () => {
	const svc = fakeService({ beforeEdit: { ...render(0), current: null, render: null }, afterEdit: render(250) })
	const pp = fakePremiere()
	const res = await flows.addGraphic({ svc, pp, settings, log: () => {} })
	assert.equal(res.placed, true)
	assert.deepEqual(svc.calls[0].body, { format: '1080i50', durationFrames: 250 })
	assert.equal(svc.calls[0].query.project, 'C:\\p.prproj')
	assert.deepEqual(pp.ops[0], ['import', `C:\\Jobs\\${ID}\\rev-0001\\frames\\000000.png`])
	assert.deepEqual(pp.ops[1], ['interpret', { fps: 25, upperFieldFirst: true }])
	assert.deepEqual(pp.ops[2], ['meta', `local:${ID}`])
	assert.equal(pp.clip.name, `Lower third – Anna [ograf local:${ID}]`)
	assert.deepEqual(pp.ops.at(-1), ['place', 10, 1])
})

test('add graphic: nothing placed when the editor closes without a render', async () => {
	const draft = { ...render(0), current: null, render: null }
	const svc = fakeService({ beforeEdit: draft, afterEdit: draft })
	const pp = fakePremiere()
	const res = await flows.addGraphic({ svc, pp, settings, log: () => {} })
	assert.equal(res.placed, false)
	assert.deepEqual(pp.ops, [])
})

test('add graphic: a size OGraf does not render asks for a format', async () => {
	const svc = fakeService({})
	const pp = fakePremiere()
	pp.sequenceInfo = async () => ({ width: 1280, height: 720, fps: 25, interlaced: false, playhead: tick(0) })
	await assert.rejects(flows.addGraphic({ svc, pp, settings, log: () => {} }), /1280×720\. Pick a format/)
})

test('resolveFormat: other frame rates get the same size at 25 or 50 fps; Settings wins', () => {
	const seq = (fps, o = {}) => ({ width: 1920, height: 1080, fps, interlaced: false, ...o })
	assert.equal(flows.resolveFormat(settings, seq(24000 / 1001)), '1080p25')
	assert.equal(flows.resolveFormat(settings, seq(30000 / 1001)), '1080p25')
	assert.equal(flows.resolveFormat(settings, seq(60)), '1080p50')
	assert.equal(flows.resolveFormat(settings, seq(29.97, { interlaced: true })), '1080i50')
	assert.equal(flows.resolveFormat(settings, seq(30, { width: 1080, height: 1920 })), '1080x1920p25')
	assert.equal(flows.resolveFormat(settings, seq(59.94, { width: 3840, height: 2160 })), '2160p50')
	assert.equal(flows.resolveFormat({ ...settings, format: '1080p50' }, seq(23.976)), '1080p50')
})

function selection(overrides = {}) {
	return {
		project: 'P',
		sequence: 'S',
		trackItem: {},
		clip: { name: `Lower third – Anna [ograf local:${ID}]`, meta: null },
		name: `Lower third – Anna [ograf local:${ID}]`,
		mediaPath: `C:\\Jobs\\${ID}\\rev-0001\\frames\\000000.png`,
		start: tick(4),
		duration: tick(10),
		inPoint: tick(0),
		trackIndex: 1,
		...overrides,
	}
}

test('edit: refuses when the job is already open in an editor', async () => {
	const locked = { ...render(250), lock: { owner: 'ann@pc#editor', since: new Date().toISOString() } }
	const svc = fakeService({ beforeEdit: locked, afterEdit: locked })
	const pp = fakePremiere({ selected: [selection()] })
	await assert.rejects(flows.editSelected({ svc, pp, settings, log: () => {} }), /already open in an editor \(ann@pc#editor\)/)
})

test('identify: metadata first, then name tag, then frame path with the default root', async () => {
	const svc = fakeService({})
	const pp = fakePremiere()
	const meta = await flows.identify({ pp, svc, settings, sel: selection({ clip: { meta: `nexis:${ID}` } }) })
	assert.equal(meta.source, 'metadata')
	assert.equal(meta.alias, 'nexis')
	const byName = await flows.identify({ pp, svc, settings, sel: selection({ clip: {} }) })
	assert.equal(byName.source, 'name')
	const byPath = await flows.identify({ pp, svc, settings, sel: selection({ clip: {}, name: '000000.png' }) })
	assert.deepEqual([byPath.source, byPath.ref], ['path', `local:${ID}`])
	const none = await flows.identify({ pp, svc, settings, sel: selection({ clip: {}, name: 'x.mov', mediaPath: 'C:\\x.mov' }) })
	assert.equal(none, null)
})

// ---------------------------------------------------------------- Selection-driven panel

/** A fake service for the render flows: jobs, graphic, render task; current advances on each render. */
function renderService({ startRev = null, frames = 250, sameRender = false } = {}) {
	const calls = []
	let rev = startRev
	let job = { jobId: ID, format: '1080i50', durationFrames: frames, data: { name: 'Anna' }, graphic: { ref: 'library:lower-third', id: 'l3' } }
	const info = () => ({
		job,
		lock: null,
		current: rev,
		currentDir: rev ? `C:\\Jobs\\${ID}\\${rev}` : null,
		render: rev ? { frames: job.durationFrames, frameRate: [25, 1], interlaced: true, fieldOrder: 'upper', graphic: { name: 'Lower third' }, data: job.data } : null,
	})
	return {
		calls,
		api: async (method, path, body, query) => {
			calls.push({ method, path, body, query })
			if (method === 'POST' && path === '/api/jobs') {
				job = { ...job, ...body, graphic: { ref: body.graphic } }
				return { jobRef: `local:${ID}`, job: { jobId: ID } }
			}
			if (method === 'PATCH') {
				job = { ...job, ...body }
				return info()
			}
			if (method === 'POST' && path.endsWith('/render')) {
				if (!sameRender) rev = `rev-${String(Number(rev?.slice(4) || 0) + 1).padStart(4, '0')}`
				return { id: 'T1' }
			}
			if (method === 'GET' && path === `/api/jobs/${ID}`) return info()
			if (method === 'GET' && path === '/api/graphic') return { ref: query.ref, manifest: { name: 'Lower third', schema: { type: 'object', properties: { name: { type: 'string' } } } }, defaults: { name: '' } }
			if (method === 'GET' && path === '/api/config') return { defaultJobsRoot: 'local' }
			throw new Error(`unexpected ${method} ${path}`)
		},
		waitTask: async () => ({ state: 'done' }),
	}
}

const PH = 'D:\\ograf-plugin\\plugins\\premiere-uxp\\assets\\ograf-placeholder.png'

test('describeSelection: none, other, placeholder, graphic', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	assert.equal((await flows.describeSelection({ pp, svc, settings, selected: [] })).kind, 'none')
	const other = selection({ clip: {}, name: 'interview.mov', mediaPath: 'C:\\media\\interview.mov' })
	assert.equal((await flows.describeSelection({ pp, svc, settings, selected: [other] })).kind, 'other')

	const ph = await flows.describeSelection({ pp, svc, settings, selected: [other, selection({ clip: {}, name: 'OGraf graphic', mediaPath: PH, duration: tick(8) })] })
	assert.deepEqual([ph.kind, ph.clipFrames], ['placeholder', 200])

	const g = await flows.describeSelection({ pp, svc, settings, selected: [selection()] })
	assert.equal(g.kind, 'graphic')
	assert.equal(g.id.ref, `local:${ID}`)
	assert.equal(g.graphic.manifest.name, 'Lower third')
	assert.equal(g.clipFrames, 250)
	assert.deepEqual(g.query, { jobs: 'local', project: 'C:\\p.prproj' })
})

test('render placeholder: job at the clip length with the picked graphic, then overwrite the placeholder in place', async () => {
	const svc = renderService()
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ clip: {}, mediaPath: PH, duration: tick(8), start: tick(12), trackIndex: 3 })] })
	const res = await flows.renderPlaceholder({ svc, pp, settings, target, graphicRef: 'library:lower-third', data: { name: 'Bertil' }, log: () => {} })
	assert.equal(res.revision, 'rev-0001')
	assert.deepEqual(svc.calls.find((c) => c.path === '/api/jobs').body, { format: '1080i50', durationFrames: 200, tailFrames: 0, graphic: 'library:lower-third', data: { name: 'Bertil' } })
	assert.deepEqual(pp.ops[0], ['import', `C:\\Jobs\\${ID}\\rev-0001\\frames\\000000.png`])
	assert.deepEqual(pp.ops.at(-1), ['place', 12, 3])
})

test('re-render: identical inputs reuse the revision and leave the clip alone', async () => {
	const svc = renderService({ startRev: 'rev-0001', sameRender: true })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection()] })
	const res = await flows.rerender({ svc, pp, target, data: { name: 'Anna' }, log: () => {} })
	assert.equal(res.changed, false)
	assert.deepEqual(pp.ops, [])
})

test('trim sync: renders supersede older ones; a run overtaken by a newer change leaves the clip alone', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ duration: tick(6) })] })
	// A newer change arrives while this render runs.
	const cancel = () => svc.calls.some((c) => c.path.endsWith('/render'))
	const res = await flows.rerenderToClipLength({ svc, pp, target, log: () => {}, cancel })
	assert.equal(res.superseded, true)
	assert.deepEqual(svc.calls.find((c) => c.path.endsWith('/render')).body, { supersede: true })
	assert.ok(!pp.ops.some((o) => ['relink', 'fit', 'import', 'place'].includes(o[0])), 'nothing applied to the clip')
})

test('findTrimmed: the first clip whose length no longer matches the current revision it shows', async () => {
	const info = render(250) // current rev-0001, 250 frames at 25 fps = 10 s
	const clip = (seconds, rev = 'rev-0001', extra = {}) => selection({ duration: tick(seconds), mediaPath: `C:\\Jobs\\${ID}\\${rev}\\frames\\000000.png`, ...extra })
	const infoOf = async () => info
	assert.equal(await flows.findTrimmed({ clips: [clip(10)], seqFps: 25, infoOf }), null, 'untrimmed')
	const trimmed = clip(6)
	assert.equal(await flows.findTrimmed({ clips: [clip(10), trimmed], seqFps: 25, infoOf }), trimmed)
	assert.equal(await flows.findTrimmed({ clips: [clip(6, 'rev-0000')], seqFps: 25, infoOf }), null, 'a copy showing an older revision is left alone')
	assert.equal(await flows.findTrimmed({ clips: [trimmed], seqFps: 25, infoOf, skip: (s) => s === trimmed }), null, 'skipped')
	assert.equal(await flows.findTrimmed({ clips: [trimmed], seqFps: 25, infoOf: async () => { throw new Error('gone') } }), null, 'job unreadable')
	assert.equal(await flows.findTrimmed({ clips: [clip(9.97)], seqFps: 23.976, infoOf }), null, 'within a sequence frame is not a trim')
})

test('trim sync: onApply is called once the render is done, before the clip is touched', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ duration: tick(6) })] })
	let opsAtApply = null
	await flows.rerenderToClipLength({ svc, pp, target, log: () => {}, onApply: () => (opsAtApply = pp.ops.length) })
	assert.equal(opsAtApply, 0, 'nothing on the timeline changed before onApply')
	assert.ok(pp.ops.some((o) => o[0] === 'place'), 'and the clip was replaced after it')
})

test('trim sync: markers are measured from what the clip shows, not from a cancelled run', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ duration: tick(6) })] })
	// The clip shows a 250-frame render with the out marker 50 frames before the end...
	target.info = { ...target.info, job: { ...target.info.job, schedule: { outFrame: 200 } } }
	// ...but a cancelled run already changed the job to 180 frames with a moved marker.
	const realApi = svc.api
	svc.api = async (method, path, body, query) => {
		const r = await realApi(method, path, body, query)
		if (method === 'GET' && path === `/api/jobs/${ID}` && !svc.calls.some((c) => c.method === 'PATCH')) {
			return { ...r, job: { ...r.job, durationFrames: 180, schedule: { outFrame: 130 } } }
		}
		return r
	}
	await flows.rerenderToClipLength({ svc, pp, target, log: () => {} })
	assert.deepEqual(svc.calls.find((c) => c.method === 'PATCH').body.schedule, { outFrame: 100 }, '150-frame clip: still 50 frames before the end')
})

// ---------------------------------------------------------------- Replace mode (default)

test('replace: re-render imports the new revision and overwrites the clip in place; no relink, no fit', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection()] })
	const res = await flows.rerender({ svc, pp, target, data: { name: 'Bertil' }, log: () => {} })
	assert.deepEqual([res.revision, res.replaced], ['rev-0002', true])
	assert.ok(!pp.ops.some((o) => ['relink', 'fit'].includes(o[0])), JSON.stringify(pp.ops))
	assert.deepEqual(pp.ops[0], ['import', `C:\\Jobs\\${ID}\\rev-0002\\frames\\000000.png`])
	assert.deepEqual(pp.ops.at(-1), ['place', 4, 1], 'same start and track as the old clip')
})

test('replace: the old clip is first shortened to one sequence frame, so the overwrite covers all of it', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection()] })
	await flows.rerender({ svc, pp, target, data: { name: 'Anna' }, durationFrames: 100, log: () => {} })
	const i = pp.ops.findIndex((o) => o[0] === 'shorten')
	assert.deepEqual(pp.ops[i], ['shorten', 1])
	assert.ok(i < pp.ops.findIndex((o) => o[0] === 'place'))
})

test('replace: trim sync renders the trimmed length and replaces the clip', async () => {
	const svc = renderService({ startRev: 'rev-0001' })
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ duration: tick(6), start: tick(7) })] })
	const res = await flows.rerenderToClipLength({ svc, pp, target, log: () => {} })
	assert.equal(res.replaced, true)
	assert.equal(svc.calls.find((c) => c.method === 'PATCH').body.durationFrames, 150)
	assert.deepEqual(pp.ops.at(-1), ['place', 7, 1])
})

test('replace: an already imported revision is reused, not imported again', async () => {
	const svc = renderService({ startRev: 'rev-0001', sameRender: true })
	const pp = fakePremiere()
	const binItem = { name: 'existing' }
	pp.findClipByMediaPath = async () => binItem
	pp.place = async (project, seq, c, at, track) => pp.ops.push(['place', c, at.seconds, track])
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ inPoint: tick(2) })] })
	const res = await flows.rerender({ svc, pp, target, data: { name: 'Anna' }, log: () => {} })
	assert.equal(res.fitted, true)
	assert.ok(!pp.ops.some((o) => o[0] === 'import'))
	assert.deepEqual(pp.ops.at(-1), ['place', binItem, 4, 1])
})

test('defaultConfigDir matches the renderer (packages/core/src/roots.js)', () => {
	assert.equal(defaultConfigDir({ platform: 'win32', homedir: 'C:\\Users\\a' }), 'C:\\Users\\a\\AppData\\Roaming\\ograf-nle')
	assert.equal(defaultConfigDir({ platform: 'darwin', homedir: '/Users/a' }), '/Users/a/Library/Application Support/ograf-nle')
	assert.equal(joinPath('C:\\x\\', 'service.json'), 'C:\\x\\service.json')
	assert.ok(core.FORMAT_IDS.includes('1080i50'))
})

test('replace: a bin item read at the wrong rate is set to the render rate before placing', async () => {
	const pp = fakePremiere()
	let rate = 35
	pp.readInterpretation = async () => ({ fps: rate })
	let interprets = 0
	// Premiere ignores the interpretation made right after the import.
	pp.interpret = async (project, c, o) => (++interprets > 1 && (rate = o.fps), pp.ops.push(['interpret', o]))
	const lines = []
	const sel = selection()
	const res = await flows.renderPlaceholder({
		svc: {
			api: async (method, path) => (method === 'POST' && path === '/api/jobs' ? { jobRef: `local:${ID}`, job: { jobId: ID } } : method === 'POST' ? { id: 't1' } : render(250)),
			waitTask: async () => {},
		},
		pp,
		settings,
		target: { sel, seq: { fps: 25, width: 1920, height: 1080, interlaced: true }, clipFrames: 250 },
		graphicRef: 'library:l3',
		data: {},
		durationFrames: 250,
		log: (l) => lines.push(l),
	})
	assert.equal(rate, 25)
	assert.ok(lines.some((l) => /reads the frames at 35 fps/.test(l)))
	const placeAt = pp.ops.findIndex((o) => o[0] === 'place')
	const lastInterpret = pp.ops.map((o) => o[0]).lastIndexOf('interpret')
	assert.ok(lastInterpret < placeAt, 'interpretation fixed before the clip is placed')
	assert.equal(res.sel, null) // the fake has no trackItemAt
})

test('replace: the placed clip is checked and a mismatch is logged, never fitted', async () => {
	const pp = fakePremiere()
	pp.findClipByMediaPath = async () => pp.clip
	const placed = selection({ duration: tick(200 / 25), inPoint: tick(0), mediaPath: `C:\\Jobs\\${ID}\\rev-0002\\frames\\000000.png` })
	pp.trackItemAt = async () => placed
	pp.refreshTiming = async (s) => ({ ...s, duration: tick(250 / 25) })
	const lines = []
	const after = render(250, 'rev-0002')
	const sel = selection({ duration: tick(250 / 25) })
	const svc = {
		api: async (method) => (method === 'GET' ? after : { id: 't1' }),
		waitTask: async () => {},
	}
	const target = { sel, seq: { fps: 25 }, id: { ref: `local:${ID}`, jobId: ID, alias: 'local' }, query: {}, info: render(250), clipFrames: 250 }
	const res = await flows.rerender({ svc, pp, target, data: { name: 'Bo' }, durationFrames: 250, log: (l) => lines.push(l) })
	assert.equal(res.replaced, true)
	assert.deepEqual(pp.ops.filter((o) => o[0] === 'fit'), [])
	assert.ok(lines.some((l) => /On the timeline: 200 frames/.test(l)))
	assert.ok(lines.some((l) => /doesn.t show exactly the graphic.s 250 frames/.test(l)))
	assert.equal(core.secondsToFrames(res.sel.duration.seconds, 25), 200)
})

test('replace: an error when Premiere leaves the old clip on the timeline', async () => {
	const pp = fakePremiere()
	pp.findClipByMediaPath = async () => pp.clip
	pp.trackItemAt = async () => selection() // still rev-0001
	const after = render(250, 'rev-0002')
	const svc = { api: async (method) => (method === 'GET' ? after : { id: 't1' }), waitTask: async () => {} }
	const target = { sel: selection(), seq: { fps: 25 }, id: { ref: `local:${ID}`, jobId: ID, alias: 'local' }, query: {}, info: render(250), clipFrames: 250 }
	await assert.rejects(flows.rerender({ svc, pp, target, data: { name: 'Bo' }, durationFrames: 250, log: () => {} }), /did not replace the clip/)
})

test('a 25p graphic in a 30 fps sequence is measured in 25p frames, not sequence frames', async () => {
	const pp = fakePremiere({ selected: [selection({ duration: tick(10) })] })
	pp.sequenceInfo = async () => ({ project: 'P', sequence: 'S', projectPath: null, width: 1080, height: 1920, fps: 30, interlaced: false, playhead: tick(0) })
	const info = render(250)
	const svc = { api: async (method, path) => (path === '/api/graphic' ? { manifest: {} } : info) }
	const t = await flows.describeSelection({ pp, svc, settings: { ...settings, format: '1080x1920p25' } })
	assert.equal(t.kind, 'graphic')
	assert.equal(t.fps, 25)
	assert.equal(t.clipFrames, 250)
	assert.equal(flows.lengthMismatch(t), false)

	const ph = fakePremiere({ selected: [selection({ duration: tick(10), mediaPath: PH })] })
	ph.sequenceInfo = pp.sequenceInfo
	const p = await flows.describeSelection({ pp: ph, svc, settings: { ...settings, format: '1080x1920p25' } })
	assert.equal(p.kind, 'placeholder')
	assert.equal(p.clipFrames, 250)
})

test('formatFps: frames per second of a format id', () => {
	assert.equal(core.formatFps('1080p25'), 25)
	assert.equal(core.formatFps('1080x1920p50'), 50)
	assert.equal(core.formatFps('1080i50'), 25)
})

test('replace: unused revisions of the job are removed from the bin; used ones and others stay', async () => {
	const pp = fakePremiere()
	pp.findClipByMediaPath = async () => pp.clip
	const rev = (n) => `C:/Jobs/${ID}/rev-000${n}/frames/000000.png`
	pp.trackItemAt = async () => selection({ mediaPath: rev(3) })
	const bin = [1, 2, 3].map((n) => ({ clip: { name: `r${n}` }, mediaPath: rev(n) }))
	pp.jobItems = async () => bin
	pp.usedMediaPaths = async () => [rev(2), rev(3), 'C:/other/clip.mov'] // rev 2 is used by a copy
	let removed = null
	pp.removeItems = async (project, clips) => (removed = clips.map((c) => c.name))
	const after = render(250, 'rev-0003')
	const svc = { api: async (method) => (method === 'GET' ? after : { id: 't1' }), waitTask: async () => {} }
	const target = { sel: selection(), seq: { fps: 25 }, id: { ref: `local:${ID}`, jobId: ID, alias: 'local' }, query: {}, info: render(250), clipFrames: 250 }
	const lines = []
	await flows.rerender({ svc, pp, target, data: { name: 'Bo' }, durationFrames: 250, log: (l) => lines.push(l) })
	assert.deepEqual(removed, ['r1'])
	assert.ok(lines.some((l) => /Removed 1 unused revision of this graphic/.test(l)))
})

test('tail: the graphic is marked on the bin item before the overwrite, so the tail stays as room to drag longer', async () => {
	const pp = fakePremiere()
	pp.findClipByMediaPath = async () => pp.clip
	pp.setSourceRange = async (project, clip, outSeconds) => pp.ops.push(['range', outSeconds])
	const after = { ...render(500, 'rev-0002') }
	after.render = { ...after.render, graphicFrames: 250, tailFrames: 250 }
	const svc = { api: async (method) => (method === 'GET' ? after : { id: 't1' }), waitTask: async () => {} }
	const before = render(250)
	const target = { sel: selection(), seq: { fps: 25 }, id: { ref: `local:${ID}`, jobId: ID, alias: 'local' }, query: {}, info: before, clipFrames: 250 }
	const calls = []
	const api = svc.api
	svc.api = async (method, path, body, q) => (calls.push({ method, body }), api(method, path, body, q))
	await flows.rerender({ svc, pp, target, data: { name: 'Bo' }, durationFrames: 250, tailFrames: 250, log: () => {} })
	assert.equal(calls.find((c) => c.method === 'PATCH').body.tailFrames, 250)
	const range = pp.ops.findIndex((o) => o[0] === 'range')
	assert.deepEqual(pp.ops[range], ['range', 10])
	assert.ok(range < pp.ops.findIndex((o) => o[0] === 'place'))
})

test('tail: lengths compare against the graphic, not graphic + tail', () => {
	const info = render(500)
	info.render = { ...info.render, graphicFrames: 250, tailFrames: 250 }
	const t = (seconds, seqFps = 25) => ({ info, seq: { fps: seqFps }, sel: selection({ duration: tick(seconds), inPoint: tick(0) }) })
	assert.equal(flows.lengthMismatch(t(10)), false)
	assert.equal(flows.lengthMismatch(t(12)), true, 'dragged longer into the tail')
})

test('a 25p graphic in a 30 fps sequence: off by less than half a sequence frame is not a trim', () => {
	const info = render(149)
	const t = (seconds) => ({ info, seq: { fps: 30 }, sel: selection({ duration: tick(seconds), inPoint: tick(0) }) })
	assert.equal(flows.lengthMismatch(t(178 / 30)), false, '5.933 s placed for a 5.96 s graphic')
	assert.equal(flows.lengthMismatch(t(179 / 30)), false)
	assert.equal(flows.lengthMismatch(t(177 / 30)), true, 'one sequence frame shorter is a trim')
})

test('defaultRendererApp: the installer location on Windows, Applications on macOS', () => {
	assert.equal(defaultRendererApp({ platform: 'win32' }), 'C:\\Program Files\\OGraf NLE\\Renderer\\OGrafRenderer.exe')
	assert.equal(defaultRendererApp({ platform: 'darwin' }), '/Applications/OGraf Renderer.app')
	assert.equal(defaultRendererApp({ platform: 'linux' }), '')
})

// ---------------------------------------------------------------- Rundowns

const RD = { id: 'spx-news-01', jobsRef: 'nexis' }
const ITEM = { itemId: 'i7', index: 2, name: 'Anna Virtanen', graphic: { ref: 'library:lower-third', name: 'Lower third', from: 'library' }, data: { name: 'Anna Virtanen' } }

/** renderService that also answers the rundown "used" call; pp with In/Out, track lookup and source range. */
function rundownSetup({ inOut = { in: 0, out: 60, end: 60 }, occupied = null } = {}) {
	const svc = renderService()
	const api = svc.api
	svc.api = async (method, path, body, query) => {
		if (method === 'POST' && path.endsWith('/used')) return (svc.calls.push({ method, path, body, query }), { item: {} })
		return api(method, path, body, query)
	}
	const pp = fakePremiere()
	pp.sequenceInOut = async () => ({ inPoint: tick(inOut.in), outPoint: tick(inOut.out), inSeconds: inOut.in, outSeconds: inOut.out, endSeconds: inOut.end, raw: inOut })
	// What starts there before the overwrite (after it, the fake reports nothing).
	pp.trackItemAt = async (project, seq, track, at) => (occupied && !pp.ops.some((o) => o[0] === 'place') && Math.abs(at.seconds - occupied.at) < 0.01 ? occupied.item : null)
	pp.setSourceRange = async (project, c, secs) => pp.ops.push(['range', secs])
	return { svc, pp }
}

test('rundown Place: at the sequence In/Out, with the In/Out length, the item graphic and texts; ticked as used', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 } })
	const res = await flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} })
	assert.equal(res.how, 'In/Out')
	assert.deepEqual(svc.calls.find((c) => c.path === '/api/jobs').body, { format: '1080i50', durationFrames: 200, tailFrames: 0, graphic: 'library:lower-third', data: { name: 'Anna Virtanen' } })
	assert.deepEqual(pp.ops.at(-1), ['place', 12, 1])
	const used = svc.calls.find((c) => c.path === `/api/rundowns/${RD.id}/used`)
	assert.deepEqual(used.body, { itemId: 'i7', jobsRef: undefined, jobId: ID })
	assert.deepEqual(used.query, { jobs: 'nexis' })
})

test('rundown Place: no In/Out marked → at the playhead, rundownSeconds long', async () => {
	const { svc, pp } = rundownSetup()
	const res = await flows.placeRundownItem({ svc, pp, settings: { ...settings, rundownSeconds: 6 }, rundown: RD, item: ITEM, log: () => {} })
	assert.equal(res.how, 'playhead')
	assert.equal(svc.calls.find((c) => c.path === '/api/jobs').body.durationFrames, 150)
	assert.deepEqual(pp.ops.at(-1), ['place', 10, 1])
})

test('rundown Place: In/Out unreadable → falls back to the playhead (10 s default)', async () => {
	const { svc, pp } = rundownSetup()
	pp.sequenceInOut = async () => {
		throw new Error('no getInPoint')
	}
	const lines = []
	await flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, log: (l) => lines.push(l) })
	assert.equal(svc.calls.find((c) => c.path === '/api/jobs').body.durationFrames, 250)
	assert.ok(lines.some((l) => /Could not read the sequence In\/Out/.test(l)))
})

test('rundown Place: refuses to overwrite an OGraf graphic at the same In point (In/Out left from the last item)', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 }, occupied: { at: 12, item: { name: `Lower third – Bo [ograf local:${ID}]`, mediaPath: `C:\\Jobs\\${ID}\\rev-0001\\frames\\000000.png` } } })
	await assert.rejects(flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} }), /already has an OGraf graphic/)
	assert.ok(!svc.calls.some((c) => c.path === '/api/jobs'), 'nothing rendered')
})

test('rundown Place: other media at the In point is overwritten as usual', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 }, occupied: { at: 12, item: { name: 'interview.mov', mediaPath: 'C:\\media\\interview.mov' } } })
	await flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} })
	assert.deepEqual(pp.ops.at(-1), ['place', 12, 1])
})

test('rundown Place: tail frames get an out point before the overwrite', async () => {
	const { svc, pp } = rundownSetup()
	const api = svc.api
	svc.api = async (method, path, body, query) => {
		const r = await api(method, path, body, query)
		if (method === 'GET' && r?.render) return { ...r, render: { ...r.render, frames: 500, graphicFrames: 250, tailFrames: 250 } }
		return r
	}
	await flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, tailFrames: 250, log: () => {} })
	const range = pp.ops.findIndex((o) => o[0] === 'range')
	assert.deepEqual(pp.ops[range], ['range', 10])
	assert.ok(range < pp.ops.findIndex((o) => o[0] === 'place'))
})

test('rundown Place: an In/Out shorter than 2 frames is refused', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 12.04, end: 60 } })
	await assert.rejects(flows.placeRundownItem({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} }), /at least 2 frames/)
})

test('placeholder filled from a rundown ticks the item as used', async () => {
	const { svc, pp } = rundownSetup()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ clip: {}, mediaPath: PH, duration: tick(8) })] })
	await flows.renderPlaceholder({ svc, pp, settings, target, graphicRef: 'library:lower-third', data: ITEM.data, rundown: { ...RD, itemId: 'i7' }, log: () => {} })
	assert.equal(svc.calls.find((c) => c.path.endsWith('/used')).body.itemId, 'i7')
})

// ---------------------------------------------------------------- Background rendering

test('background: start returns before the render is waited for; apply places it', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 } })
	let waited = false
	svc.waitTask = async () => (waited = true)
	const job = await flows.startRundownPlace({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} })
	assert.equal(waited, false)
	assert.deepEqual(job.spot, { sequenceName: undefined, track: 1, seconds: 12 })
	assert.ok(!pp.ops.some((o) => o[0] === 'place'), 'nothing on the timeline yet')
	await job.apply()
	assert.deepEqual(pp.ops.at(-1), ['place', 12, 1])
})

test('background: a second Place at a spot a render is still on its way to is refused', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 } })
	const first = await flows.startRundownPlace({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} })
	await assert.rejects(flows.startRundownPlace({ svc, pp, settings, rundown: RD, item: ITEM, reserved: [first.spot], log: () => {} }), /already rendering for V2 at 12\.00 s/)
})

test('background: an OGraf graphic placed at the spot meanwhile → the new one goes to the bin only', async () => {
	const { svc, pp } = rundownSetup({ inOut: { in: 12, out: 20, end: 60 } })
	const job = await flows.startRundownPlace({ svc, pp, settings, rundown: RD, item: ITEM, log: () => {} })
	pp.trackItemAt = async () => ({ name: `Other [ograf local:${ID}]`, mediaPath: 'x' })
	await assert.rejects(job.apply(), /wasn't placed: V2 at 12\.00 s now has "Other.*in the project bin/)
	assert.ok(pp.ops.some((o) => o[0] === 'import'), 'imported to the bin')
	assert.ok(!pp.ops.some((o) => o[0] === 'place'))
})

function placeholderSetup(now) {
	const svc = renderService()
	const pp = fakePremiere()
	pp.refreshTiming = async (sel) => {
		if (!now) throw new Error('gone')
		return { ...sel, ...now }
	}
	// The placeholder is there until the overwrite (after it, the fake reports nothing).
	pp.trackItemAt = async () => (now?.missing || pp.ops.some((o) => o[0] === 'place') ? null : { mediaPath: PH })
	return { svc, pp }
}

test('background: a placeholder moved while rendering gets the graphic where it is now', async () => {
	const { svc, pp } = placeholderSetup({ start: tick(30), trackIndex: 2 })
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ clip: {}, mediaPath: PH, duration: tick(8), start: tick(12), trackIndex: 3 })] })
	const job = await flows.startPlaceholderRender({ svc, pp, settings, target, graphicRef: 'library:lower-third', data: {}, log: () => {} })
	await job.apply()
	assert.deepEqual(pp.ops.at(-1), ['place', 30, 2])
})

test('background: a placeholder deleted while rendering → the graphic goes to the bin only', async () => {
	for (const now of [null, { missing: true }]) {
		const { svc, pp } = placeholderSetup(now)
		const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ clip: {}, mediaPath: PH, duration: tick(8) })] })
		const job = await flows.startPlaceholderRender({ svc, pp, settings, target, graphicRef: 'library:lower-third', data: {}, log: () => {} })
		await assert.rejects(job.apply(), /no longer on the timeline.*project bin/)
		assert.ok(!pp.ops.some((o) => o[0] === 'place'))
	}
})

test('placeholder → Open editor: new job at the placeholder length, editor, then the placeholder is replaced', async () => {
	const svc = renderService()
	const api = svc.api
	svc.api = async (method, path, body, query) => (method === 'POST' && path.endsWith('/edit') ? (svc.calls.push({ method, path, body }), { ok: true }) : api(method, path, body, query))
	svc.waitEditorClosed = async () => {
		await api('POST', `/api/jobs/${ID}/render`, {}, {}) // the editor rendered a revision
		return api('GET', `/api/jobs/${ID}`)
	}
	const pp = fakePremiere()
	const target = await flows.describeSelection({ pp, svc, settings, selected: [selection({ clip: {}, mediaPath: PH, duration: tick(8), start: tick(12), trackIndex: 3 })] })
	const res = await flows.editPlaceholder({ svc, pp, settings, target, log: () => {} })
	assert.equal(res.placed, true)
	assert.deepEqual(svc.calls.find((c) => c.path === '/api/jobs').body, { format: '1080i50', durationFrames: 200, tailFrames: 0 })
	assert.deepEqual(svc.calls.find((c) => c.path.endsWith('/edit')).body, { durationFrames: 200, format: '1080i50' })
	assert.deepEqual(pp.ops.at(-1), ['place', 12, 3])
})

test('rundownItemProblem: no graphic, wrong size, problems; pack graphics pass', () => {
	const lib = { graphics: [{ ref: 'library:lower-third' }, { ref: 'library:broken', problems: ['Bad manifest.'] }] }
	assert.equal(flows.rundownItemProblem({ graphic: null }, lib, '1080i50'), 'No graphic')
	assert.equal(flows.rundownItemProblem(ITEM, lib, '1080i50'), null)
	assert.equal(flows.rundownItemProblem({ graphic: { ref: 'library:wide-only', from: 'library' } }, lib, '1080x1920p25'), 'Not made for 1080x1920p25 (vertical)')
	assert.equal(flows.rundownItemProblem({ graphic: { ref: 'library:broken', from: 'library' } }, lib, '1080i50'), 'Bad manifest.')
	assert.equal(flows.rundownItemProblem({ graphic: { ref: 'nexis:rundowns/x#a.ograf.json', from: 'pack' } }, lib, '1080i50'), null)
})

test('loadRundowns: each rundown read from its own jobs root; unreadable ones left out', async () => {
	const svc = {
		api: async (method, path, body, query) => {
			if (path === '/api/rundowns') return { rundowns: [{ id: 'a', jobsRef: 'nexis' }, { id: 'b', jobsRef: 'local' }] }
			if (path === '/api/rundowns/a') return { jobsRef: query.jobs, rundown: { id: 'a', items: [] } }
			throw new Error('gone')
		},
	}
	assert.deepEqual(await flows.loadRundowns({ svc }), [{ jobsRef: 'nexis', rundown: { id: 'a', items: [] } }])
})

test('removeRundown: DELETE in the rundown\'s own jobs root', async () => {
	const calls = []
	const svc = { api: async (...args) => (calls.push(args), { ok: true, jobsRef: 'nexis', keptTemplates: false }) }
	const logs = []
	const r = await flows.removeRundown({ svc, rundown: { id: 'spx-show-a', title: 'Show / A' }, jobsRef: 'nexis', log: (s) => logs.push(s) })
	assert.deepEqual(calls, [['DELETE', '/api/rundowns/spx-show-a', undefined, { jobs: 'nexis' }]])
	assert.equal(r.ok, true)
	assert.match(logs[0], /Removed the rundown Show \/ A/)
	const failing = { api: async () => Promise.reject(new Error('No rundown spx-show-a')) }
	await assert.rejects(flows.removeRundown({ svc: failing, rundown: { id: 'spx-show-a', title: 'Show / A' }, jobsRef: 'nexis' }), /No rundown/)
})

test('graphics shorter than 2 frames are refused', async () => {
	const target = { sel: selection(), seq: { fps: 25 }, id: { ref: `local:${ID}`, jobId: ID, alias: 'local' }, query: {}, info: render(250), clipFrames: 1 }
	await assert.rejects(flows.rerender({ svc: { api: async () => render(250) }, pp: fakePremiere(), target, data: {}, durationFrames: 1, log: () => {} }), /at least 2 frames/)
})

test('reportUsedRevisions: sends the OGraf clip paths of the project to the renderer, nothing else', async () => {
	const ograf = `D:/jobs/${ID}/rev-0002/frames/000000.png`
	const calls = []
	const pp = { activeProject: async () => ({}), usedMediaPaths: async () => [ograf, 'D:/media/interview.mxf', ograf] }
	const svc = { api: async (method, path, body) => (calls.push({ method, path, body }), { marked: 1 }) }
	assert.deepEqual(await flows.reportUsedRevisions({ pp, svc }), { marked: 1, restoring: [] }, 'an older renderer: no restoring')
	assert.deepEqual(calls, [{ method: 'POST', path: '/api/revisions/used', body: { paths: [ograf] } }])
	// No OGraf clips: the renderer isn't asked
	assert.deepEqual(await flows.reportUsedRevisions({ pp: { ...pp, usedMediaPaths: async () => ['D:/media/a.mxf'] }, svc }), { marked: 0, restoring: [] })
	assert.equal(calls.length, 1)
	// Archived graphics the project uses: the renderer restores them and says which
	const restoring = [{ jobId: ID, revision: 'rev-0002', taskId: 't1' }]
	const svc2 = { api: async () => ({ marked: 1, restoring }) }
	assert.deepEqual(await flows.reportUsedRevisions({ pp, svc: svc2 }), { marked: 1, restoring })
})

test('waitForRestores: follows the restore tasks until done; failures and a vanished renderer are reported', async () => {
	const states = { t1: ['running', 'running', 'done'], t2: ['running', 'error'] }
	const svc = {
		api: async (method, path) => {
			const id = path.split('/').pop()
			if (id === 't3') throw new Error('The OGraf renderer did not answer')
			const s = states[id].shift()
			return { state: s, error: s === 'error' ? 'Graphic not found' : null }
		},
	}
	const restoring = [
		{ jobId: 'A', taskId: 't1' },
		{ jobId: 'B', taskId: 't2' },
		{ jobId: 'C', taskId: 't3' },
	]
	const r = await flows.waitForRestores({ svc, restoring, sleepFn: async () => {} })
	assert.equal(r.done, 1)
	assert.deepEqual(r.failed.sort(), ['B: Graphic not found', 'C: The OGraf renderer did not answer'])
	const slow = { api: async () => ({ state: 'running' }) }
	const t = await flows.waitForRestores({ svc: slow, restoring: [{ jobId: 'D', taskId: 'x' }], timeoutMs: 0, sleepFn: async () => {} })
	assert.deepEqual(t, { done: 0, failed: ['D: still restoring'] })
})
