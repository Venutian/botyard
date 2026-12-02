/**
 * Crash-proof track steps (docs/tracks.md, "Steps that survive a restart").
 *
 * The track runner keeps each try of each step in the store, so an engine that stops in the middle of a job goes on
 * from the last step that ended when it starts again. This module adds the three things that make that safe:
 *
 *   the step journal   every change of a try (queued, started, passed, failed, retried, dropped) is written down
 *                      with what went in, what came out, the attempt and the time; a restart and a replay are
 *                      written down too
 *   retry rules        each kind of step has a rule (attempts, backoff, and which failures it covers), which the
 *                      track's data may change for the whole track (`retry: { script: {...} }`) or one step
 *   idempotency keys   a side effect (a job made, a card asked, a script started, a merge, a store upload) is kept
 *                      under a key; a try that is started again after a restart finds it and does not have it twice
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { Refused } from './write.mjs'

const iso = (now) => new Date(now).toISOString()
const KINDS = ['bot', 'script', 'gate', 'track']
/**
 * Which failures a rule retries, each including the one before:
 *   error    the step never got to answer: its script's keeper died with no result (a reboot, a kill)
 *   timeout  it ran out of its time
 *   fail     any failure, a check's FAIL too (for a flaky step whose fail line would cost more than a second try)
 */
export const RETRY_ON = ['error', 'timeout', 'fail']
/** The rule each kind of step has unless its track says otherwise. A gate waits for a person and is never retried. */
export const RETRY_DEFAULTS = {
  bot: { attempts: 1, backoffSec: 300, factor: 2, on: 'error' },
  script: { attempts: 2, backoffSec: 30, factor: 2, on: 'error' },
  gate: { attempts: 1, backoffSec: 0, factor: 1, on: 'error' },
  track: { attempts: 1, backoffSec: 0, factor: 1, on: 'error' },
}
const MOST_ATTEMPTS = 10
const MOST_BACKOFF_SEC = 24 * 3600
const JOURNAL_CHARS = 40_000

/** One retry rule as it is saved, or refused with why. Missing parts are left out, so the defaults fill them. */
export function checkRetry(raw, what) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Refused(400, `${what}: a retry rule is { attempts, backoffSec, factor, on }`)
  const out = {}
  if (raw.attempts !== undefined) {
    const n = Number(raw.attempts)
    if (!Number.isInteger(n) || n < 1 || n > MOST_ATTEMPTS) throw new Refused(400, `${what}: attempts is 1 to ${MOST_ATTEMPTS}`)
    out.attempts = n
  }
  if (raw.backoffSec !== undefined) {
    const n = Number(raw.backoffSec)
    if (!Number.isFinite(n) || n < 0 || n > MOST_BACKOFF_SEC) throw new Refused(400, `${what}: backoffSec is 0 to ${MOST_BACKOFF_SEC}`)
    out.backoffSec = n
  }
  if (raw.factor !== undefined) {
    const n = Number(raw.factor)
    if (!Number.isFinite(n) || n < 1 || n > 10) throw new Refused(400, `${what}: factor is 1 to 10`)
    out.factor = n
  }
  if (raw.on !== undefined) {
    if (!RETRY_ON.includes(raw.on)) throw new Refused(400, `${what}: on is one of ${RETRY_ON.join(', ')}`)
    out.on = raw.on
  }
  return out
}

/** A track's own retry rules by kind of step, checked; null when it has none. */
export function checkTrackRetry(raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Refused(400, 'A track\'s retry rules are given by kind of step: { "script": { "attempts": 3 } }')
  const out = {}
  for (const [kind, rule] of Object.entries(raw)) {
    if (!KINDS.includes(kind)) throw new Refused(400, `Retry rules are for ${KINDS.join(', ')}, not "${String(kind).slice(0, 40)}"`)
    if (kind === 'gate') throw new Refused(400, 'A gate waits for a person and is never retried')
    out[kind] = checkRetry(rule, `The retry rule for ${kind} steps`)
  }
  return out
}

/** The rule a step goes by: its kind's default, then the track's rule for its kind, then its own. */
export function retryRuleOf(version, step) {
  const rule = { ...(RETRY_DEFAULTS[step.kind] || RETRY_DEFAULTS.track), ...(version?.retry?.[step.kind] || {}), ...(step.retry || {}) }
  if (step.kind === 'gate') rule.attempts = 1
  return rule
}

/** Whether a failed try is one its rule covers. A refusal to land and an owner's answer are decisions, never retried. */
export function covered(rule, snapshot = {}) {
  if (!snapshot || snapshot.verdict !== 'fail' || snapshot.refused || snapshot.gate || snapshot.gateNo) return false
  const level = RETRY_ON.indexOf(rule.on)
  if (snapshot.error === 'lost') return level >= 0
  if (snapshot.error === 'timeout') return level >= 1
  return level >= 2
}

/**
 * When a failed try is tried again, or null when it is not: past its attempts, or a failure its rule does not
 * cover. The wait grows by the rule's factor with each attempt.
 */
export function retryAfter(version, step, row, now) {
  const rule = retryRuleOf(version, step)
  const attempt = Number(row.attempt) || 1
  if (attempt >= rule.attempts || !covered(rule, row.snapshot)) return null
  const waitSec = Math.min(MOST_BACKOFF_SEC, rule.backoffSec * rule.factor ** (attempt - 1))
  return { attempt: attempt + 1, notBefore: iso(now + waitSec * 1000), waitSec, rule }
}

