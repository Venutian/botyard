/**
 * The engine's run side, end to end with a stand-in for the bot's tool: a job given to a bot is
 * started in its own worktree by a keeper that outlives the engine, the tool is handed the same
 * names the crew's scripts use, and when it ends the run is booked with its session and tokens.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { runStarted } from './fixtures/run-started.mjs'
import { openStore } from '../server/engine/store.mjs'
import { readOutput } from '../server/engine/adapters.mjs'
import { mayCommit, wakePrompt } from '../server/engine/prompt.mjs'
import { FOLDER_SETUP_MS, botEnv, cancelRun, forJob, realIo, tick, whoHolds, workspaceFor } from '../server/engine/runner.mjs'
import { Refused, addComment, createCard, createJob, patchJob, putDocument, setPaused, settleCard, wake, openChat } from '../server/engine/write.mjs'

const COMPANY = 'co-1'
const NOW = Date.parse('2026-11-12T12:00:00Z')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A studio with one project (a real git repository) and two bots whose "tool" is a shell script. */
function studio({ script, timeoutSec = 30, limit = 1, file = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-'))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'a game\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh\n${script || DONE}\n`)
  fs.chmodSync(tool, 0o755)
  const rules = path.join(dir, 'builder.md')
  fs.writeFileSync(rules, 'You are a builder. FINISH with a report.\n')
  // `file`: the store is a file, for what reads it from outside the engine (the health checks).
  const store = openStore(file ? path.join(dir, 'studio.db') : ':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 700 })
  store.put('projects', { id: 'p-game', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  const bot = (id, name, adapterType = 'claude_local') => store.put('agents', {
    id, companyId: COMPANY, name, title: 'Builds', status: 'idle', adapterType,
    adapterConfig: { command: tool, model: 'test-model', timeoutSec, graceSec: 1, instructionsFilePath: rules, env: { CREW_VAR: 'yes' }, extraArgs: ['--disallowedTools', 'Bash(git push:*)'] },
    runtimeConfig: { heartbeat: { maxConcurrentRuns: limit } },
  })
  bot('bot-builder', 'Builder')
  bot('bot-free', 'Freelancer', 'opencode_local')
  // The fake tool notes what it was given beside the run's folder: outside the sandbox, which sandbox.test.mjs proves.
  fs.mkdirSync(path.join(dir, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'data', 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false } }))
  return { dir, repo, store, dataDir: path.join(dir, 'data'), rules, opts: (now = Date.now()) => ({ dataDir: path.join(dir, 'data'), apiUrl: 'http://127.0.0.1:3210', now }) }
}

/** A tool that says what Claude Code says at the end of a good run, and notes what it was started with. */
const DONE = `cat > "$BOTYARD_SCRATCH_DIR/../prompt-$BOTYARD_RUN_ID.txt"
printf '%s\\n' "$@" > "$BOTYARD_SCRATCH_DIR/../args-$BOTYARD_RUN_ID.txt"
env | grep -E '^(BOTYARD_|CREW_VAR)' > "$BOTYARD_SCRATCH_DIR/../env-$BOTYARD_RUN_ID.txt"
pwd > "$BOTYARD_SCRATCH_DIR/../cwd-$BOTYARD_RUN_ID.txt"
echo '{"type":"system","subtype":"init","session_id":"0b0e7c7e-1111-4222-8333-444455556666","model":"test-model"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Built it. COMMIT abc123","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":120,"cache_read_input_tokens":9000,"cache_creation_input_tokens":30,"output_tokens":45},"total_cost_usd":0.01}'`

async function until(s, check, ms = 8000) {
  const end = Date.now() + ms
  for (;;) {
    const report = await tick(s.store, s.opts())
    const found = check(report)
    if (found) return found
    if (Date.now() > end) throw new Error('the run did not end in time')
    await sleep(80)
  }
}

test('a job given to a bot runs in its own worktree, with the names the crew uses, and is booked when it ends', async () => {
  const s = studio()
  const job = createJob(s.store, COMPANY, { title: 'Fix the map crash', description: 'OUTCOME: the map loads.', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  assert.equal(job.identifier, 'LH-701', 'numbered on from the studio\'s last job')
  const started = (await tick(s.store, s.opts())).started
  assert.equal(started.length, 1)
  const run = started[0]
  assert.equal(s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).status, 'in_progress')
  const done = await until(s, (r) => r.finished.find((f) => f.id === run.id))
  assert.equal(done.status, 'succeeded')
  assert.equal(done.sessionIdAfter, '0b0e7c7e-1111-4222-8333-444455556666')
  assert.deepEqual([done.usageJson.inputTokens, done.usageJson.cachedInputTokens, done.usageJson.outputTokens], [150, 9000, 45])
  assert.match(done.resultJson.summary, /Built it/)
  assert.equal(s.store.row('SELECT status FROM wakes WHERE run_id = ?', run.id).status, 'completed')
  assert.equal(s.store.count('usage'), 1)

  const scratchUp = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`cwd-${run.id}`) || f === `cwd-${run.id}.txt`)
  const read = (kind) => fs.readFileSync(path.join(os.tmpdir(), `${kind}-${run.id}.txt`), 'utf8')
  void scratchUp
  // Its own worktree on its own branch, cut from the project.
  const cwd = read('cwd').trim()
  assert.equal(cwd, path.join(s.repo, '.botyard', 'worktrees', 'LH-701-fix-the-map-crash'))
  assert.equal(execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim(), 'LH-701-fix-the-map-crash')
  // The command line Claude Code expects: the rules as a file, only the engine's own connectors, the crew's refusals.
  const args = read('args').split('\n')
  assert.deepEqual(args.slice(0, 4), ['--print', '--output-format', 'stream-json', '--verbose'])
  assert.equal(args[args.indexOf('--append-system-prompt-file') + 1], s.rules)
  assert.ok(args.includes('--strict-mcp-config'))
  // The bot's own deny list, with Botyard's keys and settings folders added to it (key-rules.mjs).
  const deny = args[args.indexOf('--disallowedTools') + 1].split(',')
  assert.ok(deny.includes('Bash(git push:*)'))
  assert.ok(deny.some((rule) => /^Read\(\/\/.*\/keys\/\*\*\)$/.test(rule)), deny.join(' '))
  assert.ok(!args.includes('--resume'))
  // The names the crew's rules and scripts use.
  const env = Object.fromEntries(read('env').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  assert.equal(env.BOTYARD_API_URL, 'http://127.0.0.1:3210')
  assert.equal(env.BOTYARD_JOB_ID, job.id)
  assert.equal(env.BOTYARD_RUN_ID, run.id)
  assert.equal(env.BOTYARD_BOT_ID, 'bot-builder')
  assert.equal(env.CREW_VAR, 'yes')
  assert.match(env.BOTYARD_API_KEY, /^stu_/)
  assert.equal(whoHolds(s.store, env.BOTYARD_API_KEY), null, 'a finished run\'s pass no longer opens anything')
  const prompt = read('prompt')
  assert.match(prompt, /this job was given to you/)
  assert.match(prompt, /LH-701 Fix the map crash/)
  assert.match(prompt, /OUTCOME: the map loads\./)
  assert.match(prompt, /branch `LH-701-fix-the-map-crash`/)
  // The log is in the shape the crew's scripts already read.
  const first = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'run-logs', done.logRef), 'utf8').split('\n')[0])
  assert.deepEqual(Object.keys(first).sort(), ['chunk', 'seq', 'stream', 'ts'])
})

test('a job\'s own model and effort run in place of its bot\'s, written either way', async () => {
  const s = studio()
  const bot = s.store.object("SELECT raw FROM agents WHERE id = 'bot-builder'")
  s.store.put('agents', { ...bot, adapterConfig: { ...bot.adapterConfig, effort: 'medium' } })
  const flag = (run, name) => { const args = run.contextSnapshot.args; return args[args.indexOf(name) + 1] }
  const runWith = async (assigneeAdapterOverrides) => {
    createJob(s.store, COMPANY, { title: 'Plan the harbour', projectId: 'p-game', assigneeAgentId: 'bot-builder', assigneeAdapterOverrides }, { now: Date.now() })
    const [run] = (await tick(s.store, s.opts())).started
    await until(s, (r) => r.finished.find((f) => f.id === run.id))
    return run
  }
  const scripts = await runWith({ adapterConfig: { model: 'claude-strong', effort: 'high', command: '/bin/false' } })
  assert.equal(flag(scripts, '--model'), 'claude-strong', 'the shape every script writes')
  assert.equal(flag(scripts, '--effort'), 'high')
  assert.equal(flag(await runWith({ model: 'claude-other' }), '--model'), 'claude-other', 'the shape a track\'s step writes')
  assert.equal(flag(await runWith(null), '--model'), 'test-model', 'nothing asked: the bot\'s own')
})

test('a job\'s model for another tool is left out, and a job never changes what a bot may do', () => {
  const bot = (adapterType) => ({ adapterType, adapterConfig: { model: 'own', mayNot: ['push'], command: 'tool' } })
  const ask = (model, more = {}) => ({ assigneeAdapterOverrides: { adapterConfig: { model, ...more } } })
  assert.equal(forJob(bot('opencode_local'), ask('claude-opus-5-5')).adapterConfig.model, 'own')
  assert.equal(forJob(bot('claude_local'), ask('vendor/free-model')).adapterConfig.model, 'own')
  assert.equal(forJob(bot('opencode_local'), ask('vendor/free-model')).adapterConfig.model, 'vendor/free-model')
  assert.deepEqual(forJob(bot('claude_local'), ask('claude-opus-5-5', { mayNot: [], command: 'other' })).adapterConfig, { model: 'claude-opus-5-5', mayNot: ['push'], command: 'tool' })
})

test('the yard\'s folder in a project repository is kept out of the project: a bot\'s `git add -A` commits no worktree', async () => {
  const { keepOutOfTheRepo } = await import('../server/engine/runner.mjs')
  const s = studio()
  createJob(s.store, COMPANY, { title: 'Fix the map crash', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  await until(s, (r) => r.finished?.length)
  const git = (...a) => execFileSync('git', ['-C', s.repo, ...a], { encoding: 'utf8' })
  assert.ok(fs.readdirSync(path.join(s.repo, '.botyard', 'worktrees')).length, 'the job\'s worktree is in the repository\'s folder')
  git('add', '-A')
  assert.equal(git('ls-files', '-s').split('\n').filter((l) => l.startsWith('160000')).length, 0, 'no worktree is staged as a link')
  assert.equal(git('status', '--porcelain').trim(), '', 'and the folder does not show as untracked')
  const exclude = fs.readFileSync(path.join(s.repo, '.git', 'info', 'exclude'), 'utf8')
  assert.equal(exclude.match(/^\.botyard\/$/gm).length, 1)
  assert.equal(await keepOutOfTheRepo(s.repo), false, 'already ignored: nothing is written twice')
  assert.equal(fs.readFileSync(path.join(s.repo, '.git', 'info', 'exclude'), 'utf8'), exclude)
})

test('a comment wakes the bot once, in the same session, and it is told what was said', async () => {
  const s = studio()
  const job = createJob(s.store, COMPANY, { title: 'Tune the score', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const first = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === first.id))
  addComment(s.store, job.id, { body: 'Also cap it at 100.' }, { actor: { user: 'local-board' } })
  addComment(s.store, job.id, { body: 'And show it in gold.' }, { actor: { user: 'local-board' } })
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 1, 'two comments, one wake')
  // The bot's own words wake nobody.
  addComment(s.store, job.id, { body: 'Noted.' }, { actor: { agent: 'bot-builder', run: first.id } })
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 1)
  const second = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === second.id))
  const args = fs.readFileSync(path.join(os.tmpdir(), `args-${second.id}.txt`), 'utf8').split('\n')
  assert.equal(args[args.indexOf('--resume') + 1], '0b0e7c7e-1111-4222-8333-444455556666')
  assert.ok(!args.includes('--append-system-prompt-file'), 'a resumed session already has its rules')
  const prompt = fs.readFileSync(path.join(os.tmpdir(), `prompt-${second.id}.txt`), 'utf8')
  assert.match(prompt, /someone wrote on this job/)
  assert.match(prompt, /Also cap it at 100\./)
  assert.match(prompt, /And show it in gold\./)
  assert.doesNotMatch(prompt, /Noted\./)
})

test('a run past its time limit is stopped and said to have timed out; a cancelled one is cancelled', async () => {
  const s = studio({ script: 'sleep 30', timeoutSec: 1 })
  createJob(s.store, COMPANY, { title: 'Slow one', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const run = (await tick(s.store, s.opts())).started[0]
  const done = await until(s, (r) => r.finished.find((f) => f.id === run.id), 40000)
  assert.equal(done.status, 'timed_out')
  assert.match(done.error, /time limit/)

  const c = studio({ script: 'sleep 30' })
  createJob(c.store, COMPANY, { title: 'Called off', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const going = (await tick(c.store, c.opts())).started[0]
  await runStarted(c.dataDir, going.id)
  assert.equal(cancelRun(c.store, going.id, { dataDir: c.dataDir }), true)
  assert.equal((await until(c, (r) => r.finished.find((f) => f.id === going.id), 40000)).status, 'cancelled')
})

test('a job cancelled while a run goes on stops that run, and the run cannot open it again', async () => {
  // The lead cancelled a free build that plan steps had replaced while its run was still going. The run
  // closed it with a report 20 minutes later, the proof gate sent it back, and four more free runs built a second version
  // that clashed with the plan's, until the breaker blocked it and the idle alarm counted it as standing still.
  const { answer } = await import('../server/engine/api.mjs')
  const s = studio({ script: 'sleep 30' })
  const job = createJob(s.store, COMPANY, { title: 'Replaced by the plan', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const going = (await tick(s.store, s.opts())).started[0]
  await runStarted(s.dataDir, going.id)
  const said = answer(s.store, { method: 'PATCH', url: `/api/issues/${job.id}`, body: { status: 'cancelled' } }, { dataDir: s.dataDir, now: Date.now() })
  assert.equal(said.status, 200)
  assert.equal((await until(s, (r) => r.finished.find((f) => f.id === going.id), 15000)).status, 'cancelled', 'the run on it is stopped')
  const late = answer(s.store, { method: 'PATCH', url: `/api/issues/${job.id}`, body: { status: 'done', comment: 'Built it.' } },
    { dataDir: s.dataDir, now: Date.now(), actor: { agent: 'bot-builder', run: going.id } })
  assert.equal(late.status, 409)
  assert.match(late.body.error, /cancelled .*while this run went on/)
  assert.equal(s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).status, 'cancelled', 'the late report does not reopen it')
  // A person, or a bot from a run on another job, may still open it again on purpose.
  assert.equal(patchJob(s.store, job.id, { status: 'todo' }, { now: Date.now(), actor: { agent: 'bot-free', run: 'run-on-another-job' } }).status, 'todo')
  // A bot that cancels its own job from inside its run keeps that run (it ends by itself), and its own run may say done after.
  const own = createJob(s.store, COMPANY, { title: 'Its own call', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  const mine = (await tick(s.store, s.opts())).started.find((r) => r.issueId === own.id)
  assert.ok(mine, 'the second job starts')
  await runStarted(s.dataDir, mine.id)
  answer(s.store, { method: 'PATCH', url: `/api/issues/${own.id}`, body: { status: 'cancelled' } }, { dataDir: s.dataDir, now: Date.now(), actor: { agent: 'bot-free', run: mine.id } })
  await sleep(400)
  assert.equal(s.store.object('SELECT raw FROM runs WHERE id = ?', mine.id).status, 'running', 'its own run is not stopped')
  for (const r of s.store.rows("SELECT id FROM runs WHERE status = 'running'")) cancelRun(s.store, r.id, { dataDir: s.dataDir })
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 15000)
})

test('a bot runs one job at a time unless it has room, and a paused bot waits', async () => {
  const s = studio({ script: 'sleep 2; echo \'{"type":"result","subtype":"success","usage":{}}\'' })
  createJob(s.store, COMPANY, { title: 'One', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  createJob(s.store, COMPANY, { title: 'Two', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1, 'room for one')
  assert.equal((await tick(s.store, s.opts())).started.length, 0)
  setPaused(s.store, 'bot-free', true)
  createJob(s.store, COMPANY, { title: 'For the freelancer', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  assert.equal((await tick(s.store, s.opts())).started.length, 0, 'paused: the wake waits')
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 2)
  setPaused(s.store, 'bot-free', false)
  assert.equal((await tick(s.store, s.opts())).started.length, 1, 'resumed: its wake starts')
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 15000)
})

test('the owner\'s chat with a bot starts beside the bot\'s job, and the chat takes none of its room', async () => {
  const { answer } = await import('../server/engine/api.mjs')
  // Each run goes on until the test lets its job go (60s at most), so no run ends between two checks on a slow computer.
  const held = 'for n in $(seq 600); do [ -e "$(dirname "$0")/go-$BOTYARD_JOB_ID" ] && break; sleep 0.1; done'
  const s = studio({ script: `${held}; echo '{"type":"result","subtype":"success","result":"Here.","usage":{}}'` })
  const letGo = (jobId) => fs.writeFileSync(path.join(s.dir, `go-${jobId}`), '')
  const ask = (method, url, body) => answer(s.store, { method, url, body }, { dataDir: s.dataDir, now: NOW })
  const plan = createJob(s.store, COMPANY, { title: 'A long plan', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1, 'the job runs')
  const chat = ask('POST', `/api/companies/${COMPANY}/chats/bot-builder`, {}).body
  ask('POST', `/api/issues/${chat.id}/comments`, { body: 'Are you there?' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1, 'the chat starts while the job runs')
  ask('POST', `/api/issues/${chat.id}/comments`, { body: 'And this?' })
  assert.equal((await tick(s.store, s.opts())).started.length, 0, 'one chat run at a time')
  letGo(plan.id)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running' AND job_id != ?", chat.id).length, 15000)
  // The other way round: a chat run going does not keep the bot's next job waiting.
  await until(s, () => s.store.rows("SELECT id FROM runs WHERE status = 'running' AND job_id = ?", chat.id).length, 15000)
  const next = createJob(s.store, COMPANY, { title: 'The next job', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1, 'the job starts while the chat runs')
  letGo(chat.id)
  letGo(next.id)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 20000)
})

test('a free-model bot is started the way OpenCode wants, its rules inside the prompt, and its tokens are summed', () => {
  const s = studio()
  const agent = s.store.object("SELECT raw FROM agents WHERE id = 'bot-free'")
  const prompt = wakePrompt({ agent, company: { name: 'Lighthouse Works' }, job: { identifier: 'TRY-9', title: 'Check the story', status: 'in_progress', description: 'It must pass.' }, wake: { reason: 'issue_assigned' }, inline: true })
  assert.match(prompt, /^You are Freelancer, Builds at Lighthouse Works\./)
  assert.match(prompt, /You are a builder\. FINISH with a report\./)
  const read = readOutput('opencode_local', [
    '{"type":"step_start","sessionID":"ses_abc"}',
    '{"type":"step_finish","sessionID":"ses_abc","part":{"tokens":{"input":41472,"output":41,"reasoning":136,"cache":{"read":0,"write":0}}}}',
    '{"type":"step_finish","sessionID":"ses_abc","part":{"tokens":{"input":2230,"output":38,"reasoning":12,"cache":{"read":39456,"write":0}}}}',
    'not json at all',
  ])
  assert.equal(read.session, 'ses_abc')
  assert.deepEqual([read.inputTokens, read.cachedInputTokens, read.outputTokens], [43702, 39456, 227])
})

test('a bot that may not commit is told its worktree is for reading, never to keep its commits there', () => {
  // 26 Nov 2026: told "Keep every commit on it", the lead built two jobs and never landed them.
  const lead = { name: 'Lead', adapterConfig: { extraArgs: ['--disallowedTools', 'Bash(git push:*),Edit,Write,NotebookEdit,Bash(git commit:*)'] } }
  const builder = { name: 'Builder', adapterConfig: { mayNot: ['push'], extraArgs: ['--disallowedTools', 'Bash(git push:*)', '--allowedTools', 'Bash(git commit:*)'] } }
  assert.equal(mayCommit(lead), false)
  assert.equal(mayCommit({ name: 'Checker', adapterConfig: { mayNot: ['push', 'commit'] } }), false)
  assert.equal(mayCommit({ name: 'Reviewer', adapterConfig: { mayNot: ['push', 'edit'] } }), false)
  assert.equal(mayCommit(builder), true)
  assert.equal(mayCommit({ name: 'Free', adapterConfig: {} }), true)
  const job = { identifier: 'LH-3', title: 'Improve: a thing', status: 'todo', description: 'Brief outline: fix it' }
  const told = wakePrompt({ agent: lead, job, branch: 'LH-3-improve-a-thing' })
  assert.doesNotMatch(told, /Keep every commit/)
  assert.match(told, /You make no commits/)
  const building = wakePrompt({ agent: builder, job, branch: 'LH-3-improve-a-thing' })
  assert.match(building, /Keep every commit on it/)
  assert.doesNotMatch(building, /You make no commits/)
})

test('a free-model run that got past an error and ended its turn is not failed; one that ended on the error is', () => {
  const overflow = '{"type":"error","sessionID":"s","error":{"name":"ContextOverflowError","data":{"message":"Requested token count exceeds the model\'s maximum context length"}}}'
  const past = readOutput('opencode_local', ['{"type":"step_finish","sessionID":"s","part":{"reason":"tool-calls","tokens":{}}}', overflow, '{"type":"text","sessionID":"s","part":{"text":"Done."}}', '{"type":"step_finish","sessionID":"s","part":{"reason":"stop","tokens":{}}}'])
  assert.deepEqual([past.failed, past.why, past.said], [false, '', 'Done.'])
  const ended = readOutput('opencode_local', ['{"type":"step_finish","sessionID":"s","part":{"reason":"stop","tokens":{}}}', overflow])
  assert.equal(ended.failed, true)
  assert.match(ended.why, /maximum context length/)
})

test('a free-model run is booked on the model the runner says it ran on, every one after a switch', () => {
  const step = '{"type":"step_finish","sessionID":"s","part":{"reason":"stop","tokens":{}}}'
  const one = readOutput('opencode_local', ['{"type":"model","model":"or/flint:free","sessionID":""}', step])
  assert.deepEqual([one.model, one.models, one.session], ['or/flint:free', ['or/flint:free'], 's'])
  const two = readOutput('opencode_local', ['{"type":"model","model":"nv/step-5","sessionID":""}', step, '{"type":"model","model":"kilo/nemotron:free","sessionID":""}', step])
  assert.deepEqual([two.model, two.models], ['kilo/nemotron:free', ['nv/step-5', 'kilo/nemotron:free']])
  assert.equal(readOutput('opencode_local', [step]).model, '', 'no line: the engine falls back to the set model')
})

test('a card is asked by a bot and answered by the owner, which wakes the bot; a document keeps its versions; a done job frees the one waiting on it', () => {
  const s = studio()
  const job = createJob(s.store, COMPANY, { title: 'Pick a map size', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  s.store.db.exec("UPDATE wakes SET status = 'completed'")
  const card = createCard(s.store, job.id, { kind: 'ask_user_questions', title: 'Which size ships?', payload: { questions: [{ id: 'size', prompt: 'Which size ships?', options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] }] } }, { now: NOW, actor: { agent: 'bot-builder', run: 'r1' } })
  assert.throws(() => settleCard(s.store, job.id, card.id, 'respond', { answers: [{ questionId: 'q', optionIds: ['a'] }] }, { actor: { agent: 'bot-builder' } }), /Only the owner/)
  const answered = settleCard(s.store, job.id, card.id, 'respond', { answers: [{ questionId: 'q', optionIds: ['a'] }] }, { now: NOW + 1000, actor: { user: 'local-board' } })
  assert.equal(answered.status, 'answered')
  assert.equal(s.store.object("SELECT raw FROM wakes WHERE status = 'queued'").reason, 'card_answered')
  assert.throws(() => settleCard(s.store, job.id, card.id, 'reject', {}, { actor: { user: 'local-board' } }), /already settled/)

  putDocument(s.store, job.id, 'plan', { title: 'Plan', body: 'v1' }, { now: NOW })
  const doc = putDocument(s.store, job.id, 'plan', { body: 'v2' }, { now: NOW + 5 })
  assert.equal(doc.latestRevisionNumber, 2)
  assert.equal(s.store.rows('SELECT id FROM document_versions WHERE document_id = ?', doc.id).length, 2)

  const later = createJob(s.store, COMPANY, { title: 'Ship the map', projectId: 'p-game', assigneeAgentId: 'bot-free', status: 'blocked' }, { now: NOW })
  patchJob(s.store, later.id, { blockedByIssueIds: [job.id] }, { now: NOW })
  assert.throws(() => patchJob(s.store, later.id, { blockedByIssueIds: [later.id] }), /wait on itself/)
  patchJob(s.store, job.id, { status: 'done', comment: 'Done: small map.' }, { now: NOW + 9000, actor: { agent: 'bot-builder', run: 'r1' } })
  const freed = s.store.object('SELECT raw FROM jobs WHERE id = ?', later.id)
  assert.equal(freed.status, 'todo')
  assert.deepEqual(freed.blockedBy, [])
  assert.ok(s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").some((w) => w.agentId === 'bot-free' && w.payload.issueId === later.id))
})

test('a bot finishes its own job through the engine with its run\'s pass, and the pass dies with the run', async () => {
  const http = await import('node:http')
  const { answer } = await import('../server/engine/api.mjs')
  // The tool does what the crew's FINISH script does: PATCH its job done with a comment, then ask who it is.
  const script = `cat > /dev/null
code=$(curl -s -o "$BOTYARD_SCRATCH_DIR/patch.json" -w '%{http_code}' -X PATCH "$BOTYARD_API_URL/api/issues/$BOTYARD_JOB_ID" -H "Authorization: Bearer $BOTYARD_API_KEY" -H 'Content-Type: application/json' -d '{"status":"done","comment":"OUTCOME: PASS. COMMIT abc123"}')
me=$(curl -s "$BOTYARD_API_URL/api/agents/me" -H "Authorization: Bearer $BOTYARD_API_KEY")
echo "$BOTYARD_API_KEY" > "$BOTYARD_SCRATCH_DIR/../pass-$BOTYARD_RUN_ID.txt"
echo "{\\"type\\":\\"result\\",\\"subtype\\":\\"success\\",\\"result\\":\\"patched $code\\",\\"usage\\":{}}"`
  const s = studio({ script })
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const out = answer(s.store, { method: req.method, url: req.url, headers: req.headers, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {} }, { dataDir: s.dataDir })
      res.writeHead(out.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.body))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const apiUrl = `http://127.0.0.1:${server.address().port}`
  const ask = (method, url, body, pass) => fetch(apiUrl + url, { method, headers: { 'Content-Type': 'application/json', ...(pass ? { Authorization: `Bearer ${pass}` } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }))
  try {
    // The owner's side, with no pass: make the job through the same path the crew's scripts use.
    const made = await ask('POST', `/api/companies/${COMPANY}/issues`, { title: 'Finish through the door', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
    assert.equal(made.status, 201)
    const opts = () => ({ dataDir: s.dataDir, apiUrl })
    const run = (await tick(s.store, opts())).started[0]
    let done
    for (let i = 0; i < 100 && !done; i++) { done = (await tick(s.store, opts())).finished.find((f) => f.id === run.id); if (!done) await sleep(80) }
    assert.equal(done.status, 'succeeded')
    assert.match(done.resultJson.summary, /patched 200/)
    const job = (await ask('GET', `/api/issues/${made.body.id}`)).body
    assert.equal(job.status, 'done')
    const said = (await ask('GET', `/api/issues/${made.body.id}/comments`)).body
    assert.equal(said.at(-1).body, 'OUTCOME: PASS. COMMIT abc123')
    assert.equal(said.at(-1).authorAgentId, 'bot-builder')
    // Its own words did not wake it again.
    assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 0)
    const pass = fs.readFileSync(path.join(os.tmpdir(), `pass-${run.id}.txt`), 'utf8').trim()
    assert.equal((await ask('PATCH', `/api/issues/${made.body.id}`, { status: 'todo' }, pass)).status, 401, 'the run is over: its pass opens nothing')
    assert.equal((await ask('GET', '/api/agents/me', null, 'stu_made_up')).status, 401)
    // The run's log is read through the door too.
    const log = await ask('GET', `/api/heartbeat-runs/${run.id}/log?offset=0&limitBytes=4096`)
    assert.match(log.body.content, /patched 200/)
    // Its end, as the file stands: what the map reads of a run still going, whose length is not booked yet.
    const end = await ask('GET', `/api/heartbeat-runs/${run.id}/log?tail=64`)
    assert.ok(end.body.content.length <= 64 && end.body.content.length > 0)
    assert.equal(end.body.offset + Buffer.byteLength(end.body.content), end.body.size)
    // Once the log is old it is gzipped beside its name (crew/retention.py): the same questions get the same answers.
    const logFile = path.join(s.dataDir, 'run-logs', s.store.object('SELECT raw FROM runs WHERE id = ?', run.id).logRef)
    fs.writeFileSync(`${logFile}.gz`, zlib.gzipSync(fs.readFileSync(logFile)))
    fs.rmSync(logFile)
    const packed = await ask('GET', `/api/heartbeat-runs/${run.id}/log?offset=0&limitBytes=4096`)
    assert.deepEqual(packed.body, log.body)
    assert.deepEqual((await ask('GET', `/api/heartbeat-runs/${run.id}/log?tail=64`)).body, end.body)
    const second = await ask('GET', `/api/heartbeat-runs/${run.id}/log?offset=10&limitBytes=20`)
    assert.equal(second.body.content, log.body.content.slice(10, 30))
    assert.equal(second.body.nextOffset, 30)
    assert.equal((await ask('POST', `/api/heartbeat-runs/${run.id}/cancel`)).status, 409)
    assert.equal((await ask('DELETE', `/api/issues/${made.body.id}`)).status, 404)
  } finally {
    server.close()
  }
})

test('a bot\'s own variables are passed on, a hidden value is left out, and its PATH goes in front of the computer\'s', () => {
  const out = botEnv({ PATH: { type: 'plain', value: '/crew/bin:/usr/bin' }, BOTYARD_GIT_ALLOW: 'commit', GH_CONFIG_DIR: { type: 'plain', value: '***REDACTED***' } }, { PATH: '/usr/local/bin:/usr/bin:/bin' })
  assert.deepEqual(out, { PATH: '/crew/bin:/usr/bin:/usr/local/bin:/bin', BOTYARD_GIT_ALLOW: 'commit' })
})

test('a bot is written the way setup-bots.py writes it and its old settings are kept; a conversation is made once and a message in it wakes the bot', async () => {
  const { answer } = await import('../server/engine/api.mjs')
  const s = studio()
  const ask = (method, url, body) => answer(s.store, { method, url, body }, { dataDir: s.dataDir, now: NOW })
  const made = ask('POST', `/api/companies/${COMPANY}/agents`, { name: 'Reviewer', role: 'qa', title: 'Reviews', adapterType: 'claude_local', adapterConfig: { model: 'claude-opus-5-5', env: { A: '1' } }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } }, reportsTo: 'bot-builder' })
  assert.equal(made.status, 201)
  assert.equal(ask('POST', `/api/companies/${COMPANY}/agents`, { name: 'Reviewer' }).status, 409)
  const changed = ask('PATCH', `/api/agents/${made.body.id}`, { adapterConfig: { model: 'claude-fable-5-2' }, replaceAdapterConfig: true })
  assert.deepEqual(changed.body.adapterConfig, { model: 'claude-fable-5-2' }, 'replaced whole, as asked')
  assert.equal(changed.body.title, 'Reviews', 'what was not sent stays')
  const kept = s.store.objects('SELECT raw FROM agent_revisions WHERE agent_id = ?', made.body.id)
  assert.equal(kept.length, 1)
  assert.equal(kept[0].beforeConfig.adapterConfig.model, 'claude-opus-5-5')

  const chat = ask('POST', `/api/companies/${COMPANY}/chats/bot-builder`, {})
  assert.equal(chat.body.conversationAgentId, 'bot-builder')
  assert.equal(ask('POST', `/api/companies/${COMPANY}/chats/bot-builder`, {}).body.id, chat.body.id, 'the same conversation the second time')
  assert.equal(ask('POST', `/api/issues/${chat.body.id}/comments`, { body: 'Status?', clientRequestId: 'r1' }).status, 201)
  assert.equal(ask('POST', `/api/issues/${chat.body.id}/comments`, { body: 'Status?', clientRequestId: 'r1' }).body.body, 'Status?')
  assert.equal(s.store.rows('SELECT id FROM comments WHERE job_id = ?', chat.body.id).length, 1, 'a message sent twice is kept once')
  const queued = s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")
  assert.equal(queued.length, 1)
  assert.equal(queued[0].reason, 'issue_commented')
})

