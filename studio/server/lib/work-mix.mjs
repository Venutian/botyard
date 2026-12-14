/**
 * The work mix: how much of what the crew opens is a project's own work, and how much is the crew looking after itself.
 *
 * Every job is one of three kinds:
 *   work     a project's own work: built, checked, fixed or landed in a project. A check, fix, ruling, unblock or answer
 *            that names another job (`LH-12`) is the kind of the job it names; a job in no project under a parent is its
 *            parent's kind. A job in no project that opened project jobs under itself (the lead's plan of the next work)
 *            is work too: it is how the projects' work is made. A plan that opened none stays upkeep.
 *   hunt     looking for new work to take on (money ideas, scouting), when the yard names its patterns.
 *   upkeep   everything else: audits of the crew, improvement findings, digests, model grading, second reads, notices,
 *            and any job in no project that names no project's job.
 *
 * The share of upkeep among the jobs opened in the last days can be held to a limit (for example 10%), and so can
 * the same work opened again and again, where the yard sets those limits: the engine refuses a job past either (engine/guard.mjs, guardMix), and the
 * Status page shows the mix. The yard can add its own patterns in `<config>/work-mix.json`:
 *
 *   { "upkeepShare": 0.1, "days": 7, "minJobs": 30, "repeatLimit": 3, "huntPerDay": 6,
 *     "upkeep": ["^Doctor\\b"], "hunt": ["^Scout:"] }
 *
 * Both limits are off until the yard sets them (a share of 1 holds nothing back; a repeat limit of 0 counts nothing), as
 * a yard whose bots work outside projects would otherwise be stopped. The share is held only once the window has
 * `minJobs` jobs (30), so a new yard is not held back by its first few. The Status page shows the mix either way.
 *
 * (Without a limit, most finished jobs can be the crew's own while products stand still.)
 */
import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './home.mjs'

export const DEFAULTS = Object.freeze({ upkeepShare: 1, days: 7, repeatLimit: 0, huntPerDay: 0, minJobs: 30, upkeep: [], hunt: [] })

/** Titles that are the crew looking after itself, wherever they sit. */
const UPKEEP = [
  /^\s*Doctor\b/i, /^\s*Improve:/i, /\bdigest\b/i, /^\s*Grade \d+ new\b/i, /^\s*Health notice\b/i, /^\s*Second read\b/i,
  /^\s*Said twice\b/i, /^\s*Runaway guard\b/i, /^\s*Crew watch\b/i, /^\s*Audit\b/i,
]
/** A title that names another job: the first `ABC-123` in it. */
const REF = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/
/** Steps that only carry another job's work: they take the kind of the job they name. */
const CARRIES = /^\s*(Check|Fix \d+ of|Review|Rule on landing|Ruling|Unblock|Decide next step|Answer a bot|Land)\b/i
/** Kinds that are never refused: the steps that put finished work into main, the checks of a named job, its fix rounds and
 * the rulings that finish work already built, and the plan that opens the projects' work. New upkeep
 * is still held. */
const NEVER_REFUSED = /^\s*(Rule on landing|Unblock|Land\b|Decide next step|Plan:|Ruling\b|Check\s+[A-Z][A-Z0-9]{1,9}-\d+|Fix \d+ of\b)/i
/** A landing titled the owner's way ("Crew: the watch fix lands in main") is a landing all the same. */
const LANDS = /\b(lands?|landed|landing)\s+(in|into|on)\s+main\b/i

const patterns = (list) => (Array.isArray(list) ? list : []).flatMap((p) => { try { return [new RegExp(String(p), 'i')] } catch { return [] } })

/** The yard's own settings file: in the engine's own data folder when it is given one (a test's yard stays in its own
 * folder), else in the home folder's config. */
export const mixFile = (dataDir = '') => (dataDir ? path.join(path.resolve(dataDir), 'config', 'work-mix.json') : path.join(configDir(), 'work-mix.json'))

/** The yard's settings, over the defaults ('' for none: the defaults alone). */
export function mixSettings(file = mixFile()) {
  let own = {}
  try { own = file ? JSON.parse(fs.readFileSync(file, 'utf8')) || {} : {} } catch { /* none: the defaults */ }
  const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d)
  return {
    upkeepShare: num(own.upkeepShare, DEFAULTS.upkeepShare, 0, 1),
    days: num(own.days, DEFAULTS.days, 1, 60),
    repeatLimit: num(own.repeatLimit, DEFAULTS.repeatLimit, 0, 100),
    minJobs: num(own.minJobs, DEFAULTS.minJobs, 0, 100000),
    huntPerDay: num(own.huntPerDay, DEFAULTS.huntPerDay, 0, 1000),
    upkeep: [...UPKEEP, ...patterns(own.upkeep)],
    hunt: patterns(own.hunt),
  }
}

/**
 * A job's kind: 'work', 'hunt' or 'upkeep'. `lookup(ref)` and `parent(id)` give the named job and the parent job
 * ({ title, projectId, parentId }) or null; `children(id)` the jobs opened under one ([{ projectId }]); a chain is
 * followed three deep at most.
 */
