#!/usr/bin/env node
/**
 * Botyard's goal reader for the Status page (docs/status.md, "Writing a reader").
 *
 *   node .botyard/status.mjs --project "Botyard" --done-when "TEXT"
 *
 * The DONE WHEN text is passed in by the page; the parts below are Botyard's, so every one is read whatever the text.
 * Prints one JSON object and exits 0 when the read finished. A read runs no test suite and no build: every figure is
 * counted from this repository's files or from a report file. A part it cannot read is listed as "not measured"
 * with the reason, and the percent counts only the parts it measured.
 *
 * Botyard's DONE WHEN, part by part, and where each part is read:
 *   1 and 2. The studio and crew test suites pass on main. Their commands run minutes, far past the 20 second limit
 *      of a read, so `node .botyard/status.mjs --record` runs them (detached) and counts them with
 *      tools/test-floor.mjs, which holds the counting and, with tools/test-floor.json, the floors. They run in a
 *      clean copy of HEAD (a temporary shared clone, which writes nothing into the repository, removed afterwards),
 *      so open edits in the folder neither stop the run nor change what it measures. The packages are linked, never
 *      installed. It keeps the count lines of each run in .botyard/test-evidence.json with the commit and "clean
 *      copy", and the names of the failing tests (up to 20 a suite) beside them, so a later job can see which test
 *      was red instead of only how many.
 *      A read counts those lines again and judges them against the floors committed at HEAD. Evidence for another
 *      commit, or taken with changes, is not measured.
 *      The text says whether the commit is in main yet: a worktree result is never called a main pass.
 *   3. Every page has a phone view. The pages are the dock of the PC page (`const DOCK` in studio/src/ui/studio.js);
 *      a phone view is a screen the phone app draws (`route.name === '...'` in App.tsx, or a bottom tab). Three
 *      pages go by another name on the phone (PHONE_NAME below); a page with no screen of its name has none.
 *   4. Crew watch 0 critical faults for 7 days. A critical fault is a signal the nightly watch found over its
 *      threshold and wanted fixed. The nights are recorded in `nights` in crew-watch-state.json, one record per run:
 *      { date, critical: [topic], over: [topic], weekly: { topic: number } }. A record without `weekly` is an old one.
 *      For an old night the faults are the fix records in crew-watch-state.json (topic and date), for the last night
 *      the topics in crew-watch.json `tonight` (fixed or skipped), and the record's `critical` list.
 *      A night with `weekly` is decided by its record: `tonight` is not read for that date, and a fix record of a topic
 *      that is in that date's `over` but not in its `critical` was left out by the rule, so it is not counted.
 *      A topic named in the newest night's `weekly` is judged from that number alone: over 0 is one fault, 0 is none,
 *      whatever its fix records and earlier nights say.
 *      Any fault in the last 7 days means not met. Zero is proven only by all 7 local dates present in `nights` and
 *      no fault counted. A missing date or malformed history is not measured.
 */

import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, copyFileSync, realpathSync, symlinkSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const DAY_MS = 24 * 3600 * 1000
const WATCH_DAYS = 7
/** A PC page whose phone screen has another name. Anything not here must have a phone screen of its own name. */
const PHONE_NAME = { attention: 'home', work: 'jobs', chats: 'chat' }

const argOf = (name) => {
  const at = process.argv.indexOf(name)
  return at > 0 && at + 1 < process.argv.length ? process.argv[at + 1] : ''
}

/** Where the crew keeps its state files: $BOTYARD_HOME/crew, the same rule as crew/botyard_home.py. */
const crewDir = () => join((process.env.BOTYARD_HOME || '').trim() || join(process.env.HOME || '', '.botyard'), 'crew')

const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null)
const readJson = (file) => {
  const text = readText(file)
  if (text === null) return { missing: true }
  try {
    return { data: JSON.parse(text) }
  } catch (e) {
    return { bad: e.message }
  }
}
/** The local date, the way the crew watch dates its records. */
const dayOf = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 10)

/** Each part returns { part, measured, met, text, number } or { part, measured: false, why }. */

