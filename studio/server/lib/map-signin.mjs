/**
 * The sign-in for the map off this computer.
 *
 * On this computer the map needs no sign-in: a request that came over loopback, with no header a
 * proxy or tunnel adds, goes on as it always did. Every other request reached the map over the
 * network, which only happens when the service was started to listen there (`BOTYARD_HOST`), and
 * `Host` and `Origin` are no proof of anything then: whoever is on that network writes them as they
 * like. So such a request needs a session, and a session is given for the owner's pass phrase:
 *
 *   the pass phrase   the owner's own, or one made and shown once at the first start on the network.
 *                     Kept only as a salted scrypt hash, in `config/map-signin.json` (0600).
 *   a session         a random token in a cookie (HttpOnly, SameSite=Strict), kept here as its hash,
 *                     good for thirty days. A new pass phrase ends every session.
 *   wrong tries       ten from one address inside five minutes and that address waits, as at the
 *                     phone's door. An IPv6 address counts by its /64, so one device is one caller.
 *
 * One path is let through without a session: the connector gateway (`/api/mcp/<connector>/<pass>`).
 * A bot is not a person with a browser; its pass is its proof, and a pass the gateway refuses counts
 * as a wrong try.
 *
 * `createGate()` gives `(req, res) => boolean`: true when the request was answered here (refused, or
 * the sign-in page), false when it may go on.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './home.mjs'
import { LOOPBACK, PASSED_ON } from './local-call.mjs'

export const COOKIE = 'botyard_map'
export const MIN_PHRASE = 12
export const MAX_FAILURES = 10
export const FAILURE_WINDOW_MS = 5 * 60 * 1000
const SESSION_MS = 30 * 24 * 3600 * 1000
const MAX_SESSIONS = 50
const MAX_BODY = 4096
/** How many checks may wait their turn: each one costs real work, so they go one at a time. */
const MAX_WAITING = 20
const SCRYPT = { N: 16384, r: 8, p: 1 }
const GATEWAY = /^\/api\/mcp\/[a-z0-9-]+\/[\w-]+$/

export const signInFile = (env = process.env) => path.join(configDir(env), 'map-signin.json')

/** Does the service listen only on this computer? Then nobody else can reach it and no pass phrase is needed. */
export const loopbackOnly = (host) => ['127.0.0.1', '::1', 'localhost'].includes(String(host || '127.0.0.1').toLowerCase())

/** Did this request start on this computer: loopback, and not handed on by a proxy or a tunnel. */
export const fromHere = (req) => LOOPBACK.has(req.socket?.remoteAddress) && !PASSED_ON.some((name) => req.headers[name] !== undefined)

const sha = (value) => createHash('sha256').update(String(value)).digest('hex')
const hashOf = (phrase, salt) => new Promise((resolve, reject) => {
  scrypt(String(phrase).normalize('NFKC'), Buffer.from(salt, 'hex'), 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)))
})

function read(file) {
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
    return kept && typeof kept === 'object' && typeof kept.hash === 'string' && typeof kept.salt === 'string' ? { ...kept, sessions: Array.isArray(kept.sessions) ? kept.sessions : [] } : null
  } catch { return null }
}

