import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { tick } from '../server/engine/runner.mjs'
import { jobs as listJobs } from '../server/engine/read.mjs'
import {
  CASE_FORMAT, finishReplay, askReplays, caseFromJob, caseProblem, checkCase, defaultSet, forReplay, listCases, noticeChanges, readResults,
  replaysToGrade, requestsDir, askRechecks, setupInstructions, startReplay, takeRequests, testCommand, tickEvals, writeCase,
} from '../server/engine/evals.mjs'
import { botEvals, evalBlocks, evalBoard } from '../server/engine/eval-board.mjs'
import { crewBlocks, evalStatus } from '../server/lib/status-crew.mjs'

const NOW = Date.parse('2026-12-02T15:00:00Z')
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim()

/** A repository where a job fixed `add` on a branch, with a test, and was merged as "Merge: <title>". */
function yard({ bot = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'))
  const repo = path.join(root, 'repo')
  const dataDir = path.join(root, 'home')
  fs.mkdirSync(repo)
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  // The run's boundary is the boundary's own tests' business: here every command runs plainly.
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ bounded: false }))
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'lib.mjs'), 'export const add = (a, b) => a - b\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'start')
  const start = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-qb', 'LH-7-adds-right')
  fs.writeFileSync(path.join(repo, 'lib.mjs'), 'export const add = (a, b) => a + b\n')
  fs.writeFileSync(path.join(repo, 'lib.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { add } from './lib.mjs'\ntest('adds', () => assert.equal(add(2, 3), 5))\n")
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'fix add')
  const fix = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', 'main')
  fs.writeFileSync(path.join(repo, 'other.txt'), 'later work on main\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'other')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge: Adds numbers right', 'LH-7-adds-right')

  // The "bot" writes the fix wherever it is started, whatever it is told.
  const script = path.join(root, 'fake-bot.sh')
  fs.writeFileSync(script, "#!/bin/sh\nprintf 'export const add = (a, b) => a + b\\n' > lib.mjs\necho '{\"type\":\"result\",\"result\":\"done\"}'\n", { mode: 0o755 })

  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 7 })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Numbers', status: 'in_progress', primaryWorkspace: { cwd: repo } })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: repo, isPrimary: true })
  store.put('agents', { id: 'fred', companyId: 'co', name: 'Ada Free', role: 'engineer', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: script, model: 'free/one' }, ...bot })
  store.put('agents', { id: 'bob', companyId: 'co', name: 'Cy Paid', role: 'engineer', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: script, model: 'claude-sonnet' } })
  store.put('jobs', { id: 'j7', companyId: 'co', identifier: 'LH-7', title: 'Adds numbers right', description: 'add() subtracts. Make it add, with a test.', status: 'done', projectId: 'p1', createdAt: new Date(NOW).toISOString() })
  return { root, repo, dataDir, store, start, fix, script }
}

test('a case is made from a finished job: its brief, where it started, and the tests its merged fix changed', async () => {
  const y = yard()
  const made = await caseFromJob(y.store, 'LH-7', { now: NOW })
  assert.equal(made.case.format, CASE_FORMAT)
  assert.equal(made.case.id, 'lh-7-adds-numbers-right')
  assert.equal(made.case.start, y.start)
  assert.equal(made.case.fix, y.fix)
  assert.equal(made.case.brief, 'add() subtracts. Make it add, with a test.')
  assert.deepEqual(made.case.grader.files, ['lib.test.mjs'])
  assert.deepEqual(made.case.grader.run, ['node', '--test', 'lib.test.mjs'])
  assert.match(made.files['lib.test.mjs'], /add\(2, 3\), 5/)
  assert.equal(caseProblem(made.case), '')
  const dir = writeCase(y.dataDir, made.case, made.files)
  assert.ok(fs.existsSync(path.join(dir, 'files', 'lib.test.mjs')))
  // Fair: its tests fail where the job started and pass on the real fix, each in a throwaway worktree.
  const check = await checkCase({ ...made.case, dir }, { dataDir: y.dataDir })
  assert.equal(check.before.passed, false)
  assert.equal(check.after.passed, true)
  assert.equal(check.good, true)
  assert.equal(git(y.repo, 'worktree', 'list').split('\n').length, 1, 'the check leaves no worktree behind')
  await assert.rejects(caseFromJob(y.store, 'LH-99'), /No job LH-99/)
})

