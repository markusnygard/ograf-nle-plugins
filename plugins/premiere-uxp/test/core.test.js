// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

const { test } = require('node:test')
const assert = require('node:assert/strict')
const core = require('../core.js')

const ID = '01JD3Z8K7Q4N5R6S7T8V9W0XYZ'

test('markedRange: an In/Out is marked unless it is empty or the whole sequence', () => {
	assert.deepEqual(core.markedRange({ inSeconds: 12, outSeconds: 20, endSeconds: 60 }), { inSeconds: 12, outSeconds: 20 })
	assert.deepEqual(core.markedRange({ inSeconds: 0, outSeconds: 8, endSeconds: 60 }), { inSeconds: 0, outSeconds: 8 }, 'In at the very start')
	assert.equal(core.markedRange({ inSeconds: 0, outSeconds: 60, endSeconds: 60 }), null, 'unmarked: 0 to the sequence end')
	assert.equal(core.markedRange({ inSeconds: 0, outSeconds: 0, endSeconds: 60 }), null)
	assert.equal(core.markedRange({ inSeconds: 20, outSeconds: 12, endSeconds: 60 }), null)
	assert.equal(core.markedRange({ inSeconds: -1, outSeconds: 5 }), null)
	assert.equal(core.markedRange({ inSeconds: undefined, outSeconds: undefined }), null)
	assert.deepEqual(core.markedRange({ inSeconds: 0, outSeconds: 8 }), { inSeconds: 0, outSeconds: 8 }, 'no sequence end known')
})

test('formatFromSequence maps Premiere sequences to OGraf formats', () => {
	assert.equal(core.formatFromSequence({ width: 1920, height: 1080, fps: 25, interlaced: true }), '1080i50')
	assert.equal(core.formatFromSequence({ width: 1920, height: 1080, fps: 25, interlaced: false }), '1080p25')
	assert.equal(core.formatFromSequence({ width: 1920, height: 1080, fps: 50, interlaced: false }), '1080p50')
	assert.equal(core.formatFromSequence({ width: 3840, height: 2160, fps: 50, interlaced: false }), '2160p50')
	assert.equal(core.formatFromSequence({ width: 3840, height: 2160, fps: 25.000001, interlaced: false }), '2160p25')
	assert.equal(core.formatFromSequence({ width: 1920, height: 1080, fps: 29.97, interlaced: false }), null)
	assert.equal(core.formatFromSequence({ width: 1280, height: 720, fps: 50, interlaced: false }), null)
})

test('fpsOf reads ticksPerFrame or value', () => {
	assert.equal(core.fpsOf({ ticksPerFrame: 254016000000 / 25 }), 25)
	assert.equal(core.fpsOf({ value: 50 }), 50)
	assert.equal(core.fpsOf(25), 25)
})

test('job references: parse, name tag and frame path', () => {
	assert.deepEqual(core.parseJobRef(`local:${ID}`), { alias: 'local', jobId: ID, ref: `local:${ID}` })
	assert.equal(core.parseJobRef('C:\\x'), null)
	assert.equal(core.parseJobRef(null), null)
	const name = `Lower third – Anna Virtanen ${core.nameTag(`nexis:${ID}`)}`
	assert.equal(core.jobRefFromName(name).ref, `nexis:${ID}`)
	assert.equal(core.jobRefFromName('000000.png'), null)
	assert.equal(core.jobIdFromMediaPath(`D:\\OGraf\\Jobs\\${ID}\\rev-0002\\frames\\000000.png`), ID)
	assert.equal(core.jobIdFromMediaPath(`/Volumes/OGrafJobs/${ID}/rev-0010/frames/000123.png`), ID)
	assert.equal(core.jobIdFromMediaPath(`/x/${ID}/frames/000000.png`), null)
})

