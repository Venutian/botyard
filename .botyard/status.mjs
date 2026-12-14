#!/usr/bin/env node
/**
 * Botyard's goal reader for the Status page (docs/status.md, "Writing a reader").
 *
 *   node .botyard/status.mjs --project "Botyard" --done-when "TEXT"
 *
 * The DONE WHEN text is passed in by the page; the parts below are Botyard's, so every one is read whatever the text.
 * Prints one JSON object and exits 0 when the read finished. It runs no test suite and no build: every figure is
 * counted from this repository's files or from a report file the crew already keeps. A part it cannot read is
 * listed as "not measured" with the reason, and the percent counts only the parts it measured.
 *
 * Botyard's DONE WHEN, part by part, and where each part is read:
 *   1. The studio test suite passes on main. Its documented command (`npm test` in studio/) builds the map first
 *      and runs every file in studio/test: far past the 20 second limit, so it is not run here. No report of it on main is kept,
 *      so the part is "not measured" until one is.
 *   2. The crew test suite passes on main. The nightly crew watch (crew/own/crew-watch.py) runs this repository's
 *      crew suite on a fresh worktree of main every night and writes the failures in crew-watch.json, signal
 *      `tests_red`, one line "botyard: <test>" each. A listed failure means not met. No failure is not proof of a
 *      pass (the file does not say which repos were run), so then the part is not measured. A report older than two
 *      days is not used.
 *   3. Every page has a phone view. The pages are the dock of the PC page (`const DOCK` in studio/src/ui/studio.js);
 *      a phone view is a screen the phone app draws (`route.name === '...'` in App.tsx, or a bottom tab). Three
 *      pages go by another name on the phone (PHONE_NAME below); a page with no screen of its name has none.
 *   4. Crew watch 0 critical faults for 7 days. A critical fault is a signal the nightly watch found over its
 *      threshold and wanted fixed: each is a fix record in crew-watch-state.json (topic and date) or, for the last
 *      night, a topic in crew-watch.json `tonight` (fixed or skipped). Any of them in the last 7 days means not
 *      met. Zero is proven only by `nights` in crew-watch-state.json, one { date, critical } record per run: all 7
 *      local dates present and each critical list empty. A missing date or malformed history is not measured.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const DAY_MS = 24 * 3600 * 1000
/** A nightly report older than this is not taken as the state of main. */
const FRESH_MS = 2 * DAY_MS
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
const hoursAgo = (ms, now) => Math.round((now - ms) / 3600e3)

/** Each part returns { part, measured, met, text, number } or { part, measured: false, why }. */

function studioSuite() {
  const tests = join(REPO, 'studio', 'test')
  const files = existsSync(tests) ? readdirSync(tests, { recursive: true }).filter((f) => String(f).endsWith('.test.mjs')).length : 0
  return {
    part: 'Studio test suite passes on main',
    measured: false,
    why: `its command (npm test in studio/) builds the map and runs ${files} test files, past the 20 s limit, and no report of it on main is kept`,
  }
}

function crewSuite(now) {
  const part = 'Crew test suite passes on main'
  const file = join(crewDir(), 'crew-watch.json')
  const read = readJson(file)
  if (read.missing) return { part, measured: false, why: 'crew-watch.json, the nightly run of it on main, is not there' }
  if (read.bad) return { part, measured: false, why: `crew-watch.json cannot be read: ${read.bad}` }
  const watch = read.data
  const signal = (watch.signals || []).find((s) => s.id === 'tests_red')
  const at = Number(watch.at) * 1000
  if (!signal || !Number.isFinite(at)) return { part, measured: false, why: 'crew-watch.json has no tests_red signal' }
  if (/not run/i.test(signal.detail || '')) return { part, measured: false, why: `the last crew watch did not run the suites (${signal.detail})` }
  if (now - at > FRESH_MS) return { part, measured: false, why: `the last nightly run is ${hoursAgo(at, now)} h old` }
  const failing = (signal.evidence || []).filter((line) => String(line).startsWith('botyard:'))
  const when = `nightly crew watch on main, ${dayOf(at)}`
  if (failing.length) return { part, measured: true, met: false, text: `crew tests failing on main (${when})`, number: failing.length }
  // No failure of this repo is listed. That is not proof of a green suite: crew-watch.json does not say which repos
  // it ran (it skips one past its 30 minute budget, and a worktree it cannot make reads as no failures), and it
  // lists at most eight failures over all repos.
  return { part, measured: false, why: `the ${when} lists no failure of this repo, but it does not record which repos it ran, so a pass cannot be told from a skipped run` }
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

function main() {
  const project = argOf('--project')
  if (!project) {
    console.error('Usage: node .botyard/status.mjs --project "NAME" --done-when "TEXT"')
    process.exit(2)
  }
  const now = Date.now()
  const parts = [studioSuite(), crewSuite(now), phoneViews(), crewWatch(now)]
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

main()