/** Run git in this repository; null when it fails. */
function git(...args) {
  const out = spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })
  return out.status === 0 ? out.stdout.trim() : null
}
/** True when the tracked files differ from HEAD (the evidence file is not tracked, so it never counts). */
const treeDirty = () => (git('status', '--porcelain', '--untracked-files=no') || '').length > 0
const EVIDENCE = join(REPO, '.botyard', 'test-evidence.json')
const SUITE_NAME = { studio: 'Studio', crew: 'Crew' }
const floorLib = () => import(pathToFileURL(join(REPO, 'tools', 'test-floor.mjs')).href)

/** The lines of a suite's output that carry its count: enough for test-floor.mjs to count them again. */
function summaryOf(suite, text) {
  const lines = String(text).split('\n')
  if (suite === 'studio') return lines.filter((l) => /^(?:ℹ|#) (?:tests|pass|fail|skipped|cancelled) \d+\s*$/.test(l)).join('\n')
  const at = lines.map((l, i) => (/^Ran \d+ tests? in /.test(l) ? i : -1)).filter((i) => i >= 0).at(-1)
  return at === undefined ? '' : lines.slice(at).join('\n')
}

/** How many failing test names the evidence keeps per suite, and how long each one may be. */
const KEEP_FAILURES = 20
const NAME_MAX = 200

/** node --test paints its output when it thinks it has a terminal; the record never sees one, but CI can force it. */
const plain = (text) => String(text).replace(/\u001b\[[0-9;]*m/g, '')

/** One suite's failing tests, as names to read months later: "file:line:col test name" where the run gives both. */
const truncate = (list) => [...new Set(list.map((n) => n.trim()).filter(Boolean))].slice(0, KEEP_FAILURES).map((n) => n.slice(0, NAME_MAX))

/**
 * The failing tests of a node --test run (the studio suite). The spec reporter ends with a failing tests section
 * that pairs `test at <file>:<line>:<col>` with the `✖ <name> (duration)` line under it; the TAP reporter says
 * `not ok <n> - <name>` and marks a real failure with `failureType: 'testCodeFailure'` in its YAML block. A skipped
 * test is not a failure, so it is not in either. When neither section is there, the inline ✖ lines are used.
 */
export function parseStudioFailures(text) {
  const lines = plain(text).split('\n')
  const names = []
  const sectionHeader = /^\s*✖\s+failing tests:/
  const sectioned = lines.some((l) => sectionHeader.test(l))
  let where = ''
  let inFailing = false
  for (const line of lines) {
    const at = /^test at\s+(\S+?:\d+:\d+)\s*$/.exec(line)
    const mark = /^\s*✖\s+(.+?)\s+\([\d.]+(?:ms|s)\)\s*$/.exec(line)
    if (sectionHeader.test(line)) { inFailing = true; continue }
    if (inFailing && at) { where = at[1]; continue }
    // The lines above the section are the run in progress: they name suites as well as tests, so they are only
    // used when the reporter never printed a failing tests section to read.
    if (mark && sectioned === inFailing) names.push(where ? `${where} ${mark[1]}` : mark[1])
  }
  if (!names.length) {
    // TAP: a `not ok` entry whose own YAML block reports a code failure, not a suite whose subtest failed, and
    // not a child entry's block (the walk stops at the next entry, however far it is indented).
    for (let i = 0; i < lines.length; i++) {
      const bad = /^(\s*)not ok \d+ - (.+?)\s*$/.exec(lines[i])
      if (!bad) continue
      let block = ''
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*(?:not ok|ok) \d+ - /.test(lines[j])) break
        if (lines[j].trim() && lines[j].search(/\S/) <= bad[1].length) break
        block += `${lines[j]}\n`
      }
      if (/failureType: 'testCodeFailure'/.test(block)) names.push(bad[2])
    }
  }
  return truncate(names)
}

/**
 * The failing tests of a unittest run (the crew suite), from the FAIL: and ERROR: lines it prints for each one.
 */
export function parseCrewFailures(text) {
  const names = []
  for (const line of plain(text).split('\n')) {
    const m = /^(?:FAIL|ERROR):\s+(\S+)\s+\((\S+)\)\s*$/.exec(line)
    if (m) names.push(`${m[1]} (${m[2]})`)
  }
  return truncate(names)
}

/** Where the packages of one folder are: this folder's own, else the main checkout's; null when neither has any. */
function packagesOf(folder) {
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  for (const root of [REPO, common && dirname(common)]) {
    const modules = root && join(root, folder, 'node_modules')
    if (modules && existsSync(modules)) return realpathSync(modules)
  }
  return null
}

/** Folders in node_modules that tools write as they run (vite's temp config and cache): the copy makes its own. */
const CACHES = new Set(['.vite', '.vite-temp', '.cache'])

/** A node_modules of the copy's own with every package linked in it, so a run writes nothing into the real one. */
function linkEach(from, to) {
  mkdirSync(to)
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (CACHES.has(entry.name)) continue
    const target = join(from, entry.name)
    if (entry.isDirectory() || entry.isSymbolicLink()) symlinkSync(target, join(to, entry.name), 'junction')
    else copyFileSync(target, join(to, entry.name))
  }
}

