/**
 * A landing never takes away tests unseen (track-tools/land-tests.mjs, land.mjs): work that deletes a test file goes
 * back unless its commit messages name the file, and a repository's own test floor runs on the merged tree even when
 * the request names no test command (as one made from a GitHub issue does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TRACK_TOOLS } from '../server/engine/tracks.mjs'
import { isTestFile, loweredOf, removedByCommit, removedTests, unnamedOf } from '../server/engine/track-tools/land-tests.mjs'

process.env.BOTYARD_GIT_ALLOW = 'commit,push,merge,rebase,clean,worktree'
process.env.BOTYARD_GIT_MAIN_ONLY = '1'
for (const [key, value] of Object.entries({ GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' })) process.env[key] ??= value

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-tests-'))
  git(dir, 'init', '-q', '-b', 'main')
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'first')
  return dir
}
/** A branch that writes `files`, deletes `gone` and moves `moved` ([from, to]), committed with `message`. */
function work(dir, name, { files = {}, gone = [], moved = [], message = `work on ${name}` }) {
  git(dir, 'checkout', '-q', '-b', name)
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text)
  for (const file of gone) git(dir, 'rm', '-q', file)
  for (const [from, to] of moved) git(dir, 'mv', from, to)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', message)
  const sha = git(dir, 'rev-parse', 'HEAD')
  git(dir, 'checkout', '-q', 'main')
  return sha
}
function land(dir, commit, more = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'land-tests-out-')), 'out.json')
  const r = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land.mjs')], { env: { ...process.env, BOTYARD_PROJECT_FOLDER: dir, BOTYARD_MAIN: 'main', BOTYARD_REQUEST_TITLE: 'Harbour lamp', BOTYARD_IN_COMMIT: commit, BOTYARD_LAND_INSTALL: '0', ...more, BOTYARD_STEP_OUT: out }, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(fs.readFileSync(out, 'utf8'))
}
const inMain = (dir, commit) => spawnSync('git', ['-C', dir, 'merge-base', '--is-ancestor', commit, 'main']).status === 0

test('a test file is known by the names the common runners look for', () => {
  for (const file of ['studio/test/lamp.test.mjs', 'src/lamp.spec.ts', 'tests/test_lamp.py', 'lamp_test.go', 'crew/tests/test_lamp.py', 'test/test_lamp.gd', 'a\\b\\lamp.test.js']) assert.ok(isTestFile(file), file)
  for (const file of ['src/lamp.mjs', 'test/fixtures/lamp.json', 'tests/helpers.py', 'contest.py', 'latest_news.md', 'test-home.mjs']) assert.ok(!isTestFile(file), file)
})

test('a removed test file is named by its path or its file name in a message', () => {
  const removed = ['studio/test/lamp.test.mjs', 'crew/tests/test_wick.py']
  assert.deepEqual(unnamedOf(removed, 'Lamp tests go: studio/test/lamp.test.mjs covered a page that is gone'), ['crew/tests/test_wick.py'])
  assert.deepEqual(unnamedOf(removed, 'lamp.test.mjs and test_wick.py are folded into beam.test.mjs'), [])
  assert.deepEqual(unnamedOf(removed, 'The lamp shows its errors'), removed)
})

test('work that deletes a test file and does not say so goes back, and nothing is merged', () => {
  const dir = repo({ 'lamp.mjs': 'export const on = 1\n', 'lamp.test.mjs': 'test\n', 'wick.test.mjs': 'test\n' })
  const sha = work(dir, 'quiet', { files: { 'lamp.mjs': 'export const on = 2\n' }, gone: ['lamp.test.mjs'], message: 'The lamp shows its errors' })
  assert.deepEqual(removedTests({ repo: dir, commit: sha }), { removed: ['lamp.test.mjs'], unnamed: ['lamp.test.mjs'], lowered: [] })
  const out = land(dir, sha)
  assert.equal(out.verdict, 'fail')
  assert.match(out.findings, /deletes test files and its commit messages do not say so: lamp\.test\.mjs/)
  assert.match(out.findings, /bring the files back from main/)
  assert.equal(out.wait, undefined, 'it is the work\'s to fix, not a wait')
  assert.ok(!inMain(dir, sha))
})

test('a deletion the messages name lands, and so does a renamed test file', () => {
  const dir = repo({ 'lamp.mjs': 'export const on = 1\n', 'lamp.test.mjs': 'test\n', 'wick.test.mjs': 'test\n' })
  const named = work(dir, 'named', { gone: ['lamp.test.mjs'], files: { 'lamp.mjs': 'export const on = 2\n' }, message: 'lamp.test.mjs goes: its page is gone' })
  assert.equal(land(dir, named).verdict, 'pass')
  assert.ok(inMain(dir, named))
  const moved = work(dir, 'moved', { moved: [['wick.test.mjs', 'beam.test.mjs']], message: 'The wick is a beam now' })
  assert.deepEqual(removedTests({ repo: dir, commit: moved }), { removed: [], unnamed: [], lowered: [] })
  assert.equal(land(dir, moved).verdict, 'pass')
})

