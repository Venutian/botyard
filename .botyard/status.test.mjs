/**
 * Tests for .botyard/status.mjs, Botyard's goal reader. Each case builds a small repo and crew folder in a temporary
 * folder, so every figure the reader prints can be checked against files the test wrote. Run:
 *   node --test .botyard/status.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const READER = join(HERE, 'status.mjs')
const FLOOR = join(HERE, '..', 'tools', 'test-floor.mjs')
const DONE_WHEN = 'studio test suite and crew test suite pass on main (run their documented test commands, count), every page has a phone view (count pages versus phone views from the repo), crew watch 0 critical faults for 7 days (read the watch state file; not measured if absent)'
const NOW_S = Date.now() / 1000
const today = (daysBack = 0) => {
  const ms = Date.now() - daysBack * 86400e3
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 10)
}

/** A repo with the reader in .botyard/, a dock of pages, phone screens, and a crew folder with the given files. */
function yard({ dock = ['attention', 'work', 'status'], screens = ['jobs', 'status'], tabs = ['home', 'studio'], crew = {}, floors = { studio: 100, crew: 50 }, evidence = null, afterCommit = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'botyard-status-'))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, '.botyard'), { recursive: true })
  copyFileSync(READER, join(repo, '.botyard', 'status.mjs'))
  mkdirSync(join(repo, 'studio', 'src', 'ui'), { recursive: true })
  mkdirSync(join(repo, 'studio', 'test'), { recursive: true })
  mkdirSync(join(repo, 'tools'), { recursive: true })
  copyFileSync(FLOOR, join(repo, 'tools', 'test-floor.mjs'))
  writeFileSync(join(repo, 'tools', 'test-floor.json'), JSON.stringify(floors))
  writeFileSync(join(repo, 'studio', 'src', 'ui', 'studio.js'), `const DOCK = [\n${dock.map((id) => `  { id: '${id}', name: 'X' },`).join('\n')}\n]\n`)
  writeFileSync(join(repo, 'App.tsx'), `export type Tab = ${tabs.map((t) => `'${t}'`).join(' | ')};\n${screens.map((s) => `{route.name === '${s}' ? <X /> : null}`).join('\n')}\n`)
  const home = join(root, 'home')
  mkdirSync(join(home, 'crew'), { recursive: true })
  for (const [name, data] of Object.entries(crew)) writeFileSync(join(home, 'crew', name), typeof data === 'string' ? data : JSON.stringify(data))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x')
  const head = git(repo, 'rev-parse', 'HEAD')
  if (evidence) writeFileSync(join(repo, '.botyard', 'test-evidence.json'), JSON.stringify({ head, dirty: false, branch: 'main', ...evidence }))
  if (afterCommit) afterCommit(repo)
  return { root, repo, home, head }
}

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout.trim()
/** What node --test and unittest print at the end of a run. */
const studioOut = (pass, fail = 0) => `ℹ tests ${pass + fail}\nℹ pass ${pass}\nℹ fail ${fail}`
const crewOut = (n, bad = 0) => `Ran ${n} tests in 3.2s\n\n${bad ? `FAILED (failures=${bad})` : 'OK'}`
const ran = (studio, crew) => ({ suites: { studio: { summary: studio }, crew: { summary: crew } } })

function read(y, args = ['--project', 'Botyard', '--done-when', DONE_WHEN]) {
  const started = Date.now()
  const out = spawnSync(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), ...args], {
    cwd: y.repo, encoding: 'utf8', timeout: 20000, env: { ...process.env, BOTYARD_HOME: y.home },
  })
  rmSync(y.root, { recursive: true, force: true })
  return { code: out.status, json: out.status === 0 ? JSON.parse(out.stdout) : null, ms: Date.now() - started, stderr: out.stderr }
}

const watch = ({ at = NOW_S, evidence = [], detail = 'every suite is green on main', tonight = { fixes: [], skipped: [] }, date = today() } = {}) => ({
  date, at, tonight, signals: [{ id: 'tests_red', value: evidence.length, over: evidence.length > 0, detail, evidence }],
})
const partOf = (json, words) => json.left.find((l) => l.what.includes(words))