test('a case with a hole in it is named, not run', () => {
  const good = { format: CASE_FORMAT, id: 'a-1', title: 'T', brief: 'B', start: 'abcdef1', repo: { path: '/r' }, grader: { kind: 'tests', files: ['t.test.mjs'], run: ['node', '--test', 't.test.mjs'] } }
  assert.equal(caseProblem(good), '')
  assert.match(caseProblem({ ...good, format: 'x' }), /format/)
  assert.match(caseProblem({ ...good, grader: { ...good.grader, files: ['../escape.mjs'] } }), /inside the repository/)
  assert.match(caseProblem({ ...good, grader: { ...good.grader, links: ['/etc'] } }), /links/)
  assert.match(caseProblem({ ...good, start: 'main' }), /commit/)
  assert.deepEqual(testCommand(['studio/test/a.test.mjs']).run, ['node', '--test', 'test/a.test.mjs'])
  assert.deepEqual(testCommand(['crew/tests/test_a.py']).run.slice(0, 3), ['python3', '-m', 'pytest'])
  const cases = [{ id: 'a', default: true }, { id: 'b' }, { id: 'c', default: true, problem: 'broken' }]
  assert.deepEqual(defaultSet(cases).map((c) => c.id), ['a'])
  assert.deepEqual(defaultSet([{ id: 'x' }, { id: 'y' }, { id: 'z' }], 2).map((c) => c.id), ['x', 'y'])
})

test('a replay runs on the normal engine path, hidden, cut at the case commit, then is graded and thrown away', async () => {
  const y = yard({ bot: { adapterType: 'opencode_local', adapterConfig: { command: '' } } })
  // The "free" bot runs our fake script: opencode's own command words are not needed here.
  y.store.put('agents', { ...y.store.object("SELECT raw FROM agents WHERE id = 'fred'"), adapterType: 'claude_local', adapterConfig: { command: y.script, model: 'free/one' } })
  const made = await caseFromJob(y.store, 'LH-7', { now: NOW })
  writeCase(y.dataDir, made.case, made.files)
  const c = listCases(y.dataDir)[0]
  const job = startReplay(y.store, { c, agent: y.store.object("SELECT raw FROM agents WHERE id = 'fred'"), model: 'free/two', batch: 'b1', size: 1, now: NOW })
  assert.equal(job.harnessKind, 'eval')
  assert.equal(job.startFrom, c.start)
  assert.ok(job.hiddenAt)
  assert.equal(listJobs(y.store, 'co', {}).some((j) => j.id === job.id), false, 'a replay is not in the job list')
  assert.equal(y.store.object("SELECT raw FROM wakes WHERE agent_id = 'fred'").status, 'queued')

  // At Pace Stop the replay's run does not start.
  const held = await tick(y.store, { dataDir: y.dataDir, apiUrl: 'http://127.0.0.1:1', now: NOW, stopped: true })
  assert.equal(held.started.length, 0)
  assert.equal(replaysToGrade(y.store, NOW).length, 0)

  const started = await tick(y.store, { dataDir: y.dataDir, apiUrl: 'http://127.0.0.1:1', now: NOW + 1000 })
  assert.equal(started.started.length, 1)
  const run = started.started[0]
  assert.equal(run.contextSnapshot.model, 'free/two', 'the replay runs on the model it names')
  const ws = y.store.object('SELECT raw FROM workspaces WHERE job_id = ?', job.id)
  assert.equal(git(ws.cwd, 'rev-parse', 'HEAD'), c.start, 'the worktree is cut at the case commit')
  const spec = JSON.parse(fs.readFileSync(path.join(y.dataDir, 'runs', run.id, 'spec.json'), 'utf8'))
  assert.match(spec.env.BOTYARD_MAY_NOT || '', /push/, 'a replay may not push')
  for (let i = 0; i < 100 && !fs.existsSync(path.join(y.dataDir, 'runs', run.id, 'result.json')); i += 1) await new Promise((r) => setTimeout(r, 100))
  await tick(y.store, { dataDir: y.dataDir, apiUrl: 'http://127.0.0.1:1', now: Date.now() })
  assert.notEqual(y.store.object('SELECT raw FROM runs WHERE id = ?', run.id).status, 'running')

  const report = await tickEvals(y.store, { dataDir: y.dataDir, wait: true })
  const [result] = readResults(y.dataDir)
  assert.ok(result, JSON.stringify(report))
  assert.equal(result.passed, true, result.output)
  assert.equal(result.caseId, c.id)
  assert.equal(result.bot, 'Ada Free')
  assert.equal(result.batch, 'b1')
  assert.equal(y.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).status, 'cancelled')
  assert.equal(fs.existsSync(ws.cwd), false, 'the worktree is thrown away')
  assert.equal(git(y.repo, 'branch', '--list', ws.branchName), '', 'and its branch')
})

