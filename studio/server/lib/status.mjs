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
import { places, studioRoot } from './home.mjs'
import { readGoal, shipStanding } from './goal.mjs'
import { call, companyId } from './engine.mjs'
import { guardFolder, readGuard } from './guard.mjs'
import { readWatch, standingOf } from './standing.mjs'
import { mixOf, mixSettings } from './work-mix.mjs'

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]))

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

/** The readers this repository ships (status-readers/): the last place a project's reader is looked for. */
export const SHIPPED = path.join(studioRoot(), 'status-readers')

const RUNNERS = { '.mjs': 'node', '.js': 'node', '.py': 'python3' }

/** Run one reader and read what it printed. Never throws: a reader that fails says why. */
export function runReader(file, { project = '', doneWhen = '', timeout = READER_MS } = {}) {
  const runner = RUNNERS[path.extname(file).toLowerCase()]
  if (!runner) return Promise.resolve({ ok: false, why: `a reader is a .mjs, .js or .py file; this one is ${path.extname(file) || 'no extension'}` })
  return new Promise((resolve) => {
    execFile(runner, [file, '--project', project, '--done-when', doneWhen], { timeout, maxBuffer: MAX_OUT, cwd: path.dirname(path.dirname(file)) }, (err, stdout) => {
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

/**
 * The reader file a project's row would run, or '' when it has none: the readers folder's own file first, then the ones shipped in status-readers/, then
 * the one the project keeps in its own repository (`.botyard/status.mjs`) -- after the ones shipped in status-readers/ (reviewed and tested here), the one the project keeps in its own repository, so a builder writes and merges it the
 * way it writes any other code and a new project measures itself without anyone copying a file by hand.
 */
export function readerFile(dir, name, repo = '', shipped = SHIPPED) {
  const bases = [path.join(dir, slugOf(name)), ...(shipped ? [path.join(shipped, slugOf(name))] : []), ...(repo ? [path.join(repo, '.botyard', 'status')] : [])]
  for (const base of bases) for (const ext of ['.mjs', '.js', '.py']) if (fs.existsSync(base + ext)) return base + ext
  return ''
}

/** The folder a project's code lives in, from the engine's project, or ''. */
export const repoOf = (project) => String(project?.codebase?.effectiveLocalFolder || project?.primaryWorkspace?.cwd || '').trim()

const listOf = (value, max = 12) => (Array.isArray(value) ? value.slice(0, max).map((x) => String(x ?? '').trim()).filter(Boolean) : [])
const leftOf = (value, max = 12) => (Array.isArray(value) ? value.slice(0, max).map((x) => ({ what: String(x?.what ?? '').trim(), number: x?.number })).filter((x) => x.what) : [])
const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : null)
const WAITS = new Set(['crew', 'owner', 'ruling', 'nobody'])

// ── what the engine itself says about a project: its jobs, its pace, where it stands ─────────────────────────

const DAY = 86_400_000
/** The engine's word for "every job" in a list (it pages at 1,000 otherwise, which cut a busy week short). */
const ALL = 100000
/** How far back the page reads finished jobs: the pace is a week's, the newest finished ones are shown. */
const PACE_DAYS = 7
/** How far back the page reads finished jobs, so a project's newest plan and its jobs are found. */
const PLAN_DAYS = 120
/** Jobs that are not a plan's own pieces of work: the plan, its checks, reviews and fixes of a check, rulings. */
const NOT_PLANNED = /^(Plan|Check|Review|Second read|Fix \d+ of|Ruling|Rule on|Idea|Doctor|Improve|Answer a bot|Unblock|Decide next step)\b/i
const SHOWN = 4
const OPEN_STATES = ['in_progress', 'in_review', 'blocked', 'todo']
const stampOf = (i) => Date.parse(i.completedAt || i.lastActivityAt || i.updatedAt || i.createdAt || '') || 0
const titleOf = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 140)
const jobLine = (i, bots) => ({ id: String(i.id || ''), ref: String(i.identifier || ''), title: titleOf(i.title), bot: bots.get(i.assigneeAgentId) || '', at: new Date(stampOf(i) || 0).toISOString() })

/**
 * One project's jobs, read from the engine's own lists: what runs now, what is blocked, what is next and what was
 * finished lately, the counts, and the newest plan with how much of it is done. Counts and the pace use the
 * top-level jobs only: a job's rounds (build, check, review) are one piece of work, not four.
 */
export function jobsOf(issues, projectId, { bots = new Map(), now = Date.now() } = {}) {
  const mine = (Array.isArray(issues) ? issues : []).filter((i) => i?.projectId === projectId)
  const top = mine.filter((i) => !i.parentId)
  const open = (st) => top.filter((i) => i.status === st)
  const done = top.filter((i) => i.status === 'done').sort((a, b) => stampOf(b) - stampOf(a))
  const since = now - PACE_DAYS * DAY
  const plans = top.filter((i) => /^Plan:/i.test(i.title || '')).sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))
  const plan = plans[0]
  // The newest plan's jobs: the ones opened since it, in this project, that are not plans themselves.
  const planned = plan ? top.filter((i) => i !== plan && !NOT_PLANNED.test(i.title || '') && Date.parse(i.createdAt || '') >= Date.parse(plan.createdAt || '')) : []
  const last = mine.reduce((m, i) => Math.max(m, Date.parse(i.lastActivityAt || i.updatedAt || '') || 0), 0)
  return {
    working: open('in_progress').length,
    review: open('in_review').length,
    // A blocked round holds its job up as much as a blocked job does: every level counts here.
    blocked: mine.filter((i) => i.status === 'blocked').length,
    waiting: open('todo').length,
    open: top.filter((i) => OPEN_STATES.includes(i.status)).length,
    doneWeek: done.filter((i) => stampOf(i) >= since).length,
    lastMoved: last ? new Date(last).toISOString() : '',
    now: mine.filter((i) => i.status === 'in_progress').sort((a, b) => stampOf(b) - stampOf(a)).slice(0, SHOWN).map((i) => jobLine(i, bots)),
    stuck: mine.filter((i) => i.status === 'blocked').slice(0, SHOWN).map((i) => jobLine(i, bots)),
    next: open('todo').sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || '')).slice(0, SHOWN).map((i) => jobLine(i, bots)),
    lately: done.slice(0, SHOWN).map((i) => jobLine(i, bots)),
    plan: plan ? {
      ref: String(plan.identifier || ''),
      at: plan.createdAt || '',
      jobs: planned.filter((i) => i.status !== 'cancelled').length,
      done: planned.filter((i) => i.status === 'done').length,
    } : null,
  }
}