test('the real repo: exits 0 well inside 20 s with one JSON object in the documented shape', () => {
  const started = Date.now()
  const out = spawnSync(process.execPath, [READER, '--project', 'Botyard', '--done-when', 'x'], { cwd: join(HERE, '..'), encoding: 'utf8', timeout: 20000 })
  assert.equal(out.status, 0, out.stderr)
  assert.ok(Date.now() - started < 20000)
  const json = JSON.parse(out.stdout)
  for (const key of ['project', 'headline', 'done', 'left', 'percent', 'percentHow', 'nextStep', 'waits', 'updated']) assert.ok(key in json, key)
  assert.equal(json.project, 'Botyard')
  assert.ok(json.percent >= 0 && json.percent <= 100)
  for (const l of json.left) assert.ok(typeof l.what === 'string' && 'number' in l)
})

test('no crew files: the watch and the crew suite are not measured, and the percent counts only the pages', () => {
  const r = read(yard())
  assert.equal(r.code, 0)
  assert.match(partOf(r.json, 'Crew watch').what, /not there/)
  assert.equal(partOf(r.json, 'Crew watch').number, 'not measured')
  assert.equal(partOf(r.json, 'Crew test suite').number, 'not measured')
  assert.equal(r.json.percent, 100, 'the one measured part, the pages, is met')
  assert.match(r.json.percentHow, /1 of 1 measured parts met; 3 of 4 parts not measured/)
})

test('both suites: the saved run output is counted again against the floors and both parts are met', () => {
  const r = read(yard({ evidence: ran(studioOut(120), crewOut(60)) }))
  assert.match(r.json.done.find((d) => d.startsWith('studio:')), /^studio: 120 tests passed \(floor 100\)/)
  assert.match(r.json.done.find((d) => d.startsWith('crew:')), /^crew: 60 tests passed \(floor 50\)/)
  assert.ok(r.json.left.every((l) => !/test suite/.test(l.what)))
  assert.match(r.json.done.find((d) => d.startsWith('studio:')), /commit [0-9a-f]{8}, in main/)
})

test('both suites: a commit that is not in main is labelled a worktree result, never a main pass', () => {
  const y = yard({ afterCommit: (repo) => {
    git(repo, 'checkout', '-q', '-b', 'work')
    writeFileSync(join(repo, 'x.txt'), 'x')
    git(repo, 'add', '-A')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'y')
    writeFileSync(join(repo, '.botyard', 'test-evidence.json'), JSON.stringify({ head: git(repo, 'rev-parse', 'HEAD'), dirty: false, branch: 'work', ...ran(studioOut(120), crewOut(60)) }))
  } })
  const r = read(y)
  assert.match(r.json.done.find((d) => d.startsWith('studio:')), /on work, not in main yet: a worktree result, not a main pass/)
})

test('both suites: a count under the floor is measured and not met; a run with no summary is not measured', () => {
  const r = read(yard({ evidence: ran(studioOut(90), '') }))
  assert.match(partOf(r.json, 'studio: 90 tests passed, under the floor').what, /under the floor of 100/)
  assert.equal(partOf(r.json, 'Crew test suite').number, 'not measured')
  assert.match(partOf(r.json, 'Crew test suite').what, /no test count found/)
})

test('both suites: a failing test is never a pass, even when the passed count is above the floor', () => {
  const r = read(yard({ evidence: ran(studioOut(119, 1), crewOut(70, 1)) }))
  const studio = partOf(r.json, 'studio: 1 tests failed')
  const crew = partOf(r.json, 'crew: 1 tests failed')
  assert.equal(studio.number, 1)
  assert.equal(crew.number, 1)
  assert.ok(!r.json.done.some((d) => /^(studio|crew):/.test(d)))
})

test('both suites: failing tests count against the pass total', () => {
  const r = read(yard({ evidence: ran(studioOut(120), crewOut(55, 8)) }))
  const crew = partOf(r.json, 'crew: 47 tests passed')
  assert.ok(crew)
  assert.equal(crew.number, 8)
})

