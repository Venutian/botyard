/**
 * Pushes to the owner's phone through ntfy (https://ntfy.sh): the free public server, or one the owner
 * runs. A card that waits, a job that finished and a fault each go out as one push. A card's push
 * carries its answers as buttons.
 *
 * A button carries no secret. It is a link to the Botyard app on the phone
 * (`botyard-answer://card?key=approval:ap1&verb=yes`), and the app does the answering. It asks for the
 * fingerprint, reads the card again from the door with its own device key, and sends the answer
 * through the same door the card screens use. Someone who reads the topic learns that a card waits,
 * and nothing that lets them answer it.
 *
 * On the public server anyone who knows a topic's name can read it, so the topic is long and random.
 * Card and job titles stay out of the push unless `details` is on. That is the default on a server of
 * the owner's own and off on ntfy.sh.
 *
 * The settings live in config/ntfy.json (mode 600). An access token for a locked server is kept there
 * and never sent back to a page or the phone.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './home.mjs'

export const PUBLIC_SERVER = 'https://ntfy.sh'
/** Pushes in one round at most; the rest are said as one. A burst never floods the phone. */
export const MOST_AT_ONCE = 4
const MAX_TITLE = 120
const SERVER = /^https?:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?(\/[\w.-]+)*$/i
const TOPIC = /^[A-Za-z0-9_-]{12,64}$/
/** A topic on the public server is anyone's to read who knows its name: it has to be hard to guess. */
const PUBLIC_TOPIC = /^[A-Za-z0-9_-]{24,64}$/
const TOKEN = /^[\w.-]{1,200}$/
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

export const ntfyFile = (env = process.env) => env.BOTYARD_NTFY_FILE || path.join(configDir(env), 'ntfy.json')

/** A topic nobody guesses: 32 letters and digits, 160 bits. */
export function newTopic() {
  const bytes = randomBytes(32)
  return `botyard-${[...bytes].map((b) => ALPHABET[b & 31]).join('')}`
}

const isPublic = (server) => /^https:\/\/ntfy\.sh$/i.test(server)
const cleanServer = (s) => String(s || '').trim().replace(/\/+$/, '')

const DEFAULTS = { on: false, server: PUBLIC_SERVER, topic: '', token: '', details: false, send: { cards: true, done: true, faults: true } }

/** The settings as saved, with anything malformed set back to its default. */
export function readNtfy(file) {
  let saved = {}
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { /* none yet */ }
  const server = SERVER.test(cleanServer(saved.server)) ? cleanServer(saved.server) : PUBLIC_SERVER
  const topic = (isPublic(server) ? PUBLIC_TOPIC : TOPIC).test(saved.topic || '') ? saved.topic : ''
  const send = { ...DEFAULTS.send }
  for (const k of Object.keys(send)) if (typeof saved.send?.[k] === 'boolean') send[k] = saved.send[k]
  return {
    on: saved.on === true && Boolean(topic),
    server,
    topic,
    token: TOKEN.test(saved.token || '') ? saved.token : '',
    details: typeof saved.details === 'boolean' ? saved.details : !isPublic(server),
    send,
  }
}

/** The link the ntfy app subscribes with: `ntfy://ntfy.sh/<topic>`. The ntfy app opens it from a QR code. */
export function subscribeLinks({ server, topic }) {
  if (!topic) return null
  const u = new URL(server)
  // The ntfy app takes `ntfy://host/topic`; a server that is not HTTPS adds `?secure=false`.
  const secure = u.protocol === 'https:'
  return { app: `ntfy://${u.host}${u.pathname.replace(/\/$/, '')}/${topic}${secure ? '' : '?secure=false'}`, web: `${server}/${topic}` }
}

/** What a page or the phone is shown: everything but the token, which is only said to be there. */
export function ntfyView(file) {
  const s = readNtfy(file)
  const { token, ...rest } = s
  return { ...rest, hasToken: Boolean(token), public: isPublic(s.server), subscribe: subscribeLinks(s) }
}

