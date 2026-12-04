/**
 * Two stops the runner makes by itself, each set in `config/runs.json` and loose by default, so they catch work that
 * went wrong and never slow the crew down on an ordinary day.
 *
 * BUDGETS. A wake does not start a run while its work is over budget: tokens (input and output; cached input is not
 * counted, as in the token guard) of runs on paid models, for the job, for the track's request it belongs to, and for the bot
 * over the last hours. Runs still going are counted as far as they have got, read from their logs, so the stop does
 * not wait for a long run to end. Free models are never held: their runs cost nothing and are used to the full at
 * every pace. At Sprint the bot limit is lifted, as Sprint lifts the weekly Claude cap; the job and track limits stay,
 * since they stop one piece of work going round. The wake waits, the job says why once, and it starts by itself when
 * the reason is gone (the bot's window moves on, or the owner raises the limit).
 *
 *   "budgets": { "job": 20000000, "track": 60000000, "bot": 50000000, "botHours": 24, "liftAt": ["sprint"] }
 *
 * QUIET RUNS. A run is alive while its log grows or its programs use the processor. One with no sign of life for
 * `quietMinutes` (45) is stopped and started again once on the same job, in the same folder and session. A second
 * quiet stop on the job within a day is not restarted: the job is blocked with the reason, for the lead to give it to
 * another bot or decide. 0 turns this off.
 *
 *   "quietMinutes": 45
 */
import fs from 'node:fs'
import path from 'node:path'
import { readOutput } from './adapters.mjs'
import { runLogsDir, runsDir } from './names.mjs'
import { heldState } from './hold-runs.mjs'

const MIN = 60_000
export const BUDGETS = { job: 20_000_000, track: 60_000_000, bot: 50_000_000, botHours: 24, liftAt: ['sprint'] }
export const QUIET_MINUTES = 45
/**
 * Free models are never held by a budget, whichever tool runs them: a model is free by its own id (an OpenRouter
 * `:free` model, OpenCode's `-free` ones, a provider whose models are all free on its key), or when the bot's model is
 * `auto` on OpenCode, which only ever picks a free one. A yard adds its own in runs.json, `budgets.freeModels`.
 */
export const FREE_MODELS = [':free', '-free', '/free', 'big-pickle', 'nvidia/', 'cloudflare-workers-ai/', 'zai/']
export function isFreeModel(model, { adapterType = '', more = [] } = {}) {
  const m = String(model || '').toLowerCase()
  if (!m || m === 'auto') return adapterType === 'opencode_local'
  return [...FREE_MODELS, ...more].some((mark) => m.includes(String(mark).toLowerCase()))
}
/** How long one look at a budget is kept: a wake waiting on it is looked at again after this. */
const LOOK_EVERY_MS = 60_000
/** Processor time a run's programs must use between two looks to count as a sign of life. */
const CPU_ALIVE_USEC = 2_000_000
/** How far back the quiet stops on one job are counted. */
const QUIET_WINDOW_MS = 24 * 60 * MIN

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d)

/** The budgets in force: the owner's numbers over the defaults; 0 turns one off. */
export function budgetsOf(settings = {}) {
  const own = settings?.budgets && typeof settings.budgets === 'object' ? settings.budgets : {}
  return {
    job: num(own.job, BUDGETS.job), track: num(own.track, BUDGETS.track), bot: num(own.bot, BUDGETS.bot),
    botHours: num(own.botHours, BUDGETS.botHours) || BUDGETS.botHours,
    liftAt: Array.isArray(own.liftAt) ? own.liftAt.map(String) : BUDGETS.liftAt,
    freeModels: Array.isArray(own.freeModels) ? own.freeModels.map(String) : [],
  }
}

export const quietMinutesOf = (settings = {}) => num(settings?.quietMinutes, QUIET_MINUTES)

/** The pace the token guard last wrote ('' when it wrote none): config/guard-state.json, `pace`. */
export function paceOf(dataDir, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  try { return String(JSON.parse(read(path.join(dataDir, 'config', 'guard-state.json'))).pace || '').toLowerCase() } catch { return '' }
}

const tokensOf = (usage) => (Number(usage?.inputTokens) || 0) + (Number(usage?.outputTokens) || 0)
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))

// A live run's tokens so far, read again only when its log has grown.
const liveSeen = new Map()

