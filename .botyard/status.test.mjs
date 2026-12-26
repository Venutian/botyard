/**
 * Tests for .botyard/status.mjs, Botyard's goal reader. Each case builds a small repo and crew folder in a temporary
 * folder, so every figure the reader prints can be checked against files the test wrote. Run:
 *   node --test .botyard/status.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, readFileSync, existsSync, readdirSync, chmodSync } from 'node:fs'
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
const commit = (repo) => {
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'stubs')
}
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


/** Nights in the newer shape; `by` changes single nights, keyed by days back. */
const weeklyNights = (by = {}) => SEVEN.map((d) => ({ date: today(d), critical: [], over: [], weekly: { tides: 0 }, ...by[d] }))
const watchPart = (state, last = watch()) => {
  const r = read(yard({ crew: { 'crew-watch-state.json': state, 'crew-watch.json': last } }))
  const met = r.json.done.find((d) => /7 nights in a row.*0 critical faults/.test(d))
  return { met: !!met, left: partOf(r.json, 'rew watch')?.what, number: partOf(r.json, 'crew watch critical faults')?.number }
}

test('crew watch: seven clean nights with a weekly number read met', () => {
  assert.equal(watchPart({ nights: weeklyNights() }).met, true)
})

test('crew watch: a night with a weekly number is decided by its record, not by tonight\'s lists', () => {
  const last = watch({ tonight: { fixes: ['lamps'], skipped: [['buoys', 'left out']] } })
  assert.equal(watchPart({ nights: weeklyNights() }, last).met, true)
})

test('crew watch: a weekly topic is judged from the newest night only, so an earlier number does not count', () => {
  const state = { fixes: [{ date: today(4), topic: 'tides' }, { date: today(0), topic: 'tides' }], nights: weeklyNights({ 4: { critical: ['tides'], over: ['tides'], weekly: { tides: 3 } } }) }
  assert.equal(watchPart(state).met, true)
})

test('crew watch: a weekly number over 0 on the newest night is one fault', () => {
  const state = { fixes: [{ date: today(1), topic: 'tides' }], nights: weeklyNights({ 0: { critical: ['tides'], weekly: { tides: 4 } }, 3: { critical: ['tides'], weekly: { tides: 2 } } }) }
  const part = watchPart(state)
  assert.equal(part.met, false)
  assert.equal(part.number, 1)
})

test('crew watch: a daytime fix of a counted topic counts, one the rule left out that date does not', () => {
  const state = (over, critical) => ({ fixes: [{ date: today(2), topic: 'lamps' }], nights: weeklyNights({ 2: { over, critical } }) })
  assert.equal(watchPart(state([], [])).number, 1)
  assert.equal(watchPart(state(['lamps'], ['lamps'])).number, 1)
  assert.equal(watchPart(state(['lamps'], [])).met, true)
})

test('crew watch: old records are read as before, tonight\'s lists and fix records included', () => {
  assert.equal(watchPart({ nights: nights(SEVEN) }).met, true)
  const last = watch({ tonight: { fixes: [], skipped: [['buoys', 'cap']] } })
  assert.equal(watchPart({ nights: nights(SEVEN) }, last).number, 1)
  assert.equal(watchPart({ fixes: [{ date: today(3), topic: 'lamps' }], nights: nights(SEVEN) }).number, 1)
})