test('a bot that writes nothing fails its replay', async () => {
  const y = yard()
  const made = await caseFromJob(y.store, 'LH-7', { now: NOW })
  writeCase(y.dataDir, made.case, made.files)
  const lazy = path.join(y.root, 'lazy.sh')
  fs.writeFileSync(lazy, '#!/bin/sh\necho done\n', { mode: 0o755 })
  y.store.put('agents', { ...y.store.object("SELECT raw FROM agents WHERE id = 'fred'"), adapterConfig: { command: lazy, model: 'free/one' } })
  const job = startReplay(y.store, { c: listCases(y.dataDir)[0], agent: y.store.object("SELECT raw FROM agents WHERE id = 'fred'"), batch: 'b2', now: NOW })
  const { started: [run] } = await tick(y.store, { dataDir: y.dataDir, apiUrl: 'http://127.0.0.1:1', now: NOW })
  for (let i = 0; i < 100 && !fs.existsSync(path.join(y.dataDir, 'runs', run.id, 'result.json')); i += 1) await new Promise((r) => setTimeout(r, 100))
  await tick(y.store, { dataDir: y.dataDir, apiUrl: 'http://127.0.0.1:1', now: Date.now() })
  await tickEvals(y.store, { dataDir: y.dataDir, wait: true })
  const [result] = readResults(y.dataDir)
  assert.equal(result.passed, false)
  assert.match(result.why, /grader failed/)
  assert.equal(y.store.object('SELECT raw FROM jobs WHERE id = ?', job.id).status, 'cancelled')
})