test('a job from before this engine is changed like any other, and new jobs are numbered on from the last, stepping over a code already taken', () => {
  const s = studio()
  s.store.put('jobs', { id: 'old-job', companyId: COMPANY, identifier: 'LH-650', title: 'From before', status: 'todo', assigneeAgentId: 'bot-free' })
  s.store.put('jobs', { id: 'taken', companyId: COMPANY, identifier: 'LH-701', title: 'Numbered apart once', status: 'done' })
  assert.equal(patchJob(s.store, 'old-job', { priority: 'high' }).priority, 'high')
  assert.equal(createJob(s.store, COMPANY, { title: 'The next one' }).identifier, 'LH-702')
})

test('a file is attached to a job from an upload form, kept under the engine\'s own folder, and given back as it was', async () => {
  const { answer } = await import('../server/engine/api.mjs')
  const s = studio()
  const job = createJob(s.store, COMPANY, { title: 'With proof', projectId: 'p-game' })
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 0x0d, 0x0a, 255])
  const form = Buffer.concat([Buffer.from('--XYZ\r\nContent-Disposition: form-data; name="file"; filename="shot one.png"\r\nContent-Type: image/png\r\n\r\n'), png, Buffer.from('\r\n--XYZ--\r\n')])
  const up = answer(s.store, { method: 'POST', url: `/api/companies/${COMPANY}/issues/${job.id}/attachments`, headers: { 'content-type': 'multipart/form-data; boundary=XYZ' }, raw: form }, { dataDir: s.dataDir })
  assert.equal(up.status, 201)
  assert.equal(up.body.originalFilename, 'shot one.png')
  assert.equal(up.body.contentType, 'image/png')
  assert.equal(up.body.byteSize, png.length)
  const listed = answer(s.store, { url: `/api/issues/${job.id}/attachments` }, { dataDir: s.dataDir }).body
  assert.equal(listed[0].id, up.body.id)
  const got = answer(s.store, { url: up.body.contentPath }, { dataDir: s.dataDir })
  assert.deepEqual(fs.readFileSync(got.file.path), png, 'byte for byte')
  assert.ok(got.file.path.startsWith(path.join(s.dataDir, 'files')))
  assert.equal(answer(s.store, { method: 'POST', url: `/api/companies/${COMPANY}/issues/${job.id}/attachments`, headers: { 'content-type': 'multipart/form-data; boundary=XYZ' }, raw: Buffer.from('--XYZ--\r\n') }, { dataDir: s.dataDir }).status, 400)
})