test('both suites: no evidence, evidence for another commit, or one taken with uncommitted changes is not measured', () => {
  const none = read(yard())
  assert.match(partOf(none.json, 'Studio test suite').what, /no test evidence is kept/)
  assert.equal(partOf(none.json, 'Crew test suite').number, 'not measured')
  const other = read(yard({ evidence: { head: 'a'.repeat(40), ...ran(studioOut(120), crewOut(60)) } }))
  assert.match(partOf(other.json, 'Studio test suite').what, /evidence is for commit aaaaaaaa/)
  const dirtyRun = read(yard({ evidence: { dirty: true, ...ran(studioOut(120), crewOut(60)) } }))
  assert.match(partOf(dirtyRun.json, 'Crew test suite').what, /uncommitted changes/)
  const edited = read(yard({ evidence: ran(studioOut(120), crewOut(60)), afterCommit: (repo) => writeFileSync(join(repo, 'App.tsx'), 'changed') }))
  assert.match(partOf(edited.json, 'Studio test suite').what, /uncommitted changes/)
})

test('both suites: the floors are read as they stand now, so raising one past the saved count unmeets it', () => {
  const r = read(yard({ floors: { studio: 200, crew: 50 }, evidence: ran(studioOut(120), crewOut(60)) }))
  assert.match(partOf(r.json, 'studio: 120 tests passed, under the floor of 200').what, /under the floor/)
})

test('the crew watch no longer stands in for the crew suite: its report is not read for that part', () => {
  const r = read(yard({ crew: { 'crew-watch.json': watch({ evidence: ['botyard: tests.test_a.A.test_x'] }) } }))
  assert.match(partOf(r.json, 'Crew test suite').what, /no test evidence/)
})

