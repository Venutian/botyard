/**
 * The record: one list of what happened and what started it, with the owner's own doings left out on request, a
 * run's start written with what woke it, and lines from outside taken only for what a script may truthfully say.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { noteRunStart, startedBy, wordsFor } from '../server/engine/record.mjs'

async function yard() {
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'record-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body) => engine.handle({ method, url, body })
  const id = (await call('GET', '/api/companies')).body[0].id
  return { engine, call, id }
}

test('what started a row is read from who is written on it', () => {
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'local-board' }), 'owner')
  assert.equal(startedBy({ actor_type: 'agent', actor_id: 'b1' }), 'bot')
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'script:alive' }), 'script')
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'helper:backup' }), 'helper')
  assert.equal(startedBy({ actor_type: 'system', actor_id: 'engine' }), 'engine')
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'engine:runs' }), 'engine')
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'health-check' }), 'script', 'a caller that is not the owner is never counted as the owner')
  assert.equal(wordsFor('issue.created'), 'opened a job')
  assert.equal(wordsFor('something.new_here'), 'something new here')
})

test('the record lists what happened newest first, and can leave out what the owner did', async () => {
  const s = await yard()
  const job = (await s.call('POST', `/api/companies/${s.id}/issues`, { title: 'Paint the fence' })).body
  const added = await s.call('POST', `/api/companies/${s.id}/record`, { action: 'mend', what: 'Closed a job nobody had touched for three hours', by: 'alive', job: job.identifier })
  assert.equal(added.status, 201)
  assert.equal(added.body.by, 'script')
  const all = (await s.call('GET', `/api/companies/${s.id}/record`)).body
  assert.deepEqual(all.rows.map((r) => [r.by, r.who, r.what, r.job]), [['script', 'alive', 'Closed a job nobody had touched for three hours', job.identifier], ['owner', 'you', 'opened a job', job.identifier]])
  assert.equal(all.rows[1].title, 'Paint the fence')
  assert.equal(all.counts.owner, 1)
  assert.equal(all.counts.script, 1)
  const unwatched = (await s.call('GET', `/api/companies/${s.id}/record?unwatched=1`)).body
  assert.deepEqual(unwatched.rows.map((r) => r.by), ['script'])
  assert.equal(unwatched.counts.owner, 1, 'the counts are of everything, whatever is shown')
  assert.deepEqual((await s.call('GET', `/api/companies/${s.id}/record?by=owner&limit=1`)).body.rows.map((r) => r.what), ['opened a job'])
  await s.engine.stop()
})

test('a line from outside cannot say a card was answered or a job changed, and needs its words', async () => {
  const s = await yard()
  for (const body of [{ action: 'issue.interaction_accepted', what: 'x' }, { action: 'heartbeat.succeeded', what: 'x' }, { action: 'mend', what: '  ' }, { what: 'no action' }]) {
    assert.equal((await s.call('POST', `/api/companies/${s.id}/record`, body)).status, 400, JSON.stringify(body))
  }
  const off = (await s.call('POST', `/api/companies/${s.id}/record`, { action: 'helper.switched_off', what: 'backup failed ten times in a row', by: 'backup' })).body
  assert.equal(off.by, 'helper')
  assert.equal((await s.call('GET', `/api/companies/${s.id}/record`)).body.rows.length, 1)
  await s.engine.stop()
})

test('a run\'s start says what woke it: a bot\'s ask is the bot\'s, the engine\'s own retry is the engine\'s, the owner\'s is the owner\'s', async () => {
  const s = await yard()
  const store = s.engine.store
  const bot = (await s.call('POST', `/api/companies/${s.id}/agents`, { name: 'Bob', adapterType: 'claude_local' })).body
  const at = Date.now() - 60_000
  noteRunStart(store, { id: 'r1', agentId: bot.id, issueId: 'j' }, { source: 'on_demand', reason: 'issue_commented', requestedByActorType: 'user', requestedByActorId: 'local-board' }, at)
  noteRunStart(store, { id: 'r2', agentId: bot.id, issueId: 'j' }, { source: 'automation', reason: 'retry_failed_run' }, at + 1000)
  noteRunStart(store, { id: 'r3', agentId: bot.id, issueId: 'j' }, { source: 'automation', reason: 'handoff', requestedByActorType: 'agent', requestedByActorId: bot.id }, at + 2000)
  noteRunStart(store, { id: 'r4', agentId: bot.id, issueId: 'j' }, { source: 'automation', reason: 'slot', requestedByActorType: 'user', requestedByActorId: 'script:slot-fill' }, at + 3000)
  const rows = (await s.engine.handle({ method: 'GET', url: `/api/companies/${s.id}/record` })).body.rows.filter((r) => r.action === 'run.started')
  assert.deepEqual(rows.map((r) => [r.runId, r.by, r.who]), [['r4', 'script', 'slot-fill'], ['r3', 'bot', 'Bob'], ['r2', 'engine', 'Botyard'], ['r1', 'owner', 'you']])
  assert.equal(rows[2].what, 'started a run (Bob) after retry failed run')
  await s.engine.stop()
})
