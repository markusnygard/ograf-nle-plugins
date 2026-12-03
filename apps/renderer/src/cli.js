// SPDX-FileCopyrightText: 2026 Yle
// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises'
import path from 'node:path'
import { JobStore, loadConfig, resolveRef, defaultData, planRender, readManifest, splitGraphicRef, FORMATS, getFormat } from '@ograf-nle/core'
import { renderJob, loadGraphic } from './render-job.js'
import { renderToDir } from './capture.js'
import { detectTiming, planTiming } from './timing.js'
import { findRundown } from './rundowns.js'
import { exportResolveTitles } from './resolve-titles.js'

const USAGE = `ograf-render <command> [options]

Commands:
  create  --jobs <root> [--graphic <ref>] --format <fmt> --duration <frames> [--data <json|@file>]
          Create a job (without --graphic: a draft; pick the graphic in the editor). Prints {"jobId": ...}.
  edit    --jobs <root> --job <id> [--duration <frames>] [--format <fmt>]
          Open the job in the editor window (starts the service if needed). Returns immediately.
  serve   Run the background service (tray + localhost API). Default when started without arguments.
  render  --jobs <root> --job <id> [--force]
          Render the job to a new revision (reuses an identical one unless --force).
  update  --jobs <root> --job <id> [--data <json|@file>] [--format <fmt>] [--duration <frames>] [--out-frame <n>|auto] [--steps <n,n…>] [--render]
  info    --jobs <root> --job <id>
  prune   --jobs <root> --job <id> [--keep 5]
  probe   --graphic <dir> [--data <json|@file>]
          Report how the graphic reacts to time: "scheduled" (follows the out marker) or "self-timed".
  adhoc   --graphic <dir> --out <dir> --format <fmt> --duration <frames> [--data <json|@file>] [--out-frame <n>] [--steps <n,n…>]
          Render straight to a folder, without a job store.
  resolve-titles --rundown <id> [--format <fmt>] [--seconds 20] [--titles <dir>]
          Write an imported SPX rundown as DaVinci Resolve OGraf titles (no rendering): one title per
          item with its texts, in Resolve's titles folder under "OGraf SPX - <project> <rundown>".
          --format skips items not made for that size.

<root> and <ref> are absolute paths or "alias:path" resolved through the config file.
Formats: ${Object.keys(FORMATS).join(' ')}
         (vertical 1080x1920 and square 1080x1080 need a graphic that declares the size; adhoc renders anyway)
Output is JSON lines on stdout ({"event":"progress"|"done"|"error", ...}).
Options: --config <file>  --project <project file, for project-relative roots>  --verbose`

function parseArgs(argv) {
	const [cmd, ...rest] = argv
	const opts = {}
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i]
		if (!a.startsWith('--')) throw new Error(`Unexpected argument "${a}"`)
		const key = a.slice(2)
		const next = rest[i + 1]
		if (next === undefined || next.startsWith('--')) opts[key] = true
		else {
			opts[key] = next
			i++
		}
	}
	return { cmd, opts }
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')

/** --out-frame <n|auto> and --steps <n,n,…> (multi-step "continue" frames; "-" = automatic) -> job schedule. */
function scheduleFromOpts(opts) {
	const s = {}
	if (opts['out-frame'] !== undefined && opts['out-frame'] !== 'auto') s.outFrame = Number(opts['out-frame'])
	if (opts.steps !== undefined && opts.steps !== true) s.steps = String(opts.steps).split(',').map((v) => (v.trim() === '-' ? null : Number(v)))
	return Object.keys(s).length ? s : 'auto'
}

async function parseData(v) {
	if (v === undefined) return undefined
	const text = v.startsWith('@') ? await fs.readFile(v.slice(1), 'utf8') : v
	return JSON.parse(text.replace(/^﻿/, '')) // Windows tools often write a BOM
}

function req(opts, key) {
	if (opts[key] === undefined || opts[key] === true) throw new Error(`Missing --${key}`)
	return opts[key]
}

function int(v, key) {
	const n = Number(v)
	if (!Number.isInteger(n) || n < 1) throw new Error(`--${key} must be a positive integer`)
	return n
}

function progressEmitter() {
	let last = 0
	return ({ done, total }) => {
		const now = Date.now()
		if (done === total || now - last > 250) {
			last = now
			emit({ event: 'progress', done, total })
		}
	}
}