test('a replay the bot marked done is graded once; one whose run never started is written down but not counted', async () => {
  const y = yard()
  const made = await caseFromJob(y.store, 'LH-7', { now: NOW })
  writeCase(y.dataDir, made.case, made.files)
  const c = listCases(y.dataDir)[0]
  const agent = y.store.object("SELECT raw FROM agents WHERE id = 'fred'")
  // A replay as the engine leaves it: its worktree at the case commit, one ended run.
  const replay = (n, { status, error = null, write = false }) => {
    const job = startReplay(y.store, { c, agent, batch: 'b9', size: 2, now: NOW })
    const cwd = path.join(y.root, `wt-${n}`)
    git(y.repo, 'worktree', 'add', '-q', '-b', `eval-${n}`, cwd, c.start)
    if (write) fs.writeFileSync(path.join(cwd, 'lib.mjs'), 'export const add = (a, b) => a + b\n')
    y.store.put('workspaces', { id: `ws-${n}`, projectId: 'p1', sourceIssueId: job.id, cwd, strategyType: 'git_worktree', branchName: `eval-${n}`, status: 'active' })
    y.store.put('wakes', { ...y.store.object("SELECT raw FROM wakes WHERE status = 'queued'"), status: 'done' })
    y.store.put('runs', { id: `run-${n}`, companyId: 'co', agentId: 'fred', issueId: job.id, status, error, startedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW + 60e3).toISOString(), createdAt: new Date(NOW).toISOString() })
    y.store.put('jobs', { ...y.store.object('SELECT raw FROM jobs WHERE id = ?', job.id), executionWorkspaceId: `ws-${n}`, status: status === 'succeeded' ? 'done' : 'todo' })
    return job
  }
  const done = replay(1, { status: 'succeeded', write: true })
  const broken = replay(2, { status: 'failed', error: 'OpenCode is not installed' })
  assert.deepEqual(replaysToGrade(y.store, NOW + 120e3).map((j) => j.id).sort(), [done.id, broken.id].sort(), 'a done replay is graded too')

  await Promise.all([tickEvals(y.store, { dataDir: y.dataDir, wait: true }), tickEvals(y.store, { dataDir: y.dataDir, wait: true })])
  assert.equal(await finishReplay(y.store, y.store.object('SELECT raw FROM jobs WHERE id = ?', done.id), { dataDir: y.dataDir }), null, 'graded already: not again')
  const results = readResults(y.dataDir)
  assert.equal(results.length, 2, 'each replay graded once')
  const ok = results.find((r) => r.id === done.id)
  const unrun = results.find((r) => r.id === broken.id)
  assert.equal(ok.passed, true, ok.output)
  assert.equal(unrun.counted, false)
  assert.match(unrun.why, /could not start: OpenCode is not installed/)
  assert.equal(replaysToGrade(y.store, NOW + 120e3).length, 0)
  const board = evalBoard(results)
  assert.equal(board.unrun, 1)
  assert.deepEqual([board.setups[0].passed, board.setups[0].total], [1, 1], 'the unrun replay is not in the pass rate')
  assert.equal(board.batches[0].complete, true, 'but it ended, so the set is complete')
})

test('a replay whose bot waits for its own test run is not graded until it has gone on', () => {
  const { store, dataDir } = yard()
  store.put('jobs', { id: 'e1', companyId: 'co', identifier: 'LH-50', title: 'Eval: x', status: 'in_progress', harnessKind: 'eval', projectId: 'p1', assigneeAgentId: 'bob', createdAt: new Date(NOW).toISOString(), evalReplay: { caseId: 'x', batch: 'b' } })
  store.put('runs', { id: 'r1', companyId: 'co', agentId: 'bob', issueId: 'e1', status: 'succeeded', startedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW).toISOString(), createdAt: new Date(NOW).toISOString() })
  const file = path.join(dataDir, 'crew', 'waits.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const due = (now = NOW + 60_000) => replaysToGrade(store, now, { dataDir }).map((j) => j.id)
  fs.writeFileSync(file, JSON.stringify([{ issueId: 'e1', doneFiles: ['tmp/job.done'] }]))
  assert.deepEqual(due(), [])
  assert.deepEqual(due(NOW + 4 * 24 * 3600e3), ['e1'], 'a wait that never ends does not hold it for ever')
  fs.writeFileSync(file, '[]')
  assert.deepEqual(due(), ['e1'])
})

test('the runner hook changes only a replay: its instructions, and no push', () => {
  const agent = { id: 'a', adapterConfig: { instructionsFilePath: '/own.md', mayNot: ['edit'] } }
  assert.equal(forReplay(agent, { harnessKind: null }), agent)
  const r = forReplay(agent, { harnessKind: 'eval', assigneeAdapterOverrides: { instructionsFilePath: '/other.md' } })
  assert.equal(r.adapterConfig.instructionsFilePath, '/other.md')
  assert.deepEqual(r.adapterConfig.mayNot, ['edit', 'push'])
  assert.equal(agent.adapterConfig.instructionsFilePath, '/own.md', 'the bot itself is not changed')
})

