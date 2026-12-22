/**
 * Whole pieces: which part of a project a piece of work owns, how scattered the work on each part was, and which
 * earlier piece a new job should go to instead of starting a piece of its own. No model, no writes.
 *
 * A piece is one goal: every job whose title has the same goal (`goalOf`: "Fix 2 of X", "X · Build (round 3)" and
 * "Check LH-12: X" are all X) in the same project. An area is the folder a changed file is in. The files come from
 * what the engine writes on each finished job (`changed.files`, see overlap.mjs), so this reads the yard's own work,
 * not a guess.
 *
 *   scatter    per project and area, over the last `days`: how many separate pieces and how many bots changed it.
 *              An area changed by at least `scattered.pieces` pieces from at least `scattered.owners` bots is
 *              scattered: nobody owned it, and each piece judged its own part.
 *   ownerOf    the piece that owns the areas a new job will change: the one with the most finished jobs there lately
 *              (the newest wins a tie). A planner gives the new work to that piece's job and bot (a new round on it),
 *              not to a new piece.
 *   replay     runs ownerOf over a record in time order, with only what was known at each moment, and counts how
 *              many new pieces started in an area another piece already owned. It is the measure of a rule that
 *              sends such work to the owner, taken on past work before the rule is switched on.
 *
 * Files every job adds a line to (a changelog, a decisions list), lock files, files made from the code, tests and
 * documents (reports, notes) are left out: they say nothing about which part of the product a job was about. So is a
 * common area: one that more than `common` of a project's pieces changed in the window (a tools or scripts folder
 * every piece adds to). A new job goes to an owner only when the owner worked in at least `match` of its areas.
 * docs/pieces.md has the reasons.
 */
import { kindOfFile } from './overlap.mjs'
import { goalOf } from './tracks.mjs'

export const PIECES = { days: 30, scattered: { pieces: 4, owners: 2 }, depth: 4, common: 0.25, match: 0.5 }
const DAY = 86_400_000
const SKIP = new Set(['lock file', 'made from the code', 'a list every job adds to', 'test', 'document'])

