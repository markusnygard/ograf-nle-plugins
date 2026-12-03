// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readZip } from '../packages/core/src/zip.js'
import { buildCcx, panelFiles, makeZip } from '../tools/build-premiere-ccx.js'

test('ccx: panel files only, manifest at the root, no tests or Node files', () => {
	const files = panelFiles()
	assert.ok(files.includes('manifest.json'))
	assert.ok(files.includes('index.html'))
	assert.ok(files.includes('assets/ograf-placeholder.png'))
	assert.deepEqual(files.filter((f) => /^test\/|package\.json|README\.md|node_modules/.test(f)), [])
})

test('ccx: only files git tracks (a stray file in the panel folder never ships)', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ograf-ccx-'))
	try {
		fs.mkdirSync(path.join(dir, 'assets'))
		for (const f of ['manifest.json', 'index.html', 'assets/a.png', 'stray-notes.txt', 'assets/local.png']) fs.writeFileSync(path.join(dir, f), 'x')
		assert.deepEqual(panelFiles(dir, { tracked: new Set(['manifest.json', 'index.html', 'assets/a.png']) }), ['assets/a.png', 'index.html', 'manifest.json'])
	} finally {
		fs.rmSync(dir, { recursive: true, force: true })
	}
})

test('ccx: zip round-trip', () => {
	const entries = [
		{ name: 'a.txt', data: Buffer.from('hello hello hello hello') },
		{ name: 'dir/ä.bin', data: Buffer.from([0, 1, 2, 3]) },
	]
	const zip = readZip(makeZip(entries))
	assert.deepEqual(zip.names, entries.map((e) => e.name))
	for (const e of entries) assert.deepEqual(zip.read(e.name), e.data)
})

test('ccx: build sets the version and contains the licence', () => {
	const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ograf-ccx-'))
	try {
		const res = buildCcx({ version: '9.8.7', outDir })
		assert.equal(path.basename(res.file), 'OGraf-Premiere-9.8.7.ccx')
		const zip = readZip(fs.readFileSync(res.file))
		const manifest = JSON.parse(zip.readText('manifest.json'))
		assert.equal(manifest.version, '9.8.7')
		assert.equal(manifest.id, 'org.ograf-nle.premiere')
		assert.ok(zip.has('LICENSE') && zip.has('NOTICE'))
		assert.throws(() => buildCcx({ version: '1.0', outDir }), /X\.Y\.Z/)
	} finally {
		fs.rmSync(outDir, { recursive: true, force: true })
	}
})