/**
 * Saves a change: `{ on, server, topic: 'new' | string, token, details, send }`, each part optional. A
 * new server or `topic: 'new'` gets a fresh topic. `token: ''` takes the token away. Throws in plain
 * words on a server or topic that cannot be used.
 */
export function writeNtfy(file, change = {}) {
  const was = readNtfy(file)
  const next = { ...was, send: { ...was.send } }
  if (change.server !== undefined) {
    const server = cleanServer(change.server) || PUBLIC_SERVER
    if (!SERVER.test(server) || server.includes('@')) throw new Error('The ntfy server must be an address like https://ntfy.sh or http://192.168.1.5:8080, with no name or password in it')
    if (server !== was.server) {
      next.server = server
      next.topic = ''
      if (change.details === undefined) next.details = !isPublic(server)
    }
  }
  if (change.topic === 'new') next.topic = newTopic()
  else if (typeof change.topic === 'string' && change.topic) {
    if (!(isPublic(next.server) ? PUBLIC_TOPIC : TOPIC).test(change.topic)) {
      throw new Error(isPublic(next.server)
        ? 'On ntfy.sh anyone who knows the topic can read it: use at least 24 letters, digits, - or _, or make a new one'
        : 'A topic is 12 to 64 letters, digits, - or _')
    }
    next.topic = change.topic
  }
  if (typeof change.token === 'string') {
    const token = change.token.trim()
    if (token && !TOKEN.test(token)) throw new Error('That access token has characters a token does not have')
    next.token = token
  }
  if (typeof change.details === 'boolean') next.details = change.details
  if (change.send && typeof change.send === 'object') for (const k of Object.keys(next.send)) if (typeof change.send[k] === 'boolean') next.send[k] = change.send[k]
  if (typeof change.on === 'boolean') next.on = change.on
  // Switching on with no topic yet makes one, so the owner never has to think of a name.
  if (next.on && !next.topic) next.topic = newTopic()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
  return ntfyView(file)
}

const cut = (text, max = MAX_TITLE) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The link a card's button opens in the Botyard app. It names the card and the answer, and holds nothing secret. */
export const answerLink = (key, verb, option = '') =>
  `botyard-answer://card?key=${encodeURIComponent(key)}&verb=${verb}${option ? `&option=${encodeURIComponent(option)}` : ''}`

/** Where a tap on a push opens the app (App.tsx reads `botyard://open/<place>`). */
export const openLink = (place) => `botyard://open/${place}`

/**
 * What changed between two live lines (lib/live.mjs), as pushes to send. `before` null means this is
 * the first line: it only learns what is already there, so turning pushes on sets off no burst.
 */
export function newsOf(before, line, send = DEFAULTS.send) {
  if (!before || !line) return []
  const had = (list) => new Set((list || []).map((x) => x.key))
  const out = []
  if (send.cards) { const seen = had(before.decisions); out.push(...(line.decisions || []).filter((d) => !seen.has(d.key)).map((d) => ({ type: 'card', ...d }))) }
  if (send.faults) { const seen = had(before.faults); out.push(...(line.faults || []).filter((f) => !seen.has(f.key)).map((f) => ({ type: 'fault', ...f }))) }
  if (send.done) { const seen = had(before.done); out.push(...(line.done || []).filter((d) => !seen.has(d.key)).map((d) => ({ type: 'done', ...d }))) }
  return out
}

/**
 * One push as ntfy's JSON publish takes it (https://docs.ntfy.sh/publish/#publish-as-json). Titles go
 * in only with `details`. A card gets its answers as buttons, three at most, as ntfy allows.
 */
