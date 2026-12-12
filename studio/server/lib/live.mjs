/**
 * The phone's live line: one small stream (`GET /v1/live`, server-sent events) that an Android
 * foreground service keeps open, so a decision reaches the phone in seconds without any push service.
 *
 * One reader serves every phone: while at least one is listening, the door rebuilds the summary every
 * few seconds, works out the line below, and sends it only when it changed. A comment line goes out
 * between, so Cloudflare and the tunnel never close a quiet stream. Nobody listening, nothing runs.
 *
 *   { working, waiting, jobs, pace, spend: { cents, tokens }, decisions: [{ key, kind, title, job, id, yes, no, options }],
 *     faults: [{ key, title, urgent?, detail?, plain? }], done: [{ key, id, title }] }
 *
 * `jobs` counts the jobs running now and `spend` is what the crew used today; the home-screen widget
 * shows both. `faults` (a failed run, a blocked job) and `done` (jobs finished in the last day) are
 * what ntfy pushes (lib/ntfy.mjs) besides the decisions. A fault marked `urgent` (the yard has stood still,
 * lib/standing-still.mjs) also alerts on the phone through this line; it carries its `detail`, and `plain`: what a
 * push may say of it without naming anything of the yard's.
 *
 * `kind` is `approval`, `confirm` or `choice`. A choice gets `options` (at most three, one pick) when it
 * can be answered from a notification; any other choice is opened in the app.
 */

export const LIVE_EVERY_MS = 3_000
export const PING_EVERY_MS = 45_000
export const PACE_EVERY_MS = 30_000
const MOST_OPTIONS = 3
const MOST_DECISIONS = 20
const MOST_FAULTS = 10
const MOST_DONE = 10
const MAX_TITLE = 200
const MAX_DETAIL = 400

const cut = (text, max = MAX_TITLE) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** A choice a notification can carry: one question, one pick, three options at most. */
function pickable(question) {
  const items = question.items || []
  if (items.length !== 1 || items[0].multiple) return null
  const options = (items[0].options || []).filter((o) => o?.id && o.label)
  return options.length >= 1 && options.length <= MOST_OPTIONS ? options.map((o) => ({ id: o.id, label: cut(o.label, 40) })) : null
}

/**
 * The line from a summary, its waiting questions and the pace. Pure, so it is tested alone.
 * `questions` maps a needs-you id (a job or a chat) to the questions `waitingQuestions` read for it.
 */
export function liveView({ summary, questions = new Map(), pace = '', spend = null }) {
  const needs = (summary?.needsYou || []).filter((n) => !n.archived)
  const decisions = []
  for (const n of needs) {
    if (n.read) continue
    if (n.kind === 'approval' && n.id) decisions.push({ key: `approval:${n.id}`, kind: 'approval', title: cut(n.title), id: n.id, yes: 'Approve', no: 'Reject' })
    if (n.kind !== 'question' || !n.id) continue
    const asked = questions.get(n.id)?.questions || []
    for (const q of asked) {
      const options = q.kind === 'choice' ? pickable(q) : null
      decisions.push({
        key: `ask:${q.id}`, kind: q.kind === 'confirm' ? 'confirm' : 'choice', title: cut(q.title || n.title), job: n.id, id: q.id,
        ...(q.kind === 'confirm' ? { yes: cut(q.accept || 'Yes', 30), no: cut(q.reject || 'No', 30) } : {}),
        ...(options ? { item: q.items[0].id, options } : {}),
      })
    }
    // A question the door could not read yet still buzzes; it opens in the app.
    if (!asked.length) decisions.push({ key: `question:${n.id}`, kind: 'choice', title: cut(n.title), job: n.id, id: '' })
  }
  const working = (summary?.bots || []).filter((b) => b.status === 'running').length
  // The app's one Needs-you number (src/crew.ts waitingCount): decision cards that are not archived.
  const waiting = needs.filter((n) => n.kind === 'approval' || n.kind === 'question').length
  // A fault without an id (the token guard's notice, "3 failed runs") is known by its words.
  const faults = needs.filter((n) => n.kind === 'failed' || n.kind === 'blocked')
    .map((n) => ({ key: `${n.kind}:${n.id || cut(n.title, 80)}`, title: cut(n.title), ...(n.urgent ? { urgent: true, detail: cut(n.detail, MAX_DETAIL), ...(n.plain ? { plain: cut(n.plain) } : {}) } : {}) }))
    // An urgent fault is never the one cut off the end of a long list.
    .sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent))).slice(0, MOST_FAULTS)
  const done = (summary?.report?.finished || []).filter((f) => f?.id)
    .map((f) => ({ key: `done:${f.id}`, id: f.id, title: cut(`${f.ref ? `${f.ref} ` : ''}${f.title || ''}`) })).slice(0, MOST_DONE)
  return {
    working, waiting, jobs: (summary?.running || []).length, pace: pace || '',
    spend: { cents: Math.max(0, Math.round(Number(spend?.cents) || 0)), tokens: Math.max(0, Math.round(Number(spend?.tokens) || 0)) },
    decisions: decisions.slice(0, MOST_DECISIONS), faults, done,
  }
}

