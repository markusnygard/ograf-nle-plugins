// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { ulid } from '@ograf-nle/core'

/**
 * Serial task queue (one render at a time keeps GPU/CPU use predictable).
 * Tasks are kept in memory for polling: { id, state, progress, result, error }.
 * state: queued | running | done | error | cancelled
 */
export class TaskQueue {
	constructor({ keep = 200 } = {}) {
		this.tasks = new Map()
		this.queue = []
		this.running = false
		this.keep = keep
		this.listeners = new Set()
		this.controllers = new Map() // task id -> AbortController
	}

	/** fn({ onProgress, signal }) -> Promise<result>. signal aborts when the task is cancelled. */
	add(kind, meta, fn) {
		const task = { id: ulid(), kind, meta, state: 'queued', progress: { done: 0, total: 0 }, result: null, error: null, created: Date.now() }
		this.tasks.set(task.id, task)
		this.controllers.set(task.id, new AbortController())
		this.queue.push({ task, fn })
		this._trim()
		this._emit(task)
		this._next()
		return task
	}

	get(id) {
		return this.tasks.get(id) || null
	}

	/** Cancel a queued task (it never starts) or a running one (its signal aborts). Returns the task, or null. */
	cancel(id) {
		const task = this.tasks.get(id)
		if (!task) return null
		if (task.state === 'queued') {
			this.queue = this.queue.filter((q) => q.task.id !== id)
			this._finish(task, 'cancelled', 'Cancelled')
		} else if (task.state === 'running') {
			this.controllers.get(id)?.abort()
		}
		return task
	}

	_finish(task, state, error = null) {
		task.state = state
		task.error = error
		task.finished = Date.now()
		this.controllers.delete(task.id)
		this._emit(task)
	}

	/** Most recent task for a given meta key/value that is not finished. */
	findActive(pred) {
		for (const t of this.tasks.values()) if ((t.state === 'queued' || t.state === 'running') && pred(t)) return t
		return null
	}

	onChange(cb) {
		this.listeners.add(cb)
		return () => this.listeners.delete(cb)
	}

	_emit(task) {
		for (const cb of this.listeners) {
			try {
				cb(task)
			} catch {}
		}
	}

	async _next() {
		if (this.running) return
		const item = this.queue.shift()
		if (!item) return
		this.running = true
		const { task, fn } = item
		task.state = 'running'
		task.started = Date.now()
		this._emit(task)
		const signal = this.controllers.get(task.id)?.signal
		try {
			task.result = await fn({
				onProgress: (p) => {
					task.progress = p
					this._emit(task)
				},
				signal,
			})
			this._finish(task, 'done')
		} catch (e) {
			if (signal?.aborted) this._finish(task, 'cancelled', 'Cancelled')
			else this._finish(task, 'error', e.message)
		}
		this.running = false
		this._next()
	}

	_trim() {
		if (this.tasks.size <= this.keep) return
		for (const [id, t] of this.tasks) {
			if (this.tasks.size <= this.keep) break
			if (t.state === 'done' || t.state === 'error') this.tasks.delete(id)
		}
	}
}
