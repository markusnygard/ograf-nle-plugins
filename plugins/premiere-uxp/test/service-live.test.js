// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The panel's service client against the real renderer service (needs Electron; part of `npm run test:render`).
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createClient } = require('../service.js')
const core = require('../core.js')

const ROOT = path.join(__dirname, '..', '..', '..')
const LAUNCHER = path.join(ROOT, 'apps', 'renderer', 'bin', 'ograf-render.js')
const FIXTURES = path.join(ROOT, 'fixtures', 'graphics')

let dir, proc

before(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-uxp-'))
	await fs.mkdir(path.join(dir, 'jobs'))
	process.env.OGRAF_NLE_STANDALONE_DIR = path.join(dir, 'standalone') // never the user's Documents\OGraf
	await fs.writeFile(
		path.join(dir, 'config.json'),
		JSON.stringify({ roots: { jobs: path.join(dir, 'jobs'), local: path.join(dir, 'local-jobs'), library: FIXTURES }, defaultJobsRoot: 'jobs', libraryRoot: 'library', servicePort: 0 })
	)
	proc = spawn(process.execPath, [LAUNCHER, 'serve'], { env: { ...process.env, OGRAF_NLE_CONFIG: path.join(dir, 'config.json'), OGRAF_NLE_MACHINE_CONFIG: path.join(dir, 'no-machine-config.json') }, stdio: ['ignore', 'pipe', 'pipe'] })
	proc.stderr.on('data', () => {})
	await new Promise((resolve, reject) => {
		let out = ''
		proc.stdout.on('data', (d) => {
			out += d
			if (out.includes('"ready"')) resolve()
		})
		proc.on('exit', (c) => reject(new Error(`service exited ${c}`)))
		setTimeout(() => reject(new Error('service start timeout')), 30000)
	})
})

after(() => proc?.kill())

test('client: no service.json gives a clear "not running" error', async () => {
	const svc = createClient({ fetch, readText: (p) => fs.readFile(p, 'utf8'), configDir: path.join(dir, 'missing') })
	await assert.rejects(svc.connect(), (e) => e.code === 'NOT_RUNNING')
})

test('client: a stale service.json (killed renderer) is not paired with the running one', async () => {
	// The running renderer's file, and a leftover from an older process on the same port with another token.
	const real = await fs.readFile(path.join(dir, 'service.json'), 'utf8')
	const stale = JSON.stringify({ ...JSON.parse(real), pid: 999999, token: 'old-token' })
	let reads = 0
	const readText = async () => (++reads < 3 ? stale : real) // the new renderer writes its file a moment later
	const svc = createClient({ fetch, readText, configDir: dir, sleep: () => Promise.resolve() })
	await svc.connect()
	assert.equal(reads, 3)
	assert.ok(Array.isArray((await svc.api('GET', '/api/library')).graphics), 'the token works')
})

test('client: connect, create, render and read a job like the panel does', async () => {
	const svc = createClient({ fetch, readText: (p) => fs.readFile(p, 'utf8'), configDir: dir })
	const c = await svc.connect()
	assert.match(c.url, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/)

	const lib = await svc.api('GET', '/api/library')
	const graphic = lib.graphics.find((g) => !g.problems?.length)
	assert.ok(graphic, 'a renderable fixture graphic')

	const created = await svc.api('POST', '/api/jobs', { format: '1080i50', durationFrames: 10, graphic: graphic.ref }, { jobs: 'jobs' })
	assert.ok(core.parseJobRef(created.jobRef))
	const task = await svc.api('POST', `/api/jobs/${created.job.jobId}/render`, {}, { jobs: 'jobs' })
	const progress = []
	await svc.waitTask(task.id, { onProgress: (t) => progress.push(t.state), intervalMs: 100 })
	assert.equal(progress.at(-1), 'done')

	// No editor open: returns at once with the rendered revision.
	const info = await svc.waitEditorClosed(created.job.jobId, { jobs: 'jobs' })
	assert.equal(info.current, 'rev-0001')
	assert.equal(info.render.frames, 10)
	assert.deepEqual(info.render.frameRate, [25, 1])
	const first = core.firstFramePath(info.currentDir)
	await fs.access(first)
	assert.equal(core.jobIdFromMediaPath(first), created.job.jobId)
})

test('client: API errors carry the service message', async () => {
	const svc = createClient({ fetch, readText: (p) => fs.readFile(p, 'utf8'), configDir: dir })
	await assert.rejects(svc.api('POST', '/api/jobs', { format: 'nope', durationFrames: 10 }, { jobs: 'jobs' }), (e) => e.status === 400 && /Unknown format/.test(e.message))
})