// ── side effects by key ─────────────────────────────────────────────────────────────

/** What a side effect left when it was had under this key, or null when it was not. */
export function effectOf(store, key) {
  const found = store.object('SELECT raw FROM effects WHERE key = ?', key)
  return found ? found.result ?? null : null
}

/** Keep that a side effect was had, and what it left. */
export function keepEffect(store, key, { tripId = null, rowId = null, kind = '', result = null } = {}, now = Date.now()) {
  store.put('effects', { key, tripId, rowId, kind, result, at: iso(now) })
}

/**
 * Have a side effect once under its key: the first time `work` runs and what it gives back is kept with the key in
 * the same transaction as its own writes (a job, a card); every later time the kept answer is given back and
 * `work` does not run. `work` is synchronous: it writes to the store and nowhere else.
 */
export function once(store, key, meta, work, now = Date.now()) {
  return store.tx(() => {
    const had = store.row('SELECT key FROM effects WHERE key = ?', key)
    if (had) return effectOf(store, key)
    const result = work()
    keepEffect(store, key, { ...meta, result }, now)
    return result
  })
}

/**
 * Side effects a step's script kept in its trip's effects file (track-tools/release-lib.mjs `once`), taken into the
 * store when the step ends, so the store says every effect a trip had. A file that cannot be read is skipped.
 */
export function takeScriptEffects(store, file, { tripId, rowId }, now = Date.now()) {
  let kept = {}
  try { kept = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return 0 }
  let taken = 0
  for (const [key, entry] of Object.entries(kept)) {
    const full = `script:${tripId}:${key}`
    if (store.row('SELECT key FROM effects WHERE key = ?', full)) continue
    store.put('effects', { key: full, tripId, rowId: entry?.rowId || rowId, kind: 'script', result: entry?.result ?? null, at: entry?.at || iso(now) })
    taken += 1
  }
  return taken
}

// ── the journal ───────────────────────────────────────────────────────────────────

const EVENTS = { waiting: 'queued', working: 'started', passed: 'passed', failed: 'failed', retried: 'retried', stale: 'dropped' }
const cut = (value) => {
  if (value === undefined || value === null) return null
  const text = JSON.stringify(value)
  return text.length <= JOURNAL_CHARS ? value : { cut: true, text: text.slice(0, JOURNAL_CHARS) }
}

/** Write one line of a trip's journal. */
export function journal(store, { tripId, rowId = null, stepId = null, try: tryNumber = null, attempt = null }, event, data = {}, now = Date.now()) {
  store.put('step_journal', { id: randomUUID(), tripId, rowId, stepId, try: tryNumber, attempt, event, ...data, at: iso(now) })
}

/**
 * A try was written: when its state changed, the journal says so, with what went in when it started and what came
 * out when it ended. `before` is the state it had, or null for a new try.
 */
export function journalRow(store, before, row, now = Date.now()) {
  if (before === row.status) return
  const event = EVENTS[row.status]
  if (!event) return
  const where = { tripId: row.tripId, rowId: row.id, stepId: row.stepId, try: row.try, attempt: Number(row.attempt) || 1 }
  const data = { kind: row.kind || '' }
  if (row.status === 'waiting' && row.notBefore) data.notBefore = row.notBefore
  if (row.status === 'working') {
    data.input = cut(row.inputs || {})
    for (const k of ['jobId', 'cardId', 'childTripId', 'folder']) if (row[k]) data[k] = row[k]
  }
  if (['passed', 'failed', 'retried'].includes(row.status)) {
    data.output = cut(row.snapshot || null)
    const start = Date.parse(row.startedAt || '')
    const end = Date.parse(row.finishedAt || '') || now
    if (Number.isFinite(start)) data.ms = Math.max(0, end - start)
  }
  journal(store, where, event, data, now)
}

/**
 * The engine has started: each trip still moving goes on from where it was, and the journal says from which step,
 * which try, and the last step that ended. Nothing is started over. Returns what it found.
 */
export function resumeTrips(store, now = Date.now()) {
  const out = []
  for (const trip of store.objects("SELECT raw FROM trips WHERE status IN ('running', 'paused', 'not-in-main')")) {
    const last = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND status IN ('passed', 'failed') ORDER BY finished_at DESC, created_at DESC LIMIT 1", trip.id)[0]
    const live = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status IN ('waiting', 'working') ORDER BY created_at DESC LIMIT 1", trip.id, trip.current || '')[0]
    const said = { current: trip.current, status: trip.status, lastEnded: last ? { stepId: last.stepId, status: last.status, at: last.finishedAt } : null, live: live ? { rowId: live.id, status: live.status } : null }
    journal(store, { tripId: trip.id, rowId: live?.id || null, stepId: trip.current, try: live?.try ?? null, attempt: live ? Number(live.attempt) || 1 : null }, 'resumed', said, now)
    out.push({ tripId: trip.id, ...said })
  }
  return out
}

/** A trip's journal, oldest first. */
export function journalOf(store, tripId) {
  return store.objects('SELECT raw FROM step_journal WHERE trip_id = ? ORDER BY at, rowid', tripId)
}

/** The side effects a trip had, by key. */
export function effectsOf(store, tripId) {
  return store.objects('SELECT raw FROM effects WHERE trip_id = ? ORDER BY at', tripId)
}
