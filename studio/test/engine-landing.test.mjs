/**
 * Landing sends back only what the work did (docs/landing.md): the landing tool tells main's own failing tests from
 * the work's, a folder in the way is a wait and not a failure, the engine tries a waiting step again without taking
 * a line, and the first-run-to-main numbers are read from the store.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { putDocument } from '../server/engine/write.mjs'
import { TRACK_TOOLS, saveTrack, startRequest, tickTracks } from '../server/engine/tracks.mjs'
import { failingTests, whoseFailure } from '../server/engine/track-tools/land-cause.mjs'
import { WAIT_RULE, stepWait, waitOf } from '../server/engine/step-wait.mjs'
import { LEGS, landingNumbers, legsOf } from '../server/engine/landing-time.mjs'
import { scriptLimitSec, testLimitMs } from '../server/engine/track-tools/test-limit.mjs'
import { landingProbe } from '../server/lib/health.mjs'

// Allow git worktree and merge operations for this test (the Python git wrapper at crew/agy-bin/git refuses them by default).
process.env.BOTYARD_GIT_ALLOW = 'commit,push,merge,rebase,clean,worktree'
process.env.BOTYARD_GIT_MAIN_ONLY = '1'
for (const [key, value] of Object.entries({ GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' })) process.env[key] ??= value

const OWNER = { user: 'local-board' }
const T0 = Date.parse('2026-12-11T09:00:00Z')
const MIN = 60_000
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

/** A repo whose "tests" fail once for every file ending in .bad, naming it the way a TAP runner names a test. */
const TESTS = `node -e "const bad = require('fs').readdirSync('.').filter((f) => f.endsWith('.bad')); for (const f of bad) console.log('not ok 1 - ' + f); if (process.env.RAN) require('fs').appendFileSync(process.env.RAN, 'x'); process.exit(bad.length ? 1 : 0)"`
function repo(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'landing-repo-'))
  git(dir, 'init', '-q', '-b', 'main')
  for (const [name, text] of Object.entries({ 'math.mjs': 'export const add = (a, b) => a + b\n', ...files })) fs.writeFileSync(path.join(dir, name), text)
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'first')
  return dir
}
function branchCommit(dir, name, files) {
  git(dir, 'checkout', '-q', '-b', name)
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text)
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', `work on ${name}`)
  const sha = git(dir, 'rev-parse', 'HEAD')
  git(dir, 'checkout', '-q', 'main')
  return sha
}
function land(dir, commit, more = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'landing-out-')), 'out.json')
  const r = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land.mjs')], { env: { ...process.env, BOTYARD_PROJECT_FOLDER: dir, BOTYARD_MAIN: 'main', BOTYARD_REQUEST_TITLE: 'Harbour lamp', BOTYARD_IN_TEST_COMMAND: TESTS, BOTYARD_IN_COMMIT: commit, ...more, BOTYARD_STEP_OUT: out }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(fs.readFileSync(out, 'utf8'))
}
/** The builder's own folder: a worktree of the repo on its branch, with the work committed. */
function workFolder(dir, name, files) {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'landing-work-')), name)
  git(dir, 'worktree', 'add', '-q', '-b', name, folder, 'main')
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, file), text)
  git(folder, 'add', '.')
  git(folder, 'commit', '-qm', `work on ${name}`)
  return folder
}
/** The track's tests step, run where the engine runs it: in the builder's folder. */
function runTests(folder, more = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'landing-out-')), 'out.json')
  const r = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'tests.mjs')], { cwd: folder, env: { ...process.env, BOTYARD_MAIN: 'main', BOTYARD_IN_TEST_COMMAND: TESTS, ...more, BOTYARD_STEP_OUT: out }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(fs.readFileSync(out, 'utf8'))
}
const inMain = (dir, commit) => spawnSync('git', ['-C', dir, 'merge-base', '--is-ancestor', commit, 'main']).status === 0

