// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Integration test: run the resident service (`serve`) and drive the HTTP API like the NLE plugins will.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { PNG } from 'pngjs'
import { makeZip } from '../../../packages/core/test/make-zip.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const LAUNCHER = path.join(here, '..', 'bin', 'ograf-render.js')
const FIXTURES = path.join(here, '..', '..', '..', 'fixtures', 'graphics')

let dir, proc, base, token

before(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ograf-svc-'))
	await fs.mkdir(path.join(dir, 'jobs'))
	// Never the user's own folders: "local" and the standalone Documents\OGraf default point here too
	// (the cleanup and the disk usage scan look at every jobs folder; they once archived real jobs).
	process.env.OGRAF_NLE_STANDALONE_DIR = path.join(dir, 'standalone')
	const config = {
		roots: { jobs: path.join(dir, 'jobs'), local: path.join(dir, 'local-jobs'), library: FIXTURES },
		defaultJobsRoot: 'jobs',
		libraryRoot: 'library',
		servicePort: 0, // random free port
		graphicFormats: { 'library:two-step': ['square'] },
	}
	await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config))
	proc = spawn(process.execPath, [LAUNCHER, 'serve', ...(process.env.TEST_DEBUG ? ['--verbose'] : [])], {
		env: { ...process.env, OGRAF_NLE_CONFIG: path.join(dir, 'config.json'), OGRAF_NLE_MACHINE_CONFIG: path.join(dir, 'no-machine-config.json'), OGRAF_DEBUG: '1' }, // debug routes: editor-eval
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	// Always drain: a full stderr pipe would block the service on its next write.
	let stderr = ''
	proc.stderr.on('data', (d) => {
		stderr = (stderr + d).slice(-4000)
		if (process.env.TEST_DEBUG) for (const l of String(d).split('\n')) if (l.includes('[teardown]') || l.includes('[timing]')) console.error('svc', l)
	})
	const ready = await new Promise((resolve, reject) => {
		let out = ''
		proc.stdout.on('data', (d) => {
			out += d
			const line = out.split('\n').find((l) => l.includes('"ready"') || l.includes('"error"'))
			if (line) resolve(JSON.parse(line))
		})
		proc.on('exit', (c) => reject(new Error(`service exited ${c}: ${stderr}`)))
		setTimeout(() => reject(new Error('service start timeout')), 30000)
	})
	assert.equal(ready.event, 'ready', ready.message)
	const info = JSON.parse(await fs.readFile(path.join(dir, 'service.json'), 'utf8'))
	base = info.url
	token = info.token
	assert.equal(base, ready.url)
})

after(() => proc?.kill())

