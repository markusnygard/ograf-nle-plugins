// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Client for the OGraf renderer's localhost service (docs/design.md §4.4).
 * Environment-free: fetch, file reading and sleeping are injected, so it runs in UXP and in Node tests.
 */

const { lockIsLive } = require('./core.js')

/** Where the renderer writes service.json: next to config.json. */
function defaultConfigDir({ platform, homedir, appData }) {
	if (platform === 'win32') return joinPath(appData || joinPath(homedir, 'AppData', 'Roaming'), 'ograf-nle')
	if (platform === 'darwin') return joinPath(homedir, 'Library', 'Application Support', 'ograf-nle')
	return joinPath(homedir, '.config', 'ograf-nle')
}

/**
 * Where the packaged renderer is installed: the Media Composer installer's folder on Windows,
 * Applications on macOS (electron-builder's productName "OGraf Renderer").
 */
function defaultRendererApp({ platform, programFiles }) {
	if (platform === 'win32') return joinPath(programFiles || 'C:\\Program Files', 'OGraf NLE', 'Renderer', 'OGrafRenderer.exe')
	if (platform === 'darwin') return '/Applications/OGraf Renderer.app'
	return ''
}

function joinPath(...parts) {
	const sep = parts.some((p) => /\\/.test(p) || /^[a-z]:/i.test(p)) ? '\\' : '/'
	return parts.map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, ''))).join(sep)
}

class ServiceError extends Error {
	constructor(message, { status, code } = {}) {
		super(message)
		this.status = status
		this.code = code
	}
}

/**
 * opts.fetch      fetch implementation
 * opts.readText   async (absolutePath) => string
 * opts.configDir  folder holding service.json
 * opts.sleep      async (ms) => void
 */
function createClient({ fetch, readText, configDir, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
	let base = null
	let token = null

	async function readServiceInfo() {
		const file = joinPath(configDir, 'service.json')
		let text
		try {
			text = await readText(file)
		} catch (e) {
			throw new ServiceError(`The OGraf renderer is not running (no ${file}). Start "OGraf Renderer" and try again.`, { code: 'NOT_RUNNING' })
		}
		try {
			return JSON.parse(text)
		} catch {
			throw new ServiceError(`Could not read ${file}`, { code: 'BAD_INFO' })
		}
	}

	/** Find the service. Tries localhost first: Premiere's UXP has been reported to refuse fetches to IP addresses. */
	async function connect(attempt = 0) {
		const info = await readServiceInfo()
		const port = info.port || Number(/:(\d+)/.exec(info.url || '')?.[1])
		const candidates = [`http://localhost:${port}`, `http://127.0.0.1:${port}`]
		const errors = []
		let stale = false
		for (const url of candidates) {
			try {
				const res = await fetch(`${url}/api/health`)
				if (res.ok) {
					// A killed renderer leaves its service.json behind; a new one answers on the same port before
					// writing its own. Only use the token when the file is from the process that answers.
					const health = await Promise.resolve(res.json?.()).catch(() => null)
					if (health?.pid && info.pid && health.pid !== info.pid) {
						stale = true
						break
					}
					base = url
					token = info.token
					return { url, port, version: info.version, pid: info.pid }
				}
				errors.push(`${url}: HTTP ${res.status}`)
			} catch (e) {
				errors.push(`${url}: ${e.message}`)
			}
		}
		if (stale) {
			if (attempt >= 20) throw new ServiceError('The OGraf renderer is still starting. Try again in a moment.', { code: 'STARTING' })
			await sleep(300)
			return connect(attempt + 1)
		}
		throw new ServiceError(`The OGraf renderer did not answer (${errors.join('; ')}). Is it running?`, { code: 'UNREACHABLE' })
	}

	async function api(method, path, body, query = {}, retried = false) {
		if (!base) await connect()
		const qs = Object.entries(query)
			.filter(([, v]) => v !== undefined && v !== null && v !== '')
			.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
			.join('&')
		const url = `${base}${path}${qs ? `?${qs}` : ''}`
		const init = { method, headers: { 'X-Ograf-Token': token } }
		if (body !== undefined && method !== 'GET') {
			init.headers['Content-Type'] = 'application/json'
			init.body = JSON.stringify(body)
		}
		let res
		try {
			res = await fetch(url, init)
		} catch (e) {
			base = null // the renderer may have restarted on a new token; reconnect next time
			throw new ServiceError(`The OGraf renderer did not answer: ${e.message}`, { code: 'UNREACHABLE' })
		}
		let json = null
		try {
			json = await res.json()
		} catch {}
		if (res.status === 401) {
			base = null // the renderer restarted with a new token: read service.json again and retry once
			if (!retried) return api(method, path, body, query, true)
		}
		if (!res.ok) throw new ServiceError(json?.error || `HTTP ${res.status} for ${method} ${path}`, { status: res.status })
		return json
	}

	/** Poll a task until it ends. cancel() => true cancels it in the renderer and throws CANCELLED. */
	async function waitTask(taskId, { onProgress, intervalMs = 500, cancel = () => false } = {}) {
		for (;;) {
			if (cancel()) {
				await cancelTask(taskId).catch(() => {})
				throw new ServiceError('Render cancelled', { code: 'CANCELLED' })
			}
			const t = await api('GET', `/api/tasks/${taskId}`)
			onProgress?.(t)
			if (t.state === 'done') return t
			if (t.state === 'cancelled') throw new ServiceError('Render cancelled', { code: 'CANCELLED' })
			if (t.state === 'error') throw new ServiceError(t.error || 'Render failed')
			await sleep(intervalMs)
		}
	}

	async function cancelTask(taskId) {
		return api('POST', `/api/tasks/${taskId}/cancel`, {})
	}

	/**
	 * Wait until the editor window for a job has closed (its edit lock is gone or stale).
	 * Returns the job info at that point. cancel() => true stops waiting.
	 */
	async function waitEditorClosed(jobId, query, { intervalMs = 1000, cancel = () => false, onTick } = {}) {
		for (;;) {
			const info = await api('GET', `/api/jobs/${jobId}`, undefined, query)
			onTick?.(info)
			if (!lockIsLive(info.lock)) return info
			if (cancel()) throw new ServiceError('Stopped waiting for the editor', { code: 'CANCELLED' })
			await sleep(intervalMs)
		}
	}

	return { connect, api, waitTask, cancelTask, waitEditorClosed, get url() { return base } }
}

module.exports = { createClient, defaultConfigDir, defaultRendererApp, joinPath, ServiceError }
