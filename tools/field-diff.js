// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev tool: for an interlaced render, find frames whose two fields differ and report the bounding box
// of the difference. Verifies that woven frame rows come from the right field.
// usage: node tools/field-diff.js <revisionDir> [fieldOrder=upper]
import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'

const [dir, order = 'upper'] = process.argv.slice(2)
const read = (p) => PNG.sync.read(fs.readFileSync(p))
const name = (i) => `${String(i).padStart(6, '0')}.png`
const frames = fs.readdirSync(path.join(dir, 'frames')).filter((f) => f.endsWith('.png')).length
let checked = 0
let best = null
for (let f = 0; f < frames; f++) {
	const a = read(path.join(dir, 'fields', name(2 * f)))
	const b = read(path.join(dir, 'fields', name(2 * f + 1)))
	const w = read(path.join(dir, 'frames', name(f)))
	let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0
	for (let y = 0; y < a.height; y++) {
		const src = (y & 1) === (order === 'upper' ? 0 : 1) ? a : b
		for (let x = 0; x < a.width; x++) {
			const i = (y * a.width + x) * 4
			for (let c = 0; c < 4; c++) {
				if (w.data[i + c] !== src.data[i + c]) throw new Error(`frame ${f}: row ${y} not from expected field`)
				if (a.data[i + c] !== b.data[i + c]) {
					n++
					if (x < minX) minX = x
					if (y < minY) minY = y
					if (x > maxX) maxX = x
					if (y > maxY) maxY = y
				}
			}
		}
	}
	checked++
	if (n && (!best || n > best.n)) best = { f, n, box: [minX, minY, maxX - minX + 1, maxY - minY + 1] }
}
console.log(JSON.stringify({ checked, allRowsCorrect: true, mostMotion: best }))
