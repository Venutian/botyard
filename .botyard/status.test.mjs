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
const DONE_WHEN = 'studio test suite and crew test suite pass on main (run their documented test commands, count), every page has a phone view (count pages versus phone views from the repo), crew watch 0 critical faults for 7 days (read the watch state file; not measured if absent)'
const NOW_S = Date.now() / 1000
const today = (daysBack = 0) => {
  const ms = Date.now() - daysBack * 86400e3
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 10)
}

/** A repo with the reader in .botyard/, a dock of pages, phone screens, and a crew folder with the given files. */
function yard({ dock = ['attention', 'work', 'status'], screens = ['jobs', 'status'], tabs = ['home', 'studio'], studioTests = 3, crew = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'botyard-status-'))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, '.botyard'), { recursive: true })
  copyFileSync(READER, join(repo, '.botyard', 'status.mjs'))
  mkdirSync(join(repo, 'studio', 'src', 'ui'), { recursive: true })
  mkdirSync(join(repo, 'studio', 'test'), { recursive: true })
  for (let i = 0; i < studioTests; i++) writeFileSync(join(repo, 'studio', 'test', `t${i}.test.mjs`), '')
  writeFileSync(join(repo, 'studio', 'src', 'ui', 'studio.js'), `const DOCK = [\n${dock.map((id) => `  { id: '${id}', name: 'X' },`).join('\n')}\n]\n`)
  writeFileSync(join(repo, 'App.tsx'), `export type Tab = ${tabs.map((t) => `'${t}'`).join(' | ')};\n${screens.map((s) => `{route.name === '${s}' ? <X /> : null}`).join('\n')}\n`)
  const home = join(root, 'home')
  mkdirSync(join(home, 'crew'), { recursive: true })
  for (const [name, data] of Object.entries(crew)) writeFileSync(join(home, 'crew', name), typeof data === 'string' ? data : JSON.stringify(data))
  return { root, repo, home }
}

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

test('the studio suite is never counted as passing: it is not measured, with the file count read from studio/test', () => {
  const r = read(yard({ studioTests: 7 }))
  const studio = partOf(r.json, 'Studio test suite')
  assert.equal(studio.number, 'not measured')
  assert.match(studio.what, /runs 7 test files/)
  assert.ok(!r.json.done.some((d) => /studio/i.test(d)))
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

test('crew suite: a failure of this repo on main is measured and not met; another repo\'s is not counted', () => {
  const r = read(yard({ crew: { 'crew-watch.json': watch({ evidence: ['botyard: tests.test_a.A.test_x', 'other-repo: tests.test_b'] }) } }))
  const crew = partOf(r.json, 'crew tests failing')
  assert.equal(crew.number, 1)
})

test('crew suite: no failure listed is not proof of a pass, so it is not measured', () => {
  const r = read(yard({ crew: { 'crew-watch.json': watch() } }))
  assert.match(partOf(r.json, 'Crew test suite').what, /cannot be told from a skipped run/)
  assert.ok(!r.json.done.some((d) => /crew test/i.test(d)))
})

test('crew suite: a report older than two days, or a night the watch skipped the tests, is not measured', () => {
  const old = read(yard({ crew: { 'crew-watch.json': watch({ at: NOW_S - 3 * 86400, evidence: ['botyard: t'] }) } }))
  assert.match(partOf(old.json, 'Crew test suite').what, /h old/)
  const skipped = read(yard({ crew: { 'crew-watch.json': watch({ detail: 'not run this time (--no-tests)' }) } }))
  assert.match(partOf(skipped.json, 'Crew test suite').what, /did not run the suites/)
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
  assert.match(partOf(r.json, 'Crew test suite').what, /cannot be read/)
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