test('a repository\'s own test floor runs on the merged tree with no test command, and a failing floor sends the work back', () => {
  // The floor here reads a file the work may change; the real one (tools/test-floor.mjs) runs every suite.
  const floor = "const fs = require('fs'); const n = Number(fs.readFileSync('count.txt', 'utf8')); console.log('ℹ pass ' + n); if (n < 3) { console.error('✖ studio: ' + n + ' tests passed, under the floor of 3'); process.exit(1) }\n"
  const dir = repo({ 'tools/test-floor.mjs': floor.replace(/require\('fs'\)/, "(await import('node:fs')).default"), 'count.txt': '5\n' })
  const fine = work(dir, 'fine', { files: { 'count.txt': '4\n' } })
  const ok = land(dir, fine)
  assert.equal(ok.verdict, 'pass', ok.findings)
  const short = work(dir, 'short', { files: { 'count.txt': '2\n' } })
  const out = land(dir, short)
  assert.equal(out.verdict, 'fail')
  assert.match(out.findings, /The test floor \(tools\/test-floor\.mjs\) failed on the merged tree/)
  assert.ok(!inMain(dir, short))
})

test('from the command line it says what was removed and ends with status 1 when one is not named', () => {
  const dir = repo({ 'lamp.test.mjs': 'test\n', 'lamp.mjs': '1\n' })
  const sha = work(dir, 'quiet', { gone: ['lamp.test.mjs'], message: 'tidy' })
  const r = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land-tests.mjs'), '--repo', dir, '--base', 'main', '--commit', sha], { encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.deepEqual(JSON.parse(r.stdout), { removed: ['lamp.test.mjs'], unnamed: ['lamp.test.mjs'], lowered: [] })
  assert.equal(spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land-tests.mjs'), '--repo', dir, '--commit', 'nope'], { encoding: 'utf8' }).status, 2)
})

test('a message that names the file but only says the test "is back" does not count as owning up to the deletion', () => {
  const removed = ['studio/test/lamp.test.mjs']
  assert.deepEqual(unnamedOf(removed, 'The lamp test is back: lamp.test.mjs'), removed)
  assert.deepEqual(unnamedOf(removed, 'studio/test/lamp.test.mjs is back\nthe test file was lost'), removed)
  assert.deepEqual(unnamedOf(removed, 'The lamp tests moved on\nlamp.test.mjs is removed on purpose'), [])
  assert.deepEqual(unnamedOf(removed, 'Dropped studio/test/lamp.test.mjs'), [])
})

test('a landing refuses a deleted test file whose message names it and says it is back', () => {
  const dir = repo({ 'lamp.mjs': 'export const on = 1\n', 'lamp.test.mjs': 'test\n' })
  const sha = work(dir, 'back', { gone: ['lamp.test.mjs'], message: 'The lamp.test.mjs test is back' })
  assert.deepEqual(removedTests({ repo: dir, commit: sha }), { removed: ['lamp.test.mjs'], unnamed: ['lamp.test.mjs'], lowered: [] })
  assert.equal(land(dir, sha).verdict, 'fail')
  assert.ok(!inMain(dir, sha))
  const said = work(dir, 'said', { gone: ['lamp.test.mjs'], message: 'lamp.test.mjs is removed: the lamp is gone' })
  assert.equal(land(dir, said).verdict, 'pass')
})

test('a person can check a direct commit or a merge already on main', () => {
  const dir = repo({ 'lamp.mjs': '1\n', 'lamp.test.mjs': 'test\n' })
  git(dir, 'rm', '-q', 'lamp.test.mjs')
  git(dir, 'commit', '-qm', 'The lamp test is back')
  const direct = git(dir, 'rev-parse', 'HEAD')
  assert.deepEqual(removedByCommit({ repo: dir, commit: direct }), { removed: ['lamp.test.mjs'], unnamed: ['lamp.test.mjs'], lowered: [] })
  const cli = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land-tests.mjs'), '--repo', dir, '--check', direct], { encoding: 'utf8' })
  assert.equal(cli.status, 1)
  const other = repo({ 'lamp.mjs': '1\n', 'lamp.test.mjs': 'test\n', 'beam.mjs': '1\n' })
  const side = work(other, 'side', { gone: ['lamp.test.mjs'], message: 'The lamp test is back' })
  fs.writeFileSync(path.join(other, 'beam.mjs'), '2\n')
  git(other, 'commit', '-qam', 'beam')
  git(other, 'merge', '-q', '--no-ff', '-m', 'Merge: the lamp test is back', side)
  assert.deepEqual(removedByCommit({ repo: other, commit: 'HEAD' }), { removed: ['lamp.test.mjs'], unnamed: ['lamp.test.mjs'], lowered: [] })
  const quiet = repo({ 'lamp.test.mjs': 'test\n', 'lamp.mjs': '1\n' })
  assert.deepEqual(removedByCommit({ repo: quiet, commit: 'HEAD' }), { removed: [], unnamed: [], lowered: [] })
})

test('a floor is lower only where a suite number dropped', () => {
  assert.deepEqual(loweredOf('{"how":"x","studio":1505,"crew":738}', '{"how":"y","studio":1495,"crew":739}'), [{ suite: 'studio', from: 1505, to: 1495 }])
  assert.deepEqual(loweredOf('{"studio":10}', '{"studio":12,"crew":3}'), [])
  assert.deepEqual(loweredOf('', '{"studio":1}'), [])
  assert.deepEqual(loweredOf('{"studio":10}', 'not json'), [])
})

test('work that lowers the test floor and takes out no test goes back; raising it, or lowering it with a named removal, lands', () => {
  const floor = (studio) => JSON.stringify({ how: 'fewest tests', studio, crew: 5 }) + '\n'
  const dir = repo({ 'lamp.mjs': '1\n', 'lamp.test.mjs': 'test\n', 'beam.test.mjs': 'test\n', 'tools/test-floor.json': floor(20) })
  const low = work(dir, 'low', { files: { 'tools/test-floor.json': floor(18) }, message: 'Lower the floor to match the sandbox' })
  assert.deepEqual(removedTests({ repo: dir, commit: low }), { removed: [], unnamed: [], lowered: [{ suite: 'studio', from: 20, to: 18 }] })
  const cli = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land-tests.mjs'), '--repo', dir, '--base', 'main', '--commit', low], { encoding: 'utf8' })
  assert.equal(cli.status, 1)
  const refused = land(dir, low)
  assert.equal(refused.verdict, 'fail')
  assert.match(refused.findings, /lowers the test floor in tools\/test-floor\.json \(studio 20 to 18\) and takes out no test file/)
  assert.ok(!inMain(dir, low))
  const high = work(dir, 'high', { files: { 'tools/test-floor.json': floor(22) }, message: 'Raise the floor' })
  assert.deepEqual(removedTests({ repo: dir, commit: high }).lowered, [])
  assert.equal(land(dir, high).verdict, 'pass')
  const out = work(dir, 'out', { gone: ['beam.test.mjs'], files: { 'tools/test-floor.json': floor(19) }, message: 'beam.test.mjs is removed: the beam is gone, and the floor goes down with it' })
  assert.equal(land(dir, out).verdict, 'pass')
})

test('a push refuses a deleted test file its messages do not name and a lowered floor, and lets a named removal through', { skip: process.platform === 'win32' && 'git hooks there run through its own shell and ignore the file mode' }, () => {
  const hook = path.join(TRACK_TOOLS, '..', '..', '..', '..', 'tools', 'hooks', 'pre-push')
  const floor = (studio) => JSON.stringify({ how: 'fewest tests', studio }) + '\n'
  const dir = repo({ 'lamp.mjs': '1\n', 'lamp.test.mjs': 'test\n', 'beam.test.mjs': 'test\n', 'tools/test-floor.json': floor(20),
    'tools/release-check.mjs': '', 'tools/hooks/pre-push': fs.readFileSync(hook, 'utf8'),
    'studio/server/engine/track-tools/land-tests.mjs': fs.readFileSync(path.join(TRACK_TOOLS, 'land-tests.mjs'), 'utf8'),
    ...Object.fromEntries(['safe-git.mjs', 'repositories.mjs', 'home.mjs'].map((name) => [`studio/server/lib/${name}`, fs.readFileSync(path.join(TRACK_TOOLS, '..', '..', 'lib', name), 'utf8')])) })
  fs.chmodSync(path.join(dir, 'tools/hooks/pre-push'), 0o755)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'the hook runs')
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'land-tests-remote-'))
  git(remote, 'init', '-q', '--bare')
  git(dir, 'remote', 'add', 'origin', remote)
  git(dir, 'push', '-q', 'origin', 'main')
  git(dir, 'config', 'core.hooksPath', 'tools/hooks')
  const push = () => spawnSync('git', ['-C', dir, 'push', '-q', 'origin', 'main'], { encoding: 'utf8' })
  const commit = (message, change) => { change(); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', message) }
  commit('tidy', () => fs.rmSync(path.join(dir, 'lamp.test.mjs')))
  const quiet = push()
  assert.equal(quiet.status, 1, quiet.stderr + quiet.stdout)
  assert.match(quiet.stderr, /takes tests away unseen.*lamp\.test\.mjs/)
  git(dir, 'reset', '-q', '--hard', 'origin/main')
  commit('Lower the floor to match the sandbox', () => fs.writeFileSync(path.join(dir, 'tools/test-floor.json'), floor(18)))
  const low = push()
  assert.equal(low.status, 1, low.stderr)
  assert.match(low.stderr, /"lowered":\[\{"suite":"studio","from":20,"to":18\}\]/)
  git(dir, 'reset', '-q', '--hard', 'origin/main')
  commit('beam.test.mjs is removed: the beam is gone', () => { fs.rmSync(path.join(dir, 'beam.test.mjs')); fs.writeFileSync(path.join(dir, 'tools/test-floor.json'), floor(19)) })
  const named = push()
  assert.equal(named.status, 0, named.stderr)
})