function write(file, kept) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(kept)}\n`, { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600)
}

/** Is a pass phrase set? */
export const hasPhrase = (file = signInFile()) => Boolean(read(file))

/** Set the pass phrase. Every session given for the old one ends. */
export async function setPhrase(phrase, { file = signInFile(), now = Date.now() } = {}) {
  const given = typeof phrase === 'string' ? phrase.trim() : ''
  if (given.length < MIN_PHRASE) throw Object.assign(new Error(`A pass phrase is at least ${MIN_PHRASE} characters`), { status: 400 })
  if (given.length > 200) throw Object.assign(new Error('A pass phrase is at most 200 characters'), { status: 400 })
  const salt = randomBytes(16).toString('hex')
  write(file, { v: 1, salt, hash: (await hashOf(given, salt)).toString('hex'), setAt: new Date(now).toISOString(), sessions: [] })
}

/** A pass phrase nobody could guess, in groups that can be read off a screen and typed on a phone. */
export function madePhrase() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = randomBytes(40)
  let out = ''
  // Bytes past the last whole run of the alphabet are skipped, so every letter is as likely as the next.
  for (const b of bytes) { if (b < 248 && out.length < 20) out += letters[b % 31] }
  return out.length === 20 ? out.match(/.{5}/g).join('-') : madePhrase()
}

/** Make a pass phrase when none is set, and give it back this once; '' when one was already there. */
export async function ensurePhrase({ file = signInFile(), now = Date.now() } = {}) {
  if (read(file)) return ''
  const phrase = madePhrase()
  await setPhrase(phrase, { file, now })
  return phrase
}

/** What the owner's Settings says of the sign-in: whether a pass phrase is set, since when, and how many devices hold a session. Never the hash. */
export function signInState(file = signInFile(), now = Date.now()) {
  const kept = read(file)
  return { set: Boolean(kept), since: kept?.setAt || null, devices: kept ? kept.sessions.filter((one) => one.until > now).length : 0 }
}

/** The address wrong tries are counted against. */
export function callerKey(req) {
  const address = String(req.socket?.remoteAddress || '').toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '')
  if (!address.includes(':')) return address
  // One device holds a whole /64 and can pick a new address in it at will.
  const [head, tail = ''] = address.split('%')[0].split('::')
  const front = head ? head.split(':') : []
  const back = tail ? tail.split(':') : []
  const groups = address.includes('::') ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back] : front
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

const cookieOf = (req) => {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim()
  }
  return ''
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** Where to go after signing in: a path of this site, never an address elsewhere. */
export function nextOf(value) {
  const asked = typeof value === 'string' ? value : ''
  return /^\/(?![/\\])[^\s\\\u0000-\u001f]*$/.test(asked) && !asked.startsWith('/signin') && asked.length <= 500 ? asked : '/'
}

const PAGE_HEAD = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
}

/** The sign-in page: one field and one button, at any width, in the yard's own colours. */
export function signInPage({ next = '/', error = '', set = true, locked = false } = {}) {
  const body = !set
    ? `<p class="say warn">No pass phrase is set yet. On the computer Botyard runs on, open a terminal in the <code>studio</code> folder and run <code>npm run map-pass</code>, then load this page again.</p>`
    : `<form method="post" action="/signin" autocomplete="off">
      <input type="hidden" name="next" value="${esc(next)}">
      <label for="phrase">Pass phrase</label>
      <input id="phrase" name="phrase" type="password" required minlength="1" maxlength="200" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" ${locked ? 'disabled' : 'autofocus'}>
      ${error ? `<p class="say bad" role="alert">${esc(error)}</p>` : ''}
      <button type="submit" ${locked ? 'disabled' : ''}>Sign in</button>
    </form>
    <p class="say">The pass phrase was shown when Botyard was first started on the network. To set a new one, run <code>npm run map-pass</code> in the <code>studio</code> folder on that computer.</p>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Sign in to Botyard</title>
