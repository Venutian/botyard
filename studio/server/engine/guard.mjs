/**
 * The runaway guard. One script or bot may open so many jobs in an hour, and one bot may start so many runs.
 * Past that, the engine refuses the job or holds the run, and puts one card a day per creator before the owner
 * with what tripped and the counts. (1 Dec: a scan made 1,273 jobs about its own jobs in five hours.)
 */
import { Refused, createCard, createJob, note } from './write.mjs'
import { careIn, parseCare, withCare } from '../lib/goal.mjs'

/** The limits, per creator and per hour. */
export const GUARD = { jobsPerHour: 20, runsPerHour: 30 }

const HOUR = 3_600_000
const ENGINE = { user: 'engine:guard' }
const SIGN = /<!-- [\w-]*script: ([^>]+?) -->/
const iso = (ms) => new Date(ms).toISOString()

/** Who opens a job: `bot:<id>` or `script:<name>` (its key, or the sign in its text). The owner and the engine are not capped: ''. */
export function creatorOf({ agent, user, description }) {
  if (agent) return `bot:${agent}`
  const signed = SIGN.exec(description || '')?.[1]?.trim()
  if (signed) return `script:${signed}`
  return String(user || '').startsWith('script:') ? user : ''
}

const nameOf = (store, who) => (who.startsWith('bot:') ? store.row('SELECT name FROM agents WHERE id = ?', who.slice(4))?.name || who : who.slice(7))

/** Refuse a new job when its creator already opened the hour's limit. */
export function guardJob(store, companyId, body, actor, now) {
  const who = creatorOf({ agent: actor?.agent, user: actor?.user, description: body.description })
  if (!who) return
  const made = store.rows('SELECT created_by_agent_id AS agent, created_by_user_id AS user, description FROM jobs WHERE created_at >= ?', iso(now - HOUR))
    .filter((row) => creatorOf(row) === who).length
  if (made < GUARD.jobsPerHour) return
  const why = `${nameOf(store, who)} opened ${made} jobs in the last hour; the limit is ${GUARD.jobsPerHour}.`
  tripped(store, companyId, who, why, now)
  throw new Refused(429, `Runaway guard: ${why} This job was not made; try again in an hour.`)
}

/** Why a bot's next run waits, or '' when it is under the hour's limit. */
export function guardRun(store, agent, now) {
  const started = store.row('SELECT COUNT(*) AS n FROM runs WHERE agent_id = ? AND created_at >= ?', agent.id, iso(now - HOUR)).n
  if (started < GUARD.runsPerHour) return ''
  const why = `${agent.name || agent.id} started ${started} runs in the last hour; the limit is ${GUARD.runsPerHour}.`
  tripped(store, agent.companyId, `bot:${agent.id}`, why, now)
  return `Runaway guard: ${why} The run waits until the hour has room.`
}

/** One card a day per creator: a job for the owner with the counts on it. */
function tripped(store, companyId, who, why, now) {
  const key = `${who}@${iso(now).slice(0, 10)}`
  if (store.row("SELECT id FROM activity WHERE entity_type = 'guard' AND entity_id = ?", key)) return
  note(store, 'guard.tripped', { type: 'guard', id: key }, ENGINE, { why }, now)
  const title = `Runaway guard stopped ${nameOf(store, who)}`
  const job = createJob(store, companyId, { title, description: `${why}\n\nMore is refused (jobs) or held (runs) until the hour has room. Look at what keeps making them.`, status: 'blocked', priority: 'high' }, { now, actor: ENGINE })
  createCard(store, job.id, { kind: 'request_confirmation', title, summary: `${why} Close this when it is looked at.`, decisionKind: 'other' }, { now, actor: ENGINE })
}

/**
 * The care guard (the owner, 8 Dec 2026: a finished site kept getting jobs that only re-checked the same score). A
 * project's CARE mark (lib/goal.mjs) says how much attention it gets, and the engine holds every opener to it, so no
 * planner, timer or bot can flood a finished project, whatever made the job:
 *   keep    a bot or script opens no job there, unless its brief says the owner asked (an OWNER ASKED: line);
 *   watch   the same, and the watch check (script:care-watch) may open the job for a check that turned red;
 *   frozen  no bot or script opens a job there at all, and no run starts on one of its jobs.
 * The owner and the engine (its tracks' steps) are never refused, nor a job made under an existing one, nor a step of
 * work already open there ("X · Check", "Fix 1 of X · Build" while X is open): work in flight is finished, not cut.
 */
export const WATCHER = 'script:care-watch'
const OWNER_ASKED = /^\W*OWNER ASKED:\s*\S/m

export function careLevel(store, projectId) {
  if (!projectId) return 'build'
  const row = store.row('SELECT description FROM projects WHERE id = ?', projectId)
  return parseCare(careIn(row?.description))?.level || 'build'
}

const STEP_OF = /^\s*Fix \d+ of\s+|\s+·\s+.*$/g
const baseTitle = (title) => String(title || '').replace(STEP_OF, '').trim()
const isStep = (title) => baseTitle(title) !== String(title || '').trim()

/** True when the title is a step of a job still open in the project (review rounds, fixes, checks of started work). */
function continuesOpen(store, body) {
  if (!body.projectId || !isStep(body.title)) return false
  const base = baseTitle(body.title)
  return store.rows("SELECT title FROM jobs WHERE project_id = ? AND status NOT IN ('done', 'cancelled')", body.projectId).some((r) => baseTitle(r.title) === base)
}

/** Why a new job may not be made under the project's care level, or '' when it may. Pure, given the level. */
export function careRefusal(level, body, who, continues = false) {
  if (!who || level === 'build' || body.parentId) return ''
  if (continues && level !== 'frozen') return ''
  if (level === 'frozen') return 'Care guard: the project is frozen (CARE: frozen): no bot or script opens a job there until the owner changes that.'
  if (OWNER_ASKED.test(body.description || '')) return ''
  if (level === 'watch' && who === WATCHER) return ''
  return `Care guard: the project is at care level ${level} (done${level === 'watch' ? ', checked by a script' : ''}): it gets no planned work. `
    + 'A job is opened there only when the owner asks (put an OWNER ASKED: line naming where he did) '
    + (level === 'watch' ? 'or its watch check turns red.' : 'or something in it is broken and he says so.')
}

/** Refuse a new job a bot or script opens in a project its care level keeps out. */
export function guardCare(store, body, actor) {
  const who = creatorOf({ agent: actor?.agent, user: actor?.user, description: body.description })
  const level = careLevel(store, body.projectId)
  const why = careRefusal(level, body, who, level !== 'build' && continuesOpen(store, body))
  if (why) throw new Refused(409, why)
}

/**
 * A bot or script that rewrites a project's description keeps its CARE mark: only the owner sets the care level,
 * and the one bot or script the project's care is handed to (`careBy`: the one that made the project, or one the
 * owner names), so a script that opens a project for a test can also wind it down when the test ends.
 */
export function keepCare(before, after, actor, careBy = null) {
  const who = creatorOf({ agent: actor?.agent, user: actor?.user })
  if (!who || (careBy && who === careBy)) return after
  const was = careIn(before)
  return careIn(after) === was ? after : withCare(after, was)
}

/** Why a run on this job waits for the project's care level, or '' (only frozen holds runs). */
export function careHold(store, job) {
  if (job.conversationAgentId || careLevel(store, job.projectId) !== 'frozen') return ''
  return 'The project is frozen (CARE: frozen): nothing runs on it until the owner changes that.'
}
