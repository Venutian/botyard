/**
 * The service's own load: how much of one processor it used, and which asks held it.
 *
 * The engine, the map's server and the phone's door are one process on one thread, so an answer that takes a
 * second holds every other answer for that second. On 11 December 2026 the service had been at three quarters
 * of a processor for ten hours and nothing in it said so: the log names only failed asks and ones slower than
 * three seconds. This keeps the last hour, by the minute:
 *
 * - the processor time the process used (`process.cpuUsage()`, read every ten seconds);
 * - per door (engine, page, phone), per shaped path and per caller: how many asks, and for how long.
 *   For the engine that is the time its answer held the thread; for the page and the phone it is the time
 *   until the answer was sent, which includes their own asks of the engine and any waiting.
 *
 * A path is kept by its shape, never by its ids: `/api/companies/:company/issues/:job/comments`. The names
 * are the ones `tools/replay-mix.mjs` fills in, so `mix()` is a mix that tool can replay against a copy.
 * Nothing is written to disk; a restart starts the hour again.
 */

const MINUTE = 60_000
const SAMPLE_MS = 10_000
/** Different asks kept per minute; the rest of that minute is counted together as "other". */
const MOST_ASKS = 300
const QUIET = Boolean(process.env.NODE_TEST_CONTEXT)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CODE = /^[A-Za-z][A-Za-z0-9]*-\d+$/
const TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/
/** A long run of letters and digits that is nobody's word: a token, a hash, a made id. */
const OPAQUE = /^(?=.*\d)[A-Za-z0-9_-]{16,}$/
/** What the id after each of these path parts is called. */
const AFTER = { companies: ':company', agents: ':bot', bots: ':bot', issues: ':job', jobs: ':job', 'heartbeat-runs': ':run', runs: ':run', chats: ':chat', 'execution-workspaces': ':workspace', projects: ':project' }
/** What the id in each of these query values is called. */
const ASKED_BY = { companyId: ':company', agentId: ':bot', assigneeAgentId: ':bot', projectId: ':project', issueId: ':job', jobId: ':job', parentId: ':job', parentIssueId: ':job', runId: ':run', chatId: ':chat' }
/** Query values that are somebody's own words: never kept. */
const WORDS = new Set(['q', 'query', 'search', 'text', 'title', 'name', 'path', 'file', 'token', 'key', 'pass', 'code', 'secret', 'nonce', 'sig'])

const isId = (part) => UUID.test(part) || OPAQUE.test(part)

/** A request's path and query by their shape: ids, codes, times and free words replaced by names. */
export function shapeOf(url) {
  const text = String(url || '/')
  const cut = text.indexOf('?')
  const parts = (cut < 0 ? text : text.slice(0, cut)).split('/')
  const shaped = parts.map((part, i) => {
    const before = parts[i - 1]
    // A connector's call ends in the run's pass.
    if (parts[i - 2] === 'mcp' && i >= 3 && part) return ':pass'
    if (isId(part) || CODE.test(part)) return (before in AFTER && AFTER[before]) || (CODE.test(part) ? ':code' : ':id')
    if (/^\d{6,}$/.test(part)) return ':id'
    return part
  })
  // A file under a folder (a preview's, the library's) is one ask whatever the file is called.
  if (shaped.length > 3 && /\.[A-Za-z0-9]{1,5}$/.test(shaped.at(-1))) shaped.splice(3, shaped.length - 3, ':file')
  const where = shaped.join('/')
  if (cut < 0) return where.slice(0, 200)
  const query = text.slice(cut + 1).split('&').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=')
    if (eq < 0) return pair.slice(0, 40)
    const key = pair.slice(0, eq)
    let value = pair.slice(eq + 1)
    try { value = decodeURIComponent(value) } catch { /* kept as sent */ }
    if (WORDS.has(key)) return `${key}=:v`
    if (isId(value) || CODE.test(value)) return `${key}=${ASKED_BY[key] || (CODE.test(value) ? ':code' : ':id')}`
    if (TIME.test(value)) return `${key}=:time`
    return /^[\w.,-]{0,40}$/.test(value) ? `${key}=${value}` : `${key}=:v`
  }).join('&')
  return `${where}?${query}`.slice(0, 200)
}