async function api(method, p, body, { auth = true } = {}) {
	const res = await fetch(base + p, {
		method,
		headers: { ...(auth ? { 'X-Ograf-Token': token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	return { status: res.status, json: await res.json().catch(() => null) }
}

async function waitTask(id) {
	for (;;) {
		const { json } = await api('GET', `/api/tasks/${id}`)
		if (process.env.TEST_DEBUG) console.error('task', JSON.stringify(json).slice(0, 300))
		if (json.state === 'done') return json.result
		if (json.state === 'error') throw new Error(json.error)
		await new Promise((r) => setTimeout(r, 200))
	}
}

test('auth and health', async () => {
	assert.equal((await api('GET', '/api/health', null, { auth: false })).status, 200)
	assert.equal((await api('GET', '/api/config', null, { auth: false })).status, 401)
	assert.equal((await api('GET', '/api/config')).status, 200)
})

test('library lists fixtures with portable refs', async () => {
	const { json } = await api('GET', '/api/library')
	const refs = json.graphics.map((g) => g.ref).sort()
	assert.deepEqual(refs, ['library:headline', 'library:lower-third', 'library:realtime-only', 'library:self-timed', 'library:two-step'])
	assert.ok(json.graphics.every((g) => g.thumbnailUrl))
	assert.ok(json.graphics.every((g) => g.folder === ''), 'graphics at the library top level have no folder')
	const thumb = await fetch(base + json.graphics[0].thumbnailUrl)
	assert.equal(thumb.status, 200)
	assert.deepEqual(json.libraries.map((l) => [l.alias, l.available, l.graphics.length]), [['library', true, 5]])
})

test('library ?format: social formats list declared and config-enabled graphics only; plan refuses the rest', async () => {
	const refs = async (format) => (await api('GET', `/api/library?format=${format}`)).json.graphics.map((g) => g.ref).sort()
	assert.equal((await refs('1080i50')).length, 5, '16:9 lists everything')
	assert.deepEqual(await refs('1080x1080p50'), ['library:lower-third', 'library:two-step'], 'manifest declaration + config graphicFormats')
	assert.deepEqual(await refs('1080x1920p25'), ['library:lower-third'])
	const { json } = await api('GET', '/api/library?format=1080x1920p25')
	assert.equal(json.libraries[0].hidden, 4)
	assert.equal((await api('GET', '/api/library?format=720p60')).status, 400)

	const plan = await api('POST', '/api/plan', { ref: 'library:headline', format: '1080x1920p25', durationFrames: 25 })
	assert.equal(plan.status, 400)
	assert.match(plan.json.error, /not made for 1080x1920p25/)
	const ok = await api('POST', '/api/plan', { ref: 'library:two-step', format: '1080x1080p25', durationFrames: 25 })
	assert.equal(ok.status, 200, JSON.stringify(ok.json))
})

test('libraries: add a folder, list it, remove it', async () => {
	const extra = path.join(dir, 'Partner Graphics')
	await fs.cp(path.join(FIXTURES, 'lower-third'), path.join(extra, 'news', 'lt-copy'), { recursive: true })

	const add = await api('POST', '/api/libraries', { path: extra })
	assert.equal(add.status, 200, JSON.stringify(add.json))
	assert.equal(add.json.alias, 'lib-partner-graphics')

	let { json } = await api('GET', '/api/library')
	assert.deepEqual(json.libraries.map((l) => l.alias), ['library', 'lib-partner-graphics'])
	const g = json.libraries[1].graphics[0]
	assert.equal(g.ref, 'lib-partner-graphics:news/lt-copy')
	assert.equal(g.folder, 'news', 'the picker groups it under its folder')

	// A job made from it keeps working after the library is removed from the list.
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 10, graphic: g.ref })
	assert.equal(c.status, 200, JSON.stringify(c.json))
	assert.equal((await api('DELETE', '/api/libraries/lib-partner-graphics')).status, 200)
	;({ json } = await api('GET', '/api/library'))
	assert.deepEqual(json.libraries.map((l) => l.alias), ['library'])
	const r = await waitTask((await api('POST', `/api/jobs/${c.json.job.jobId}/render?jobs=jobs`, {})).json.id)
	assert.equal(r.revision, 'rev-0001')

	assert.equal((await api('POST', '/api/libraries', { path: path.join(dir, 'nope') })).status, 400)
})

test('draft job -> set graphic -> render -> edit -> revert', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 40 })
	assert.equal(c.status, 200, JSON.stringify(c.json))
	const id = c.json.job.jobId
	assert.equal(c.json.jobRef, `jobs:${id}`)

	// rendering a draft fails cleanly
	const draft = await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})
	await assert.rejects(waitTask(draft.json.id), /no graphic/)

	const p = await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { graphic: 'library:lower-third', data: { name: 'Anna', title: 'Reporter' } })
	assert.equal(p.json.job.graphic.id, 'ograf-nle-lower-third')

	const plan = await api('POST', '/api/plan?jobs=jobs', { ref: 'library:lower-third', format: '1080p25', durationFrames: 40 })
	assert.equal(plan.json.sampleCount, 40)

	const r1 = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	assert.equal(r1.revision, 'rev-0001')
	assert.equal(r1.info.data.name, 'Anna')

	await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { data: { name: 'Bertil', title: 'Reporter' } })
	const r2 = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	assert.equal(r2.revision, 'rev-0002')

	const rv = await api('POST', `/api/jobs/${id}/revert?jobs=jobs`, { revision: 'rev-0001' })
	assert.equal(rv.json.current, 'rev-0001')
	assert.equal(rv.json.job.data.name, 'Anna', 'job data restored from the revision')
	assert.equal(rv.json.revisions.length, 2)

	const frames = await fs.readdir(path.join(dir, 'jobs', id, 'rev-0001', 'frames'))
	assert.equal(frames.length, 40)
	await fs.access(path.join(dir, 'jobs', id, 'rev-0001', 'used')) // restoring marks the revision used

	// An NLE reports the frames its project uses (Premiere clip paths): those revisions are marked used.
	const used = await api('POST', '/api/revisions/used', {
		paths: [path.join(dir, 'jobs', id, 'rev-0002', 'frames', '000000.png'), path.join(dir, 'jobs', id, 'job.json'), 'C:\\nowhere\\x.png'],
	})
	assert.deepEqual(used.json, { marked: 1, restoring: [] }) // nothing archived (see the archive test)
	await fs.access(path.join(dir, 'jobs', id, 'rev-0002', 'used'))
	assert.equal((await api('POST', '/api/revisions/used', {})).status, 400)
	// security-test.md section 5: a revision outside this computer's jobs folders (a handed-over
	// project could name any server) is not touched; the same path's case doesn't matter on Windows.
	const outside = path.join(dir, 'elsewhere', '01OUTSIDEOUTSIDEOUTSIDE000', 'rev-0001')
	await fs.mkdir(outside, { recursive: true })
	await fs.writeFile(path.join(outside, 'render.json'), '{}')
	const rev1 = path.join(process.platform === 'win32' ? path.join(dir, 'jobs').toUpperCase() : path.join(dir, 'jobs'), id, 'rev-0001', 'frames', '000000.png')
	const out = await api('POST', '/api/revisions/used', { paths: [path.join(outside, 'frames', '000000.png'), rev1] })
	assert.deepEqual(out.json, { marked: 1, restoring: [] })
	await assert.rejects(fs.access(path.join(outside, 'used')), 'not marked outside the jobs folders')

	// Export to a folder: real copies, a readme, never overwriting an earlier export.
	const dest = path.join(dir, 'exports')
	const e1 = await api('POST', `/api/jobs/${id}/export?jobs=jobs`, { dest })
	assert.equal(e1.status, 200, JSON.stringify(e1.json))
	assert.equal(e1.json.frames, 40)
	assert.equal(path.basename(e1.json.dir), 'Lower third - Anna - rev-0001')
	const exported = await fs.readdir(e1.json.dir)
	assert.equal(exported.filter((f) => f.endsWith('.png')).length, 40)
	assert.ok(exported.includes('README.txt'))
	const e2 = await api('POST', `/api/jobs/${id}/export?jobs=jobs`, { dest, revision: 'rev-0002' })
	assert.equal(path.basename(e2.json.dir), 'Lower third - Bertil - rev-0002')
	const e3 = await api('POST', `/api/jobs/${id}/export?jobs=jobs`, { dest })
	assert.equal(path.basename(e3.json.dir), 'Lower third - Anna - rev-0001 (2)')
	// The exported frame is a copy: changing it must not touch the job.
	const src = path.join(dir, 'jobs', id, 'rev-0001', 'frames', '000020.png')
	await fs.writeFile(path.join(e1.json.dir, '000020.png'), 'x')
	assert.notEqual((await fs.stat(src)).size, 1)
})