test('pages: a dock page with no phone screen of its name is counted as missing', () => {
  const r = read(yard({ dock: ['attention', 'work', 'status', 'settings', 'tracks'], screens: ['jobs', 'status'] }))
  const pages = partOf(r.json, 'phone screen')
  assert.equal(pages.number, 2)
  assert.match(pages.what, /settings, tracks \(3 of 5 PC pages/)
})

test('pages: every dock page with a phone screen or tab is met', () => {
  const r = read(yard({ dock: ['attention', 'work', 'chats', 'launch'], screens: ['jobs', 'chat', 'launch'] }))
  assert.ok(r.json.done.includes('4 of 4 PC pages have a phone screen'))
})

test('pages: a repo without the dock list is not measured, never 0 of 0 met', () => {
  const y = yard()
  writeFileSync(join(y.repo, 'studio', 'src', 'ui', 'studio.js'), 'nothing here\n')
  const r = read(y)
  assert.equal(partOf(r.json, 'Every page has a phone view').number, 'not measured')
  assert.equal(r.json.percent, null)
})

test('crew watch: fix records in the last 7 days and the last night\'s faults are counted, older ones are not', () => {
  const state = { fixes: [
    { date: today(10), topic: 'blocked' },
    { date: today(5), topic: 'landings' },
    { date: today(2), topic: 'blocked' },
    { date: today(0), topic: 'playbook' },
    { date: today(0), topic: 'playbook', day: true },
  ] }
  const last = watch({ tonight: { fixes: ['playbook'], skipped: [['sandbox', 'over the 2-a-night cap']] } })
  const r = read(yard({ crew: { 'crew-watch-state.json': state, 'crew-watch.json': last } }))
  const faults = partOf(r.json, 'critical faults')
  assert.equal(faults.number, 4, 'landings, blocked, playbook and sandbox; the 10-day-old record and the repeats are not counted')
  assert.match(faults.what, /on 3 of the last 7 nights/)
})

test('crew watch: no fault on record and no night history is not proof of 7 clean nights, so it is not measured', () => {
  const r = read(yard({ crew: { 'crew-watch-state.json': { fixes: [{ date: today(9), topic: 'blocked' }] }, 'crew-watch.json': watch() } }))
  const part = partOf(r.json, 'Crew watch 0 critical faults')
  assert.equal(part.number, 'not measured')
  assert.match(part.what, /only 0 of the last 7 nights/)
})

const nights = (days, critical = []) => days.map((d) => ({ date: today(d), critical: [...critical] }))
const SEVEN = [0, 1, 2, 3, 4, 5, 6]
const crewOf = (state) => ({ 'crew-watch-state.json': state, 'crew-watch.json': watch() })

test('crew watch: seven dated clean records are measured and met', () => {
  const r = read(yard({ crew: crewOf({ fixes: [{ date: today(9), topic: 'old' }], nights: nights(SEVEN) }) }))
  assert.equal(partOf(r.json, 'Crew watch 0 critical faults'), undefined, 'not among the parts still left')
  assert.ok(r.json.done.some((d) => /7 nights in a row.*0 critical faults/.test(d)), JSON.stringify(r.json.done))
})

test('crew watch: a missing date is not measured', () => {
  const r = read(yard({ crew: crewOf({ nights: nights([0, 1, 2, 4, 5, 6]) }) }))
  const part = partOf(r.json, 'Crew watch 0 critical faults')
  assert.equal(part.number, 'not measured')
  assert.match(part.what, new RegExp('only 6 of the last 7.*missing ' + today(3)))
})

test('crew watch: duplicates of one date do not make seven nights', () => {
  const r = read(yard({ crew: crewOf({ nights: [...nights([0, 1, 2]), ...nights([0, 1, 2])] }) }))
  assert.equal(partOf(r.json, 'Crew watch 0 critical faults').number, 'not measured')
})

test('crew watch: a topic on one date is measured and not met', () => {
  const list = nights(SEVEN)
  list[3].critical = ['blocked']
  const r = read(yard({ crew: crewOf({ nights: list }) }))
  const part = partOf(r.json, 'crew watch critical faults')
  assert.equal(part.number, 1)
  assert.match(part.what, /on 1 of the last 7 nights/)
})

test('crew watch: history overlapping legacy fixes and tonight is counted once per date and topic', () => {
  const list = nights(SEVEN)
  list[0].critical = ['playbook', 'sandbox']
  list[2].critical = ['blocked']
  const state = { fixes: [{ date: today(2), topic: 'blocked' }, { date: today(0), topic: 'playbook' }], nights: list }
  const last = watch({ tonight: { fixes: ['playbook'], skipped: [['sandbox', 'cap']] } })
  const r = read(yard({ crew: { 'crew-watch-state.json': state, 'crew-watch.json': last } }))
  const part = partOf(r.json, 'crew watch critical faults')
  assert.equal(part.number, 3)
  assert.match(part.what, /on 2 of the last 7 nights/)
})

test('crew watch: malformed history is not used and is not clean', () => {
  for (const bad of ['yes', [{ date: 'today', critical: [] }, { date: today(0) }, { date: today(1), critical: 'none' }, null, ...nights([2, 3, 4, 5, 6])]]) {
    const r = read(yard({ crew: crewOf({ nights: bad }) }))
    const part = partOf(r.json, 'Crew watch 0 critical faults')
    assert.equal(part.number, 'not measured')
    assert.match(part.what, /malformed/)
  }
})

test('a broken state file is not measured with the reason, and the read still finishes', () => {
  const r = read(yard({ crew: { 'crew-watch-state.json': '{not json', 'crew-watch.json': '{"date":' } }))
  assert.equal(r.code, 0)
  assert.match(partOf(r.json, 'Crew watch').what, /cannot be read/)
})

test('two reads of the same files print the same figures', () => {
  const crew = { 'crew-watch-state.json': { fixes: [{ date: today(1), topic: 'blocked' }] }, 'crew-watch.json': watch({ evidence: ['botyard: t'] }) }
  const strip = (j) => ({ ...j, updated: '' })
  assert.deepEqual(strip(read(yard({ crew })).json), strip(read(yard({ crew })).json))
})

test('no --project is a usage error, not a read', () => {
  const r = read(yard(), ['--done-when', 'x'])
  assert.notEqual(r.code, 0)
})

/** `--record` on a repo whose two suites are stubs that print the given summary lines. */
function record({ studio, crewPasses }) {
  const y = yard({ floors: { studio: 1, crew: 1 } })
  writeFileSync(join(y.repo, 'studio', 'say.mjs'), `console.log(${JSON.stringify(studio)})\n`)
  writeFileSync(join(y.repo, 'studio', 'package.json'), JSON.stringify({ scripts: { test: 'node say.mjs' } }))
  mkdirSync(join(y.repo, 'crew', 'tests'), { recursive: true })
  writeFileSync(join(y.repo, 'crew', 'tests', 'test_a.py'), `import unittest\nclass T(unittest.TestCase):\n    def test_a(self): self.assertTrue(${crewPasses ? 'True' : 'False'})\n    def test_b(self): pass\n`)
  const out = spawnSync(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), '--record'], { cwd: y.repo, encoding: 'utf8', timeout: 60000, env: { ...process.env, BOTYARD_HOME: y.home } })
  rmSync(y.root, { recursive: true, force: true })
  return out
}

