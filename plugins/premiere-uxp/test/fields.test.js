// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Schema rules for the panel's field form.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const F = require('../fields.js')
const core = require('../core.js')

test('defaultFor: explicit defaults, then per type, nested objects filled in', () => {
	assert.equal(F.defaultFor({ type: 'string', default: 'Anna' }), 'Anna')
	assert.equal(F.defaultFor({ type: 'number', minimum: 3 }), 3)
	assert.equal(F.defaultFor({ type: 'boolean' }), false)
	assert.deepEqual(F.defaultFor({ type: 'array' }), [])
	assert.deepEqual(F.defaultFor({ type: 'object', properties: { a: { type: 'string', default: 'x' }, b: { type: 'integer' } } }), { a: 'x', b: 0 })
	const d = { type: 'object', default: { k: [1] } }
	F.defaultFor(d).k.push(2)
	assert.deepEqual(d.default.k, [1], 'defaults are copied, not shared')
})

test('sortedProps: order hints first, otherwise as written', () => {
	const s = { properties: { a: {}, b: { order: 2 }, c: { gddOptions: { order: 1 } }, d: {} } }
	assert.deepEqual(F.sortedProps(s).map(([k]) => k), ['c', 'b', 'a', 'd'])
})

test('inputKind follows the editor rules', () => {
	assert.equal(F.inputKind({ type: 'string', enum: ['a', 'b'] }), 'enum')
	assert.equal(F.inputKind({ type: ['boolean', 'null'] }), 'boolean')
	assert.equal(F.inputKind({ type: 'integer' }), 'integer')
	assert.equal(F.inputKind({ type: 'string', gddType: 'color-rrggbb' }), 'color')
	assert.equal(F.inputKind({ type: 'string', gddType: 'multi-line' }), 'multiline')
	assert.equal(F.inputKind({ type: 'string', maxLength: 500 }), 'multiline')
	assert.equal(F.inputKind({ type: 'string', gddType: 'single-line' }), 'text')
})

test('parseNumber and parseColor', () => {
	assert.equal(F.parseNumber('12', 'integer'), 12)
	assert.equal(F.parseNumber('1,5', 'number'), 1.5)
	assert.equal(F.parseNumber('', 'number'), null)
	assert.equal(F.parseNumber('abc', 'number'), null)
	assert.equal(F.parseColor('FF8800', '#000000'), '#ff8800')
	assert.equal(F.parseColor('#abc', '#000000'), '#aabbcc')
	assert.equal(F.parseColor('red', '#000000'), '#000000')
})

test('sameData ignores key order and undefined', () => {
	assert.ok(F.sameData({ a: 1, b: { c: 'x' } }, { b: { c: 'x' }, a: 1, z: undefined }))
	assert.ok(!F.sameData({ a: 1 }, { a: 2 }))
	assert.ok(!F.sameData({ a: [1, 2] }, { a: [2, 1] }))
})

test('formatFromSequence: vertical and square sequences, progressive only', () => {
	assert.equal(core.formatFromSequence({ width: 1080, height: 1920, fps: 25, interlaced: false }), '1080x1920p25')
	assert.equal(core.formatFromSequence({ width: 1080, height: 1920, fps: 50, interlaced: false }), '1080x1920p50')
	assert.equal(core.formatFromSequence({ width: 1080, height: 1080, fps: 25, interlaced: false }), '1080x1080p25')
	assert.equal(core.formatFromSequence({ width: 1080, height: 1080, fps: 25, interlaced: true }), null)
	assert.equal(core.formatFromSequence({ width: 1080, height: 1350, fps: 25, interlaced: false }), null)
})

test('shiftSchedule: markers follow a trim', () => {
	const S = core.shiftSchedule
	assert.equal(S('auto', { oldFrames: 250, newFrames: 150 }), 'auto')
	// Tail trim of 100: the out marker keeps its 50-frame distance to the end.
	assert.deepEqual(S({ outFrame: 200 }, { oldFrames: 250, newFrames: 150 }), { outFrame: 100 })
	// Head trim of 40 (end unchanged): out stays at the same timeline moment, steps shift with the head.
	assert.deepEqual(S({ outFrame: 200, steps: [100] }, { oldFrames: 250, newFrames: 210, headFrames: 40 }), { outFrame: 160, steps: [60] })
	// Trimmed past the marker: back to automatic.
	assert.equal(S({ outFrame: 20 }, { oldFrames: 250, newFrames: 20 }), 'auto')
	assert.deepEqual(S({ outFrame: 200, steps: [10, 120] }, { oldFrames: 250, newFrames: 200, headFrames: 50 }), { outFrame: 150, steps: [null, 70] })
	// Longer: the out marker moves out with the end.
	assert.deepEqual(S({ outFrame: 200 }, { oldFrames: 250, newFrames: 300 }), { outFrame: 250 })
})

test('isPlaceholder: by file name, any folder, either slash style', () => {
	assert.ok(core.isPlaceholder('C:\\Plugins\\OGraf\\assets\\ograf-placeholder.png'))
	assert.ok(core.isPlaceholder('/Users/a/plugin/assets/OGRAF-PLACEHOLDER.PNG'))
	assert.ok(!core.isPlaceholder('C:\\Jobs\\X\\rev-0001\\frames\\000000.png'))
	assert.ok(!core.isPlaceholder(null))
})
