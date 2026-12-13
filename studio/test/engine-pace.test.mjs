import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { createJob } from '../server/engine/write.mjs'
import { tick } from '../server/engine/runner.mjs'
import { paceReader } from '../server/engine/pace.mjs'

const NOW = Date.parse('2026-12-02T15:00:00Z')

test('at Stop no new run starts; the wake waits and starts once the pace moves on', async () => {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  createJob(store, 'co', { title: 'Build', assigneeAgentId: 'b1' }, { now: NOW, actor: { user: 'local-board' } })
  const held = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW, stopped: true })
  assert.deepEqual(held.started, [])
  assert.equal(held.paced, 1)
  assert.equal(store.object("SELECT raw FROM wakes WHERE agent_id = 'b1'").status, 'queued')
  const after = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW + 60_000 })
  assert.equal(after.started.length, 1)
})

test('the pace is read at most every 30 s, only a configured Stop holds, and a failed read keeps the last answer', async () => {
  const answers = [{ configured: true, now: 'stop' }, new Error('tool down'), { configured: true, now: 'run' }]
  let reads = 0
  const read = async () => { const a = answers[reads++]; if (a instanceof Error) throw a; return a }
  const stopped = paceReader({ read })
  assert.equal(await stopped(0), true)
  assert.equal(await stopped(10_000), true)
  assert.equal(reads, 1)
  assert.equal(await stopped(30_000), true, 'a failed read keeps Stop')
  assert.equal(await stopped(60_000), false)
  assert.equal(await paceReader({ read: async () => ({ configured: false }) })(0), false)
})

test('at Stop a comment wake, a resume wake and a track step start nothing; the owner\'s chat still starts; lifting starts the step', async () => {
  const { addComment } = await import('../server/engine/write.mjs')
  const { saveTrack, startRequest, tickTracks } = await import('../server/engine/tracks.mjs')
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  const actor = { user: 'local-board' }
  const job = createJob(store, 'co', { title: 'Build', assigneeAgentId: 'b1' }, { now: NOW, actor })
  // The first wake is for the job being made; a comment and a resume add wakes of their own.
  addComment(store, job.id, { body: 'Please carry on' }, { now: NOW, actor })
  store.put('wakes', { id: 'resume-1', companyId: 'co', agentId: 'b1', status: 'queued', reason: 'resume', requestedAt: new Date(NOW).toISOString(), payload: { issueId: job.id } })
  const held = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW, stopped: true })
  assert.deepEqual(held.started, [])
  assert.equal(held.paced, 2, 'the job wake and the resume were kept, not started')
  assert.equal(store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length, 2, 'nothing was lost')
  // The owner's chat with the bot still starts at Stop.
  const chat = createJob(store, 'co', { title: 'Chat', assigneeAgentId: 'b1' }, { now: NOW, actor })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', chat.id), conversationAgentId: 'b1' })
  const talked = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW + 1000, stopped: true })
  assert.equal(talked.started.length, 1)
  // A track step does not start at Stop and is still waiting after.
  saveTrack(store, 'co', { key: 't', inputs: [], steps: [{ id: 's', kind: 'script', command: '/bin/true', needs: [], leaves: [] }, { id: 'rule', kind: 'bot', bot: 'Builder', ruling: true, leaves: ['verdict'] }], lines: [{ from: 's', to: 'rule', on: 'fail' }, { from: 'rule', to: 's', on: 'fail', rounds: 1, then: 'rule' }] }, { now: NOW, actor })
  let keepers = 0
  const io = { startKeeper: () => { keepers++; return 1 }, alive: () => false }
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: dataDir, isPrimary: true })
  startRequest(store, 'co', { track: 't', title: 'x', projectId: 'p1', inputs: {} }, { now: NOW, actor })
  await tickTracks(store, { dataDir, io, now: NOW + 1000, stopped: true })
  assert.equal(keepers, 0)
  await tickTracks(store, { dataDir, io, now: NOW + 2000 })
  assert.equal(keepers, 1)
})

