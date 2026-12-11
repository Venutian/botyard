/** Run tracing (trace.mjs, trace-export.mjs, lib/trace-view.mjs): spans from run logs and track steps, the week's rollup, OTLP export and the Trace view. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { answer } from '../server/engine/api.mjs'
import { runLogsDir } from '../server/engine/names.mjs'
import { saveTrack, startRequest, tickTracks } from '../server/engine/tracks.mjs'
import { callsOf, logEvents, spanIdOf, traceEnded, traceRun, tripTrace, weekOf, weekRollup } from '../server/engine/trace.mjs'
import { exportSpans, exporter, otlpBody, traceSettings } from '../server/engine/trace-export.mjs'
import { count, runBlocks, took, traceView, tripBlocks, weekBlocks } from '../server/lib/trace-view.mjs'

const OWNER = { user: 'local-board' }
const T0 = Date.parse('2026-12-02T09:00:00Z') // a Wednesday
const S = 1000
const iso = (ms) => new Date(ms).toISOString()

function yard() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-trace-'))
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  store.put('agents', { id: 'c1', companyId: 'co', name: 'Checker', status: 'idle', adapterType: 'codex_local', adapterConfig: {} })
  return { store, dataDir }
}

/** A run's log as the keeper writes it: a line a chunk, with its time; a JSON line may be cut across chunks. */
function writeLog(dataDir, ref, lines) {
  const file = path.join(runLogsDir(dataDir), ref)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const out = []
  for (const [ms, obj] of lines) {
    const text = `${JSON.stringify(obj)}\n`
    // Every other line comes in two chunks a moment apart.
    if (out.length % 2) out.push({ ts: iso(ms), stream: 'stdout', chunk: text.slice(0, 20) }, { ts: iso(ms + 5), stream: 'stdout', chunk: text.slice(20) })
    else out.push({ ts: iso(ms), stream: 'stdout', chunk: text })
  }
  out.push({ ts: iso(T0), stream: 'stderr', chunk: 'warning\n' })
  fs.writeFileSync(file, out.map((e) => JSON.stringify(e)).join('\n'))
  return file
}

const CLAUDE_LOG = [
  [T0, { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-sonnet-5-5' }],
  [T0 + 2 * S, { type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Reading.' }], usage: { input_tokens: 900, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 10 } } }],
  [T0 + 3 * S, { type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm test' } }], usage: { input_tokens: 900, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 40 } } }],
  [T0 + 13 * S, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } }],
  [T0 + 15 * S, { type: 'assistant', message: { id: 'm2', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id: 'tu2', name: 'Read', input: {} }], usage: { input_tokens: 1000, output_tokens: 20 } } }],
  [T0 + 16 * S, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'no such file', is_error: true }] } }],
  [T0 + 20 * S, { type: 'assistant', message: { id: 'm3', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 1000, output_tokens: 30 } } }],
  [T0 + 21 * S, { type: 'result', subtype: 'success', session_id: 's1', total_cost_usd: 0.31, usage: { input_tokens: 2900, output_tokens: 100 } }],
]

function bookRun(store, dataDir, { id = 'r1', agentId = 'b1', issueId = null, start = T0, end = T0 + 21 * S, status = 'succeeded', usage, log = CLAUDE_LOG } = {}) {
  const ref = `co/${agentId}/${id}.ndjson`
  if (log) writeLog(dataDir, ref, log)
  const run = { id, companyId: 'co', agentId, issueId, status, startedAt: iso(start), finishedAt: iso(end), createdAt: iso(start), logRef: ref, sessionIdAfter: 's1', error: status === 'failed' ? 'It broke' : null, usageJson: usage || { model: 'claude-sonnet-5-5', inputTokens: 3000, cachedInputTokens: 50, outputTokens: 100, costUsd: 0.31, perRun: true } }
  store.put('runs', run)
  return run
}