test('a lean replay sets the bot\'s lean start for that run alone, and stands apart on the board', () => {
  const { store, dataDir, repo, start } = yard()
  const c = { format: CASE_FORMAT, id: 'lh-7-adds', title: 'Adds', brief: 'Fix add', repo: { path: repo }, start, grader: { kind: 'tests', files: ['lib.test.mjs'], run: ['node', '--test', 'lib.test.mjs'] } }
  writeCase(dataDir, c, { 'lib.test.mjs': '' })
  const bob = store.object('SELECT raw FROM agents WHERE id = ?', 'bob')
  const setup = (lean) => {
    askReplays(dataDir, { bot: 'bob', cases: [c.id], paid: true, by: 'owner', ...(lean === undefined ? {} : { lean }) }, { now: NOW })
    const [job] = takeRequests(store, dataDir, { now: NOW })
    return { job, env: forReplay(bob, job).adapterConfig.env }
  }
  const lean = setup(true)
  const full = setup(false)
  const own = setup()
  assert.equal(lean.env.BOTYARD_LEAN.value, '1')
  assert.equal(full.env.BOTYARD_LEAN.value, '0')
  assert.equal(own.env, undefined, 'a replay that does not say leaves the bot its own setting')
  assert.match(lean.job.evalReplay.instructions, /\+lean$/)
  assert.doesNotMatch(full.job.evalReplay.instructions, /lean/)
  // A bot whose own setting is lean is measured as lean without being asked.
  store.put('agents', { ...bob, adapterConfig: { ...bob.adapterConfig, env: { BOTYARD_LEAN: { type: 'plain', value: '1' } } } })
  assert.match(setup().job.evalReplay.instructions, /\+lean$/)
})

test('a case in a project\'s second folder is worked there, never in a project that was put away, and a case that cannot start leaves the others', () => {
  const { root, store, dataDir, repo, start } = yard()
  const second = path.join(root, 'second')
  fs.mkdirSync(second)
  store.put('projects', { id: 'old', companyId: 'co', name: 'Old', status: 'done', archivedAt: new Date(NOW).toISOString(), primaryWorkspace: { cwd: second } })
  store.put('project_workspaces', { id: 'w0', projectId: 'old', name: 'main', cwd: second, isPrimary: true })
  store.put('project_workspaces', { id: 'w2', projectId: 'p1', name: 'second', cwd: second, isPrimary: false })
  const c = (id, at) => ({ format: CASE_FORMAT, id, title: id, brief: 'Fix', repo: { path: at }, start, grader: { kind: 'script', run: ['true'] } })
  for (const [id, at] of [['a', repo], ['b', second], ['c', path.join(root, 'nowhere')]]) writeCase(dataDir, c(id, at))
  askReplays(dataDir, { bot: 'bob', cases: ['a', 'b', 'c'], paid: true, by: 'owner' }, { now: NOW })
  const made = takeRequests(store, dataDir, { now: NOW })
  assert.deepEqual(made.map((j) => [j.evalReplay.caseId, j.projectId, j.projectWorkspaceId || null]), [['a', 'p1', null], ['b', 'p1', 'w2']])
  const kept = fs.readdirSync(path.join(requestsDir(dataDir), 'done'))[0]
  assert.match(JSON.parse(fs.readFileSync(path.join(requestsDir(dataDir), 'done', kept), 'utf8')).why, /^c: No project in this yard/)
})

