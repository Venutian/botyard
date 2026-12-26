/**
 * watch.mjs and the runner: budgets pause work instead of only saying so (job, track request, bot; runs still going
 * count; free models are never held; Sprint lifts the bot limit), and a run with no sign of life is stopped and
 * started again once on the same job, then the job is blocked for the lead.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStarted } from './fixtures/run-started.mjs'
import { openStore } from '../server/engine/store.mjs'
import { realIo, tick } from '../server/engine/runner.mjs'
import { createJob } from '../server/engine/write.mjs'
import { budgetHold, budgetsOf, forgetLooks, isFreeModel, lastSign, quietRuns } from '../server/engine/watch.mjs'

const COMPANY = 'co-1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function studio({ script = 'echo \'{"type":"result","subtype":"success","result":"ok","usage":{"input_tokens":10,"output_tokens":5}}\'', runs = {} } = {}) {
  forgetLooks()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-watch-'))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'a game\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh\n${script}\n`)
  fs.chmodSync(tool, 0o755)
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ bounded: false, ...runs }))
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  for (const [id, name, adapterType, model] of [['paid', 'Builder', 'claude_local', 'claude-sonnet'], ['free', 'Freelancer', 'opencode_local', 'openrouter/qwen3-coder:free'],
    ['keyed', 'Keyed', 'opencode_local', 'openrouter/anthropic/claude-sonnet']]) {
    store.put('agents', { id, companyId: COMPANY, name, status: 'idle', adapterType, adapterConfig: { command: tool, model, timeoutSec: 30, graceSec: 1 }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 3 } } })
  }
  return { dir, dataDir, store, opts: (now = Date.now()) => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now }) }
}

/** A finished run booked with this many tokens. */
function booked(store, agentId, jobId, tokens, startedAt = new Date().toISOString(), id = `r-${Math.random()}`) {
  store.put('runs', { id, companyId: COMPANY, agentId, issueId: jobId, status: 'succeeded', startedAt, finishedAt: startedAt, usageJson: { inputTokens: tokens, outputTokens: 0, cachedInputTokens: 10 * tokens } })
}

test('the budgets are loose by default and the owner sets them in runs.json; 0 turns one off', () => {
  const b = budgetsOf({})
  assert.ok(b.job >= 10_000_000 && b.track >= b.job && b.bot >= b.job, 'well above a heavy day of the crew (a job, 8M; a bot in a day, 11M)')
  assert.deepEqual(b.liftAt, ['sprint'])
  assert.deepEqual(budgetsOf({ budgets: { job: 0, bot: 5, liftAt: [] } }).job, 0)
  assert.deepEqual(budgetsOf({ budgets: { bot: 5 } }).bot, 5)
})

test('a job over its budget waits with the reason said once on it; a free bot is never held', async () => {
  const s = studio({ runs: { budgets: { job: 1000, track: 0, bot: 0 } } })
  const job = createJob(s.store, COMPANY, { title: 'Map', projectId: 'p', assigneeAgentId: 'paid' })
  booked(s.store, 'paid', job.id, 1500)
  const free = createJob(s.store, COMPANY, { title: 'Map, free', projectId: 'p', assigneeAgentId: 'free' })
  booked(s.store, 'free', free.id, 999_999)
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId), [free.id], 'only the free job starts')
  assert.match(report.held[0].why, /^Paused by the job budget: this job used 2k of 1k tokens\./)
  const held = s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  assert.equal(held.budgetHold.kind, 'job')
  assert.equal(s.store.object("SELECT raw FROM wakes WHERE agent_id = 'paid'").status, 'queued', 'the wake waits, it is not dropped')
  forgetLooks()
  await tick(s.store, s.opts())
  const said = s.store.objects('SELECT raw FROM comments WHERE job_id = ?', job.id).filter((c) => /Paused by the job budget/.test(c.body))
  assert.equal(said.length, 1, 'said once, not on every turn')
  assert.match(said[0].body, /config\/runs\.json/)
})