/**
 * Link the packages into the clean copy, never install them. They were installed from the package files beside them,
 * so a line comes back for each such file that is not what the commit holds: the run then used other packages.
 */
function linkPackages(copy) {
  const differ = []
  for (const folder of ['', 'studio']) {
    const modules = packagesOf(folder)
    if (!modules || !existsSync(join(copy, folder))) continue
    linkEach(modules, join(copy, folder, 'node_modules'))
    for (const name of ['package.json', 'package-lock.json']) {
      const wanted = readText(join(copy, folder, name))
      if (wanted !== null && readText(join(dirname(modules), name)) !== wanted) differ.push(folder ? `${folder}/${name}` : name)
    }
  }
  return differ.length ? `the linked packages may not match the commit: ${differ.join(', ')} beside them differ from it` : null
}

/** One suite's command in the clean copy, in its own process group so a stopped run can end all of it. */
function runSuiteRaw(suite, copy, running) {
  const win = process.platform === 'win32'
  const [cwd, command, args] = suite === 'studio'
    ? [join(copy, 'studio'), win ? 'npm.cmd' : 'npm', ['test']]
    : [join(copy, 'crew'), win ? 'python' : 'python3', ['-m', 'unittest', 'discover', '-s', 'tests']]
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, shell: win, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] })
    running.child = child
    const out = []
    const err = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    const end = () => done(`${Buffer.concat(out).toString('utf8')}\n${Buffer.concat(err).toString('utf8')}`)
    child.on('error', end)
    child.on('close', end)
  })
}

/** End the suite that is running, with everything it started. */
function stopSuite(child) {
  if (!child?.pid || child.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  else try { process.kill(-child.pid, 'SIGKILL') } catch { /* it ended by itself */ }
}

/**
 * `node .botyard/status.mjs --record` makes a clean copy of HEAD in a temporary folder, runs both suites there, counts
 * them with that commit's tools/test-floor.mjs and keeps their count lines in this folder's
 * .botyard/test-evidence.json. It takes minutes, so it is run apart from a read (detached), never by the Status page.
 * The copy is removed however the run ends.
 */
async function record() {
  const head = git('rev-parse', 'HEAD')
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  const temp = mkdtempSync(join(tmpdir(), 'botyard-record-'))
  const copy = join(temp, 'copy')
  const running = {}
  const remove = () => rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  /** A shared clone only reads this repository (`git worktree add` writes into .git, which a bot's run may not). */
  const must = (...args) => {
    const out = spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })
    if (out.status !== 0) throw new Error(`git could not make a clean copy of HEAD, so no test was run: ${(out.stderr || '').trim().split('\n').at(-1)}`)
  }
  const stopped = (signal) => {
    stopSuite(running.child)
    remove()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.on(signal, stopped)
  let results
  let floors
  try {
    must('clone', '--quiet', '--shared', '--no-checkout', REPO, copy)
    must('-C', copy, 'checkout', '--quiet', '--detach', head)
    const lib = await import(pathToFileURL(join(copy, 'tools', 'test-floor.mjs')).href)
    floors = lib.readFloors()
    const packages = linkPackages(copy)
    const raw = {}
    for (const suite of lib.SUITES) raw[suite] = await runSuiteRaw(suite, copy, running)
    results = lib.checkFloors({ floors, read: (suite) => raw[suite] }).results
    const changed = git('-C', copy, 'status', '--porcelain', '--untracked-files=no')
    const evidence = { head, dirty: changed !== '', cleanCopy: true, branch, at: new Date().toISOString(), ...(packages && { packages }), floors, suites: {} }
    for (const r of results) {
      const failures = r.suite === 'studio' ? parseStudioFailures(raw[r.suite]) : parseCrewFailures(raw[r.suite])
      evidence.suites[r.suite] = { summary: summaryOf(r.suite, raw[r.suite]), line: r.line, failures }
    }
    writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n')
    if (packages) console.log(`Note: ${packages}.`)
  } finally {
    remove()
    for (const signal of signals) process.off(signal, stopped)
  }
  // A run with a failing test is never a pass: crew-side test-evidence.py reads this exit code to decide whether to
  // try the run again.
  const failed = (r) => (r.count?.failed ?? 0) > 0
  for (const r of results) console.log(failed(r) ? `${r.suite}: ${r.count.passed} tests passed (floor ${floors[r.suite]}), but ${r.count.failed} failed in the run.` : r.line)
  process.exit(results.every((r) => r.ok && !failed(r)) ? 0 : 1)
}