test('firstFramePath keeps the path style', () => {
	assert.equal(core.firstFramePath('C:\\Jobs\\X\\rev-0001'), 'C:\\Jobs\\X\\rev-0001\\frames\\000000.png')
	assert.equal(core.firstFramePath('/Volumes/J/X/rev-0001/'), '/Volumes/J/X/rev-0001/frames/000000.png')
	assert.equal(core.firstFramePath('C:/Jobs/X/rev-0001'), 'C:/Jobs/X/rev-0001/frames/000000.png')
})

test('samePath and sameFramesDir', () => {
	assert.ok(core.samePath('C:\\Jobs\\A\\000000.png', 'c:/jobs/a/000000.png'))
	assert.ok(!core.samePath('/Volumes/A/x.png', '/volumes/a/x.png'))
	assert.ok(core.sameFramesDir('C:\\J\\frames\\000000.png', 'C:/J/frames/000017.png'))
	assert.ok(!core.sameFramesDir('C:\\J\\rev-0001\\frames\\000000.png', 'C:\\J\\rev-0002\\frames\\000000.png'))
})

test('clipLabel uses the graphic name and first text, and carries the tag', () => {
	const label = core.clipLabel({ graphicName: 'Lower third', data: { n: 1, name: '  Anna   Virtanen ', title: 'Reporter' }, jobRef: `local:${ID}` })
	assert.equal(label, `Lower third – Anna Virtanen [ograf local:${ID}]`)
	assert.equal(core.jobRefFromName(label).jobId, ID)
	const long = core.clipLabel({ graphicName: 'G', data: { t: 'x'.repeat(80) }, jobRef: `local:${ID}` })
	assert.ok(long.includes('…'))
})

const PREMIERE_XMP = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:premierePrivateProjectMetaData="http://ns.adobe.com/premierePrivateProjectMetaData/1.0/">
<premierePrivateProjectMetaData:Column.PropertyText.Comment>hello</premierePrivateProjectMetaData:Column.PropertyText.Comment>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>`

test('metadata: set and get our field in Premiere XMP', () => {
	const ref = `local:${ID}`
	const once = core.setMetaField(PREMIERE_XMP, ref)
	assert.equal(core.getMetaField(once), ref)
	assert.ok(once.includes('Column.PropertyText.Comment>hello<'), 'keeps other fields')
	const twice = core.setMetaField(once, `nexis:${ID}`)
	assert.equal(core.getMetaField(twice), `nexis:${ID}`)
	assert.equal(twice.match(/OGrafJob>/g).length, 2, 'replaced, not duplicated')
})

test('metadata: empty, self-closing and namespace-less descriptions', () => {
	assert.equal(core.getMetaField(core.setMetaField('', 'a:b')), 'a:b')
	assert.equal(core.getMetaField(null), null)
	const selfClosing = '<x:xmpmeta><rdf:RDF><rdf:Description rdf:about=""/></rdf:RDF></x:xmpmeta>'
	const s1 = core.setMetaField(selfClosing, 'v<1>')
	assert.equal(core.getMetaField(s1), 'v<1>')
	assert.ok(s1.includes('xmlns:premierePrivateProjectMetaData='))
	assert.ok(s1.includes('</rdf:Description>'))
	const attrForm = '<rdf:RDF><rdf:Description xmlns:premierePrivateProjectMetaData="ns" premierePrivateProjectMetaData:OGrafJob="old"></rdf:Description></rdf:RDF>'
	assert.equal(core.getMetaField(attrForm), 'old')
	const s2 = core.setMetaField(attrForm, 'new')
	assert.equal(core.getMetaField(s2), 'new')
	assert.ok(!s2.includes('"old"'))
})

test('lockIsLive treats old locks as stale', () => {
	const now = Date.parse('2026-11-15T12:00:00Z')
	assert.equal(core.lockIsLive(null, now), false)
	assert.equal(core.lockIsLive({ since: '2026-11-15T11:59:00Z' }, now), true)
	assert.equal(core.lockIsLive({ since: '2026-11-15T11:50:00Z' }, now), false)
	assert.equal(core.lockIsLive({ owner: 'x' }, now), true)
})
