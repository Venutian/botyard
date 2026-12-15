/**
 * The sign-in for the map off this computer (server/lib/map-signin.mjs), over real HTTP: the service
 * is started the way `npm start` starts it, listening on the network, and asked from this computer's
 * own network address, which reaches it the way another device would (not over loopback).
 *
 * Pinned here: a network request with no session is refused, reads and writes alike, whatever `Host`
 * and `Origin` it sends; with a session it is served; loopback needs no sign-in; ten wrong tries lock
 * an address out; and a bot's pass still opens the connector gateway.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { COOKIE, MAX_FAILURES, callerKey, createGate, ensurePhrase, fromHere, hasPhrase, loopbackOnly, madePhrase, nextOf, setPhrase, signInPage } from '../server/lib/map-signin.mjs'
import { main as mapPass } from '../tools/map-pass.mjs'
import { mapPassHtml } from '../src/ui/map-pass-view.js'
import { ensurePage } from '../tools/ensure-page.mjs'

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'map-signin-'))
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const until = async (check, ms = 30000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise((resolve) => setTimeout(resolve, 50)) }
  return false
}

/**
 * How a request reaches the service from "another device": to one of this computer's network-card
 * addresses, so the service sees that address and not loopback. A computer with no network card
 * (some build machines) sends from 127.0.0.2 instead, which the service does not count as loopback either.
 */
// On Linux all of 127.0.0.0/8 is this computer's, so 127.0.0.2 is always there; a network card is not (a wifi
// dongle that loses its beacon drops its address in the middle of the run, the service asks afresh which names
// are its own, and the request is refused with 403). Elsewhere only a card will do.
const card = process.platform === 'linux' ? '' : Object.values(os.networkInterfaces()).flat().find((c) => c && !c.internal && c.family === 'IPv4')?.address || ''
const away = card ? { host: card } : { host: '127.0.0.1', localAddress: '127.0.0.2' }

/** One request, by hand, so the address it leaves from and every header are the test's own. */
function ask(port, { method = 'GET', path: where = '/', headers = {}, body = null, from = away } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ ...from, port, method, path: where, headers: { ...(body === null ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...headers }, agent: false }, (res) => {
      const parts = []
      res.on('data', (part) => parts.push(part))
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    req.end(body === null ? undefined : body)
  })
}
const here = { host: '127.0.0.1' }
const form = (fields) => ({ method: 'POST', path: '/signin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
const cookieOf = (res) => String(res.headers['set-cookie']?.[0] || '').split(';')[0]

async function start(homeDir, extra = {}) {
  const ports = { PORT: await freePort(), BOTYARD_ENGINE_PORT: await freePort(), BOTYARD_PHONE_PORT: await freePort(), BOTYARD_PREVIEW_PORT: await freePort() }
  const env = { PATH: process.env.PATH, HOME: homeDir, BOTYARD_HOME: path.join(homeDir, 'yard'), NODE_NO_WARNINGS: '1', BOTYARD_REFUSE_BOTS: 'off', BOTYARD_ENGINE_RUNS: 'off', BOTYARD_TIMETABLE_FILE: path.join(homeDir, 'timetable.json'), ...Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, String(v)])), ...extra }
  fs.writeFileSync(env.BOTYARD_TIMETABLE_FILE, JSON.stringify({ jobs: [] }))
  const child = spawn(process.execPath, [path.join(studio, 'server', 'studio.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { out += chunk })
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))
  let code = null
  exited.then((c) => { code = c ?? -1 })
  const listening = env.BOTYARD_HOST && !loopbackOnly(env.BOTYARD_HOST)
  await until(() => (listening ? /pass phrase, shown this once|pass phrase is the one already set/i.test(out) : out.includes('Botyard →')) || code !== null)
  return { env, port: Number(env.PORT), out: () => out, code: () => code, stop: async () => { if (code === null) child.kill('SIGTERM'); return exited } }
}

test('the pass phrase is kept as a hash, readable by the owner alone', async () => {
  const file = path.join(temp(), 'config', 'map-signin.json')
  assert.equal(hasPhrase(file), false)
  const made = await ensurePhrase({ file })
  assert.match(made, /^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/, 'four groups that can be read off a screen')
  assert.equal(await ensurePhrase({ file }), '', 'it is made once: the second ask gives nothing back')
  const kept = fs.readFileSync(file, 'utf8')
  assert.ok(!kept.includes(made), 'the pass phrase itself is not in the file')
  assert.equal(JSON.parse(kept).hash.length, 64)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  await assert.rejects(setPhrase('too short', { file }), /at least 12 characters/)
  assert.notEqual(madePhrase(), madePhrase())
})