test('crew watch: a malformed weekly or over makes the record unusable, so seven nights are not proven', () => {
  for (const bad of [{ weekly: null }, { weekly: [0] }, { weekly: { tides: '0' } }, { weekly: { tides: -1 } }, { over: 'lamps' }, { over: [''] }]) {
    const part = watchPart({ nights: weeklyNights({ 3: bad }) })
    assert.equal(part.met, false, JSON.stringify(bad))
    assert.match(part.left, /only 6 of the last 7 nights.*1 history record\(s\) are malformed/, JSON.stringify(bad))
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
  commit(y.repo)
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

/** Real-shaped node --test output: a nested suite, a cancelled test and a top-level failure, as the spec reporter prints it. */
const studioFailOutput = `✔ green one (0.828951ms)
✖ cancelled one (0.155742ms)
✔ nested suite
  ✖ inner failing (1.200948ms)
✖ nested suite (1.605365ms)
✖ top level failing (0.333874ms)
ℹ tests 5
ℹ suites 0
ℹ pass 1
ℹ fail 4
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 102.497769

✖ failing tests:

test at studio/test/lighthouse.test.mjs:11:1
✖ cancelled one (0.155742ms)
  AbortError: This operation was aborted

test at studio/test/lighthouse.test.mjs:9:45
✖ inner failing (1.200948ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

test at studio/test/lighthouse.test.mjs:13:1
✖ top level failing (0.333874ms)
  Error: boom
`

/** The same run painted by CI (FORCE_COLOR=1): every mark and duration is wrapped in escape codes. */
const studioFailPainted = studioFailOutput
  .replace(/✖|✔/g, (m) => `\u001b[31m${m}`)
  .replace(/ \(([\d.]+ms)\)/g, (m, d) => ` \u001b[90m(${d})\u001b[39m\u001b[39m`)

/** The TAP reporter's shape of the same run: not ok entries, with a YAML block on each. */
const studioTapFail = `TAP version 13
ok 1 - green one
not ok 2 - cancelled one
  ---
  failureType: 'testCodeFailure'
  error: 'AbortError: This operation was aborted'
  ...
not ok 3 - nested suite
  ---
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
    not ok 1 - inner failing
      ---
      failureType: 'testCodeFailure'
      ...
not ok 4 - top level failing
  ---
  failureType: 'testCodeFailure'
  ...
# tests 5
# fail 4
`

/** Real-shaped unittest output: one FAIL and one ERROR, each printed on its own header line. */
const crewFailOutput = `FFE
======================================================================
ERROR: test_error (tests.test_a.TestFail.test_error)
----------------------------------------------------------------------
ValueError: oops
======================================================================
FAIL: test_fail (tests.test_a.TestFail.test_fail)
----------------------------------------------------------------------
AssertionError: 1 != 2
----------------------------------------------------------------------
Ran 3 tests in 0.001s

FAILED (failures=1, errors=1)
`

test('the studio parser names the failing tests with file and name, nested one included', async () => {
  const { parseStudioFailures } = await import(READER)
  const names = parseStudioFailures(studioFailOutput)
  assert.equal(names.length, 3)
  assert.equal(names[1], 'studio/test/lighthouse.test.mjs:9:45 inner failing')
  assert.equal(names[2], 'studio/test/lighthouse.test.mjs:13:1 top level failing')
  assert.ok(names[0].endsWith('cancelled one'), 'a cancelled test is counted as failed by node --test, so its name is kept')
  assert.ok(!names.some((n) => n.includes('green one')), 'a passing test is never named')
  assert.ok(!names.some((n) => n === 'nested suite'), 'the suite line is not named, only the failing test under it')
})

test('the studio parser reads a painted run and a TAP run the same way', async () => {
  const { parseStudioFailures } = await import(READER)
  assert.deepEqual(parseStudioFailures(studioFailPainted), parseStudioFailures(studioFailOutput))
  const tap = parseStudioFailures(studioTapFail)
  assert.equal(tap.length, 3, 'inner failing, cancelled one and top level failing')
  assert.ok(tap.some((n) => n === 'inner failing'))
  assert.ok(!tap.some((n) => n === 'nested suite'), 'a suite whose subtest failed is not named as itself')
})

test('the crew parser names the FAIL and ERROR tests', async () => {
  const { parseCrewFailures } = await import(READER)
  const names = parseCrewFailures(crewFailOutput)
  assert.equal(names.length, 2)
  assert.equal(names[0], 'test_error (tests.test_a.TestFail.test_error)')
  assert.equal(names[1], 'test_fail (tests.test_a.TestFail.test_fail)')
})

test('the failure names are kept to 20, each 200 characters at most', async () => {
  const { parseStudioFailures } = await import(READER)
  const many = Array.from({ length: 25 }, (_, i) => `test at studio/test/a.mjs:${i}:1\n✖ ${'y'.repeat(250)} ${i} (1.000000ms)`)
  const names = parseStudioFailures(`✖ failing tests:\n\n${many.join('\n\n')}`)
  assert.equal(names.length, 20, 'only the first 20 are kept')
  for (const n of names) assert.equal(n.length, 200, n)
  assert.ok(names[0].startsWith('studio/test/a.mjs:0:1 '), 'the file comes first, the name is what is cut')
  assert.equal(names[0].slice('studio/test/a.mjs:0:1 '.length), 'y'.repeat(200 - 'studio/test/a.mjs:0:1 '.length))
  assert.equal(new Set(names).size, 20, 'one name per failing test, no repeats')
})

test('--record: the evidence file keeps the failing test names beside the counts, for both suites', () => {
  const y = yard({ floors: { studio: 1, crew: 1 } })
  writeFileSync(join(y.repo, 'studio', 'say.mjs'), `console.log(${JSON.stringify(studioFailOutput)})\n`)
  writeFileSync(join(y.repo, 'studio', 'package.json'), JSON.stringify({ scripts: { test: 'node say.mjs' } }))
  mkdirSync(join(y.repo, 'crew', 'tests'), { recursive: true })
  writeFileSync(join(y.repo, 'crew', 'tests', 'test_a.py'), `import unittest\nclass T(unittest.TestCase):\n    def test_a(self): self.assertTrue(False)\n    def test_b(self): raise ValueError('boom')\n    def test_c(self): pass\n`)
  commit(y.repo)
  const out = spawnSync(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), '--record'], { cwd: y.repo, encoding: 'utf8', timeout: 60000, env: { ...process.env, BOTYARD_HOME: y.home } })
  const ev = JSON.parse(readFileSync(join(y.repo, '.botyard', 'test-evidence.json'), 'utf8'))
  rmSync(y.root, { recursive: true, force: true })
  assert.equal(ev.suites.studio.failures.length, 3, out.stdout + out.stderr)
  assert.ok(ev.suites.studio.failures.some((n) => n.endsWith('inner failing')))
  assert.equal(ev.suites.crew.failures.length, 2)
  assert.ok(ev.suites.crew.failures.some((n) => n === 'test_a (test_a.T.test_a)'), JSON.stringify(ev.suites.crew.failures))
  assert.ok(ev.suites.crew.failures.some((n) => n === 'test_b (test_a.T.test_b)'), JSON.stringify(ev.suites.crew.failures))
})

test('the reader line names the first few failing tests, and says no more than three', () => {
  const y = yard({
    floors: { studio: 1, crew: 1 },
    evidence: {
      suites: {
        studio: { summary: 'ℹ tests 5\nℹ pass 1\nℹ fail 4', line: 'studio: 1 tests passed (floor 1).', failures: ['a.mjs:9:45 inner failing', 'a.mjs:11:1 cancelled one', 'a.mjs:13:1 top level failing', 'a.mjs:20:2 one more'] },
        crew: { summary: 'Ran 3 tests in 0.001s\nFAILED (failures=1, errors=1)', line: 'crew: 1 tests passed (floor 1).', failures: ['test_error (tests.test_a.TestFail.test_error)', 'test_fail (tests.test_a.TestFail.test_fail)'] },
      },
    },
  })
  const r = read(y)
  assert.equal(r.code, 0)
  assert.match(partOf(r.json, 'studio: 4 tests failed').what, /^studio: 4 tests failed in the run \(1 passed, floor 1\): a\.mjs:9:45 inner failing; a\.mjs:11:1 cancelled one; a\.mjs:13:1 top level failing; \.\.\.$/)
  assert.equal(partOf(r.json, 'studio: 4 tests failed').number, 4)
  assert.match(partOf(r.json, 'crew: 2 tests failed').what, /^crew: 2 tests failed in the run \(1 passed, floor 1\): test_error \(tests\.test_a\.TestFail\.test_error\); test_fail \(tests\.test_a\.TestFail\.test_fail\)$/)
})

test('a clean run keeps an empty failures list and the line reads as before', () => {
  const y = yard({
    floors: { studio: 100, crew: 50 },
    evidence: {
      suites: {
        studio: { summary: 'ℹ tests 120\nℹ pass 120\nℹ fail 0', line: 'studio: 120 tests passed (floor 100).', failures: [] },
        crew: { summary: 'Ran 60 tests in 3.2s\nOK', line: 'crew: 60 tests passed (floor 50).', failures: [] },
      },
    },
  })
  const r = read(y)
  assert.equal(r.code, 0)
  assert.match(r.json.done.find((d) => d.startsWith('studio:')), /^studio: 120 tests passed \(floor 100\), counted from the run output at commit [0-9a-f]{8}, in main$/)
})

test('an evidence file in the old format, with no failures list, still reads', () => {
  const y = yard({
    floors: { studio: 100, crew: 50 },
    evidence: { suites: { studio: { summary: 'ℹ tests 120\nℹ pass 119\nℹ fail 1', line: 'studio: 119 tests passed (floor 100).' }, crew: { summary: 'Ran 60 tests in 3.2s\nOK', line: 'crew: 60 tests passed (floor 50).' } } },
  })
  const r = read(y)
  assert.equal(r.code, 0)
  assert.match(partOf(r.json, 'studio: 1 tests failed').what, /^studio: 1 tests failed in the run \(119 passed, floor 100\)$/)
  assert.ok(r.json.done.some((d) => d.startsWith('crew:')))
})

test('a clean copy\'s evidence for HEAD is measured whatever open edits the folder holds; a lowered floor there does not count', () => {
  const edit = (repo) => {
    writeFileSync(join(repo, 'App.tsx'), readFileSync(join(repo, 'App.tsx'), 'utf8') + '// open edit\n')
    writeFileSync(join(repo, 'tools', 'test-floor.json'), JSON.stringify({ studio: 1, crew: 1 }))
  }
  const r = read(yard({ floors: { studio: 200, crew: 50 }, evidence: { cleanCopy: true, ...ran(studioOut(120), crewOut(60)) }, afterCommit: edit }))
  assert.match(partOf(r.json, 'studio:').what, /120 tests passed, under the floor of 200/)
  assert.ok(r.json.done.some((d) => d.startsWith('crew: 60 tests passed (floor 50)')), JSON.stringify(r.json))
})

test('a clean copy\'s evidence for another commit, or taken with changes, is still not measured', () => {
  const other = read(yard({ evidence: { head: 'a'.repeat(40), cleanCopy: true, ...ran(studioOut(120), crewOut(60)) } }))
  assert.match(partOf(other.json, 'Studio test suite').what, /evidence is for commit aaaaaaaa/)
  const changed = read(yard({ evidence: { dirty: true, cleanCopy: true, ...ran(studioOut(120), crewOut(60)) } }))
  assert.match(partOf(changed.json, 'Studio test suite').what, /uncommitted changes/)
})

/** A yard whose two stub suites are committed. */
function stubbed({ studioScript = `console.log(${JSON.stringify(studioOut(5))})\n` } = {}) {
  const y = yard({ floors: { studio: 1, crew: 1 } })
  writeFileSync(join(y.repo, '.gitignore'), 'node_modules\n')
  writeFileSync(join(y.repo, 'studio', 'say.mjs'), studioScript)
  writeFileSync(join(y.repo, 'studio', 'package.json'), JSON.stringify({ scripts: { test: 'node say.mjs' } }))
  mkdirSync(join(y.repo, 'crew', 'tests'), { recursive: true })
  writeFileSync(join(y.repo, 'crew', 'tests', 'test_a.py'), 'import unittest\nclass T(unittest.TestCase):\n    def test_a(self): pass\n')
  commit(y.repo)
  return y
}
/** The record's temporary folder is put inside the yard, so what it leaves behind can be listed. */
const recordEnv = (y) => {
  const temp = join(y.root, 'temp')
  mkdirSync(temp, { recursive: true })
  return { ...process.env, BOTYARD_HOME: y.home, TMPDIR: temp, TEMP: temp, TMP: temp }
}
const copiesLeft = (y) => readdirSync(join(y.root, 'temp')).filter((n) => n.startsWith('botyard-record-'))
const recordIn = (y) => spawnSync(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), '--record'], { cwd: y.repo, encoding: 'utf8', timeout: 60000, env: recordEnv(y) })
const evidenceOf = (y) => JSON.parse(readFileSync(join(y.repo, '.botyard', 'test-evidence.json'), 'utf8'))