test('the tests step gives a build folder with no packages its own from the lockfile, so a missing install is not sent back as its fault', () => {
  // A local package with a command stands in for a real one (a type checker), so the install needs no network.
  const dir = repo()
  fs.mkdirSync(path.join(dir, 'checker'))
  fs.writeFileSync(path.join(dir, 'checker', 'package.json'), JSON.stringify({ name: 'checker', version: '1.0.0', bin: { checker: 'run.js' } }))
  fs.writeFileSync(path.join(dir, 'checker', 'run.js'), '#!/usr/bin/env node\nprocess.exit(0)\n', { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0', scripts: { typecheck: 'checker' }, dependencies: { checker: 'file:checker' } }))
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n')
  assert.equal(spawnSync('npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], { cwd: dir, shell: process.platform === 'win32' }).status, 0)
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'packages')
  const command = { BOTYARD_IN_TEST_COMMAND: 'npm run typecheck' }

  const folder = workFolder(dir, 'build-own-packages', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' })
  const said = runTests(folder, command)
  assert.equal(said.verdict, 'pass', said.findings)
  assert.equal(said.numbers, undefined, 'the tests passed on the work itself, not because main fails too')
  assert.equal(git(folder, 'status', '--porcelain'), '', 'the install leaves nothing to commit')
  assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false, 'the main checkout is not touched')

  // Packages a folder already has are the builder's: they are used as they are, never installed over.
  const kept = workFolder(dir, 'build-has-packages', { 'div.mjs': 'export const div = (a, b) => a / b\n' })
  fs.mkdirSync(path.join(kept, 'node_modules'))
  fs.writeFileSync(path.join(kept, 'node_modules', 'mine.txt'), 'mine')
  runTests(kept, { BOTYARD_IN_TEST_COMMAND: 'true' })
  assert.deepEqual(fs.readdirSync(path.join(kept, 'node_modules')), ['mine.txt'])
})

test('failing tests are read from the output of the runners in common use, without their times', () => {
  assert.deepEqual(failingTests('✔ adds (1.2ms)\n✖ apps/mobile/test/session.test.ts (125.642745ms)\n✖ failing tests:\n✖ apps/mobile/test/session.test.ts (125.642745ms)'), ['apps/mobile/test/session.test.ts'])
  assert.deepEqual(failingTests('ok 1 - adds\nnot ok 2 - divides by zero\nnot ok 3 - later # TODO not written yet'), ['divides by zero'])
  assert.deepEqual(failingTests(' FAIL  src/lamp.test.ts > lights\n × turns 12ms\n Test Files  1 failed'), ['src/lamp.test.ts > lights', 'turns'])
  assert.deepEqual(failingTests('FAILED tests/test_lamp.py::test_lights - AssertionError\n--- FAIL: TestLamp (0.00s)\ntest lamp::turns ... FAILED'), ['tests/test_lamp.py::test_lights', 'TestLamp', 'lamp::turns'])
  assert.deepEqual(failingTests('✖ /tmp/trial-1/test/a.test.mjs (3ms)', { strip: ['/tmp/trial-1/'] }), ['test/a.test.mjs'])
  assert.deepEqual(failingTests('Error [ERR_MODULE_NOT_FOUND]: Cannot find package'), [], 'a run that broke before any test names none')
})

test('a failure is main\'s when main fails the same tests by itself, and the work\'s for every test it adds', () => {
  const merged = { output: 'not ok 1 - old\nnot ok 2 - new' }
  assert.equal(whoseFailure({ failed: false, output: '' }, merged).whose, 'work', 'main passes: the work broke it')
  assert.deepEqual(whoseFailure({ failed: true, output: 'not ok 1 - old\nnot ok 2 - new' }, merged), { whose: 'main', added: [], already: ['old', 'new'], known: true, mainFailed: true })
  const some = whoseFailure({ failed: true, output: 'not ok 1 - old' }, merged)
  assert.deepEqual([some.whose, some.added, some.already], ['work', ['new'], ['old']])
  // Neither run names a test: the same last words (folders and numbers aside) are the same failure.
  const broke = (dir, ms) => ({ failed: true, output: `Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'jsdom' imported from ${dir}/scan.mjs\n    at loader:${ms}:17` })
  assert.equal(whoseFailure(broke('/tmp/main-1', 687), broke('/tmp/merged-2', 688), { strip: ['/tmp/main-1', '/tmp/merged-2'] }).whose, 'main')
  // The same failure printed with a longer folder wraps onto more lines (Node's requireStack): still the same failure.
  const stack = (dir) => ({ failed: true, output: `Error: Cannot find module 'dep'\n  code: 'MODULE_NOT_FOUND',\n  requireStack: ${(dir + '/[eval]').length > 60 ? `[\n    '${dir}/[eval]'\n  ]` : `[ '${dir}/[eval]' ]`}\n}` })
  const long = '/tmp/botyard-run-nge-1-abcdef/botyard-land-main-XyZ123'
  assert.equal(whoseFailure(stack(long), stack('/tmp/l-1'), { strip: [long, '/tmp/l-1'] }).whose, 'main')
  assert.equal(whoseFailure(stack(long), { output: "Error: Cannot find module 'other'" }, { strip: [long] }).whose, 'work', 'other words stay apart')
  // The two cannot be compared: it stays the work's, as before.
  const apart = whoseFailure({ failed: true, output: 'Segmentation fault' }, merged)
  assert.deepEqual([apart.whose, apart.known], ['work', false])
  assert.equal(whoseFailure(null, merged).whose, 'work', 'main was not asked')
})

test('work lands when main fails the same tests without it, and the result says main needs its own fix', () => {
  const dir = repo({ 'old.bad': '' })
  const good = branchCommit(dir, 'build-1', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' })
  const landed = land(dir, good)
  assert.equal(landed.verdict, 'pass', landed.findings)
  assert.equal(landed.numbers.mainFails, 1)
  assert.match(landed.summary, /failed on the merged tree exactly as on main without this work:\n- old\.bad/)
  assert.match(landed.summary, /adds no failure, so it landed: main needs its own fix/)
  assert.ok(inMain(dir, good))
})

test('work that adds a failing test goes back with that test only, and is told which ones are main\'s', () => {
  const dir = repo({ 'old.bad': '' })
  const worse = branchCommit(dir, 'build-2', { 'new.bad': '' })
  const refused = land(dir, worse)
  assert.equal(refused.verdict, 'fail')
  assert.equal(refused.wait, undefined, 'the work\'s own failure is a failure, not a wait')
  assert.match(refused.findings, /The work adds 1 failing test:\n- new\.bad\nmain fails these by itself, they are not yours to fix:\n- old\.bad/)
  assert.equal(inMain(dir, worse), false)
  // Main is green: a failure on the merged tree is the work's, as it always was.
  const green = repo()
  const breaks = branchCommit(green, 'build-3', { 'new.bad': '' })
  const said = land(green, breaks)
  assert.equal(said.verdict, 'fail')
  assert.match(said.findings, /failed on the merged tree/)
  assert.doesNotMatch(said.findings, /not yours to fix/)
})

test('a request that asks to hold on a red main waits instead of landing', () => {
  const dir = repo({ 'old.bad': '' })
  const good = branchCommit(dir, 'build-4', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' })
  const held = land(dir, good, { BOTYARD_IN_RED_MAIN: 'hold' })
  assert.equal(held.verdict, 'fail')
  assert.deepEqual(held.wait, { why: 'main', tests: ['old.bad'] })
  assert.match(held.findings, /waits until main passes this check/)
  assert.equal(inMain(dir, good), false)
})

test('main\'s own result is asked once per commit of main, however many landings fail against it', () => {
  const dir = repo({ 'old.bad': '' })
  const ran = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'landing-ran-')), 'ran')
  const first = branchCommit(dir, 'build-5', { 'one.bad': '' })
  const second = branchCommit(dir, 'build-6', { 'two.bad': '' })
  assert.equal(land(dir, first, { RAN: ran }).verdict, 'fail')
  assert.equal(fs.readFileSync(ran, 'utf8'), 'xx', 'the merged tree and main')
  assert.equal(land(dir, second, { RAN: ran }).verdict, 'fail')
  assert.equal(fs.readFileSync(ran, 'utf8'), 'xxx', 'the second landing ran the merged tree only')
  assert.equal(git(dir, 'status', '--porcelain'), '', 'what is kept shows nowhere in the project')
})

test('the tests step passes work that fails only what main fails by itself, and sends back only the tests the work added', () => {
  const dir = repo({ 'old.bad': '' })
  const same = runTests(workFolder(dir, 'build-7', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' }))
  assert.equal(same.verdict, 'pass', same.findings)
  assert.equal(same.numbers.mainFails, 1)
  assert.match(same.summary, /failed on the work exactly as on main without this work:\n- old\.bad\nThe work adds no failure, so it goes on: main needs its own fix/)
  const worse = runTests(workFolder(dir, 'build-8', { 'new.bad': '' }))
  assert.equal(worse.verdict, 'fail')
  assert.equal(worse.wait, undefined)
  assert.match(worse.findings, /^The tests \(.*\) failed:\n/)
  assert.match(worse.findings, /The work adds 1 failing test:\n- new\.bad\nmain fails these by itself, they are not yours to fix:\n- old\.bad/)
})

test('the tests step on a green main is as it was: a failure is the work\'s, a pass is a pass, and no command is a pass that says so', () => {
  const dir = repo()
  const broke = runTests(workFolder(dir, 'build-9', { 'new.bad': '' }))
  assert.equal(broke.verdict, 'fail')
  assert.match(broke.findings, /not ok 1 - new\.bad/)
  assert.doesNotMatch(broke.findings, /not yours to fix/)
  const fine = workFolder(dir, 'build-10', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' })
  assert.equal(runTests(fine).verdict, 'pass')
  assert.deepEqual(runTests(fine, { BOTYARD_IN_TEST_COMMAND: '' }), { verdict: 'pass', summary: 'No test command is set for this project.' })
  // A folder that is no repository has no main to ask: the failure stands as it is.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'landing-bare-'))
  assert.equal(runTests(bare, { BOTYARD_IN_TEST_COMMAND: 'exit 3' }).verdict, 'fail')
})

test('the tests step and the landing step ask main once between them', () => {
  const dir = repo({ 'old.bad': '' })
  const ran = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'landing-ran-')), 'ran')
  const folder = workFolder(dir, 'build-11', { 'mul.mjs': 'export const mul = (a, b) => a * b\n' })
  assert.equal(runTests(folder, { RAN: ran }).verdict, 'pass')
  assert.equal(fs.readFileSync(ran, 'utf8'), 'xx', 'once on the work, once on main')
  assert.equal(land(dir, git(folder, 'rev-parse', 'HEAD'), { RAN: ran }).verdict, 'pass')
  assert.equal(fs.readFileSync(ran, 'utf8'), 'xxx', 'the landing ran the merged tree only: main\'s result was kept')
})

test('a folder in the way is a wait that names the files, never a failure of the work', () => {
  const dir = repo({ 'notes.md': 'one\n' })
  const work = branchCommit(dir, 'build-7', { 'notes.md': 'two\n', 'plan.md': 'the plan\n' })
  fs.writeFileSync(path.join(dir, 'notes.md'), 'changed in the folder\n')
  const changed = land(dir, work)
  assert.equal(changed.verdict, 'fail')
  assert.deepEqual(changed.wait, { why: 'folder', files: ['notes.md'] })
  assert.match(changed.findings, /changes to files this merge touches: notes\.md/)
  git(dir, 'checkout', '--', 'notes.md')
  fs.writeFileSync(path.join(dir, 'plan.md'), 'left here by a tool\n')
  const untracked = land(dir, work)
  assert.deepEqual(untracked.wait, { why: 'folder', files: ['plan.md'] })
  assert.match(untracked.findings, /untracked files this merge adds: plan\.md/)
  fs.rmSync(path.join(dir, 'plan.md'))
  git(dir, 'checkout', '-q', '-b', 'elsewhere')
  assert.equal(land(dir, work).wait.why, 'folder', 'the folder is on another branch')
  git(dir, 'checkout', '-q', 'main')
  assert.equal(land(dir, work).verdict, 'pass', 'with the folder as it should be, the same work lands')
})

// ── the engine: a step that waits ───────────────────────────────────────────────────

test('a waiting try is tried again after 5, 10, 20 and then 30 minutes, and past its waits it is the ruling\'s', () => {
  const row = (attempt) => ({ attempt, snapshot: { verdict: 'fail', findings: 'The project\'s folder has changes to files this merge touches: notes.md. Nothing was merged.', wait: { why: 'folder', files: ['notes.md'], tests: [] } } })
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => stepWait(row(n), T0).again.waitSec / 60), [5, 10, 20, 30, 30])
  assert.match(stepWait(row(1), T0).reason, /^Waits, tried again in 5 min: The project's folder has changes/)
  const used = stepWait(row(WAIT_RULE.attempts), T0)
  assert.deepEqual(used.refused, { why: 'folder' })
  assert.match(used.note, /not sent back to its builder/)
  assert.equal(stepWait({ snapshot: { verdict: 'fail', findings: 'x' } }, T0), null, 'a plain failure does not wait')
  assert.deepEqual(waitOf({ why: 'folder', files: ['a', 7], more: 1 }), { why: 'folder', files: ['a'], tests: [] })
  assert.equal(waitOf('folder'), null)
})

const WAITING = {
  key: 'waiting', inputs: ['brief'],
  steps: [
    { id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'], leaves: ['commit'] },
    { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, leaves: ['verdict'] },
    { id: 'land', kind: 'script', command: 'node "$BOTYARD_TRACK_TOOLS/land.mjs"', needs: ['commit'], leaves: ['commit'] },
  ],
  lines: [
    { from: 'build', to: 'land', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' },
    { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'land', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
  ],
}

/** A yard whose landing script answers what `answers` holds next: 'wait' (the folder is in the way) or 'pass'. */
function yard(answers) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-landing-'))
  const folder = path.join(dataDir, 'repo')
  fs.mkdirSync(folder)
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  for (const [id, name] of [['b1', 'Builder'], ['j1', 'Judge']]) store.put('agents', { id, companyId: 'co', name, status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: folder, isPrimary: true })
  saveTrack(store, 'co', WAITING, { now: T0, actor: OWNER })
  let started = 0
  const io = {
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      started += 1
      const answer = answers.length > 1 ? answers.shift() : answers[0]
      const out = answer === 'pass' ? { verdict: 'pass', leaves: { commit: spec.env.BOTYARD_IN_COMMIT }, numbers: { merged: 1 } }
        : { verdict: 'fail', findings: 'The project\'s folder has changes to files this merge touches: notes.md. Nothing was merged.', wait: { why: 'folder', files: ['notes.md'] } }
      fs.writeFileSync(spec.env.BOTYARD_STEP_OUT, JSON.stringify(out))
      fs.writeFileSync(spec.logFile, '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode: 0, timedOut: false }))
      return 1
    },
    alive: () => false, inMain: async () => true, changedFiles: async () => ['src/lamp.mjs'],
  }
  startRequest(store, 'co', { track: 'waiting', title: 'Harbour lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const clock = { now: T0 }
  const tick = (ms = 1000) => tickTracks(store, { dataDir, io, now: (clock.now += ms) })
  const tripId = () => store.row('SELECT id FROM trips').id
  const says = async (stepId, docs) => {
    const jobId = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status = 'working'", tripId(), stepId)[0]?.jobId
    assert.ok(jobId, `a job is working on "${stepId}"`)
    for (const [key, body] of Object.entries(docs)) putDocument(store, jobId, key, { body }, { now: clock.now, actor: { agent: 'x' } })
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', jobId), status: 'done' })
    await tick()
  }
  const rows = (stepId) => store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? ORDER BY created_at', tripId(), stepId)
  return { store, clock, tick, says, rows, started: () => started, trip: () => store.object('SELECT raw FROM trips WHERE id = ?', tripId()) }
}

test('a landing that finds the folder in the way is tried again later as the same round: no line is taken, and the builder gets nothing', async () => {
  const y = yard(['wait', 'pass'])
  await y.tick()
  await y.says('build', { commit: 'aaa1111' })
  await y.tick()
  assert.equal(y.started(), 1)
  let trip = y.trip()
  assert.equal(trip.status, 'running')
  assert.equal(trip.current, 'land', 'the trip stays at the landing step')
  assert.match(trip.reason, /^Waits, tried again in 5 min: The project's folder has changes to files this merge touches: notes\.md/)
  assert.deepEqual([trip.waits.why, trip.waits.files, trip.waits.tries], ['folder', ['notes.md'], 1])
  assert.deepEqual(y.rows('land').map((r) => [r.status, r.try, r.attempt || 1]), [['retried', 1, 1], ['waiting', 1, 2]])
  assert.deepEqual(trip.rounds || {}, {}, 'no round back to the builder was used')
  assert.equal(y.rows('build').length, 1, 'the builder was not asked again')
  // Before its time nothing starts; after five minutes it is tried again, and lands.
  await y.tick(4 * MIN)
  assert.equal(y.started(), 1)
  await y.tick(2 * MIN)
  await y.tick()
  assert.equal(y.started(), 2)
  trip = y.trip()
  assert.equal(trip.status, 'done')
  assert.equal(trip.waits, null)
  assert.equal(trip.reason, '')
  assert.equal(y.store.object('SELECT raw FROM requests').status, 'done')
})

test('a landing that waited out all its tries goes to the ruling with the reason, not to the builder', async () => {
  const y = yard(['wait'])
  await y.tick()
  await y.says('build', { commit: 'aaa1111' })
  for (let n = 0; n < WAIT_RULE.attempts + 2; n += 1) { await y.tick(31 * MIN); await y.tick() }
  assert.equal(y.started(), WAIT_RULE.attempts)
  const trip = y.trip()
  assert.equal(trip.current, 'rule')
  assert.equal(y.rows('build').length, 1, 'the builder was not asked again')
  const ruling = y.rows('rule')[0]
  assert.match(ruling.inputs.findings, /The project's folder has changes to files this merge touches: notes\.md/)
  assert.match(ruling.inputs.findings, /Tried 9 times\. This is not in the work, so it is not sent back to its builder/)
})

// ── the numbers ─────────────────────────────────────────────────────────────────────

test('time between first run and main is split into legs: a run counts as what it was, a gap as waiting for what came next', () => {
  const at = (minute) => T0 + minute * MIN
  const legs = legsOf([
    { from: at(0), to: at(10), kind: 'build' },
    { from: at(30), to: at(40), kind: 'check' },
    { from: at(45), to: at(50), kind: 'build' },      // after a check: a fix round
    { from: at(60), to: at(65), kind: 'check' },
    { from: at(70), to: at(72), kind: 'ruling' },
    { from: at(190), to: at(195), kind: 'landing' },
  ], at(0), at(200))
  assert.deepEqual(Object.fromEntries(LEGS.map((leg) => [leg, Math.round(legs[leg])]).filter(([, m]) => m)), {
    building: 10, 'waiting for a check to start': 30, checking: 15, 'waiting for a fix round to start': 5, 'fix rounds': 5,
    'waiting for a ruling': 7, 'waiting for the landing step': 123, landing: 5,
  })
  assert.equal(Math.round(LEGS.reduce((n, leg) => n + legs[leg], 0)), 200, 'every minute is counted once')
  assert.equal(Math.round(legsOf([{ from: at(0), to: at(10), kind: 'build' }], at(0), at(100))['waiting for the landing step']), 90, 'nothing more ran: it waited to land')
})

test('the Health row gives the median and the worst from first run to main, and asks for a fix when a landing has waited an hour', async () => {
  const y = yard(['wait', 'pass'])
  await y.tick()
  const buildJob = y.rows('build')[0].jobId
  y.store.put('runs', { id: 'r1', companyId: 'co', agentId: 'b1', issueId: buildJob, status: 'succeeded', startedAt: new Date(T0).toISOString(), finishedAt: new Date(T0 + MIN).toISOString() })
  await y.says('build', { commit: 'aaa1111' })
  await y.tick()
  const rows = (sql, ...args) => y.store.rows(sql, ...args)
  let n = landingNumbers(rows, { now: y.clock.now + 90 * MIN })
  assert.equal(n.reached, 0)
  assert.deepEqual(n.waiting.map((w) => [w.job, w.project, w.why, w.files, w.minutes]), [['LH-1', 'Harbour', 'folder', ['notes.md'], 90]])
  assert.deepEqual(n.tries, { landed: 0, onRedMain: 0, waited: 1, sentBack: 0 })
  let health = await landingProbe({ seen: async () => n }).run()
  assert.equal(health.state, 'needs_setup')
  assert.match(health.detail, /1 landing waits now: LH-1 \(Harbour\), 1\.5 h, the project's folder is in the way: notes\.md/)
  assert.match(health.fix, /Commit or discard the changes/)
  // It lands at its next try: 2 hours after the builder's first run.
  await y.tick(120 * MIN - (y.clock.now - T0))
  await y.tick()
  n = landingNumbers(rows, { now: y.clock.now + MIN })
  assert.deepEqual([n.reached, n.medianMinutes, n.worst.job, n.waiting.length], [1, 120, 'LH-1', 0])
  assert.deepEqual(n.tries, { landed: 1, onRedMain: 0, waited: 1, sentBack: 0 })
  health = await landingProbe({ seen: async () => n }).run()
  assert.equal(health.state, 'ready')
  assert.match(health.detail, /^In seven days 1 request reached main: from first run to main, median 2 h, worst 2 h \(LH-1\)\. The landing step was tried 2 times: 1 merged, 0 went back to the builder, 1 waited for a reason not in the work\.$/)
  assert.equal((await landingProbe({ seen: async () => null }).run()).state, 'not_checked')
  const red = await landingProbe({ seen: async () => ({ ...n, redMain: [{ project: 'Harbour', failing: 2, summary: 'Merged aaa into main as bbb. Not pushed. The tests (npm test) failed on the merged tree exactly as on main without this work:\n- old' }] }) }).run()
  assert.equal(red.state, 'needs_setup')
  assert.match(red.detail, /Main fails its own tests in Harbour: work that adds no failure still lands there\./)
  assert.match(red.fix, /Fix main's own tests: The tests \(npm test\) failed on the merged tree exactly as on main/)
})

test('the same failure printed with its paths wrapped another way is one failure, not main\'s and the work\'s apart', () => {
  // Node prints a list on one line or on several by how long its paths are, and main's folder is not the trial tree's.
  const short = "Error: Cannot find module 'dep'\nrequireStack: [ '/tmp/a/botyard-land-ZSz6bF/[eval]' ]\n"
  const long = "Error: Cannot find module 'dep'\nrequireStack: [\n  '/tmp/a/botyard-land-main-QQ12ab/[eval]'\n]\n"
  const cause = whoseFailure({ failed: true, output: long }, { output: short }, { strip: ['/tmp/a/botyard-land-ZSz6bF', '/tmp/a/botyard-land-main-QQ12ab'] })
  assert.equal(cause.whose, 'main')
  assert.equal(cause.known, true)
  const other = whoseFailure({ failed: true, output: long }, { output: "Error: Cannot find module 'other'\n" })
  assert.equal(other.whose, 'work')
})

// ── how long the tests may take (test-limit.mjs) ──────────────────────────────────

/** A test command that takes 20 s: far past the limit the tests below set, and passing when left to end. */
const SLOW = `node -e "setTimeout(() => {}, 20000)"`
const TINY = { BOTYARD_TEST_LIMIT_MIN: '0.02' }

test('the tests step stops a run past BOTYARD_TEST_LIMIT_MIN and names that limit; under the default it passes', () => {
  const dir = repo()
  const folder = workFolder(dir, 'lamp', { 'lamp.mjs': 'export const lit = true\n' })
  const stopped = runTests(folder, { ...TINY, BOTYARD_IN_TEST_COMMAND: SLOW })
  assert.equal(stopped.verdict, 'fail')
  assert.match(stopped.findings, /stopped: its time limit of 0\.02 min/)
  assert.equal(runTests(folder, { BOTYARD_TEST_LIMIT_MIN: '' }).verdict, 'pass')
  assert.equal(testLimitMs({}), 120 * MIN)
})

test('the landing stops a run past the limit, says so, and does not ask main or merge', () => {
  const dir = repo()
  const commit = branchCommit(dir, 'lamp', { 'lamp.mjs': 'export const lit = true\n' })
  const got = land(dir, commit, { ...TINY, BOTYARD_IN_TEST_COMMAND: SLOW })
  assert.equal(got.verdict, 'fail')
  assert.match(got.findings, /failed on the merged tree \(stopped: its time limit of 0\.02 min\)/)
  assert.equal(inMain(dir, commit), false)
  assert.equal(fs.existsSync(path.join(dir, '.git', 'botyard-land')), false, 'nothing about main was kept')
})

test('a step that runs the tests gets room for them whatever its track says, and a stop names that room', async () => {
  const step = (tool, timeoutSec) => ({ command: `node "$BOTYARD_TRACK_TOOLS/${tool}"`, timeoutSec })
  assert.equal(scriptLimitSec(step('tests.mjs', 3900), {}), 2 * 7200 + 3600)
  assert.equal(scriptLimitSec(step('land.mjs', 3600), {}), 4 * 7200 + 3600)
  assert.equal(scriptLimitSec(step('brief.mjs', 60), {}), 60)
  assert.equal(scriptLimitSec(step('tests.mjs', 3900), { BOTYARD_TEST_LIMIT_MIN: '100000' }), 24 * 3600)

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-landing-'))
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: dataDir, isPrimary: true })
  saveTrack(store, 'co', { key: 'slow', title: 'Slow', steps: [{ id: 'tests', kind: 'script', title: 'Tests', command: 'node "$BOTYARD_TRACK_TOOLS/tests.mjs"', timeoutSec: 60 }, { id: 'ask', kind: 'gate', title: 'Ask', words: 'Look.' }], lines: [{ from: 'tests', to: 'ask', on: 'fail' }] }, { now: T0, actor: OWNER })
  const specs = []
  const io = {
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      specs.push(spec)
      fs.writeFileSync(spec.logFile, '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode: null, timedOut: true }))
      return 1
    },
    alive: () => false, inMain: async () => true, changedFiles: async () => [],
  }
  startRequest(store, 'co', { track: 'slow', title: 'Harbour lamp', projectId: 'p1' }, { now: T0, actor: OWNER })
  for (let i = 1; i <= 3; i++) await tickTracks(store, { dataDir, io, now: T0 + i * 1000 })
  assert.equal(specs[0].timeoutSec, scriptLimitSec({ ...step('tests.mjs', 60) }))
  const tried = store.objects('SELECT raw FROM trip_steps')[0]
  assert.match(tried.snapshot.findings, new RegExp(`Stopped at its time limit of ${specs[0].timeoutSec} s\\.`))
})