test('--record: a failing test makes the run exit 1 even above the floor, so the evidence helper tries again; a clean run exits 0', () => {
  const clean = record({ studio: studioOut(5), crewPasses: true })
  assert.equal(clean.status, 0, clean.stdout + clean.stderr)
  const red = record({ studio: studioOut(5), crewPasses: false })
  assert.equal(red.status, 1, red.stdout + red.stderr)
  assert.match(red.stdout, /crew: .*but 1 failed in the run/)
  const redStudio = record({ studio: studioOut(5, 1), crewPasses: true })
  assert.equal(redStudio.status, 1, redStudio.stdout + red.stderr)
  assert.match(redStudio.stdout, /studio: .*but 1 failed in the run/)
})

const studioFailOutput = `✔ test that passes (1.14882ms)
✖ test that fails (1.098576ms)
✖ another failing test (0.137447ms)
ℹ tests 3
ℹ suites 0
ℹ pass 1
ℹ fail 2
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 119.460937

✖ failing tests:

test at test_fail.mjs:8:1
✖ test that fails (1.098576ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  
  1 !== 2
  
      at TestContext.<anonymous> (file:///tmp/test_fail.mjs:9:10)

test at test_fail.mjs:12:1
✖ another failing test (0.137447ms)
  Error: oops
      at TestContext.<anonymous> (file:///tmp/test_fail.mjs:13:9)
`

const crewFailOutput = `EF.
======================================================================
ERROR: test_error (test_fail.TestFail.test_error)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/tmp/test_fail.py", line 11, in test_error
    raise ValueError("oops")
ValueError: oops

======================================================================
FAIL: test_fail (test_fail.TestFail.test_fail)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/tmp/test_fail.py", line 8, in test_fail
    self.assertEqual(1, 2)
AssertionError: 1 != 2

----------------------------------------------------------------------
Ran 3 tests in 0.001s

FAILED (failures=1, errors=1)
`

test('parseStudioFailures extracts names from node:test failing tests section', async () => {
  const { parseStudioFailures } = await import(READER)
  const names = parseStudioFailures(studioFailOutput)
  assert.equal(names.length, 2)
  assert.ok(names[0].includes('test_fail.mjs'))
  assert.ok(names[1].includes('test_fail.mjs'))
})

test('parseCrewFailures extracts names from unittest FAIL/ERROR lines', async () => {
  const { parseCrewFailures } = await import(READER)
  const names = parseCrewFailures(crewFailOutput)
  assert.equal(names.length, 2)
  assert.ok(names[0].includes('test_error'))
  assert.ok(names[1].includes('test_fail'))
})