test('replays are asked for: a paid bot only by the owner, nothing new at Stop, free bots replay when their model changes', async () => {
  const y = yard({ bot: { adapterType: 'opencode_local' } })
  const made = await caseFromJob(y.store, 'LH-7', { now: NOW })
  writeCase(y.dataDir, made.case, made.files)

  askReplays(y.dataDir, { bot: 'Cy', by: 'engine' }, { now: NOW })
  assert.equal(takeRequests(y.store, y.dataDir, { now: NOW }).length, 0, 'Claude is not run unless the owner asks')
  askReplays(y.dataDir, { bot: 'Cy', paid: true, by: 'owner' }, { now: NOW })
  assert.equal(takeRequests(y.store, y.dataDir, { now: NOW }).length, 1)

  askReplays(y.dataDir, { bot: 'Ada' }, { now: NOW })
  const atStop = await tickEvals(y.store, { dataDir: y.dataDir, stopped: true, now: NOW })
  assert.equal(atStop.started.length, 0)
  assert.equal(fs.readdirSync(requestsDir(y.dataDir)).filter((n) => n.endsWith('.json')).length, 1, 'the ask waits for the Pace')

  // The first look only writes the bot down. A change of model asks for its set once it has held an hour,
  // once per cool-down; a model swapped away and back (the yard's rotation) asks for nothing.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-seen-'))
  fs.mkdirSync(path.join(dir, 'crew', 'evals', 'cases'), { recursive: true })
  assert.equal(noticeChanges(y.store, dir, { now: NOW }).length, 0)
  const fred = y.store.object("SELECT raw FROM agents WHERE id = 'fred'")
  const setModel = (model) => y.store.put('agents', { ...fred, adapterConfig: { ...fred.adapterConfig, model } })
  setModel('free/new')
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 1000 }).length, 0, 'a change is not asked for at once')
  setModel(fred.adapterConfig.model)
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 2 * 3600e3 }).length, 0, 'swapped back: nothing changed')
  setModel('free/new')
  noticeChanges(y.store, dir, { now: NOW + 3 * 3600e3 })
  const asked = noticeChanges(y.store, dir, { now: NOW + 4 * 3600e3 + 1000 })
  assert.equal(asked.length, 1, 'held an hour: asked for')
  assert.equal(asked[0].reason, 'model_change')
  setModel('free/newer')
  noticeChanges(y.store, dir, { now: NOW + 4 * 3600e3 + 2000 })
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 6 * 3600e3 }).length, 0, 'not again inside the cool-down')
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 11 * 3600e3 }).length, 1, 'the held change comes after it')
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 30 * 3600e3 }).length, 0, 'and only once')
  // Cy runs on Claude: his changes are never replayed on their own.
  const bob = y.store.object("SELECT raw FROM agents WHERE id = 'bob'")
  y.store.put('agents', { ...bob, adapterConfig: { ...bob.adapterConfig, model: 'claude-opus' } })
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 40 * 3600e3 }).length, 0)
  assert.equal(noticeChanges(y.store, dir, { now: NOW + 50 * 3600e3 }).length, 0)
})

const result = (over) => ({ caseId: 'c1', botId: 'fred', bot: 'Ada', model: 'free/a', instructions: 'i1', batch: 'b1', size: 2, passed: true, cents: 0, seconds: 600, gradedAt: '2026-12-01T10:00:00Z', ...over })