test('the bot budget counts runs still going, and Sprint lifts it; the job budget stays at Sprint', () => {
  const s = studio({ runs: { budgets: { job: 5000, track: 0, bot: 1000, botHours: 24 } } })
  const job = createJob(s.store, COMPANY, { title: 'Map', projectId: 'p', assigneeAgentId: 'paid' }, {})
  const other = createJob(s.store, COMPANY, { title: 'Sea', projectId: 'p', assigneeAgentId: 'paid' }, {})
  booked(s.store, 'paid', other.id, 600)
  // A run still going on another job has used 500 so far, read from its log.
  const logRef = 'co/paid/live.ndjson'
  fs.mkdirSync(path.join(s.dataDir, 'run-logs', 'co', 'paid'), { recursive: true })
  fs.writeFileSync(path.join(s.dataDir, 'run-logs', logRef), JSON.stringify({ stream: 'stdout', chunk: '{"type":"assistant","message":{"id":"m1","content":[],"usage":{"input_tokens":450,"output_tokens":50}}}\n' }) + '\n')
  s.store.put('runs', { id: 'live', companyId: COMPANY, agentId: 'paid', issueId: other.id, status: 'running', startedAt: new Date().toISOString(), logRef })
  const agent = s.store.object("SELECT raw FROM agents WHERE id = 'paid'")
  const settings = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'config', 'runs.json'), 'utf8'))
  const over = budgetHold(s.store, agent, job, { dataDir: s.dataDir, settings, pace: 'run' })
  assert.equal(over.kind, 'bot')
  assert.match(over.why, /Builder in the last 24 hours used 1k of 1k tokens \(500 in runs still going\)/)
  forgetLooks()
  assert.equal(budgetHold(s.store, agent, job, { dataDir: s.dataDir, settings, pace: 'sprint' }), null, 'Sprint lifts the bot limit')
  booked(s.store, 'paid', job.id, 6000)
  forgetLooks()
  assert.equal(budgetHold(s.store, agent, job, { dataDir: s.dataDir, settings, pace: 'sprint' }).kind, 'job', 'the job limit holds at Sprint')
  // Runs older than the bot's window do not count.
  forgetLooks()
  s.store.put('runs', { id: 'live', companyId: COMPANY, agentId: 'paid', issueId: other.id, status: 'succeeded', startedAt: '2026-01-01T00:00:00Z', usageJson: {} })
  booked(s.store, 'paid', job.id, 0)
  const fresh = createJob(s.store, COMPANY, { title: 'Sky', projectId: 'p', assigneeAgentId: 'paid' }, {})
  assert.equal(budgetHold(s.store, agent, fresh, { dataDir: s.dataDir, settings: { budgets: { job: 5000, track: 0, bot: 7000 } }, pace: 'run' }), null)
})

