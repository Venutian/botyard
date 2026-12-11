/**
 * The record: one list of what happened and what started it.
 *
 * Every change the engine makes is already written down as it is made (the `activity` rows: a job opened, a card
 * answered, a run ended, a bot paused), each with who did it. What was missing is the one question an owner who has
 * been away asks: what happened that nobody was watching? This reads the rows as one list, says for each what
 * started it (the owner, a bot, a script, a helper on the timetable, or the engine itself), and can leave out
 * everything the owner did. A run's start is written here too, with what woke it, so a run can be followed back to
 * its cause; scripts and the timetable add their own lines (a helper switched off, something mended).
 *
 * Rows are only ever added. Nothing here changes or removes one.
 */
import { randomUUID } from 'node:crypto'
import { OWNER } from './caller.mjs'
import { Refused } from './write.mjs'

const iso = (ms) => new Date(ms).toISOString()
export const STARTERS = ['owner', 'bot', 'script', 'helper', 'engine']

/** What started a row, from who is written on it. */
export function startedBy(row = {}) {
  const type = row.actor_type ?? row.actorType ?? ''
  const id = String(row.actor_id ?? row.actorId ?? '')
  if (type === 'agent') return 'bot'
  if (id.startsWith('helper:')) return 'helper'
  if (id.startsWith('script:')) return 'script'
  if (type === 'system' || id === 'engine' || id.startsWith('engine:')) return 'engine'
  if (id === OWNER || id === 'owner' || id === '') return 'owner'
  return 'script'
}

/** The plain words for an action; an action not listed reads as its own name with the dots as spaces. */
const WORDS = {
  'issue.created': 'opened a job', 'issue.updated': 'changed a job', 'issue.interaction_created': 'asked on a card',
  'issue.interaction_answered': 'answered a card', 'issue.interaction_accepted': 'accepted a card', 'issue.interaction_rejected': 'said no on a card',
  'issue.interaction_withdrawn': 'took a card back', 'issue.interaction_cancelled': 'cancelled a card', 'issue.interaction_expired': 'let a card run out',
  'issue.interaction_applied_by_default': 'answered a card with its default', 'issue.interaction_default_reversed': 'reversed a default answer',
  'issue.interaction_answered_by_rule': 'answered a card by a standing rule', 'issue.work_product_created': 'left a piece of work',
  'run.started': 'started a run', 'heartbeat.succeeded': 'a run ended well', 'heartbeat.failed': 'a run failed', 'heartbeat.timed_out': 'a run was stopped at its time limit', 'heartbeat.cancelled': 'a run was cancelled',
  'agent.created': 'added a bot', 'agent.updated': 'changed a bot', 'agent.paused': 'paused a bot', 'agent.resumed': 'resumed a bot', 'agent.terminated': 'removed a bot', 'agent.session_reset': 'reset a bot\'s sessions',
  'agent.instructions_saved': 'saved a bot\'s instructions', 'agent.config_rolled_back': 'took a bot\'s settings back',
  'project.created': 'added a project', 'project.updated': 'changed a project', 'project.archived': 'shelved a project',
  'blocked.swept': 'swept the blocked jobs', 'track.saved': 'saved a track', 'request.started': 'started a request', 'trip.land_refused': 'a landing was refused', 'trip.waived': 'a check was waived',
  'breaker.stopped': 'stopped a job whose runs changed nothing', 'breaker.skipped': 'did not start a run that had nothing new', 'breaker.restarted': 'a stopped job started again',
  'bot.refused': 'was refused something outside its lane',
  'helper.first_failure': 'a helper failed', 'helper.switched_off': 'a helper was switched off', 'mend': 'mended by itself',
}
export const wordsFor = (action) => WORDS[action] || String(action || '').replace(/[._]/g, ' ')

/** Write a run's start: what woke it and who asked. Called in the same step that makes the run. */
export function noteRunStart(store, made, wake, now = Date.now()) {
  store.put('activity', {
    id: randomUUID(), action: 'run.started', entityType: 'heartbeat_run', entityId: made.id,
    actorType: wake?.requestedByActorType === 'agent' ? 'agent' : (wake?.requestedByActorId || OWNER) === OWNER && wake?.source === 'automation' ? 'system' : 'user',
    actorId: wake?.requestedByActorId || OWNER, agentId: made.agentId, runId: made.id,
    details: { issueId: made.issueId, source: wake?.source || '', reason: wake?.reason || '' }, createdAt: iso(now),
  })
}

