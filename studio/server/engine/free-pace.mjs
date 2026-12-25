/**
 * The free pace, asked before a free run starts.
 *
 * A yard may name a pace gate for its free-model bots (the bot's own variable BOTYARD_FREE_PACE: a script that
 * exits 0 to go and 3 to hold, with one line saying why). The free runner used to ask it from inside the run and
 * sleep there while it held, for up to 45 minutes, and then end as a failed run: in one week 194 runs and 146
 * run-hours were spent waiting that way (11 Dec 2026). The engine asks the gate itself now, before it makes a run.
 * While the gate holds, the wake stays queued with the reason on it and nothing is started; when it opens, the
 * start is recorded with the gate (`--grant`) and the run is told the gate was asked, so it is not asked twice.
 *
 * The runner keeps its own check for a run this engine did not start through here.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { NO_FREE_MODEL } from './names.mjs'

/** The bot's variable that names its pace gate, and the one that tells its run the engine already asked it. */
export const PACE_VAR = 'BOTYARD_FREE_PACE'
export const PACE_ASKED_VAR = 'BOTYARD_FREE_PACE_ASKED'
/** What the gate exits with to hold a start. Anything else, a missing gate or a gate that breaks lets the run go. */
export const HOLD_CODE = 3
/** A gate that held is not asked again for this long: the engine turns every few seconds, the pace moves by the hour. */
export const ASK_AGAIN_MS = 30_000
const GATE_TIMEOUT_MS = 60_000

/** The kind of start a bot's run is to the pace, as crew/free-runner.py reads it (pace_kind): build, check or scout. */
export function paceKind(env = {}) {
  const kind = String(env.BOTYARD_PACE_KIND || '').trim()
  if (['build', 'check', 'scout'].includes(kind)) return kind
  return env.BOTYARD_CHECKER ? 'check' : env.BOTYARD_FREE_TIER === 'light' ? 'scout' : 'build'
}

/** The pace gate a free-model bot's runs answer to, from the bot's own variables: `{ gate, kind }`, or null when it has none. */
export function paceGateOf(agent, env = {}) {
  if (agent?.adapterType !== 'opencode_local') return null
  const gate = String(env[PACE_VAR] || '').trim()
  return gate ? { gate, kind: paceKind(env) } : null
}

/** Run the gate once, recording the start when it may go: `{ code, out }`. Never throws. */
export function runGate(gate, kind) {
  return new Promise((resolve) => {
    if (!fs.existsSync(gate)) return resolve({ code: 0, out: '' })
    execFile(process.platform === 'win32' ? 'python' : 'python3', [gate, '--kind', kind, '--grant'], { timeout: GATE_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(stdout || '') })
    })
  })
}

/**
 * One asker for the engine's turns. `ask(gate, kind, now)` answers '' when the start may go (the gate has then
 * recorded it) or why it is held. A hold is remembered for ASK_AGAIN_MS, so forty waiting wakes of one kind cost
 * one question, not forty; a go is never remembered, because each one is a start the gate counts.
 */
export function createPaceAsker({ run = runGate, againMs = ASK_AGAIN_MS } = {}) {
  const held = new Map()
  return async function ask(gate, kind, now = Date.now()) {
    const key = `${gate}\n${kind}`
    const last = held.get(key)
    if (last && now >= last.at && now - last.at < againMs) return last.why
    held.delete(key)
    let got
    try { got = await run(gate, kind) } catch { return '' }
    if (got?.code !== HOLD_CODE) return ''
    const why = String(got.out || '').trim().split('\n')[0].slice(0, 200) || 'pacing the free allowance'
    held.set(key, { at: now, why })
    return why
  }
}

/**
 * After a run ended because no free model answered, the next free run would ask the same models and end the same
 * way: in the week to 11 Dec 2026, 155 of 236 such runs started within ten minutes of another one's end, about 12
 * minutes each. So free runs of that kind rest for MODEL_REST_MS, and then one goes first: the others wait until it
 * has succeeded or has worked for MODEL_TASTE_MS (it has a model). One that failed sooner is a new rest, whatever
 * its code: a run that found one model, waited for it and died, or hit its quota, ends as an ordinary failure, and
 * reading that as "it got a model" started seven waiting runs together (25 Dec 2026). A cancelled run says nothing.
 */
export const MODEL_REST_MS = 10 * 60_000
export const MODEL_TASTE_MS = 6 * 60_000
/** How far back a "no free model" ending is looked for. */
export const MODEL_LOOK_BACK_MS = 60 * 60_000

const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16)

/**
 * Why a free run of one kind does not start now, or ''. `runs` are that kind's recent runs:
 * `{ startedAt, finishedAt, status, code }`. Pure.
 */
export function modelRest(runs, now, { restMs = MODEL_REST_MS, tasteMs = MODEL_TASTE_MS, lookBackMs = MODEL_LOOK_BACK_MS } = {}) {
  // What each run showed about the models, and when: a run that has worked for tasteMs showed it then, still going or not.
  const seen = []
  for (const run of runs) {
    const start = Date.parse(run.startedAt)
    const end = run.finishedAt ? Date.parse(run.finishedAt) : null
    if (end !== null && run.code === NO_FREE_MODEL) seen.push({ at: end, start, none: true })
    else if ((end ?? now) - start >= tasteMs) seen.push({ at: start + tasteMs, start, answered: true })
    else if (end !== null && run.status !== 'cancelled') seen.push({ at: end, start, answered: run.status === 'succeeded' })
  }
  // In that order: `last` is when the rest began, -1 when none holds; only a run started since then can end or renew it.
  let last = -1
  let failed = false
  for (const { at, start, none, answered } of seen.sort((a, b) => a.at - b.at)) {
    if (none) { last = at; failed = false }
    else if (last < 0 || !(start >= last) || start - last > lookBackMs) continue
    else if (answered) last = -1
    else { last = at; failed = true }
  }
  if (last < 0 || last > now || now - last > lookBackMs) return ''
  const why = failed ? `the free run that went first at ${hhmm(last)} UTC failed before it had worked` : `no free model answered at ${hhmm(last)} UTC`
  if (now - last < restMs) return `${why}; free runs of this kind wait until ${hhmm(last + restMs)} UTC`
  const first = runs.find((run) => !run.finishedAt && Date.parse(run.startedAt) >= last)
  return first ? `${why}; one run asks the models first (since ${hhmm(Date.parse(first.startedAt))} UTC)` : ''
}