test('who is on this computer, where a sign-in may lead, and whose tries are counted together', () => {
  const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers })
  assert.equal(fromHere(req('127.0.0.1')), true)
  assert.equal(fromHere(req('::1')), true)
  assert.equal(fromHere(req('192.168.1.20')), false)
  assert.equal(fromHere(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), false, 'a proxy on this computer hands on a request from elsewhere')
  for (const host of ['127.0.0.1', '::1', 'localhost', '', undefined]) assert.equal(loopbackOnly(host), true, String(host))
  for (const host of ['0.0.0.0', '::', '192.168.1.5']) assert.equal(loopbackOnly(host), false, host)
  assert.equal(nextOf('/work/jobs'), '/work/jobs')
  for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '', undefined, '/signin', '/a b']) assert.equal(nextOf(bad), '/', String(bad))
  assert.equal(callerKey(req('::ffff:192.168.1.20')), '192.168.1.20')
  assert.equal(callerKey(req('2001:db8:1:2:aaaa:bbbb:cccc:dddd')), callerKey(req('2001:db8:1:2::1')), 'one /64 is one caller')
  assert.notEqual(callerKey(req('2001:db8:1:2::1')), callerKey(req('2001:db8:1:3::1')))
  assert.equal(callerKey(req('fe80::1%eth0')), 'fe80:0:0:0::/64')
})

test('the sign-in page is one form with nothing of the yard in it', () => {
  const page = signInPage({ next: '/work"><script>', error: 'That is not the pass phrase.' })
  assert.match(page, /<form method="post" action="\/signin"/)
  assert.match(page, /name="viewport" content="width=device-width/)
  assert.ok(!page.includes('"><script>'), 'what the address said is never written into the page as it came')
  assert.match(page, /role="alert">That is not the pass phrase\./)
  assert.match(signInPage({ set: false }), /npm run map-pass/)
  assert.ok(!signInPage({ set: false }).includes('<form'))
})

test('the gate reads a pass phrase set from a terminal at once', async () => {
  const file = path.join(temp(), 'map-signin.json')
  const gate = createGate({ file })
  const lines = []
  assert.equal(await mapPass(['--status'], { file, out: (l) => lines.push(l) }), 0)
  assert.match(lines.pop(), /No pass phrase is set/)
  assert.equal(await mapPass([], { file, out: (l) => lines.push(l) }), 0)
  const phrase = /shown this once:\s+(\S+)/.exec(lines.join('\n'))[1]
  const server = http.createServer((req, res) => { if (!gate(req, res)) res.writeHead(200).end('in') })
  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve))
  const port = server.address().port
  try {
    const signed = await ask(port, form({ phrase }))
    assert.equal(signed.status, 303)
    const cookie = cookieOf(signed)
    assert.equal((await ask(port, { path: '/api/x', headers: { Cookie: cookie } })).status, 200)
    // A new pass phrase signs every device out.
    await mapPass([], { file, out: () => {} })
    assert.equal((await ask(port, { path: '/api/x', headers: { Cookie: cookie } })).status, 401)
    assert.equal((await ask(port, form({ phrase }))).status, 401, 'the old pass phrase no longer works')
  } finally { server.close(); server.closeAllConnections?.() }
})

