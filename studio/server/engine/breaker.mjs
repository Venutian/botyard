/**
 * The breaker: a job that is run again and again without anything changing is stopped, and a wake that brings
 * nothing new starts no run. Without it a script that wakes a job every quarter of an hour buys a run each time,
 * and a bot that only says "still looking" is run for days.
 *
 * What a run left (its progress) is measured when it is booked and kept on the run as `progress`:
 *
 *   commit     a commit made in the run's folder since the run started
 *   state      the run set the job's status, and not to what the run before it had set
 *   document   a document of the job got a new version
 *   card       the run put a card before the owner
 *   job        the run opened another job
 *   request    the run started a request on a track
 *   work       the run left a piece of work
 *   detached   the run started a job that outlives it (a build, a suite, a simulation: detached.mjs)
 *
 * A comment is not progress: a run that only says something has changed nothing.
 *
 * News is what gives a job another go: words from the owner or from another bot, a card answered, the job
 * changed by the owner or another bot, the job given to another bot. A script (and the engine's own tracks) is
 * heard once: its first note since the job last changed is news, its further notes are not, whatever they say,
 * until a run leaves something or a person or another bot speaks. (Comparing words does not do: a note that names
 * a new temp folder each time reads as new every time.) A wake with a reason of its own
 * (`heavy_job_done`, `card_answered`: anything but an assignment, a comment or a retry) says something happened
 * outside the job, and is news too.
 *
 * Two rules, both asked from the runner's `hold`, last of all, so only a wake that would start is judged:
 *
 *   the stop     the bot's last `runs` runs on the job (4) ended well, left no progress, and no news came since
 *                they started: the wake is skipped, the job is blocked and says why and what starts it again.
 *                A run that failed, timed out or was cancelled is not counted either way: that is a fault of
 *                supply, not of the job. A run never measured ends the count.
 *   no news      a wake asked for by a script's or the engine's comment on a job its bot has put aside (blocked
 *                or in review), when the bot's last run there ended well, the job's status is as that run left
 *                it, and no news came since (the script has been heard already): the wake is skipped and no run is made. The
 *                job is left as it is. An open job (todo, in progress) is not judged by this rule: it is run,
 *                and the stop above ends it, so an open job is never left waiting without a word.
 *
 * A stopped job carries `breaker: { at, runs, agentId }`. It starts again by itself on news, when the owner or
 * another bot asks for a run, or when it is given to another bot; until then every wake for it is skipped, and a
 * script that only sets it back to todo finds it blocked again. A wake the owner or another bot asked for, and a
 * wake for an event, is never held by either rule, and the owner's chats with a bot are never judged.
 *
 * The limits are the yard's, in config/runs.json:  "breaker": { "runs": 4, "skipRepeats": true }
 * (`runs: 0` turns the stop off, `skipRepeats: false` the other rule). Every stop, skip and restart is a line in
 * the record (`breaker.stopped`, `breaker.skipped`, `breaker.restarted`), which the signals and the health page count.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { runsDir } from './names.mjs'
import { startedBy } from './record.mjs'
import { patchJob } from './write.mjs'

export const BREAKER = { runs: 4, skipRepeats: true }
/** How many of a job's newest runs are looked at for the count: failed ones between the counted ones are stepped over. */
const LOOK_BACK = 40
const ENGINE = { user: 'engine:breaker' }
/** The engine's own notes on a job (the runner's and the breaker's) are never news. */
const OWN_NOTES = new Set(['engine:runs', ENGINE.user])
const SIGN = /<!-- [\w-]*script: ([^>]+?) -->/
/** The wakes that only say "run it (again)". Any other reason names something that happened: an event. */
const PLAIN_WAKES = new Set(['', 'issue_assigned', 'issue_commented', 'on_demand', 'retry_failed_run', 'retry_after_offline', 'retry_after_no_free_model', 'retry_after_limit', 'restart_quiet_run'])
export const isEvent = (reason) => !PLAIN_WAKES.has(String(reason || ''))
/** A job its bot has put aside: it has said what it waits on, and the same words again are no reason to run it. */
const PARKED = new Set(['blocked', 'in_review'])
const HOUR = 3_600_000
const iso = (ms) => new Date(ms).toISOString()

