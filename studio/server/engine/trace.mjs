/**
 * Run tracing: what each bot run and each trip did, as timed spans kept in the store, in the shape of the
 * OpenTelemetry semantic conventions for generative AI (gen_ai.*), so any collector reads them as they are
 * (trace-export.mjs sends them on when the owner names one).
 *
 *   trip   trip {track}            one trip of a track; its steps hang under it
 *   step   step {step}             one try of one step: its kind, try, attempt, outcome and cost
 *   run    invoke_agent {bot}      one bot run, under its step when the job is a track's; the run's model, tokens,
 *                                  cost (run-usage.mjs's own share), time and outcome
 *   model  chat {model}            one model call inside a run, where the tool's log says them
 *   tool   execute_tool {tool}     one tool call inside a run, where the tool's log says them
 *
 * A run is traced once it has ended, from its log (each line of a run's log carries the time it was written). A step
 * is traced each time its try changes. Ids are made from what they trace, so tracing again replaces, never adds.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { runLogsDir } from './names.mjs'
import { runLogText } from './run-log.mjs'
import { listByRun } from './prices.mjs'

const iso = (ms) => new Date(ms).toISOString()
const at = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : null }
const whole = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))) : 0)
const hex = (seed, n) => crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, n)
/** A trace id (32 hex) and a span id (16 hex), made from what they name. */
export const traceIdOf = (seed) => hex(`trace:${seed}`, 32)
export const spanIdOf = (seed) => hex(`span:${seed}`, 16)

/** The provider names the conventions use, by the kind of bot. */
const PROVIDER = { claude_local: 'anthropic', codex_local: 'openai', gemini_local: 'gcp.gemini', opencode_local: 'opencode' }
const MOST_LOG_BYTES = 64 * 1024 * 1024
const MOST_CALLS = 2000

// ── reading a run's log ────────────────────────────────────────────────────────────

/**
 * The tool's own output lines of a run's log, each with the time it was written: `[{ ms, e }]`. A line cut across
 * two chunks gets the time of the chunk it started in. Lines that are not JSON are skipped.
 */
export function logEvents(file) {
  // Gzipped or as written (run-log.mjs): an old run's trace is still made from its log.
  const text = runLogText(file, MOST_LOG_BYTES)
  if (text === null) return []
  const out = []
  let pending = ''
  let pendingMs = null
  for (const row of text.split('\n')) {
    if (!row) continue
    let entry
    try { entry = JSON.parse(row) } catch { continue }
    if (entry.stream !== 'stdout' || typeof entry.chunk !== 'string') continue
    const ms = at(entry.ts)
    if (!pending) pendingMs = ms
    pending += entry.chunk
    const parts = pending.split('\n')
    pending = parts.pop()
    for (const line of parts) {
      if (line.trim()) { try { out.push({ ms: pendingMs ?? ms, e: JSON.parse(line) }) } catch { /* not JSON */ } }
      pendingMs = ms
    }
    if (!pending) pendingMs = null
  }
  if (pending.trim()) { try { out.push({ ms: pendingMs, e: JSON.parse(pending) }) } catch { /* cut */ } }
  return out
}

const toolOfCodex = (item = {}) => {
  if (item.type === 'command_execution') return 'shell'
  if (item.type === 'mcp_tool_call') return [item.server, item.tool].filter(Boolean).join('.') || 'mcp'
  if (item.type === 'web_search') return 'web_search'
  if (item.type === 'file_change') return 'apply_patch'
  return ''
}

/**
 * The model calls and tool calls a run's log says, as far as its kind of tool tells them:
 * `{ models: [{ start, end, model, inputTokens, cachedInputTokens, outputTokens }], tools: [{ id, name, start, end, error }] }`.
 * Times are in ms, or null where the log has none.
 */
