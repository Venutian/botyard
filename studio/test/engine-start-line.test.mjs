/**
 * The line of waiting runs (server/engine/start-line.mjs): why each waiting job waits, its place and what is ahead
 * of it, read without changing anything, and in the same order the engine's tick starts runs in.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { tick, WAIT_LIFTS_MS } from '../server/engine/runner.mjs'
import { lineWords, standing, startLine, waitedWords } from '../server/engine/start-line.mjs'
import { stoppedFile } from '../server/engine/pace.mjs'
import { heldFile, noteMemoryHold } from '../server/engine/memory.mjs'
import { createJob, openChat, patchJob, setPaused, wake } from '../server/engine/write.mjs'
import { startEngine } from '../server/engine/main.mjs'

const COMPANY = 'co-1'
const MIN = 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A yard with one project in a real git repository and bots whose "tool" is a shell script. */
function yard({ script = 'echo \'{"type":"result","subtype":"success","usage":{}}\'', limit = 1, runs = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-line-'))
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
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p-game', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  const bot = (id, name, room = limit) => store.put('agents', {
    id, companyId: COMPANY, name, title: 'Builds', status: 'idle', adapterType: 'claude_local',
    adapterConfig: { command: tool, model: 'test-model', timeoutSec: 30, graceSec: 1 }, runtimeConfig: { heartbeat: { maxConcurrentRuns: room } },
  })
  bot('bot-builder', 'Builder')
  bot('bot-checker', 'Checker')
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false }, ...runs }))
  return { dir, store, dataDir, bot, opts: (now = Date.now()) => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now }) }
}

/** A job for a bot, asked for `minutes` ago. */
function job(y, title, { bot = 'bot-builder', priority = 'medium', minutes = 0, now }) {
  const made = createJob(y.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: bot, priority }, { now: now - minutes * MIN })
  return made
}
/** A run that is going on a job, as the tick would have left it. */
function going(y, title, { bot = 'bot-builder', now }) {
  const on = createJob(y.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: bot }, { now: now - 20 * MIN })
  const asked = y.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").find((w) => w.payload?.issueId === on.id)
  y.store.put('wakes', { ...asked, status: 'claimed', runId: `run-${on.id}` })
  y.store.put('runs', { id: `run-${on.id}`, companyId: COMPANY, agentId: bot, issueId: on.id, status: 'running', startedAt: new Date(now - 14 * MIN).toISOString(), createdAt: new Date(now - 14 * MIN).toISOString() })
  return on
}
const byTitle = (line) => Object.fromEntries(line.waiting.map((w) => [w.title, w]))

