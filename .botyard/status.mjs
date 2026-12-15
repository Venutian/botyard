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
 *      of a read, so `node .botyard/status.mjs --record` runs them (detached) through tools/test-floor.mjs, the
 *      runner that holds the commands, the counting and the floors in tools/test-floor.json. It keeps the count
 *      lines of each run in .botyard/test-evidence.json with the commit and whether the tracked files were
 *      clean. A read counts those lines again with test-floor.mjs and judges them against the floors as they
 *      are. Evidence for another commit, or with uncommitted changes, is not measured. The text says whether the
 *      commit is in main yet: a worktree result is never called a main pass.
 *   3. Every page has a phone view. The pages are the dock of the PC page (`const DOCK` in studio/src/ui/studio.js);
 *      a phone view is a screen the phone app draws (`route.name === '...'` in App.tsx, or a bottom tab). Three
 *      pages go by another name on the phone (PHONE_NAME below); a page with no screen of its name has none.
 *   4. Crew watch 0 critical faults for 7 days. A critical fault is a signal the nightly watch found over its
 *      threshold and wanted fixed: each is a fix record in crew-watch-state.json (topic and date) or, for the last
 *      night, a topic in crew-watch.json `tonight` (fixed or skipped). Any of them in the last 7 days means not
 *      met. Zero is proven only by `nights` in crew-watch-state.json, one { date, critical } record per run: all 7
 *      local dates present and each critical list empty. A missing date or malformed history is not measured.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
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

/** Parse failing test names from node:test (studio) output. Returns up to 20 names, each truncated to 200 chars. */
export function parseStudioFailures(text) {
  const names = []
  const lines = String(text).split('\n')
  // First, collect from the "failing tests:" section
  let inFailing = false
  for (const line of lines) {
    if (/^✖ failing tests:/.test(line)) {
      inFailing = true
      continue
    }
    if (inFailing) {
      const m = line.match(/^test at\s+(.+?):\d+:\d+$/)
      if (m) {
        const name = m[1].trim()
        if (name) names.push(name.slice(0, 200))
      }
    }
  }
  // If that yielded nothing, fall back to the inline failure markers (✖ test name)
  if (!names.length) {
    for (const line of lines) {
      const m = line.match(/^✖\s+(.+?)\s+\([\d.]+(?:ms|s)\)$/)
      if (m) {
        const name = m[1].trim()
        if (name && !name.startsWith('test at')) names.push(name.slice(0, 200))
      }
    }
  }
  return names.slice(0, 20)
}

/** Parse failing test names from unittest (crew) output. Returns up to 20 names, each truncated to 200 chars. */
export function parseCrewFailures(text) {
  const names = []
  const lines = String(text).split('\n')
  for (const line of lines) {
    const m = line.match(/^(FAIL|ERROR):\s+(\S+)\s+\((\S+)\)/)
    if (m) {
      const name = `${m[2]} (${m[3]})`
      names.push(name.slice(0, 200))
    }
  }
  return names.slice(0, 20)
}

/**
 * `node .botyard/status.mjs --record` runs both suites through tools/test-floor.mjs (its commands, its counting) and
 * keeps their count lines in .botyard/test-evidence.json, tied to the commit and to the tracked files being unchanged
 * while they ran. It takes minutes, so it is run apart from a read (detached), never by the Status page.
 */
async function record() {
  const lib = await floorLib()
  const floors = lib.readFloors()
  const head = git('rev-parse', 'HEAD')
  const dirty = treeDirty()
  const raw = {}
  const { results } = lib.checkFloors({ floors, read: (suite) => (raw[suite] = runSuiteRaw(suite)) })
  const evidence = { head, dirty: dirty || treeDirty(), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), at: new Date().toISOString(), floors, suites: {} }
  for (const r of results) {
    const failures = r.suite === 'studio' ? parseStudioFailures(raw[r.suite]) : parseCrewFailures(raw[r.suite])
    evidence.suites[r.suite] = { summary: summaryOf(r.suite, raw[r.suite]), line: r.line, failures }
  }
  writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n')
  // test-floor.mjs judges the floor on the passed count alone, so a run with a failing test can clear it. The record
  // must not call that a pass: crew-side test-evidence.py reads this exit code to decide whether to try the run again.
  const failed = (r) => (r.count?.failed ?? 0) > 0
  for (const r of results) console.log(failed(r) && r.ok ? `${r.line.replace(/\.$/, '')}, but ${r.count.failed} failed in the run.` : r.line)
  process.exit(results.every((r) => r.ok && !failed(r)) ? 0 : 1)
}

/** The same run test-floor.mjs makes of one suite, kept here so the raw output can be saved as it is counted. */
function runSuiteRaw(suite) {
  const win = process.platform === 'win32'
  const [cwd, command, args] = suite === 'studio'
    ? [join(REPO, 'studio'), win ? 'npm.cmd' : 'npm', ['test']]
    : [join(REPO, 'crew'), win ? 'python' : 'python3', ['-m', 'unittest', 'discover', '-s', 'tests']]
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: win })
  return `${out.stdout || ''}\n${out.stderr || ''}`
}

