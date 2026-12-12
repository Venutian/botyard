/**
 * What a bot tried outside its lane is written down (server/engine/refusals.mjs): a call that is the owner's, and
 * a push, a commit or a change on GitHub that the run's guards refused. With the real guard and the real git.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { answer } from '../server/engine/api.mjs'
import { issueToken, tick } from '../server/engine/runner.mjs'
import { REFUSED, refusals, refusedIn } from '../server/engine/refusals.mjs'
import { record } from '../server/engine/record.mjs'
import { createJob } from '../server/engine/write.mjs'

const COMPANY = 'co-1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function yard(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusals-'))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'a game\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  git('remote', 'add', 'origin', 'https://example.invalid/x/y.git')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh\n${script}\n`)
  fs.chmodSync(tool, 0o755)
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p-game', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  const bot = (id, name, mayNot) => store.put('agents', {
    id, companyId: COMPANY, name, title: 'Builds', status: 'idle', adapterType: 'claude_local',
    adapterConfig: { command: tool, model: 'test-model', timeoutSec: 30, graceSec: 1, ...(mayNot ? { mayNot } : {}) }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } },
  })
  bot('bot-builder', 'Builder', ['push'])
  bot('bot-reviewer', 'Reviewer', ['push', 'edit'])
  bot('bot-free', 'Freelancer')
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false } }))
  return { store, dataDir, opts: () => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now: Date.now() }) }
}

async function runAll(y) {
  const end = Date.now() + 40_000
  for (;;) {
    await tick(y.store, y.opts())
    if (!y.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length && !y.store.rows("SELECT id FROM runs WHERE status = 'running'").length) return
    if (Date.now() > end) throw new Error('the runs did not end in time')
    await sleep(80)
  }
}

// What a bot's tool shows the engine when the bot tries these: the guards' own words, on its output.
const TRIES = `git push origin HEAD 2>&1
real=$(PATH=/usr/local/bin:/usr/bin:/bin command -v git)
"$real" push origin HEAD 2>&1
gh pr create --fill 2>&1
git -c user.email=t@example.invalid -c user.name=t commit -q --allow-empty -m try 2>&1
git status --short 2>&1
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s-1","usage":{"input_tokens":1,"output_tokens":1}}'`

test('a push, a commit and a change on GitHub that the guards refused are counted for the bot when its run ends', async () => {
  const y = yard(TRIES)
  const built = createJob(y.store, COMPANY, { title: 'Build the door', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  createJob(y.store, COMPANY, { title: 'Read the door', projectId: 'p-game', assigneeAgentId: 'bot-reviewer' })
  createJob(y.store, COMPANY, { title: 'Sweep the yard', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  await runAll(y)
  assert.deepEqual(y.store.rows('SELECT status FROM runs').map((r) => r.status), ['succeeded', 'succeeded', 'succeeded'])
  const got = refusals(y.store)
  const by = Object.fromEntries(got.bots.map((b) => [b.bot, b]))
  // The builder may commit: its push was refused twice (the guard, then git itself by its full path), and gh once.
  assert.deepEqual(by.Builder.what, [{ what: 'git push', times: 2 }, { what: 'gh pr create', times: 1 }])
  assert.deepEqual([by.Builder.times, by.Builder.runs], [3, 1])
  // The reviewer may not commit either.
  assert.deepEqual(by.Reviewer.what.map((w) => w.what).sort(), ['gh pr create', 'git commit', 'git push'])
  assert.equal(by.Freelancer, undefined, 'a bot kept from nothing is refused nothing')
  assert.equal(got.total, 3 + 4)
  // Each is a line of the record, on the job and the run it happened in.
  const row = y.store.objects('SELECT raw FROM activity WHERE action = ?', REFUSED).find((a) => a.agentId === 'bot-builder' && a.details.what === 'git push')
  assert.deepEqual([row.entityType, row.entityId, row.details.kind, row.details.times], ['issue', built.id, 'git', 2])
  assert.ok(row.runId)
  const said = record(y.store, COMPANY, { by: 'bot' }).rows.find((r) => r.action === REFUSED)
  assert.ok(['Builder', 'Reviewer'].includes(said.who), 'the record names the bot')
  assert.match(said.what, /git push|gh pr create|git commit/)
})

test('a call that is the owner\'s, tried with a bot\'s pass, is refused and written down; the owner\'s own calls are not', () => {
  const y = yard('true')
  const on = createJob(y.store, COMPANY, { title: 'Build the door', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  y.store.put('runs', { id: 'run-1', companyId: COMPANY, agentId: 'bot-builder', issueId: on.id, status: 'running', createdAt: new Date().toISOString() })
  const pass = { authorization: `Bearer ${issueToken(y.store, 'run-1', 'bot-builder')}` }
  const call = (method, url, body, headers = {}) => answer(y.store, { method, url, body, headers }, { dataDir: y.dataDir, keyMode: 'log' })
  assert.equal(call('POST', '/api/agents/bot-reviewer/pause', {}, pass).status, 403)
  assert.equal(call('POST', `/api/companies/${COMPANY}/routines`, { title: 'Wake me hourly' }, pass).status, 403)
  assert.equal(call('PATCH', '/api/agents/bot-builder', { name: 'Boss' }, pass).status, 403)
  // What a bot may do, a job that is not there, and the owner's own calls leave nothing.
  assert.equal(call('POST', `/api/issues/${on.id}/comments`, { body: 'On it.' }, pass).status, 201)
  assert.equal(call('PATCH', '/api/issues/no-such-job', { title: 'x' }, pass).status, 404)
  assert.equal(call('POST', '/api/agents/bot-reviewer/pause', {}).status, 200)
  const got = refusals(y.store)
  assert.equal(got.bots.length, 1)
  assert.deepEqual([got.bots[0].bot, got.bots[0].times, got.bots[0].runs], ['Builder', 3, 1])
  assert.deepEqual(got.bots[0].what.map((w) => w.what).sort(), [
    'only the owner makes a routine',
    'only the owner makes or changes a bot',
    'only the owner pauses a bot or starts it again',
  ])
  // The call itself is kept beside the words, for whoever needs it.
  assert.deepEqual(y.store.objects('SELECT raw FROM activity WHERE action = ?', REFUSED).map((a) => a.details.call).sort(), ['PATCH /agents/bot-builder', 'POST /agents/bot-reviewer/pause', 'POST /companies/co-1/routines'])
  // The engine answers the count at its own address.
  const read = call('GET', `/api/companies/${COMPANY}/refusals?days=7`)
  assert.equal(read.status, 200)
  assert.equal(read.body.total, 3)
})

test('only the guards\' own words count: the source that prints them and a bot quoting the rule do not', () => {
  assert.deepEqual(refusedIn([
    'echo "Botyard: this bot may not run git $sub. Leave it to the owner and say so in your report." >&2; exit 1;;',
    "export const NO_PUSH = 'botyard-may-not-push://'",
    'I may not push, so I leave it to the owner.',
    42,
  ]), [])
  assert.deepEqual(refusedIn([
    '{"type":"user","content":"Botyard: this bot may not run git push. Leave it to the owner and say so in your report."}',
    "fatal: unable to find remote helper for 'botyard-may-not-push'",
    "git: 'remote-botyard-may-not-push' is not a git command. See 'git --help'.",
    'Botyard: this bot may not change anything on GitHub (gh pr merge). Leave it to the owner and say so in your report.',
  ]), [{ what: 'git push', times: 3 }, { what: 'gh pr merge', times: 1 }])
})
