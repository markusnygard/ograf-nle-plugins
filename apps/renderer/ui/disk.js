// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The disk usage window: every graphic in the jobs folders this computer can reach, by size and
// last use. Archive deletes a graphic's frames and keeps what is needed to render them again; a
// project that uses it gets it back automatically (the NLE reports it, the renderer restores it).

// The token comes in the address once and is taken out of it at once, as in the editor: an address
// can end up in history and logs (the API accepts the token only in a header).
const params = new URLSearchParams(location.search)
const token = (() => {
	let t = params.get('token')
	try {
		if (t) sessionStorage.setItem('ograf.token', t)
		else t = sessionStorage.getItem('ograf.token') // a reload
	} catch {}
	params.delete('token')
	history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`)
	return t
})()
const $ = (id) => document.getElementById(id)
const DAY = 24 * 3600_000

let roots = []
let jobs = []
let archiveDays = 30
const selected = new Set() // "jobsRef|jobId"
let sort = { key: 'bytes', asc: false }

const keyOf = (j) => `${j.folder}|${j.jobId}`
const stateOf = (j) => (j.busy ? 'In use' : j.archived ? 'Archived' : j.archivedRevisions ? 'Partly archived' : '')

async function api(method, path) {
	const res = await fetch(new URL(path, location.origin), { method, headers: { 'X-Ograf-Token': token } })
	const json = await res.json().catch(() => ({}))
	if (!res.ok) throw new Error(json.error || `${res.status} ${res.statusText}`)
	return json
}

function mb(bytes) {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
	if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`
	return `${Math.max(0, Math.round(bytes / 1e3))} kB`
}

function ago(iso) {
	if (!iso) return '–'
	const days = Math.floor((Date.now() - Date.parse(iso)) / DAY)
	if (days < 1) return 'today'
	if (days === 1) return 'yesterday'
	if (days < 60) return `${days} days ago`
	return new Date(iso).toLocaleDateString()
}

function setStatus(text, kind = '') {
	$('status').textContent = text
	$('status').className = `status ${kind}`
}

async function load(note = '') {
	setStatus(note || 'Counting…')
	try {
		const r = await api('GET', '/api/disk-usage')
		roots = r.roots
		archiveDays = r.archiveAfterDays
		jobs = roots.flatMap((x) => x.jobs)
		for (const k of [...selected]) if (!jobs.some((j) => keyOf(j) === k)) selected.delete(k)
		render()
		setStatus(note, note ? 'ok' : '')
	} catch (e) {
		setStatus(`Could not read the jobs folders: ${e.message}`, 'bad')
	}
}

function render() {
	const total = roots.reduce((n, x) => n + x.bytes, 0)
	$('summary').title = roots.map((x) => `${x.label}: ${x.root}`).join('\n') // hover: each folder's path
	$('summary').textContent =
		roots
			.map((x) => (x.reachable ? `${x.label}: ${mb(x.bytes)} in ${x.jobs.length} graphic${x.jobs.length === 1 ? '' : 's'}` : `${x.label}: can't be reached`))
			.join(' · ') + (roots.length > 1 ? ` · total ${mb(total)}` : '')
	$('policy').textContent =
		archiveDays > 0
			? `Graphics nothing has used for ${archiveDays} days are archived automatically: their frames are deleted, and rendered again when a project uses them (archiveAfterDays in config.json).`
			: 'Automatic archiving is off (archiveAfterDays is 0 in config.json).'
	if (!$('days').dataset.touched) $('days').value = String(archiveDays > 0 ? archiveDays : 30)

	const q = $('search').value.trim().toLowerCase()
	const shown = jobs.filter((j) => !q || `${j.text} ${j.graphic} ${j.jobId} ${j.folder}`.toLowerCase().includes(q))
	const val = (j) => (sort.key === 'state' ? stateOf(j) : sort.key === 'lastUsed' ? Date.parse(j.lastUsed || 0) : sort.key === 'text' ? (j.text || j.graphic).toLowerCase() : sort.key === 'jobsRef' ? j.folder : j[sort.key])
	shown.sort((a, b) => {
		const x = val(a)
		const y = val(b)
		return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1)
	})
	for (const th of document.querySelectorAll('th[data-sort]')) {
		th.classList.toggle('sorted', th.dataset.sort === sort.key)
		th.classList.toggle('asc', th.dataset.sort === sort.key && sort.asc)
	}

	const rows = shown.map((j) => {
		const tr = document.createElement('tr')
		if (j.archived) tr.className = 'archived'
		const box = document.createElement('input')
		box.type = 'checkbox'
		box.checked = selected.has(keyOf(j))
		box.disabled = j.busy
		box.onchange = () => {
			box.checked ? selected.add(keyOf(j)) : selected.delete(keyOf(j))
			updateActions()
		}
		const cell = (text, cls = '') => {
			const td = document.createElement('td')
			td.className = cls
			td.textContent = text
			return td
		}
		const check = document.createElement('td')
		check.className = 'check'
		check.append(box)
		const name = document.createElement('td')
		name.className = 'name'
		const title = document.createElement('div')
		title.textContent = j.text || j.graphic || j.jobId
		const sub = document.createElement('div')
		sub.className = 'sub'
		sub.textContent = [j.text ? j.graphic : '', j.format, j.revisions > 1 ? `${j.revisions} versions` : ''].filter(Boolean).join(' · ')
		name.append(title, sub)
		const state = stateOf(j)
		tr.append(check, name, cell(j.folder), cell(ago(j.lastUsed)), cell(mb(j.bytes), 'num'), cell(state, j.busy ? 'state-busy' : j.archived ? 'state-archived' : ''))
		tr.title = j.jobId
		return tr
	})
	$('rows').replaceChildren(...rows)
	$('empty').hidden = shown.length > 0
	$('all').checked = shown.length > 0 && shown.every((j) => j.busy || selected.has(keyOf(j)))
	updateActions()
}

