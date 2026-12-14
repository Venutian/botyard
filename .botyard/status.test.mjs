/**
 * Tests for .botyard/status.mjs, Botyard's goal reader. Each case builds a small repo and crew folder in a temporary
 * folder, so every figure the reader prints can be checked against files the test wrote. Run:
 *   node --test .botyard/status.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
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
    cwd: y.repo, encoding: 'utf8', timeout: 20000, env: { ...process.env, BOTYARD_HOME: y.home, BOTYARD_STATUS_RECORD: y.record || 'off' },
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
  const out = spawnSync(process.execPath, [READER, '--project', 'Botyard', '--done-when', 'x'], { cwd: join(HERE, '..'), encoding: 'utf8', timeout: 20000, env: { ...process.env, BOTYARD_STATUS_RECORD: 'off' } })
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

test('both suites: a read with no evidence for main\'s commit starts the recording itself, once, and says no job is needed', () => {
  // 14 Dec 2026: nothing started it, so the crew opened a job to record the run, and the job could not put the
  // evidence in the project's main folder (a bot's run may not write there). `dry` decides and starts nothing.
  const dry = (y) => read({ ...y, record: 'dry' })
  const fresh = dry(yard())
  assert.match(partOf(fresh.json, 'Studio test suite').what, /no test evidence is kept for this commit: the reader started recording it now \(\d\d:\d\d, it takes minutes\): no job is needed/)
  assert.match(partOf(fresh.json, 'Crew test suite').what, /the reader started recording it now/, 'one run records both suites')
  // Evidence for an older commit: the same.
  const older = dry(yard({ evidence: { head: 'a'.repeat(40), ...ran(studioOut(120), crewOut(60)) } }))
  assert.match(partOf(older.json, 'Studio test suite').what, /evidence is for commit aaaaaaaa.*the reader started recording it now/)
  // One is running: nothing new starts.
  const y = yard()
  writeFileSync(join(y.repo, '.botyard', 'test-evidence.attempt'), JSON.stringify({ head: y.head, pid: process.pid, at: new Date().toISOString() }))
  assert.match(partOf(dry(y).json, 'Studio test suite').what, /the reader is recording it now \(started \d\d:\d\d, it takes minutes\): no job is needed/)
  // One ran for this commit within the hour and kept nothing: not started again and again.
  const z = yard()
  writeFileSync(join(z.repo, '.botyard', 'test-evidence.attempt'), JSON.stringify({ head: z.head, pid: 1, at: new Date().toISOString(), ended: new Date().toISOString() }))
  assert.match(partOf(dry(z).json, 'Studio test suite').what, /kept no evidence for this commit; the reader tries again an hour after that/)
  // An hour later it is tried again.
  const late = yard()
  writeFileSync(join(late.repo, '.botyard', 'test-evidence.attempt'), JSON.stringify({ head: late.head, pid: 1, at: new Date(Date.now() - 2 * 3600e3).toISOString(), ended: new Date(Date.now() - 2 * 3600e3).toISOString() }))
  assert.match(partOf(dry(late).json, 'Studio test suite').what, /the reader started recording it now/)
  // Not on main, or with uncommitted changes: a run now would not be a main pass, so none starts.
  const branch = dry(yard({ afterCommit: (repo) => git(repo, 'checkout', '-q', '-b', 'work') }))
  assert.match(partOf(branch.json, 'Studio test suite').what, /this checkout is not on main/)
  const edited = dry(yard({ afterCommit: (repo) => writeFileSync(join(repo, 'App.tsx'), 'changed') }))
  assert.match(partOf(edited.json, 'Studio test suite').what, /uncommitted changes/)
  // Switched off, it only says how to do it by hand.
  assert.match(partOf(read(yard()).json, 'Studio test suite').what, /run `node \.botyard\/status\.mjs --record`/)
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
