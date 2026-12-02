/**
 * The week's scoreboard (lib/scoreboard.mjs), counted from a fixture store with the engine's own tables: what is
 * older than seven days is left out, the crew's and the owner's jobs are told apart, a card a rule answered
 * is a decision and not a card that reached the owner, and Claude and free models are counted from usage.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore as makeStore } from '../server/engine/store.mjs'
import { openStore } from '../server/lib/status-crew.mjs'
import { scoreboard, scoreboardBlock } from '../server/lib/scoreboard.mjs'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const ago = (days) => new Date(NOW - days * 24 * 3600e3).toISOString()

function fixture() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scoreboard-')), 'studio.db')
  makeStore(file).close()
  const db = new DatabaseSync(file)
  const job = db.prepare('insert into jobs (id, title, status, created_by_agent_id, created_by_user_id, created_at, completed_at) values (?,?,?,?,?,?,?)')
  job.run('j1', 'Build it', 'done', 'bot-a', null, ago(2), ago(1))
  job.run('j2', 'Ruling: keep it?', 'done', 'bot-a', null, ago(2), ago(1))
  job.run('j3', 'Nightly sweep', 'todo', null, 'script:sweep', ago(3), null)
  job.run('j4', 'Tracked step', 'in_progress', null, 'engine:tracks', ago(3), null)
  job.run('j5', 'Owner asked', 'done', null, 'local-board', ago(4), ago(3))
  job.run('j6', 'Last month', 'done', null, 'local-board', ago(30), ago(20))
  const card = db.prepare('insert into cards (id, job_id, kind, status, created_at) values (?,?,?,?,?)')
  card.run('c1', 'j1', 'ask_user_questions', 'answered', ago(1))
  card.run('c2', 'j1', 'ask_user_questions', 'answered', ago(1))
  card.run('c3', 'j1', 'request_confirmation', 'accepted', ago(10))
  const act = db.prepare('insert into activity (id, action, entity_type, entity_id, actor_type, actor_id, created_at, raw) values (?,?,?,?,?,?,?,?)')
  act.run('a1', 'issue.interaction_answered_by_rule', 'issue', 'j1', 'user', 'engine:rule', ago(1), JSON.stringify({ details: { cardId: 'c2' } }))
  act.run('a2', 'issue.interaction_applied_by_default', 'issue', 'j1', 'user', 'engine', ago(1), JSON.stringify({ details: {} }))
  const run = db.prepare('insert into runs (id, agent_id, status, created_at) values (?,?,?,?)')
  for (const [id, day] of [['r1', 1], ['r2', 1], ['r3', 2], ['r4', 9]]) run.run(id, 'bot-a', 'succeeded', ago(day))
  const use = db.prepare('insert into usage (id, run_id, provider, model, input_tokens, output_tokens, cost_cents, occurred_at) values (?,?,?,?,?,?,?,?)')
  use.run('u1', 'r1', 'anthropic', 'claude-sonnet', 1000, 500, '12.5', ago(1))
  use.run('u2', 'r1', 'anthropic', 'claude-sonnet', 200, 0, '0', ago(1))
  use.run('u3', 'r2', 'opencode', 'opencode/free-one', 9000, 900, '0', ago(1))
  use.run('u4', 'r3', 'opencode', 'nvidia/free-two', 10, 10, '0', ago(2))
  use.run('u5', 'r4', 'anthropic', 'claude-opus', 5000, 5000, '99', ago(9))
  db.close()
  return file
}

test('the scoreboard counts the last seven days from the store', async () => {
  const store = await openStore(fixture())
  try {
    const s = scoreboard(store.q, NOW)
    assert.deepEqual({ ...s, since: undefined }, {
      since: undefined, finished: 3, byCrew: 4, byOwner: 1, decidedAlone: 3, cardsToOwner: 1,
      runs: 3, claudeRuns: 1, claudeTokens: 1700, claudeCents: 12.5, freeShare: 67,
    })
    const tiles = Object.fromEntries(scoreboardBlock(s).items.map((t) => [t.label, [t.value, t.note || '']]))
    assert.deepEqual(tiles, {
      'Jobs finished': ['3', ''],
      'Started by the crew': ['4', '1 by you'],
      'Decided without asking': ['3', '1 card reached you'],
      Runs: ['3', '1 on Claude, 2k tokens, $0.13'],
      'On free models': ['67%', 'of runs with usage'],
    })
  } finally { store.close() }
})

test('an empty yard gets zeros, not an error', () => {
  const s = scoreboard(() => [], NOW)
  assert.equal(s.finished, 0)
  assert.equal(s.freeShare, null)
  assert.equal(scoreboardBlock(s).items.at(-1).value, 'none')
})