test('the Stop marker exists only while the pace is at Stop', async () => {
  const { markPace, stoppedFile } = await import('../server/engine/pace.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  markPace(dir, true)
  assert.ok(fs.existsSync(stoppedFile(dir)))
  markPace(dir, false)
  assert.ok(!fs.existsSync(stoppedFile(dir)))
})

test('with Stop lifted the same wakes start: a job wake, a comment, a resume and a free-fill wake', async () => {
  const { addComment } = await import('../server/engine/write.mjs')
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  const actor = { user: 'local-board' }
  const jobs = []
  for (const id of ['b1', 'b2', 'b3']) {
    store.put('agents', { id, companyId: 'co', name: id, status: 'idle', adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
    jobs.push(createJob(store, 'co', { title: `Build ${id}`, assigneeAgentId: id }, { now: NOW, actor }))
  }
  addComment(store, jobs[0].id, { body: 'Please carry on' }, { now: NOW, actor })
  store.put('wakes', { id: 'resume-1', companyId: 'co', agentId: 'b2', status: 'queued', reason: 'resume', requestedAt: new Date(NOW).toISOString(), payload: { issueId: jobs[1].id } })
  store.put('wakes', { id: 'fill-1', companyId: 'co', agentId: 'b3', status: 'queued', source: 'automation', reason: 'free_fill', requestedAt: new Date(NOW).toISOString(), payload: { issueId: jobs[2].id } })
  const io = { startKeeper: () => 4242, alive: () => true, git: async () => '' }
  const held = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', io, now: NOW, stopped: true })
  assert.deepEqual(held.started, [])
  const queued = store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length
  assert.ok(held.paced >= 3 && queued >= 3, `kept at Stop: ${held.paced} paced, ${queued} queued`)
  assert.equal(store.objects("SELECT raw FROM jobs WHERE status IN ('blocked', 'cancelled')").length, 0, 'Stop blocks or cancels nothing')
  const lifted = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', io, now: NOW + 1000 })
  assert.deepEqual(lifted.started.map((r) => r.agentId).sort(), ['b1', 'b2', 'b3'])
})

test('at Stop the processes of a running run are paused (SIGSTOP), the owner\'s chat is not; lifting continues them', async () => {
  const { spawn } = await import('node:child_process')
  const { holdRuns, heldFile, heldMs, heldState } = await import('../server/engine/hold-runs.mjs')
  const { quietRuns } = await import('../server/engine/watch.mjs')
  const stateOf = (pid) => fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(')').pop().trim()[0]
  // A signal is delivered when the target next runs: on a loaded computer the state reads 'R' for a moment after SIGSTOP was sent.
  const settled = async (pid) => { for (let n = 0; n < 100 && stateOf(pid) !== 'T'; n++) await new Promise((r) => setTimeout(r, 20)); return stateOf(pid) }
  const resumed = async (pid) => { for (let n = 0; n < 100 && stateOf(pid) === 'T'; n++) await new Promise((r) => setTimeout(r, 20)); return stateOf(pid) }
  const kidsOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number) } catch { return [] } }
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  const actor = { user: 'local-board' }
  const work = createJob(store, 'co', { title: 'Build', assigneeAgentId: 'b1' }, { now: NOW, actor })
  const chat = createJob(store, 'co', { title: 'Chat', assigneeAgentId: 'b1' }, { now: NOW, actor })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', chat.id), conversationAgentId: 'b1' })
  // Two "runs": a tool with a child of its own (a test run under a free session), and the owner's chat.
  const tools = [spawn('sh', ['-c', 'sleep 60 & wait'], { stdio: 'ignore' }), spawn('sleep', ['60'], { stdio: 'ignore' })]
  try {
    for (const [n, [tool, job]] of [[tools[0], work], [tools[1], chat]].entries()) {
      const id = `run-${n}`
      fs.mkdirSync(path.join(dataDir, 'runs', id), { recursive: true })
      fs.writeFileSync(path.join(dataDir, 'runs', id, 'pid.json'), JSON.stringify({ keeper: process.pid, tool: tool.pid }))
      store.put('runs', { id, companyId: 'co', agentId: 'b1', issueId: job.id, status: 'running', startedAt: new Date(NOW).toISOString() })
    }
    for (let n = 0; n < 50 && !kidsOf(tools[0].pid).length; n++) await new Promise((r) => setTimeout(r, 20))
    const grandchild = kidsOf(tools[0].pid)[0]
    assert.ok(grandchild, 'the tool started its child')
    const t0 = Date.now()
    const held = holdRuns(store, { dataDir, stopped: true, kept: 3, now: t0 })
    assert.equal(held.runs, 1)
    assert.equal(held.paused, 2)
    assert.equal(await settled(tools[0].pid), 'T')
    assert.equal(await settled(grandchild), 'T')
    assert.notEqual(stateOf(tools[1].pid), 'T', 'the owner\'s chat goes on')
    // Again on the next turn: nothing more to pause, and the count stays.
    assert.equal(holdRuns(store, { dataDir, stopped: true, kept: 3, now: t0 + 5000 }).paused, 0)
    const shown = JSON.parse(fs.readFileSync(heldFile(dataDir), 'utf8'))
    assert.deepEqual([shown.runs, shown.processes, shown.kept], [1, 2, 3])
    assert.ok(shown.heldMB >= 0)
    // A held run is neither timed out nor stopped as quiet.
    assert.equal(heldState(path.join(dataDir, 'runs', 'run-0')).held, true)
    assert.deepEqual(quietRuns(store, { dataDir, settings: { quietMinutes: 1 }, now: t0 + 3_600_000 }).map((q) => q.run.id).filter((id) => id === 'run-0'), [])
    const lifted = holdRuns(store, { dataDir, stopped: false, now: t0 + 120_000 })
    assert.equal(lifted.resumed, 2)
    assert.notEqual(await resumed(tools[0].pid), 'T')
    assert.notEqual(await resumed(grandchild), 'T')
    assert.equal(heldState(path.join(dataDir, 'runs', 'run-0')).held, false)
    assert.equal(heldMs(path.join(dataDir, 'runs', 'run-0'), t0 + 999_999), 120_000, 'the held time is added to the run\'s limit')
    assert.equal(JSON.parse(fs.readFileSync(heldFile(dataDir), 'utf8')).runs, 0)
    process.kill(grandchild, 'SIGKILL')
  } finally {
    for (const t of tools) { try { process.kill(t.pid, 'SIGKILL') } catch { /* gone */ } }
  }
})

test('a pid left in an old file is never paused: only the keeper\'s own child is a run\'s tool', async () => {
  const { holdRuns } = await import('../server/engine/hold-runs.mjs')
  const store = openStore(':memory:')
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  fs.mkdirSync(path.join(dataDir, 'runs', 'r'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'runs', 'r', 'pid.json'), JSON.stringify({ keeper: 999999, tool: 1 }))
  store.put('runs', { id: 'r', companyId: 'co', agentId: 'b1', issueId: 'j', status: 'running', startedAt: new Date(NOW).toISOString() })
  const signals = []
  const io = { list: () => [{ pid: 1, ppid: 0, state: 'S', start: 1, rssMB: 1 }], scope: () => [], signal: (pid, sig) => signals.push([pid, sig]) }
  assert.equal(holdRuns(store, { dataDir, stopped: true, io }).paused, 0)
  assert.deepEqual(signals, [])
})