/** The limits in force: the owner's numbers over the defaults. */
export function breakerSettings(settings = {}) {
  const own = settings?.breaker && typeof settings.breaker === 'object' ? settings.breaker : {}
  const runs = Number(own.runs)
  return { runs: Number.isFinite(runs) && runs >= 0 ? Math.floor(runs) : BREAKER.runs, skipRepeats: own.skipRepeats !== false }
}

// ── what a run left ─────────────────────────────────────────────────────────────────

/** What the run's own actions in the record count as. */
const MADE_BY_ACTION = { 'issue.created': 'job', 'issue.interaction_created': 'card', 'request.started': 'request', 'issue.work_product_created': 'work' }

/**
 * True when a commit was made in the run's folder after the second the run started in. (Git keeps whole seconds:
 * a commit a script made in the very second before the start is not the run's, and no bot commits within its first.)
 * A folder that is gone or is no repository: false.
 */
async function committed(io, run) {
  const cwd = run.contextSnapshot?.cwd
  const after = Math.floor(Date.parse(run.startedAt || '') / 1000) + 1
  if (!io?.git || !cwd || !Number.isFinite(after) || !fs.existsSync(cwd)) return false
  try { return Boolean(String(await io.git(cwd, ['log', '-1', '--format=%H', `--since=${after}`, 'HEAD'])).trim()) } catch { return false }
}

/** The statuses runs set on a job, oldest first: `[{ run, status, at }]`. */
function statusesSet(store, jobId) {
  return store.rows("SELECT run_id AS run, raw, created_at AS at FROM activity WHERE entity_type = 'issue' AND entity_id = ? AND action = 'issue.updated' AND run_id IS NOT NULL ORDER BY created_at", jobId)
    .map((row) => ({ run: row.run, at: row.at, status: JSON.parse(row.raw).details?.status || '' })).filter((row) => row.status)
}

/**
 * What a run that has ended left, from the store and its folder: `{ made: [...], status, jobStatus }`.
 * `status` is the last status the run itself set (or null), `jobStatus` the job's status when it was booked.
 * `madeCommit` is how a commit is looked for (a replay looks in the repository's history instead of the folder).
 */
export async function progressOf(store, run, { io, dataDir, madeCommit = committed } = {}) {
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId || '')
  const made = new Set()
  if (await madeCommit(io, run)) made.add('commit')
  const set = statusesSet(store, run.issueId)
  const own = set.filter((s) => s.run === run.id).at(-1)?.status || null
  const before = set.filter((s) => s.run !== run.id && s.at < (run.startedAt || '')).at(-1)?.status || null
  if (own && own !== before) made.add('state')
  const until = run.finishedAt || iso(Date.now())
  if (store.row('SELECT COUNT(*) AS n FROM document_versions WHERE job_id = ? AND created_at >= ? AND created_at <= ?', run.issueId, run.startedAt, until).n) made.add('document')
  for (const row of store.rows('SELECT action FROM activity WHERE run_id = ?', run.id)) if (MADE_BY_ACTION[row.action]) made.add(MADE_BY_ACTION[row.action])
  // The keeper leaves a log beside the run's result for each job it started to outlive the run.
  if (dataDir && fs.existsSync(path.join(runsDir(dataDir), run.id, 'detached-1.log'))) made.add('detached')
  return { made: [...made], status: own, jobStatus: job?.status || null }
}

/** Measure a run the runner has just booked and keep the measure on it. A chat's run is not measured. @returns the run */
export async function measureRun(store, run, { io, dataDir } = {}) {
  if (!run?.issueId || run.status === 'running' || run.status === 'queued') return run
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId)
  if (!job || job.conversationAgentId) return run
  let progress
  try { progress = await progressOf(store, run, { io, dataDir }) } catch { return run }
  const fresh = store.object('SELECT raw FROM runs WHERE id = ?', run.id) || run
  const measured = { ...fresh, progress }
  store.put('runs', measured)
  return measured
}

