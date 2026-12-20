/**
 * The runaway guard. One script or bot may open so many jobs in an hour, and one bot may start so many runs.
 * Past that, the engine refuses the job or holds the run, and puts one card a day per creator before the owner
 * with what tripped and the counts. (Without it, a scan can open jobs about its own jobs without end.)
 */
import { Refused, createCard, createJob, note } from './write.mjs'
import { careIn, parseCare, withCare } from '../lib/goal.mjs'
import { childrenOf, continuesBuild, kindOf, mixSettings, refusable, workKey } from '../lib/work-mix.mjs'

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
export function guardRun(store, agent, now, { look = false } = {}) {
  const started = store.row('SELECT COUNT(*) AS n FROM runs WHERE agent_id = ? AND created_at >= ?', agent.id, iso(now - HOUR)).n
  if (started < GUARD.runsPerHour) return ''
  const why = `${agent.name || agent.id} started ${started} runs in the last hour; the limit is ${GUARD.runsPerHour}.`
  // A look (the page asking why a job waits) says the same and writes nothing.
  if (!look) tripped(store, agent.companyId, `bot:${agent.id}`, why, now)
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
 * The care guard (a finished site must not keep getting jobs that only re-check the same score). A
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

/**
 * The mix guard (most of the crew's jobs should be project work, not its own upkeep). lib/work-mix.mjs says what each job is; here every bot and script
 * is held to it, whatever made the job, so no new timer or loop can fill the crew's days with its own upkeep again:
 *   upkeep  refused while the crew's own upkeep is at its share of the jobs opened in the window (10% unless the yard says);
 *   repeat  the same work (lib/work-mix.mjs workKey) opened `repeatLimit` times in the window is not opened again: a loop
 *           that reopens what did not work (one idea's test was "written" 20 times in a week) stops at the limit;
 *   hunt    looking for new work is held to the yard's own number a day, when it sets one.
 * The owner and the engine are never refused, nor critical work, nor the steps that land finished work in main. A
 * refusal is a 429 the opener reads, like the runaway guard's; it is noted once a day per opener, with no card.
 */
// The engine started by the service reads the yard's file (useMixFile), at most once a minute; an engine that was not
// told (a test's store) holds nothing back, as a yard with no settings.
let mixFile = null
let mixCache = { at: 0, settings: null }
const settingsNow = (now) => {
  if (!mixCache.settings || now - mixCache.at > 60_000) mixCache = { at: now, settings: mixFile ? mixSettings(mixFile) : mixSettings('') }
  return mixCache.settings
}
/** Read the yard's `work-mix.json` (the service's engine does, at its start). */
export function useMixFile(file) { mixFile = file || null; mixCache = { at: 0, settings: null } }
/** For tests: settings to use instead of a file (null goes back to the file, if one was named). */
export function setMixSettings(settings) { mixCache = settings ? { at: Infinity, settings } : { at: 0, settings: null } }

const MIX_ROWS = "SELECT id, identifier, title, project_id AS projectId, parent_id AS parentId, created_at AS createdAt FROM jobs WHERE created_at >= ? AND conversation_agent_id IS NULL AND hidden_at IS NULL"

/** The kinds of the jobs opened since `since`, with the store looked in for the jobs they name. */
export function mixRows(store, since, settings) {
  const rows = store.rows(MIX_ROWS, since)
  const byRef = new Map(rows.map((r) => [r.identifier, r]))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const pick = 'SELECT id, identifier, title, project_id AS projectId, parent_id AS parentId FROM jobs WHERE '
  const lookup = (ref) => byRef.get(ref) || store.row(`${pick}identifier = ?`, ref) || null
  const parent = (id) => byId.get(id) || store.row(`${pick}id = ?`, id) || null
  const projects = store.rows('SELECT name FROM projects WHERE archived_at IS NULL').map((r) => r.name)
  // A job's children are opened after it, so the window holds them all for any job in it.
  const under = childrenOf(rows)
  const children = (id) => under.get(id) || []
  return { rows, kind: (job) => kindOf(job, { lookup, parent, children, settings, projects }) }
}

/** Why the mix refuses this new job, or '' when it may be made. */
export function mixRefusal(store, body, who, now, settings = settingsNow(now)) {
  if (!who || !refusable(body)) return ''
  const since = iso(now - settings.days * 86_400_000)
  const { rows, kind } = mixRows(store, since, settings)
  const mine = kind(body)
  if (settings.repeatLimit > 0) {
    const key = workKey(body.title)
    const again = key ? rows.filter((r) => workKey(r.title) === key).length : 0
    if (again >= settings.repeatLimit) {
      return `Repeat guard: "${String(body.title).slice(0, 120)}" is the same work as ${again} jobs opened in the last ${settings.days} days; `
        + 'it is not opened again. Find why it does not finish, and fix that instead.'
    }
  }
  // Work that goes on from a build (a fix round, a landing, a next try) finishes what was built: no share holds it back.
  if (continuesBuild(body)) return ''
  if (mine === 'hunt' && settings.huntPerDay > 0) {
    const day = iso(now - 86_400_000)
    const today = rows.filter((r) => r.createdAt >= day && kind(r) === 'hunt').length
    if (today >= settings.huntPerDay) return `Mix guard: ${today} jobs looking for new work were opened in the last day; the yard allows ${settings.huntPerDay}.`
  }
  // Upkeep the yard keeps whatever the share (its daily audit, its one digest): still counted as upkeep, never refused
  // by the share. A refused daily audit read as a success for days and nothing was audited.
  if (mine === 'upkeep' && (settings.kept || []).some((p) => p.test(String(body.title || '')))) return ''
  if (mine === 'upkeep') {
    const upkeep = rows.filter((r) => kind(r) === 'upkeep').length
    const share = (upkeep + 1) / (rows.length + 1)
    if (rows.length + 1 >= settings.minJobs && share > settings.upkeepShare) {
      return `Mix guard: the crew's own upkeep would be ${Math.round(share * 100)}% of the ${rows.length + 1} jobs opened in the last `
        + `${settings.days} days; at most ${Math.round(settings.upkeepShare * 100)}% may be. Project work goes first: this job was not made. `
        + 'Put it in a project\'s own job if it is that project\'s work.'
    }
  }
  return ''
}

/**
 * Each refusal is counted, by opener and piece of work, per day (`guard.refused`, details { who, title, why, count }):
 * a refusal is meant to stop a loop once, and one asked for again and again is a stall someone must see. Thousands of refusals
 * can pile up unseen, and the owner only learns it when little moves.
 */
export function countRefusal(store, who, body, why, now) {
  const key = `refused:${who}:${workKey(body.title).slice(0, 120)}@${iso(now).slice(0, 10)}`
  const row = store.object("SELECT raw FROM activity WHERE entity_type = 'guard' AND entity_id = ?", key)
  if (row) {
    store.put('activity', { ...row, details: { ...row.details, count: (Number(row.details?.count) || 1) + 1, lastAt: iso(now), why: String(why).slice(0, 300) } })
    return
  }
  note(store, 'guard.refused', { type: 'guard', id: key }, ENGINE, { who, title: String(body.title || '').slice(0, 200), why: String(why).slice(0, 300), count: 1, lastAt: iso(now) }, now)
}

/** The refusals of the last `hours`, most asked for first: [{ who, title, why, count, lastAt }]. */
export function refusalsSince(store, now, hours = 24) {
  const since = iso(now - hours * HOUR)
  return store.objects("SELECT raw FROM activity WHERE action = 'guard.refused' AND created_at >= ?", iso(now - (hours + 24) * HOUR))
    .map((r) => r.details || {}).filter((d) => (d.lastAt || '') >= since)
    .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
}

/** Refuse a new job the mix keeps out (429, like the runaway guard), noted once a day per opener and counted per work. */
export function guardMix(store, body, actor, now) {
  const who = creatorOf({ agent: actor?.agent, user: actor?.user, description: body.description })
  const why = mixRefusal(store, body, who, now)
  if (!why) return
  const key = `mix:${who}@${iso(now).slice(0, 10)}`
  if (!store.row("SELECT id FROM activity WHERE entity_type = 'guard' AND entity_id = ?", key)) note(store, 'guard.mix', { type: 'guard', id: key }, ENGINE, { why }, now)
  countRefusal(store, who, body, why, now)
  throw new Refused(429, why)
}