test('security: graphics on their own origin, no token in URLs, paths and revisions checked', async () => {
	// The preview server: runtime and graphics only, no API; the API server no longer serves the runtime.
	const { json: cfg } = await api('GET', '/api/config')
	assert.notEqual(new URL(cfg.previewUrl).origin, new URL(base).origin)
	assert.equal((await fetch(`${cfg.previewUrl}/runtime/render.html`)).status, 200)
	assert.equal((await fetch(`${cfg.previewUrl}/api/health`)).status, 404)
	assert.equal((await fetch(`${base}/runtime/render.html`)).status, 404)
	assert.equal((await fetch(`${base}/api/config?token=${token}`)).status, 401, 'token only in the header')
	// Requests may only name configured folders: no absolute, network or ".." paths
	for (const jobs of [dir, '\\\\attacker\\share', 'jobs:..\\..']) assert.equal((await api('POST', `/api/jobs?jobs=${encodeURIComponent(jobs)}`, { format: '1080p25', durationFrames: 10 })).status, 400, jobs)
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 10 })
	const id = c.json.job.jobId
	for (const graphic of [path.join(FIXTURES, 'lower-third'), 'library:..\\..\\x']) assert.equal((await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { graphic })).status, 400, graphic)
	assert.equal((await api('POST', `/api/jobs/${id}/revert?jobs=jobs`, { revision: '..\\..\\x' })).status, 400)
	assert.equal((await api('POST', `/api/jobs/${id}/export?jobs=jobs`, { revision: '..\\..\\x', dest: dir })).status, 400)
	assert.equal((await api('POST', '/api/libraries', { path: '\\\\attacker\\share' })).status, 400)
	assert.equal((await api('POST', '/api/rundowns/import', { file: '\\\\attacker\\share\\x.spxpack' })).status, 400)
	// Open output folder: never anything but a real frames folder (a planted frames.cmd is not run)
	const jobDir = path.join(dir, 'jobs', id)
	await fs.mkdir(path.join(jobDir, 'rev-0001'))
	await fs.writeFile(path.join(jobDir, 'rev-0001', 'render.json'), '{}')
	await fs.writeFile(path.join(jobDir, 'rev-0001', 'frames.cmd'), '@exit')
	await fs.writeFile(path.join(jobDir, 'current'), 'rev-0001')
	assert.equal((await api('POST', `/api/jobs/${id}/reveal?jobs=jobs`, {})).status, 404)
})

test('cleanup: old revisions nothing used for revisionKeepDays are deleted in every jobs folder', async () => {
	const { cleanJobs } = await import('../src/cleanup.js')
	const { JobStore } = await import('@ograf-nle/core')
	const store = new JobStore(path.join(dir, 'jobs'))
	const { jobId } = await store.create({ graphic: { ref: 'x' }, format: '1080p25', durationFrames: 10 })
	for (let i = 0; i < 4; i++) {
		const r = await store.beginRevision(jobId)
		await fs.writeFile(path.join(r.dir, 'frame.png'), Buffer.alloc(1000))
		await store.commitRevision(jobId, r.name, { hash: `h${i}` })
	}
	const later = Date.now() + 8 * 24 * 3600_000
	const docs = path.join(dir, 'no-documents')
	const opts = { configPath: path.join(dir, 'config.json'), documentsJobs: docs }
	// Within 7 days: nothing goes
	assert.equal((await cleanJobs({ ...opts })).removed, 0)
	// An open editor (fresh lock) keeps the job as it is
	await fs.writeFile(path.join(store.jobDir(jobId), 'job.lock'), '{}')
	assert.equal((await cleanJobs({ ...opts, now: Date.now() + 60_000 })).removed, 0)
	await fs.rm(path.join(store.jobDir(jobId), 'job.lock'))
	// 8 days later: rev-0001 and rev-0002 go (rev-0003 is the one before current rev-0004)
	const r = await cleanJobs({ ...opts, now: later })
	assert.ok(r.removed >= 2 && r.bytes >= 2000, JSON.stringify(r))
	assert.deepEqual(await store.revisions(jobId), ['rev-0003', 'rev-0004'])
	// "Remove old renders" (editor): GET says what would go, POST removes all but the current one,
	// except what was used in the last day. Here: rev-0003 (8 days old by "later") is not old yet today.
	const job2 = await store.create({ graphic: { ref: 'x' }, format: '1080p25', durationFrames: 10 })
	for (let i = 0; i < 3; i++) {
		const r = await store.beginRevision(job2.jobId)
		await fs.writeFile(path.join(r.dir, 'frame.png'), Buffer.alloc(1000))
		await store.commitRevision(job2.jobId, r.name, { hash: `x${i}` })
		const t = new Date(Date.now() - 3 * 24 * 3600_000)
		await fs.utimes(path.join(r.dir.replace(/\.partial$/, ''), 'render.json'), t, t)
	}
	const cfg2 = JSON.parse(await fs.readFile(opts.configPath, 'utf8'))
	await fs.writeFile(path.join(dir, 'config-local.json'), JSON.stringify({ ...cfg2, roots: { ...cfg2.roots, local: path.join(dir, 'jobs') } }))
	const local = { configPath: path.join(dir, 'config-local.json'), documentsJobs: docs }
	const { removeOldRenders } = await import('../src/cleanup.js')
	const plan = await removeOldRenders({ ...local, dryRun: true })
	assert.ok(plan.removed >= 2, JSON.stringify(plan))
	assert.equal((await store.revisions(job2.jobId)).length, 3, 'dry run deletes nothing')
	await removeOldRenders(local)
	assert.deepEqual(await store.revisions(job2.jobId), ['rev-0003'])
	// revisionKeepDays: 0 keeps every revision
	const cfg = JSON.parse(await fs.readFile(opts.configPath, 'utf8'))
	await fs.writeFile(path.join(dir, 'config0.json'), JSON.stringify({ ...cfg, revisionKeepDays: 0 }))
	// (archiveDays: 0 here, or 38 days on every job in these folders would be archived: see the archive test)
	assert.equal((await cleanJobs({ configPath: path.join(dir, 'config0.json'), documentsJobs: docs, now: later + 30 * 24 * 3600_000, archiveDays: 0 })).removed, 0)
})