test('a Claude run\'s log gives its model calls with their tokens and its tool calls with their time', () => {
  const { dataDir } = yard()
  const file = writeLog(dataDir, 'x/y.ndjson', CLAUDE_LOG)
  const events = logEvents(file)
  assert.equal(events.length, CLAUDE_LOG.length, 'lines cut across chunks are read whole')
  const { models, tools } = callsOf('claude_local', events)
  assert.equal(models.length, 3)
  assert.deepEqual(models[0], { start: T0, end: T0 + 3 * S, model: 'claude-sonnet-5-5', inputTokens: 1000, cachedInputTokens: 50, outputTokens: 40 })
  assert.equal(models[1].start, T0 + 13 * S, 'a call starts when the tool result before it came back')
  assert.deepEqual(tools.map((t) => [t.name, t.end - t.start, t.error]), [['Bash', 10 * S, false], ['Read', S, true]])
})

test('Codex and OpenCode logs give their turns and tool calls too', () => {
  const codex = callsOf('codex_local', [
    { ms: 0, e: { type: 'turn.started' } },
    { ms: 100, e: { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'ls' } } },
    { ms: 600, e: { type: 'item.completed', item: { id: 'i1', type: 'command_execution', exit_code: 2 } } },
    { ms: 900, e: { type: 'turn.completed', usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 30 } } },
  ], { model: 'gpt-6' })
  assert.deepEqual(codex.models.map((m) => [m.model, m.inputTokens, m.cachedInputTokens, m.outputTokens, m.end - m.start]), [['gpt-6', 300, 200, 30, 900]])
  assert.deepEqual(codex.tools.map((t) => [t.name, t.end - t.start, t.error]), [['shell', 500, true]])
  const free = callsOf('opencode_local', [
    { ms: 0, e: { type: 'model', model: 'free/big' } },
    { ms: 10, e: { type: 'step_start' } },
    { ms: 50, e: { type: 'tool_use', part: { callID: 'c1', tool: 'edit', state: { status: 'completed', time: { start: 20, end: 45 } } } } },
    { ms: 90, e: { type: 'step_finish', part: { tokens: { input: 70, output: 5, reasoning: 5, cache: { read: 10, write: 0 } } } } },
  ])
  assert.deepEqual(free.models.map((m) => [m.model, m.inputTokens, m.cachedInputTokens, m.outputTokens]), [['free/big', 70, 10, 10]])
  assert.deepEqual(free.tools.map((t) => [t.name, t.end - t.start]), [['edit', 25]])
})

test('a run is traced as spans in the GenAI shape: the run with its model, tokens, cost, time and outcome, and its calls under it', () => {
  const { store, dataDir } = yard()
  const run = bookRun(store, dataDir)
  const spans = traceRun(store, run.id, { dataDir })
  const root = spans.find((s) => s.kind === 'run')
  assert.equal(root.name, 'invoke_agent Builder')
  assert.match(root.traceId, /^[0-9a-f]{32}$/)
  assert.match(root.id, /^[0-9a-f]{16}$/)
  assert.equal(root.parentId, null)
  assert.equal(root.durationMs, 21 * S)
  assert.equal(root.status, 'ok')
  assert.deepEqual([root.inputTokens, root.outputTokens, root.costUsd], [3000, 100, '0.31'])
  assert.deepEqual(Object.fromEntries(['gen_ai.operation.name', 'gen_ai.provider.name', 'gen_ai.agent.name', 'gen_ai.request.model', 'gen_ai.conversation.id', 'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens', 'gen_ai.usage.cost'].map((k) => [k, root.attributes[k]])), {
    'gen_ai.operation.name': 'invoke_agent', 'gen_ai.provider.name': 'anthropic', 'gen_ai.agent.name': 'Builder', 'gen_ai.request.model': 'claude-sonnet-5-5', 'gen_ai.conversation.id': 's1',
    'gen_ai.usage.input_tokens': 3000, 'gen_ai.usage.output_tokens': 100, 'gen_ai.usage.cost': 0.31,
  })
  const models = spans.filter((s) => s.kind === 'model')
  const tools = spans.filter((s) => s.kind === 'tool')
  assert.equal(models.length, 3)
  assert.ok(models.every((m) => m.parentId === root.id && m.traceId === root.traceId && m.attributes['gen_ai.operation.name'] === 'chat'))
  // The cost is shared out by tokens and adds up to the run's.
  assert.ok(Math.abs(models.reduce((sum, m) => sum + Number(m.costUsd), 0) - 0.31) < 1e-6)
  assert.deepEqual(tools.map((t) => [t.name, t.status, t.attributes['gen_ai.tool.name']]), [['execute_tool Bash', 'ok', 'Bash'], ['execute_tool Read', 'error', 'Read']])
  // Traced again, it replaces: never two of a span.
  traceRun(store, run.id, { dataDir })
  assert.equal(store.row('SELECT COUNT(*) AS n FROM spans WHERE run_id = ?', run.id).n, spans.length)
  // A run with no log still has its run span and one call with its tokens.
  const bare = bookRun(store, dataDir, { id: 'r2', status: 'failed', log: null })
  const two = traceRun(store, bare.id, { dataDir })
  assert.equal(two.find((s) => s.kind === 'run').status, 'error')
  assert.equal(two.find((s) => s.kind === 'run').attributes['error.type'], 'failed')
  assert.equal(two.filter((s) => s.kind === 'model').length, 1)
})

