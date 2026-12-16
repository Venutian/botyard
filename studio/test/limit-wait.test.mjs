/**
 * A bot whose paid AI is out of its limit, with no backup that has room, waits instead of starting a run that would be
 * refused (engine/limit-wait.mjs). The crew's fallback.py writes that on the bot; the engine holds its wakes, the job
 * says why, the map says "Out of its limit. Runs again at 14:00.", and once the time is past the run starts by itself.
 * A stand-in for the bot's tool and a store in memory: no AI tool, no key.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { tick } from '../server/engine/runner.mjs'
import { addComment, createJob, openChat } from '../server/engine/write.mjs'
import { limitWaitOf } from '../server/engine/limit-wait.mjs'
import * as read from '../server/engine/read.mjs'
import { botList, limitState } from '../server/lib/crew.mjs'

const COMPANY = 'co-1'

function studio() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-wait-'))
  const repo = path.join(dir, 'lighthouse')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'a lighthouse\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, '#!/bin/sh\necho \'{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s1","usage":{"input_tokens":1,"output_tokens":1},"total_cost_usd":0.01}\'\n')
  fs.chmodSync(tool, 0o755)
  const rules = path.join(dir, 'builder.md')
  fs.writeFileSync(rules, 'You are a builder.\n')
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 11 })
  store.put('projects', { id: 'p-lh', companyId: COMPANY, name: 'Lighthouse', primaryWorkspace: { cwd: repo } }, { position: 0 })
  store.put('agents', {
    id: 'bot-builder', companyId: COMPANY, name: 'Builder', title: 'Builds', status: 'idle', adapterType: 'claude_local',
    adapterConfig: { command: tool, model: 'test-model', timeoutSec: 30, graceSec: 1, instructionsFilePath: rules }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 2 } },
  })
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false } }))
  return { store, turn: (now) => tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now }) }
}

const outUntil = (store, until, kind = 'out') => {
  const bot = store.object('SELECT raw FROM agents WHERE id = ?', 'bot-builder')
  store.put('agents', { ...bot, metadata: { limitWait: { until: new Date(until).toISOString(), kind, ai: 'claude', why: 'Claude is out of its limit and no backup has room, so its runs wait' } } })
}

test('a bot out of its limit starts no run: the wake waits with the reason, the job says so, and it starts once the reset is past', async () => {
  const s = studio()
  const T = Date.now()
  outUntil(s.store, T + 3600_000)
  const job = createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-lh', assigneeAgentId: 'bot-builder' })
  let report = await s.turn(T)
  assert.deepEqual(report.started, [], 'no run is made that would be refused')
  assert.equal(report.limitHeld.length, 1)
  const [wake] = s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")
  assert.equal(wake.paceHold.for, 'limit')
  assert.equal(wake.paceHold.retryAt, new Date(T + 3600_000).toISOString())
  const held = read.job(s.store, job.id).paceHold
  assert.equal(held.for, 'limit')
  assert.match(held.why, /^Claude is out of its limit/)
  assert.equal(held.until, new Date(T + 3600_000).toISOString())
  report = await s.turn(T + 3600_000 + 1000)
  assert.equal(report.started.length, 1, 'past the reset the run starts by itself')
})

test('the owner\'s chat with a bot out of its limit is not held, like every other limit', async () => {
  const s = studio()
  const T = Date.now()
  outUntil(s.store, T + 3600_000)
  const chat = openChat(s.store, COMPANY, 'bot-builder', { now: T, actor: { user: 'owner' } })
  addComment(s.store, chat.id, { body: 'How far is the pier?' }, { now: T, actor: { user: 'owner' } })
  assert.equal(s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length, 1)
  const report = await s.turn(T)
  assert.equal(report.started.length, 1)
})

test('a limit wait that is over, or missing, holds nothing', () => {
  const T = Date.parse('2026-12-16T12:00:00Z')
  assert.equal(limitWaitOf({ metadata: { limitWait: { until: '2026-12-16T11:59:00Z', why: 'x' } } }, T), null)
  assert.equal(limitWaitOf({ metadata: null }, T), null)
  assert.equal(limitWaitOf({}, T), null)
  assert.equal(limitWaitOf({ metadata: { limitWait: { until: '2026-12-16T13:00:00Z', why: 'x', kind: 'wait' } } }, T).kind, 'wait')
})

test('the map says a bot is out of its limit and when it runs again, and why a moved bot runs on its backup', async () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  const until = new Date(now + 2 * 3600_000)
  const hhmm = until.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const out = { id: 'b1', name: 'Reviewer', status: 'idle', adapterType: 'claude_local', adapterConfig: {}, metadata: { limitWait: { until: until.toISOString(), kind: 'out', ai: 'claude', why: 'Claude is out of its limit' } } }
  assert.deepEqual(limitState(out, now), { status: 'paused', state: `Out of its limit. Runs again at ${hhmm}.`, resting: true, limit: true, restingWhy: 'Claude is out of its limit' })
  assert.match(limitState({ ...out, metadata: { limitWait: { ...out.metadata.limitWait, kind: 'wait' } } }, now).state, /^Waits for its limit to reset\. Runs again at /)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-map-'))
  fs.writeFileSync(path.join(dir, 'limit-moves.json'), JSON.stringify({ Lead: { on: 'gemini', from: 'claude', until: (now + 3 * 3600_000) / 1000 } }))
  const lead = { id: 'b2', name: 'Lead', status: 'idle', adapterType: 'gemini_local', adapterConfig: { model: 'gemini-3.8-flash-high' } }
  const json = (body) => new Response(JSON.stringify(body), { status: 200 })
  const fetcher = async (url) => {
    const p = new URL(url).pathname.replace('/api', '')
    if (p === '/companies') return json([{ id: 'co', status: 'active' }])
    if (p === '/companies/co/agents') return json([out, lead])
    return json([])
  }
  const list = await botList({ fetcher, folder: dir, now })
  const reviewer = list.bots.find((b) => b.name === 'Reviewer')
  assert.equal(reviewer.state, `Out of its limit. Runs again at ${hhmm}.`)
  assert.equal(reviewer.limit, true)
  assert.match(list.bots.find((b) => b.name === 'Lead').why, /^Claude was low on its limit, so it runs on Gemini until \d\d:\d\d$/)
})
