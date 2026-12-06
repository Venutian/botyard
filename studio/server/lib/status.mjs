/**
 * The Status page (docs/status.md): where every project stands, read by script at run time and never by a bot.
 *
 * A row is one project: what is done, what is left and how much, in numbers and plain words. Two parts:
 * - the project's own DONE WHEN, from the engine's project description (lib/goal.mjs), handed to the reader;
 * - a reader: one script per project in the readers folder, printing one JSON object on stdout:
 *
 *   { "project": "Lamp", "headline": "19 of 152 judged rows not met",
 *     "done": ["..."], "left": [{ "what": "judged rows not met", "number": 19 }],
 *     "percent": 88, "percentHow": "133 of 152 judged rows met",
 *     "nextStep": "Fix the 19 rows", "waits": "crew", "updated": "2026-12-01T09:00:00Z" }
 *
 * A project with no reader, or whose reader failed or printed nothing the page can read, says so with the
 * reason: a number the script cannot read is never invented here. Nothing here writes to a product.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { places } from './home.mjs'
import { readGoal, shipStanding } from './goal.mjs'
import { call, companyId } from './engine.mjs'

/** How often the readers are run again: a page left open asks at most this often. */
const FRESH_MS = 60_000
/** A reader that runs longer than this is stopped: the page says it did not answer in time. */
const READER_MS = 20_000
const MAX_OUT = 400_000

/** The folder the readers live in: the yard's own `status` folder, or one named by BOTYARD_STATUS_READERS. */
export const readersDir = (env = process.env) => (env.BOTYARD_STATUS_READERS || '').trim() || path.join(places(env).data, 'status')

/** A project's name as its reader's file is named, the way the engine names a project's address. */
export function slugOf(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
}

const RUNNERS = { '.mjs': 'node', '.js': 'node', '.py': 'python3' }

/** Run one reader and read what it printed. Never throws: a reader that fails says why. */
export function runReader(file, { project = '', doneWhen = '', timeout = READER_MS } = {}) {
  const runner = RUNNERS[path.extname(file).toLowerCase()]
  if (!runner) return Promise.resolve({ ok: false, why: `a reader is a .mjs, .js or .py file; this one is ${path.extname(file) || 'no extension'}` })
  return new Promise((resolve) => {
    execFile(runner, [file, '--project', project, '--done-when', doneWhen], { timeout, maxBuffer: MAX_OUT }, (err, stdout) => {
      const out = String(stdout || '').trim()
      // A reader that did not exit 0 did not finish its read: what it printed on the way out is not
      // measured progress, whatever it says (the check of 1 Dec 2026: percent 100 from an exiting-1 reader).
      if (err) return resolve({ ok: false, why: err.code === 'ENOENT' ? 'its reader file could not be run' : `its reader stopped: ${String(err.message || err).slice(0, 160)}` })
      let data = null
      try { data = JSON.parse(out) } catch { return resolve({ ok: false, why: 'its reader printed no JSON the page can read' }) }
      resolve({ ok: true, data })
    })
  })
}

/** The reader file a project's row would run, or '' when it has none. */
export function readerFile(dir, name) {
  const base = path.join(dir, slugOf(name))
  for (const ext of ['.mjs', '.js', '.py']) if (fs.existsSync(base + ext)) return base + ext
  return ''
}

const listOf = (value, max = 12) => (Array.isArray(value) ? value.slice(0, max).map((x) => String(x ?? '').trim()).filter(Boolean) : [])
const leftOf = (value, max = 12) => (Array.isArray(value) ? value.slice(0, max).map((x) => ({ what: String(x?.what ?? '').trim(), number: x?.number })).filter((x) => x.what) : [])
const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : null)
const WAITS = new Set(['crew', 'owner', 'ruling', 'nobody'])

/** One project's row, from what its reader printed. Percent stays null when nothing measured it. */
export function statusRow({ name = '', rank = 0, description = '' }, read) {
  const goal = readGoal(description)
  const data = read?.ok ? read.data || {} : {}
  const row = {
    slug: slugOf(name),
    name,
    rank,
    goal: goal.goal,
    doneWhen: goal.doneWhen,
    ship: shipStanding(goal),
    headline: String(data.headline || '').slice(0, 200),
    done: listOf(data.done),
    left: leftOf(data.left),
    percent: num(data.percent),
    percentHow: String(data.percentHow || '').slice(0, 200),
    nextStep: String(data.nextStep || '').slice(0, 200),
    waits: WAITS.has(data.waits) ? data.waits : '',
    updated: data.updated ? String(data.updated).slice(0, 40) : '',
  }
  if (!read?.ok) Object.assign(row, { percent: null, why: read?.why || 'no reader' })
  else if (row.percent === null) row.why = 'its reader did not say a percent'
  return row
}

/** Every project's row, in the order given (the owner's ranking), each with its reader run once. */
export async function statusRows(projects, { dir = readersDir(), now = Date.now() } = {}) {
  const live = (Array.isArray(projects) ? projects : []).filter((p) => p?.name && !p.archivedAt)
  return Promise.all(live.map(async (p, rank) => {
    const file = readerFile(dir, p.name)
    const read = file ? await runReader(file, { project: p.name, doneWhen: readGoal(p.description || '').doneWhen }) : { ok: false, why: 'no reader' }
    return statusRow({ name: p.name, rank, description: p.description || '' }, read)
  }))
}

let cached = { at: 0, view: null }

/** Every project's row, with the readers run at most once a minute. */
export async function statusView({ force = false, now = Date.now() } = {}) {
  if (!force && cached.view && now - cached.at < FRESH_MS) return cached.view
  const id = await companyId().catch(() => '')
  const projects = id ? await call(`/companies/${id}/projects`).catch(() => []) : []
  const rows = await statusRows(projects, { now })
  const view = { rows, readers: process.env.BOTYARD_DEMO ? 'status' : readersDir(), noReader: rows.filter((r) => r.why === 'no reader').map((r) => r.name), checkedAt: now }
  // A yard with no project yet (or an engine not answering) is not remembered: the next ask reads again.
  if (rows.length) cached = { at: now, view }
  return view
}