const ONE_STEP = {
  key: 'one', title: 'One step', delivers: 'nothing', inputs: ['brief'],
  steps: [{ id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'] }, { id: 'look', kind: 'gate' }],
  lines: [{ from: 'build', to: 'look', on: 'always' }],
}

test('a track\'s steps are spans of the trip\'s trace, and a step\'s run hangs under its step', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', ONE_STEP, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'one', title: 'A lamp', inputs: { brief: 'a lamp' } }, { now: T0, actor: OWNER })
  const io = { startKeeper() {}, alive: () => false, inMain: async () => true }
  await tickTracks(store, { dataDir, io, now: T0 })
  const row = store.object("SELECT raw FROM trip_steps WHERE step_id = 'build'")
  const open = store.object('SELECT raw FROM spans WHERE row_id = ?', row.id)
  assert.equal(open.kind, 'step')
  assert.equal(open.endedAt, null, 'open while it works')
  bookRun(store, dataDir, { issueId: row.jobId, start: T0 + S, end: T0 + 22 * S })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId), status: 'done' })
  await tickTracks(store, { dataDir, io, now: T0 + 30 * S })
  traceEnded(store, { dataDir, now: T0 + 31 * S })
  const trace = tripTrace(store, row.tripId)
  const step = trace.spans.find((s) => s.kind === 'step' && s.stepId === 'build')
  const run = trace.spans.find((s) => s.kind === 'run')
  const trip = trace.spans.find((s) => s.kind === 'trip')
  assert.equal(step.id, spanIdOf(`row:${row.id}`))
  assert.equal(step.parentId, trip.id)
  assert.equal(run.parentId, step.id)
  assert.equal(run.traceId, trip.traceId)
  assert.equal(step.status, 'ok')
  assert.equal(step.durationMs, 30 * S)
  assert.equal(step.costUsd, '0.31', 'the step costs what its runs cost')
  assert.equal(step.attributes['botyard.step.kind'], 'bot')
  // Through the engine's API.
  const read = answer(store, { url: `/api/runs/${run.runId}/trace` }, { dataDir, actor: OWNER })
  assert.equal(read.status, 200)
  assert.equal(read.body.spans[0].kind, 'run')
  assert.equal(answer(store, { url: `/api/trips/${row.tripId}/trace` }, { dataDir, actor: OWNER }).body.spans.length, trace.spans.length)
})

