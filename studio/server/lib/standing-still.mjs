/**
 * A yard that stands still says so.
 *
 * Every other check looks at one part: a helper that fails, a run that ends badly, a job that spins. None of them
 * sees the whole yard doing nothing while each part reads as fine. (One yard, one afternoon: a planning job that made
 * nothing stayed open and held every next plan. For five hours the crew ran 16 to 26 minutes an hour, with fifteen
 * jobs in bots' hands, and nothing told the owner; a working hour there is 76 minutes of runs or more.)
 *
 * So the service looks every few minutes at the last hour as a whole. The yard stands still when
 *   - the pace is not Stop, and has been the same for the whole hour (a pace just changed needs time to show),
 *   - this watch ran through the hour (a service that was down did not see it),
 *   - at least one job is in a bot's hands: to do, in progress or in review, not a chat, not hidden,
 *   - and all runs of the hour together are under half an hour.
 * It is then listed under "Needs you" as an urgent fault: the phone's line alerts on it and ntfy pushes it, with the
 * time in its title:
 * a yard that stands still again later is a new fault. It ends when an hour holds 45 minutes of runs again (halfway
 * from the line to a full hour, so an hour just over the line does not end it and start it again), when the pace
 * goes to Stop, or when no job is in a bot's hands. The Health page says how the last hour stands either way.
 *
 * Settings, in `config/runs.json` under `standingStill`: `{ "on": true, "minutes": 30, "overMinutes": 60 }`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { dataDir, home } from './home.mjs'
import { storeFile } from '../engine/names.mjs'
import { runSettings } from '../engine/boundary.mjs'
import { NAMES, throttleState } from './throttle.mjs'
import { atWords } from './timetable.mjs'

export const DEFAULTS = { on: true, minutes: 30, overMinutes: 60 }
/** How often the service looks: one small read of the store and one ask of the pace. */
export const STILL_EVERY_MS = 5 * 60_000
/** A look older than this is a watch that was not running: its hour is counted from the next look. */
const GAP_MS = 3 * STILL_EVERY_MS
const MOST_NAMED = 3
/** The states a bot can move a job from. A blocked job names what it waits on, and backlog is not asked for yet. */
const WITH_A_BOT = ['todo', 'in_progress', 'in_review']

const whole = (value, fallback, least, most) => (Number.isFinite(Number(value)) && Number(value) >= least && Number(value) <= most ? Math.round(Number(value)) : fallback)

/** The owner's settings with the defaults under them; a value that makes no sense is the default. */
export function stillSettings(settings = {}) {
  const own = settings?.standingStill && typeof settings.standingStill === 'object' ? settings.standingStill : {}
  const overMinutes = whole(own.overMinutes, DEFAULTS.overMinutes, 15, 24 * 60)
  return { on: own.on !== false, overMinutes, minutes: Math.min(whole(own.minutes, DEFAULTS.minutes, 1, 24 * 60), overMinutes) }
}

/** The minutes all runs spent inside the last `overMs`: `runs` are `{ start, end }` in ms, `end` null while one still goes. */
export function runMinutes(runs, now, overMs) {
  const from = now - overMs
  let ms = 0
  for (const r of runs || []) {
    const start = Math.max(Number(r?.start), from)
    const end = Math.min(r?.end == null ? now : Number(r.end), now)
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) ms += end - start
  }
  return Math.round(ms / 60_000)
}

/**
 * The rule, on its own. `pace` is a level, 'none' for a yard with no pace tool, '' when it cannot be read.
 * `since` is from when the pace has been this one and the watch has run; `wasStill` is what the last look said.
 * → { still, why }: `why` says in a few words what keeps the yard from counting as standing still.
 */