<style>
:root { --bg: #e9ecf0; --surface: #f6f7f9; --raise: #ffffff; --line: #dde2e8; --field: #848e9b; --text: #161b22; --muted: #4c5765; --accent: #1f5bd8; --go: #ffc61a; --go-hover: #ffd247; --go-ink: #1c1600; --red: #b8261b; --red-soft: #fbe1de; --yours: #fff6d6; --yours-line: #e9b70c; --yours-ink: #4a3600; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1015; --surface: #14181e; --raise: #1b2028; --line: #252b35; --field: #6f7a89; --text: #e8ecf1; --muted: #a6b0bd; --accent: #8ab4ff; --red: #ff7c6f; --red-soft: #3b1714; --yours: #2b2409; --yours-line: #d4a70b; --yours-ink: #ffe9a3; } }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { min-height: 100dvh; display: grid; place-items: center; padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); background: var(--bg); color: var(--text); font: 16px/1.5 'IBM Plex Sans', ui-sans-serif, system-ui, 'Segoe UI', sans-serif; }
main { width: 100%; max-width: 400px; padding: 24px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); }
.mark { display: flex; align-items: center; gap: 12px; margin: 0 0 4px; }
.mark svg { width: 40px; height: 40px; flex: none; }
h1 { margin: 0; font: 600 24px/1.2 'Barlow Semi Condensed', ui-sans-serif, system-ui, sans-serif; letter-spacing: 0.005em; }
.sub { margin: 8px 0 20px; color: var(--muted); font-size: 14px; }
label { display: block; margin: 0 0 6px; font-size: 14px; font-weight: 600; }
input[type=password] { display: block; width: 100%; height: 44px; padding: 0 12px; border: 1px solid var(--field); border-radius: 7px; background: var(--raise); color: var(--text); font: inherit; }
input[type=password]:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button { display: block; width: 100%; height: 44px; margin: 16px 0 0; border: 0; border-radius: 7px; background: var(--go); color: var(--go-ink); font: inherit; font-weight: 600; line-height: 1; cursor: pointer; }
button:hover { background: var(--go-hover); }
button:disabled, input:disabled { opacity: 0.5; cursor: not-allowed; }
.say { margin: 16px 0 0; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.say.bad { margin: 10px 0 0; padding: 8px 10px; border-radius: 7px; background: var(--red-soft); color: var(--red); font-size: 14px; }
.say.warn { padding: 10px 12px; border: 1px solid var(--yours-line); border-radius: 7px; background: var(--yours); color: var(--yours-ink); font-size: 14px; }
code { font: 0.92em 'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace; }
</style>
</head>
<body>
<main>
  <div class="mark"><svg viewBox="0 0 64 64" aria-hidden="true"><rect x="1" y="1" width="62" height="62" rx="12" fill="#1d1e22"/><path d="M32 12 48.45 21.5v19L32 50 15.55 40.5v-19Z" fill="#e0aa18"/><path d="M32 15.8 45.16 23.4v15.2L32 46.2 18.84 38.6V23.4Z" fill="#ffc61a"/><circle cx="32" cy="31" r="7.2" fill="#cc9200"/><circle cx="32" cy="31" r="6.4" fill="#101114"/></svg><h1>Sign in to Botyard</h1></div>
  <p class="sub">This yard runs on another computer. Its owner's pass phrase opens it on this device.</p>
  ${body}
</main>
</body>
</html>
`
}

/**
 * The gate in front of the map. `file` is where the hash and the sessions are kept; it is read again
 * whenever it changes, so a pass phrase set from a terminal counts at once.
 */
export function createGate({ file = signInFile(), now = Date.now, log = () => {} } = {}) {
  const failures = new Map()
  let kept = null
  let stamp = -1
  let waiting = 0
  let turn = Promise.resolve()

  const state = () => {
    let at = 0
    try { at = fs.statSync(file).mtimeMs } catch { kept = null; stamp = -1; return null }
    if (at !== stamp) { kept = read(file); stamp = at }
    return kept
  }
  const save = (next) => { write(file, next); kept = next; try { stamp = fs.statSync(file).mtimeMs } catch { stamp = -1 } }

  const lockedOut = (key) => {
    const entry = failures.get(key)
    if (!entry) return false
    if (now() - entry.since > FAILURE_WINDOW_MS) { failures.delete(key); return false }
    return entry.count >= MAX_FAILURES
  }
  const failed = (key) => {
    const entry = failures.get(key) || { count: 0, since: now() }
    entry.count += 1
    failures.set(key, entry)
    if (entry.count === MAX_FAILURES) log(`[botyard] ${key} gave ${MAX_FAILURES} wrong pass phrases or passes to the map and waits ${FAILURE_WINDOW_MS / 60000} minutes`)
    // A table of every address that ever tried would grow for ever: the run-out ones go.
    if (failures.size > 5000) for (const [k, e] of failures) if (now() - e.since > FAILURE_WINDOW_MS) failures.delete(k)
  }

  const signedIn = (req) => {
    const token = cookieOf(req)
    const s = token && state()
    if (!s) return false
    const id = sha(token)
    return s.sessions.some((one) => one.id === id && one.until > now())
  }

  /** One scrypt at a time: a flood of tries costs the caller its wait, not this computer its processor. */
  const matches = (phrase, s) => {
    if (waiting >= MAX_WAITING) return Promise.reject(Object.assign(new Error('busy'), { status: 503 }))
    waiting += 1
    const mine = turn.then(async () => {
      const given = await hashOf(String(phrase).trim(), s.salt)
      const want = Buffer.from(s.hash, 'hex')
      return given.length === want.length && timingSafeEqual(given, want)
    })
    turn = mine.then(() => {}, () => {}).finally(() => { waiting -= 1 })
    return mine
  }

  const sendPage = (res, status, options, head = {}) => {
    const html = signInPage(options)
    res.writeHead(status, { ...PAGE_HEAD, 'Content-Length': Buffer.byteLength(html), ...head })
    res.end(html)
  }
  const sendJson = (res, status, body, head = {}) => {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', ...head })
    res.end(text)
  }
  const cookie = (req, value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${req.socket?.encrypted ? '; Secure' : ''}`

  const readBody = (req) => new Promise((resolve, reject) => {
    const parts = []
    let size = 0
    req.on('data', (part) => {
      size += part.length
      if (size > MAX_BODY) { req.destroy(); reject(Object.assign(new Error('too much'), { status: 413 })) } else parts.push(part)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })

  async function signIn(req, res, key) {
    const wantsJson = String(req.headers['content-type'] || '').startsWith('application/json')
    const refuse = (status, error, more = {}) => (wantsJson ? sendJson(res, status, { error }) : sendPage(res, status, { error, ...more }))
    // A form on another site may not sign this browser in: the browser says where a post came from.
    const origin = req.headers.origin
    if (origin !== undefined) {
      let from = ''
      try { from = new URL(origin).host } catch { /* not an address */ }
      if (!from || from !== String(req.headers.host || '').toLowerCase()) return refuse(403, 'Sign in from Botyard\'s own page.')
    }
    if (lockedOut(key)) return refuse(429, `Too many wrong tries. Wait ${FAILURE_WINDOW_MS / 60000} minutes, then try again.`, { locked: true })
    const s = state()
    if (!s) return wantsJson ? sendJson(res, 409, { error: 'No pass phrase is set. Run `npm run map-pass` in the studio folder on the computer Botyard runs on.' }) : sendPage(res, 409, { set: false })
    let fields = {}
    try {
      const raw = await readBody(req)
      fields = wantsJson ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw))
    } catch (err) { return refuse(err.status || 400, 'That could not be read. Try again.') }
    const next = nextOf(fields.next)
    const phrase = typeof fields.phrase === 'string' ? fields.phrase : ''
    let ok = false
    try { ok = Boolean(phrase.trim()) && await matches(phrase, s) } catch { return refuse(503, 'Botyard is busy checking other sign-ins. Try again in a moment.', { next }) }
    if (!ok) {
      failed(key)
      if (lockedOut(key)) return refuse(429, `Too many wrong tries. Wait ${FAILURE_WINDOW_MS / 60000} minutes, then try again.`, { locked: true, next })
      return refuse(401, `That is not the pass phrase. After ${MAX_FAILURES} wrong tries this device waits ${FAILURE_WINDOW_MS / 60000} minutes.`, { next })
    }
    failures.delete(key)
    const token = randomBytes(32).toString('base64url')
    // The file is read again here: the pass phrase may have been changed while this one was being checked.
    const fresh = state()
    if (!fresh || fresh.hash !== s.hash) return refuse(401, 'The pass phrase was changed just now. Sign in with the new one.', { next })
    const live = fresh.sessions.filter((one) => one.until > now()).slice(-(MAX_SESSIONS - 1))
    save({ ...fresh, sessions: [...live, { id: sha(token), until: now() + SESSION_MS, from: key, at: new Date(now()).toISOString() }] })
    log(`[botyard] ${key} signed in to the map`)
    const head = { 'Set-Cookie': cookie(req, token, Math.floor(SESSION_MS / 1000)) }
    if (wantsJson) return sendJson(res, 200, { ok: true, next }, head)
    res.writeHead(303, { Location: next, 'Cache-Control': 'no-store', 'Content-Length': 0, ...head })
    return res.end()
  }

  function signOut(req, res) {
    const token = cookieOf(req)
    const s = token && state()
    if (s) { const id = sha(token); if (s.sessions.some((one) => one.id === id)) save({ ...s, sessions: s.sessions.filter((one) => one.id !== id) }) }
    res.writeHead(303, { Location: '/signin', 'Cache-Control': 'no-store', 'Content-Length': 0, 'Set-Cookie': cookie(req, '', 0) })
    res.end()
  }

  return function gate(req, res) {
    if (fromHere(req)) return false
    let pathname = '/'
    let query = new URLSearchParams()
    try { const at = new URL(req.url, 'http://x'); pathname = at.pathname; query = at.searchParams } catch { /* an address that cannot be read is refused below */ }
    const key = callerKey(req)

    if (pathname === '/signin') {
      if (req.method === 'POST') { signIn(req, res, key).catch(() => { if (!res.headersSent) sendPage(res, 500, { error: 'Something went wrong here. Try again.' }); else res.destroy() }); return true }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, POST', 'Content-Length': 0 }).end(); return true }
      const next = nextOf(query.get('next'))
      if (signedIn(req)) { res.writeHead(303, { Location: next, 'Cache-Control': 'no-store', 'Content-Length': 0 }).end(); return true }
      const locked = lockedOut(key)
      sendPage(res, 200, { next, set: Boolean(state()), locked, error: locked ? `Too many wrong tries. Wait ${FAILURE_WINDOW_MS / 60000} minutes, then try again.` : '' })
      return true
    }
    if (pathname === '/signout') {
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST', 'Content-Length': 0 }).end(); return true }
      signOut(req, res)
      return true
    }
    if (signedIn(req)) { req.signedInToMap = true; return false }

    // A bot's call to a connector: its pass is its proof. A refused pass counts as a wrong try.
    if (GATEWAY.test(pathname)) {
      if (lockedOut(key)) { sendJson(res, 429, { error: 'Too many refused passes. Try again later' }); return true }
      res.once('finish', () => { if (res.statusCode === 403) failed(key) })
      return false
    }

    if (pathname.startsWith('/api/')) { sendJson(res, 401, { error: 'Sign in to Botyard first', signIn: '/signin' }); return true }
    const wantsPage = (req.method === 'GET' || req.method === 'HEAD') && String(req.headers.accept || '').includes('text/html')
    if (wantsPage) { res.writeHead(303, { Location: `/signin${pathname === '/' ? '' : `?next=${encodeURIComponent(pathname)}`}`, 'Cache-Control': 'no-store', 'Content-Length': 0 }).end(); return true }
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Sign in to Botyard first')
    return true
  }
}