/** The area a file belongs to: its folder, cut to `depth` parts. A file at the top is its own area. */
export function areaOf(file, depth = PIECES.depth) {
  const parts = String(file || '').replace(/^\.\//, '').split('/').filter(Boolean)
  if (!parts.length) return ''
  if (parts.length === 1) return parts[0]
  return parts.slice(0, Math.min(parts.length - 1, depth)).join('/')
}

/** The areas a list of files touches, without the files that say nothing about a part of the product. */
export function areasOf(files = [], depth = PIECES.depth) {
  const out = new Set()
  for (const f of files) if (f && !SKIP.has(kindOfFile(f))) out.add(areaOf(f, depth))
  out.delete('')
  return [...out]
}

/** The piece a job belongs to: its project and its goal. */
export function pieceOf(job) {
  return `${job.projectId || ''}\n${goalOf(job.title)}`
}

const whenOf = (job) => Date.parse(job.completedAt || job.changed?.at || job.updatedAt || job.createdAt || '') || 0
const botOf = (job) => job.bot || job.assigneeAgentId || ''

/** The finished work of a record that changed files, oldest first: { job, piece, areas, at }. */
export function workOf(jobs = [], { depth = PIECES.depth } = {}) {
  const out = []
  for (const job of jobs) {
    const files = job?.changed?.files
    if (!Array.isArray(files) || !files.length || job.status === 'cancelled') continue
    const areas = areasOf(files, depth)
    if (areas.length) out.push({ job, piece: pieceOf(job), areas, at: whenOf(job) })
  }
  return out.sort((a, b) => a.at - b.at)
}

/**
 * Per project and area over the window: pieces, bots, jobs, the first and last change, and whether it was scattered.
 * Most scattered first.
 */
export function scatter(jobs = [], { now = Date.now(), days = PIECES.days, scattered = PIECES.scattered, depth = PIECES.depth } = {}) {
  const from = now - days * DAY
  const rows = new Map()
  for (const w of workOf(jobs, { depth })) {
    if (w.at < from || w.at > now) continue
    for (const area of w.areas) {
      const key = `${w.job.projectId || ''}\n${area}`
      const row = rows.get(key) || { projectId: w.job.projectId || '', area, pieces: new Set(), bots: new Set(), jobs: 0, first: w.at, last: w.at }
      row.pieces.add(w.piece); if (botOf(w.job)) row.bots.add(botOf(w.job)); row.jobs++
      row.first = Math.min(row.first, w.at); row.last = Math.max(row.last, w.at)
      rows.set(key, row)
    }
  }
  return [...rows.values()].map((r) => ({
    projectId: r.projectId, area: r.area, pieces: r.pieces.size, bots: r.bots.size, jobs: r.jobs,
    days: Math.round((r.last - r.first) / DAY),
    scattered: r.pieces.size >= scattered.pieces && r.bots.size >= scattered.owners,
    goals: [...r.pieces].map((p) => p.split('\n')[1]),
  })).sort((a, b) => b.pieces - a.pieces || b.jobs - a.jobs)
}

/**
 * The piece that owns the areas these files are in, from the finished work given (only work of the same project,
 * within the window, not the asking piece itself), or null when no piece has worked there lately.
 * { goal, piece, job, bot, area, jobs, others }: `job` is the owner's newest job, the one a new round goes on.
 */
export function ownerOf(files = [], jobs = [], { projectId = '', goal = '', now = Date.now(), days = PIECES.days, depth = PIECES.depth, common = PIECES.common, match = PIECES.match, work = null } = {}) {
  const self = `${projectId}\n${goalOf(goal)}`
  const from = now - days * DAY
  const mine = (work || workOf(jobs, { depth })).filter((w) => w.at >= from && w.at <= now && (w.job.projectId || '') === projectId && w.piece !== self)
  const shared = commonAreas(mine, common)
  const want = new Set(areasOf(files, depth).filter((a) => !shared.has(a)))
  if (!want.size) return null
  const by = new Map()
  for (const w of mine) {
    const hit = w.areas.filter((a) => want.has(a))
    if (!hit.length) continue
    const row = by.get(w.piece) || { piece: w.piece, jobs: 0, last: 0, job: null, areas: new Set() }
    row.jobs += hit.length
    for (const a of hit) row.areas.add(a)
    if (w.at >= row.last) { row.last = w.at; row.job = w.job }
    by.set(w.piece, row)
  }
  const ranked = [...by.values()].filter((r) => r.areas.size >= Math.ceil(want.size * match)).sort((a, b) => b.areas.size - a.areas.size || b.jobs - a.jobs || b.last - a.last)
  if (!ranked.length) return null
  const top = ranked[0]
  return { goal: top.piece.split('\n')[1], piece: top.piece, job: top.job.identifier || top.job.id, bot: botOf(top.job), area: [...top.areas][0], areas: [...top.areas], jobs: top.jobs, others: ranked.length - 1 }
}

/** The areas more than `share` of the pieces in this work changed: common ground no piece owns. Needs five pieces. */
export function commonAreas(work = [], share = PIECES.common) {
  const pieces = new Map()
  for (const w of work) { const set = pieces.get(w.piece) || new Set(); for (const a of w.areas) set.add(a); pieces.set(w.piece, set) }
  const out = new Set()
  if (pieces.size < 5) return out
  const count = new Map()
  for (const set of pieces.values()) for (const a of set) count.set(a, (count.get(a) || 0) + 1)
  for (const [a, n] of count) if (n / pieces.size > share) out.add(a)
  return out
}

/**
 * Replay a record through ownerOf: at the first finished job of each new piece, would an earlier piece have owned
 * the area? Counts per project: new pieces, routed (an owner existed), and the bots that would have kept the work.
 */
export function replay(jobs = [], { days = PIECES.days, depth = PIECES.depth, from = 0 } = {}) {
  const work = workOf(jobs, { depth })
  const seen = new Set()
  const out = new Map()
  for (let i = 0; i < work.length; i++) {
    const w = work[i]
    if (seen.has(w.piece)) continue
    seen.add(w.piece)
    if (w.at < from) continue
    const before = work.slice(0, i)
    const owner = ownerOf(w.job.changed.files, [], { projectId: w.job.projectId || '', goal: w.job.title, now: w.at, days, depth, work: before })
    const row = out.get(w.job.projectId || '') || { projectId: w.job.projectId || '', newPieces: 0, routed: 0, toAnotherBot: 0, examples: [] }
    row.newPieces++
    if (owner) {
      row.routed++
      if (owner.bot && owner.bot !== botOf(w.job)) row.toAnotherBot++
      if (row.examples.length < 5) row.examples.push({ piece: goalOf(w.job.title), owner: owner.goal, area: owner.area })
    }
    out.set(row.projectId, row)
  }
  return [...out.values()].sort((a, b) => b.newPieces - a.newPieces)
}