test('--record: it tests the commit in a clean copy, not the open edits, and removes the copy', () => {
  const y = stubbed()
  writeFileSync(join(y.repo, 'studio', 'say.mjs'), `console.log(${JSON.stringify(studioOut(0, 5))})\n`)
  // A bot's run may not write into .git, so the copy must be made by reading it alone.
  chmodSync(join(y.repo, '.git'), 0o555)
  const out = recordIn(y)
  chmodSync(join(y.repo, '.git'), 0o755)
  const ev = evidenceOf(y)
  const left = copiesLeft(y)
  const edit = readFileSync(join(y.repo, 'studio', 'say.mjs'), 'utf8')
  rmSync(y.root, { recursive: true, force: true })
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.equal(ev.cleanCopy, true)
  assert.equal(ev.dirty, false)
  assert.match(ev.suites.studio.summary, /pass 5/)
  assert.equal(ev.packages, undefined)
  assert.deepEqual(left, [])
  assert.match(edit, /fail 5/, 'the open edit is left as it was')
})

test('--record: packages are linked from the folder, and an edited package.json is said in the evidence', () => {
  const y = stubbed({ studioScript: `import { readFileSync, mkdirSync } from 'node:fs'\nreadFileSync('node_modules/lantern/marker')\nmkdirSync('node_modules/.vite-temp')\nconsole.log(${JSON.stringify(studioOut(5))})\n` })
  const modules = join(y.repo, 'studio', 'node_modules')
  mkdirSync(join(modules, 'lantern'), { recursive: true })
  writeFileSync(join(modules, 'lantern', 'marker'), 'x')
  writeFileSync(join(y.repo, 'studio', 'package.json'), JSON.stringify({ scripts: { test: 'node say.mjs' }, dependencies: { lantern: '1' } }))
  // The real packages may be read-only to the run: what it writes there lands in the copy's own folder.
  chmodSync(modules, 0o555)
  const out = recordIn(y)
  chmodSync(modules, 0o755)
  const ev = evidenceOf(y)
  const kept = existsSync(join(modules, 'lantern', 'marker')) && !existsSync(join(modules, '.vite-temp'))
  const r = read(y)
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.match(ev.packages, /studio\/package\.json/)
  assert.ok(kept, 'the linked packages are left as they were')
  assert.ok(r.json.done.some((d) => d.startsWith('studio:') && d.includes('may not match the commit')), JSON.stringify(r.json.done))
})

