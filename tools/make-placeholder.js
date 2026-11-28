// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev tool: draws the Premiere panel's placeholder still (1920×1080, transparent, a labelled band).
// usage: node tools/make-placeholder.js [out=plugins/premiere-uxp/assets/ograf-placeholder.png]
import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'

const out = process.argv[2] || 'plugins/premiere-uxp/assets/ograf-placeholder.png'
const W = 1920
const H = 1080

// 5×7 glyphs for the letters we need.
const GLYPHS = {
	A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
	C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
	D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
	E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
	F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
	G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
	H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
	I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
	K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
	L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
	N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
	O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
	P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
	R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
	S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
	T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
	',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
	' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}

const png = new PNG({ width: W, height: H }) // starts fully transparent

function blend(x, y, [r, g, b, a]) {
	if (x < 0 || y < 0 || x >= W || y >= H) return
	const i = (y * W + x) * 4
	const da = png.data[i + 3] / 255
	const oa = a + da * (1 - a)
	const mix = (s, d) => Math.round((s * a + d * da * (1 - a)) / (oa || 1))
	png.data[i] = mix(r, png.data[i])
	png.data[i + 1] = mix(g, png.data[i + 1])
	png.data[i + 2] = mix(b, png.data[i + 2])
	png.data[i + 3] = Math.round(oa * 255)
}

function rect(x0, y0, w, h, color) {
	for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) blend(x, y, color)
}

function text(str, x0, y0, scale, color) {
	let x = x0
	for (const ch of str) {
		const g = GLYPHS[ch]
		if (!g) throw new Error(`No glyph for "${ch}"`)
		for (let row = 0; row < 7; row++)
			for (let col = 0; col < 5; col++) if (g[row][col] === '1') rect(x + col * scale, y0 + row * scale, scale, scale, color)
		x += 6 * scale
	}
}

const textWidth = (str, scale) => str.length * 6 * scale - scale

// Lower-third band with an accent stripe.
const band = { x: 160, y: 760, w: 1600, h: 170 }
rect(band.x, band.y, band.w, band.h, [20, 30, 48, 0.8])
rect(band.x, band.y, 16, band.h, [47, 111, 222, 1])

const title = 'OGRAF GRAPHIC'
const sub = 'SELECT IT, THEN PICK A GRAPHIC IN THE OGRAF PANEL'
text(title, band.x + 60, band.y + 28, 8, [240, 240, 240, 1])
text(sub, band.x + 60, band.y + 28 + 56 + 26, 4, [170, 180, 196, 1])
if (textWidth(sub, 4) > band.w - 90) throw new Error('Subtitle does not fit')

fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, PNG.sync.write(png))
console.log(`Wrote ${out}`)
