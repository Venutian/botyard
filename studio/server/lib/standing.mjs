/**
 * Where a project stands, in one place for every view (the yard, the crew map, the Status page and the phone): its
 * care level (docs/care.md), whether it is parked, shelved or finished, and with it whether it belongs to the quiet
 * part of each view. Build projects are worked; the rest are quiet, except a Watch project whose script check is red,
 * which comes back to the top flagged until the check passes again.
 *
 * Pure apart from `readWatch`, which reads the watch script's last round (crew/care-watch.py writes it).
 */
import fs from 'node:fs'
import path from 'node:path'
import { careOf, readGoal } from './goal.mjs'
import { crewDir } from './home.mjs'

/** The looks a bay can have on the yard, and the words the pages use for them. */
export const LOOKS = ['build', 'watch', 'keep', 'frozen', 'parked']
export const CARE_WORDS = { build: 'Build', watch: 'Watch', keep: 'Keep', frozen: 'Frozen' }
export const STATE_WORDS = { parked: 'Parked', shelved: 'On the shelf', finished: 'Finished' }

/** The watch script's state file: by project name, each check's last result. */
export const watchFile = (env = process.env) => path.join(crewDir(env), 'care-watch.json')

/**
 * The watch script's last round, per project: { at, ok, red: [check names], checks: [{ name, ok, at }], none }.
 * `ok` is null when no check has run yet; `none` when the project is at watch with no check set. {} when unread.
 */
export function readWatch(file = watchFile()) {
  let data = null
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} }
  return watchResults(data)
}

/** The same from the file's contents. */
export function watchResults(data) {
  const out = {}
  const projects = data && typeof data.projects === 'object' ? data.projects : {}
  const faults = Array.isArray(data?.faults) ? data.faults.map(String) : []
  for (const [name, p] of Object.entries(projects)) {
    const checks = Object.entries(p?.checks || {}).map(([check, c]) => ({ name: check, ok: typeof c?.ok === 'boolean' ? c.ok : null, at: Number(c?.at) || 0 }))
    const ran = checks.filter((c) => c.ok !== null)
    const red = ran.filter((c) => !c.ok).map((c) => c.name)
    out[name] = {
      at: Math.max(0, ...ran.map((c) => c.at)) * 1000 || 0,
      ok: ran.length ? !red.length : null,
      red,
      checks,
      none: faults.some((f) => f.startsWith(`${name} is at watch but has no check set`)),
    }
  }
  return out
}

/**
 * One project's standing.
 * @param {{ name: string, description?: string, status?: string, pausedAt?: string|null }} project the engine's project
 * @param {{ shelved?: Iterable<string>, watch?: Record<string, object> }} [given] the shelf, and the watch script's round
 * @returns {{ care: string, every: number, state: ''|'parked'|'shelved'|'finished', look: string, quiet: boolean, red: boolean, watch: object|null }}
 */
export function standingOf(project = {}, { shelved = [], watch = {} } = {}) {
  const goal = readGoal(project.description || '')
  const care = careOf(goal, { status: project.status || '' })
  const dw = String(goal.doneWhen || '')
  const state = new Set(shelved).has(project.name) ? 'shelved'
    : project.pausedAt || /^\s*parked\b/i.test(dw) ? 'parked'
    : project.status === 'completed' || /^\s*none\b/i.test(dw) ? 'finished'
    : ''
  const checked = care.level === 'watch' ? watch[project.name] || { at: 0, ok: null, red: [], checks: [], none: false } : null
  const red = Boolean(checked && checked.ok === false)
  // The owner's care level shows first, even on a shelved project; a build project that is shelved, parked or finished
  // is greyed.
  const look = care.level !== 'build' ? care.level : state ? 'parked' : 'build'
  return { care: care.level, every: care.every || 0, state, look, quiet: (care.level !== 'build' || Boolean(state)) && !red, red, watch: checked }
}

/**
 * The projects in the owner's work order (the ranked ones first, the rest as the engine lists them), each with its
 * standing and its rank among the build projects (0 for a quiet one).
 */
export function standings(projects, { ranked = [], shelved = [], watch = {} } = {}) {
  const at = new Map(ranked.map((name, i) => [name, i]))
  const list = (Array.isArray(projects) ? projects : []).filter((p) => p?.name && !p.archivedAt)
    .map((p, i) => ({ p, r: at.has(p.name) ? at.get(p.name) : ranked.length + i }))
    .sort((a, b) => a.r - b.r)
  let rank = 0
  return list.map(({ p }) => {
    const s = standingOf(p, { shelved, watch })
    return { id: String(p.id || p.name), name: p.name, ...s, rank: s.care === 'build' && !s.state ? ++rank : 0 }
  })
}