test('the board gives each bot and model a pass rate, cost and time, and says when a change made a bot worse', () => {
  const rows = [
    result({ caseId: 'c1' }), result({ caseId: 'c2' }),
    result({ caseId: 'c1', batch: 'b2', model: 'free/b', passed: false, gradedAt: '2026-12-02T10:00:00Z' }),
    result({ caseId: 'c2', batch: 'b2', model: 'free/b', gradedAt: '2026-12-02T10:05:00Z' }),
    result({ botId: 'bob', bot: 'Cy', model: 'claude', batch: 'b3', size: 1, cents: 120, gradedAt: '2026-12-02T11:00:00Z' }),
  ]
  // One failed run is not proof: the drop is "not sure yet", with the case to run again, and no warning.
  const first = evalBoard(rows)
  assert.equal(first.warnings.length, 0)
  assert.equal(first.unsure.length, 1)
  assert.deepEqual(first.unsure[0].recheck, ['c1'])
  assert.match(first.unsure[0].text, /Ada may be worse: 1 of 2 passed, 2 before \(model free\/a → free\/b\), but the case it lost failed only once/)
  assert.match(evalBlocks(first).find((b) => b.title === 'Not sure yet').items[0].detail, /Failed once: c1/)
  assert.match(botEvals(first, 'fred').unsure, /may be worse/)
  // Its second run passes: that was noise, and nothing is said.
  const passedAgain = evalBoard([...rows, result({ caseId: 'c1', batch: 'b4', size: 1, model: 'free/b', reason: 'recheck', gradedAt: '2026-12-02T12:00:00Z' })])
  assert.equal(passedAgain.warnings.length + passedAgain.unsure.length, 0)
  assert.deepEqual(passedAgain.flips, { mixed: 1, of: 1 })
  // Its second run fails too: now it is worse than before, counted on every case the new setup ran.
  rows.push(result({ caseId: 'c1', batch: 'b4', size: 1, model: 'free/b', passed: false, reason: 'recheck', gradedAt: '2026-12-02T11:30:00Z' }))
  const board = evalBoard(rows)
  const fredB = board.setups.find((s) => s.botId === 'fred' && s.model === 'free/b')
  assert.equal(fredB.passed, 1)
  assert.equal(fredB.total, 2)
  assert.equal(board.setups.find((s) => s.botId === 'bob').cents, 120)
  assert.equal(board.unsure.length, 0)
  assert.equal(board.warnings.length, 1)
  assert.match(board.warnings[0].text, /Ada is worse than before: 1 of 2 passed, 2 before \(model free\/a → free\/b\)/)
  assert.deepEqual(board.warnings[0].lost, ['c1'])
  // A set still running is not compared yet.
  assert.equal(evalBoard(rows.slice(0, 3)).warnings.length + evalBoard(rows.slice(0, 3)).unsure.length, 0)
  // New instructions are named too.
  const instr = evalBoard([result({}), result({ caseId: 'c2' }), result({ batch: 'b2', instructions: 'i2', passed: false, gradedAt: '2026-12-02T10:00:00Z' }), result({ caseId: 'c2', batch: 'b2', instructions: 'i2', gradedAt: '2026-12-02T10:00:00Z' }), result({ batch: 'b5', size: 1, instructions: 'i2', passed: false, gradedAt: '2026-12-02T11:00:00Z' })])
  assert.match(instr.warnings[0].text, /new instructions/)
  // A case that failed and then passed on the new setup, newest a fail, is not lost either.
  const mixed = evalBoard([result({}), result({ batch: 'b2', model: 'free/b', size: 1, passed: true, gradedAt: '2026-12-02T10:00:00Z' }), result({ batch: 'b6', model: 'free/b', size: 1, passed: false, gradedAt: '2026-12-02T11:00:00Z' })])
  assert.equal(mixed.warnings.length + mixed.unsure.length, 0)

  const blocks = evalBlocks(board, { now: Date.parse('2026-12-02T12:00:00Z') })
  assert.equal(blocks[0].text, 'Bot evals')
  assert.equal(blocks[1].kind, 'alerts')
  assert.equal(blocks[1].title, 'Worse than before')
  const table = blocks.find((b) => b.kind === 'table')
  assert.deepEqual(table.columns, ['Model', 'Passed', 'Rate', 'Cost', 'Time', 'Last'])
  assert.deepEqual(table.rows.find((r) => r.label === 'Cy').cells.slice(1, 4), ['1 of 1', '100%', '$1.20'])
  assert.ok(blocks.find((b) => b.kind === 'fold'))
  const line = botEvals(board, 'fred', Date.parse('2026-12-02T12:00:00Z'))
  assert.match(line.text, /^1 of 2 passed on b/)
  assert.match(line.worse, /worse than before/)
  assert.equal(line.unsure, '')
  assert.equal(botEvals(board, 'nobody'), null)
  assert.match(evalBlocks(evalBoard([]), { cases: 3 })[1].text, /3 replay cases, not run yet/)
})