/** Who a caller of the engine is, for the meter: the service itself, the owner, a script by name, a bot, nobody. */
export function whoOf(caller) {
  if (!caller) return ''
  if (caller.inside) return 'inside'
  if (caller.kind === 'owner') return 'owner'
  if (caller.kind === 'script') return `script:${String(caller.script || '').slice(0, 60)}`
  if (caller.kind === 'probe') return 'probe'
  if (caller.kind === 'none') return 'no key'
  return caller.kind === 'wrong' ? 'wrong key' : 'bot'
}

const percent = (share) => Math.round(share * 1000) / 10

/**
 * A meter. `note()` books one answered ask, `sample()` reads the processor time used since the last reading,
 * `view()` is the last hour for the health page, `mix()` the same hour as asks to replay.
 */
export function createLoad({ now = Date.now, cpu = () => process.cpuUsage(), keepMinutes = 60, mostAsks = MOST_ASKS } = {}) {
  const minutes = new Map()
  let last = null
  let timer = null

  const minuteAt = (at) => {
    const index = Math.floor(at / MINUTE)
    let minute = minutes.get(index)
    if (!minute) {
      minutes.set(index, minute = { index, cpuMs: 0, wallMs: 0, asks: new Map() })
      for (const old of minutes.keys()) if (old <= index - keepMinutes) minutes.delete(old)
    }
    return minute
  }

  function sample() {
    const at = now()
    const used = cpu()
    const usedMs = (used.user + used.system) / 1000
    if (last && at > last.at) {
      // The time between two readings belongs to the minute most of it was in.
      const minute = minuteAt((at + last.at) / 2)
      minute.cpuMs += Math.max(0, usedMs - last.usedMs)
      minute.wallMs += at - last.at
    }
    last = { at, usedMs }
  }

  function note(door, method, url, ms, { status = 200, who = '', hold = false } = {}) {
    if (!last) sample()
    if (!timer && !QUIET) { timer = setInterval(sample, SAMPLE_MS); timer.unref?.() }
    const minute = minuteAt(now())
    const verb = String(method || 'GET').toUpperCase()
    const path = shapeOf(url)
    let key = `${door} ${verb} ${path} ${who}`
    let ask = minute.asks.get(key)
    if (!ask) {
      if (minute.asks.size >= mostAsks) { key = `${door} other`; ask = minute.asks.get(key) }
      if (!ask) minute.asks.set(key, ask = key === `${door} other` ? { door, method: '', path: 'other', who: '', n: 0, ms: 0, max: 0, failed: 0, hold: false } : { door, method: verb, path, who, n: 0, ms: 0, max: 0, failed: 0, hold })
    }
    ask.n += 1
    if (status >= 400) ask.failed += 1
    if (hold) return
    ask.ms += ms
    if (ms > ask.max) ask.max = ms
  }

  // The streams open now: one that has been open longer than the kept hour is still part of the mix.
  const open = new Map()

  /** Book a stream as it opens (the phone's live line). The function it gives is called when the stream ends. */
  function hold(door, method, url, { who = '' } = {}) {
    note(door, method, url, 0, { who, hold: true })
    const verb = String(method || 'GET').toUpperCase()
    const path = shapeOf(url)
    const key = `${door} ${verb} ${path} ${who}`
    const stream = open.get(key) || { door, method: verb, path, who, n: 0 }
    stream.n += 1
    open.set(key, stream)
    let ended = false
    return () => {
      if (ended) return
      ended = true
      if (--stream.n <= 0) open.delete(key)
    }
  }

  /** The kept minutes as one list of asks, summed over the minutes; `by` says what makes two asks the same. */
  function summed(by) {
    const out = new Map()
    for (const minute of minutes.values()) {
      for (const ask of minute.asks.values()) {
        const key = by(ask)
        const sum = out.get(key)
        if (!sum) out.set(key, { ...ask })
        else { sum.n += ask.n; sum.ms += ask.ms; sum.failed += ask.failed; sum.max = Math.max(sum.max, ask.max); sum.hold ||= ask.hold }
      }
    }
    return [...out.values()]
  }

  function view({ top = 12 } = {}) {
    sample()
    const measured = [...minutes.values()].filter((m) => m.wallMs > 0)
    const wallMs = measured.reduce((sum, m) => sum + m.wallMs, 0)
    const cpuMs = measured.reduce((sum, m) => sum + m.cpuMs, 0)
    // A minute counts as the busiest only when most of it was measured: the first seconds after a start are not one.
    const whole = measured.filter((m) => m.wallMs >= MINUTE / 2)
    const peak = whole.reduce((best, m) => (!best || m.cpuMs / m.wallMs > best.cpuMs / best.wallMs ? m : best), null)
    const latest = whole.length ? whole.reduce((a, b) => (b.index > a.index ? b : a)) : null
    const doors = {}
    for (const ask of summed((a) => `${a.door} ${a.method} ${a.path}`)) {
      const { door, method, path, n, ms, max, failed, hold } = ask
      ;(doors[door] ||= []).push({ method, path, asks: n, ms: Math.round(ms), avgMs: n && !hold ? Math.round((ms / n) * 10) / 10 : 0, maxMs: Math.round(max), failed, ...(hold ? { hold: true } : {}) })
    }
    for (const list of Object.values(doors)) { list.sort((a, b) => b.ms - a.ms || b.asks - a.asks); list.splice(top) }
    return {
      minutes: Math.round(wallMs / MINUTE),
      cpu: wallMs ? { share: percent(cpuMs / wallMs), lastMinute: latest ? percent(latest.cpuMs / latest.wallMs) : null, peak: peak ? { share: percent(peak.cpuMs / peak.wallMs), at: new Date(peak.index * MINUTE).toISOString() } : null } : null,
      engine: doors.engine || [], page: doors.page || [], phone: doors.phone || [],
    }
  }

  /** The kept hour as a mix for tools/replay-mix.mjs: what was asked from outside the service, and how often. */
  function mix() {
    sample()
    const spanMs = [...minutes.values()].reduce((sum, m) => sum + m.wallMs, 0)
    const hours = Math.max(spanMs, MINUTE) / (60 * MINUTE)
    const asks = summed((a) => `${a.door} ${a.method} ${a.path} ${a.who}`)
      // What the service asked of its own engine comes again by itself when the page's and the phone's asks are replayed.
      .filter((a) => a.who !== 'inside' && a.path !== 'other')
      .sort((a, b) => b.n - a.n)
      .map((a) => ({ door: a.door, method: a.method, path: a.path, who: a.who, ...(a.hold ? { hold: true } : { perHour: Math.round((a.n / hours) * 10) / 10 }) }))
    for (const stream of open.values()) if (!asks.some((a) => a.hold && a.door === stream.door && a.path === stream.path && a.who === stream.who)) asks.push({ door: stream.door, method: stream.method, path: stream.path, who: stream.who, hold: true })
    return { recorded: new Date(now()).toISOString(), minutes: Math.round(spanMs / MINUTE), asks }
  }

  return { note, hold, sample, view, mix, stop() { clearInterval(timer); timer = null } }
}

