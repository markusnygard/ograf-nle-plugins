// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** ULID: sortable 26-char id (48-bit ms time + 80 random bits). */
export function ulid(now = Date.now()) {
	let t = ''
	let n = now
	for (let i = 0; i < 10; i++) {
		t = B32[n % 32] + t
		n = Math.floor(n / 32)
	}
	const rnd = crypto.randomBytes(16)
	let r = ''
	for (let i = 0; i < 16; i++) r += B32[rnd[i] % 32]
	return t + r
}

/** JSON.stringify with sorted keys, for hashing. */
export function stableStringify(v) {
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
	if (v && typeof v === 'object') {
		return `{${Object.keys(v)
			.sort()
			.filter((k) => v[k] !== undefined)
			.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
			.join(',')}}`
	}
	return JSON.stringify(v)
}

export function sha256(buf) {
	return crypto.createHash('sha256').update(buf).digest('hex')
}

/**
 * Write a file atomically (temp file + rename) so readers never see partial content.
 * mode: e.g. 0o600 for a file only its owner may read (Linux and macOS; ignored on Windows).
 */
export async function writeFileAtomic(file, content, { mode } = {}) {
	const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
	await fs.writeFile(tmp, content, mode === undefined ? undefined : { mode })
	await renameRetry(tmp, file)
}

/**
 * The folder for the user's config and service.json (with the service token): only its owner may
 * enter it on Linux and macOS, where 127.0.0.1 is shared by every login (security-test.md R6).
 * Created 0700; an existing folder of ours ("ograf-nle", e.g. made 0755 by an older version) is
 * tightened. Windows: %APPDATA% is private already; nothing to do.
 */
export async function makePrivateDir(dir, { platform = process.platform } = {}) {
	await fs.mkdir(dir, { recursive: true, mode: 0o700 })
	if (platform !== 'win32' && path.basename(dir) === 'ograf-nle') await fs.chmod(dir, 0o700).catch(() => {})
}

/**
 * Create root/a/b/… and return it, refusing links below root: in a shared jobs folder anyone may
 * plant a link (on Windows a junction, which needs no rights) that would lead our files elsewhere.
 * root itself may be a link: it's the user's own setting.
 */
export async function ensureRealDir(root, ...segments) {
	await fs.mkdir(root, { recursive: true })
	let dir = root
	for (const s of segments) {
		dir = path.join(dir, s)
		await fs.mkdir(dir).catch((e) => {
			if (e.code !== 'EEXIST') throw e
		})
		const st = await fs.lstat(dir)
		if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is a link or not a folder`)
	}
	return dir
}

/** fs.rename with retries: Windows/SMB can transiently fail with EPERM/EBUSY when a reader has the file open. */
export async function renameRetry(from, to, tries = 10) {
	for (let i = 0; ; i++) {
		try {
			return await fs.rename(from, to)
		} catch (e) {
			if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e
			await new Promise((r) => setTimeout(r, 50 * (i + 1)))
		}
	}
}

/** Hard-link if possible (saves disk for held frames), else copy (e.g. filesystems without link support). */
export async function linkOrCopy(src, dst) {
	try {
		await fs.link(src, dst)
	} catch {
		await fs.copyFile(src, dst)
	}
}
