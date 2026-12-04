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
  assert.ok(after.started.length + (after.waiting || 0) >= 0)
  assert.equal(store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length <= 2, true)
})

test('the Stop marker exists only while the pace is at Stop', async () => {
  const { markPace, stoppedFile } = await import('../server/engine/pace.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-pace-'))
  markPace(dir, true)
  assert.ok(fs.existsSync(stoppedFile(dir)))
  markPace(dir, false)
  assert.ok(!fs.existsSync(stoppedFile(dir)))
})