test('archive and restore: frames deleted, rendered again identically when an NLE uses them; disk usage; delete', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 12, tailFrames: 3, graphic: 'library:lower-third', data: { name: 'Archive me', title: 'T' } })
	const id = c.json.job.jobId
	const r = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	const rev = path.join(dir, 'jobs', id, r.revision)
	const frames = async () => {
		const names = (await fs.readdir(path.join(rev, 'frames'))).sort()
		return Promise.all(names.map(async (n) => [n, (await fs.readFile(path.join(rev, 'frames', n))).toString('base64')]))
	}
	const before = await frames()
	assert.equal(before.length, 15)

	// Disk usage lists it with its size
	const listed = async () => (await api('GET', '/api/disk-usage')).json.roots.flatMap((x) => x.jobs).find((j) => j.jobId === id)
	const u0 = await listed()
	assert.deepEqual([u0.jobsRef, u0.folder, u0.text, u0.archived, u0.busy, u0.bytes > 0], ['jobs', 'jobs', 'Archive me', false, false, true])
	// Each folder once, labelled: Documents\OGraf\Jobs isn't called "local" when "local" is elsewhere
	const roots = (await api('GET', '/api/disk-usage')).json.roots.map((x) => [x.jobsRef, x.label])
	assert.deepEqual(roots, [
		['jobs', 'jobs'],
		['local', 'local'],
		['local', 'Documents'],
	])
	// ...and the window's actions (?jobs=local) still find a graphic there
	const { JobStore: Store } = await import('@ograf-nle/core')
	const docJob = await new Store(path.join(dir, 'standalone', 'Jobs')).create({ graphic: { ref: 'library:lower-third' }, format: '1080p25', durationFrames: 5 })
	assert.equal((await api('GET', `/api/jobs/${docJob.jobId}?jobs=local`)).status, 200)
	assert.equal((await api('DELETE', `/api/jobs/${docJob.jobId}?jobs=local`)).status, 200)
	await assert.rejects(fs.access(path.join(dir, 'standalone', 'Jobs', docJob.jobId)))

	// Archive: frames gone, the job and its render.json stay; an open editor (fresh lock) refuses
	await fs.writeFile(path.join(dir, 'jobs', id, 'job.lock'), '{}')
	assert.equal((await api('POST', `/api/jobs/${id}/archive?jobs=jobs`, {})).status, 409)
	await fs.rm(path.join(dir, 'jobs', id, 'job.lock'))
	const a = await api('POST', `/api/jobs/${id}/archive?jobs=jobs`, {})
	assert.equal(a.status, 200, JSON.stringify(a.json))
	assert.deepEqual(a.json.archived, [r.revision])
	await assert.rejects(fs.access(path.join(rev, 'frames')))
	const u1 = await listed()
	assert.deepEqual([u1.archived, u1.bytes < u0.bytes], [true, true])

	// An NLE reports the project uses the archived frames: restored into the same folder, identical
	const used = await api('POST', '/api/revisions/used', { paths: [path.join(rev, 'frames', '000000.png'), 'C:/elsewhere/01AAAAAAAAAAAAAAAAAAAAAAAA/rev-0001/frames/000000.png'] })
	assert.equal(used.status, 200, JSON.stringify(used.json))
	assert.equal(used.json.restoring.length, 1, 'only in the jobs folders this computer is set up for')
	const restored = await waitTask(used.json.restoring[0].taskId)
	assert.deepEqual([restored.revision, restored.changed], [r.revision, false])
	assert.deepEqual(await frames(), before, 'the same frames, the same file names')
	const info = JSON.parse(await fs.readFile(path.join(rev, 'render.json'), 'utf8'))
	assert.deepEqual([info.hash, info.frames, info.tailFrames, typeof info.restoredAt], [r.info.hash, 15, 3, 'string'])
	await assert.rejects(fs.access(path.join(rev, 'archived')))
	assert.equal((await listed()).archived, false)
	assert.deepEqual((await api('POST', `/api/jobs/${id}/restore?jobs=jobs`, {})).json, { revision: r.revision, notArchived: true })

	// The disk usage window's Restore: archive, restore by hand
	await api('POST', `/api/jobs/${id}/archive?jobs=jobs`, {})
	const again = await api('POST', `/api/jobs/${id}/restore?jobs=jobs`, {})
	assert.equal(again.status, 200, JSON.stringify(again.json))
	await waitTask(again.json.taskId)
	assert.deepEqual(await frames(), before)

	// The cleanup archives graphics unused for archiveAfterDays (default 30). Dry runs: other tests'
	// jobs share this folder.
	const { JobStore } = await import('@ograf-nle/core')
	const store = new JobStore(path.join(dir, 'jobs'))
	const DAY = 24 * 3600_000
	assert.deepEqual((await store.archiveIdle(id, { afterDays: 30, now: Date.now() + 29 * DAY, dryRun: true })).archived, [])
	assert.deepEqual((await store.archiveIdle(id, { afterDays: 30, now: Date.now() + 31 * DAY, dryRun: true })).archived, [r.revision])
	const { cleanJobs } = await import('../src/cleanup.js')
	const opts = { configPath: path.join(dir, 'config.json'), documentsJobs: path.join(dir, 'no-documents'), dryRun: true }
	assert.ok((await cleanJobs({ ...opts, now: Date.now() + 31 * DAY })).archived >= 1)
	assert.equal((await cleanJobs({ ...opts, now: Date.now() + 31 * DAY, archiveDays: 0 })).archived, 0, '0: off')
	assert.equal(await store.isArchived(id, r.revision), false, 'dry run')

	// Delete for good
	assert.equal((await api('DELETE', `/api/jobs/${id}?jobs=jobs`)).status, 200)
	await assert.rejects(fs.access(path.join(dir, 'jobs', id)))
	assert.equal(await listed(), undefined)
	assert.equal((await api('DELETE', `/api/jobs/${id}?jobs=jobs`)).status, 404)
})