test('a run cut at its time limit is booked with the tokens its messages reported, marked as not the tool\'s own sum', async () => {
  // Claude Code says its tokens message by message and adds them up only in its closing line, which a cut run never prints.
  const said = [
    '{"type":"system","subtype":"init","session_id":"0b0e7c7e-1111-4222-8333-444455556666","model":"test-model"}',
    '{"type":"assistant","message":{"id":"msg_1","model":"test-model","content":[{"type":"text","text":"Looking."}],"usage":{"input_tokens":100,"cache_creation_input_tokens":20,"cache_read_input_tokens":5000,"output_tokens":3}}}',
    // The same message again as its next part: counted once, with its larger count.
    '{"type":"assistant","message":{"id":"msg_1","model":"test-model","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{}}],"usage":{"input_tokens":100,"cache_creation_input_tokens":20,"cache_read_input_tokens":5000,"output_tokens":40}}}',
    '{"type":"assistant","message":{"id":"msg_2","model":"test-model","content":[{"type":"text","text":"Waiting for the build."}],"usage":{"input_tokens":10,"cache_creation_input_tokens":0,"cache_read_input_tokens":5200,"output_tokens":12}}}',
  ]
  const s = studio({ script: `cat > /dev/null\n${said.map((line) => `echo '${line}'`).join('\n')}\nsleep 30`, timeoutSec: 1 })
  const job = createJob(s.store, COMPANY, { title: 'A long one', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  await tick(s.store, s.opts())
  const run = await until(s, () => s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id).find((r) => r.status !== 'running'), 15000)
  assert.equal(run.status, 'timed_out')
  assert.deepEqual([run.usageJson.inputTokens, run.usageJson.cachedInputTokens, run.usageJson.outputTokens, run.usageJson.partial], [130, 10200, 52, true])
  assert.equal(run.usageJson.model, 'test-model')
  assert.equal(run.sessionIdAfter, '0b0e7c7e-1111-4222-8333-444455556666', 'so the next run carries the same session on')
  assert.deepEqual(s.store.rows('SELECT input_tokens, cached_input_tokens, output_tokens FROM usage WHERE run_id = ?', run.id).map((u) => [u.input_tokens, u.cached_input_tokens, u.output_tokens]), [[130, 10200, 52]], 'and it shows in what the studio spent')
  // A run that did close is booked from the tool's own sum, as before, and is not marked.
  const whole = readOutput('claude_local', [...said, '{"type":"result","subtype":"success","is_error":false,"result":"Done","session_id":"s","usage":{"input_tokens":7,"cache_read_input_tokens":8,"cache_creation_input_tokens":1,"output_tokens":9}}'])
  assert.deepEqual([whole.inputTokens, whole.cachedInputTokens, whole.outputTokens, whole.partial], [8, 8, 9, undefined])
})

test('a job told a commit to start from has its branch cut there, not from the main line; a commit the repository lacks is said to the bot', async () => {
  const s = studio()
  const git = (...args) => execFileSync('git', ['-C', s.repo, ...args], { stdio: 'pipe' }).toString().trim()
  // The build's own commit, on a branch of its own; the main line has moved on since.
  git('checkout', '-q', '-b', 'LH-650-the-build')
  fs.writeFileSync(path.join(s.repo, 'built.txt'), 'the build\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'the build')
  const built = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')
  fs.writeFileSync(path.join(s.repo, 'later.txt'), 'main moved on\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'later on main')

  // As the pipeline sends a fix round, and as a brief may name it plainly.
  const fix = createJob(s.store, COMPANY, { title: 'Fix 1 of the build', projectId: 'p-game', assigneeAgentId: 'bot-builder', executionWorkspaceSettings: { mode: 'isolated_workspace', workspaceStrategy: { type: 'git_worktree', baseRef: built } } })
  assert.equal(fix.startFrom, built)
  await tick(s.store, s.opts())
  const run = await until(s, () => s.store.objects('SELECT raw FROM runs WHERE job_id = ?', fix.id).find((r) => r.status !== 'running'))
  const cwd = run.contextSnapshot.cwd
  const promptOf = (made) => fs.readFileSync(path.join(s.dataDir, 'runs', made.id, 'prompt.txt'), 'utf8')
  assert.equal(execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD']).toString().trim(), built, 'the fix goes on from the build\'s commit')
  assert.ok(fs.existsSync(path.join(cwd, 'built.txt')))
  assert.equal(fs.existsSync(path.join(cwd, 'later.txt')), false, 'not from the main line')
  const prompt = promptOf(run)
  assert.match(prompt, new RegExp(`branch was cut from ${built}`))
  assert.equal(s.store.object('SELECT raw FROM workspaces WHERE job_id = ?', fix.id).baseRef, built.slice(0, 7))

  // By a branch's name, in the plain field.
  const next = createJob(s.store, COMPANY, { title: 'Go on from the branch', projectId: 'p-game', assigneeAgentId: 'bot-free', baseRef: 'LH-650-the-build' })
  await tick(s.store, s.opts())
  const second = await until(s, () => s.store.objects('SELECT raw FROM runs WHERE job_id = ?', next.id).find((r) => r.status !== 'running'))
  assert.equal(execFileSync('git', ['-C', second.contextSnapshot.cwd, 'rev-parse', 'HEAD']).toString().trim(), built)

  // A commit this repository does not have: the run does not start, and no worktree is cut from the main line.
  const lost = createJob(s.store, COMPANY, { title: 'From a commit that is not here', projectId: 'p-game', assigneeAgentId: 'bot-builder', baseRef: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' })
  await assert.rejects(() => workspaceFor(s.store, lost), /no such commit/)
  assert.ok(!s.store.row('SELECT id FROM workspaces WHERE job_id = ?', lost.id))
  // A job with nothing said starts from the main line as always; and a name git would read as an option is refused.
  assert.equal(createJob(s.store, COMPANY, { title: 'Plain' }).startFrom, null)
  assert.throws(() => createJob(s.store, COMPANY, { title: 'Bad', baseRef: '--upload-pack=x' }), (err) => err instanceof Refused && err.status === 400)
})

test('in a chat, what the bot says at the end of its run is posted as its answer, once, and not where it already wrote', async () => {
  const { answer } = await import('../server/engine/api.mjs')
  const s = studio()
  const ask = (method, url, body) => answer(s.store, { method, url, body }, { dataDir: s.dataDir, now: NOW })
  const chat = ask('POST', `/api/companies/${COMPANY}/chats/bot-builder`, {}).body
  ask('POST', `/api/issues/${chat.id}/comments`, { body: 'Status?' })
  await until(s, (r) => r.finished?.length)
  const said = s.store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', chat.id)
  assert.equal(said.length, 2, 'the question and its answer')
  assert.equal(said[1].authorAgentId, 'bot-builder')
  assert.equal(said[1].body, 'Built it. COMMIT abc123', 'the run\'s last words, as the tool gave them')
  assert.equal(s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").length, 0, 'its own answer does not wake it again')

  // A job that is not a chat gets no such message: there the bot reports in its own words.
  const job = createJob(s.store, COMPANY, { title: 'Fix the map crash', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  await until(s, (r) => r.finished?.length)
  assert.equal(s.store.rows('SELECT id FROM comments WHERE job_id = ?', job.id).length, 0)
})

test('a chat is never closed: a bot closing it leaves it open, and a closed one is opened by the next word', () => {
  const s = studio()
  const chat = openChat(s.store, COMPANY, 'bot-builder')
  // The bot ends its run by closing its job, as it does with any job.
  assert.equal(patchJob(s.store, chat.id, { status: 'done' }, { actor: { agent: 'bot-builder', run: 'r1' } }).status, 'in_progress')
  // A chat closed before this rule is opened again by the owner's next message, which wakes the bot.
  s.store.put('jobs', { ...s.store.object('SELECT raw FROM jobs WHERE id = ?', chat.id), status: 'done', completedAt: new Date(NOW).toISOString() })
  s.store.remove('wakes', 'agent_id', 'bot-builder')
  addComment(s.store, chat.id, { body: 'Are you there?' }, { actor: { user: 'local-board' } })
  assert.equal(s.store.object('SELECT raw FROM jobs WHERE id = ?', chat.id).status, 'in_progress')
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued' AND agent_id = 'bot-builder'").length, 1)
  // An ordinary closed job still wakes nobody.
  const job = createJob(s.store, COMPANY, { title: 'Old work', status: 'done', assigneeAgentId: 'bot-builder' })
  s.store.remove('wakes', 'agent_id', 'bot-builder')
  addComment(s.store, job.id, { body: 'Thanks.' }, { actor: { user: 'local-board' } })
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 0)
})

test('a picture sent with a chat message reaches the bot: tied to the message, copied into its run, named in its prompt, readable by Claude', async () => {
  const { attach } = await import('../server/engine/files.mjs')
  const s = studio()
  const chat = openChat(s.store, COMPANY, 'bot-builder')
  s.store.remove('wakes', 'agent_id', 'bot-builder')
  const bytes = Buffer.from('\x89PNG\r\n\x1a\nnot really a picture')
  const file = attach(s.store, COMPANY, chat.id, { name: 'map crash.png', type: 'image/png', bytes }, { actor: { user: 'local-board' }, dataDir: s.dataDir })
  const said = addComment(s.store, chat.id, { body: 'What do you see here?', attachmentIds: [file.id] }, { actor: { user: 'local-board' } })
  assert.equal(s.store.object('SELECT raw FROM attachments WHERE id = ?', file.id).issueCommentId, said.id)
  assert.equal(s.store.row('SELECT comment_id FROM attachments WHERE id = ?', file.id).comment_id, said.id)

  const run = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === run.id))
  const read = (kind) => fs.readFileSync(path.join(os.tmpdir(), `${kind}-${run.id}.txt`), 'utf8')
  const prompt = read('prompt')
  const place = /picture attached: (\S+) \(image\/png, sent as "map crash.png"\)/.exec(prompt)?.[1]
  assert.ok(place, prompt)
  assert.ok(prompt.indexOf('What do you see here?') < prompt.indexOf(place), 'shown under the words it came with')
  assert.match(prompt, /Open each file above with your file-reading tool/)
  assert.deepEqual(fs.readFileSync(place), bytes, 'the run has its own copy of the bytes')
  const args = read('args').split('\n')
  assert.equal(args[args.lastIndexOf('--add-dir') + 1], path.dirname(place), 'Claude may read the folder the picture is in')

  // The next run is not shown the same picture again.
  addComment(s.store, chat.id, { body: 'Thanks.' }, { actor: { user: 'local-board' } })
  const next = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === next.id))
  const later = fs.readFileSync(path.join(os.tmpdir(), `prompt-${next.id}.txt`), 'utf8')
  assert.doesNotMatch(later, /picture attached/)
  assert.ok(!fs.readFileSync(path.join(os.tmpdir(), `args-${next.id}.txt`), 'utf8').split('\n').some((a, i, all) => a === '--add-dir' && all[i + 1].endsWith('/files')))
})

test('a picture alone is a message; a message cannot take a file of another job, one already sent, or too many', async () => {
  const { attach } = await import('../server/engine/files.mjs')
  const s = studio()
  const chat = openChat(s.store, COMPANY, 'bot-builder')
  const job = createJob(s.store, COMPANY, { title: 'Other work', assigneeAgentId: 'bot-builder' })
  const put = (on) => attach(s.store, COMPANY, on, { name: 'shot.png', type: 'image/png', bytes: Buffer.from('png') }, { dataDir: s.dataDir })
  const owner = { actor: { user: 'local-board' } }
  const alone = addComment(s.store, chat.id, { body: '', attachmentIds: [put(chat.id).id] }, owner)
  assert.equal(alone.body, '')
  assert.throws(() => addComment(s.store, chat.id, { body: '' }, owner), (e) => e instanceof Refused && e.status === 400)
  assert.throws(() => addComment(s.store, chat.id, { body: 'Look', attachmentIds: [put(job.id).id] }, owner), (e) => e instanceof Refused && e.status === 400)
  const sent = s.store.objects('SELECT raw FROM attachments WHERE job_id = ?', chat.id)[0]
  assert.throws(() => addComment(s.store, chat.id, { body: 'Again', attachmentIds: [sent.id] }, owner), (e) => e instanceof Refused && e.status === 409)
  const many = Array.from({ length: 7 }, () => put(chat.id).id)
  assert.throws(() => addComment(s.store, chat.id, { body: 'All', attachmentIds: many }, owner), /at most 6/)
  assert.throws(() => addComment(s.store, chat.id, { body: 'Odd', attachmentIds: 'x' }, owner), /list of file ids/)
  // A refused message ties nothing.
  assert.equal(s.store.objects('SELECT raw FROM attachments WHERE job_id = ?', chat.id).filter((a) => a.issueCommentId).length, 1)
})

test('a fix round whose commit is in another project\'s repository is worked there, not refused for ever', async () => {
  const s = studio()
  const repoB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-')), 'crew')
  fs.mkdirSync(repoB)
  const gitB = (...args) => execFileSync('git', ['-C', repoB, ...args], { stdio: 'pipe' }).toString().trim()
  gitB('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repoB, 'crew.py'), 'print(1)\n')
  gitB('add', '.')
  gitB('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'the crew fix')
  const built = gitB('rev-parse', 'HEAD')
  s.store.put('projects', { id: 'p-crew', companyId: COMPANY, name: 'Crew', primaryWorkspace: { cwd: repoB } }, { position: 1 })
  // Filed under the game it serves, its commit in the crew's repository (such starts were once refused).
  const fix = createJob(s.store, COMPANY, { title: 'Fix 2 of the crew fix', projectId: 'p-game', assigneeAgentId: 'bot-builder', baseRef: built })
  const ws = await workspaceFor(s.store, fix)
  assert.ok(ws.cwd.startsWith(repoB), `worked in the repository that has the commit: ${ws.cwd}`)
  assert.equal(execFileSync('git', ['-C', ws.cwd, 'rev-parse', 'HEAD']).toString().trim(), built)
  // A commit no project repository has is still refused, and nothing is cut from a main line.
  const lost = createJob(s.store, COMPANY, { title: 'Nowhere', projectId: 'p-game', assigneeAgentId: 'bot-builder', baseRef: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' })
  await assert.rejects(() => workspaceFor(s.store, lost), /no such commit, nor does any other project repository/)
})

test('a job that names another of its project\'s folders is never run in a worktree it still holds in the first', async () => {
  // A landing was moved to its own repository while a run was queued on it, which keeps the old worktree;
  // every later run woke in the old repository, where the sandbox refused its writes.
  const s = studio()
  const repoB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-')), 'crew')
  fs.mkdirSync(repoB)
  const gitB = (...args) => execFileSync('git', ['-C', repoB, ...args], { stdio: 'pipe' })
  gitB('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repoB, 'crew.py'), 'print(1)\n')
  gitB('add', '.')
  gitB('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  const job = createJob(s.store, COMPANY, { title: 'Land the crew work', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  const old = await workspaceFor(s.store, s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id))
  assert.ok(!old.cwd.startsWith(repoB), 'first worked in the project\'s first folder')
  // As the move leaves it when a run is on the job: the folder is named, the old worktree still held.
  s.store.put('project_workspaces', { id: 'w-crew', companyId: COMPANY, projectId: 'p-game', name: 'crew', cwd: repoB, isPrimary: false, createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString() })
  const held = s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  s.store.put('jobs', { ...held, projectWorkspaceId: 'w-crew' })
  const next = await workspaceFor(s.store, s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id))
  assert.ok(next.cwd.startsWith(repoB), `worked in the folder it names: ${next.cwd}`)
  // It still names a commit of the first repository to start from: the folder it names wins, cut from its main line,
  // and the run is told. (The start commit used to send it back to the first repository on every run.)
  const sha = execFileSync('git', ['-C', old.cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  fs.rmSync(next.cwd, { recursive: true, force: true })
  gitB('worktree', 'prune')
  s.store.put('jobs', { ...s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id), startFrom: sha })
  const again = await workspaceFor(s.store, s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id))
  assert.ok(again.cwd.startsWith(repoB), `a start commit of the other repository does not move it back: ${again.cwd}`)
  assert.equal(again.startFromMissing, sha)
  // A job that names no folder keeps its worktree.
  const plain = createJob(s.store, COMPANY, { title: 'A plain job', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  const first = await workspaceFor(s.store, s.store.object('SELECT raw FROM jobs WHERE id = ?', plain.id))
  assert.equal((await workspaceFor(s.store, s.store.object('SELECT raw FROM jobs WHERE id = ?', plain.id))).cwd, first.cwd)
})

test('a job moved to another project loses its workspace, and its next run works in the new repo', async () => {
  const s = studio()
  const repoB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-')), 'other')
  fs.mkdirSync(repoB)
  const gitB = (...args) => execFileSync('git', ['-C', repoB, ...args], { stdio: 'pipe' })
  gitB('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repoB, 'README.md'), 'another game\n')
  gitB('add', '.')
  gitB('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  s.store.put('projects', { id: 'p-other', companyId: COMPANY, name: 'Other', primaryWorkspace: { cwd: repoB } }, { position: 1 })

  const job = createJob(s.store, COMPANY, { title: 'Move me to the other project', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  const first = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === first.id))
  assert.ok(s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).executionWorkspaceId, 'it was worked in p-game\'s worktree')
  const oldCwd = first.contextSnapshot.cwd

  // No run is on it: moving projects clears the workspace.
  patchJob(s.store, job.id, { projectId: 'p-other' })
  assert.equal(s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).executionWorkspaceId, null)

  // Its next run cuts a fresh worktree in the new project's repo.
  addComment(s.store, job.id, { body: 'Now in the other project.' }, { actor: { user: 'local-board' }, now: NOW + 1000 })
  const second = (await tick(s.store, s.opts())).started[0]
  await until(s, (r) => r.finished.find((f) => f.id === second.id))
  const cwd = second.contextSnapshot.cwd
  assert.ok(cwd.startsWith(repoB), 'a fresh worktree in the new repo: ' + cwd)
  assert.notEqual(cwd, oldCwd)
  assert.equal(execFileSync('git', ['-C', cwd, 'branch', '--show-current']).toString().trim(), 'LH-701-move-me-to-the-other-project')
})

test('a run going on a job keeps its workspace when the job moves projects', async () => {
  const s = studio({ script: 'sleep 20' })
  const repoB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-')), 'other')
  fs.mkdirSync(repoB)
  const gitB = (...args) => execFileSync('git', ['-C', repoB, ...args], { stdio: 'pipe' })
  gitB('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repoB, 'README.md'), 'another game\n')
  gitB('add', '.')
  gitB('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  s.store.put('projects', { id: 'p-other', companyId: COMPANY, name: 'Other', primaryWorkspace: { cwd: repoB } }, { position: 1 })

  const job = createJob(s.store, COMPANY, { title: 'Keep working', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  const run = (await tick(s.store, s.opts())).started[0]
  assert.ok(s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).executionWorkspaceId)

  // A run is on it: the move changes the project but leaves the workspace alone.
  patchJob(s.store, job.id, { projectId: 'p-other' })
  const moved = s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  assert.equal(moved.projectId, 'p-other')
  assert.ok(moved.executionWorkspaceId, 'kept while a run is active')

  const done = await until(s, (r) => r.finished.find((f) => f.id === run.id), 30000)
  assert.equal(done.status, 'succeeded')
})

test('the owner\'s message to a bot goes ahead of the jobs queued for it', async () => {
  const s = studio({ script: 'sleep 1; echo \'{"type":"result","subtype":"success","usage":{}}\'' })
  // A run is going, and two crew jobs queue behind it.
  createJob(s.store, COMPANY, { title: 'Busy', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  createJob(s.store, COMPANY, { title: 'Queued one', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  createJob(s.store, COMPANY, { title: 'Queued two', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  // Then the owner writes in the chat: that wake is the newest.
  const chat = openChat(s.store, COMPANY, 'bot-builder', { actor: { user: 'local-board' } })
  addComment(s.store, chat.id, { body: 'Why no reply?' }, { actor: { user: 'local-board' } })
  // The first run started once the busy one ends is the chat's, though its wake came last.
  await until(s, () => s.store.rows('SELECT id FROM runs').length >= 2, 15000)
  const runs = s.store.objects('SELECT raw FROM runs ORDER BY created_at')
  assert.equal(runs[1].issueId, chat.id, 'the chat runs before the queued jobs')
  await until(s, () => s.store.rows('SELECT id FROM runs').length >= 4 && !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 20000)
})

test('a round that left no commit passes on the commit it was told to start from, not the main line', async () => {
  const { baseOf } = await import('../server/engine/tracks.mjs')
  const store = openStore(':memory:')
  const named = '54accf29aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  store.put('jobs', { id: 'j1', startFrom: named })
  store.put('trip_steps', { id: 's1', tripId: 't1', stepId: 'build', tryNumber: 2, status: 'failed', jobId: 'j1', snapshot: { verdict: 'fail', leaves: {} }, createdAt: new Date().toISOString() })
  assert.equal(baseOf(store, 't1', 'build'), named)
})

test('the health check names a chat whose message waits with no run, and is quiet once it runs', async () => {
  const { answer } = await import('../server/engine/api.mjs')
  const { chatProbe, waitingChats } = await import('../server/lib/health.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-wait-'))
  const file = path.join(dir, 'studio.db')
  const store = openStore(file)
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 1 })
  store.put('agents', { id: 'bot-lead', companyId: COMPANY, name: 'Lead', title: 'Leads', status: 'paused', adapterType: 'claude_local', adapterConfig: {}, runtimeConfig: {} })
  const ask = (method, url, body) => answer(store, { method, url, body }, { dataDir: dir, now: NOW })
  const chat = ask('POST', `/api/companies/${COMPANY}/chats/bot-lead`, {}).body
  ask('POST', `/api/issues/${chat.id}/comments`, { body: 'Are you there?' })
  assert.deepEqual(await waitingChats(file, NOW + 60_000), [], 'a minute is no wait')
  assert.deepEqual(await waitingChats(file, NOW + 12 * 60_000), [{ bot: 'Lead', minutes: 12, why: 'the bot is paused' }])
  const bad = await chatProbe({ waiting: () => waitingChats(file, NOW + 12 * 60_000) }).run()
  assert.equal(bad.state, 'needs_setup')
  assert.match(bad.detail, /Lead \(12 min, the bot is paused\)/)
  for (const wake of store.objects("SELECT raw FROM wakes WHERE status = 'queued'")) store.put('wakes', { ...wake, status: 'claimed' })
  assert.equal((await chatProbe({ waiting: () => waitingChats(file, NOW + 12 * 60_000) }).run()).state, 'ready')
  store.close?.()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a run that failed for want of the network is started again by itself, and waits until a name answers', async () => {
  const { networkProbe, offlineRuns } = await import('../server/lib/health.mjs')
  const flag = path.join(os.tmpdir(), `network-up-${process.pid}-${Date.now()}`)
  const s = studio({ script: `if [ -f "${flag}" ]; then echo '{"type":"result","subtype":"success","result":"Built.","usage":{}}'; else echo "API Error: getaddrinfo EAI_AGAIN api.example.invalid" >&2; exit 1; fi` })
  let up = false
  let asked = 0
  const io = { ...(await import('../server/engine/runner.mjs')).realIo, online: async () => { asked += 1; return up } }
  const turn = () => tick(s.store, { ...s.opts(), io })
  const job = createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const other = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  assert.equal((await turn()).started.length, 2, 'nothing has failed yet: both start')
  assert.equal(asked, 0, 'and the network is not asked about')
  const end = Date.now() + 15000
  let report
  for (;;) { report = await turn(); if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length) break; assert.ok(Date.now() < end); await sleep(80) }
  const failed = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)
  assert.equal(failed.length, 1)
  assert.equal(failed[0].errorCode, 'offline')
  // Each failed run left a wake of its own, and none starts while no name answers.
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued' AND reason = 'retry_after_offline'").length, 2)
  report = await turn()
  assert.equal(report.started.length, 0)
  assert.equal(report.offline, 2)
  assert.ok(asked > 0)
  const file = path.join(s.dir, 'copy.db')
  const seen = { failed: 2, waiting: 2, last: new Date().toISOString() }
  assert.deepEqual(await offlineRuns(file), { failed: 0, waiting: 0, last: '' }, 'no store, nothing counted')
  const row = await networkProbe({ online: async () => false, runs: async () => seen }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /2 runs ended for want of it.*2 runs wait/)
  assert.equal((await networkProbe({ online: async () => true, runs: async () => seen }).run()).state, 'ready')
  // The network is back: both start again by themselves and end well.
  up = true
  fs.writeFileSync(flag, '')
  assert.equal((await turn()).started.length, 2)
  for (;;) { await turn(); if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length) break; assert.ok(Date.now() < end + 15000); await sleep(80) }
  assert.deepEqual(s.store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY started_at', other.id).map((r) => r.status), ['failed', 'succeeded'])
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 0)
  fs.rmSync(flag, { force: true })
})

test('a service that stays unreachable while the network is there is tried three more times on a job, not forever', async () => {
  const s = studio({ script: 'echo "getaddrinfo ENOTFOUND api.example.invalid" >&2; exit 1' })
  const io = { ...(await import('../server/engine/runner.mjs')).realIo, online: async () => true }
  createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const end = Date.now() + 30000
  for (;;) {
    await tick(s.store, { ...s.opts(), io })
    if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length && !s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length) break
    assert.ok(Date.now() < end, 'it stops')
    await sleep(60)
  }
  assert.equal(s.store.rows('SELECT id FROM runs').length, 4, 'the first run and three more')
})

test('the network question is a name lookup, kept for a while, and any one name answering is enough', async () => {
  const { createReach, noNetworkSign } = await import('../server/engine/reach.mjs')
  let asks = 0
  let clock = 0
  const online = createReach({ names: ['a.invalid', 'b.invalid'], keepMs: 1000, now: () => clock, lookup: async (name) => { asks += 1; if (name === 'a.invalid') throw new Error('EAI_AGAIN'); return {} } })
  assert.equal(await online(), true)
  assert.equal(await online(), true)
  assert.equal(asks, 2, 'asked once, then kept')
  clock = 2000
  await online()
  assert.equal(asks, 4)
  assert.equal(await createReach({ names: ['a.invalid'], lookup: async () => { throw new Error('no') } })(), false)
  assert.equal(await createReach({ names: ['a.invalid'], ms: 30, lookup: () => new Promise(() => {}) })(), false, 'a lookup that hangs is a no')
  assert.ok(noNetworkSign('getaddrinfo EAI_AGAIN api.example.invalid'))
  assert.ok(noNetworkSign("API Error: Can't reach the API server"))
  assert.ok(!noNetworkSign('You have hit your usage limit'))
})

test('a run that failed for want of the network is not counted as the bot failing', async () => {
  const { runRow } = await import('../server/lib/crew.mjs')
  const run = { id: 'r1', agentId: 'b', issueId: 'j', status: 'failed', startedAt: '2026-11-12T12:00:00Z', finishedAt: '2026-11-12T12:01:00Z' }
  const jobs = new Map()
  assert.equal(runRow({ ...run, errorCode: 'adapter_failed' }, new Map(), jobs).failed, true)
  assert.equal(runRow({ ...run, errorCode: 'offline' }, new Map(), jobs).failed, false)
  assert.equal(runRow({ ...run, errorCode: 'pace_hold' }, new Map(), jobs).failed, false)
})

test('waiting runs start by their job\'s priority, oldest first among equals, and a long wait lifts a low one', async () => {
  const { startOrder, WAIT_LIFTS_MS } = await import('../server/engine/runner.mjs')
  const s = studio({ script: 'sleep 1; echo \'{"type":"result","subtype":"success","usage":{}}\'' })
  // A run is going; three jobs queue behind it for the same bot, the critical one asked for last.
  createJob(s.store, COMPANY, { title: 'Busy', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  createJob(s.store, COMPANY, { title: 'Medium, first asked', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'medium' })
  createJob(s.store, COMPANY, { title: 'Low', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'low' })
  createJob(s.store, COMPANY, { title: 'Critical, last asked', projectId: 'p-game', assigneeAgentId: 'bot-builder', priority: 'critical' })
  await until(s, () => s.store.rows('SELECT id FROM runs').length >= 4 && !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 30000)
  const titles = s.store.objects('SELECT raw FROM runs ORDER BY created_at').map((run) => s.store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId).title)
  assert.deepEqual(titles, ['Busy', 'Critical, last asked', 'Medium, first asked', 'Low'])
  // The order itself: a low job that has waited three half hours stands ahead of a critical one asked for now.
  const now = Date.parse('2026-12-11T12:00:00Z')
  const asked = (ms) => new Date(now - ms).toISOString()
  assert.ok(startOrder({ wake: { requestedAt: asked(0) }, job: { priority: 'critical' } }, now) < startOrder({ wake: { requestedAt: asked(0) }, job: { priority: 'high' } }, now))
  assert.equal(startOrder({ wake: { requestedAt: asked(0) }, job: {} }, now), startOrder({ wake: { requestedAt: asked(0) }, job: { priority: 'medium' } }, now), 'no priority counts as medium')
  assert.ok(startOrder({ wake: { requestedAt: asked(4 * WAIT_LIFTS_MS) }, job: { priority: 'low' } }, now) < startOrder({ wake: { requestedAt: asked(0) }, job: { priority: 'critical' } }, now))
})

test('a bot kept from pushing cannot push by calling git past the guard: by its full path, by an alias, or to a folder', async () => {
  const { noPushEnv, NO_PUSH } = await import('../server/engine/runner.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-push-'))
  const run = (args, env = {}) => spawnSync('git', args, { cwd: path.join(dir, 'work'), encoding: 'utf8', env: { ...process.env, ...env } })
  spawnSync('git', ['init', '-q', '--bare', path.join(dir, 'remote.git')])
  spawnSync('git', ['init', '-q', path.join(dir, 'work')])
  run(['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one'])
  run(['remote', 'add', 'origin', path.join(dir, 'remote.git')])
  run(['remote', 'add', 'web', 'https://example.invalid/x/y.git'])
  run(['remote', 'add', 'key', 'git@example.invalid:x/y.git'])
  // Settings a run already carries are kept, and the refusal is added after them.
  const env = noPushEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Kept' })
  assert.equal(env.GIT_CONFIG_KEY_0, undefined, 'what was there is not written over')
  const held = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Kept', ...env }
  assert.equal(run(['config', 'user.name'], held).stdout.trim(), 'Kept')
  const branches = () => spawnSync('git', ['--git-dir', path.join(dir, 'remote.git'), 'branch'], { encoding: 'utf8' }).stdout.trim()
  for (const args of [['push', 'origin', 'HEAD:refs/heads/main'], ['push', 'web', 'HEAD:refs/heads/main'], ['push', 'key', 'HEAD:refs/heads/main'], ['push', path.join(dir, 'remote.git'), 'HEAD:refs/heads/main'], ['-c', 'alias.p=push', 'p', 'origin', 'HEAD:refs/heads/main']]) {
    const out = run(args, held)
    assert.notEqual(out.status, 0, args.join(' '))
    assert.match(out.stderr, new RegExp(NO_PUSH.replace('://', '')), args.join(' '))
  }
  assert.equal(branches(), '', 'nothing reached the other repository')
  // Everything but a push is untouched; and with no such settings the same push goes through.
  assert.equal(run(['fetch', 'origin'], held).status, 0)
  assert.equal(run(['push', 'origin', 'HEAD:refs/heads/main']).status, 0)
  assert.match(branches(), /main/)
})

test('a run of a bot that is kept from something carries the no-push settings; a bot kept from nothing does not', async () => {
  const s = studio({})
  const builder = s.store.object('SELECT raw FROM agents WHERE id = ?', 'bot-builder')
  s.store.put('agents', { ...builder, adapterConfig: { ...builder.adapterConfig, mayNot: ['push'] } })
  createJob(s.store, COMPANY, { title: 'Kept from pushing', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  createJob(s.store, COMPANY, { title: 'Kept from nothing', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  const started = (await tick(s.store, s.opts())).started
  assert.equal(started.length, 2)
  const envOf = (agentId) => JSON.parse(fs.readFileSync(path.join(s.dataDir, 'runs', started.find((r) => r.agentId === agentId).id, 'spec.json'), 'utf8')).env
  const kept = envOf('bot-builder')
  assert.equal(kept.GIT_CONFIG_COUNT, '7')
  assert.equal(kept.GIT_CONFIG_KEY_0, 'url.botyard-may-not-push://.pushInsteadOf')
  assert.match(kept.PATH, /guard/)
  assert.equal(envOf('bot-free').GIT_CONFIG_COUNT, undefined)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length, 15000)
})

// ── the free pace is asked before a free run is made (free-pace.mjs) ─────────────────

/** Give the free bot a pace gate, as a yard's crew settings do. */
function withGate(s, gate, more = {}) {
  const bot = s.store.object('SELECT raw FROM agents WHERE id = ?', 'bot-free')
  s.store.put('agents', { ...bot, adapterConfig: { ...bot.adapterConfig, env: { ...bot.adapterConfig.env, BOTYARD_FREE_PACE: gate, ...more } } })
}

test('a free run the pace holds is a queued wake, not a run: no run row, the reason on the wake and the job, started once the gate opens', async () => {
  const { realIo } = await import('../server/engine/runner.mjs')
  const { createPaceAsker, ASK_AGAIN_MS } = await import('../server/engine/free-pace.mjs')
  const read = await import('../server/engine/read.mjs')
  const { paceWaits, paceProbe } = await import('../server/lib/health.mjs')
  const s = studio({ file: true })
  withGate(s, '/yard/free-pace.py', { BOTYARD_CHECKER: '1' })
  let open = false
  const asked = []
  const io = { ...realIo, paceAsk: createPaceAsker({ run: async (gate, kind) => { asked.push([gate, kind]); return open ? { code: 0, out: 'go\n' } : { code: 3, out: 'pacing the free allowance: 117 free starts today, 116 allowed by now of about 300 a day\n' } } }) }
  const turn = (now) => tick(s.store, { ...s.opts(now), io })
  const held = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  const paid = createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const T = Date.now()
  let report = await turn(T)
  // The bot on a paid AI is not the pace's to hold and is never asked about.
  assert.deepEqual(report.started.map((r) => r.issueId), [paid.id])
  assert.deepEqual(asked, [['/yard/free-pace.py', 'check']], 'the gate is asked with the kind the runner would ask with')
  assert.equal(report.paceHeld.length, 1)
  assert.equal(s.store.rows('SELECT id FROM runs WHERE job_id = ?', held.id).length, 0, 'no run was made, so none failed')
  const waiting = s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")
  assert.equal(waiting.length, 1)
  assert.equal(waiting[0].paceHold.since, new Date(T).toISOString())
  assert.match(waiting[0].paceHold.why, /117 free starts today/)
  assert.equal(waiting[0].paceHold.kind, 'check')
  assert.match(read.job(s.store, held.id).paceHold.why, /pacing the free allowance/, 'the job says what it waits for')
  assert.equal(read.job(s.store, paid.id).paceHold, undefined)
  // Turns come every few seconds: a gate that held is not asked again on each of them, and the wake is not rewritten.
  report = await turn(T + 5000)
  assert.equal(asked.length, 1)
  assert.equal(report.paceHeld.length, 1)
  assert.equal(s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")[0].updatedAt, new Date(T).toISOString())
  // What the health check counts while it waits: one wake, for how long, and no run that slept.
  const file = path.join(s.dir, 'studio.db')
  const seen = await paceWaits(file, T + 20 * 60_000)
  assert.deepEqual({ waiting: seen.waiting, longest: seen.longest, asleep: seen.asleep, started: seen.started }, { waiting: 1, longest: 20, asleep: 0, started: 0 })
  let row = await paceProbe({ waits: async () => seen }).run()
  assert.equal(row.state, 'ready')
  assert.match(row.detail, /holds 1 wake, the longest for 20 min \(pacing the free allowance: 117/)
  // The gate opens: the wake starts by itself, its run is told the gate was asked, and how long it waited is kept.
  for (;;) { await turn(T + 6000); if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length) break; await sleep(80) }
  open = true
  const later = T + ASK_AGAIN_MS + 25 * 60_000
  report = await turn(later)
  assert.deepEqual(report.started.map((r) => r.issueId), [held.id])
  assert.equal(report.paceHeld, undefined)
  const started = s.store.object('SELECT raw FROM wakes WHERE id = ?', waiting[0].id)
  assert.equal(started.status, 'claimed')
  assert.equal(started.paceHold.until, new Date(later).toISOString())
  assert.equal(read.job(s.store, held.id).paceHold, undefined)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  const ran = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', held.id)
  assert.equal(ran.length, 1)
  assert.match(fs.readFileSync(path.join(os.tmpdir(), `env-${ran[0].id}.txt`), 'utf8'), /^BOTYARD_FREE_PACE_ASKED=1$/m)
  const after = await paceWaits(file, later + 60_000)
  assert.deepEqual({ waiting: after.waiting, started: after.started, waited: after.waited, longestStarted: after.longestStarted }, { waiting: 0, started: 1, waited: 26, longestStarted: 26 })
  row = await paceProbe({ waits: async () => after }).run()
  assert.match(row.detail, /No wake waits for the free pace\. In the last 24 hours 1 held wake started after waiting 26 min in all/)
  // A run that still slept inside itself and ended held is the fault this row is for.
  row = await paceProbe({ waits: async () => ({ ...after, asleep: 3, asleepHours: 2.2 }) }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /3 free runs slept inside the run and ended held by the pace in the last 24 hours \(2\.2 run-hours\)/)
  assert.deepEqual(await paceWaits(path.join(s.dir, 'none.db')), { waiting: 0, longest: 0, why: '', started: 0, waited: 0, longestStarted: 0, asleep: 0, asleepHours: 0, noModel: 0, resting: 0, restingLongest: 0 })
})

test('the pace gate is a real script: it holds every free wake of a kind with one question, counts each start once, and never holds the owner\'s chat', async () => {
  const { realIo } = await import('../server/engine/runner.mjs')
  const { createPaceAsker, paceKind, paceGateOf } = await import('../server/engine/free-pace.mjs')
  const s = studio({ limit: 3 })
  // A gate with the contract a yard's own has: exit 3 and a line to hold, exit 0 to go, a start written down on --grant.
  const gate = path.join(s.dir, 'gate.py')
  const flag = path.join(s.dir, 'hold')
  const ledger = path.join(s.dir, 'starts.txt')
  fs.writeFileSync(gate, `import os, sys\nif os.path.exists(${JSON.stringify(flag)}):\n    print('pacing the free allowance: the share is spent')\n    sys.exit(3)\nif '--grant' in sys.argv:\n    open(${JSON.stringify(ledger)}, 'a').write(sys.argv[sys.argv.index('--kind') + 1] + '\\n')\nprint('go')\n`)
  fs.writeFileSync(flag, '')
  withGate(s, gate)
  const io = { ...realIo, paceAsk: createPaceAsker() }
  const turn = (now) => tick(s.store, { ...s.opts(now), io })
  const jobs = ['One', 'Two'].map((title) => createJob(s.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: 'bot-free' }))
  const chat = openChat(s.store, COMPANY, 'bot-free')
  addComment(s.store, chat.id, { body: 'Are you there?' }, { actor: { user: 'local-board' } })
  const T = Date.now()
  let report = await turn(T)
  assert.deepEqual(report.started.map((r) => r.issueId), [chat.id], 'the owner\'s word is not held by the pace')
  assert.equal(report.paceHeld.length, 2)
  assert.ok(report.paceHeld.every((h) => h.why === 'pacing the free allowance: the share is spent'))
  assert.equal(fs.existsSync(ledger), false, 'a hold records no start, and neither does the chat')
  assert.equal(s.store.rows('SELECT id FROM runs WHERE job_id IN (?, ?)', jobs[0].id, jobs[1].id).length, 0)
  for (;;) { await turn(T + 1000); if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length) break; await sleep(80) }
  fs.rmSync(flag)
  report = await turn(T + 60_000)
  assert.equal(report.started.length, 2)
  assert.equal(fs.readFileSync(ledger, 'utf8'), 'build\nbuild\n', 'each start is recorded once, by the engine')
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  assert.equal(s.store.rows("SELECT id FROM runs WHERE error_code IS NOT NULL").length, 0)
  // A gate that is missing or breaks lets the run go, as the runner's own check does.
  assert.equal(await createPaceAsker()(path.join(s.dir, 'no-gate.py'), 'build'), '')
  fs.writeFileSync(gate, 'import sys\nsys.exit(1)\n')
  assert.equal(await createPaceAsker()(gate, 'build'), '')
  // The kind is read the way crew/free-runner.py reads it, and only a free-model bot with a gate has one.
  assert.deepEqual([{}, { BOTYARD_CHECKER: '1' }, { BOTYARD_FREE_TIER: 'light' }, { BOTYARD_PACE_KIND: 'scout', BOTYARD_CHECKER: '1' }, { BOTYARD_PACE_KIND: 'nonsense' }].map(paceKind), ['build', 'check', 'scout', 'scout', 'build'])
  assert.equal(paceGateOf({ adapterType: 'claude_local' }, { BOTYARD_FREE_PACE: gate }), null)
  assert.equal(paceGateOf({ adapterType: 'opencode_local' }, {}), null)
})

test('after a run found no free model, free runs of that kind rest and then one goes first: no run is spent asking the same models again', async () => {
  const read = await import('../server/engine/read.mjs')
  const { paceWaits, paceProbe } = await import('../server/lib/health.mjs')
  const { MODEL_REST_MS } = await import('../server/engine/free-pace.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-model-'))
  const [out, slow] = [path.join(dir, 'out'), path.join(dir, 'slow')]
  const s = studio({ limit: 3, file: true, script: `if [ -e ${out} ]; then echo "No free model answers now: each one asked was busy or did not reply (2 asked)." >&2; exit 1; fi\nwhile [ -e ${slow} ]; do sleep 0.1; done\n${DONE}` })
  fs.writeFileSync(out, '')
  const first = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  await tick(s.store, s.opts())
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  const ended = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', first.id)[0]
  assert.equal(ended.errorCode, 'no_free_model')
  const F = Date.parse(ended.finishedAt)
  const jobs = ['One', 'Two'].map((title) => createJob(s.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: 'bot-free' }))
  const paid = createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const freeRuns = () => s.store.rows("SELECT r.id FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.adapter_type = 'opencode_local'").length
  const waiting = () => s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")
  // Inside the rest nothing free starts: the wakes stay queued, saying what they wait for. A paid bot is not held.
  let report = await tick(s.store, s.opts(F + 60_000))
  assert.deepEqual(report.started.map((r) => r.issueId), [paid.id])
  assert.equal(report.modelHeld.length, waiting().length)
  assert.ok(report.modelHeld.length >= 2)
  assert.equal(freeRuns(), 1, 'no run was made to ask the same models again')
  const held = waiting().find((wake) => wake.payload.issueId === jobs[0].id)
  assert.equal(held.paceHold.for, 'model')
  assert.match(held.paceHold.why, /^no free model answered at \d\d:\d\d UTC; free runs of this kind wait until \d\d:\d\d UTC$/)
  assert.deepEqual(read.job(s.store, jobs[0].id).paceHold, { since: new Date(F + 60_000).toISOString(), why: held.paceHold.why, for: 'model' })
  const seen = await paceWaits(path.join(s.dir, 'studio.db'), F + 5 * 60_000)
  assert.deepEqual({ waiting: seen.waiting, resting: seen.resting, restingLongest: seen.restingLongest, noModel: seen.noModel }, { waiting: 0, resting: report.modelHeld.length, restingLongest: 5, noModel: 1 })
  const row = await paceProbe({ waits: async () => seen }).run()
  assert.equal(row.state, 'ready')
  assert.match(row.detail, /wakes wait for a free model after such an ending, the longest for 5 min; no run is spent asking again\./)
  // The rest is over: one run goes first, and the others wait for it instead of all asking at once.
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  fs.rmSync(out)
  fs.writeFileSync(slow, '')
  const queuedBefore = waiting().length
  report = await tick(s.store, s.opts(F + MODEL_REST_MS + 1000))
  assert.equal(report.started.length, 1)
  assert.equal(report.modelHeld.length, queuedBefore - 1)
  assert.match(report.modelHeld[0].why, /one run asks the models first \(since \d\d:\d\d UTC\)$/)
  assert.equal(freeRuns(), 2)
  // It got a model and ended well: the others start.
  fs.rmSync(slow)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  assert.equal(s.store.rows("SELECT id FROM runs WHERE status = 'succeeded'").length >= 2, true)
  report = await tick(s.store, s.opts(F + MODEL_REST_MS + 2000))
  assert.equal(report.modelHeld, undefined)
  assert.equal(waiting().length, 0)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
})

test('the rest after a no-model ending: ten minutes for that kind, then one run first, over once a run has a model', async () => {
  const { modelRest, MODEL_REST_MS, MODEL_TASTE_MS } = await import('../server/engine/free-pace.mjs')
  const T = Date.parse('2026-12-11T14:05:00Z')
  const at = (ms) => new Date(T + ms).toISOString()
  const none = { startedAt: at(-300_000), finishedAt: at(0), code: 'no_free_model' }
  assert.equal(modelRest([], T), '')
  assert.equal(modelRest([{ startedAt: at(-60_000), finishedAt: at(0), code: 'adapter_failed' }, { startedAt: at(-60_000), finishedAt: null, code: null }], T + 1000), '')
  assert.equal(modelRest([none], T + 1000), 'no free model answered at 14:05 UTC; free runs of this kind wait until 14:15 UTC')
  assert.equal(modelRest([none], T + MODEL_REST_MS), '', 'the rest is over: the next run goes')
  // That run is the one that asks first; a run already going before the ending says nothing about a model being free.
  const first = { startedAt: at(MODEL_REST_MS), finishedAt: null, code: null }
  const older = { startedAt: at(-3600_000), finishedAt: null, code: null }
  assert.equal(modelRest([none, older, first], T + MODEL_REST_MS + 5000), 'no free model answered at 14:05 UTC; one run asks the models first (since 14:15 UTC)')
  assert.equal(modelRest([none, older], T + MODEL_REST_MS + 5000), '')
  // It has worked past the time the asking takes, or succeeded: it has a model, the others go.
  assert.equal(modelRest([none, first], T + MODEL_REST_MS + MODEL_TASTE_MS), '')
  assert.equal(modelRest([none, { ...first, finishedAt: at(MODEL_REST_MS + 30_000), status: 'succeeded' }], T + MODEL_REST_MS + 31_000), '')
  // An ending over an hour old holds nothing, whatever started since.
  assert.equal(modelRest([none, { startedAt: at(2 * 3600_000), finishedAt: null, code: null }], T + 2 * 3600_000 + 5000), '')
  // It found none either: a new rest from its ending.
  assert.equal(modelRest([none, { ...first, finishedAt: at(MODEL_REST_MS + 120_000), code: 'no_free_model' }], T + MODEL_REST_MS + 130_000), 'no free model answered at 14:17 UTC; free runs of this kind wait until 14:27 UTC')
})

test('a first run that died soon is a new rest, whatever its code: three sequences where seven waiting runs started together', async () => {
  const { modelRest } = await import('../server/engine/free-pace.mjs')
  const at = (clock) => `2026-12-25T${clock}Z`
  const run = (from, to, code, status = 'failed') => ({ startedAt: at(from), finishedAt: at(to), code, status })
  for (const [died, burst, until] of [['22:42:20', '22:44:02', '22:52'], ['23:05:52', '23:08:17', '23:15'], ['23:19:04', '23:21:18', '23:29']]) {
    const before = new Date(Date.parse(at(died)) - 11 * 60_000).toISOString().slice(11, 19)
    const none = run(before, before, 'no_free_model')
    const first = run(new Date(Date.parse(at(died)) - 30_000).toISOString().slice(11, 19), died, 'adapter_failed')
    assert.equal(modelRest([none, first], Date.parse(at(burst))), `the free run that went first at ${died.slice(0, 5)} UTC failed before it had worked; free runs of this kind wait until ${until} UTC`)
  }
})

test('after a no-model ending only success or MODEL_TASTE_MS of work frees the others; a cancelled run changes nothing', async () => {
  const { modelRest, MODEL_REST_MS: REST, MODEL_TASTE_MS: TASTE } = await import('../server/engine/free-pace.mjs')
  const T = Date.parse('2026-12-11T14:05:00Z')
  const at = (ms) => new Date(T + ms).toISOString()
  const run = (from, to, code, status = 'failed') => ({ startedAt: at(from), finishedAt: to === null ? null : at(to), code, status })
  const none = run(-300_000, 0, 'no_free_model')
  const after = (runs, ms) => modelRest([none, ...runs], T + ms)
  for (const code of ['adapter_failed', 'provider_quota', 'timeout']) assert.match(after([run(REST, REST + 30_000, code)], REST + 31_000), /failed before it had worked/, code)
  assert.equal(after([run(REST, REST + 30_000, null, 'succeeded')], REST + 31_000), '', 'it succeeded')
  assert.equal(after([run(REST, REST + TASTE, 'adapter_failed')], REST + TASTE + 1000), '', 'it worked, then failed')
  const cancelled = run(REST, REST + 30_000, 'cancelled', 'cancelled')
  assert.equal(after([cancelled], REST + 31_000), '', 'the rest is over and it says nothing: another goes first')
  assert.match(after([run(60_000, 90_000, 'cancelled', 'cancelled')], 120_000), /^no free model answered at 14:05 UTC; free runs of this kind wait until 14:15 UTC$/)
  assert.match(after([cancelled, run(REST + 60_000, null, null, 'running')], REST + 61_000), /one run asks the models first/)
  // One run has a model and is still working: another run failing on its own account rests nothing.
  const working = run(REST, null, null, 'running')
  assert.equal(after([working, run(REST + TASTE + 1000, REST + TASTE + 30_000, 'adapter_failed')], REST + TASTE + 31_000), '')
})

test('one hour with seven waiting free jobs and no model answering makes at most six free starts, and the first success frees the rest', async () => {
  const { modelRest } = await import('../server/engine/free-pace.mjs')
  const T = Date.parse('2026-12-11T14:00:00Z')
  const TICK = 5000
  const runs = [{ startedAt: new Date(T - 30_000).toISOString(), finishedAt: new Date(T).toISOString(), code: 'no_free_model', status: 'failed' }]
  // As the engine's tick: each waiting wake asks in turn and a start is seen by the next. A job whose run ended waits again.
  const tick = (now) => {
    let started = 0
    for (let waiting = 7 - runs.filter((r) => !r.finishedAt).length; waiting > 0; waiting -= 1) {
      if (modelRest(runs, now)) continue
      runs.push({ startedAt: new Date(now).toISOString(), finishedAt: null, code: null, status: 'running' })
      started += 1
    }
    return started
  }
  const end = (now, code, status) => { for (const r of runs) if (!r.finishedAt && now - Date.parse(r.startedAt) >= 30_000) Object.assign(r, { finishedAt: new Date(now).toISOString(), code, status }) }
  let starts = 0
  let now = T
  for (; now < T + 3600_000; now += TICK) { end(now, 'adapter_failed', 'failed'); starts += tick(now) }
  console.log(`free starts in one hour: ${starts}`)
  assert.ok(starts > 0 && starts <= 6, `${starts} free starts in an hour`)
  // The models are back: the next run that goes first succeeds, and the others start in the tick after it ends.
  for (; runs.every((r) => r.finishedAt); now += TICK) tick(now)
  end(now + 30_000, null, 'succeeded')
  assert.equal(tick(now + 30_000 + TICK), 7)
})

test('a run that ended because no free model answered has its own code, and is not counted as the bot failing', async () => {
  const { runRow } = await import('../server/lib/crew.mjs')
  const { KEPT_CODES, NO_FREE_MODEL } = await import('../server/engine/names.mjs')
  for (const said of ["No free model answers now: each one asked was busy or did not reply (2 asked). Free models come back by themselves.", 'Every free model is out now; this run stops and is woken again when one answers.']) {
    const s = studio({ script: `echo "${said}" >&2; exit 1` })
    const job = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
    await tick(s.store, s.opts())
    await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
    const [run] = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)
    assert.equal(run.status, 'failed')
    assert.equal(run.errorCode, 'no_free_model')
    assert.match(run.error, /free model/)
    assert.equal(runRow(run, new Map(), new Map()).failed, false)
  }
  // Any other failure of a free run is still the adapter's.
  const s = studio({ script: 'echo "Too Many Requests" >&2; exit 1' })
  const job = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  await tick(s.store, s.opts())
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  assert.equal(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)[0].errorCode, 'adapter_failed')
  assert.equal(NO_FREE_MODEL, 'no_free_model')
  assert.deepEqual(KEPT_CODES, ['pace_hold', 'offline', 'no_free_model', 'provider_quota'])
})

test('a job\'s folder gets minutes to be checked out, and a checkout cut short leaves nothing for the next try to take for whole', async () => {
  // One yard, one afternoon: a project of 4 GB took more than git's minute to check out on a busy computer, so five
  // runs in a row failed before they started, and each left half a folder behind.
  const s = studio()
  const job = createJob(s.store, COMPANY, { title: 'A large checkout', projectId: 'p-game', assigneeAgentId: 'bot-builder' }, { now: NOW })
  const read = () => s.store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  const asked = []
  let repo = ''
  const cutShort = {
    ...realIo,
    git: async (cwd, args, options = {}) => {
      if (args[0] !== 'worktree' || args[1] !== 'add') return realIo.git(cwd, args, options)
      asked.push(options.timeout)
      repo = cwd
      // git got as far as making the branch and half the folder, and was stopped.
      await realIo.git(cwd, args, options)
      const dir = args.find((a) => path.isAbsolute(a))
      fs.rmSync(path.join(dir, 'README.md'), { force: true })
      throw Object.assign(new Error('Command failed: git worktree add'), { killed: true, signal: 'SIGTERM' })
    },
  }
  await assert.rejects(() => workspaceFor(s.store, read(), { io: cutShort }), /Command failed/)
  assert.deepEqual(asked, [FOLDER_SETUP_MS])
  assert.ok(FOLDER_SETUP_MS >= 10 * 60_000, 'minutes, not git\'s usual one')
  const trees = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
  assert.equal(trees.split('\n').filter((l) => l.startsWith('worktree ')).length, 1, `only the main checkout is left: ${trees}`)
  assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', `${job.identifier}-*`], { encoding: 'utf8' }).trim(), '', 'the branch the try made is gone')
  // The next try checks the whole folder out, on a branch of the same name.
  const ws = await workspaceFor(s.store, read())
  assert.ok(fs.existsSync(path.join(ws.cwd, 'README.md')), `the folder is whole: ${fs.readdirSync(ws.cwd)}`)
  assert.equal(execFileSync('git', ['-C', ws.cwd, 'status', '--porcelain'], { encoding: 'utf8' }).trim(), '')
})

test('a run that found no free model leaves one retry wake on an open job, none on a finished one, and none past the cap, which the job says needs a manual Retry', async () => {
  const read = await import('../server/engine/read.mjs')
  const { MOST_NO_MODEL_RETRIES } = await import('../server/engine/model-wait.mjs')
  const { MODEL_REST_MS } = await import('../server/engine/free-pace.mjs')
  const hold = path.join(os.tmpdir(), `no-model-hold-${process.pid}-${Date.now()}`)
  fs.writeFileSync(hold, '')
  const s = studio({ limit: 4, script: `while [ -e ${hold} ]; do sleep 0.1; done\necho "No free model answers now: each one asked was busy or did not reply (1 asked)." >&2; exit 1` })
  const make = (title) => createJob(s.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: 'bot-free' })
  const [open, closed, capped] = ['Check the story', 'Closed check', 'Hopeless check'].map(make)
  // The third job has had its tries already: its newest endings in a row are all this one.
  for (let n = 0; n < MOST_NO_MODEL_RETRIES; n += 1) {
    const at = new Date(NOW - 3_600_000 + n * 1000).toISOString()
    s.store.put('runs', { id: `old-${n}`, companyId: COMPANY, agentId: 'bot-free', issueId: capped.id, status: 'failed', errorCode: 'no_free_model', createdAt: at, startedAt: at, finishedAt: at, updatedAt: at })
  }
  const queued = (id) => s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload.issueId === id)
  assert.equal((await tick(s.store, s.opts())).started.length, 3)
  // One job is finished while its run is still going.
  s.store.put('jobs', { ...s.store.object('SELECT raw FROM jobs WHERE id = ?', closed.id), status: 'done' })
  fs.rmSync(hold)
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  const ended = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', open.id)[0]
  assert.equal(ended.errorCode, 'no_free_model')
  assert.deepEqual(queued(open.id).map((w) => w.reason), ['retry_after_no_free_model'])
  // The job says what it waits for, and when the next try is allowed.
  const wait = read.job(s.store, open.id).modelWait
  assert.equal(wait.for, 'model')
  const endedAt = s.store.row('SELECT finished_at AS at FROM runs WHERE job_id = ?', open.id).at
  // The ending is booked a moment after the run row's own stamp: the try is allowed ten minutes on, give or take that moment.
  assert.ok(Math.abs(Date.parse(wait.retryAt) - (Date.parse(endedAt) + MODEL_REST_MS)) < 5000, wait.retryAt)
  assert.equal(queued(closed.id).length, 0, 'a finished job is not woken')
  assert.equal(read.job(s.store, closed.id).modelWait, undefined)
  // After the cap no wake is left, and the job says a Retry is up to the owner.
  assert.equal(queued(capped.id).length, 0, 'the seventh ending in a row asks no more by itself')
  const manual = read.job(s.store, capped.id).modelWait
  assert.equal(manual.retry, 'manual')
  assert.equal(manual.retryAt, undefined)
})

test('Retry now queues one wake that goes ahead of the free-model rest, a second press adds none, and a live or finished job is refused plainly', async () => {
  const { retryJob } = await import('../server/engine/model-wait.mjs')
  const { MODEL_REST_MS } = await import('../server/engine/free-pace.mjs')
  const s = studio({ limit: 3, script: 'echo "No free model answers now: each one asked was busy or did not reply (1 asked)." >&2; exit 1' })
  const job = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  await tick(s.store, s.opts())
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  const F = Date.parse(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)[0].finishedAt)
  const wakes = () => s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload.issueId === job.id)
  // Inside the rest the automatic retry waits.
  assert.equal((await tick(s.store, s.opts(F + 60_000))).started.length, 0)
  assert.equal(wakes().length, 1)
  // Retry now: the same one wake, without the hold, and it starts at once.
  assert.deepEqual(retryJob(s.store, job.id, { now: F + 61_000 }), { ok: true })
  assert.deepEqual(retryJob(s.store, job.id, { now: F + 62_000 }), { ok: true }, 'a second press')
  assert.equal(wakes().length, 1)
  assert.equal(wakes()[0].payload.ownerAsked, true)
  assert.equal(wakes()[0].paceHold, undefined)
  assert.equal((await tick(s.store, s.opts(F + 63_000))).started.length, 1)
  assert.ok(F + 63_000 < F + MODEL_REST_MS)
  // While its run is live it is refused, and so is a finished job.
  assert.throws(() => retryJob(s.store, job.id), (err) => err instanceof Refused && err.status === 409 && /run is going/.test(err.message))
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  patchJob(s.store, job.id, { status: 'done' })
  assert.throws(() => retryJob(s.store, job.id), (err) => err instanceof Refused && err.status === 409 && /finished/.test(err.message))
  // With no wake waiting (the cap was reached) it queues a fresh on_demand one.
  const again = createJob(s.store, COMPANY, { title: 'Another check', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  for (const w of s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'")) s.store.put('wakes', { ...w, status: 'cancelled' })
  retryJob(s.store, again.id)
  const [made] = s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload.issueId === again.id)
  assert.equal(made.reason, 'on_demand')
  assert.equal(made.payload.forceFreshSession, false)
})

/** What Codex says when its limit is used up, as its JSON lines, from a stand-in tool. */
const CODEX_LIMIT = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:13 PM."
const codexRefuses = `cat > /dev/null
cat <<'LINES'
{"type":"thread.started","thread_id":"t-1"}
{"type":"turn.started"}
{"type":"error","message":"${CODEX_LIMIT}"}
{"type":"turn.failed","error":{"message":"${CODEX_LIMIT}"}}
LINES
exit 1`

/** A bot on Codex beside the studio's own two, with the same stand-in tool. */
function codexBot(s, id = 'bot-codex') {
  const builder = s.store.object('SELECT raw FROM agents WHERE id = ?', 'bot-builder')
  s.store.put('agents', { ...builder, id, name: 'Lead', adapterType: 'codex_local' })
  return id
}

/** Ticks at one fake moment until no run is going. */
async function settle(s, now) {
  const end = Date.now() + 10000
  for (;;) {
    await tick(s.store, s.opts(now))
    if (!s.store.rows("SELECT id FROM runs WHERE status = 'running'").length) return
    assert.ok(Date.now() < end, 'the run did not end in time')
    await sleep(80)
  }
}

test('a run Codex refused for its limit is booked provider_quota and leaves one wake that starts after the time Codex named', async () => {
  const { KEPT_CODES, PROVIDER_QUOTA } = await import('../server/engine/names.mjs')
  const { runRow } = await import('../server/lib/crew.mjs')
  const flag = path.join(os.tmpdir(), `limit-reset-${process.pid}-${Date.now()}`)
  const s = studio({ script: `if [ -f "${flag}" ]; then cat > /dev/null; echo '{"type":"turn.completed","usage":{}}'; exit 0; fi\n${codexRefuses}` })
  const bot = codexBot(s)
  // Eight in the evening, this computer's time: Codex said "try again at 9:13 PM".
  const T = new Date(2026, 10, 12, 20, 0).getTime()
  const reset = new Date(2026, 10, 12, 21, 13).getTime()
  const job = createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: bot }, { now: T })
  assert.equal((await tick(s.store, s.opts(T))).started.length, 1)
  await settle(s, T)
  const [run] = s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'provider_quota')
  assert.equal(PROVIDER_QUOTA, 'provider_quota')
  assert.ok(KEPT_CODES.includes(PROVIDER_QUOTA))
  assert.equal(runRow(run, new Map(), new Map()).failed, false, 'not counted as the bot failing')
  const queued = () => s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload.issueId === job.id)
  assert.equal(queued().length, 1)
  const [wake] = queued()
  assert.equal(wake.reason, 'retry_after_limit')
  assert.equal(wake.payload.failedRunId, run.id)
  assert.equal(Date.parse(wake.payload.notBefore), reset)
  // Before the reset it waits, and says why in plain words.
  const before = await tick(s.store, s.opts(reset - 60_000))
  assert.equal(before.started.length, 0)
  assert.equal(before.limitHeld[0].why, 'Codex is out of its limit: this job runs again at 21:13')
  assert.equal(queued()[0].paceHold.for, 'limit')
  // After it, the job starts again by itself, and the run goes well.
  fs.writeFileSync(flag, '')
  assert.equal((await tick(s.store, s.opts(reset + 60_000))).started.length, 1)
  await settle(s, reset + 60_000)
  assert.deepEqual(s.store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY started_at', job.id).map((r) => r.status), ['failed', 'succeeded'])
  assert.equal(queued().length, 0)
  fs.rmSync(flag, { force: true })
})

test('another job woken for a bot whose AI named its reset waits for that time, then starts', async () => {
  const flag = path.join(os.tmpdir(), `limit-other-${process.pid}-${Date.now()}`)
  const s = studio({ script: `if [ -f "${flag}" ]; then cat > /dev/null; echo '{"type":"turn.completed","usage":{}}'; exit 0; fi\n${codexRefuses}` })
  const bot = codexBot(s)
  const T = new Date(2026, 10, 12, 20, 0).getTime()
  const reset = new Date(2026, 10, 12, 21, 13).getTime()
  createJob(s.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: bot }, { now: T })
  assert.equal((await tick(s.store, s.opts(T))).started.length, 1)
  await settle(s, T)
  // A scan or a new job wakes the bot for another job before the reset: no run that would be refused again.
  const other = createJob(s.store, COMPANY, { title: 'Paint the lamp', projectId: 'p-game', assigneeAgentId: bot }, { now: T + 60_000 })
  const before = await tick(s.store, s.opts(T + 120_000))
  assert.equal(before.started.length, 0, 'no second refused run')
  assert.equal(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', other.id).length, 0)
  assert.equal(before.limitHeld[0].why, 'Codex is out of its limit: this job runs again at 21:13')
  fs.writeFileSync(flag, '')
  await tick(s.store, s.opts(reset + 60_000))
  await settle(s, reset + 60_000)
  assert.deepEqual(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', other.id).map((r) => r.status), ['succeeded'])
  fs.rmSync(flag, { force: true })
})

test('a second limit refusal leaves no second wake, the cap stops the retries with one comment, and a closed job gets none', async () => {
  const { MOST_LIMIT_RETRIES } = await import('../server/engine/limit-refusal.mjs')
  const hold = path.join(os.tmpdir(), `limit-hold-${process.pid}-${Date.now()}`)
  fs.writeFileSync(hold, '')
  const s = studio({ limit: 4, script: `while [ -e ${hold} ]; do sleep 0.1; done\n${codexRefuses}` })
  const bot = codexBot(s)
  const T = new Date(2026, 10, 12, 20, 0).getTime()
  const make = (title) => createJob(s.store, COMPANY, { title, projectId: 'p-game', assigneeAgentId: bot }, { now: T })
  const [open, closed, capped] = ['Build the pier', 'Closed build', 'Hopeless build'].map(make)
  for (let n = 0; n < MOST_LIMIT_RETRIES; n += 1) {
    const at = new Date(T - 3_600_000 + n * 1000).toISOString()
    s.store.put('runs', { id: `old-${n}`, companyId: COMPANY, agentId: bot, issueId: capped.id, status: 'failed', errorCode: 'provider_quota', createdAt: at, startedAt: at, finishedAt: at, updatedAt: at })
  }
  const queued = (id) => s.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload.issueId === id)
  assert.equal((await tick(s.store, s.opts(T))).started.length, 3)
  s.store.put('jobs', { ...s.store.object('SELECT raw FROM jobs WHERE id = ?', closed.id), status: 'done' })
  // A comment on the open job while its run goes queues a wake of its own: the refusal adds none beside it.
  addComment(s.store, open.id, { body: 'Mind the tide.' }, { now: T })
  assert.equal(queued(open.id).length, 1)
  fs.rmSync(hold)
  await settle(s, T)
  assert.equal(queued(open.id).length, 1, 'one wake, not two')
  assert.equal(queued(closed.id).length, 0, 'a finished job is not woken')
  assert.equal(queued(capped.id).length, 0, 'past the cap no wake is left')
  const said = () => s.store.objects('SELECT raw FROM comments WHERE job_id = ?', capped.id).map((c) => c.body)
  assert.equal(said().length, 1)
  assert.match(said()[0], /^Codex refused the last 7 runs .*press Retry/)
  // The engine's own wake, refused again after its reset, leaves one wake again and never two. Codex said 9:13 PM, so a
  // new job waits for it (the refusal above), and the second refusal at 9:14 PM names 9:13 PM of the next day.
  const reset = new Date(2026, 10, 12, 21, 13).getTime()
  const again = make('Second try')
  assert.equal((await tick(s.store, s.opts(T))).started.length, 0, 'held until the reset Codex named')
  const ranOf = (id) => s.store.objects('SELECT raw FROM runs WHERE job_id = ?', id).length
  await tick(s.store, s.opts(reset + 60_000))
  await settle(s, reset + 60_000)
  assert.equal(ranOf(again.id), 1)
  assert.equal(queued(again.id).length, 1)
  const later = new Date(2026, 10, 13, 21, 14).getTime()
  await tick(s.store, s.opts(later))
  await settle(s, later)
  assert.equal(queued(again.id).length, 1)
  assert.equal(queued(again.id)[0].reason, 'retry_after_limit')
  assert.equal(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', again.id).length, 2)
})

test('a free model refusing, an offline run and a plain failure keep their own codes; a limit wake goes at once after Retry or a move to another AI', async () => {
  const { hold: holdOf } = await import('../server/engine/runner.mjs')
  // A free bot's tool saying the same words is not a paid limit: free models have their own rest.
  const s = studio({ script: `echo "You've hit your usage limit" >&2; exit 1` })
  const job = createJob(s.store, COMPANY, { title: 'Check the story', projectId: 'p-game', assigneeAgentId: 'bot-free' })
  await tick(s.store, s.opts())
  await until(s, () => !s.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  assert.equal(s.store.objects('SELECT raw FROM runs WHERE job_id = ?', job.id)[0].errorCode, 'adapter_failed')
  assert.equal(s.store.objects("SELECT raw FROM wakes WHERE reason = 'retry_after_limit'").length, 0)
  // A paid bot off the network is offline, not out of its limit.
  const off = studio({ script: 'echo "API Error: getaddrinfo EAI_AGAIN api.example.invalid" >&2; exit 1' })
  const offJob = createJob(off.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  const io = { ...realIo, online: async () => false }
  await tick(off.store, { ...off.opts(), io })
  for (const end = Date.now() + 10000; off.store.rows("SELECT id FROM runs WHERE status = 'running'").length; await sleep(80)) { await tick(off.store, { ...off.opts(), io }); assert.ok(Date.now() < end) }
  assert.equal(off.store.objects('SELECT raw FROM runs WHERE job_id = ?', offJob.id)[0].errorCode, 'offline')
  assert.deepEqual(off.store.objects("SELECT raw FROM wakes WHERE status = 'queued'").map((w) => w.reason), ['retry_after_offline'])
  // A paid bot's other failure is still the adapter's.
  const plain = studio({ script: 'echo "Something broke" >&2; exit 1' })
  const plainJob = createJob(plain.store, COMPANY, { title: 'Build the pier', projectId: 'p-game', assigneeAgentId: 'bot-builder' })
  await tick(plain.store, plain.opts())
  await until(plain, () => !plain.store.rows("SELECT id FROM runs WHERE status = 'running'").length)
  assert.equal(plain.store.objects('SELECT raw FROM runs WHERE job_id = ?', plainJob.id)[0].errorCode, 'adapter_failed')
  // A held limit wake: moved to another AI it goes; the owner's Retry lets it go too, and so does the reset.
  const agent = { ...s.store.object('SELECT raw FROM agents WHERE id = ?', 'bot-builder'), adapterType: 'codex_local' }
  const paid = createJob(s.store, COMPANY, { title: 'Build the jetty', projectId: 'p-game' })
  const wake = { id: 'w-1', reason: 'retry_after_limit', payload: { issueId: paid.id, notBefore: new Date(NOW + 3_600_000).toISOString(), limitAi: 'Codex', limitOn: 'codex_local' } }
  assert.match(holdOf(s.store, wake, agent, paid, { now: NOW }).wait, /^Codex is out of its limit: this job runs again at /)
  assert.equal(holdOf(s.store, wake, { ...agent, adapterType: 'gemini_local' }, paid, { now: NOW }).wait, undefined, 'moved to Gemini: no wait')
  assert.equal(holdOf(s.store, { ...wake, payload: { ...wake.payload, ownerAsked: true } }, agent, paid, { now: NOW }).wait, undefined, 'Retry: no wait')
  assert.equal(holdOf(s.store, wake, agent, paid, { now: NOW + 3_600_001 }).wait, undefined, 'after the reset: no wait')
})
