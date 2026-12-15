/**
 * What an open job says when its last run ended because no free model answered: it is not failing and not running,
 * Botyard asks again by itself (runner.mjs leaves a wake, free-pace.mjs rests it), and after MOST_NO_MODEL_RETRIES
 * tries in a row it waits for the owner's Retry. Read by the job's page; `retryJob` is that Retry.
 */
import { MODEL_REST_MS } from './free-pace.mjs'
import { NO_FREE_MODEL } from './names.mjs'
import { Refused, wake } from './write.mjs'

/** A run that found no free model is started again by itself at most this many times in a row on one job. */
export const MOST_NO_MODEL_RETRIES = 6

const CLOSED = ['done', 'cancelled']
const WHY = 'No free model answered the last run'

/** How many of the job's newest ended runs, counted from the newest, found no free model. */
export function noModelInARow(store, jobId) {
  const codes = store.rows('SELECT error_code AS code FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT ?', jobId, MOST_NO_MODEL_RETRIES + 2)
  const first = codes.findIndex((r) => r.code !== NO_FREE_MODEL)
  return first < 0 ? codes.length : first
}

/** The job's newest ended run when it found no free model and nothing is running on the job now; else null. */
function lastEnding(store, job) {
  if (!job || CLOSED.includes(job.status) || job.conversationAgentId) return null
  if (store.rows('SELECT id FROM runs WHERE job_id = ? AND finished_at IS NULL LIMIT 1', job.id).length) return null
  const last = store.rows('SELECT error_code AS code, finished_at AS at FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1', job.id)[0]
  return last?.code === NO_FREE_MODEL ? last : null
}

const queuedFor = (store, jobId) => store.objects("SELECT raw FROM wakes WHERE status = 'queued'").find((w) => w.payload?.issueId === jobId)

/** `{ for: 'model', why, retryAt }`, or `{ for: 'model', why, retry: 'manual' }` once the tries are used; null when the job is not in this state. */
export function modelWaitOf(store, job) {
  const last = lastEnding(store, job)
  if (!last) return null
  const wake = queuedFor(store, job.id)
  if (!wake && noModelInARow(store, job.id) > MOST_NO_MODEL_RETRIES) return { for: 'model', why: WHY, retry: 'manual' }
  if (!wake) return null
  const retryAt = wake.payload?.ownerAsked ? wake.requestedAt : new Date(Date.parse(last.at) + MODEL_REST_MS).toISOString()
  return { for: 'model', why: WHY, retryAt }
}

/**
 * The owner's Retry now: one wake for the job's bot, ahead of the free-model rest (the free pace and the crew's run
 * limit still apply). A wake already waiting is the one asked for; a second press adds none.
 */
export function retryJob(store, ref, { now = Date.now(), actor } = {}) {
  const job = store.object('SELECT raw FROM jobs WHERE id = ? OR identifier = ?', ref, ref)
  if (!job) throw new Refused(404, 'Job not found')
  if (CLOSED.includes(job.status)) throw new Refused(409, 'This job is finished. Reopen it to run it again')
  if (store.rows('SELECT id FROM runs WHERE job_id = ? AND finished_at IS NULL LIMIT 1', job.id).length) throw new Refused(409, 'A run is going on this job now. Stop it first, or wait for it to end')
  if (!job.assigneeAgentId) throw new Refused(409, 'No bot has this job yet, so there is nothing to start again')
  const queued = queuedFor(store, job.id)
  if (queued) {
    const { paceHold, ...rest } = queued
    store.put('wakes', { ...rest, payload: { ...rest.payload, ownerAsked: true }, updatedAt: new Date(now).toISOString() })
  } else {
    wake(store, job.assigneeAgentId, { issueId: job.id, source: 'on_demand', reason: 'on_demand', forceFreshSession: false, payload: { ownerAsked: true } }, { now, actor })
  }
  return { ok: true }
}