// security-test.md section 5: one workstation's tiny archiveAfterDays (or wrong clock) must not
// archive everyone's graphics in a shared jobs folder: there it waits at least 7 days.
test('cleanup: automatic archiving waits at least 7 days in a shared jobs folder', async () => {
	const { cleanJobs, sharedArchiveDays } = await import('../src/cleanup.js')
	const { JobStore } = await import('@ograf-nle/core')
	assert.deepEqual([sharedArchiveDays(1, 'nexis'), sharedArchiveDays(30, 'nexis'), sharedArchiveDays(0, 'nexis'), sharedArchiveDays(0.001, 'jobs'), sharedArchiveDays(1, 'local')], [7, 30, 0, 7, 1])
	const DAY = 24 * 3600_000
	const make = async (root) => {
		const store = new JobStore(root)
		const { jobId } = await store.create({ graphic: { ref: 'x' }, format: '1080p25', durationFrames: 5 })
		const r = await store.beginRevision(jobId)
		await fs.mkdir(path.join(r.dir, 'frames'))
		await store.commitRevision(jobId, r.name, { hash: 'h' })
		return { store, jobId, rev: r.name }
	}
	// Folders of their own: the cleanup archives every idle job in them
	const base = path.join(dir, 'archive-min')
	const config = { roots: { nexis: path.join(base, 'nexis'), local: path.join(base, 'local') }, jobsRoots: ['nexis', 'local'], defaultJobsRoot: 'nexis' }
	await fs.mkdir(base, { recursive: true })
	await fs.writeFile(path.join(base, 'config.json'), JSON.stringify(config))
	const shared = await make(config.roots.nexis)
	const local = await make(config.roots.local)
	const opts = { configPath: path.join(base, 'config.json'), documentsJobs: path.join(base, 'no-documents'), archiveDays: 1 }
	const archived = async (now) => {
		await cleanJobs({ ...opts, now })
		return [await shared.store.isArchived(shared.jobId, shared.rev), await local.store.isArchived(local.jobId, local.rev)]
	}
	assert.deepEqual(await archived(Date.now() + 2 * DAY), [false, true], '2 days: only this computer\'s own folder')
	assert.deepEqual(await archived(Date.now() + 8 * DAY), [true, true], '8 days: the shared one too')
	await fs.rm(base, { recursive: true, force: true })
})

