/**
 * The yard's jobs, kept beside the pages that read them.
 *
 * The map, the Work list, Needs you, the flow and the phone each asked the engine for every job the yard has
 * ever had (`issues?limit=100000`, 17 MB with 7,900 jobs) and read it again after every write. This keeps the
 * list instead: read once from the engine's feed (`GET /companies/:id/job-changes`, engine/job-feed.mjs), a
 * thousand jobs at a time, and brought up to date with only the jobs that changed since. Every job here is the
 * row the job list gives, in the list's own order, so a reader gets what the whole-list ask gave it. One thing
 * comes later than it did: a mark the engine writes on a job without moving its times (a budget hold, an overlap
 * wait) is here within a minute, not at the next ask. No reader of this list reads those marks; one that
 * must have them at once asks for the job itself.
 *
 * The jobs are for reading only, and shared by every reader: under the test runner they are frozen, so a
 * reader that changes one fails its test instead of changing what the next reader sees.
 *
 * An engine without the feed (an older one, or a test's stand-in) is told apart by its answer, and `keptJobs`
 * gives null: the reader asks for the whole list as before.
 */
import { frozen } from '../engine/direct.mjs'
import { EngineError, call, companyId, refOf } from './engine.mjs'

const PRIORITY = { critical: 0, high: 1, medium: 2, low: 3 }
const rank = (priority) => PRIORITY[priority] ?? 4
const backwards = (a, b) => (a < b ? 1 : a > b ? -1 : 0)
/** The job list's order (engine/read.mjs): priority, then the latest activity, the latest change, the id, each newest first. */
export const inListOrder = (a, b) => rank(a.priority) - rank(b.priority)
  || backwards(a.lastActivityAt ?? '', b.lastActivityAt ?? '') || backwards(a.updatedAt ?? '', b.updatedAt ?? '') || backwards(a.id, b.id)

/** How long an engine that has no feed is not asked for one again. */
const NO_FEED_MS = 60_000
const MOST_PAGES = 400
const FREEZE = Boolean(process.env.NODE_TEST_CONTEXT)

// One list per engine and company: this service's own engine by its company, a caller's own engine by its fetcher.
const mine = new Map()
const theirs = new WeakMap()

function stateOf(id, options) {
  let byCompany = mine
  if (options?.fetcher) {
    byCompany = theirs.get(options.fetcher)
    if (!byCompany) theirs.set(options.fetcher, byCompany = new Map())
  }
  let state = byCompany.get(id)
  if (!state) byCompany.set(id, state = { place: '', byId: new Map(), changedAt: new Map(), seq: 0, home: {}, view: null, noFeedAt: -Infinity, turn: Promise.resolve() })
  return state
}

const isFeed = (answer) => Boolean(answer) && typeof answer.place === 'string' && Array.isArray(answer.jobs) && Array.isArray(answer.gone)

/** Ask the feed for what changed and take it in. False when the engine has no feed. */
async function follow(state, id, options) {
  let changed = false
  const next = state.seq + 1
  for (let page = 0; page < MOST_PAGES; page++) {
    let answer
    try {
      answer = await call(`/companies/${id}/job-changes${state.place ? `?after=${encodeURIComponent(state.place)}` : ''}`, options)
    } catch (err) {
      // No such path: an engine from before the feed. Anything else (the engine is down, the caller is refused) is the caller's to hear.
      if (err instanceof EngineError && (err.status === 404 || err.status === 405)) return false
      throw err
    }
    if (!isFeed(answer)) return false
    if (answer.reset && state.byId.size) { state.byId.clear(); state.changedAt.clear(); changed = true }
    for (const gone of answer.gone) if (state.byId.delete(gone)) { state.changedAt.delete(gone); changed = true }
    for (const job of answer.jobs) {
      state.byId.set(job.id, FREEZE ? frozen(job) : job)
      state.changedAt.set(job.id, next)
      // The code each job is shown with, for every text that names a job by its code (lib/engine.mjs withRefs).
      refOf(job)
      changed = true
    }
    state.place = answer.place
    if (!answer.more) break
  }
  if (changed) {
    state.seq = next
    const list = [...state.byId.values()].sort(inListOrder)
    // What a reader holds does not change under it: the next change makes a new one.
    state.view = { home: state.home, list, byId: new Map(state.byId), byCode: new Map(list.map((job) => [job.identifier, job])), seq: next, changedAt: new Map(state.changedAt) }
  }
  return true
}

/**
 * Every job of the yard as the job list gives them, up to date with the engine as it is now.
 * A caller that already knows the company's id passes it, and the engine is not asked for it again.
 * @returns {Promise<null | { list: object[], byId: Map<string, object>, byCode: Map<string, object>, seq: number, changedAt: Map<string, number> }>}
 *   `list` is in the list's order and is the same array until a job changes; `seq` moves whenever it does;
 *   `changedAt` says, per job, the `seq` at which it last changed; `home` is the same object for every reading
 *   of one engine's list. What is given is not changed afterwards. Null from an engine that has no feed.
 */
export async function keptJobs(options, company = null) {
  const id = company || await companyId(options)
  const state = stateOf(id, options)
  if (Date.now() - state.noFeedAt < NO_FEED_MS) return null
  // One reader at a time takes the feed in; each asks for itself, so none is answered from before its own write.
  const turn = state.turn.catch(() => {}).then(() => follow(state, id, options))
  state.turn = turn
  if (!(await turn)) { state.noFeedAt = Date.now(); return null }
  // An engine with no job yet: an empty list, the same one until a job comes.
  return state.view ||= { home: state.home, list: [], byId: new Map(), byCode: new Map(), seq: 0, changedAt: new Map() }
}

/** For tests: start from nothing, as after a restart. */
export function forgetKeptJobs() { mine.clear() }