// ── news ────────────────────────────────────────────────────────────────────────────

/** Who wrote a comment: `{ kind: 'bot' | 'owner' | 'machine', key }`. A note signed by a script is that script's. */
export function authorOf(comment = {}) {
  const bot = comment.bot ?? comment.authorAgentId
  if (bot) return { kind: 'bot', key: bot }
  const user = String(comment.user ?? comment.authorUserId ?? '')
  const signed = SIGN.exec(comment.body || '')?.[1]?.trim()
  if (signed) return { kind: 'machine', key: `script:${signed.toLowerCase()}` }
  return startedBy({ actorType: 'user', actorId: user }) === 'owner' ? { kind: 'owner', key: 'owner' } : { kind: 'machine', key: user }
}

/** What on a job can be news, read once: its comments in order, when its cards were answered, who changed it when. */
export function jobFacts(store, jobId) {
  return {
    comments: store.rows('SELECT author_agent_id AS bot, author_user_id AS user, body, created_at AS at FROM comments WHERE job_id = ? AND deleted_at IS NULL ORDER BY position', jobId),
    answered: store.rows('SELECT resolved_at AS at FROM cards WHERE job_id = ? AND resolved_at IS NOT NULL', jobId).map((row) => row.at),
    // The job changed by anyone (set to todo, given a new brief): only the owner's and another bot's changes are news.
    changes: store.rows("SELECT actor_type, actor_id, created_at AS at FROM activity WHERE entity_type = 'issue' AND entity_id = ? AND action = 'issue.updated' ORDER BY created_at", jobId),
  }
}

/**
 * Every moment news came to the job for this bot, oldest first (ISO times). Words from the owner or another bot, an
 * answered card and a change by the owner or another bot always are. A machine's note is only when that machine
 * has not been heard since the last of those and since `floor` (when the job last changed: the start of its newest
 * run that left something). The engine's own notes never are.
 */
export function newsTimes(facts, agentId, floor = '') {
  const { comments = [], answered = [], changes = [] } = facts
  const events = comments.map((comment) => ({ at: comment.at, comment }))
  for (const at of answered) events.push({ at, real: true })
  for (const row of changes) { const by = startedBy(row); if (by === 'owner' || (by === 'bot' && row.actor_id !== agentId)) events.push({ at: row.at, real: true }) }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  const heard = new Set()
  const out = []
  for (const e of events) {
    const who = e.real ? { kind: 'owner' } : authorOf(e.comment)
    if (who.kind === 'bot' && who.key === agentId) continue
    if (who.kind !== 'machine') { heard.clear(); out.push(e.at); continue }
    if (OWN_NOTES.has(who.key) || e.at <= floor || heard.has(who.key)) continue
    heard.add(who.key)
    out.push(e.at)
  }
  return out
}

/**
 * When the newest news for this bot came to the job after `since`, as an ISO time; '' when none did.
 * `until` leaves out what came later (a replay asks what was known at a moment).
 */
export function latestNews(facts, agentId, since = '', { until = '', floor = '' } = {}) {
  return newsTimes(facts, agentId, floor).filter((at) => at > since && (!until || at <= until)).at(-1) || ''
}


// ── the count ───────────────────────────────────────────────────────────────────────

/**
 * How many of the bot's newest runs on a job, counted from the newest, ended well and left no progress, with no
 * news since they started. `runs` are the job's ended runs, newest first: `{ agentId, status, startedAt, reason, progress }`.
 * A run that did not end well and left nothing is stepped over; a run by another bot, a run never measured, a run
 * that left something, and a run that started before the news each end the count. A run an event woke is counted
 * itself and ends the count: what came before the event is no longer the same wait.
 */
export function emptyStreak(runs, agentId, news = '') {
  let n = 0
  for (const run of runs) {
    if (run.agentId !== agentId || !run.progress) break
    if ((run.progress.made || []).length) break
    if (news && run.startedAt <= news) break
    if (run.status === 'succeeded') n += 1
    if (isEvent(run.reason)) break
  }
  return n
}