test('a waiting job says why it waits, its place in line for its bot, and what is ahead of it and why', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const y = yard()
  const busy = going(y, 'Busy', { now })
  job(y, 'Medium, asked first', { minutes: 10, now })
  job(y, 'Low, waited long', { priority: 'low', minutes: 70, now })
  job(y, 'Critical, asked last', { priority: 'critical', minutes: 1, now })
  const before = y.store.count('activity')
  const line = startLine(y.store, { dataDir: y.dataDir, now })
  assert.equal(y.store.count('activity'), before, 'asking writes nothing')
  assert.deepEqual(line.waiting.map((w) => w.title), ['Critical, asked last', 'Low, waited long', 'Medium, asked first'], 'critical first; the low one has waited two half hours and counts as high')
  assert.deepEqual(line.waiting.map((w) => [w.state, w.place, w.of]), [['bot', 1, 3], ['bot', 2, 3], ['bot', 3, 3]])
  assert.deepEqual(line.counts, { next: 0, bot: 3, crew: 0, pace: 0, held: 0, after: 0 })
  const w = byTitle(line)
  const low = w['Low, waited long']
  assert.deepEqual([low.priority, low.countsAs, low.lifted], ['low', 'high', 2])
  assert.equal(low.nextLiftInMs, 20 * MIN, 'one more step up in twenty minutes')
  assert.equal(w['Critical, asked last'].nextLiftInMs, null, 'critical is as high as it gets')
  assert.match(low.why, /Builder runs one job at a time and is on LH-1\b/)
  assert.deepEqual(low.busy.map((b) => [b.jobId, b.ref, b.title]), [[busy.id, 'LH-1', 'Busy']])
  assert.deepEqual(low.ahead.map((a) => [a.title, a.why]), [['Critical, asked last', 'Critical priority']])
  const medium = w['Medium, asked first']
  assert.deepEqual(medium.ahead.map((a) => a.why), ['Critical priority', 'Low, counts as high after waiting 1 h 10 min'])
  // The same in a sentence, for the job's page and the phone.
  assert.deepEqual(lineWords(w['Critical, asked last']), { head: 'Next for Builder', why: 'Builder runs one job at a time and is on LH-1.', note: 'Next for Builder, who is on LH-1', rank: 'It has waited 1 min.' })
  assert.equal(low.rankNote, 'It has waited 1 h 10 min, so it counts as high.')
  assert.match(medium.rankNote, /^It has waited \d+ min\. In \d+ min it counts one step higher\.$/)
  // Every entry carries its own words, so the page, the phone and the MCP server never word a place again.
  assert.deepEqual([medium.head, medium.note], ['3rd in line for Builder', '3rd in line for Builder, who is on LH-1'])
  assert.equal(lineWords(medium).head, '3rd in line for Builder')
  assert.deepEqual(lineWords(null), { head: 'Not in line', why: 'No run is asked for on this job.', note: 'No run is asked for', rank: '' })
})

test('with room on the bot the first starts now and the rest read second and third; equals keep the order asked', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const y = yard()
  job(y, 'First asked', { minutes: 9, now })
  job(y, 'Second asked', { minutes: 6, now })
  job(y, 'Third asked', { minutes: 3, now })
  job(y, 'Other bot', { bot: 'bot-checker', minutes: 1, now })
  const w = byTitle(startLine(y.store, { dataDir: y.dataDir, now }))
  assert.equal(w['First asked'].state, 'next')
  assert.equal(lineWords(w['First asked']).head, 'Starts now')
  assert.equal(w['Other bot'].state, 'next', 'another bot has its own room')
  assert.deepEqual([w['Second asked'].state, w['Second asked'].place, w['Third asked'].place], ['bot', 1, 2])
  assert.deepEqual(w['Third asked'].ahead.map((a) => [a.title, a.why]), [['First asked', 'Starts now. Same priority, asked for earlier'], ['Second asked', 'Same priority, asked for earlier']])
  assert.equal(w['Second asked'].why, 'Builder runs one job at a time, and 1 starts before it.')
})

test('a job held for a reason of its own says the reason and has no place: paused bot, another job, Stop, the crew limit', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ runs: { maxRuns: 2 } })
  going(y, 'Busy', { now })
  const first = job(y, 'Waits for the paused bot', { bot: 'bot-checker', minutes: 5, now })
  setPaused(y.store, 'bot-checker', true, { now })
  const base = job(y, 'Base work', { minutes: 4, now })
  const after = job(y, 'After the base work', { minutes: 3, now })
  patchJob(y.store, after.id, { blockedByIssueIds: [base.id] }, { now })
  const chat = openChat(y.store, COMPANY, 'bot-builder', { now })
  wake(y.store, 'bot-builder', { issueId: chat.id, source: 'on_demand', reason: 'issue_commented' }, { now })
  let w = byTitle(startLine(y.store, { dataDir: y.dataDir, now }))
  assert.deepEqual([w['Waits for the paused bot'].state, w['Waits for the paused bot'].why, w['Waits for the paused bot'].place], ['held', 'The bot is paused.', null])
  assert.equal(w['After the base work'].state, 'held')
  assert.deepEqual(w['After the base work'].waitsOn.map((b) => [b.id, b.ref, b.title]), [[base.id, 'LH-3', 'Base work']])
  assert.deepEqual([w['After the base work'].head, w['After the base work'].why, w['After the base work'].note], ['Waits', 'It waits on LH-3 to finish.', 'It waits on LH-3 to finish'])
  // The owner's chat with a bot is never held by the bot's own work: it is first, and starts now.
  const line = startLine(y.store, { dataDir: y.dataDir, now })
  assert.equal(line.waiting[0].chat, true)
  assert.equal(line.waiting[0].state, 'next')
  assert.equal(w['Base work'].state, 'bot', 'the bot is on another job')
  void first
  // A second bot with room, and the whole crew's limit of two: one going and the chat starting leave no room.
  setPaused(y.store, 'bot-checker', false, { now })
  w = byTitle(startLine(y.store, { dataDir: y.dataDir, now }))
  assert.equal(w['Waits for the paused bot'].state, 'crew')
  assert.match(w['Waits for the paused bot'].why, /^The whole crew runs 2 at a time, and 2 are going\.$/)
  assert.equal(lineWords(w['Waits for the paused bot']).head, 'Next when a run ends')
  // Stop: nothing new starts but the owner's chat.
  fs.writeFileSync(stoppedFile(y.dataDir), 'now')
  const stopped = startLine(y.store, { dataDir: y.dataDir, now })
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.waiting[0].state, 'next', 'the chat still starts')
  assert.equal(byTitle(stopped)['Waits for the paused bot'].state, 'pace')
  assert.equal(lineWords(byTitle(stopped)['Waits for the paused bot']).head, 'Kept by Stop')
})