test('where the week went: cost, tokens and time per bot, per step and per kind of step, per model and per tool', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', ONE_STEP, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'one', title: 'A lamp', inputs: { brief: 'a lamp' } }, { now: T0, actor: OWNER })
  const io = { startKeeper() {}, alive: () => false, inMain: async () => true }
  await tickTracks(store, { dataDir, io, now: T0 })
  const row = store.object("SELECT raw FROM trip_steps WHERE step_id = 'build'")
  bookRun(store, dataDir, { id: 'on-track', issueId: row.jobId, start: T0 + S, end: T0 + 22 * S })
  bookRun(store, dataDir, { id: 'off-track', agentId: 'c1', start: T0 + 60 * S, end: T0 + 120 * S, log: null, usage: { model: 'gpt-6', inputTokens: 200, outputTokens: 20, costUsd: 0.05 } })
  bookRun(store, dataDir, { id: 'last-week', start: T0 - 7 * 24 * 3600 * S, end: T0 - 7 * 24 * 3600 * S + S, log: null })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId), status: 'done' })
  await tickTracks(store, { dataDir, io, now: T0 + 30 * S })
  assert.equal(traceEnded(store, { dataDir, now: T0 + 200 * S }), 3, 'every run of the last eight days that has no trace yet')
  assert.equal(traceEnded(store, { dataDir, now: T0 + 201 * S }), 0, 'and each once')
  assert.deepEqual(weekOf(T0), { from: '2026-11-30T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z' })
  const week = weekRollup(store, 'co', { now: T0 + 300 * S })
  assert.equal(week.total.count, 2)
  assert.equal(week.total.usd, 0.36)
  assert.equal(week.total.ms, 81 * S)
  assert.deepEqual(week.bots.map((b) => [b.name, b.count, b.usd, b.ms]), [['Builder', 1, 0.31, 21 * S], ['Checker', 1, 0.05, 60 * S]])
  assert.deepEqual(week.steps.map((s) => [s.step, s.kind, s.usd]), [['build', 'bot', 0.31], ['look', 'gate', 0]])
  assert.deepEqual(week.kinds.map((k) => k.kind), ['bot', 'gate'])
  assert.equal(week.offTrack.count, 1)
  assert.deepEqual(week.tools.map((t) => [t.tool, t.count, t.errors]), [['Bash', 1, 0], ['Read', 1, 1]])
  assert.equal(week.costliest[0].runId, 'on-track')
  assert.equal(weekRollup(store, 'co', { now: T0, back: 1 }).total.count, 1, 'last week holds its own run')
  const api = answer(store, { url: '/api/companies/co/trace/week?back=0' }, { dataDir, actor: OWNER })
  assert.equal(api.status, 200)
  assert.ok(api.body.bots.length >= 0)
})

test('traces go to a collector over OTLP/HTTP only when an endpoint is set, each span once', async () => {
  const { store, dataDir } = yard()
  bookRun(store, dataDir)
  traceRun(store, 'r1', { dataDir })
  assert.equal(traceSettings(dataDir), null)
  assert.deepEqual(await exportSpans(store, { dataDir }), { off: true }, 'off by default')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'trace.json'), JSON.stringify({ endpoint: 'http://localhost:3000/api/public/otel/', headers: { Authorization: 'Basic abc', 'bad header': 'x' } }))
  const settings = traceSettings(dataDir)
  assert.equal(settings.url, 'http://localhost:3000/api/public/otel/v1/traces')
  assert.deepEqual(settings.headers, { Authorization: 'Basic abc' })
  const sent = []
  const ok = async (url, init) => { sent.push({ url, init }); return { ok: true, status: 200 } }
  assert.deepEqual(await exportSpans(store, { dataDir, fetcher: ok }), { sent: 6 })
  const body = JSON.parse(sent[0].init.body)
  assert.equal(sent[0].init.headers.Authorization, 'Basic abc')
  const spans = body.resourceSpans[0].scopeSpans[0].spans
  assert.equal(body.resourceSpans[0].resource.attributes[0].key, 'service.name')
  const root = spans.find((s) => s.name === 'invoke_agent Builder')
  assert.match(root.traceId, /^[0-9a-f]{32}$/)
  assert.equal(root.startTimeUnixNano, `${BigInt(T0) * 1_000_000n}`)
  assert.equal(root.status.code, 1)
  assert.deepEqual(root.attributes.find((a) => a.key === 'gen_ai.usage.input_tokens').value, { intValue: '3000' })
  assert.deepEqual(root.attributes.find((a) => a.key === 'gen_ai.usage.cost').value, { doubleValue: 0.31 })
  assert.ok(spans.filter((s) => s.parentSpanId === root.spanId).length === 5)
  assert.deepEqual(await exportSpans(store, { dataDir, fetcher: ok }), { sent: 0 }, 'each span once')
  // A collector that refuses: nothing is marked sent, and the exporter waits before asking again.
  bookRun(store, dataDir, { id: 'r3', log: null })
  traceRun(store, 'r3', { dataDir })
  const send = exporter()
  const down = async () => ({ ok: false, status: 503 })
  assert.match((await send(store, { dataDir, fetcher: down, now: T0 })).why, /503/)
  assert.equal(await send(store, { dataDir, fetcher: ok, now: T0 + S }), null, 'it waits after a failure')
  assert.deepEqual(await send(store, { dataDir, fetcher: ok, now: T0 + 60 * S }), { sent: 2 })
  assert.equal(otlpBody([]).resourceSpans[0].scopeSpans[0].spans.length, 0)
})