/**
 * A suite part, from the evidence file: its count lines are counted again by tools/test-floor.mjs and judged against
 * the floors committed at HEAD, so an open edit cannot lower one. The evidence counts only for the commit it ran on,
 * taken in a clean copy, or (an older record) in a folder whose tracked files were and still are unchanged.
 */
async function suitePart(suite) {
  const part = `${SUITE_NAME[suite]} test suite passes on main`
  const how = 'run `node .botyard/status.mjs --record` (minutes; it runs tools/test-floor.mjs) on the commit to measure'
  const read = readJson(EVIDENCE)
  if (read.missing) return { part, measured: false, why: `no test evidence is kept for this commit: ${how}` }
  if (read.bad) return { part, measured: false, why: `.botyard/test-evidence.json cannot be read: ${read.bad}` }
  const ev = read.data
  const head = git('rev-parse', 'HEAD')
  if (!head || ev.head !== head) return { part, measured: false, why: `the test evidence is for commit ${String(ev.head).slice(0, 8)}, not ${String(head).slice(0, 8)}: ${how}` }
  if (ev.dirty || (!ev.cleanCopy && treeDirty())) return { part, measured: false, why: 'the tests ran, or the files now stand, with uncommitted changes, so the evidence is not tied to the commit' }
  let result
  let floor
  try {
    const lib = await floorLib()
    const committed = git('show', 'HEAD:tools/test-floor.json')
    floor = committed === null ? lib.readFloors()[suite] : JSON.parse(committed)[suite]
    if (!Number.isInteger(floor)) throw new Error(`tools/test-floor.json needs "${suite}" as a whole number`)
    result = lib.judge(suite, ev.suites?.[suite]?.summary ?? '', floor)
  } catch (e) {
    return { part, measured: false, why: `tools/test-floor.mjs could not count the evidence: ${e.message}` }
  }
  // The evidence keeps only count lines, so a run without one is described by what was recorded of it, not by them.
  if (!result.count) return { part, measured: false, why: `${suite}: no test count found in what the run printed, so the run did not finish: its last lines are in .botyard/test-evidence.json` }
  const note = ev.packages ? ` (${ev.packages})` : ''
  // test-floor.mjs says not ok for a failing test too, so failures are read first: this line names them.
  if (result.count.failed > 0) {
    const failures = ev.suites?.[suite]?.failures || []
    const few = failures.length ? `: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; ...' : ''}` : ''
    const { passed, failed } = result.count
    const counted = passed < floor
      ? `${passed} tests passed, under the floor of ${floor}, and ${failed} failed in the run`
      : `${failed} tests failed in the run (${passed} passed, floor ${floor})`
    return { part, measured: true, met: false, text: `${suite}: ${counted}${few}${note}`, number: failed }
  }
  if (!result.ok) return { part, measured: true, met: false, text: result.line + note, number: Math.max(1, result.count.tests - result.count.passed) }
  const onMain = ['main', 'origin/main'].some((ref) => git('merge-base', '--is-ancestor', head, ref) !== null)
  const where = onMain ? `commit ${head.slice(0, 8)}, in main` : `commit ${head.slice(0, 8)} on ${ev.branch}, not in main yet: a worktree result, not a main pass`
  return { part, measured: true, met: true, text: `${result.line.replace(/\.$/, '')}, counted from the run output at ${where}${note}` }
}