/** The job's ended runs, newest first, as light rows; `progress` is read only for the ones the count reaches. */
function endedRuns(store, jobId) {
  const rows = store.rows('SELECT id, agent_id AS agentId, status, started_at AS startedAt, trigger_detail AS reason FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT ?', jobId, LOOK_BACK)
  return rows.map((row) => {
    let progress
    return { ...row, get progress() { return (progress ??= store.object('SELECT raw FROM runs WHERE id = ?', row.id)?.progress || null) } }
  })
}

/** What the job is told when it is stopped. */
export const stopNote = (runs) => `${runs === 1 ? 'The last run' : `The last ${runs} runs`} on this job changed nothing: no commit, no new status, no document, no card. Stopped so that it is not run again for nothing. `
  + 'It starts again by itself when a person or another bot writes on it or sets it to todo, when its card is answered, or when it is given to another bot. '
  + 'A script is heard once: a second note from the same script does not start it. The limit is in config/runs.json ("breaker").'

/** When the job last changed, as the runs tell it: the start of the newest run that left something (or was never measured). */
const floorOf = (runs) => runs.find((run) => !run.progress || (run.progress.made || []).length)?.startedAt || ''

/**
 * The two rules, on plain facts (the runner asks through `breakerHold`; a replay asks with a store's history).
 *   job     { status, breaker, conversationAgentId }
 *   wake    { reason, coalescedCount, requestedByActorType, requestedByActorId, comment } (`comment`: the one that asked, if any)
 *   runs    the job's ended runs, newest first: { agentId, status, startedAt, reason, progress }
 *   news    (since, floor) => the ISO time of the newest news for this bot after `since`, or ''; `floor` is when the job last changed
 * Null: start it.
 *   { skip, breaker }        skip the wake (nothing new, or the job is stopped and nothing has changed)
 *   { spin, say, breaker }   stop the job: skip the wake, say `say` on the job, block it
 *   { breaker }              the job was stopped and has news: start it (the mark is taken off)
 */
export function judge({ job, agentId, wake = {}, runs = [], news = () => '', limits = BREAKER }) {
  if (!job || !agentId || job.conversationAgentId) return null
  // The owner or another bot asked for this run themselves, or the wake names something that happened: news in itself.
  const asker = startedBy({ actorType: wake.requestedByActorType, actorId: wake.requestedByActorId })
  const asked = asker === 'owner' || (asker === 'bot' && wake.requestedByActorId !== agentId) || isEvent(wake.reason)
  if (job.breaker) {
    if (!limits.runs) return { breaker: { kind: 'restarted', why: 'The breaker is switched off' } }
    if (asked) return { breaker: { kind: 'restarted', why: isEvent(wake.reason) ? `Woken by ${String(wake.reason).replace(/_/g, ' ')}` : 'Asked for by a person or another bot' } }
    if (job.breaker.agentId && job.breaker.agentId !== agentId) return { breaker: { kind: 'restarted', why: 'Given to another bot' } }
    if (news(job.breaker.at, floorOf(runs))) return { breaker: { kind: 'restarted', why: 'News on the job' } }
    return { skip: 'The job was stopped by the breaker and nothing has changed on it since', breaker: { kind: 'held' } }
  }
  if (asked) return null
  const last = runs.find((run) => run.agentId === agentId)
  if (!last) return null
  if (limits.skipRepeats && wake.reason === 'issue_commented' && !wake.coalescedCount && PARKED.has(job.status) && last.status === 'succeeded' && last.progress?.jobStatus === job.status
    && wake.comment && authorOf(wake.comment).kind === 'machine' && !news(last.startedAt, floorOf(runs))) {
    return { skip: 'A script that was heard already wrote on the job again, and nothing has changed since the bot\'s last run', breaker: { kind: 'nothing_new' } }
  }
  if (!limits.runs) return null
  // Cheap first: the count cannot reach the limit when the newest runs left something.
  if (emptyStreak(runs, agentId) < limits.runs) return null
  const streak = emptyStreak(runs, agentId, news(runs.at(-1)?.startedAt || '', floorOf(runs)))
  if (streak < limits.runs) return null
  return { spin: `The last ${streak} runs on this job changed nothing`, say: stopNote(streak), breaker: { kind: 'stopped', runs: streak } }
}

