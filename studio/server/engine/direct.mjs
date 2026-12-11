/**
 * The engine asked from inside its own process.
 *
 * The map's server and the phone's door run in the same process as the engine, and used to ask it over its
 * port all the same: the engine wrote the answer out as text, sent it through a socket to itself, and the asker
 * read the text back into objects. For the full job list that is 17 MB each way, and on 11 December 2026 it was
 * asked about once a second: a third of the service's processor time went on carrying it.
 *
 * `directAsk` answers the same call without the port. Who is calling is still decided here, by the same rule
 * as the port's (caller.mjs): the key the caller sends is checked against the engine's keys, a wrong key is
 * refused, and no key is refused where the port refuses it. What the asker gets is what the port would have
 * given, read from the same text:
 *
 * - a small answer is read into objects for each asker, as before;
 * - a large one (the job lists) is read once and the same objects are given to every asker until the text
 *   changes. They are for reading only: under the test runner they are frozen, so a caller that changes one
 *   fails its test instead of changing what the next caller sees. One reading is held per question asked.
 */
import { callerOf, ensureKeys } from './caller.mjs'

/** An answer this long or longer is read into objects once and shared. */
export const SHARED_FROM = 256 * 1024
const MOST_SHARED = 6
const shared = []
const counts = { read: 0, shared: 0 }

/** A value and everything in it, closed to change. */
export function frozen(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) frozen(value[key])
  }
  return value
}

/**
 * A JSON text as objects: its own copy when the text is small, the one shared reading when it is large.
 * `key` names the question (its path): a newer answer to the same question takes the older one's place, so
 * one reading of the job list is held, not one for each of the last few writes.
 */
export function readAnswer(text, { key = '', freeze = Boolean(process.env.NODE_TEST_CONTEXT) } = {}) {
  if (text.length < SHARED_FROM) return JSON.parse(text)
  const had = shared.find((entry) => entry.text === text)
  if (had) { counts.shared += 1; return had.value }
  const value = JSON.parse(text)
  counts.read += 1
  if (freeze) frozen(value)
  const older = key ? shared.findIndex((entry) => entry.key === key) : -1
  if (older >= 0) shared.splice(older, 1)
  shared.unshift({ key, text, value })
  if (shared.length > MOST_SHARED) shared.pop()
  return value
}

/** How often a large answer was read into objects, how often the reading was shared, and how many are held: for the health page. */
export const sharedCounts = () => ({ ...counts, held: shared.length })

/**
 * The way to ask `engine` (what `startEngine` gives) from its own process.
 * `ask({ method, url, headers, body })` → `{ status, text }` or `{ status, body }` or `{ status, file }`, as its port answers.
 */
export function directAsk(engine, { keysDir, log = () => {} } = {}) {
  const keys = ensureKeys(keysDir)
  return async ({ method = 'GET', url = '/', headers = {}, body } = {}) => {
    const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
    const refuse = (error) => {
      log(`[engine] 401 ${method} ${String(url).slice(0, 160)}: ${error}`)
      return { status: 401, body: { error } }
    }
    const caller = callerOf(lower, keys)
    if (caller.kind === 'wrong') return refuse('That key is not one of this engine\'s keys')
    if (caller.kind === 'none' && engine.keyMode === 'enforce') return refuse('Say who is calling: a run\'s pass, or the owner\'s or a script\'s key')
    // What the port would have read from the wire: the body as JSON makes it, never the asker's own object.
    const sent = body === undefined ? {} : JSON.parse(JSON.stringify(body))
    // `inside` is for the meter only (lib/load.mjs): what the caller may do is decided by its kind, as at the port.
    const out = await engine.handle({ method, url, headers: lower, body: sent, raw: null, notJson: false }, { ...caller, inside: true })
    if (out.status >= 400) log(`[engine] ${out.status} ${method} ${String(url).slice(0, 160)}: ${String(out.body?.error || '').slice(0, 200)}`)
    return out
  }
}