function phoneViews() {
  const part = 'Every page has a phone view'
  const pc = readText(join(REPO, 'studio', 'src', 'ui', 'studio.js'))
  const app = readText(join(REPO, 'App.tsx'))
  if (pc === null || app === null) return { part, measured: false, why: 'studio/src/ui/studio.js or App.tsx is not in the repo' }
  const dock = pc.match(/const DOCK = \[([\s\S]*?)\n\]/)
  const pages = dock ? [...dock[1].matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]) : []
  if (!pages.length) return { part, measured: false, why: 'the dock list (const DOCK) was not found in studio/src/ui/studio.js' }
  const screens = new Set([...app.matchAll(/route\.name === '([^']+)'/g)].map((m) => m[1]))
  const tabs = app.match(/export type Tab = ([^;]+);/) || readText(join(REPO, 'src', 'crew.ts'))?.match(/export type Tab = ([^;]+);/)
  for (const m of (tabs?.[1] || '').matchAll(/'([^']+)'/g)) screens.add(m[1])
  if (!screens.size) return { part, measured: false, why: 'no phone screens were found in App.tsx' }
  const missing = pages.filter((p) => !screens.has(PHONE_NAME[p] || p))
  const how = `${pages.length - missing.length} of ${pages.length} PC pages have a phone screen`
  if (!missing.length) return { part, measured: true, met: true, text: how }
  return { part, measured: true, met: false, text: `PC pages with no phone screen: ${missing.join(', ')} (${how})`, number: missing.length }
}

const isTopics = (list) => Array.isArray(list) && list.every((t) => typeof t === 'string' && t)
/** One night's record. `over` and `weekly` may be absent; when present they must have their shape, as `critical` must. */
function isNight(n) {
  if (!n || typeof n !== 'object' || typeof n.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(n.date) || !isTopics(n.critical)) return false
  if ('over' in n && !isTopics(n.over)) return false
  if (!('weekly' in n)) return true
  const w = n.weekly
  return !!w && typeof w === 'object' && !Array.isArray(w) && Object.values(w).every((v) => Number.isFinite(v) && v >= 0)
}

