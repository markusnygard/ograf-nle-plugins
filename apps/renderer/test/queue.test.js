// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The serial task queue: cancelling queued and running tasks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TaskQueue } from '../src/queue.js'

const tick = () => new Promise((r) => setTimeout(r, 5))

/** A task that runs until released or aborted. */
function blocker() {
	let release
	const done = new Promise((r) => (release = r))
	const fn = ({ signal }) =>
		new Promise((resolve, reject) => {
			signal.addEventListener('abort', () => reject(new Error('Render cancelled')))
			done.then(() => resolve('ok'))
		})
	return { fn, release }
}

test('cancel: a running task aborts, a queued one never starts, the next one runs', async () => {
	const q = new TaskQueue()
	const a = blocker()
	const ta = q.add('render', {}, a.fn)
	let bStarted = false
	const tb = q.add('render', {}, async () => ((bStarted = true), 'b'))
	const tc = q.add('render', {}, async () => 'c')
	await tick()
	assert.equal(ta.state, 'running')

	q.cancel(tb.id)
	assert.equal(tb.state, 'cancelled')
	q.cancel(ta.id)
	await tick()
	assert.equal(ta.state, 'cancelled')
	assert.equal(ta.error, 'Cancelled')
	await tick()
	assert.equal(tc.state, 'done')
	assert.equal(tc.result, 'c')
	assert.equal(bStarted, false)
	assert.equal(q.cancel('nope'), null)
})

test('a task that fails on its own is an error, not cancelled', async () => {
	const q = new TaskQueue()
	const t = q.add('render', {}, async () => {
		throw new Error('boom')
	})
	await tick()
	assert.deepEqual([t.state, t.error], ['error', 'boom'])
})
