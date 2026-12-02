/**
 * What the release track's scripts share: the step's inputs, the owner's store keys (read here by the engine's own
 * script, never typed by a bot), and how a step says its result. See docs/launch.md.
 */
import fs from 'node:fs'
import { readStore } from '../../lib/connectors.mjs'
import { BUILTINS } from '../../lib/store-apis.mjs'

export const input = (name) => String(process.env[`BOTYARD_IN_${name.toUpperCase()}`] || '').trim()

/** The saved key of a store connector, or null. */
export function storeKey(kind) {
  const found = Object.values(readStore().connectors).find((c) => c.auth === 'builtin' && c.builtin === kind && c.secret)
  return found ? found.secret : null
}

/** Run one of a store connector's tools with the owner's key. */
export async function storeTool(kind, name, args, fetcher = fetch) {
  const key = storeKey(kind)
  if (!key) throw new Error(`No ${BUILTINS[kind].name} key: add it on its row in Connectors`)
  return BUILTINS[kind].tools.find((t) => t.name === name).run(key, fetcher, args)
}

/** The stores this release goes to: those it has an id for. */
export const storesOf = () => [input('package') && 'play', input('bundle') && 'appstore'].filter(Boolean)

/**
 * Have a side effect once in this trip (a store upload, a release sent for review): the first time `work` runs and
 * what it gives back is kept under `name` in the trip's effects file (BOTYARD_EFFECTS); a later try of the step, after
 * a restart or on a replay, gets the kept answer and `work` does not run. The engine takes the file into its store.
 */
export async function once(name, work, { file = process.env.BOTYARD_EFFECTS || '' } = {}) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return {} } }
  if (file && Object.hasOwn(read(), name)) return read()[name].result
  const result = await work()
  if (file) {
    const kept = read()
    kept[name] = { result: result ?? null, at: new Date().toISOString(), step: process.env.BOTYARD_STEP_KEY || '' }
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(kept, null, 1))
    fs.renameSync(`${file}.tmp`, file)
  }
  return result
}

/** Say the step's result and end. */
export function done(out) {
  if (process.env.BOTYARD_STEP_OUT) fs.writeFileSync(process.env.BOTYARD_STEP_OUT, JSON.stringify(out))
  console.log(out.verdict === 'pass' ? out.summary || 'Done.' : out.findings)
  process.exit(0)
}