function crewWatch(now) {
  const part = 'Crew watch 0 critical faults for 7 days'
  const state = readJson(join(crewDir(), 'crew-watch-state.json'))
  const watch = readJson(join(crewDir(), 'crew-watch.json'))
  if (state.missing && watch.missing) return { part, measured: false, why: 'the crew watch state files (crew-watch-state.json, crew-watch.json) are not there' }
  if (state.bad || watch.bad) return { part, measured: false, why: `a crew watch file cannot be read: ${state.bad || watch.bad}` }
  const since = dayOf(now - (WATCH_DAYS - 1) * DAY_MS)
  // The history job writes one record per run. The records come first: they say what the other two sources count.
  const records = []
  let malformed = 0
  const history = state.data?.nights
  if (state.data && 'nights' in state.data && !Array.isArray(history)) malformed++
  for (const n of Array.isArray(history) ? history : []) {
    if (!isNight(n)) { malformed++; continue }
    if (n.date >= since && n.date <= dayOf(now)) records.push(n)
  }
  const keysOf = (list, field) => new Set(list.flatMap((n) => (n[field] || []).map((topic) => `${n.date} ${topic}`)))
  const decided = new Set(records.filter((n) => n.weekly).map((n) => n.date))
  const critical = keysOf(records, 'critical')
  const leftOut = new Set([...keysOf(records.filter((n) => n.weekly), 'over')].filter((key) => !critical.has(key)))
  // A topic the newest night counts by week is judged from that night's number and nothing else.
  const newest = records.map((n) => n.date).sort().at(-1)
  const weekly = new Map()
  for (const n of records.filter((r) => r.date === newest)) {
    for (const [topic, count] of Object.entries(n.weekly || {})) weekly.set(topic, Math.max(count, weekly.get(topic) || 0))
  }

  const faults = new Map()
  const count = (date, topic) => faults.set(`${date} ${topic}`, date)
  for (const fix of state.data?.fixes || []) {
    if (fix.date >= since && !weekly.has(fix.topic) && !leftOut.has(`${fix.date} ${fix.topic}`)) count(fix.date, fix.topic)
  }
  const tonight = watch.data?.tonight
  const night = watch.data?.date
  if (tonight && night >= since && !decided.has(night)) {
    for (const topic of [...(tonight.fixes || []), ...(tonight.skipped || []).map((s) => (Array.isArray(s) ? s[0] : s))]) {
      // A night newer than the newest record has no weekly number yet, so it is still read.
      if (!weekly.has(topic) || night > newest) count(night, topic)
    }
  }
  const covered = new Set()
  for (const n of records) {
    for (const topic of n.critical) if (!weekly.has(topic)) count(n.date, topic)
    covered.add(n.date)
  }
  for (const [topic, number] of weekly) if (number > 0) count(newest, topic)
  if (faults.size) {
    const nights = new Set(faults.values()).size
    return { part, measured: true, met: false, text: `crew watch critical faults since ${since} (on ${nights} of the last ${WATCH_DAYS} nights)`, number: faults.size }
  }
  const days = Array.from({ length: WATCH_DAYS }, (_, i) => dayOf(now - i * DAY_MS))
  const missing = days.filter((d) => !covered.has(d)).reverse()
  if (!missing.length) return { part, measured: true, met: true, text: `crew watch recorded ${WATCH_DAYS} nights in a row (${since} to ${dayOf(now)}), each with 0 critical faults` }
  const bad = malformed ? `; ${malformed} history record(s) are malformed and were not used` : ''
  return { part, measured: false, why: `no critical fault is on record since ${since}, but only ${WATCH_DAYS - missing.length} of the last ${WATCH_DAYS} nights have a clean record in nights (missing ${missing.join(', ')}), so 7 clean nights cannot be shown${bad}` }
}

async function main() {
  if (process.argv.includes('--record')) return record()
  const project = argOf('--project')
  if (!project) {
    console.error('Usage: node .botyard/status.mjs --project "NAME" --done-when "TEXT"')
    process.exit(2)
  }
  const now = Date.now()
  const parts = [await suitePart('studio'), await suitePart('crew'), phoneViews(), crewWatch(now)]
  const measured = parts.filter((p) => p.measured)
  const met = measured.filter((p) => p.met)
  const notMet = measured.filter((p) => !p.met)
  const unread = parts.filter((p) => !p.measured)
  const percent = measured.length ? Math.round((100 * met.length) / measured.length) : null
  const out = {
    project,
    headline: measured.length
      ? `${met.length} of ${measured.length} measured DONE WHEN parts met, ${unread.length} not measured`
      : 'No DONE WHEN part could be measured',
    done: met.map((p) => p.text),
    left: [
      ...notMet.map((p) => ({ what: p.text, number: p.number })),
      ...unread.map((p) => ({ what: `${p.part}: ${p.why}`, number: 'not measured' })),
    ],
    percent,
    percentHow: `${met.length} of ${measured.length} measured parts met; ${unread.length} of ${parts.length} parts not measured and not counted`,
    nextStep: notMet.length ? `Fix: ${notMet[0].text}` : unread.length ? `Make ${unread[0].part.toLowerCase()} measurable` : 'Every DONE WHEN part is met',
    waits: notMet.length || unread.length ? 'crew' : 'nothing',
    updated: new Date(now).toISOString(),
  }
  console.log(JSON.stringify(out))
}

/** Run only when this file is the entry point, so a test can import the parsers above it. */
const entryPoint = process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false
if (entryPoint) main()
