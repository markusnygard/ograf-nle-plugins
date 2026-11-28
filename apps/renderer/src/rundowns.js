// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

// Imported rundowns (SPX .spxpack) across the jobs roots: imported into the jobs root new jobs go
// to (NEXIS when reachable), listed from every reachable one.

import { RundownStore, importSpxPack, chooseJobsRoot, resolveRef, resolveConfiguredRef, isReachable } from '@ograf-nle/core'
import { scanLibraries } from './library.js'

/** Import an .spxpack. Returns [{ id, title, items, missing, warnings, created, jobsRef }]. */
export async function importRundownFile(config, file, ctx = {}) {
	const { jobsRef } = await chooseJobsRoot(config, ctx)
	const root = resolveRef(config, jobsRef, ctx)
	const { libraries } = await scanLibraries(config, ctx)
	const graphics = libraries.flatMap((l) => l.graphics)
	return importSpxPack({ file, graphics, jobsRef, root })
}

/** Every reachable jobs root's rundowns; a rundown id found twice is listed once (first root wins). */
export async function listRundowns(config, ctx = {}) {
	const out = []
	const seen = new Set()
	for (const jobsRef of jobsRefs(config)) {
		let root
		try {
			root = resolveRef(config, jobsRef, ctx)
		} catch {
			continue
		}
		if (!(await isReachable(root))) continue
		for (const s of await new RundownStore(root).list()) {
			if (seen.has(s.id)) continue
			seen.add(s.id)
			out.push({ ...s, jobsRef })
		}
	}
	return out
}

/** The rundown store holding `id` (under ?jobs= first, then every jobs root), or null. */
export async function findRundown(config, id, jobsRef, ctx = {}) {
	for (const ref of [...new Set([jobsRef, ...jobsRefs(config)].filter(Boolean))]) {
		let root
		try {
			root = resolveConfiguredRef(config, ref, ctx) // ?jobs= comes from a request: configured folders only
		} catch {
			continue
		}
		if (!(await isReachable(root))) continue
		const store = new RundownStore(root)
		const rundown = await store.read(id).catch(() => null)
		if (rundown) return { jobsRef: ref, store, rundown }
	}
	return null
}

function jobsRefs(config) {
	return [...new Set([...(config.jobsRoots || []), config.defaultJobsRoot, 'local'].filter(Boolean))]
}