export function standing({ pace, since, openJobs, minutes, now, wasStill = false }, settings = DEFAULTS) {
  if (!settings.on) return { still: false, why: 'off' }
  if (pace === 'stop') return { still: false, why: 'stop' }
  if (!pace) return { still: false, why: 'pace-unknown' }
  if (!openJobs) return { still: false, why: 'no-jobs' }
  // Once still, it ends halfway from the line to a full hour: an hour just over the line would end it and start it again.
  if (wasStill) return minutes >= Math.round((settings.minutes + settings.overMinutes) / 2) ? { still: false, why: 'working' } : { still: true, why: '' }
  if (minutes >= settings.minutes) return { still: false, why: 'working' }
  if (now - since < settings.overMinutes * 60_000) return { still: false, why: 'too-soon' }
  return { still: true, why: '' }
}

/** What the rule needs from the store, read-only: the runs that touch the hour, the jobs in bots' hands, the waiting cards. */
export async function readYard(file, now, overMs) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const from = new Date(now - overMs).toISOString()
    // A run that began more than a day ago and never ended is a record nobody closed, not work.
    const day = new Date(now - 86_400_000).toISOString()
    const runs = db.prepare('SELECT started_at, finished_at FROM runs WHERE started_at IS NOT NULL AND started_at > ? AND (finished_at IS NULL OR finished_at > ?)').all(day, from)
      .map((r) => ({ start: Date.parse(r.started_at), end: r.finished_at ? Date.parse(r.finished_at) : null }))
    const marks = WITH_A_BOT.map(() => '?').join(',')
    const where = `status IN (${marks}) AND assignee_agent_id IS NOT NULL AND conversation_agent_id IS NULL AND hidden_at IS NULL`
    const openJobs = db.prepare(`SELECT count(*) AS n FROM jobs WHERE ${where}`).get(...WITH_A_BOT).n
    const oldest = db.prepare(`SELECT identifier FROM jobs WHERE ${where} ORDER BY coalesce(last_activity_at, updated_at, created_at) LIMIT ${MOST_NAMED}`).all(...WITH_A_BOT).map((j) => j.identifier).filter(Boolean)
    let cards = 0
    try { cards = db.prepare("SELECT count(*) AS n FROM cards WHERE status = 'pending'").get().n } catch { /* a store from before cards */ }
    return { runs, openJobs, oldest, cards }
  } finally { try { db.close() } catch { /* already closed */ } }
}

const stateFile = () => path.join(home(), 'state', 'standing-still.json')
/** This process's last look. A process that does not watch (a test, a tool) has none, and so reports no fault from another yard's file. */
let last = null
function readState(file) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {} } catch { return {} }
}

/** The pace as the rule takes it: a level, 'none' for a yard that has no pace, '' when the tool does not answer. */
async function paceNow() {
  const s = await throttleState()
  return s.configured ? (s.now || '') : 'none'
}

/**
 * One look: read the hour, apply the rule, keep the answer for "Needs you" and the Health page, and say in the log
 * when the yard stops or moves again. → the kept state, with `began` or `ended` true on the look that changed it.
 */
export async function lookAtYard({ file = stateFile(), settings = stillSettings(runSettings(dataDir())), pace = paceNow, now = Date.now, log = console.log,
  yard = (at, overMs) => readYard(storeFile(dataDir()), at, overMs) } = {}) {
  const at = now()
  const before = readState(file)
  const level = await pace()
  const overMs = settings.overMinutes * 60_000
  const seen = await yard(at, overMs)
  const minutes = runMinutes(seen.runs, at, overMs)
  const fresh = before.pace !== level || !(at - Number(before.at) <= GAP_MS)
  const since = fresh ? at : Number(before.since) || at
  const wasStill = Boolean(before.stillSince)
  const { still, why } = standing({ pace: level, since, openJobs: seen.openJobs, minutes, now: at, wasStill }, settings)
  const state = { at, pace: level, since, minutes, overMinutes: settings.overMinutes, openJobs: seen.openJobs, oldest: seen.oldest || [], cards: seen.cards || 0, why,
    stillSince: still ? Number(before.stillSince) || at - overMs : null }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(state))
  } catch (err) { log(`[standing-still] the look could not be kept: ${err.message}`) }
  if (file === stateFile()) last = state
  if (still && !wasStill) log(`[standing-still] the yard stands still: ${wordsOf(state)}`)
  if (!still && wasStill) log(`[standing-still] the yard moves again after standing still since ${atWords(Number(before.stillSince))} (${why}; ${minutes} minutes of runs in the last ${spanOf(settings.overMinutes)})`)
  return { ...state, began: still && !wasStill, ended: !still && wasStill }
}