test('a run asked for while one is going on the same job follows it: it is not a job waiting to start', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ limit: 2 })
  const busy = going(y, 'Busy', { now })
  wake(y.store, 'bot-builder', { issueId: busy.id, source: 'on_demand', reason: 'issue_commented' }, { now })
  job(y, 'Has room', { minutes: 3, now })
  const line = startLine(y.store, { dataDir: y.dataDir, now })
  const w = byTitle(line)
  assert.deepEqual([w.Busy.state, w.Busy.head, w.Busy.why, w.Busy.place, w.Busy.rankNote], ['after', 'After this run', 'A run is going on this job; this one starts when it ends.', null, ''])
  assert.deepEqual([w['Has room'].state, w['Has room'].head], ['next', 'Starts now'], 'and it takes no place from the job behind it')
  assert.deepEqual(line.counts, { next: 1, bot: 0, crew: 0, pace: 0, held: 0, after: 1 })
})

test('a wake that will never start is not in the line', () => {
  const now = Date.parse('2026-12-11T12:00:00Z')
  const y = yard()
  const closed = job(y, 'Closed since', { minutes: 2, now })
  patchJob(y.store, closed.id, { status: 'done' }, { now })
  job(y, 'Open', { minutes: 1, now })
  const line = startLine(y.store, { dataDir: y.dataDir, now })
  assert.deepEqual(line.waiting.map((w) => w.title), ['Open'])
  assert.equal(line.leaving, 1)
})

test('standing and waited time in words', () => {
  assert.deepEqual(standing('medium', 0), { priority: 'medium', lifted: 0, countsAs: 'medium', nextLiftInMs: WAIT_LIFTS_MS })
  assert.deepEqual(standing('low', 4 * WAIT_LIFTS_MS + MIN), { priority: 'low', lifted: 3, countsAs: 'critical', nextLiftInMs: null })
  assert.equal(standing('nonsense', 0).priority, 'medium', 'no priority counts as medium')
  assert.deepEqual([0, 5 * MIN, 60 * MIN, 135 * MIN, 3 * 1440 * MIN].map(waitedWords), ['under a minute', '5 min', '1 h', '2 h 15 min', '3 d'])
})