/**
 * How a project moves: the jobs finished in the last week and how long the open ones take at that pace, with its
 * ship date. The open jobs are only what is planned so far, not the whole goal, so the page never calls a project
 * "on track" from jobs: only late, stalled, nothing open, or moving. How far the goal is comes from a reader.
 */
export function paceOf(jobs, ship) {
  const j = jobs || {}
  const open = j.open || 0
  if (!open) return { word: 'nothing open', tone: ship ? 'bad' : 'warn', text: ship ? 'No job is open, so nothing moves it toward its ship date.' : 'No job is open.' }
  if (!j.doneWeek) return { word: 'stalled', tone: 'bad', text: `No job finished in ${PACE_DAYS} days; ${open} open.` }
  const days = Math.ceil(open / (j.doneWeek / PACE_DAYS))
  const text = `${j.doneWeek} finished in ${PACE_DAYS} days; at that pace the ${open} open take about ${days} ${days === 1 ? 'day' : 'days'}.`
  if (ship?.overdue) return { word: 'late', tone: 'bad', text, days }
  return { word: 'moving', tone: 'good', text, days }
}

/** One word for where a project is: finished, parked, idle (no job open), blocked, stalled, or moving. */
export function phaseOf({ status = '', pausedAt = null } = {}, goal = {}, jobs = {}) {
  const dw = String(goal.doneWhen || '')
  if (status === 'completed' || /^none\b/i.test(dw)) return 'finished'
  if (pausedAt || /^parked\b/i.test(dw) || (status === 'backlog' && !jobs.open && !jobs.doneWeek)) return 'parked'
  if (!jobs.open) return 'idle'
  if (!jobs.working && jobs.blocked && !jobs.waiting && !jobs.review) return 'blocked'
  if (!jobs.working && !jobs.doneWeek) return 'stalled'
  return 'moving'
}

/** What a project at care level keep or frozen says without a reader: done, nothing open, nothing to measure. */
export function restingRow(row) {
  if (row.care !== 'keep' && row.care !== 'frozen') return null
  const word = row.care === 'frozen' ? 'frozen' : 'keep'
  return {
    percent: 100,
    headline: `Done, care: ${word}, no open goal`,
    percentHow: `no open goal at care level ${word}, so nothing is left to measure`,
    nextStep: row.care === 'frozen' ? 'Nothing: the project is set aside.' : 'Nothing: scripts keep it healthy.',
    waits: 'nobody',
    why: '',
  }
}

/** One project's row, from what its reader printed. Percent stays null when nothing measured it. */
export function statusRow({ name = '', rank = 0, description = '', project = {}, jobs = null, now = Date.now(), shelved = [], watch = {} }, read) {
  const goal = readGoal(description)
  const ship = shipStanding(goal, new Date(now))
  const data = read?.ok ? read.data || {} : {}
  const row = {
    slug: slugOf(name),
    name,
    rank,
    goal: goal.goal,
    doneWhen: goal.doneWhen,
    ship,
    first: goal.first,
    openNow: goal.open,
    headline: String(data.headline || '').slice(0, 200),
    done: listOf(data.done),
    left: leftOf(data.left),
    percent: num(data.percent),
    percentHow: String(data.percentHow || '').slice(0, 200),
    nextStep: String(data.nextStep || '').slice(0, 200),
    waits: WAITS.has(data.waits) ? data.waits : '',
    updated: data.updated ? String(data.updated).slice(0, 40) : '',
    jobs: jobs || null,
    phase: jobs ? phaseOf(project, goal, jobs) : '',
    pace: jobs ? paceOf(jobs, ship) : null,
    // Its care level and whether it sits with the quiet ones (lib/standing.mjs); a red watch check brings it back up.
    ...pick(standingOf({ ...project, name, description }, { shelved, watch }), ['care', 'every', 'state', 'quiet', 'red', 'watch']),
  }
  // A project the jobs show parked or finished is quiet too, as it was before care levels.
  if (!row.red && (row.phase === 'parked' || row.phase === 'finished')) row.quiet = true
  if (!read?.ok && (!read?.why || read.why === 'no reader')) {
    // A project the owner holds at care level keep or frozen has no open goal to measure: it reads as done, said so
    // plainly, instead of "no reader". A project with a reader that failed is never covered by this.
    const held = restingRow(row)
    if (held) return Object.assign(row, held)
  }
  if (!read?.ok) Object.assign(row, { percent: null, why: read?.why || 'no reader' })
  else if (row.percent === null) row.why = 'its reader did not say a percent'
  return row
}

