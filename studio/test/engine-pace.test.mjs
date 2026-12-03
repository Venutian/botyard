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