test('a track request over its budget holds every step of it', () => {
  const s = studio({ runs: { budgets: { job: 0, track: 1000, bot: 0 } } })
  const request = createJob(s.store, COMPANY, { title: 'Lamp', projectId: 'p' }, {})
  const build = createJob(s.store, COMPANY, { title: 'Lamp · Build', projectId: 'p', assigneeAgentId: 'paid' }, {})
  const check = createJob(s.store, COMPANY, { title: 'Lamp · Check', projectId: 'p', assigneeAgentId: 'paid' }, {})
  s.store.put('requests', { id: 'q1', companyId: COMPANY, projectId: 'p', jobId: request.id, trackId: 't', status: 'running' })
  s.store.put('trips', { id: 'trip1', requestId: 'q1', trackId: 't', version: 1, status: 'running' })
  s.store.put('trip_steps', { id: 's1', tripId: 'trip1', stepId: 'build', try: 1, status: 'passed', jobId: build.id })
  s.store.put('trip_steps', { id: 's2', tripId: 'trip1', stepId: 'check', try: 1, status: 'working', jobId: check.id })
  booked(s.store, 'paid', build.id, 1200)
  const agent = s.store.object("SELECT raw FROM agents WHERE id = 'paid'")
  const over = budgetHold(s.store, agent, check, { dataDir: s.dataDir, settings: { budgets: { job: 0, track: 1000, bot: 0 } }, pace: 'run' })
  assert.equal(over.kind, 'track')
  assert.match(over.why, /its track's request \(3 jobs\) used 1k of 1k tokens/)
})

test('a run with no sign of life is stopped and started again once on the same job; the second time the job is blocked', async () => {
  // The tool says one line, then sleeps without a word and without using the processor.
  const s = studio({ script: 'echo \'{"type":"system","subtype":"init","session_id":"s-1","model":"m"}\'\nsleep 30', runs: { quietMinutes: 1 } })
  // The tool uses no processor. The real reading would be that of everything running beside it: with no limits on the
  // run (bounded: false) it shares the test run's control group.
  const opts = (now) => ({ ...s.opts(now), io: { ...realIo, cpuOf: () => 0 } })
  const job = createJob(s.store, COMPANY, { title: 'Map', projectId: 'p', assigneeAgentId: 'paid' })
  let report = await tick(s.store, opts())
  assert.equal(report.started.length, 1)
  const first = report.started[0].id
  await runStarted(s.dataDir, first)
  // The first look at it now: from here on, its log and its processor time are what keep it alive.
  await tick(s.store, opts())
  // An hour on: no line and no processor time since it started.
  const later = Date.now() + 61 * 60_000
  report = await tick(s.store, opts(later))
  assert.deepEqual(report.quiet, [first])
  let booked1
  for (let n = 0; n < 400 && !booked1; n++) { await sleep(100); report = await tick(s.store, opts(later)); booked1 = report.finished.find((r) => r.id === first) }
  assert.equal(booked1.status, 'cancelled')
  assert.equal(booked1.errorCode, 'quiet')
  assert.match(booked1.error, /no sign of life for \d+ minutes/)
  assert.match(s.store.objects('SELECT raw FROM comments WHERE job_id = ?', job.id).at(-1).body, /Started again once on this job/)
  // Started again on the same job.
  let second
  for (let n = 0; n < 400 && !second; n++) {
    second = s.store.objects('SELECT raw FROM runs WHERE job_id = ? AND id != ?', job.id, first)[0]
    if (!second) { await sleep(100); await tick(s.store, opts(later)) }
  }
  assert.ok(second, 'it was started again')
  assert.equal(second.triggerDetail, 'restart_quiet_run')
  await runStarted(s.dataDir, second.id)
  await tick(s.store, opts(later))
  const muchLater = later + 61 * 60_000
  report = await tick(s.store, opts(muchLater))
  assert.deepEqual(report.quiet, [second.id])
  let booked2
  for (let n = 0; n < 400 && !booked2; n++) { await sleep(100); report = await tick(s.store, opts(muchLater)); booked2 = report.finished.find((r) => r.id === second.id) }
  assert.equal(booked2.errorCode, 'quiet')
  const after = s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  assert.equal(after.status, 'blocked', 'not started a third time: the lead decides')
  assert.match(s.store.objects('SELECT raw FROM comments WHERE job_id = ?', job.id).at(-1).body, /the second time on this job today\. Not started again/)
  report = await tick(s.store, opts(muchLater))
  assert.equal(report.started.length, 0)
})

test('a run whose programs use the processor is alive though its log is still; 0 minutes turns the stop off', () => {
  const s = studio()
  const run = { id: 'r1', startedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), logRef: 'none' }
  s.store.put('runs', { ...run, companyId: COMPANY, agentId: 'paid', status: 'running' })
  let cpu = 1_000_000
  const io = { cpuOf: () => cpu }
  const t0 = Date.now()
  assert.equal(lastSign(run, { dataDir: s.dataDir, now: t0, io }), t0, 'seen for the first time: alive now, so an engine restart stops nothing')
  cpu += 5_000_000
  assert.equal(lastSign(run, { dataDir: s.dataDir, now: t0 + 50 * 60_000, io }), t0 + 50 * 60_000, 'it worked on the processor')
  assert.equal(quietRuns(s.store, { dataDir: s.dataDir, settings: { quietMinutes: 45 }, now: t0 + 90 * 60_000, io }).length, 0, '40 minutes since its last work')
  assert.equal(quietRuns(s.store, { dataDir: s.dataDir, settings: { quietMinutes: 45 }, now: t0 + 100 * 60_000, io }).length, 1, '50 minutes since its last work')
  assert.equal(quietRuns(s.store, { dataDir: s.dataDir, settings: { quietMinutes: 0 }, now: t0 + 100 * 60_000, io }).length, 0)
})