test('the Trace view gives the phone\'s blocks: a run\'s timeline, a trip\'s steps, and the week', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', ONE_STEP, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'one', title: 'A lamp', inputs: { brief: 'a lamp' } }, { now: T0, actor: OWNER })
  const io = { startKeeper() {}, alive: () => false, inMain: async () => true }
  await tickTracks(store, { dataDir, io, now: T0 })
  const row = store.object("SELECT raw FROM trip_steps WHERE step_id = 'build'")
  bookRun(store, dataDir, { issueId: row.jobId })
  traceRun(store, 'r1', { dataDir })
  const KNOWN = new Set(['heading', 'text', 'hero', 'alerts', 'tiles', 'chart', 'bars', 'split', 'rows', 'table', 'list', 'choose', 'search', 'actions', 'form', 'fold'])
  const valid = (view) => { assert.ok(view.title); for (const b of view.blocks) assert.ok(KNOWN.has(b.kind), b.kind); return view }

  const run = valid(runBlocks(answer(store, { url: '/api/runs/r1/trace' }, { dataDir, actor: OWNER }).body))
  assert.equal(run.title, 'Builder')
  assert.deepEqual(run.blocks[0].items.map((t) => t.value), ['21 s', '$0.31', '3.1k', '3 model, 2 tool'])
  const timeline = run.blocks.find((b) => b.kind === 'rows' && b.title === 'Timeline')
  assert.deepEqual(timeline.items.map((r) => r.title), ['claude-sonnet-5-5', 'Bash', 'claude-sonnet-5-5', 'Read', 'claude-sonnet-5-5'])
  assert.equal(timeline.items[3].tone, 'bad')
  assert.deepEqual(run.blocks.at(-1).items[0].open, { trip: row.tripId, run: '' }, 'a run on a track opens its trip')

  const trip = valid(tripBlocks(answer(store, { url: `/api/trips/${row.tripId}/trace` }, { dataDir, actor: OWNER }).body))
  const lines = trip.blocks.find((b) => b.kind === 'rows').items
  assert.equal(lines[0].title, 'build (bot)')
  assert.deepEqual(lines[1].open, { run: 'r1', trip: '' })

  const week = valid(weekBlocks(weekRollup(store, 'co', { now: T0 + 60 * S })))
  assert.equal(week.blocks[0].kind, 'choose')
  assert.equal(week.blocks[1].items[0].value, '$0.31')
  assert.ok(week.blocks.some((b) => b.kind === 'table' && b.title === 'By step'))
  assert.deepEqual(week.blocks.at(-1).items[0].open, { run: 'r1' })
  assert.match(valid(weekBlocks(weekRollup(store, 'co', { now: T0, back: 3 }))).blocks[1].text, /No bot run/)

  // The page draws the same blocks on its own parts: figures, tables with bars, and a timeline of slim bars.
  const page = await import('../src/ui/trace-view.js')
  for (const ms of [950, 4200, 61_000, 190_000, 3_600_000, 7_500_000]) {
    assert.equal(page.took(ms), took(ms), 'the page says a time as the server does')
    assert.equal(took(page.msOf(took(ms))), took(ms), 'and reads the server\'s words back')
  }
  assert.ok(Number.isNaN(page.msOf('still going')) && Number.isNaN(page.msOf('12')) && Number.isNaN(page.msOf('')))
  assert.deepEqual([page.usdOf('$0'), page.usdOf('$1.24'), page.usdOf('<$0.01')], [0, 1.24, 0.005])
  const runPage = page.traceHtml(run)
  assert.match(runPage, /<div class="tiles"><div class="tile"><span>Time<\/span><b>21 s<\/b>/)
  assert.equal((runPage.match(/class="lane-bar/g) || []).length, timeline.items.length, 'every call is a bar on the timeline')
  assert.match(runPage, /<div class="lane failed">[\s\S]*?Read[\s\S]*?, failed/, 'a failed call says so in words, not by colour alone')
  assert.match(runPage, /Model call<\/li>.*Tool call<\/li>.*Failed<\/li>/, 'the timeline has a legend')
  assert.match(runPage, /<button type="button" class="trace-row " data-trace-open="\{&quot;trip&quot;/, 'a row that opens something is a button')
  const tripPage = page.traceHtml(trip, { head: false })
  assert.doesNotMatch(tripPage, /<h3>Trip/)
  assert.match(tripPage, /<code class="trace-id">build<\/code> <span class="dim">bot<\/span>/, 'a step\'s id is in the mono face, its kind beside it')
  assert.match(tripPage, /<button type="button" class="trace-row under" data-trace-open="\{&quot;run&quot;:&quot;r1&quot;/)
  const weekPage = page.traceHtml(week, { head: false })
  assert.match(weekPage, /<div class="seg trace-seg"[^>]*><button type="button" aria-pressed="true" data-trace-open="\{&quot;back&quot;:&quot;0&quot;\}">This week/)
  assert.match(weekPage, /<h3>By bot<\/h3><div class="grid-wrap"><table class="grid trace-table"><thead><tr><th>Bot<\/th><th class="n">List price<\/th><th class="n">Time<\/th><th>Runs<\/th>/, 'list price by bot and time by bot are one table')
  assert.match(weekPage, /<h3>By step<\/h3>[\s\S]*<span class="bar-track"><span class="bar-fill/)
  assert.doesNotMatch(runPage + tripPage + weekPage, /vb-/, 'every block is drawn on the page\'s own parts')
  assert.match(page.traceHtml(weekBlocks(weekRollup(store, 'co', { now: T0, back: 3 })), { head: false }), /<p class="none">No bot run was traced in this week\.<\/p>/)

  // The view asks the engine: a run, a trip, else the week of the studio.
  const asked = []
  const fetcher = async (url) => { asked.push(String(url)); const at = new URL(url); const out = answer(store, { url: at.pathname + at.search }, { dataDir, actor: OWNER }); return { ok: true, status: 200, json: async () => out.body, text: async () => JSON.stringify(out.body) } }
  const env = process.env.BOTYARD_ID
  process.env.BOTYARD_ID = 'co'
  try {
    assert.equal((await traceView({ run: 'r1' }, { fetcher })).title, 'Builder')
    assert.equal((await traceView({ back: '0' }, { fetcher })).title, 'Where the week went')
    assert.ok(asked.some((u) => u.includes('/api/runs/r1/trace')))
  } finally {
    if (env === undefined) delete process.env.BOTYARD_ID
    else process.env.BOTYARD_ID = env
  }
  assert.deepEqual([took(950), took(4200), took(190_000), took(7_500_000), count(950), count(12_340), count(4_100_000)], ['950 ms', '4.2 s', '3 min 10 s', '2 h 5 min', '950', '12k', '4.1M'])
})