export function kindOf(job, { lookup = () => null, parent = () => null, children = () => [], settings = mixSettings(), projects = [] } = {}, depth = 0) {
  const title = String(job?.title || '')
  if (settings.hunt.some((p) => p.test(title))) return 'hunt'
  if (settings.upkeep.some((p) => p.test(title))) return 'upkeep'
  if (depth < 3) {
    const ref = CARRIES.test(title) ? REF.exec(title)?.[1] : ''
    const named = ref ? lookup(ref) : null
    if (named) return kindOf(named, { lookup, parent, settings, projects }, depth + 1)
    // A job filed in a project is that project's work, whatever it hangs under: the lead's plan is a job in no project,
    // and every build it opened under itself was read as the plan's kind, upkeep, and refused (while the builders stood idle).
    if (job?.projectId) return 'work'
    const above = job?.parentId ? parent(job.parentId) : null
    if (above) return kindOf(above, { lookup, parent, settings, projects }, depth + 1)
  }
  if (job?.projectId) return 'work'
  // A job in no project that opened jobs in a project under itself made the projects' work (13 Dec 2026: the lead's 67
  // plans of the week counted as upkeep, put the crew's share at 18% and so had every audit and second read refused).
  // Only the job itself is looked at: a job in no project under such a plan is not made work by its plan's builds.
  if (depth === 0 && job?.id && (children(job.id) || []).some((c) => c?.projectId)) return 'work'
  // A job filed in no project whose title starts with a project's name ("Lamp: the roof") is that project's work.
  // So is a ruling, plan, check or review whose subject is a project ("Ruling: Lamp: allow one merge").
  const lower = title.toLowerCase().replace(/^\s*(ruling|plan|check|review|idea|second read|unblock|decide next step)\s*:\s*/, '')
  return projects.some((name) => name && lower.startsWith(`${String(name).toLowerCase()}:`)) ? 'work' : 'upkeep'
}

/** True when a job of this title may be refused by the mix (the landing steps and critical work never are). */
export const refusable = ({ title = '', priority = '' } = {}) => priority !== 'critical' && !NEVER_REFUSED.test(title) && !LANDS.test(title)

/**
 * True for a new job that goes on from work already built: it names a commit or branch to start from (a fix round, a
 * landing, the next try at a failed check). It finishes work instead of opening new work, so the upkeep share does not
 * hold it back (finishing and landing come first), though the repeat limit still does.
 */
export const continuesBuild = (body = {}) => Boolean(body.baseRef || body.executionWorkspaceSettings?.workspaceStrategy?.baseRef || body.startFrom)

/** The same work, whatever day, time, round or job number it carries: what the repeat limit counts. */
export function workKey(title) {
  return String(title || '').toLowerCase()
    .replace(/\b\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*( \d{4})?\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(t[\d:.]+z?)?\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\(?\bround \d+\)?/g, ' ')
    .replace(/\b[a-z][a-z0-9]{1,9}-\d+\b/g, ' ')
    .replace(/\b(try|attempt) \d+( of \d+)?\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** The jobs opened under each job: Map(parent id → [job]). */
export function childrenOf(jobs) {
  const out = new Map()
  for (const j of jobs || []) if (j?.parentId) out.set(j.parentId, [...(out.get(j.parentId) || []), j])
  return out
}

/**
 * The mix of the jobs opened in the window: counts of each kind and the upkeep share.
 * @param {Array<{ title: string, projectId?: string, parentId?: string, identifier?: string, id?: string, createdAt?: string }>} jobs
 *   every job the lookups may need, with the ones opened in the window among them
 */
export function mixOf(jobs, { now = Date.now(), settings = mixSettings(), projects = [] } = {}) {
  const list = Array.isArray(jobs) ? jobs : []
  const byRef = new Map(list.filter((j) => j.identifier).map((j) => [j.identifier, j]))
  const byId = new Map(list.filter((j) => j.id).map((j) => [j.id, j]))
  const under = childrenOf(list)
  const since = now - settings.days * 86_400_000
  const counts = { work: 0, hunt: 0, upkeep: 0 }
  const upkeepTitles = new Map()
  for (const j of list) {
    if ((Date.parse(j.createdAt || '') || 0) < since) continue
    const kind = kindOf(j, { lookup: (r) => byRef.get(r) || null, parent: (id) => byId.get(id) || null, children: (id) => under.get(id) || [], settings, projects })
    counts[kind] += 1
    if (kind === 'upkeep') { const k = workKey(j.title).replace(/\d+/g, ' ').trim().split(/\s+/).slice(0, 3).join(' '); upkeepTitles.set(k, (upkeepTitles.get(k) || 0) + 1) }
  }
  const total = counts.work + counts.hunt + counts.upkeep
  return {
    days: settings.days, limit: settings.upkeepShare, ...counts, total,
    share: total ? counts.upkeep / total : 0,
    over: total > 0 && counts.upkeep / total > settings.upkeepShare,
    // What the upkeep was, most first: the first words of its titles.
    top: [...upkeepTitles].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([what, n]) => ({ what, n })),
  }
}
