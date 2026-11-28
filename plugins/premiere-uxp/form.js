// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Field form for the panel, built from a graphic's schema. Uses only elements UXP renders
 * reliably (input text/number/checkbox, textarea, select, button); colours are hex text fields.
 * buildForm(schema, value, onChange) → { el, getValue }
 */

const F = require('./fields.js')

function h(tag, attrs = {}, children = []) {
	const el = document.createElement(tag)
	for (const [k, v] of Object.entries(attrs)) {
		if (v === undefined || v === null || v === false) continue
		if (k === 'class') el.className = v
		else if (k === 'text') el.textContent = v
		else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
		else el.setAttribute(k, v === true ? '' : String(v))
	}
	for (const c of [].concat(children)) if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
	return el
}

function clear(el) {
	while (el.firstChild) el.removeChild(el.firstChild)
}

function buildForm(schema, value, onChange) {
	const root = editorFor('', schema || { type: 'object', properties: {} }, value ?? {}, onChange, 0)
	return { el: root.el, getValue: root.get }
}

function editorFor(key, s, value, onChange, depth) {
	const kind = F.kindOf(s)
	if (kind === 'object') return objectEditor(key, s, value, onChange, depth)
	if (kind === 'array') return arrayEditor(key, s, value, onChange, depth)
	return fieldEditor(key, s, value, onChange)
}

function objectEditor(key, s, value, onChange, depth) {
	const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
	const children = F.sortedProps(s).map(([k, ps]) => [k, editorFor(k, ps, k in v ? v[k] : F.defaultFor(ps), onChange, depth + 1)])
	const body = h('div', { class: 'form-group' }, children.map(([, c]) => c.el))
	if (depth === 0 && !children.length) body.appendChild(h('p', { class: 'hint', text: 'This graphic has no editable fields.' }))
	const el = depth === 0 ? body : h('div', { class: 'form-object' }, [h('div', { class: 'form-legend', text: F.labelOf(key, s) }), body])
	return {
		el,
		get: () => {
			const out = { ...v } // keep keys the schema doesn't describe
			for (const [k, c] of children) out[k] = c.get()
			return out
		},
	}
}

function arrayEditor(key, s, value, onChange, depth) {
	const itemSchema = s.items || { type: 'string' }
	const list = h('div', { class: 'form-array-items' })
	let items = []
	const make = (val) => editorFor('', { ...itemSchema, title: itemSchema.title || '' }, val, onChange, depth + 1)
	const render = () => {
		clear(list)
		items.forEach((it, i) => {
			const tools = h('div', { class: 'row' }, [
				h('button', { class: 'quiet', title: 'Move up', disabled: i === 0, onclick: () => move(i, -1), text: '↑' }),
				h('button', { class: 'quiet', title: 'Move down', disabled: i === items.length - 1, onclick: () => move(i, 1), text: '↓' }),
				h('button', { class: 'quiet', title: 'Remove', onclick: () => remove(i), text: '×' }),
			])
			list.appendChild(h('div', { class: 'form-array-item' }, [it.el, tools]))
		})
	}
	const move = (i, d) => {
		const vals = items.map((x) => x.get())
		;[vals[i], vals[i + d]] = [vals[i + d], vals[i]]
		items = vals.map(make)
		render()
		onChange()
	}
	const remove = (i) => {
		items.splice(i, 1)
		render()
		onChange()
	}
	items = (Array.isArray(value) ? value : []).map(make)
	render()
	const add = h('button', { class: 'quiet', text: '+ Add', onclick: () => (items.push(make(F.defaultFor(itemSchema))), render(), onChange()) })
	const el = h('div', { class: 'form-object' }, [h('div', { class: 'form-legend', text: F.labelOf(key, s) }), list, add])
	return { el, get: () => items.map((x) => x.get()) }
}

function fieldEditor(key, s, value, onChange) {
	const kind = F.inputKind(s)
	let input
	let get

	if (kind === 'enum') {
		input = h('select', { onchange: onChange }, s.enum.map((opt, i) => h('option', { value: String(i), text: String(s.enumNames?.[i] ?? s.gddOptions?.labels?.[opt] ?? opt) })))
		const idx = s.enum.findIndex((x) => x === value)
		input.value = String(idx >= 0 ? idx : 0)
		get = () => s.enum[+input.value]
	} else if (kind === 'boolean') {
		input = h('input', { type: 'checkbox', onchange: onChange })
		input.checked = !!value
		get = () => !!input.checked
	} else if (kind === 'number' || kind === 'integer') {
		input = h('input', { type: 'number', min: s.minimum, max: s.maximum, oninput: onChange, onchange: onChange })
		input.value = value ?? ''
		get = () => F.parseNumber(input.value, kind)
	} else if (kind === 'color') {
		input = h('input', { type: 'text', placeholder: '#rrggbb', oninput: onChange, onchange: onChange })
		input.value = value ?? ''
		get = () => F.parseColor(input.value, value)
	} else if (kind === 'multiline') {
		input = h('textarea', { rows: 3, maxlength: s.maxLength, oninput: onChange, onchange: onChange })
		input.value = value ?? ''
		get = () => input.value
	} else {
		input = h('input', { type: 'text', maxlength: s.maxLength, placeholder: s.examples?.[0], oninput: onChange, onchange: onChange })
		input.value = value ?? ''
		get = () => input.value
	}

	const label = F.labelOf(key, s)
	const help = s?.description ? h('p', { class: 'hint', text: s.description }) : null
	const el =
		kind === 'boolean'
			? h('div', { class: 'form-field checkbox' }, [h('label', {}, [input, ` ${label}`]), help])
			: h('div', { class: 'form-field' }, [label ? h('span', { class: 'form-label', text: label }) : null, input, help])
	return { el, get }
}

module.exports = { buildForm, h, clear }