test('a map that listens on the network asks other devices to sign in', { timeout: 180000 }, async (t) => {
  ensurePage(studio)
  const homeDir = temp()
  const one = await start(homeDir, { BOTYARD_HOST: '0.0.0.0' })
  t.after(() => one.stop())
  assert.equal(one.code(), null, one.out())
  const phrase = /shown this once:\s+([a-z2-9-]+)/.exec(one.out())?.[1]
  assert.ok(phrase, `the pass phrase is shown at the first start:\n${one.out()}`)
  const port = one.port
  const own = card || '127.0.0.1'
  const file = path.join(one.env.BOTYARD_HOME, 'config', 'map-signin.json')

  await t.test('it is stored hashed, for the owner alone', () => {
    assert.ok(!fs.readFileSync(file, 'utf8').includes(phrase))
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  })

  await t.test('this computer needs no sign-in: loopback is as it was', async () => {
    const page = await ask(port, { from: here, headers: { Accept: 'text/html' } })
    assert.equal(page.status, 200)
    assert.match(page.headers['content-type'], /text\/html/)
    assert.ok(!page.text.includes('Sign in to Botyard'))
    assert.equal((await ask(port, { from: here, path: '/api/health' })).json.service, 'botyard')
    assert.equal((await ask(port, { from: here, path: '/api/companies' })).status, 200, 'the engine still answers this computer')
    const write = await ask(port, { from: here, method: 'PUT', path: '/api/state', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }, body: '{"rev":0,"state":{}}' })
    assert.notEqual(write.status, 401)
    assert.notEqual(write.status, 403)
  })

  await t.test('a request over the network with no session is refused, reads and writes alike', async () => {
    const forged = { Host: `${own}:${port}`, Origin: `http://${own}:${port}` }
    for (const [method, where] of [['GET', '/api/studio'], ['GET', '/api/health'], ['GET', '/api/state'], ['GET', '/api/companies'], ['GET', '/api/studio/setup']]) {
      const res = await ask(port, { method, path: where, headers: forged })
      assert.equal(res.status, 401, `${method} ${where}`)
      assert.equal(res.json.signIn, '/signin')
    }
    for (const [method, where, body] of [['PUT', '/api/state', '{"rev":0,"state":{}}'], ['POST', '/api/studio/chat', '{"bot":"x","text":"hello"}'], ['POST', '/api/studio/connector', '{"action":"add"}'], ['POST', '/api/studio/setup', '{}'], ['POST', '/api/companies/x/issues', '{"title":"x"}'], ['DELETE', '/api/projects/x', '']]) {
      const res = await ask(port, { method, path: where, headers: { ...forged, 'Content-Type': 'application/json' }, body })
      assert.equal(res.status, 401, `${method} ${where}`)
    }
    // The headers that say "this computer" are no proof on a network: whoever is there writes them.
    assert.equal((await ask(port, { path: '/api/studio', headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}` } })).status, 401)
    assert.equal((await ask(port, { path: '/api/studio', headers: { Cookie: `${COOKIE}=${'a'.repeat(43)}` } })).status, 401, 'a made-up session is no session')
    // The page itself: a browser is sent to the sign-in, a script or an image is told no.
    const page = await ask(port, { path: '/work/jobs', headers: { Accept: 'text/html,application/xhtml+xml' } })
    assert.equal(page.status, 303)
    assert.equal(page.headers.location, '/signin?next=%2Fwork%2Fjobs')
    assert.equal((await ask(port, { path: '/icon.svg' })).status, 401)
    assert.equal((await ask(port, { path: '/assets/index.js' })).status, 401)
  })

  await t.test('the sign-in page is served, and a wrong pass phrase gives no session', async () => {
    const page = await ask(port, { path: '/signin?next=%2Fwork' })
    assert.equal(page.status, 200)
    assert.match(page.text, /<form method="post" action="\/signin"/)
    assert.match(page.text, /name="next" value="\/work"/)
    assert.match(page.headers['content-security-policy'], /default-src 'none'/)
    assert.equal(page.headers['cache-control'], 'no-store')
    const wrong = await ask(port, form({ phrase: 'not-the-pass-phrase', next: '/work' }))
    assert.equal(wrong.status, 401)
    assert.equal(wrong.headers['set-cookie'], undefined)
    assert.match(wrong.text, /That is not the pass phrase/)
    // A form on another site cannot sign this browser in.
    const cross = await ask(port, { ...form({ phrase }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example' } })
    assert.equal(cross.status, 403)
    assert.equal(cross.headers['set-cookie'], undefined)
  })

  let cookie = ''
  await t.test('the pass phrase gives a session cookie, and with it the map is served', async () => {
    const signed = await ask(port, form({ phrase, next: '/work' }))
    assert.equal(signed.status, 303)
    assert.equal(signed.headers.location, '/work')
    const set = String(signed.headers['set-cookie'][0])
    assert.match(set, new RegExp(`^${COOKIE}=[\\w-]{43};`))
    assert.match(set, /; HttpOnly/)
    assert.match(set, /; SameSite=Strict/)
    assert.match(set, /; Path=\//)
    cookie = cookieOf(signed)
    assert.ok(!fs.readFileSync(file, 'utf8').includes(cookie.split('=')[1]), 'the session is kept as its hash')

    const page = await ask(port, { headers: { Accept: 'text/html', Cookie: cookie } })
    assert.equal(page.status, 200)
    assert.ok(!page.text.includes('Sign in to Botyard'))
    const read = await ask(port, { path: '/api/health', headers: { Cookie: cookie } })
    assert.equal(read.status, 200)
    assert.equal(read.json.service, 'botyard')
    const write = await ask(port, { method: 'PUT', path: '/api/state', headers: { 'Content-Type': 'application/json', Origin: `http://${own}:${port}`, Cookie: cookie }, body: '{"rev":0,"state":{}}' })
    assert.ok(write.status < 400, `a signed-in write is answered (${write.status} ${write.text})`)
    // What was for the person at this computer stays theirs: a session does not make a device this computer.
    assert.equal((await ask(port, { path: '/api/studio/setup', headers: { Cookie: cookie } })).status, 403)
    assert.equal((await ask(port, { path: '/api/companies', headers: { Cookie: cookie } })).status, 404, 'the engine is not handed to another device raw')
    // Signed in already: the sign-in page sends the browser on.
    assert.equal((await ask(port, { path: '/signin', headers: { Cookie: cookie } })).status, 303)
  })

  await t.test('a bot\'s pass still opens the connector gateway from the network', async () => {
    // The gateway keeps its own books in the keys folder: this process writes them where the service reads them.
    process.env.BOTYARD_KEYS = path.join(one.env.BOTYARD_HOME, 'keys')
    process.env.BOTYARD_DATA = one.env.BOTYARD_HOME
    const { addConnector, setAccess, readStore } = await import('../server/lib/connectors.mjs')
    const connector = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        const msg = JSON.parse(body || '{}')
        const result = msg.method === 'initialize' ? { protocolVersion: '2025-06-18', serverInfo: { name: 'Fake' }, capabilities: {} } : msg.method === 'tools/list' ? { tools: [{ name: 'whoami', description: 'Who', annotations: { readOnlyHint: true } }] } : {}
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
      })
    })
    await new Promise((resolve) => connector.listen(0, '127.0.0.1', resolve))
    t.after(() => { connector.close(); connector.closeAllConnections?.() })
    const crew = [{ id: 'bot-lead', name: 'Lead' }]
    const made = await addConnector({ name: 'Fake', address: `http://127.0.0.1:${connector.address().port}/mcp`, owner: 'business' }, { crew })
    await setAccess(made.id, { bots: { 'bot-lead': 'read' } }, { crew, out: path.join(homeDir, 'bots') })
    const pass = readStore().passes['bot-lead']
    const call = (who, from) => ask(port, { from, method: 'POST', path: `/api/mcp/${made.id}/${who}`, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' })
    for (const from of [away, here]) {
      const list = await call(pass, from)
      assert.equal(list.status, 200, list.text)
      assert.deepEqual(list.json.result.tools.map((x) => x.name), ['whoami'])
    }
    const wrong = await call('not-the-pass', away)
    assert.equal(wrong.status, 403, 'a wrong pass is the gateway\'s to refuse, not the sign-in\'s')
    assert.equal(wrong.json.jsonrpc, '2.0')
  })

  await t.test('Settings is told how the sign-in stands, and only this computer may change it', async () => {
    const mine = await ask(port, { from: here, path: '/api/studio/map-pass' })
    assert.deepEqual([mine.status, mine.json.open, mine.json.set, mine.json.devices, mine.json.here, mine.json.signedIn], [200, true, true, 1, true, false])
    assert.ok(!JSON.stringify(mine.json).includes('hash') && !JSON.stringify(mine.json).includes('salt'))
    assert.equal((await ask(port, { path: '/api/studio/map-pass' })).status, 401)
    const theirs = await ask(port, { path: '/api/studio/map-pass', headers: { Cookie: cookie } })
    assert.deepEqual([theirs.status, theirs.json.here, theirs.json.signedIn], [200, false, true])
    const change = await ask(port, { method: 'POST', path: '/api/studio/map-pass', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: `http://${own}:${port}` }, body: '{"action":"new"}' })
    assert.equal(change.status, 403, 'a device that signed in does not set the pass phrase')
    assert.match(mapPassHtml(theirs.json), /<form method="post" action="\/signout"/)
    assert.ok(!mapPassHtml(theirs.json).includes('map-pass-new'))
    assert.match(mapPassHtml(mine.json), /One device is signed in\./)
    assert.match(mapPassHtml(mine.json), /data-act="map-pass-new"/)
    assert.match(mapPassHtml({ ...mine.json, devices: 0 }, 'abcde-fghij-klmno-pqrst'), /value="abcde-fghij-klmno-pqrst"/)
  })

  await t.test('signing out ends the session', async () => {
    const out = await ask(port, { method: 'POST', path: '/signout', headers: { Cookie: cookie } })
    assert.equal(out.status, 303)
    assert.match(String(out.headers['set-cookie'][0]), /Max-Age=0/)
    assert.equal((await ask(port, { path: '/api/health', headers: { Cookie: cookie } })).status, 401)
  })

  await t.test('ten wrong tries lock the address out, the right pass phrase included', async () => {
    // One wrong pass phrase and one wrong pass were given above: the count is by address, whatever was tried.
    let last = null
    for (let n = 0; n < MAX_FAILURES; n++) last = await ask(port, form({ phrase: `wrong-pass-phrase-${n}` }))
    assert.equal(last.status, 429)
    assert.match(last.text, /Too many wrong tries/)
    const right = await ask(port, form({ phrase }))
    assert.equal(right.status, 429, 'the right pass phrase is refused while the address waits')
    assert.equal(right.headers['set-cookie'], undefined)
    assert.equal((await ask(port, { method: 'POST', path: '/api/mcp/fake/not-the-pass', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 429, 'and so is a guess at a bot\'s pass')
    assert.match((await ask(port, { path: '/signin' })).text, /disabled/)
    // This computer is not locked out with it.
    assert.equal((await ask(port, { from: here, path: '/api/health' })).status, 200)
    assert.match(one.out(), /wrong pass phrases or passes to the map and waits 5 minutes/)
  })

  await t.test('started again, the pass phrase is not shown a second time and still works', async () => {
    await one.stop()
    const two = await start(homeDir, { BOTYARD_HOST: '0.0.0.0', PORT: String(port) })
    t.after(() => two.stop())
    assert.equal(two.code(), null, two.out())
    assert.ok(!two.out().includes(phrase), 'shown once means once')
    assert.match(two.out(), /The pass phrase is the one already set/)
    const signed = await ask(two.port, form({ phrase }))
    assert.equal(signed.status, 303)
    assert.equal((await ask(two.port, { path: '/api/health', headers: { Cookie: cookieOf(signed) } })).status, 200)
    // A new pass phrase from Settings on this computer: shown once, and every device signs in again.
    const made = await ask(two.port, { from: here, method: 'POST', path: '/api/studio/map-pass', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${two.port}` }, body: '{"action":"new"}' })
    assert.equal(made.status, 200, made.text)
    assert.match(made.json.phrase, /^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/)
    assert.notEqual(made.json.phrase, phrase)
    assert.equal(made.json.devices, 0)
    assert.equal((await ask(two.port, { path: '/api/health', headers: { Cookie: cookieOf(signed) } })).status, 401)
    assert.equal((await ask(two.port, form({ phrase }))).status, 401)
    const again = await ask(two.port, form({ phrase: made.json.phrase }))
    assert.equal(again.status, 303)
    const signed2 = cookieOf(again)
    // Wrong passes at the gateway count as wrong tries too.
    let last = null
    for (let n = 0; n <= MAX_FAILURES; n++) last = await ask(two.port, { method: 'POST', path: '/api/mcp/fake/not-the-pass', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })
    assert.equal(last.status, 429)
    assert.equal((await ask(two.port, { path: '/api/health', headers: { Cookie: signed2 } })).status, 200, 'a device already signed in is not shut out by it')
  })
})

test('a map that listens on this computer only makes no pass phrase and shows no sign-in', { timeout: 120000 }, async (t) => {
  ensurePage(studio)
  const homeDir = temp()
  const one = await start(homeDir)
  t.after(() => one.stop())
  assert.equal(one.code(), null, one.out())
  assert.ok(!/pass phrase/i.test(one.out()))
  assert.equal(fs.existsSync(path.join(one.env.BOTYARD_HOME, 'config', 'map-signin.json')), false)
  assert.equal((await ask(one.port, { from: here, path: '/api/health' })).status, 200)
  assert.equal((await ask(one.port, { from: here, path: '/signin' })).status, 200, 'on this computer /signin is a path of the page like any other')
  const state = (await ask(one.port, { from: here, path: '/api/studio/map-pass' })).json
  assert.deepEqual([state.open, state.set, state.here], [false, false, true])
  assert.match(mapPassHtml(state), /answers this computer only/)
  assert.ok(!mapPassHtml(state).includes('map-pass-new'))
})