test('evidence file stores failures for studio and crew suites', () => {
  const y = yard({ floors: { studio: 1, crew: 1 } })
  writeFileSync(join(y.repo, 'studio', 'say.mjs'), `console.log(${JSON.stringify(studioFailOutput)})\n`)
  writeFileSync(join(y.repo, 'studio', 'package.json'), JSON.stringify({ scripts: { test: 'node say.mjs' } }))
  mkdirSync(join(y.repo, 'crew', 'tests'), { recursive: true })
  writeFileSync(join(y.repo, 'crew', 'tests', 'test_a.py'), `import unittest\nclass T(unittest.TestCase):\n    def test_a(self): self.assertTrue(False)\n    def test_b(self): self.assertTrue(False)\n    def test_c(self): pass\n`)
  const out = spawnSync(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), '--record'], { cwd: y.repo, encoding: 'utf8', timeout: 60000, env: { ...process.env, BOTYARD_HOME: y.home } })
  const ev = JSON.parse(readFileSync(join(y.repo, '.botyard', 'test-evidence.json'), 'utf8'))
  rmSync(y.root, { recursive: true, force: true })
  assert.ok(ev.suites.studio.failures)
  assert.ok(ev.suites.studio.failures.length >= 1)
  assert.ok(ev.suites.crew.failures)
  assert.ok(ev.suites.crew.failures.length >= 1)
})

test('reader includes failure names in studio line when tests failed', () => {
  const y = yard({
    floors: { studio: 1, crew: 1 },
    evidence: {
      suites: {
        studio: { summary: 'ℹ tests 3\nℹ pass 1\nℹ fail 2', line: 'studio: 1 tests passed (floor 1).', failures: ['test_fail.mjs:8:1 test that fails', 'test_fail.mjs:12:1 another failing test'] },
        crew: { summary: 'Ran 3 tests in 0.001s\nFAILED (failures=1, errors=1)', line: 'crew: 1 tests passed (floor 1).', failures: ['test_fail (test_fail.TestFail.test_fail)', 'test_error (test_fail.TestFail.test_error)'] }
      }
    }
  })
  const r = read(y)
  assert.equal(r.code, 0)
  const studioPart = partOf(r.json, 'studio: 2 tests failed')
  assert.ok(studioPart)
  assert.match(studioPart.what, /test_fail\.mjs:8:1 test that fails/)
  assert.match(studioPart.what, /another failing test/)
  const crewPart = partOf(r.json, 'crew: 2 tests failed')
  assert.ok(crewPart)
  assert.match(crewPart.what, /test_fail/)
  assert.match(crewPart.what, /test_error/)
})

test('old evidence format without failures still reads', () => {
  const y = yard({
    floors: { studio: 100, crew: 50 },
    evidence: { suites: { studio: { summary: 'ℹ tests 120\nℹ pass 120\nℹ fail 0', line: 'studio: 120 tests passed (floor 100).' }, crew: { summary: 'Ran 60 tests in 3.2s\nOK', line: 'crew: 60 tests passed (floor 50).' } } }
  })
  const r = read(y)
  assert.equal(r.code, 0)
  assert.ok(r.json.done.some((d) => d.startsWith('studio:')))
  assert.ok(r.json.done.some((d) => d.startsWith('crew:')))
})

test('failure names truncated to 200 chars and limited to 20 per suite', async () => {
  const { parseStudioFailures } = await import(READER)
  const longName = 'a'.repeat(250)
  const manyNames = Array.from({ length: 25 }, (_, i) => `test_${i}`)
  const names = parseStudioFailures(`✖ failing tests:\n${manyNames.map((n, i) => `test at ${longName}:${i}:1`).join('\n')}`)
  assert.equal(names.length, 20)
  assert.equal(names[0].length, 200)
})

test('studio failure parsing falls back to inline ✖ markers when failing tests section absent', async () => {
  const { parseStudioFailures } = await import(READER)
  const inlineOnly = `✖ test that fails (1.098576ms)
✖ another failing test (0.137447ms)
ℹ tests 3
ℹ pass 1
ℹ fail 2
`
  const names = parseStudioFailures(inlineOnly)
  assert.equal(names.length, 2)
  assert.equal(names[0], 'test that fails')
  assert.equal(names[1], 'another failing test')
})