test('a free bot whose new setup failed a case once gets that case run once more, on the same setup only', () => {
  const y = yard({ bot: { adapterType: 'opencode_local' } })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-recheck-'))
  fs.mkdirSync(path.join(dir, 'crew', 'evals', 'cases'), { recursive: true })
  const fred = y.store.object("SELECT raw FROM agents WHERE id = 'fred'")
  const mine = setupInstructions(fred)
  const rows = [
    result({ botId: 'fred', model: 'free/old', instructions: mine }), result({ botId: 'fred', caseId: 'c2', model: 'free/old', instructions: mine }),
    result({ botId: 'fred', batch: 'b2', model: 'free/one', instructions: mine, passed: false, gradedAt: '2026-12-02T10:00:00Z' }),
    result({ botId: 'fred', caseId: 'c2', batch: 'b2', model: 'free/one', instructions: mine, gradedAt: '2026-12-02T10:05:00Z' }),
    result({ botId: 'bob', bot: 'Cy', batch: 'p1', model: 'claude-old', instructions: 'x' }), result({ botId: 'bob', bot: 'Cy', caseId: 'c2', batch: 'p1', model: 'claude-old', instructions: 'x' }),
    result({ botId: 'bob', bot: 'Cy', batch: 'p2', model: 'claude-sonnet', instructions: 'x', passed: false, gradedAt: '2026-12-02T10:00:00Z' }),
    result({ botId: 'bob', bot: 'Cy', caseId: 'c2', batch: 'p2', model: 'claude-sonnet', instructions: 'x', gradedAt: '2026-12-02T10:00:00Z' }),
  ]
  // A bot not written down yet by noticeChanges waits a turn.
  assert.equal(askRechecks(y.store, dir, { now: NOW, results: rows }).length, 0)
  noticeChanges(y.store, dir, { now: NOW })
  const asked = askRechecks(y.store, dir, { now: NOW, results: rows })
  assert.equal(asked.length, 1, 'the paid bot is never run again on its own')
  assert.equal(asked[0].bot, 'fred')
  assert.deepEqual(asked[0].cases, ['c1'])
  assert.equal(asked[0].reason, 'recheck')
  assert.equal(askRechecks(y.store, dir, { now: NOW + 1000, results: rows }).length, 0, 'asked once')
  // A bot that has moved to another setup since is not run again on the old one.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-recheck-'))
  fs.mkdirSync(path.join(other, 'crew', 'evals', 'cases'), { recursive: true })
  y.store.put('agents', { ...fred, adapterConfig: { ...fred.adapterConfig, model: 'free/two' } })
  noticeChanges(y.store, other, { now: NOW })
  assert.equal(askRechecks(y.store, other, { now: NOW, results: rows }).length, 0)
})

test('the Status page carries the evals section on the PC and the phone', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-status-'))
  assert.deepEqual(evalStatus(folder), [], 'no cases folder, no section')
  fs.mkdirSync(path.join(folder, 'cases', 'c1'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'results.jsonl'), `${JSON.stringify(result({}))}\nnot json\n`)
  const section = evalStatus(folder, Date.parse('2026-12-02T12:00:00Z'))
  assert.equal(section[0].text, 'Bot evals')
  const blocks = crewBlocks({ q: () => [], health: null, timers: null, evals: section, now: Date.parse('2026-12-02T12:00:00Z') })
  assert.ok(blocks.some((b) => b.kind === 'heading' && b.text === 'Bot evals'))
})