const s = (n) => (n === 1 ? '' : 's')
const spanOf = (minutes) => (minutes === 60 ? 'hour' : `${minutes} minutes`)
const paceWords = (pace) => (pace && pace !== 'none' ? ` at pace ${NAMES[pace] || pace}` : '')

/** The fault in the owner's words: what was measured, what is open, where to look. */
function wordsOf(state) {
  const named = state.oldest?.length ? ` (the longest untouched: ${state.oldest.join(', ')})` : ''
  const cards = state.cards ? ` ${state.cards} card${s(state.cards)} wait${state.cards === 1 ? 's' : ''} for your answer.` : ''
  return `${state.minutes} minute${s(state.minutes)} of bot runs in the last ${spanOf(state.overMinutes || DEFAULTS.overMinutes)}${paceWords(state.pace)}, with ${state.openJobs} job${s(state.openJobs)} in bots' hands${named}.${cards} The Health page says what is refused or failing.`
}

/** The last look, when it is not too old to trust: this process's own, or the one in a file that is named. → the kept state, or null. */
export function standingSeen({ file = '', now = Date.now } = {}) {
  const state = file ? readState(file) : last
  return state && Number(state.at) && now() - Number(state.at) <= GAP_MS ? state : null
}

/** What a push says of it when titles are kept off the push service: nothing of the yard's is in it. */
const PLAIN = 'The yard has stood still: little or nothing ran in the last hour while jobs are open.'

/** The fault for "Needs you" while the yard stands still: one item, [] otherwise. The time is in the title, so the next time is a new fault. */
export function standingNeeds(options = {}) {
  const state = standingSeen(options)
  if (!state?.stillSince) return []
  return [{ kind: 'failed', id: '', title: `The yard has stood still since ${atWords(Number(state.stillSince))}`, detail: wordsOf(state), urgent: true, plain: PLAIN }]
}

/** What the Health page says about the last hour: → { state: 'ready' | 'needs_setup' | 'not_checked', detail, fix }. */
export function standingHealth(options = {}) {
  const state = standingSeen(options)
  if (!state) return { state: 'not_checked', detail: 'The service has not looked at the last hour yet; it looks every five minutes.', fix: '' }
  const span = spanOf(state.overMinutes || DEFAULTS.overMinutes)
  if (state.stillSince) {
    return { state: 'needs_setup', detail: `The yard has stood still since ${atWords(Number(state.stillSince))}: ${wordsOf(state)}`,
      fix: "Look at the rows above this one, then at the job that plans the next work and the oldest jobs named here: one of them holds the rest. Answer waiting cards if work waits on them." }
  }
  const measured = `${state.minutes} minute${s(state.minutes)} of bot runs in the last ${span}${paceWords(state.pace)}`
  if (state.why === 'off') return { state: 'ready', detail: 'This check is switched off in config/runs.json (standingStill).', fix: '' }
  if (state.why === 'stop') return { state: 'ready', detail: 'The pace is Stop: nothing is meant to run.', fix: '' }
  if (state.why === 'pace-unknown') return { state: 'ready', detail: `${measured}. The pace cannot be read, so a quiet hour is not counted as standing still.`, fix: '' }
  if (state.why === 'no-jobs') return { state: 'ready', detail: `${measured}. No job is in a bot's hands, so there is nothing to work on.`, fix: '' }
  if (state.why === 'too-soon') return { state: 'ready', detail: `${measured}, with ${state.openJobs} job${s(state.openJobs)} in bots' hands. The pace or the service changed at ${atWords(Number(state.since))}, so this is not counted as standing still before a full ${span} has passed.`, fix: '' }
  return { state: 'ready', detail: `${measured}, with ${state.openJobs} job${s(state.openJobs)} in bots' hands.`, fix: '' }
}
