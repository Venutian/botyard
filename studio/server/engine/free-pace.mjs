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
