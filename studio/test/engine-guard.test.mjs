/**
 * The runaway guard (guard.mjs): one script or bot opens at most 20 jobs and starts at most 30 runs an hour;
 * past that the job is refused or the run held, and the owner gets one card a day per creator.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { createJob } from '../server/engine/write.mjs'
import { tick } from '../server/engine/runner.mjs'
import { GUARD, creatorOf } from '../server/engine/guard.mjs'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const MIN = 60_000
const SIGN = (name) => `Look at the bot's question.\n\n<!-- crew-script: ${name} -->`

function yard() {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
  return store
}
const guardCards = (store) => store.objects("SELECT raw FROM cards WHERE status = 'pending'").filter((c) => /^Runaway guard/.test(c.title))

test('a creator is a bot, a signed script or a keyed script; the owner and the engine are not capped', () => {
  assert.equal(creatorOf({ agent: 'b1' }), 'bot:b1')
  assert.equal(creatorOf({ user: 'local-board', description: SIGN('Waiting scan') }), 'script:Waiting scan')
  assert.equal(creatorOf({ user: 'script:crew-check' }), 'script:crew-check')
  assert.equal(creatorOf({ user: 'local-board' }), '')
  assert.equal(creatorOf({ user: 'engine:guard' }), '')
})

test('25 jobs from one script in an hour: 20 are made, 5 refused, and the owner gets one card', () => {
  const store = yard()
  let made = 0
  let refused = 0
  for (let i = 0; i < 25; i++) {
    try {
      createJob(store, 'co', { title: `Answer a bot ${i}`, description: SIGN('Waiting scan') }, { now: NOW + i * MIN, actor: { user: 'local-board' } })
      made += 1
    } catch (err) {
      assert.equal(err.status, 429)
      assert.match(err.message, /^Runaway guard: Waiting scan opened 20 jobs in the last hour; the limit is 20\./)
      refused += 1
    }
  }
  assert.deepEqual([made, refused], [GUARD.jobsPerHour, 5])
  const cards = guardCards(store)
  assert.equal(cards.length, 1, 'one card a day, not one per refusal')
  assert.match(cards[0].summary, /Waiting scan opened 20 jobs/)
  // Another script and the owner are not held by it.
  createJob(store, 'co', { title: 'Other', description: SIGN('Crew check') }, { now: NOW + 30 * MIN, actor: { user: 'local-board' } })
  createJob(store, 'co', { title: 'Mine' }, { now: NOW + 30 * MIN, actor: { user: 'local-board' } })
  // An hour later the script has room again; a second trip the same day makes no second card.
  createJob(store, 'co', { title: 'Later', description: SIGN('Waiting scan') }, { now: NOW + 90 * MIN, actor: { user: 'local-board' } })
  for (let i = 0; i < 25; i++) try { createJob(store, 'co', { title: `Again ${i}`, description: SIGN('Waiting scan') }, { now: NOW + 91 * MIN, actor: { user: 'local-board' } }) } catch { /* refused */ }
  assert.equal(guardCards(store).length, 1)
})

test("a normal day is not blocked: scripts and bots opening a few jobs an hour, and the owner's bursts", () => {
  const store = yard()
  for (let h = 0; h < 24; h++) {
    for (let i = 0; i < 6; i++) createJob(store, 'co', { title: `Scan ${h}.${i}`, description: SIGN('Crew check') }, { now: NOW + h * 60 * MIN + i * 9 * MIN, actor: { user: 'local-board' } })
    for (let i = 0; i < 10; i++) createJob(store, 'co', { title: `Step ${h}.${i}` }, { now: NOW + h * 60 * MIN + i * 5 * MIN, actor: { agent: 'b1' } })
  }
  for (let i = 0; i < 40; i++) createJob(store, 'co', { title: `Owner ${i}` }, { now: NOW, actor: { user: 'local-board' } })
  assert.equal(guardCards(store).length, 0)
})

test('a bot that started 30 runs this hour waits; the wake is kept and the owner gets one card', async () => {
  const store = yard()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-guard-'))
  createJob(store, 'co', { title: 'Build', assigneeAgentId: 'b1' }, { now: NOW, actor: { user: 'local-board' } })
  for (let i = 0; i < GUARD.runsPerHour; i++) {
    const at = new Date(NOW - (i + 1) * MIN).toISOString()
    store.put('runs', { id: `r${i}`, companyId: 'co', agentId: 'b1', issueId: `old-${i}`, status: 'succeeded', startedAt: at, finishedAt: at, createdAt: at })
  }
  const report = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW })
  assert.deepEqual(report.started, [])
  assert.equal(store.object("SELECT raw FROM wakes WHERE agent_id = 'b1'").status, 'queued')
  await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW + MIN })
  const cards = guardCards(store)
  assert.equal(cards.length, 1)
  assert.match(cards[0].summary, /^Builder started 30 runs in the last hour; the limit is 30\./)
})