/**
 * A line a script or the timetable adds: `{ action, what, by, job }`. `by` is the script's or helper's name; the
 * caller's own identity is used when it has one. Only actions in ADDABLE are taken, so the record cannot be made to
 * say a card was answered or a job changed when it was not.
 */
export const ADDABLE = new Set(['mend', 'helper.first_failure', 'helper.switched_off', 'note'])
export function addLine(store, companyId, body = {}, { actor, now = Date.now() } = {}) {
  const action = String(body.action || '')
  if (!ADDABLE.has(action)) throw new Refused(400, `The record takes only these from outside: ${[...ADDABLE].join(', ')}`)
  const what = String(body.what || '').trim().slice(0, 400)
  if (!what) throw new Refused(400, 'Say what happened in `what`')
  const named = String(body.by || '').trim().replace(/[^\w.:-]/g, '').slice(0, 60)
  const kind = action.startsWith('helper.') ? 'helper' : 'script'
  const actorId = actor?.agent || (actor?.script ? `script:${actor.script}` : named ? `${kind}:${named.replace(/^(script|helper):/, '')}` : actor?.user || OWNER)
  const job = body.job ? store.object('SELECT raw FROM jobs WHERE id = ? OR identifier = ?', body.job, body.job) : null
  const row = {
    id: randomUUID(), action, entityType: job ? 'issue' : 'company', entityId: job?.id || companyId,
    actorType: actor?.agent ? 'agent' : 'user', actorId, agentId: actor?.agent || null, runId: actor?.run || null, details: { what }, createdAt: iso(now),
  }
  store.put('activity', row)
  return { id: row.id, at: row.createdAt, by: startedBy(row) }
}

/**
 * The record, newest first.
 * @param query.hours how far back (default 24, at most 31 days); query.by one of STARTERS; query.unwatched '1' leaves
 *   out what the owner did; query.limit at most 500 (default 100)
 * @returns {{ since, counts: { owner, bot, script, helper, engine }, rows: [{ id, at, by, who, action, what, job, title, runId }] }}
 */
export function record(store, companyId, query = {}, { now = Date.now() } = {}) {
  const hours = Math.min(31 * 24, Math.max(1, Number(query.hours) || 24))
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 100))
  const since = iso(now - hours * 3_600_000)
  const names = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
  const counts = Object.fromEntries(STARTERS.map((s) => [s, 0]))
  const rows = []
  for (const row of store.rows('SELECT id, action, entity_type, entity_id, actor_type, actor_id, agent_id, run_id, created_at, raw FROM activity WHERE created_at >= ? ORDER BY created_at DESC', since)) {
    const by = startedBy(row)
    counts[by] += 1
    if (query.by && query.by !== by) continue
    if ((query.unwatched === '1' || query.unwatched === true) && by === 'owner') continue
    if (rows.length >= limit) continue
    let details = {}
    try { details = JSON.parse(row.raw || '{}').details || {} } catch { details = {} }
    const jobId = row.entity_type === 'issue' ? row.entity_id : details.issueId || ''
    const job = jobId ? store.row('SELECT identifier, title FROM jobs WHERE id = ?', jobId) : null
    const who = by === 'bot' ? names.get(row.actor_id) || 'a bot' : by === 'owner' ? 'you' : by === 'engine' ? 'Botyard' : String(row.actor_id || '').replace(/^(script|helper):/, '')
    const about = row.action === 'run.started' || row.action.startsWith('heartbeat.') ? names.get(row.agent_id) || '' : ''
    rows.push({
      id: row.id, at: row.created_at, by, who, action: row.action,
      what: details.what || [wordsFor(row.action), about && `(${about})`, row.action === 'run.started' && details.reason ? `after ${String(details.reason).replace(/_/g, ' ')}` : ''].filter(Boolean).join(' '),
      job: job?.identifier || '', title: job?.title || '', runId: row.run_id || '',
    })
  }
  return { since, counts, rows }
}