/** Asked by the runner's `hold` for a wake that would otherwise start: `judge` on what the store holds. `breaker` in the answer is what `noteBreaker` writes down. */
export function breakerHold(store, wake, agent, job, { settings } = {}) {
  if (!job || !agent || job.conversationAgentId) return null
  let facts
  return judge({
    job, agentId: agent.id, runs: endedRuns(store, job.id), limits: breakerSettings(settings),
    wake: { ...wake, get comment() { return wake?.reason === 'issue_commented' ? store.row('SELECT author_agent_id AS bot, author_user_id AS user, body FROM comments WHERE id = ?', wake.payload?.commentId || '') || null : null } },
    news: (since, floor) => latestNews((facts ??= jobFacts(store, job.id)), agent.id, since, { floor }),
  })
}

/** Write down what `breakerHold` decided: the mark on the job, the line in the record. Called by the runner before it acts on it. */
export function noteBreaker(store, wake, job, verdict, now = Date.now()) {
  if (!job || !verdict?.kind) return
  const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  if (!fresh) return
  const line = (action, details) => store.put('activity', {
    id: randomUUID(), action, entityType: 'issue', entityId: job.id, actorType: 'system', actorId: 'engine', agentId: wake?.agentId || null, runId: null,
    details: { issueId: job.id, identifier: job.identifier, wakeId: wake?.id || null, reason: wake?.reason || '', ...details }, createdAt: iso(now),
  })
  if (verdict.kind === 'stopped') {
    store.put('jobs', { ...fresh, breaker: { at: iso(now), runs: verdict.runs, agentId: wake?.agentId || null } })
    line('breaker.stopped', { runs: verdict.runs })
  } else if (verdict.kind === 'restarted') {
    const { breaker: _, ...rest } = fresh
    store.put('jobs', rest)
    line('breaker.restarted', { why: verdict.why || '' })
  } else {
    line('breaker.skipped', { why: verdict.kind })
    // A script that only set a stopped job back to todo: it is blocked again, so it does not read as waiting to start.
    if (verdict.kind === 'held' && !['blocked', 'done', 'cancelled'].includes(fresh.status)) patchJob(store, job.id, { status: 'blocked' }, { now, actor: ENGINE })
  }
}

// ── the signal ──────────────────────────────────────────────────────────────────────

/** The breaker's numbers for a window (ISO times): jobs stopped and started again, wakes skipped, and the jobs stopped now. */
export function breakerSignals(store, { from, to }) {
  const n = (action, why) => store.rows('SELECT raw FROM activity WHERE action = ? AND created_at >= ? AND created_at < ?', action, from, to)
    .filter((row) => !why || JSON.parse(row.raw).details?.why === why).length
  const now = stoppedNow(store)
  return {
    stopped: n('breaker.stopped'), restarted: n('breaker.restarted'),
    skippedWakes: n('breaker.skipped'), skippedNothingNew: n('breaker.skipped', 'nothing_new'), skippedWhileStopped: n('breaker.skipped', 'held'),
    stoppedNow: now.length, stoppedJobs: now.slice(0, 10),
  }
}

/** The jobs the breaker holds now, longest first: `[{ job, title, runs, hours }]`. */
export function stoppedNow(store, now = Date.now()) {
  return store.objects("SELECT raw FROM jobs WHERE status = 'blocked'").filter((job) => job.breaker?.at)
    .map((job) => ({ job: job.identifier, title: String(job.title || '').slice(0, 80), runs: job.breaker.runs, hours: Math.max(0, Math.round((now - Date.parse(job.breaker.at)) / HOUR)) }))
    .sort((a, b) => b.hours - a.hours)
}