/** What a run still going has used so far, from its log. */
export function liveTokens(run, adapterType, dataDir) {
  const file = path.join(runLogsDir(dataDir), run.logRef || '')
  let size = 0
  try { size = fs.statSync(file).size } catch { return 0 }
  const seen = liveSeen.get(run.id)
  if (seen && seen.size === size) return seen.tokens
  const lines = []
  let pending = ''
  try {
    for (const row of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!row) continue
      let e
      try { e = JSON.parse(row) } catch { continue }
      if (e.stream === 'stderr') continue
      pending += e.chunk
      const parts = pending.split('\n')
      pending = parts.pop()
      lines.push(...parts.filter(Boolean))
    }
  } catch { return seen?.tokens || 0 }
  if (pending) lines.push(pending)
  const tokens = tokensOf(readOutput(adapterType, lines))
  liveSeen.set(run.id, { size, tokens })
  return tokens
}

/** The paid tokens of runs matching `where`: finished runs as booked, live ones as far as their logs go. A run on a
 * free model (the model it booked, else the one it started on) costs nothing and is left out. */
function spent(store, dataDir, b, where, ...params) {
  let total = 0, live = 0
  const rows = store.rows(`SELECT r.id AS id, r.status AS status, r.usage_json AS usage, r.log_ref AS logRef, a.adapter_type AS adapter FROM runs r JOIN agents a ON a.id = r.agent_id WHERE ${where}`, ...params)
  for (const r of rows) {
    let usage = {}
    try { usage = JSON.parse(r.usage || '{}') || {} } catch { /* none booked */ }
    const model = usage.model || store.object('SELECT raw FROM runs WHERE id = ?', r.id)?.contextSnapshot?.model || ''
    if (isFreeModel(model, { adapterType: r.adapter, more: b.freeModels })) continue
    if (r.status === 'running' || r.status === 'queued') { const n = liveTokens(r, r.adapter, dataDir); total += n; live += n; continue }
    total += tokensOf(usage)
  }
  return { total, live }
}

/** The jobs of the track request a job belongs to (the request's own job and every step's), or [] when it is on none. */
function requestJobs(store, jobId) {
  const step = store.row('SELECT t.request_id AS request FROM trip_steps s JOIN trips t ON t.id = s.trip_id WHERE s.job_id = ? LIMIT 1', jobId)
  const request = step?.request || store.row('SELECT id FROM requests WHERE job_id = ? LIMIT 1', jobId)?.id
  if (!request) return []
  const own = store.row('SELECT job_id AS job FROM requests WHERE id = ?', request)?.job
  const steps = store.rows('SELECT DISTINCT s.job_id AS job FROM trip_steps s JOIN trips t ON t.id = s.trip_id WHERE t.request_id = ? AND s.job_id IS NOT NULL', request)
  return [...new Set([own, ...steps.map((r) => r.job)].filter(Boolean))]
}

const looked = new Map()

/**
 * Why this bot may not start a run on this job now because of a budget, or null. `{ kind, why }`, kind one of
 * 'job', 'track', 'bot'. A free bot, a chat with the owner, and a budget set to 0 are never held.
 */
export function budgetHold(store, agent, job, { dataDir, settings = {}, now = Date.now(), pace = null } = {}) {
  const b = budgetsOf(settings)
  if (!agent || !job || job.conversationAgentId) return null
  // The model this run would start on: the job's own choice for its bot, else the bot's.
  const model = job.assigneeAdapterOverrides?.adapterConfig?.model || job.assigneeAdapterOverrides?.model || agent.adapterConfig?.model || ''
  if (isFreeModel(model, { adapterType: agent.adapterType, more: b.freeModels })) return null
  const key = `${agent.id}:${job.id}`
  const kept = looked.get(key)
  if (kept && now - kept.at < LOOK_EVERY_MS) return kept.hold
  const level = pace ?? paceOf(dataDir)
  let hold = null
  const said = (kind, used, limit, live, what) => ({ kind, why: `Paused by the ${kind} budget: ${what} used ${fmt(used)} of ${fmt(limit)} tokens${live ? ` (${fmt(live)} in runs still going)` : ''}.`, used, limit })
  if (b.job > 0) {
    const s = spent(store, dataDir, b, 'r.job_id = ?', job.id)
    if (s.total >= b.job) hold = said('job', s.total, b.job, s.live, `this job`)
  }
  if (!hold && b.track > 0) {
    const jobs = requestJobs(store, job.id)
    if (jobs.length) {
      const s = spent(store, dataDir, b, `r.job_id IN (${jobs.map(() => '?').join(',')})`, ...jobs)
      if (s.total >= b.track) hold = said('track', s.total, b.track, s.live, `its track's request (${jobs.length} jobs)`)
    }
  }
  if (!hold && b.bot > 0 && !b.liftAt.includes(level)) {
    const since = new Date(now - b.botHours * 3_600_000).toISOString()
    const s = spent(store, dataDir, b, "r.agent_id = ? AND (r.started_at >= ? OR r.status IN ('running', 'queued'))", agent.id, since)
    if (s.total >= b.bot) hold = said('bot', s.total, b.bot, s.live, `${agent.name || 'this bot'} in the last ${b.botHours} hours`)
  }
  looked.set(key, { at: now, hold })
  return hold
}