// security-test.md R4: frame counts in render.json and job.json (shared jobs folder) get the API's
// limits before a restore or render plans anything.
test('security: planted frame counts in render.json and job.json are refused', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 5, graphic: 'library:lower-third', data: { name: 'Limits' } })
	const id = c.json.job.jobId
	const r = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	const jobDir = path.join(dir, 'jobs', id)
	assert.equal((await api('POST', `/api/jobs/${id}/archive?jobs=jobs`, {})).status, 200)
	const infoFile = path.join(jobDir, r.revision, 'render.json')
	const info = JSON.parse(await fs.readFile(infoFile, 'utf8'))
	await fs.writeFile(infoFile, JSON.stringify({ ...info, tailFrames: 2_000_000 }))
	const res = await api('POST', `/api/jobs/${id}/restore?jobs=jobs`, {})
	assert.equal(res.status, 200, JSON.stringify(res.json))
	await assert.rejects(waitTask(res.json.taskId), /render\.json: tailFrames must be 0 to 30000/)
	assert.deepEqual((await fs.readdir(path.join(jobDir, r.revision))).includes('frames'), false, 'nothing rendered')

	const jobFile = path.join(jobDir, 'job.json')
	await fs.writeFile(jobFile, JSON.stringify({ ...JSON.parse(await fs.readFile(jobFile, 'utf8')), durationFrames: 1e9 }))
	await assert.rejects(waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs&force=1`, {})).json.id), /job\.json: the length must be 1 to 360000/)

	// The API's own limit
	assert.equal((await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 360001, graphic: 'library:lower-third' })).status, 400)
	await api('DELETE', `/api/jobs/${id}?jobs=jobs`)
})

test('tail frames: transparent frames after the graphic, not exported, restored by revert', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 30, tailFrames: 20, graphic: 'library:lower-third', data: { name: 'Tail', title: 'T' } })
	assert.equal(c.status, 200, JSON.stringify(c.json))
	const id = c.json.job.jobId
	const r1 = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	assert.deepEqual([r1.info.frames, r1.info.graphicFrames, r1.info.tailFrames], [50, 30, 20])
	const framesDir = path.join(dir, 'jobs', id, r1.revision, 'frames')
	const files = (await fs.readdir(framesDir)).sort()
	assert.equal(files.length, 50)
	assert.equal(files.at(-1), '000049.png')
	const { PNG } = await import('pngjs')
	const tail = PNG.sync.read(await fs.readFile(path.join(framesDir, '000040.png')))
	assert.deepEqual([tail.width, tail.height], [1920, 1080])
	assert.ok(tail.data.every((b) => b === 0), 'tail frames are fully transparent')

	const e = await api('POST', `/api/jobs/${id}/export?jobs=jobs`, { dest: path.join(dir, 'tail-export') })
	assert.equal(e.json.frames, 30, 'export holds the graphic only')

	// A different tail is a different render; going back to no tail renders anew.
	await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { tailFrames: 0 })
	const r2 = await waitTask((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id)
	assert.equal(r2.info.frames, 30)
	const rv = await api('POST', `/api/jobs/${id}/revert?jobs=jobs`, { revision: r1.revision })
	assert.deepEqual([rv.json.job.durationFrames, rv.json.job.tailFrames], [30, 20])

	assert.equal((await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { tailFrames: -1 })).status, 400)
})

test('starting the app with no arguments opens a new graphic', async () => {
	const before = new Set(await fs.readdir(path.join(dir, 'jobs')))
	const second = spawn(process.execPath, [LAUNCHER], {
		env: { ...process.env, OGRAF_NLE_CONFIG: path.join(dir, 'config.json'), OGRAF_NLE_MACHINE_CONFIG: path.join(dir, 'no-machine-config.json') },
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	let out = ''
	second.stdout.on('data', (d) => (out += d))
	second.stderr.on('data', () => {})
	await new Promise((r) => second.on('exit', r))
	assert.match(out, /"forwarded":true/, 'second launch hands over to the running instance')
	let created = []
	for (let i = 0; i < 50 && !created.length; i++) {
		created = (await fs.readdir(path.join(dir, 'jobs'))).filter((f) => !before.has(f))
		if (!created.length) await new Promise((r) => setTimeout(r, 100))
	}
	assert.equal(created.length, 1, 'a draft job was created in the default jobs root')
	const job = JSON.parse(await fs.readFile(path.join(dir, 'jobs', created[0], 'job.json'), 'utf8'))
	assert.equal(job.graphic, null)
	assert.equal(job.format, '1080i50')
	assert.equal(job.durationFrames, 250)
})

test('supersede: a newer render of the same job cancels the running one; only the latest is kept', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 200, graphic: 'library:lower-third', data: { name: 'Old' } })
	const id = c.json.job.jobId
	const first = (await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json
	// Without supersede the running task is returned as is.
	assert.equal((await api('POST', `/api/jobs/${id}/render?jobs=jobs`, {})).json.id, first.id)

	await api('PATCH', `/api/jobs/${id}?jobs=jobs`, { durationFrames: 30, data: { name: 'New' } })
	const second = (await api('POST', `/api/jobs/${id}/render?jobs=jobs`, { supersede: true })).json
	assert.notEqual(second.id, first.id)
	const r = await waitTask(second.id)
	assert.equal((await api('GET', `/api/tasks/${first.id}`)).json.state, 'cancelled')

	const info = (await api('GET', `/api/jobs/${id}?jobs=jobs`)).json
	assert.equal(info.current, r.revision)
	assert.equal(info.render.frames, 30)
	assert.deepEqual(info.render.data, { name: 'New' })
	assert.equal(info.revisions.length, 1, 'the cancelled render left no revision behind')

	// Cancelling a finished task changes nothing.
	assert.equal((await api('POST', `/api/tasks/${second.id}/cancel`, {})).json.state, 'done')
	assert.equal((await api('POST', '/api/tasks/01AAAAAAAAAAAAAAAAAAAAAAAA/cancel', {})).status, 404)
})

test('timeline frame: shown as the editor background, deleted when the editor closes', async () => {
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 25 })
	const id = c.json.job.jobId
	const bgDir = path.join(os.tmpdir(), 'ograf-nle', 'backgrounds')
	await fs.mkdir(bgDir, { recursive: true })
	const png = new PNG({ width: 64, height: 36 })
	png.data.fill(200)
	const frame = path.join(bgDir, `ograf-bg-${crypto.randomBytes(8).toString('hex')}.png`)
	await fs.writeFile(frame, PNG.sync.write(png))
	const other = path.join(dir, 'not-a-frame.png') // outside the backgrounds folder: refused, left alone
	await fs.writeFile(other, PNG.sync.write(png))

	const refused = await api('POST', `/api/jobs/${id}/edit?jobs=jobs`, { closeWhenDone: true, background: other })
	assert.equal(refused.status, 200)
	assert.equal(refused.json.background, false)
	assert.equal((await api('GET', `/api/jobs/${id}/background`)).status, 404)
	// Already open: a frame given now isn't shown, and the renderer doesn't keep it.
	const late = await api('POST', `/api/jobs/${id}/edit?jobs=jobs`, { closeWhenDone: true, background: frame })
	assert.equal(late.json.background, false)
	await assert.rejects(fs.stat(frame))
	await fs.stat(other)
	await closeEditor(id)

	await fs.writeFile(frame, PNG.sync.write(png))
	const opened = await api('POST', `/api/jobs/${id}/edit?jobs=jobs`, { closeWhenDone: true, background: frame })
	assert.equal(opened.json.background, true)
	const img = await fetch(`${base}/api/jobs/${id}/background`, { headers: { 'X-Ograf-Token': token } })
	assert.equal(img.status, 200)
	assert.equal(img.headers.get('content-type'), 'image/png')
	assert.equal((await fetch(`${base}/api/jobs/${id}/background?token=${token}`)).status, 401, 'the token is never accepted in a URL')
	assert.equal(await editorEval(id, `new Promise(r => { const t = Date.now(); (function w() { const v = document.getElementById('bg').value; if (v === 'timeline' || Date.now() - t > 15000) r(v); else setTimeout(w, 100) })() })`), 'timeline')
	assert.match(await editorEval(id, `document.getElementById('viewport').style.backgroundImage`), /blob:/)
	assert.doesNotMatch(await editorEval(id, `location.href`), /token/, 'the token is removed from the address')
	// "Show editor" again with the same frame: still ours.
	assert.equal((await api('POST', `/api/jobs/${id}/edit?jobs=jobs`, { closeWhenDone: true, background: frame })).json.background, true)

	await closeEditor(id)
	await assert.rejects(fs.stat(frame), 'deleted with the editor')
	assert.equal((await api('GET', `/api/jobs/${id}/background`)).status, 404)
})

test('rundowns: import an SPX pack, list it, mark an item used', async () => {
	const item = (itemID, nick, name) => ({
		itemID,
		steps: 1,
		DataFields: [
			{ field: 'comment', ftype: 'textfield', value: nick },
			{ field: 'name', ftype: 'textfield', value: name },
		],
		ografProps: { id: 'ograf-nle-lower-third', version: '1.0.0' },
		relpath: '/somewhere/lower-third.ograf.json',
	})
	const pack = path.join(dir, 'show.spxpack')
	await fs.writeFile(
		pack,
		makeZip({
			'metadata.json': '{"author":"test"}',
			'DATAROOT/Show/data/A.json': JSON.stringify({ project: 'Show', rundown: 'A', templates: [item('1', '[ Item nickname ]', 'Anna'), item('2', 'Guest', 'Ben')] }),
		})
	)
	const imp = await api('POST', '/api/rundowns/import', { file: pack })
	assert.equal(imp.status, 200, JSON.stringify(imp.json))
	assert.equal(imp.json.rundowns.length, 1)
	const { id, items, missing, jobsRef } = imp.json.rundowns[0]
	assert.deepEqual([id, items, missing, jobsRef], ['spx-show-a', 2, 0, 'jobs'])

	const list = await api('GET', '/api/rundowns')
	assert.deepEqual(
		// Only ours: the "local" jobs root is always listed and may hold the machine's real imports.
		list.json.rundowns.filter((r) => r.jobsRef === 'jobs').map((r) => [r.id, r.title, r.items]),
		[['spx-show-a', 'Show / A', 2]]
	)
	const got = await api('GET', `/api/rundowns/${id}`)
	assert.deepEqual(
		got.json.rundown.items.map((i) => [i.name, i.graphic.ref, i.data.name]),
		[
			['Anna', 'library:lower-third', 'Anna'],
			['Guest', 'library:lower-third', 'Ben'],
		]
	)
	const used = await api('POST', `/api/rundowns/${id}/used`, { itemId: '2', jobsRef: 'jobs', jobId: '01AAAAAAAAAAAAAAAAAAAAAAAA' })
	assert.equal(used.status, 200, JSON.stringify(used.json))
	assert.equal(used.json.item.used.length, 1)

	// In the editor: the rundown is a section of the picker; picking item 2 and saving gives the job
	// its graphic and texts, and ticks the item.
	const job = (await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 50 })).json.job.jobId
	assert.equal((await api('POST', `/api/jobs/${job}/edit?jobs=jobs`, { closeWhenDone: true })).status, 200)
	const waitFor = (expr) =>
		editorEval(job, `new Promise(r => { const t = Date.now(); (function w() { let v; try { v = ${expr} } catch {} if (v || Date.now() - t > 20000) r(!!v); else setTimeout(w, 100) })() })`)
	assert.equal(await waitFor(`document.querySelectorAll('#picker:not([hidden]) .rd-item').length === 2`), true, 'rundown items in the picker')
	assert.equal(await editorEval(job, `[...document.querySelectorAll('.rd-item .rd-name')].map(e => e.textContent).join('|')`), 'Anna|Guest')
	// Every rundown (the machine's own "local" imports may be listed too) has a Remove button.
	assert.equal(await editorEval(job, `[...document.querySelectorAll('.rundown')].every(s => s.querySelector('.lib-tools button.danger')?.textContent === 'Remove')`), true, 'rundowns can be removed')
	await editorEval(job, `document.querySelectorAll('.rd-item')[1].click(); true`)
	assert.equal(await waitFor(`document.getElementById('status').textContent.includes('Guest') && !document.getElementById('save').disabled`), true, 'graphic loaded')
	await editorEval(job, `document.getElementById('save').click(); true`)
	let info
	for (let i = 0; i < 200; i++) {
		info = (await api('GET', `/api/jobs/${job}?jobs=jobs`)).json
		if (info.current && info.lock == null) break
		await new Promise((r) => setTimeout(r, 150))
	}
	assert.equal(info.job.graphic.ref, 'library:lower-third')
	assert.equal(info.job.data.name, 'Ben')
	const ticked = (await api('GET', `/api/rundowns/${id}`)).json.rundown.items.find((i) => i.itemId === '2')
	assert.ok(ticked.used.some((u) => u.jobId === job && u.jobsRef === 'jobs'), JSON.stringify(ticked.used))

	assert.equal((await api('POST', '/api/rundowns/import', { file: path.join(dir, 'missing.spxpack') })).status, 404)
	await fs.writeFile(path.join(dir, 'bad.spxpack'), 'not a zip, not a zip, not a zip')
	const bad = await api('POST', '/api/rundowns/import', { file: path.join(dir, 'bad.spxpack') })
	assert.equal(bad.status, 400)
	assert.match(bad.json.error, /Not an SPX pack/)
	assert.equal((await api('GET', '/api/rundowns/nope')).status, 404)
	assert.equal((await api('POST', `/api/rundowns/${id}/used`, { itemId: '9', jobId: 'x' })).status, 404)
	// Resolve titles, written in the jobs folder outside the rundown's own (which Remove deletes).
	assert.equal((await api('POST', '/api/rundowns/nope/resolve-bin', {})).status, 404)
	assert.equal((await api('POST', `/api/rundowns/${id}/resolve-bin`, { format: '720p' })).status, 400)
	assert.equal((await api('POST', `/api/rundowns/${id}/resolve-bin`, { seconds: 0 })).status, 400)
	const bin = await api('POST', `/api/rundowns/${id}/resolve-bin?jobs=jobs`, {})
	assert.equal(bin.status, 200, JSON.stringify(bin.json))
	assert.equal(bin.json.titles.length + bin.json.skipped.length, 2)
	if (bin.json.dir) assert.equal(path.dirname(bin.json.dir), path.join(dir, 'jobs', 'resolve-titles', id))
	const old = await api('POST', `/api/rundowns/${id}/resolve-titles`, {})
	assert.equal(old.status, 410)
	assert.match(old.json.error, /Install the script from the same release/)

	// Remove: gone from the list and the jobs folder; the graphic made from it still has its graphic.
	const rm = await api('DELETE', `/api/rundowns/${id}?jobs=jobs`)
	assert.equal(rm.status, 200, JSON.stringify(rm.json))
	assert.deepEqual([rm.json.jobsRef, rm.json.keptTemplates], ['jobs', false])
	assert.deepEqual((await api('GET', '/api/rundowns')).json.rundowns.filter((r) => r.jobsRef === 'jobs'), [])
	await assert.rejects(fs.stat(path.join(dir, 'jobs', 'rundowns', id)), { code: 'ENOENT' })
	if (bin.json.dir) assert.ok(await fs.stat(bin.json.dir), 'titles placed in Resolve keep their files')
	assert.equal((await api('GET', `/api/jobs/${job}?jobs=jobs`)).json.job.graphic.ref, 'library:lower-third')
	assert.equal((await api('DELETE', `/api/rundowns/${id}?jobs=jobs`)).status, 404)
	assert.equal((await api('DELETE', '/api/rundowns/..%2Fevil')).status, 404)
})

test('render in the background: Save closes the editor at once, render.pending until the render is done', async () => {
	const job = (await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 200, graphic: 'library:lower-third', data: { name: 'Bg' } })).json.job.jobId
	const marker = path.join(dir, 'jobs', job, 'render.pending')
	const opened = await api('POST', `/api/jobs/${job}/edit?jobs=jobs`, { closeWhenDone: true, renderInBackground: true })
	assert.equal(opened.json.renderInBackground, true)
	assert.equal(
		await editorEval(job, `new Promise(r => { const t = Date.now(); (function w() { const b = document.getElementById('save'); if (!b.disabled || Date.now() - t > 20000) r(!b.disabled); else setTimeout(w, 100) })() })`),
		true
	)
	await editorEval(job, `document.getElementById('save').click(); true`)

	// The editor is gone (lock released) while the render still runs, and the marker says so.
	let info
	for (let i = 0; i < 100 && (info = (await api('GET', `/api/jobs/${job}?jobs=jobs`)).json).lock != null; i++) await new Promise((r) => setTimeout(r, 100))
	assert.equal(info.lock, null, 'editor closed')
	assert.equal(info.current, null, 'closed before the render was done')
	await fs.stat(marker)

	for (let i = 0; i < 300 && !(info = (await api('GET', `/api/jobs/${job}?jobs=jobs`)).json).current; i++) await new Promise((r) => setTimeout(r, 100))
	assert.equal(info.render.frames, 200)
	await new Promise((r) => setTimeout(r, 200))
	await assert.rejects(fs.stat(marker), 'marker removed when the render is done')
})

test('renders wait while the NLE plays (nle-playing touched), then go on', async () => {
	const job = (await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 150, graphic: 'library:lower-third', data: { name: 'Play' } })).json.job.jobId
	const signal = path.join(dir, 'nle-playing')
	const touch = () => fs.writeFile(signal, '')
	await touch()
	const playing = setInterval(touch, 300)
	try {
		const task = (await api('POST', `/api/jobs/${job}/render?jobs=jobs`, {})).json
		await new Promise((r) => setTimeout(r, 1500))
		const a = (await api('GET', `/api/tasks/${task.id}`)).json
		await new Promise((r) => setTimeout(r, 1500))
		const b = (await api('GET', `/api/tasks/${task.id}`)).json
		assert.equal(a.state, 'running')
		assert.equal(b.progress.done, a.progress.done, 'no progress while playing')
		clearInterval(playing)
		const r = await waitTask(task.id)
		assert.equal(r.info.frames, 150)
	} finally {
		clearInterval(playing)
		await fs.rm(signal, { force: true })
	}
})

async function editorEval(id, js) {
	const r = await api('POST', `/api/debug/editor-eval?job=${id}`, { js })
	assert.equal(r.status, 200, JSON.stringify(r.json))
	return r.json.result
}

async function closeEditor(id) {
	await editorEval(id, 'setTimeout(() => window.close(), 50); true')
	// The editor holds the job's lock while open (no editor-eval here: it can hang on a closing window).
	for (let i = 0; i < 100; i++) {
		await new Promise((r) => setTimeout(r, 100))
		if ((await api('GET', `/api/jobs/${id}?jobs=jobs`)).json.lock == null) break
	}
	await new Promise((r) => setTimeout(r, 300)) // the window's 'closed' handler deletes the frame
}

test('bad input is rejected', async () => {
	assert.equal((await api('GET', '/api/jobs/01AAAAAAAAAAAAAAAAAAAAAAAA?jobs=jobs')).status, 404)
	const c = await api('POST', '/api/jobs?jobs=jobs', { format: '1080p25', durationFrames: 10 })
	const bad = await api('PATCH', `/api/jobs/${c.json.job.jobId}?jobs=jobs`, { durationFrames: -3 })
	assert.equal(bad.status, 400)
	assert.equal((await api('POST', '/api/jobs?jobs=jobs', { format: 'nope', durationFrames: 10 })).status, 400)
})
