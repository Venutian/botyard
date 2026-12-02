/**
 * The runaway guard. One script or bot may open so many jobs in an hour, and one bot may start so many runs.
 * Past that, the engine refuses the job or holds the run, and puts one card a day per creator before the owner
 * with what tripped and the counts. (1 Dec: a scan made 1,273 jobs about its own jobs in five hours.)
 */
import { Refused, createCard, createJob, note } from './write.mjs'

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