export async function runCli(argv) {
	const { cmd, opts } = parseArgs(argv)
	if (!cmd || cmd === 'help' || opts.help) {
		process.stdout.write(USAGE + '\n')
		return 0
	}
	const config = await loadConfig(opts.config)
	const ctx = { projectFile: opts.project }
	const log = opts.verbose ? (m) => process.stderr.write(m + '\n') : () => {}
	const store = () => new JobStore(resolveRef(config, req(opts, 'jobs'), ctx))

	switch (cmd) {
		case 'create': {
			// Without --graphic this creates a draft job; the editor then shows the library picker.
			let graphic = null
			let manifest = null
			if (opts.graphic) {
				;({ manifest } = await loadGraphic(config, opts.graphic, ctx))
				graphic = { ref: opts.graphic, id: manifest.id, version: manifest.version }
			}
			const job = await store().create({
				graphic,
				data: (await parseData(opts.data)) ?? (manifest ? defaultData(manifest) : {}),
				format: req(opts, 'format'),
				durationFrames: int(req(opts, 'duration'), 'duration'),
			})
			emit({ event: 'done', jobId: job.jobId, job })
			return 0
		}
		case 'update': {
			const s = store()
			const id = req(opts, 'job')
			const patch = {}
			const data = await parseData(opts.data)
			if (data !== undefined) patch.data = data
			if (opts.format) patch.format = opts.format
			if (opts.duration) patch.durationFrames = int(opts.duration, 'duration')
			if (opts['out-frame'] !== undefined || opts.steps !== undefined) patch.schedule = scheduleFromOpts(opts)
			const job = await s.update(id, patch)
			if (!opts.render) {
				emit({ event: 'done', job })
				return 0
			}
			const r = await renderJob({ store: s, jobId: id, config, onProgress: progressEmitter(), log, ...ctx })
			emit({ event: 'done', job, ...r })
			return 0
		}
		case 'render': {
			const s = store()
			const id = req(opts, 'job')
			const r = await renderJob({ store: s, jobId: id, config, force: !!opts.force, onProgress: progressEmitter(), log, ...ctx })
			emit({ event: 'done', jobId: id, ...r })
			return 0
		}
		case 'info': {
			const s = store()
			const id = req(opts, 'job')
			const current = await s.current(id)
			emit({
				event: 'done',
				job: await s.read(id),
				revisions: await s.revisions(id),
				current,
				currentDir: await s.currentDir(id),
				render: current ? await s.readRenderInfo(id, current) : null,
			})
			return 0
		}
		case 'prune': {
			const removed = await store().prune(req(opts, 'job'), opts.keep ? int(opts.keep, 'keep') : 5)
			emit({ event: 'done', removed })
			return 0
		}
		case 'probe': {
			const g = splitGraphicRef(req(opts, 'graphic')) // "folder" or "folder#NAME.ograf.json" (template packs)
			const graphicDir = path.resolve(g.ref)
			const { manifest } = await readManifest(graphicDir, g.manifestFile)
			const data = (await parseData(opts.data)) ?? defaultData(manifest)
			emit({ event: 'done', graphic: manifest.name, timing: await detectTiming({ graphicDir, manifest, data, log }) })
			return 0
		}
		case 'adhoc': {
			const g = splitGraphicRef(req(opts, 'graphic')) // "folder" or "folder#NAME.ograf.json" (template packs)
			const graphicDir = path.resolve(g.ref)
			const { manifest } = await readManifest(graphicDir, g.manifestFile)
			const data = (await parseData(opts.data)) ?? defaultData(manifest)
			const timing = await detectTiming({ graphicDir, manifest, data, layout: getFormat(req(opts, 'format')).layout, log })
			const schedule = scheduleFromOpts(opts)
			const plan = planRender(manifest, { format: req(opts, 'format'), durationFrames: int(req(opts, 'duration'), 'duration'), schedule }, planTiming(timing))
			const outDir = path.resolve(req(opts, 'out'))
			const t0 = Date.now()
			const r = await renderToDir({ graphicDir, manifest, data, plan, outDir, onProgress: progressEmitter(), log })
			emit({ event: 'done', outDir, ...r, schedule: plan.schedule, outAt: plan.outAt, timing, renderMs: Date.now() - t0 })
			return 0
		}
		case 'resolve-titles': {
			const found = await findRundown(config, req(opts, 'rundown'), opts.jobs, ctx)
			if (!found) throw new Error(`No rundown ${opts.rundown}`)
			if (opts.format) getFormat(opts.format)
			const r = await exportResolveTitles({
				config,
				rundown: found.rundown,
				rundownRoot: found.store.root,
				format: opts.format || undefined,
				seconds: opts.seconds ? int(opts.seconds, 'seconds') : undefined,
				titlesDir: opts.titles ? path.resolve(opts.titles) : undefined,
				ctx,
			})
			emit({ event: 'done', ...r })
			return 0
		}
		default:
			throw new Error(`Unknown command "${cmd}"\n\n${USAGE}`)
	}
}

export { emit, parseArgs }