export function pushOf(item, { topic, details }) {
  const said = (text, plain) => (details && text ? cut(text) : plain)
  if (item.type === 'card') {
    const base = { topic, title: item.kind === 'approval' ? 'Needs your approval' : 'Decision for you', priority: 4, tags: ['bell'], click: openLink('tray') }
    const message = said(item.title, 'A card waits on you in Botyard.')
    const actions = []
    if (item.kind === 'approval' || item.kind === 'confirm') {
      actions.push({ action: 'view', label: cut(item.yes || 'Yes', 30), url: answerLink(item.key, 'yes'), clear: true })
      actions.push({ action: 'view', label: cut(item.no || 'No', 30), url: answerLink(item.key, 'no'), clear: true })
      actions.push({ action: 'view', label: 'Open', url: openLink('tray') })
    } else if (item.options?.length && details) {
      // An option's words say what the card is about, so they go out only with the details.
      for (const o of item.options.slice(0, 3)) actions.push({ action: 'view', label: cut(o.label, 30), url: answerLink(item.key, 'pick', o.id), clear: true })
    } else {
      actions.push({ action: 'view', label: 'Open', url: openLink('tray') })
    }
    return { ...base, message, actions }
  }
  if (item.type === 'fault') {
    return { topic, title: 'Something needs fixing', message: said(item.title, item.plain ? cut(item.plain) : 'A run failed or a job is stuck.'), priority: item.urgent ? 5 : 4, tags: ['warning'], click: openLink('home') }
  }
  return { topic, title: 'Job finished', message: said(item.title, 'A job is done.'), priority: 2, tags: ['white_check_mark'], click: openLink('jobs') }
}

/** Several pushes at once: the first few as they are, the rest as one line that counts them. */
export function pushesOf(items, settings) {
  const shown = items.slice(0, MOST_AT_ONCE).map((item) => pushOf(item, settings))
  const rest = items.length - shown.length
  if (rest > 0) shown.push({ topic: settings.topic, title: 'More in Botyard', message: `${rest} more thing${rest === 1 ? '' : 's'} came in. Open Botyard to see them.`, priority: 3, click: openLink('home') })
  return shown
}

/**
 * Sends one push. The access token, when there is one, goes as a header to the owner's own server,
 * never in the address. Throws in plain words when the server says no.
 */
export async function publish(settings, body, { fetcher = fetch, timeoutMs = 10_000 } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (settings.token) headers.Authorization = `Bearer ${settings.token}`
  const res = await fetcher(`${settings.server}/`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let why = ''
    try { why = JSON.parse(text).error || '' } catch { why = text.slice(0, 120) }
    throw new Error(res.status === 401 || res.status === 403
      ? 'The ntfy server did not let Botyard post to that topic. Check the access token'
      : `The ntfy server answered ${res.status}${why ? `: ${why}` : ''}`)
  }
  return true
}

/** A push that shows the owner it works, with a button that opens the app. */
export const testPush = (settings) => ({
  topic: settings.topic, title: 'Botyard', message: 'Pushes from Botyard reach this phone.', tags: ['wave'], click: openLink('home'),
  actions: [{ action: 'view', label: 'Open Botyard', url: openLink('home') }],
})

/**
 * Keeps pushes going while they are on. It listens to the door's live line (lib/live.mjs) like a phone
 * does, so one reader serves both. It reads its settings again every `checkEvery`, so a change on the PC
 * or the phone takes hold without a restart. `join(send)` is the live hub's join.
 */
export function ntfyWatch({ file, join, fetcher = fetch, checkEvery = 30_000, log = () => {} }) {
  let leave = null
  let last = null
  let settings = readNtfy(file)
  let sending = Promise.resolve()

  const onLine = (text) => {
    let line
    try { line = JSON.parse(text) } catch { return }
    const items = newsOf(last, line, settings.send)
    last = line
    if (!items.length || !settings.on) return
    const pushes = pushesOf(items, settings)
    sending = sending.then(async () => {
      for (const p of pushes) await publish(settings, p, { fetcher }).catch((err) => log(`[botyard] ntfy: ${err.message}`))
    })
  }

  const check = () => {
    settings = readNtfy(file)
    if (settings.on && !leave) {
      last = null
      leave = join(onLine)
    } else if (!settings.on && leave) {
      leave()
      leave = null
    }
  }
  check()
  const timer = setInterval(check, checkEvery)
  timer.unref?.()
  return {
    check,
    get on() { return Boolean(leave) },
    flushed: () => sending,
    stop() { clearInterval(timer); leave?.(); leave = null },
  }
}
