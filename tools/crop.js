// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Dev tool: crop a region of a PNG, optionally scaled up (nearest neighbour), composited over grey.
// usage: node tools/crop.js <in.png> <out.png> <x> <y> <w> <h> [zoom=1]
import fs from 'node:fs'
import { PNG } from 'pngjs'

const [inp, out, x0, y0, w, h, zoom = 1] = process.argv.slice(2)
const img = PNG.sync.read(fs.readFileSync(inp))
const z = +zoom
const o = new PNG({ width: w * z, height: h * z })
for (let y = 0; y < o.height; y++)
	for (let x = 0; x < o.width; x++) {
		const si = ((+y0 + Math.floor(y / z)) * img.width + (+x0 + Math.floor(x / z))) * 4
		const a = img.data[si + 3] / 255
		const di = (y * o.width + x) * 4
		for (let c = 0; c < 3; c++) o.data[di + c] = Math.round(img.data[si + c] * a + 90 * (1 - a))
		o.data[di + 3] = 255
	}
fs.writeFileSync(out, PNG.sync.write(o))