let current = null
/** This process's meter, made on first use; a test hands in its own. */
export const load = () => (current ||= createLoad())
export function useLoad(made) { current = made }

/** Book an HTTP answer of a door when it has been sent. A stream (the phone's live line) is booked as it opens, and counted, not timed. */
export function watch(door, req, res, { who = '' } = {}) {
  const began = performance.now()
  // The answer's type as it is sent: headers given to writeHead are not ones getHeader knows.
  let ended = null
  const writeHead = res.writeHead
  if (typeof writeHead === 'function') {
    res.writeHead = function (...args) {
      const given = args.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg))
      const type = Object.entries(given || {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1]
      if (!ended && /event-stream/.test(String(type || ''))) ended = load().hold(door, req.method, req.url, { who })
      return writeHead.apply(this, args)
    }
  }
  res.once('close', () => {
    if (ended) return ended()
    const stream = /event-stream/.test(String(res.getHeader?.('content-type') || ''))
    load().note(door, req.method, req.url, performance.now() - began, { status: res.statusCode, who, hold: stream })
  })
}

/** Who asks the map's server: its page in a browser, or a program. */
export const pageCaller = (req) => (/mozilla|electron/i.test(String(req.headers?.['user-agent'] || '')) ? 'page' : 'program')

/** The words for one ask on the health page: `GET /api/x 41 s in 230 asks`. */
export function askWords(ask) {
  const seconds = ask.ms / 1000
  return `${ask.method === 'GET' || !ask.method ? '' : `${ask.method} `}${ask.path} ${seconds >= 10 ? Math.round(seconds) : seconds.toFixed(1)} s in ${ask.asks.toLocaleString('en-US')} ${ask.asks === 1 ? 'ask' : 'asks'}`
}
