// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Tests must never reach the user's real folders. A renderer started with OGRAF_NLE_CONFIG still
// merges the machine config (C:\ProgramData\OGraf NLE\config.json, written by the Media Composer
// installer, e.g. with NEXIS paths): its cleanup would then look at the real jobs folders. So every
// test or tool that sets OGRAF_NLE_CONFIG also sets OGRAF_NLE_MACHINE_CONFIG.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const folders = ['apps/renderer/test', 'plugins/premiere-uxp/test', 'packages/core/test', 'test', 'tools']

test('every test and tool that sets OGRAF_NLE_CONFIG also sets OGRAF_NLE_MACHINE_CONFIG', async () => {
	const missing = []
	for (const folder of folders) {
		for (const name of await fs.readdir(path.join(root, folder)).catch(() => [])) {
			if (!/\.(js|mjs|sh|ps1)$/.test(name) || name === 'test-isolation.test.js') continue
			const text = await fs.readFile(path.join(root, folder, name), 'utf8')
			for (const line of text.split('\n')) {
				if (/OGRAF_NLE_CONFIG\s*[:=]/.test(line) && !line.includes('OGRAF_NLE_MACHINE_CONFIG')) missing.push(`${folder}/${name}: ${line.trim()}`)
			}
		}
	}
	assert.deepEqual(missing, [])
})
