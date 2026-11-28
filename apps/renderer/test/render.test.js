// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Integration tests: run the real Electron renderer on the fixture graphics.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const LAUNCHER = path.join(here, '..', 'bin', 'ograf-render.js')
const FIXTURES = path.join(here, '..', '..', '..', 'fixtures', 'graphics')

function ogr(...args) {
	return new Promise((resolve, reject) => {
		const p = spawn(process.execPath, [LAUNCHER, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
		let out = ''
		let err = ''
		p.stdout.on('data', (d) => (out += d))
		p.stderr.on('data', (d) => (err += d))
		p.on('exit', (code) => {
			const events = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
			const last = events.at(-1)
			if (code !== 0) reject(new Error(`exit ${code}: ${last?.message ?? err}`))
			else resolve(last)
		})
	})
}

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'ograf-render-'))
const read = async (p) => PNG.sync.read(await fs.readFile(p))
const maxAlpha = (png) => {
	let m = 0
	for (let i = 3; i < png.data.length; i += 4) if (png.data[i] > m) m = png.data[i]
	return m
}
const pngs = async (dir) => (await fs.readdir(dir)).filter((f) => f.endsWith('.png')).sort()

test('1080p25: transparent in/out, opaque hold, correct size', async () => {
	const out = await tmp()
	const r = await ogr('adhoc', '--graphic', path.join(FIXTURES, 'lower-third'), '--out', out, '--format', '1080p25', '--duration', '75')
	assert.equal(r.event, 'done')
	const files = await pngs(path.join(out, 'frames'))
	assert.equal(files.length, 75)
	const first = await read(path.join(out, 'frames', files[0]))
	const mid = await read(path.join(out, 'frames', files[37]))
	const last = await read(path.join(out, 'frames', files.at(-1)))
	assert.equal(first.width, 1920)
	assert.equal(first.height, 1080)
	assert.equal(maxAlpha(first), 0, 'first frame is fully transparent')
	assert.equal(maxAlpha(mid), 255, 'hold has opaque pixels')
	assert.equal(maxAlpha(last), 0, 'out-animation finishes on the last frame')
})

test('social formats: vertical and square render at their size; undeclared graphics are refused', async () => {
	for (const [format, w, h] of [
		['1080x1920p25', 1080, 1920],
		['1080x1080p50', 1080, 1080],
	]) {
		const out = await tmp()
		await ogr('adhoc', '--graphic', path.join(FIXTURES, 'lower-third'), '--out', out, '--format', format, '--duration', '50')
		const files = await pngs(path.join(out, 'frames'))
		assert.equal(files.length, 50)
		const mid = await read(path.join(out, 'frames', files[25]))
		assert.deepEqual([mid.width, mid.height], [w, h], format)
		assert.equal(maxAlpha(mid), 255, `${format}: the graphic is visible`)
	}
	// headline declares nothing: 16:9 only, so a vertical job won't render.
	const root = await tmp()
	const { jobId } = await ogr('create', '--jobs', root, '--graphic', path.join(FIXTURES, 'headline'), '--format', '1080x1920p25', '--duration', '10')
	await assert.rejects(ogr('render', '--jobs', root, '--job', jobId), /not made for 1080x1920p25/)
})

test('1080i50: fields + woven frames, rows from correct field', async () => {
	const out = await tmp()
	await ogr('adhoc', '--graphic', path.join(FIXTURES, 'headline'), '--out', out, '--format', '1080i50', '--duration', '20')
	const fields = await pngs(path.join(out, 'fields'))
	const frames = await pngs(path.join(out, 'frames'))
	assert.equal(fields.length, 40)
	assert.equal(frames.length, 20)
	let sawMotion = false
	for (let f = 0; f < frames.length; f++) {
		const [a, b, w] = await Promise.all([
			read(path.join(out, 'fields', fields[2 * f])),
			read(path.join(out, 'fields', fields[2 * f + 1])),
			read(path.join(out, 'frames', frames[f])),
		])
		const stride = a.width * 4
		for (let y = 0; y < a.height; y++) {
			const src = y % 2 === 0 ? a : b // upper field first
			assert.ok(w.data.subarray(y * stride, (y + 1) * stride).equals(src.data.subarray(y * stride, (y + 1) * stride)), `frame ${f} row ${y}`)
		}
		if (!a.data.equals(b.data)) sawMotion = true
	}
	assert.ok(sawMotion, 'fields differ during animation')
})

test('jobs: render, reuse, edit, revert', async () => {
	const root = await tmp()
	const g = path.join(FIXTURES, 'lower-third')
	const { jobId } = await ogr('create', '--jobs', root, '--graphic', g, '--format', '1080p25', '--duration', '30', '--data', '{"name":"A"}')
	const r1 = await ogr('render', '--jobs', root, '--job', jobId)
	assert.deepEqual([r1.revision, r1.reused], ['rev-0001', false])
	const r2 = await ogr('render', '--jobs', root, '--job', jobId)
	assert.deepEqual([r2.revision, r2.reused], ['rev-0001', true])
	const r3 = await ogr('update', '--jobs', root, '--job', jobId, '--data', '{"name":"B"}', '--render')
	assert.deepEqual([r3.revision, r3.reused], ['rev-0002', false])
	const r4 = await ogr('update', '--jobs', root, '--job', jobId, '--data', '{"name":"A"}', '--render')
	assert.deepEqual([r4.revision, r4.reused], ['rev-0001', true])
	assert.equal((await fs.readFile(path.join(root, jobId, 'current'), 'utf8')).trim(), 'rev-0001')
	assert.equal((await pngs(path.join(root, jobId, 'rev-0001', 'frames'))).length, 30)
})

