// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// The render progress window: draws the list the app sends, keyed by render, and tells the app its height.
const list = document.getElementById('rows')
const shown = new Map() // row key (one per graphic) -> <li>

function el(tag, cls, text) {
	const e = document.createElement(tag)
	if (cls) e.className = cls
	if (text != null) e.textContent = text
	return e
}

function textLayer() {
	const t = el('div', 'text')
	t.append(el('span', 'label'), el('span', 'name'), el('span', 'pct'))
	return t
}

function create(r) {
	const li = el('li', 'row entering')
	const bar = el('div', 'bar')
	const fill = el('div', 'fill')
	fill.append(el('div', 'ok'), textLayer())
	bar.append(textLayer(), fill)
	li.append(bar)
	list.append(li)
	requestAnimationFrame(() => requestAnimationFrame(() => li.classList.remove('entering')))
	return li
}

function status(r) {
	if (r.state === 'queued') return 'waiting'
	if (r.state === 'error') return 'failed'
	if (r.state === 'done') return 'done'
	return r.total ? `${Math.floor((100 * r.done) / r.total)}%` : '…'
}

function update(li, r) {
	const p = r.state === 'done' ? 100 : r.total ? Math.min(100, (100 * r.done) / r.total) : 0
	li.dataset.state = r.state
	li.style.setProperty('--p', String(p))
	li.title = r.error || [r.label, r.name].filter(Boolean).join(' — ')
	for (const t of li.querySelectorAll('.text')) {
		t.querySelector('.label').textContent = r.label || '…'
		t.querySelector('.name').textContent = r.name || ''
		t.querySelector('.pct').textContent = status(r)
	}
}

let sizeTimer = 0
function reportSize() {
	clearTimeout(sizeTimer)
	sizeTimer = setTimeout(() => window.renders.size(document.body.scrollHeight), 0)
}

window.renders.onUpdate((rows) => {
	const keys = new Set(rows.map((r) => r.key))
	for (const [key, li] of shown) {
		if (keys.has(key)) continue
		shown.delete(key)
		li.classList.add('leaving')
		setTimeout(() => {
			li.remove()
			reportSize()
		}, 320)
	}
	for (const r of rows) {
		let li = shown.get(r.key)
		if (!li) shown.set(r.key, (li = create(r)))
		update(li, r)
	}
	reportSize()
	setTimeout(reportSize, 320) // after a new row has grown in
})

document.getElementById('close').addEventListener('click', () => window.renders.close())
