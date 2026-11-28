// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

/**
 * Schema rules for the panel's field form: the same subset of JSON Schema + GDD hints as the
 * editor (apps/renderer/ui/form.js), without the DOM. Unit-tested in Node (test/fields.test.js).
 */

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

const labelOf = (key, s) => s?.title || s?.label || s?.gddOptions?.label || key

function kindOf(s) {
	const t = Array.isArray(s?.type) ? s.type.find((x) => x !== 'null') : s?.type
	if (t) return t
	if (s?.properties) return 'object'
	if (s?.items) return 'array'
	if (s?.enum) return typeof s.enum[0]
	return 'string'
}

function defaultFor(s) {
	if (s && 'default' in s) return clone(s.default)
	switch (kindOf(s)) {
		case 'object': {
			const out = {}
			for (const [k, ps] of Object.entries(s?.properties || {})) out[k] = defaultFor(ps)
			return out
		}
		case 'array':
			return []
		case 'boolean':
			return false
		case 'number':
		case 'integer':
			return s?.minimum ?? 0
		default:
			return ''
	}
}

/** Object properties in display order (order / gddOptions.order, then as written). */
function sortedProps(s) {
	return Object.entries(s?.properties || {})
		.map(([k, ps], i) => ({ k, ps, i }))
		.sort((a, b) => (a.ps?.order ?? a.ps?.gddOptions?.order ?? 1e9) - (b.ps?.order ?? b.ps?.gddOptions?.order ?? 1e9) || a.i - b.i)
		.map(({ k, ps }) => [k, ps])
}

/** Which input a leaf field gets: enum | boolean | number | integer | color | multiline | text. */
function inputKind(s) {
	const kind = kindOf(s)
	const gdd = s?.gddType || ''
	if (Array.isArray(s?.enum)) return 'enum'
	if (kind === 'boolean') return 'boolean'
	if (kind === 'number' || kind === 'integer') return kind
	if (gdd.startsWith('color-') || s?.format === 'color') return 'color'
	if (gdd === 'multi-line' || s?.format === 'multi-line' || (s?.maxLength ?? 0) > 200) return 'multiline'
	return 'text'
}

/** Text typed into a number field → value (null when empty or not a number). */
function parseNumber(text, kind) {
	const t = String(text ?? '').trim()
	if (!t) return null
	const n = kind === 'integer' ? parseInt(t, 10) : parseFloat(t.replace(',', '.'))
	return Number.isFinite(n) ? n : null
}

/** UXP has no colour input: accept "#rgb" / "#rrggbb" (with or without #), else keep the old value. */
function parseColor(text, fallback) {
	const t = String(text ?? '').trim().replace(/^#?/, '#')
	if (/^#[0-9a-f]{6}$/i.test(t)) return t.toLowerCase()
	if (/^#[0-9a-f]{3}$/i.test(t)) return ('#' + [...t.slice(1)].map((c) => c + c).join('')).toLowerCase()
	return fallback
}

/** Order-insensitive deep equality for job data (is a re-render needed?). */
function sameData(a, b) {
	const norm = (v) => {
		if (Array.isArray(v)) return v.map(norm)
		if (v && typeof v === 'object') {
			const out = {}
			for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = norm(v[k])
			return out
		}
		return v
	}
	return JSON.stringify(norm(a)) === JSON.stringify(norm(b))
}

module.exports = { clone, labelOf, kindOf, defaultFor, sortedProps, inputKind, parseNumber, parseColor, sameData }