test('the line is in the order the tick starts runs in, and reading it changes nothing', async () => {
  const y = yard({ script: 'sleep 1; echo \'{"type":"result","subtype":"success","usage":{}}\'' })
  createJob(y.store, COMPANY, { title: 'Busy', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(y.store, y.opts())).started.length, 1)
  const t = Date.now()
  createJob(y.store, COMPANY, { title: 'Medium, first asked', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'medium' }, { now: t - 3000 })
  createJob(y.store, COMPANY, { title: 'Low', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'low' }, { now: t - 2000 })
  createJob(y.store, COMPANY, { title: 'High', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'high' }, { now: t - 1500 })
  createJob(y.store, COMPANY, { title: 'Critical, last asked', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'critical' }, { now: t - 1000 })
  const counts = () => ['activity', 'jobs', 'wakes', 'runs', 'cards'].map((table) => y.store.count(table))
  const before = counts()
  const said = startLine(y.store, { dataDir: y.dataDir }).waiting.map((w) => w.title)
  assert.deepEqual(counts(), before, 'no row was written by asking')
  assert.deepEqual(said, ['Critical, last asked', 'High', 'Medium, first asked', 'Low'])
  const end = Date.now() + 40_000
  while (y.store.rows('SELECT id FROM runs').length < 5 || y.store.rows("SELECT id FROM runs WHERE status = 'running'").length) {
    await tick(y.store, y.opts())
    if (Date.now() > end) throw new Error('the runs did not end in time')
    await sleep(80)
  }
  const started = y.store.objects('SELECT raw FROM runs ORDER BY created_at').map((run) => y.store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId).title)
  assert.deepEqual(started.slice(1), said, 'the tick started them in the order the line said')
})

test('the engine answers the line at its own address', async () => {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'start-line-http-')), 'data')
  const engine = await startEngine({ dataDir, runs: false, log: () => {} })
  try {
    const ok = async (method, url, body) => { const out = await engine.handle({ method, url, body }); assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`); return out.body }
    const id = (await ok('GET', '/api/companies'))[0].id
    const bot = await ok('POST', `/api/companies/${id}/agents`, { name: 'Bo The Builder', adapterType: 'claude_local' })
    const made = await ok('POST', `/api/companies/${id}/issues`, { title: 'Paint the door', assigneeAgentId: bot.id, priority: 'high' })
    const line = await ok('GET', `/api/companies/${id}/start-line`)
    assert.equal(line.liftsEveryMs, WAIT_LIFTS_MS)
    assert.deepEqual(line.waiting.map((w) => [w.jobId, w.title, w.bot, w.priority, w.state]), [[made.id, 'Paint the door', 'Bo The Builder', 'high', 'next']])
    assert.equal(line.waiting[0].ref, made.displayIdentifier, 'the code the owner sees')
  } finally { await engine.stop() }
})

test('while the computer is short of memory no new run starts but the owner\'s chat, and the line says why', async () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const y = yard()
  job(y, 'Waits for memory', { minutes: 5, now })
  const chat = openChat(y.store, COMPANY, 'bot-checker', { now })
  wake(y.store, 'bot-checker', { issueId: chat.id, source: 'on_demand', reason: 'issue_commented' }, { now })
  const why = '1.2 GB of 31.3 GB memory available, under the 2.5 GB a new run needs left over'
  const report = await tick(y.store, { ...y.opts(now), memory: why })
  assert.equal(report.memoryWaiting, 1, 'the job waits')
  assert.equal(report.started.length, 1, 'the chat starts')
  assert.equal(y.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length, 1, 'the held wake stays queued: no run row, nothing failed')
  // The engine notes the hold where the pages read it, and the line gives the reason.
  noteMemoryHold(y.dataDir, { why, waiting: 1 }, now)
  const w = byTitle(startLine(y.store, { dataDir: y.dataDir, now }))
  assert.equal(w['Waits for memory'].state, 'held')
  assert.equal(w['Waits for memory'].why, `This computer is short of memory (${why}). It starts by itself when there is room.`)
  // Room again: the note is cleared and the wake starts on the next turn.
  noteMemoryHold(y.dataDir, { why: '' }, now + 60_000)
  assert.equal(JSON.parse(fs.readFileSync(heldFile(y.dataDir), 'utf8')).since, '')
  const next = await tick(y.store, { ...y.opts(now + 60_000), memory: '' })
  assert.equal(next.started.length, 1)
  assert.equal(next.memoryWaiting, undefined)
})
