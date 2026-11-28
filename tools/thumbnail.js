// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev tool: make a library thumbnail from a rendered frame (box-filter downscale over a backdrop).
// usage: node tools/thumbnail.js <frame.png> <out.png> [width=640]
import fs from 'node:fs'
import { PNG } from 'pngjs'

const [inp, out, w = 640] = process.argv.slice(2)
const img = PNG.sync.read(fs.readFileSync(inp))
const tw = +w
const th = Math.round((tw * img.height) / img.width)
const sx = img.width / tw
const sy = img.height / th
const o = new PNG({ width: tw, height: th })
for (let y = 0; y < th; y++)
	for (let x = 0; x < tw; x++) {
		// Backdrop: dark diagonal gradient so light and dark graphics both read.
		const g = 40 + Math.round((30 * (x + y)) / (tw + th))
		const bg = [g, g + 6, g + 18]
		let r = 0, gg = 0, b = 0, n = 0
		for (let yy = Math.floor(y * sy); yy < Math.floor((y + 1) * sy); yy++)
			for (let xx = Math.floor(x * sx); xx < Math.floor((x + 1) * sx); xx++) {
				const i = (yy * img.width + xx) * 4
				const a = img.data[i + 3] / 255
				r += img.data[i] * a + bg[0] * (1 - a)
				gg += img.data[i + 1] * a + bg[1] * (1 - a)
				b += img.data[i + 2] * a + bg[2] * (1 - a)
				n++
			}
		const d = (y * tw + x) * 4
		o.data[d] = Math.round(r / n)
		o.data[d + 1] = Math.round(gg / n)
		o.data[d + 2] = Math.round(b / n)
		o.data[d + 3] = 255
	}
fs.writeFileSync(out, PNG.sync.write(o))
