/**
 * Which scripts call the engine, how often and when last: a small tally the engine keeps in memory and writes to
 * one file (`script-calls.json` in its data folder) at most once a minute.
 *
 * A crew script says its name with the scripts key (caller.mjs). Until now nothing was kept of that, so nobody
 * could tell whether a script still ran, how much it asked, or whether a tool connected through the MCP server
 * (which calls as the script `mcp`) had ever been used. Each call adds one to a number; no row is written to
 * the store, and a call is never slowed or refused by the tally.
 *
 * A script may also say what a set of its calls was for (`POST /api/script-calls { "used": "yard_status" }`):
 * the MCP server says which of its tools was called, so the page counts tool calls, not engine calls.
 */
import fs from 'node:fs'
import path from 'node:path'

export const CALLS_FILE = 'script-calls.json'
const KEPT_DAYS = 30
const MOST_SCRIPTS = 300
const MOST_USES = 40
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const day = (ms) => new Date(ms).toISOString().slice(0, 10)

/**
 * @param {string} file where the tally is kept; '' keeps it in memory only
 * @returns {{ note, used, view, answer, flush, stop }}
 */
export function scriptCalls(file = '', { now = () => Date.now(), everyMs = 60_000 } = {}) {
  let scripts = {}
  let dirty = false
  if (file) {
    try {
      const had = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (had && typeof had.scripts === 'object' && had.scripts && !Array.isArray(had.scripts)) scripts = had.scripts
    } catch { /* no tally yet, or one that cannot be read: it starts again */ }
  }
  const row = (name) => {
    if (!NAME.test(name)) return null
    if (!Object.hasOwn(scripts, name)) {
      if (Object.keys(scripts).length >= MOST_SCRIPTS) return null
      scripts[name] = { calls: 0, writes: 0, first: new Date(now()).toISOString(), last: '', days: {}, uses: {} }
    }
    return scripts[name]
  }
  /** One call by a script. `write`: it was not a read. */
  const note = (name, { write = false } = {}) => {
    const r = row(String(name || ''))
    if (!r) return
    const at = now()
    r.calls += 1
    if (write) r.writes += 1
    r.last = new Date(at).toISOString()
    r.days[day(at)] = (r.days[day(at)] || 0) + 1
    const keep = day(at - KEPT_DAYS * 86_400_000)
    for (const d of Object.keys(r.days)) if (d < keep) delete r.days[d]
    dirty = true
  }
  /** What a script says its calls were for: one use of `what` (a tool of the MCP server). */
  const used = (name, what) => {
    const r = row(String(name || ''))
    const key = String(what || '')
    if (!r || !NAME.test(key)) return false
    if (!Object.hasOwn(r.uses, key) && Object.keys(r.uses).length >= MOST_USES) return false
    const u = (r.uses[key] ||= { n: 0, last: '', days: {} })
    const at = now()
    u.n += 1
    u.last = new Date(at).toISOString()
    u.days[day(at)] = (u.days[day(at)] || 0) + 1
    const keep = day(at - KEPT_DAYS * 86_400_000)
    for (const d of Object.keys(u.days)) if (d < keep) delete u.days[d]
    dirty = true
    return true
  }
  const view = () => ({ since: Object.values(scripts).map((r) => r.first).filter(Boolean).sort()[0] || '', keptDays: KEPT_DAYS, scripts })
  const flush = () => {
    if (!file || !dirty) return false
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ scripts }))
      fs.renameSync(tmp, file)
      dirty = false
      return true
    } catch { return false }   // the tally is a help, never a reason to fail
  }
  /**
   * The tally's own two paths, answered before the store is asked: the owner or a script reads it, a script adds
   * a use to its own row. A bot's pass gets neither. null for any other path.
   */
  const answer = ({ method = 'GET', url = '', caller = null, body = {} } = {}) => {
    if (!/^\/api\/script-calls\/?(\?.*)?$/.test(String(url))) return null
    const verb = String(method).toUpperCase()
    if (!caller || !['owner', 'script'].includes(caller.kind)) return { status: 403, body: { error: 'Only the owner or a crew script reads the script tally' } }
    if (verb === 'GET') return { status: 200, body: view() }
    if (verb === 'POST') {
      if (caller.kind !== 'script') return { status: 400, body: { error: 'Only a script says what its own calls were for' } }
      return used(caller.script, body?.used) ? { status: 200, body: { ok: true } } : { status: 400, body: { error: '`used` is a short name: small letters, digits, dot, dash or underscore' } }
    }
    return { status: 405, body: { error: 'The script tally is read with GET and added to with POST' } }
  }
  const timer = file && everyMs > 0 ? setInterval(flush, everyMs) : null
  timer?.unref?.()
  const stop = () => { if (timer) clearInterval(timer); flush() }
  return { note, used, view, answer, flush, stop }
}

/** How often a row was used in the last `days` days, from its per-day counts. */
export function inLastDays(days = {}, n = 7, now = Date.now()) {
  const from = day(now - (n - 1) * 86_400_000)
  return Object.entries(days || {}).reduce((sum, [d, count]) => (d >= from ? sum + (Number(count) || 0) : sum), 0)
}