/** Forget what was looked at (tests, and the owner changing a limit). */
export function forgetLooks() { looked.clear(); liveSeen.clear(); cpuSeen.clear() }

// ── quiet runs ───────────────────────────────────────────────────────────────────────

const cpuSeen = new Map()

/** Processor time (microseconds) the run's programs have used: its scope's when it has one, else its tool's, else null. */
export function cpuOf(pids = {}, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (process.platform !== 'linux') return null
  const tool = Number(pids.tool) || 0
  try {
    if (tool) {
      const group = read(`/proc/${tool}/cgroup`).split('\n').find((l) => l.startsWith('0::'))?.slice(3).trim()
      if (group) {
        const usage = /usage_usec (\d+)/.exec(read(path.join('/sys/fs/cgroup', group, 'cpu.stat')))
        if (usage) return Number(usage[1])
      }
    }
  } catch { /* no scope to read */ }
  try {
    const fields = read(`/proc/${tool}/stat`).split(') ').at(-1).split(' ')
    // utime, stime, cutime, cstime are fields 14 to 17 of the line; here 11 to 14 after the name.
    const ticks = [11, 12, 13, 14].reduce((n, i) => n + (Number(fields[i]) || 0), 0)
    return ticks * 10_000
  } catch { return null }
}

/** When a live run last showed a sign of life: its log grew, or its programs used the processor. */
export function lastSign(run, { dataDir, now = Date.now(), io = {} } = {}) {
  let at = Date.parse(run.startedAt) || now
  // A run the owner's Stop held counts as alive while held and from the moment it was continued (hold-runs.mjs).
  const hold = dataDir ? heldState(path.join(runsDir(dataDir), run.id)) : { held: false, resumedAt: 0 }
  if (hold.held) return now
  at = Math.max(at, hold.resumedAt)
  try { at = Math.max(at, fs.statSync(path.join(runLogsDir(dataDir), run.logRef || '')).mtimeMs) } catch { /* no log yet */ }
  let pids = {}
  try { pids = JSON.parse(fs.readFileSync(path.join(runsDir(dataDir), run.id, 'pid.json'), 'utf8')) } catch { /* not written yet */ }
  const cpu = (io.cpuOf || cpuOf)(pids)
  if (cpu !== null && cpu !== undefined) {
    const seen = cpuSeen.get(run.id)
    // Seen for the first time (or after the engine started again): counted as alive now, so a restart never stops a run.
    if (!seen) cpuSeen.set(run.id, { cpu, at: now })
    else if (cpu - seen.cpu >= CPU_ALIVE_USEC) cpuSeen.set(run.id, { cpu, at: now })
    at = Math.max(at, cpuSeen.get(run.id).at)
  }
  return at
}

/** The live runs with no sign of life for the quiet minutes: [{ run, quietMinutes }]. */
export function quietRuns(store, { dataDir, settings = {}, now = Date.now(), io = {} } = {}) {
  const minutes = quietMinutesOf(settings)
  if (!minutes) return []
  const out = []
  for (const run of store.objects("SELECT raw FROM runs WHERE status = 'running'")) {
    if (run.quietStop) continue
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId || '')
    if (job?.conversationAgentId) continue
    const idle = now - lastSign(run, { dataDir, now, io })
    if (idle >= minutes * MIN) out.push({ run, quietMinutes: Math.round(idle / MIN) })
  }
  for (const id of cpuSeen.keys()) if (!store.row("SELECT id FROM runs WHERE id = ? AND status = 'running'", id)) cpuSeen.delete(id)
  return out
}

/** How many runs on this job were stopped for being quiet in the last day. */
export function quietStopsOn(store, jobId, now = Date.now()) {
  const since = new Date(now - QUIET_WINDOW_MS).toISOString()
  return store.row("SELECT COUNT(*) AS n FROM runs WHERE job_id = ? AND error_code = 'quiet' AND started_at >= ?", jobId, since).n
}
