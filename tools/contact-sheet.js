// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev tool: composite selected frames over a checkerboard into one PNG, to eyeball alpha + motion.
// usage: node tools/contact-sheet.js <framesDir> <out.png> [cols=4] [count=8] [scaleDiv=4] [cropY=0]
import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'

const [dir, out, cols = 4, count = 8, div = 4, cropY = 0] = process.argv.slice(2)
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()
const n = Math.min(+count, files.length)
const picks = Array.from({ length: n }, (_, i) => files[Math.round((i * (files.length - 1)) / Math.max(1, n - 1))])

const first = PNG.sync.read(fs.readFileSync(path.join(dir, picks[0])))
const cy = +cropY
const tw = Math.floor(first.width / div)
const th = Math.floor((first.height - cy) / div)
const rows = Math.ceil(n / cols)
const sheet = new PNG({ width: tw * cols, height: (th + 14) * rows })

picks.forEach((f, idx) => {
	const img = PNG.sync.read(fs.readFileSync(path.join(dir, f)))
	const ox = (idx % cols) * tw
	const oy = Math.floor(idx / cols) * (th + 14)
	for (let y = 0; y < th; y++)
		for (let x = 0; x < tw; x++) {
			const si = ((cy + y * div) * img.width + x * div) * 4
			const a = img.data[si + 3] / 255
			const bg = ((x >> 3) + (y >> 3)) & 1 ? 200 : 120
			const di = ((oy + y) * sheet.width + ox + x) * 4
			for (let c = 0; c < 3; c++) sheet.data[di + c] = Math.round(img.data[si + c] * a + bg * (1 - a))
			sheet.data[di + 3] = 255
		}
	// label strip: frame index as a bar length
	const fi = files.indexOf(f)
	for (let y = th + 3; y < th + 11; y++)
		for (let x = 0; x < tw; x++) {
			const di = ((oy + y) * sheet.width + ox + x) * 4
			const on = x < Math.round((fi / Math.max(1, files.length - 1)) * tw)
			sheet.data[di] = on ? 255 : 30
			sheet.data[di + 1] = on ? 160 : 30
			sheet.data[di + 2] = 30
			sheet.data[di + 3] = 255
		}
})
fs.writeFileSync(out, PNG.sync.write(sheet))
console.log(`${out}: ${picks.join(' ')}`)