test('free is the model, not the tool: a paid model on OpenCode is held, a free one on any tool is not', () => {
  assert.equal(isFreeModel('openrouter/qwen3-coder:free'), true)
  assert.equal(isFreeModel('opencode/deepseek-v4-flash-free'), true)
  assert.equal(isFreeModel('nvidia/llama-4'), true)
  assert.equal(isFreeModel('auto', { adapterType: 'opencode_local' }), true)
  assert.equal(isFreeModel('openrouter/anthropic/claude-sonnet', { adapterType: 'opencode_local' }), false)
  assert.equal(isFreeModel('claude-sonnet', { adapterType: 'claude_local' }), false)
  assert.equal(isFreeModel('gemini-flash', { adapterType: 'acp_local', more: ['gemini-flash'] }), true, 'a yard names its own free models')
  const s = studio({ runs: { budgets: { job: 100, track: 0, bot: 0 } } })
  const keyed = createJob(s.store, COMPANY, { title: 'Paid on OpenCode', projectId: 'p', assigneeAgentId: 'keyed' }, {})
  s.store.put('runs', { id: 'k1', companyId: COMPANY, agentId: 'keyed', issueId: keyed.id, status: 'succeeded', startedAt: new Date().toISOString(), usageJson: { model: 'openrouter/anthropic/claude-sonnet', inputTokens: 500, outputTokens: 0 } })
  const free = createJob(s.store, COMPANY, { title: 'Free', projectId: 'p', assigneeAgentId: 'free' }, {})
  s.store.put('runs', { id: 'f1', companyId: COMPANY, agentId: 'free', issueId: free.id, status: 'succeeded', startedAt: new Date().toISOString(), usageJson: { model: 'openrouter/qwen3-coder:free', inputTokens: 999_999, outputTokens: 0 } })
  const settings = { budgets: { job: 100, track: 0, bot: 0 } }
  const agent = (id) => s.store.object('SELECT raw FROM agents WHERE id = ?', id)
  assert.equal(budgetHold(s.store, agent('keyed'), keyed, { dataDir: s.dataDir, settings, pace: 'run' }).kind, 'job')
  assert.equal(budgetHold(s.store, agent('free'), free, { dataDir: s.dataDir, settings, pace: 'run' }), null)
  // A paid bot's job whose runs were on a free model (a free fallback) has spent nothing.
  const fell = createJob(s.store, COMPANY, { title: 'Fell back', projectId: 'p', assigneeAgentId: 'paid' }, {})
  s.store.put('runs', { id: 'p1', companyId: COMPANY, agentId: 'paid', issueId: fell.id, status: 'succeeded', startedAt: new Date().toISOString(), usageJson: { model: 'opencode/glm-free', inputTokens: 5000, outputTokens: 0 } })
  forgetLooks()
  assert.equal(budgetHold(s.store, agent('paid'), fell, { dataDir: s.dataDir, settings, pace: 'run' }), null)
})