export function callsOf(adapterType, events, { model: runModel = '' } = {}) {
  const models = []
  const tools = new Map()
  let prev = events[0]?.ms ?? null
  if (adapterType === 'claude_local') {
    const byId = new Map()
    for (const { ms, e } of events) {
      if (e?.type === 'assistant' && e.message) {
        const id = e.message.id || `m${byId.size}`
        let call = byId.get(id)
        if (!call) { call = { start: prev, end: ms, model: String(e.message.model || runModel), inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }; byId.set(id, call); models.push(call) }
        call.end = ms ?? call.end
        const u = e.message.usage
        // One message comes as several lines: the largest count of each kind is the message's.
        if (u && typeof u === 'object') {
          call.inputTokens = Math.max(call.inputTokens, whole(u.input_tokens) + whole(u.cache_creation_input_tokens))
          call.cachedInputTokens = Math.max(call.cachedInputTokens, whole(u.cache_read_input_tokens))
          call.outputTokens = Math.max(call.outputTokens, whole(u.output_tokens))
        }
        for (const part of e.message.content || []) if (part?.type === 'tool_use' && part.id && !tools.has(part.id)) tools.set(part.id, { id: part.id, name: String(part.name || 'tool'), start: ms, end: null, error: false })
      }
      if (e?.type === 'user' && Array.isArray(e.message?.content)) {
        for (const part of e.message.content) {
          const call = part?.type === 'tool_result' ? tools.get(part.tool_use_id) : null
          if (call) { call.end = ms; call.error = Boolean(part.is_error) }
        }
      }
      prev = ms ?? prev
    }
  } else if (adapterType === 'codex_local') {
    let turn = null
    for (const { ms, e } of events) {
      if (e?.type === 'turn.started') turn = { start: ms, end: ms, model: String(e.model || runModel), inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
      if (['turn.completed', 'turn.failed'].includes(e?.type)) {
        const u = e.usage || {}
        const cached = whole(u.cached_input_tokens)
        models.push({ ...(turn || { start: prev, model: runModel }), end: ms, inputTokens: Math.max(0, whole(u.input_tokens) - cached), cachedInputTokens: cached, outputTokens: whole(u.output_tokens), error: e.type === 'turn.failed' })
        turn = null
      }
      const item = e?.item
      const name = item ? toolOfCodex(item) : ''
      if (name && e.type === 'item.started' && item.id) tools.set(item.id, { id: item.id, name, start: ms, end: null, error: false })
      if (name && e.type === 'item.completed') {
        const call = tools.get(item.id) || { id: item.id || `t${tools.size}`, name, start: ms }
        tools.set(call.id, { ...call, end: ms, error: item.status === 'failed' || (item.exit_code !== undefined && item.exit_code !== null && item.exit_code !== 0) })
      }
      prev = ms ?? prev
    }
  } else if (adapterType === 'gemini_local') {
    for (const { ms, e } of events) {
      if (e?.type === 'tool') { const id = String(e.id || `t${tools.size}`); tools.set(id, { id, name: String(e.name || e.title || 'tool'), start: ms, end: ms, error: e.status === 'failed' }) }
      if (e?.type === 'result') { const u = e.usage || {}; models.push({ start: events[0]?.ms ?? null, end: ms, model: String(e.model || runModel), inputTokens: whole(u.inputTokens), cachedInputTokens: whole(u.cachedInputTokens), outputTokens: whole(u.outputTokens) }) }
    }
  } else {
    // OpenCode, through the crew's free runner: a step a model call, and its tools with their own times.
    let step = null
    let model = runModel
    for (const { ms, e } of events) {
      if (e?.type === 'model' && e.model) model = String(e.model)
      if (e?.type === 'step_start') step = { start: ms, model }
      if (e?.type === 'step_finish') {
        const t = e.part?.tokens || {}
        models.push({ ...(step || { start: prev }), model: String(e.model || e.part?.model || model), end: ms, inputTokens: whole(t.input) + whole(t.cache?.write), cachedInputTokens: whole(t.cache?.read), outputTokens: whole(t.output) + whole(t.reasoning) })
        step = null
      }
      if (e?.type === 'tool_use' && e.part) {
        const time = e.part.state?.time || {}
        const id = String(e.part.callID || e.part.id || `t${tools.size}`)
        tools.set(id, { id, name: String(e.part.tool || 'tool'), start: Number(time.start) || ms, end: Number(time.end) || ms, error: e.part.state?.status === 'error' })
      }
      prev = ms ?? prev
    }
  }
  return { models: models.slice(0, MOST_CALLS), tools: [...tools.values()].slice(0, MOST_CALLS) }
}

// ── spans ────────────────────────────────────────────────────────────────────────

const STATUS = { succeeded: 'ok', passed: 'ok', done: 'ok', failed: 'error', timed_out: 'error', retried: 'error', stuck: 'error', stopped: 'error' }
const spanStatus = (status) => STATUS[status] || 'unset'

/** The trip at the top of a trip inside another, whose trace every inner trip shares. */
function topTrip(store, tripId) {
  let id = tripId
  for (let n = 0; n < 10; n++) {
    const parent = store.row('SELECT parent_trip_id AS p FROM trips WHERE id = ?', id)?.p
    if (!parent) return id
    id = parent
  }
  return id
}

/** The try of a track step whose job a run worked on: the newest that had started when the run did. */
function stepOfRun(store, run) {
  if (!run.issueId) return null
  const tries = store.objects('SELECT raw FROM trip_steps WHERE job_id = ? ORDER BY created_at DESC', run.issueId)
  const started = at(run.startedAt) ?? Infinity
  return tries.find((r) => (at(r.startedAt) ?? 0) <= started) || tries.at(-1) || null
}

function span(fields) {
  const start = at(fields.startedAt)
  const end = at(fields.endedAt)
  return { exported: 0, ...fields, durationMs: start !== null && end !== null ? Math.max(0, end - start) : null }
}

const usageOf = (run) => (run.usageJson && typeof run.usageJson === 'object' ? run.usageJson : {})
const costText = (usd) => (Number.isFinite(Number(usd)) && Number(usd) > 0 ? String(Math.round(Number(usd) * 1e7) / 1e7) : '0')

/** A run's spans: the run, its model calls and its tool calls. */
export function spansOfRun(store, run, { dataDir } = {}) {
  const agent = store.object('SELECT raw FROM agents WHERE id = ?', run.agentId) || {}
  const usage = usageOf(run)
  const step = stepOfRun(store, run)
  const top = step ? topTrip(store, step.tripId) : null
  const traceId = top ? traceIdOf(`trip:${top}`) : traceIdOf(`run:${run.id}`)
  const runSpan = spanIdOf(`run:${run.id}`)
  const startMs = at(run.startedAt) ?? at(run.createdAt) ?? Date.now()
  const endMs = at(run.finishedAt) ?? startMs
  const model = String(usage.model || run.contextSnapshot?.model || '')
  const provider = PROVIDER[agent.adapterType] || agent.adapterType || ''
  // At list price (prices.mjs): the tool's own figure where it printed one, else what the price table makes of the tokens.
  const costUsd = Number(usage.costUsd) || (listByRun(store, [run.id]).get(run.id)?.cents || 0) / 100
  const tokens = { inputTokens: whole(usage.inputTokens), cachedInputTokens: whole(usage.cachedInputTokens), outputTokens: whole(usage.outputTokens) }
  const common = { traceId, runId: run.id, tripId: step?.tripId || null, rowId: step?.id || null, jobId: run.issueId || null, agentId: run.agentId || null, companyId: run.companyId || null, stepId: step?.stepId || null, stepKind: step?.kind || null }
  const failed = spanStatus(run.status) === 'error'
  const out = [span({
    ...common, id: runSpan, parentId: step ? spanIdOf(`row:${step.id}`) : null, kind: 'run', name: `invoke_agent ${agent.name || 'bot'}`, model, tool: null,
    status: spanStatus(run.status), message: failed ? String(run.error || '').slice(0, 300) : '', startedAt: iso(startMs), endedAt: iso(endMs), ...tokens, costUsd: costText(costUsd),
    attributes: {
      'gen_ai.operation.name': 'invoke_agent', 'gen_ai.provider.name': provider, 'gen_ai.agent.id': run.agentId || '', 'gen_ai.agent.name': agent.name || '',
      'gen_ai.request.model': model, 'gen_ai.conversation.id': run.sessionIdAfter || run.sessionIdBefore || '',
      'gen_ai.usage.input_tokens': tokens.inputTokens, 'gen_ai.usage.output_tokens': tokens.outputTokens, 'gen_ai.usage.cache_read.input_tokens': tokens.cachedInputTokens,
      'gen_ai.usage.cost': costUsd, 'botyard.run.id': run.id, 'botyard.run.status': run.status || '', 'botyard.job.id': run.issueId || '',
      ...(failed ? { 'error.type': run.errorCode || run.status } : {}),
    },
  })]
  const file = dataDir && run.logRef ? path.join(runLogsDir(dataDir), run.logRef) : ''
  const calls = file ? callsOf(agent.adapterType, logEvents(file), { model }) : { models: [], tools: [] }
  // A run whose log names no model call is still one: its whole time, with its tokens.
  if (!calls.models.length && (tokens.inputTokens || tokens.outputTokens)) calls.models.push({ start: startMs, end: endMs, model, ...tokens, whole: true })
  // The tool's log gives tokens a call, cost only for the run: each call's share of the cost is by its tokens.
  const weight = calls.models.reduce((sum, m) => sum + m.inputTokens + m.outputTokens, 0)
  calls.models.forEach((m, n) => {
    const share = weight ? (costUsd * (m.inputTokens + m.outputTokens)) / weight : 0
    const s = m.start ?? startMs
    out.push(span({
      ...common, id: spanIdOf(`run:${run.id}:model:${n}`), parentId: runSpan, kind: 'model', name: `chat ${m.model || model || 'model'}`, model: m.model || model, tool: null,
      status: m.error ? 'error' : 'ok', message: '', startedAt: iso(s), endedAt: iso(Math.max(s, m.end ?? s)),
      inputTokens: m.inputTokens, cachedInputTokens: m.cachedInputTokens, outputTokens: m.outputTokens, costUsd: costText(share),
      attributes: {
        'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': provider, 'gen_ai.request.model': m.model || model, 'gen_ai.response.model': m.model || model,
        'gen_ai.usage.input_tokens': m.inputTokens, 'gen_ai.usage.output_tokens': m.outputTokens, 'gen_ai.usage.cache_read.input_tokens': m.cachedInputTokens,
        'gen_ai.usage.cost': share, ...(weight ? { 'botyard.cost.share': 'by tokens' } : {}), ...(m.whole ? { 'botyard.call.whole_run': true } : {}),
      },
    }))
  })
  calls.tools.forEach((t, n) => {
    const s = t.start ?? startMs
    out.push(span({
      ...common, id: spanIdOf(`run:${run.id}:tool:${n}`), parentId: runSpan, kind: 'tool', name: `execute_tool ${t.name}`, model: null, tool: t.name,
      status: t.error ? 'error' : t.end === null ? 'unset' : 'ok', message: '', startedAt: iso(s), endedAt: iso(Math.max(s, t.end ?? endMs)),
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: '0',
      attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': t.name, 'gen_ai.tool.call.id': t.id || '', 'gen_ai.tool.type': 'function', ...(t.error ? { 'error.type': 'tool_error' } : {}) },
    }))
  })
  return out
}

/** Trace a run that has ended: its spans replace any it had. `run` is the run or its id. */
export function traceRun(store, run, { dataDir } = {}) {
  const found = typeof run === 'object' ? run : store.object('SELECT raw FROM runs WHERE id = ?', run)
  if (!found || !found.finishedAt) return []
  const spans = spansOfRun(store, found, { dataDir })
  store.tx(() => {
    store.remove('spans', 'run_id', found.id)
    for (const s of spans) store.put('spans', s)
  })
  return spans
}

/** The span of a trip, kept current as its steps move: open until the trip ends. */
function traceTrip(store, tripId) {
  const trip = store.object('SELECT raw FROM trips WHERE id = ?', tripId)
  if (!trip) return null
  const request = store.object('SELECT raw FROM requests WHERE id = ?', trip.requestId) || {}
  const ended = ['done', 'stuck', 'stopped'].includes(trip.status)
  const s = span({
    id: spanIdOf(`trip:${trip.id}`), traceId: traceIdOf(`trip:${topTrip(store, trip.id)}`), parentId: trip.parentStepRowId ? spanIdOf(`row:${trip.parentStepRowId}`) : null,
    kind: 'trip', name: `trip ${trip.trackKey || 'track'}`, runId: null, tripId: trip.id, rowId: null, jobId: request.jobId || null, agentId: null, companyId: request.companyId || null,
    stepId: null, stepKind: null, model: null, tool: null, status: ended ? spanStatus(trip.status) : 'unset', message: ended && trip.status !== 'done' ? String(trip.reason || '').slice(0, 300) : '',
    startedAt: trip.createdAt, endedAt: ended ? trip.endedAt || trip.updatedAt : null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: '0',
    attributes: { 'botyard.trip.id': trip.id, 'botyard.track.key': trip.trackKey || '', 'botyard.track.version': trip.version || 0, 'botyard.request.id': trip.requestId || '', 'botyard.trip.status': trip.status },
  })
  store.put('spans', s)
  return s
}

/**
 * Trace one try of a track step, as it is now: open while it works, closed with its outcome and cost when it ends.
 * `cost` is what the try cost (tracks.mjs costOfRow), given when it has ended. A try that has not started is not traced.
 */
export function traceStep(store, row, { cost = null } = {}) {
  if (!row?.tripId || row.status === 'waiting') return null
  const trip = traceTrip(store, row.tripId)
  if (!trip) return null
  const ended = ['passed', 'failed', 'retried', 'stale'].includes(row.status)
  const c = cost || {}
  const s = span({
    id: spanIdOf(`row:${row.id}`), traceId: trip.traceId, parentId: trip.id, kind: 'step', name: `step ${row.stepId}`,
    runId: null, tripId: row.tripId, rowId: row.id, jobId: row.jobId || null, agentId: row.botId || null, companyId: trip.companyId,
    stepId: row.stepId, stepKind: row.kind || null, model: null, tool: null, status: ended ? spanStatus(row.status) : 'unset',
    message: row.status === 'failed' || row.status === 'retried' ? String(row.snapshot?.findings || '').split('\n')[0].slice(0, 300) : '',
    startedAt: row.startedAt || row.createdAt, endedAt: ended ? row.finishedAt || row.staleAt || row.updatedAt || row.startedAt : null,
    inputTokens: whole(c.inputTokens), cachedInputTokens: whole(c.cachedInputTokens), outputTokens: whole(c.outputTokens), costUsd: costText(c.usd),
    attributes: {
      'botyard.step.id': row.stepId, 'botyard.step.kind': row.kind || '', 'botyard.step.try': row.try || 1, 'botyard.step.attempt': Number(row.attempt) || 1, 'botyard.step.status': row.status,
      ...(row.botId ? { 'gen_ai.agent.id': row.botId } : {}), ...(row.snapshot?.verdict ? { 'botyard.step.verdict': row.snapshot.verdict } : {}),
      'gen_ai.usage.input_tokens': whole(c.inputTokens), 'gen_ai.usage.output_tokens': whole(c.outputTokens), 'gen_ai.usage.cost': Number(c.usd) || 0,
    },
  })
  store.put('spans', s)
  return s
}

/**
 * Trace the runs that ended and have no spans yet: those named first (this turn's), then the newest of the last
 * eight days, a few a time, so a yard that had runs before tracing gets its week too. Returns how many it traced.
 */
export function traceEnded(store, { dataDir, runIds = [], most = 25, now = Date.now() } = {}) {
  let n = 0
  for (const id of runIds) { if (traceRun(store, id, { dataDir }).length) n += 1 }
  if (most <= 0) return n
  const since = iso(now - 8 * 24 * 3600 * 1000)
  // A run's spans are written together, so any span of it means it is traced (the run_id index answers that alone).
  const left = store.rows("SELECT r.id AS id FROM runs r WHERE r.finished_at >= ? AND NOT EXISTS (SELECT 1 FROM spans s WHERE s.run_id = r.id) ORDER BY r.finished_at DESC LIMIT ?", since, most)
  for (const { id } of left) { if (traceRun(store, id, { dataDir }).length) n += 1 }
  return n
}

/**
 * Trace the tries of track steps of the last eight days that have no span (those that ended before tracing began),
 * with what each cost. `costOf` is tracks.mjs's costOfRow, given by the caller.
 */
export function traceOldSteps(store, { costOf = () => null, most = 50, now = Date.now() } = {}) {
  const since = iso(now - 8 * 24 * 3600 * 1000)
  const rows = store.objects("SELECT ts.raw AS raw FROM trip_steps ts WHERE ts.created_at >= ? AND ts.status != 'waiting' AND NOT EXISTS (SELECT 1 FROM spans s WHERE s.row_id = ts.id) ORDER BY ts.created_at DESC LIMIT ?", since, most)
  for (const row of rows) traceStep(store, row, { cost: ['passed', 'failed', 'retried'].includes(row.status) ? costOf(store, row) : null })
  return rows.length
}

/**
 * The tracer the engine runs each turn: this turn's runs at once; once a minute, a few of the week's runs and steps
 * that have none yet (a run's log is read whole, about 30 ms, so the engine's turn stays short).
 */
export function tracer({ everyMs = 60_000, runsAMinute = 10, costOf } = {}) {
  let last = 0
  return (store, { dataDir, runIds = [], now = Date.now() } = {}) => {
    const sweep = now - last >= everyMs
    if (sweep) { last = now; traceOldSteps(store, { costOf, now }) }
    return traceEnded(store, { dataDir, runIds, most: sweep ? runsAMinute : 0, now })
  }
}

// ── reading ─────────────────────────────────────────────────────────────────────────

const shown = (store, sql, ...params) => store.objects(sql, ...params)

/** A run's spans in time order, its own first. */
export function runTrace(store, runId) {
  const spans = shown(store, "SELECT raw FROM spans WHERE run_id = ? ORDER BY kind != 'run', started_at, rowid", runId)
  return { runId, traceId: spans[0]?.traceId || '', spans }
}

/** Every span of a trip's trace (its steps, inner trips and runs) in time order. */
export function tripTrace(store, tripId) {
  const traceId = traceIdOf(`trip:${topTrip(store, tripId)}`)
  return { tripId, traceId, spans: shown(store, 'SELECT raw FROM spans WHERE trace_id = ? ORDER BY started_at, rowid', traceId) }
}

const DAY = 24 * 3600 * 1000
/** Monday 00:00 (UTC) of the week `now` is in, `back` weeks before. */
export function weekOf(now = Date.now(), back = 0) {
  const d = new Date(now)
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * DAY
  const from = monday - Math.max(0, Math.min(52, Math.trunc(Number(back) || 0))) * 7 * DAY
  return { from: iso(from), to: iso(from + 7 * DAY) }
}

const SUMS = "COUNT(*) AS n, COALESCE(SUM(duration_ms), 0) AS ms, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(cached_input_tokens), 0) AS cached, COALESCE(SUM(output_tokens), 0) AS output, COALESCE(SUM(CAST(cost_usd AS REAL)), 0) AS usd, SUM(status = 'error') AS errors"
const tidy = (r) => ({ count: r.n, ms: r.ms, inputTokens: r.input, cachedInputTokens: r.cached, outputTokens: r.output, usd: Math.round(r.usd * 10_000) / 10_000, errors: r.errors || 0 })

/**
 * Where a week went: cost, tokens and time per bot (its runs), per step of the tracks (by kind and step), per model
 * and per tool, the runs off any track, and the costliest runs. `back` is how many weeks before this one.
 */
export function weekRollup(store, companyId, { back = 0, now = Date.now() } = {}) {
  const { from, to } = weekOf(now, back)
  const where = 'company_id = ? AND started_at >= ? AND started_at < ?'
  const names = new Map(store.rows('SELECT id, name FROM agents WHERE company_id = ?', companyId).map((a) => [a.id, a.name]))
  const total = tidy(store.row(`SELECT ${SUMS} FROM spans WHERE kind = 'run' AND ${where}`, companyId, from, to))
  const bots = store.rows(`SELECT agent_id AS id, ${SUMS} FROM spans WHERE kind = 'run' AND ${where} GROUP BY agent_id ORDER BY usd DESC, ms DESC`, companyId, from, to)
    .map((r) => ({ id: r.id, name: names.get(r.id) || 'A bot no longer here', ...tidy(r) }))
  const steps = store.rows(`SELECT step_kind AS kind, step_id AS step, ${SUMS} FROM spans WHERE kind = 'step' AND ${where} GROUP BY step_kind, step_id ORDER BY usd DESC, ms DESC`, companyId, from, to)
    .map((r) => ({ kind: r.kind || '', step: r.step || '', ...tidy(r) }))
  const kinds = store.rows(`SELECT step_kind AS kind, ${SUMS} FROM spans WHERE kind = 'step' AND ${where} GROUP BY step_kind ORDER BY usd DESC, ms DESC`, companyId, from, to)
    .map((r) => ({ kind: r.kind || '', ...tidy(r) }))
  const offTrack = tidy(store.row(`SELECT ${SUMS} FROM spans WHERE kind = 'run' AND trip_id IS NULL AND ${where}`, companyId, from, to))
  const models = store.rows(`SELECT model, ${SUMS} FROM spans WHERE kind = 'model' AND ${where} GROUP BY model ORDER BY usd DESC, ms DESC LIMIT 12`, companyId, from, to)
    .map((r) => ({ model: r.model || 'unknown', ...tidy(r) }))
  const tools = store.rows(`SELECT tool, ${SUMS} FROM spans WHERE kind = 'tool' AND ${where} GROUP BY tool ORDER BY ms DESC LIMIT 12`, companyId, from, to)
    .map((r) => ({ tool: r.tool || 'tool', ...tidy(r) }))
  const costliest = store.objects(`SELECT raw FROM spans WHERE kind = 'run' AND ${where} ORDER BY CAST(cost_usd AS REAL) DESC, duration_ms DESC LIMIT 8`, companyId, from, to)
    .map((s) => ({ runId: s.runId, bot: names.get(s.agentId) || '', jobId: s.jobId, stepId: s.stepId, status: s.status, ms: s.durationMs, usd: Number(s.costUsd) || 0, tokens: s.inputTokens + s.outputTokens, at: s.startedAt }))
  return { from, to, back: Number(back) || 0, total, bots, steps, kinds, offTrack, models, tools, costliest }
}

const one = '([^/]+)'
const READS = [
  [`/runs/${one}/trace`, (s, p) => runTrace(s, p[0])],
  [`/trips/${one}/trace`, (s, p) => tripTrace(s, p[0])],
  [`/companies/${one}/trace/week`, (s, p, q) => weekRollup(s, p[0], { back: q.back })],
].map(([pattern, act]) => [new RegExp(`^${pattern}$`), act])

/** The answer for a trace path, or null when it is not one. */
export function readTrace(store, where, query = {}) {
  for (const [pattern, act] of READS) {
    const match = pattern.exec(where)
    if (match) return { status: 200, body: act(store, match.slice(1).map((part) => decodeURIComponent(part)), query) }
  }
  return null
}