test('self-timed graphic: detected, held until the out marker', async () => {
	const g = path.join(FIXTURES, 'self-timed')
	const probe = await ogr('probe', '--graphic', g)
	assert.equal(probe.timing.mode, 'self-timed')
	assert.equal(probe.timing.holdAt, 960)
	assert.equal(probe.timing.outStart, 1000)

	const out = await tmp()
	const r = await ogr('adhoc', '--graphic', g, '--out', out, '--format', '1080p25', '--duration', '100', '--out-frame', '60')
	assert.equal(r.outAt, 2400)
	const frame = (i) => read(path.join(out, 'frames', `${String(i).padStart(6, '0')}.png`))
	assert.equal(maxAlpha(await frame(0)), 0)
	assert.equal(maxAlpha(await frame(50)), 255, 'held on screen long after its own 1.5 s timeline')
	assert.equal(maxAlpha(await frame(59)), 255, 'still on screen just before the out marker')
	assert.ok(maxAlpha(await frame(65)) < 255, 'fading out after the marker')
	assert.equal(maxAlpha(await frame(99)), 0, 'gone at the end')
})

test('scheduled graphic: out marker moves the out-animation', async () => {
	const out = await tmp()
	const r = await ogr('adhoc', '--graphic', path.join(FIXTURES, 'lower-third'), '--out', out, '--format', '1080p25', '--duration', '100', '--out-frame', '40')
	assert.equal(r.outAt, 1600)
	const frame = (i) => read(path.join(out, 'frames', `${String(i).padStart(6, '0')}.png`))
	assert.equal(maxAlpha(await frame(39)), 255)
	assert.equal(maxAlpha(await frame(70)), 0, 'out-animation (0.7 s) finished well before the end')
})

test('two-step graphic: continue at the step marker', async () => {
	const out = await tmp()
	const r = await ogr('adhoc', '--graphic', path.join(FIXTURES, 'two-step'), '--out', out, '--format', '1080p25', '--duration', '100', '--steps', '50')
	assert.deepEqual(
		r.schedule.map((s) => [s.timestamp, s.action.type, s.action.params.delta ?? null]),
		[
			[0, 'playAction', null],
			[2000, 'playAction', 1],
			[3360, 'stopAction', null],
		]
	)
	// The title line (step 2) sits in the lower part of the graphic: compare a row band before/after the step.
	const titleRows = async (i) => {
		const png = await read(path.join(out, 'frames', `${String(i).padStart(6, '0')}.png`))
		let max = 0
		for (let y = 905; y < 945; y++) for (let x = 140; x < 500; x++) max = Math.max(max, png.data[(y * png.width + x) * 4 + 3])
		return max
	}
	assert.equal(await titleRows(45), 0, 'no title line before the step marker')
	assert.equal(await titleRows(70), 255, 'title line after "continue"')
})

test('realtime-only graphic: virtual clock, deterministic, follows the schedule', async () => {
	const g = path.join(FIXTURES, 'realtime-only')
	const [outA, outB] = [await tmp(), await tmp()]
	const r = await ogr('adhoc', '--graphic', g, '--out', outA, '--format', '1080p25', '--duration', '125', '--out-frame', '100')
	assert.equal(r.timing.mode, 'emulated')
	await ogr('adhoc', '--graphic', g, '--out', outB, '--format', '1080p25', '--duration', '125', '--out-frame', '100')
	const files = await pngs(path.join(outA, 'frames'))
	for (const f of files) {
		const [a, b] = await Promise.all([fs.readFile(path.join(outA, 'frames', f)), fs.readFile(path.join(outB, 'frames', f))])
		assert.ok(a.equals(b), `frame ${f} identical in both renders`)
	}
	const frame = (i) => read(path.join(outA, 'frames', `${String(i).padStart(6, '0')}.png`))
	// Progress bar (rAF + performance.now, 0 -> 588 px over 3 s) measured on its row.
	const barWidth = async (i) => {
		const png = await frame(i)
		let w = 0
		for (let y = 0; y < png.height; y++) {
			let run = 0
			for (let x = 0; x < png.width; x++) {
				const o = (y * png.width + x) * 4
				run = png.data[o] > 240 && png.data[o + 1] > 200 && png.data[o + 2] < 120 && png.data[o + 3] === 255 ? run + 1 : 0
				w = Math.max(w, run)
			}
		}
		return w
	}
	const [w25, w50] = [await barWidth(25), await barWidth(50)]
	assert.ok(Math.abs(w25 - 196) <= 3, `bar at 1.0 s is a third (${w25})`)
	assert.ok(Math.abs(w50 - 392) <= 3, `bar at 2.0 s is two thirds (${w50})`)
	assert.equal(maxAlpha(await frame(60)), 255, 'on screen in the hold')
	assert.equal(maxAlpha(await frame(124)), 0, 'out-transition (0.5 s) after the out marker at 4 s is finished')
})

test('rejects graphics that support neither real-time nor non-real-time', async () => {
	const dir = await tmp()
	const src = path.join(FIXTURES, 'lower-third')
	await fs.cp(src, dir, { recursive: true })
	const mf = path.join(dir, 'lower-third.ograf.json')
	const m = JSON.parse(await fs.readFile(mf, 'utf8'))
	m.supportsNonRealTime = false
	m.supportsRealTime = false
	await fs.writeFile(mf, JSON.stringify(m))
	await assert.rejects(ogr('create', '--jobs', await tmp(), '--graphic', dir, '--format', '1080p25', '--duration', '5'), /neither real-time nor non-real-time/)
})