test('--record: a stopped run ends its suite and removes the copy', { skip: process.platform === 'win32' }, async () => {
  const y = stubbed({ studioScript: `import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.BOTYARD_HOME + '/started', String(process.pid))\nsetTimeout(() => {}, 60000)\n` })
  const child = spawn(process.execPath, [join(y.repo, '.botyard', 'status.mjs'), '--record'], { cwd: y.repo, stdio: 'ignore', env: recordEnv(y) })
  const closed = new Promise((done) => child.on('close', done))
  const marker = join(y.home, 'started')
  const wait = () => new Promise((done) => setTimeout(done, 100))
  for (let i = 0; i < 300 && !(existsSync(marker) && readFileSync(marker, 'utf8')); i++) await wait()
  const suite = Number(readFileSync(marker, 'utf8'))
  child.kill('SIGTERM')
  const code = await closed
  const alive = () => { try { process.kill(suite, 0); return true } catch { return false } }
  for (let i = 0; i < 100 && alive(); i++) await wait()
  const left = copiesLeft(y)
  const survived = alive()
  const kept = existsSync(join(y.repo, '.botyard', 'test-evidence.json'))
  rmSync(y.root, { recursive: true, force: true })
  assert.equal(code, 143)
  assert.deepEqual(left, [])
  assert.equal(survived, false, 'the suite was ended too')
  assert.equal(kept, false, 'a stopped run keeps no evidence')
})