/** What the question list of one needs-you card is cached by: it is read again only when the card changes. */
const signature = (n) => `${n.title}|${(n.asks || []).map((a) => a.id).join(',')}`

/**
 * The shared reader. `summary()` builds a fresh summary, `questionsOf(id)` reads one card's questions,
 * `pace()` reads the pace level. `send(json)` is called on every listener when the line changes.
 */
export function liveHub({ summary, questionsOf, pace, spend = async () => null, every = LIVE_EVERY_MS, paceEvery = PACE_EVERY_MS, now = () => Date.now() }) {
  const listeners = new Set()
  const asked = new Map()
  const paced = { at: -Infinity, level: '' }
  const spent = { at: -Infinity, value: null }
  let last = ''
  let timer = null
  let running = false

  const readPace = async () => {
    if (now() - paced.at < paceEvery) return paced.level
    paced.at = now()
    paced.level = await Promise.resolve().then(pace).catch(() => paced.level)
    return paced.level
  }

  // Today's spend changes slowly and costs the engine a call: read as often as the pace.
  const readSpend = async () => {
    if (now() - spent.at < paceEvery) return spent.value
    spent.at = now()
    spent.value = await Promise.resolve().then(spend).catch(() => spent.value)
    return spent.value
  }

  const readQuestions = async (needs) => {
    const open = needs.filter((n) => n.kind === 'question' && n.id && !n.archived && !n.read)
    for (const id of asked.keys()) if (!open.some((n) => n.id === id)) asked.delete(id)
    await Promise.all(open.map(async (n) => {
      const sig = signature(n)
      if (asked.get(n.id)?.sig === sig) return
      const got = await Promise.resolve().then(() => questionsOf(n.id)).catch(() => null)
      if (got) asked.set(n.id, { sig, questions: got.questions || [] })
    }))
    return new Map([...asked].map(([id, v]) => [id, v]))
  }

  /** One round: read, and tell everyone when the line changed. */
  const tick = async () => {
    const s = await summary()
    const line = JSON.stringify(liveView({ summary: s, questions: await readQuestions(s?.needsYou || []), pace: await readPace(), spend: await readSpend() }))
    if (line === last) return
    last = line
    for (const send of listeners) send(line)
  }

  const loop = async () => {
    if (running || !listeners.size) return
    running = true
    try { await tick() } catch { /* the engine is down: keep the last line, try again */ }
    running = false
    if (listeners.size) timer = setTimeout(loop, every)
  }

  return {
    /** Adds a listener; it gets the current line at once. Returns the way to leave. */
    join(send) {
      listeners.add(send)
      if (last) send(last)
      if (!timer && !running) loop()
      return () => {
        listeners.delete(send)
        if (!listeners.size && timer) { clearTimeout(timer); timer = null }
      }
    },
    tick,
    get listening() { return listeners.size },
  }
}

/** Answers `GET /v1/live` as a stream of events on `hub`. */
export function serveLive(req, res, hub, { ping = PING_EVERY_MS } = {}) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform: Cloudflare must not compress, or it would hold the events back.
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  })
  res.write('retry: 3000\n\n')
  const leave = hub.join((line) => res.write(`data: ${line}\n\n`))
  const beat = setInterval(() => res.write(': ping\n\n'), ping)
  beat.unref?.()
  const stop = () => { clearInterval(beat); leave() }
  req.on('close', stop)
  res.on('error', stop)
}