/**
 * A suite part, from the evidence file: its count lines are counted again by tools/test-floor.mjs and judged against
 * the floors as they stand now. The evidence counts only for the commit it ran on, with the tracked files unchanged.
 */
const floorOf = (result) => /floor (\d+)/.exec(result.line)?.[1] ?? '?'

async function suitePart(suite) {
  const part = `${SUITE_NAME[suite]} test suite passes on main`
  const how = 'run `node .botyard/status.mjs --record` (minutes; it runs tools/test-floor.mjs) on the commit to measure'
  const read = readJson(EVIDENCE)
  if (read.missing) return { part, measured: false, why: `no test evidence is kept for this commit: ${how}` }
  if (read.bad) return { part, measured: false, why: `.botyard/test-evidence.json cannot be read: ${read.bad}` }
  const ev = read.data
  const head = git('rev-parse', 'HEAD')
  if (!head || ev.head !== head) return { part, measured: false, why: `the test evidence is for commit ${String(ev.head).slice(0, 8)}, not ${String(head).slice(0, 8)}: ${how}` }
  if (ev.dirty || treeDirty()) return { part, measured: false, why: 'the tests ran, or the files now stand, with uncommitted changes, so the evidence is not tied to the commit' }
  let result
  try {
    const lib = await floorLib()
    result = lib.judge(suite, ev.suites?.[suite]?.summary ?? '', lib.readFloors()[suite])
  } catch (e) {
    return { part, measured: false, why: `tools/test-floor.mjs could not count the evidence: ${e.message}` }
  }
  if (!result.count) return { part, measured: false, why: result.line }
  if (!result.ok) return { part, measured: true, met: false, text: result.line, number: Math.max(1, result.count.tests - result.count.passed) }
  // test-floor.mjs judges the floor on the passed count alone, so a run with failing tests can still clear it.
  // A pass here also needs zero failures in the real run output.
  if (result.count.failed > 0) {
    const failures = ev.suites?.[suite]?.failures || []
    const prefix = failures.length ? ' (' + failures.slice(0, 3).join('; ') + (failures.length > 3 ? '; ...' : '') + ')' : ''
    return { part, measured: true, met: false, text: `${suite}: ${result.count.failed} tests failed in the run (${result.count.passed} passed, floor ${floorOf(result)})${prefix}`, number: result.count.failed }
  }
  const onMain = ['main', 'origin/main'].some((ref) => git('merge-base', '--is-ancestor', head, ref) !== null)
  const where = onMain ? `commit ${head.slice(0, 8)}, in main` : `commit ${head.slice(0, 8)} on ${ev.branch}, not in main yet: a worktree result, not a main pass`
  return { part, measured: true, met: true, text: `${result.line.replace(/\.$/, '')}, counted from the run output at ${where}` }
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

function crewWatch(now) {
  const part = 'Crew watch 0 critical faults for 7 days'
  const state = readJson(join(crewDir(), 'crew-watch-state.json'))
  const watch = readJson(join(crewDir(), 'crew-watch.json'))
  if (state.missing && watch.missing) return { part, measured: false, why: 'the crew watch state files (crew-watch-state.json, crew-watch.json) are not there' }
  if (state.bad || watch.bad) return { part, measured: false, why: `a crew watch file cannot be read: ${state.bad || watch.bad}` }
  const since = dayOf(now - (WATCH_DAYS - 1) * DAY_MS)
  const faults = new Map()
  for (const fix of state.data?.fixes || []) {
    if (fix.date >= since) faults.set(`${fix.date} ${fix.topic}`, fix.date)
  }
  const tonight = watch.data?.tonight
  const night = watch.data?.date
  if (tonight && night >= since) {
    for (const topic of [...(tonight.fixes || []), ...(tonight.skipped || []).map((s) => (Array.isArray(s) ? s[0] : s))]) faults.set(`${night} ${topic}`, night)
  }
  // The history job writes one record per run: { date, critical: [topic, ...] }, an empty list for a clean night.
  const covered = new Set()
  let malformed = 0
  const history = state.data?.nights
  if (state.data && 'nights' in state.data && !Array.isArray(history)) malformed++
  for (const n of Array.isArray(history) ? history : []) {
    const ok = n && typeof n === 'object' && typeof n.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n.date) && Array.isArray(n.critical) && n.critical.every((t) => typeof t === 'string' && t)
    if (!ok) { malformed++; continue }
    if (n.date < since || n.date > dayOf(now)) continue
    for (const topic of n.critical) faults.set(`${n.date} ${topic}`, n.date)
    covered.add(n.date)
  }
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

if (import.meta.url === `file://${process.argv[1]}`) main()