/** The projects in the owner's ranking (guard.json "ranked"), the ones it does not name after them as the engine lists them. */
export function rankedProjects(projects, ranked = []) {
  const at = new Map((Array.isArray(ranked) ? ranked : []).map((name, i) => [name, i]))
  return (Array.isArray(projects) ? projects : [])
    .map((p, i) => ({ p, r: at.has(p?.name) ? at.get(p.name) : at.size + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.p)
}

/** Every project's row, in the order given (the owner's ranking), each with its reader run once. */
export async function statusRows(projects, { dir = readersDir(), now = Date.now(), issues = null, bots = new Map(), shelved = [], watch = {} } = {}) {
  const live = (Array.isArray(projects) ? projects : []).filter((p) => p?.name && !p.archivedAt)
  return Promise.all(live.map(async (p, rank) => {
    const file = readerFile(dir, p.name, repoOf(p))
    const read = file ? await runReader(file, { project: p.name, doneWhen: readGoal(p.description || '').doneWhen }) : { ok: false, why: 'no reader' }
    const jobs = issues ? jobsOf(issues, p.id, { bots, now }) : null
    return statusRow({ name: p.name, rank, description: p.description || '', project: p, jobs, now, shelved, watch }, read)
  }))
}

/** The jobs the rows are read from: every open one, and the ones finished in the pace's week. */
async function engineJobs(id, now) {
  // Far enough back to find each project's newest plan and its jobs; the pace still counts only its own week.
  const since = new Date(now - PLAN_DAYS * DAY).toISOString()
  const [open, done, dropped, agents] = await Promise.all([
    call(`/companies/${id}/issues?view=compact&status=${OPEN_STATES.join(',')}&limit=${ALL}`),
    call(`/companies/${id}/issues?view=compact&status=done&settledSince=${encodeURIComponent(since)}&limit=${ALL}`),
    // Cancelled ones too, for the work mix: what was opened counts, however it ended.
    call(`/companies/${id}/issues?view=compact&status=cancelled&settledSince=${encodeURIComponent(since)}&limit=${ALL}`).catch(() => []),
    call(`/companies/${id}/agents`).catch(() => []),
  ])
  return { issues: [...(open || []), ...(done || [])], dropped: dropped || [], bots: new Map((agents || []).map((a) => [a.id, a.name])) }
}

let cached = { at: 0, view: null }

/** Every project's row, with the readers run at most once a minute. `quick` never runs them: it answers at once. */
export async function statusView({ force = false, quick = false, now = Date.now() } = {}) {
  if (!force && cached.view && now - cached.at < FRESH_MS) return cached.view
  // The page's first ask does not wait for the readers (ten seconds on a yard with many projects): it is given
  // the last answer however old, or no rows yet, marked as being read again, and asks once more for the fresh one.
  if (quick && !force) return { ...(cached.view || { rows: [], mix: null, noReader: [], checkedAt: 0 }), reading: true }
  const id = await companyId().catch(() => '')
  const projects = id ? await call(`/companies/${id}/projects`).catch(() => []) : []
  // The rows still come when the job lists do not answer: each then says its jobs were not read.
  const read = id ? await engineJobs(id, now).catch(() => null) : null
  const guard = readGuard(guardFolder())
  const rows = await statusRows(rankedProjects(projects, guard.ranked), { now, issues: read?.issues || null, bots: read?.bots, shelved: guard.shelved, watch: readWatch() })
  // How much of what the crew opened was project work (lib/work-mix.mjs), with the yard's limit on its own upkeep.
  const live = (projects || []).filter((p) => !p.archivedAt).map((p) => p.name)
  const mix = read ? mixOf([...read.issues, ...read.dropped], { now, settings: mixSettings(), projects: live }) : null
  const view = { rows, mix, readers: process.env.BOTYARD_DEMO ? 'status' : readersDir(), noReader: rows.filter((r) => r.why === 'no reader').map((r) => r.name), checkedAt: now }
  // A yard with no project yet (or an engine not answering) is not remembered: the next ask reads again.
  if (rows.length) cached = { at: now, view }
  return view
}