function chosen() {
	return jobs.filter((j) => selected.has(keyOf(j)) && !j.busy)
}

function updateActions() {
	const list = chosen()
	const bytes = list.filter((j) => !j.archived).reduce((n, j) => n + j.bytes, 0)
	$('selection').textContent = list.length ? `${list.length} selected${bytes ? `, ${mb(bytes)} of frames` : ''}.` : 'Nothing selected.'
	$('archive').disabled = !list.some((j) => !j.archived)
	$('restore').disabled = !list.some((j) => j.archivedRevisions > 0)
	$('delete').disabled = list.length === 0
}

/** Run an action on each selected graphic; one failure doesn't stop the rest. */
async function each(list, fn, verb) {
	let ok = 0
	const failed = []
	for (const j of list) {
		try {
			await fn(j)
			ok++
		} catch (e) {
			failed.push(`${j.text || j.jobId}: ${e.message}`)
		}
	}
	selected.clear()
	await load(`${verb} ${ok} graphic${ok === 1 ? '' : 's'}.`)
	if (failed.length) setStatus(`${verb} ${ok}. Not done: ${failed.join('; ')}`, 'bad')
}

const q = (j) => `?jobs=${encodeURIComponent(j.jobsRef)}`

$('archive').onclick = () => each(chosen().filter((j) => !j.archived), (j) => api('POST', `/api/jobs/${j.jobId}/archive${q(j)}`), 'Archived')

$('restore').onclick = () =>
	each(
		chosen().filter((j) => j.archivedRevisions > 0),
		(j) => api('POST', `/api/jobs/${j.jobId}/restore${q(j)}`),
		'Restoring' // the renders show in the OGraf rendering window
	)

$('delete').onclick = () => {
	const list = chosen()
	const ok = window.confirm(
		`Delete ${list.length} graphic${list.length === 1 ? '' : 's'} for good?\n\n` +
			'Projects that use them will show them offline, and they can’t be restored. ' +
			'To free space and keep them restorable, use Archive instead.'
	)
	if (ok) each(list, (j) => api('DELETE', `/api/jobs/${j.jobId}${q(j)}`), 'Deleted')
}

$('selectOld').onclick = () => {
	const days = Number($('days').value)
	if (!(days > 0)) return
	for (const j of jobs) if (!j.busy && j.lastUsed && Date.now() - Date.parse(j.lastUsed) > days * DAY) selected.add(keyOf(j))
	render()
}
$('days').oninput = () => ($('days').dataset.touched = '1')
$('all').onchange = () => {
	const qtext = $('search').value.trim().toLowerCase()
	for (const j of jobs) {
		if (j.busy || (qtext && !`${j.text} ${j.graphic} ${j.jobId} ${j.folder}`.toLowerCase().includes(qtext))) continue
		$('all').checked ? selected.add(keyOf(j)) : selected.delete(keyOf(j))
	}
	render()
}
$('search').oninput = render
$('refresh').onclick = () => load()
for (const th of document.querySelectorAll('th[data-sort]')) {
	th.onclick = () => {
		sort = sort.key === th.dataset.sort ? { key: sort.key, asc: !sort.asc } : { key: th.dataset.sort, asc: th.dataset.sort === 'text' || th.dataset.sort === 'jobsRef' }
		render()
	}
}

load()
