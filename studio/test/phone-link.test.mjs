/**
 * The phone link, end to end against a door in this process: pairing codes that work once, requests
 * signed instead of carrying the key, and the versions each side tells the other.
 *
 * The phone's side here is the app's own code (src/sign.ts, src/door.ts, src/pairLink.ts), so the app
 * and the door cannot drift apart without these tests failing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { phoneHandler } from '../server/phone.mjs'
import { pairPhone } from '../server/lib/pairing.mjs'
import { CODE_MINUTES, codesFile, makeCode, redeemCode } from '../server/lib/pair-codes.mjs'
import { readDevices, revokeDevice } from '../server/lib/devices.mjs'
import { FEATURES, MIN_APP, UNNAMED_APP, appTooOld, older } from '../server/lib/app-versions.mjs'
import { SIGN_WINDOW_MS, nonceStore, signedText } from '../server/lib/signed.mjs'
import * as sign from '../../src/sign.ts'
import { APP_HEADER, APP_VERSION, doorHeaders, doorPath, pairAnswer, pairAsk, refusalOf, signs } from '../../src/door.ts'
import { parsePairLink } from '../../src/pairLink.ts'

const TOKEN = 'a'.repeat(40)
const BOT = '77777777-8888-4999-8aaa-111111111111'
const GATE = 'c'.repeat(64)
const VIA_EDGE = (client) => ({ 'x-botyard-edge': '1', 'x-botyard-client': client })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

/** A stand-in engine: enough for a chat picture, and an empty answer for everything else. */
function engine(calls) {
  const fetcher = async (url, init) => {
    const at = new URL(url).pathname.replace('/api', '')
    calls.push({ path: at, method: init.method, body: init.body })
    if (at === '/companies') return json([{ id: 'co', status: 'active' }])
    if (at === '/companies/co') return json({ name: 'Lighthouse Yard' })
    if (at === '/companies/co/agents') return json([{ id: BOT, name: 'Builder', role: 'engineer', status: 'idle', adapterType: 'codex_local', adapterConfig: {} }])
    if (at === '/companies/co/chats') return json([{ id: 'chat', conversationAgentId: BOT }])
    if (at === `/companies/co/chats/${BOT}`) return json({ id: 'chat', conversationState: 'active' })
    if (at === '/companies/co/issues/chat/attachments') return json({ id: 'pic-1', originalFilename: 'hud.png' }, 201)
    return json([])
  }
  return { fetcher }
}

async function withDoor(run, { edge } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'door-link-'))
  if (edge) fs.writeFileSync(path.join(folder, 'edge.json'), JSON.stringify(edge))
  const calls = []
  const devices = path.join(folder, 'devices.json')
  const handler = phoneHandler({
    token: TOKEN, engine: engine(calls), sessions: async () => [], devices, guard: folder, faces: { folder: path.join(folder, 'faces') },
    previews: path.join(folder, 'previews'), away: path.join(folder, 'away.json'), edge: path.join(folder, 'edge.json'), crew: path.join(folder, 'crew'),
    firstRunFile: path.join(folder, 'first-run.json'), plans: async () => null, timers: async () => [],
  })
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await handler.warmed
  const base = `http://127.0.0.1:${server.address().port}`
  // The phone's side: one request, with the headers the app itself would send that way.
  const way = { base, headers: {} }
  const send = async (c, at, { method = 'GET', body, raw, headers = {}, now, nonce, sentBody, sentPath } = {}) => {
    const text = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body)
    const res = await fetch(`${base}${doorPath(sentPath ?? at)}`, {
      method,
      headers: { ...(c ? doorHeaders(way, c, { method, path: at, body: text, now, nonce }) : {}), 'Content-Type': 'application/json', ...headers },
      body: sentBody ?? text,
    })
    const said = await res.text()
    let parsed = null
    try { parsed = JSON.parse(said) } catch { /* not JSON */ }
    return { status: res.status, body: parsed, text: said }
  }
  /** A code made the way the map makes one, and the app handing it in. */
  const code = (options = {}) => makeCode(codesFile(devices), { name: 'Test phone', ...options }).code
  const handIn = async (theCode, headers = {}) => {
    const asked = pairAsk(theCode)
    const answer = await send(null, '/pair', { method: 'POST', body: asked, headers })
    return { asked, answer, held: answer.status === 200 ? pairAnswer(theCode, asked.nonce, answer.body) : null }
  }
  try {
    await run({ base, folder, devices, send, code, handIn, calls })
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
}

// ── pairing codes ──────────────────────────────────────────────────────────────────────

test('a pairing code is handed in once for a device id and a key, and neither the code nor the key is readable on the way', async () => {
  await withDoor(async ({ devices, send, code, handIn }) => {
    const theCode = code()
    assert.equal(readDevices(devices).devices.length, 0, 'no phone is in the keyring before a code is used')
    const { asked, answer, held } = await handIn(theCode)
    assert.equal(answer.status, 200, answer.text)
    assert.deepEqual(Object.keys(answer.body).sort(), ['check', 'device', 'features', 'name', 'sealed', 'version'])
    assert.match(held.token, /^[0-9a-f]{64}$/)
    assert.equal(held.deviceId, answer.body.device)
    assert.deepEqual(held.features, FEATURES)
    // What crossed the network: not the code, and not the key.
    assert.ok(!JSON.stringify(asked).includes(theCode))
    assert.ok(!answer.text.includes(held.token))
    // The key is the one the door now keeps a hash of, under the name given when the code was made.
    const kept = readDevices(devices).devices
    assert.deepEqual(kept.map((d) => [d.id, d.name, d.hash]), [[held.deviceId, 'Test phone', createHash('sha256').update(held.token).digest('hex')]])
    // It gets in, as a plain key and signed.
    assert.equal((await send({ token: held.token }, '/hello')).status, 200)
    assert.equal((await send(held, '/devices')).body.current, held.deviceId)
    // The code is dead: a second try says so in plain words and makes no second phone.
    const again = await handIn(theCode)
    assert.equal(again.answer.status, 410)
    assert.equal(again.answer.body.code, 'pair-used')
    assert.match(again.answer.body.error, /already used.*Make a new one/)
    assert.equal(readDevices(devices).devices.length, 1)
  })
})

test('a code runs out ten minutes after it is made, and a wrong or unknown one is refused with the reason', async () => {
  await withDoor(async ({ devices, send, code, handIn }) => {
    assert.equal(CODE_MINUTES, 10)
    const stale = await handIn(code({ now: Date.now() - 10 * 60 * 1000 - 1000 }))
    assert.deepEqual([stale.answer.status, stale.answer.body.code], [410, 'pair-expired'])
    assert.match(stale.answer.body.error, /ran out.*10 minutes.*Make a new one/)
    const almost = await handIn(code({ now: Date.now() - 9 * 60 * 1000 }))
    assert.equal(almost.answer.status, 200, 'nine minutes old still works')

    const unknown = await handIn('f'.repeat(64))
    assert.deepEqual([unknown.answer.status, unknown.answer.body.code], [403, 'pair-unknown'])
    assert.match(unknown.answer.body.error, /not known here/)

    // The right id with a proof made from another code: refused, and the real code still works after.
    const real = code()
    const asked = pairAsk(real)
    const forged = await send(null, '/pair', { method: 'POST', body: { ...asked, proof: sign.pairProof(sign.pairSecret('e'.repeat(64)), asked.id, asked.nonce) } })
    assert.deepEqual([forged.status, forged.body.code], [403, 'pair-unknown'])
    assert.equal((await handIn(real)).answer.status, 200)

    assert.deepEqual([(await send(null, '/pair', { method: 'POST', body: { code: real } })).status, (await send(null, '/pair', { method: 'POST', body: {} })).body.code], [400, 'pair-malformed'])
    assert.equal((await send(null, '/pair')).status, 405)
    assert.equal((await send(null, '/pair', { method: 'POST', body: pairAsk(code()), headers: { Origin: 'https://evil.example' } })).status, 403, 'a web page cannot hand a code in')
    assert.equal(readDevices(devices).devices.length, 2)
  })
})

test('an answer changed on its way, or made with another code, is not taken for a key', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'door-link-'))
  const [file, devices] = [path.join(folder, 'pair-codes.json'), path.join(folder, 'devices.json')]
  const { code } = makeCode(file)
  const asked = pairAsk(code)
  const { body } = redeemCode(file, asked, { devices })
  assert.equal(pairAnswer(code, asked.nonce, { ...body, features: ['x', 7, 'y'], extra: { deep: true } }).features.join(), 'x,y', 'unknown fields are ignored')
  const flipped = body.sealed.replace(/^./, (c) => (c === '0' ? '1' : '0'))
  assert.throws(() => pairAnswer(code, asked.nonce, { ...body, sealed: flipped }), /could not be read/)
  assert.throws(() => pairAnswer(code, asked.nonce, { ...body, device: 'someone-else' }), /could not be read/)
  assert.throws(() => pairAnswer('d'.repeat(64), asked.nonce, body), /could not be read/)
  assert.throws(() => pairAnswer(code, asked.nonce, null), /could not be read/)
})

test('repeated bad codes are throttled by the door\'s lockout, per phone through the edge', async () => {
  await withDoor(async ({ send, code, handIn }) => {
    const good = code()
    for (let i = 0; i < 10; i += 1) assert.equal((await handIn('f'.repeat(64), VIA_EDGE('203.0.113.5'))).answer.status, 403)
    const locked = await handIn(good, VIA_EDGE('203.0.113.5'))
    assert.equal(locked.answer.status, 429, 'even a good code waits once an address has guessed ten times')
    // Another phone, through the same edge, is not held up: the exchange works that way too.
    const other = await handIn(good, VIA_EDGE('203.0.113.9'))
    assert.equal(other.answer.status, 200, other.answer.text)
    assert.equal((await send({ token: other.held.token }, '/hello', { headers: VIA_EDGE('203.0.113.9') })).status, 200)
  }, { edge: { studio: 'studio.example.org', play: 'play.example.org', gate: GATE } })
})

test('the link the PC makes pairs a phone: scanned or pasted, the app reads it, hands the code in and gets in', async () => {
  await withDoor(async ({ base, folder, devices, send }) => {
    const paired = pairPhone({ name: 'Pasted phone', host: new URL(base).host, file: path.join(folder, 'phone.env'), devices, edge: { studio: 'https://studio.example.org', gate: GATE } })
    const link = parsePairLink(`  Here it is:\n${paired.link}\n`)
    assert.deepEqual([link.kind, link.host, link.edge], ['code', new URL(base).host, { host: 'https://studio.example.org', gate: GATE }])
    const asked = pairAsk(link.code)
    const held = pairAnswer(link.code, asked.nonce, (await send(null, '/pair', { method: 'POST', body: asked })).body)
    assert.equal((await send(held, '/devices')).body.devices[0].name, 'Pasted phone')
  })
})

test('an old pairing link, with the key in it, still pairs, and an app paired that way keeps getting in', async () => {
  await withDoor(async ({ base, folder, devices, send }) => {
    const paired = pairPhone({ name: 'Old phone', host: new URL(base).host, file: path.join(folder, 'phone.env'), devices, key: true })
    const link = parsePairLink(paired.link)
    assert.deepEqual([link.kind, link.deviceId], ['key', paired.deviceId])
    // An app from before all this: the key as a bearer token, no version, no signature.
    const old = await fetch(`${base}/v1/devices`, { headers: { Authorization: `Bearer ${link.token}` } })
    assert.equal(old.status, 200)
    assert.equal((await old.json()).current, paired.deviceId)
    // The same pairing in a new app signs once the door has said it reads signatures.
    assert.equal((await send({ token: link.token, deviceId: link.deviceId, features: FEATURES }, '/devices')).body.current, paired.deviceId)
  })
})

// ── signed requests ─────────────────────────────────────────────────────────────────────

test('on plain HTTP the app signs and sends no key; on HTTPS, or to a door that reads no signatures, it sends the key as before', () => {
  const c = { token: 'k'.repeat(64), deviceId: 'dev-1', features: ['signed-requests'] }
  const home = { base: 'http://192.168.1.20:5288', headers: {} }
  const edge = { base: 'https://studio.example.org', headers: { 'X-Botyard-Gate': GATE } }
  const signed = doorHeaders(home, c, { method: 'GET', path: '/hello' })
  assert.equal(signs(home, c), true)
  assert.equal(signed.Authorization, undefined)
  assert.ok(!JSON.stringify(signed).includes(c.token), 'the key is not in a signed request')
  assert.deepEqual(Object.keys(signed).sort(), [APP_HEADER, ...Object.values(sign.HEADERS)].sort())
  assert.deepEqual(doorHeaders(edge, c, { method: 'GET', path: '/hello' }), { 'X-Botyard-Gate': GATE, [APP_HEADER]: APP_VERSION, Authorization: `Bearer ${c.token}` })
  // An older door (no features heard, or none named), or a pairing with no device id: the key, as always.
  for (const held of [{ ...c, features: undefined }, { ...c, features: [] }, { ...c, deviceId: undefined }]) {
    assert.deepEqual(doorHeaders(home, held, { method: 'GET', path: '/hello' }), { [APP_HEADER]: APP_VERSION, Authorization: `Bearer ${c.token}` })
  }
})

test('the app\'s signature is the one the door computes, and its SHA-256 and HMAC are Node\'s', () => {
  for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000), 'åäö € 😀 '.repeat(40)]) {
    assert.equal(sign.sha256Hex(text), createHash('sha256').update(text).digest('hex'))
    for (const key of ['k', 'k'.repeat(64), 'k'.repeat(200)]) assert.equal(sign.hmacHex(key, text), createHmac('sha256', key).update(text).digest('hex'))
  }
  const bytes = Buffer.from(Array.from({ length: 1001 }, (_, i) => (i * 7) % 256))
  assert.deepEqual(Buffer.from(sign.fromBase64(bytes.toString('base64'))), bytes)
  assert.equal(sign.sha256Hex(sign.fromBase64(bytes.toString('base64'))), createHash('sha256').update(bytes).digest('hex'))
  const r = { method: 'post', path: '/v1/guard?x=1', time: '1700000000000', nonce: 'ab'.repeat(16), bodyHash: sign.sha256Hex('{"a":1}') }
  assert.equal(sign.signedText(r), signedText(r))
  assert.equal(sign.signedText(r), `botyard-request-v1\nPOST\n/v1/guard?x=1\n1700000000000\n${'ab'.repeat(16)}\n${r.bodyHash}`)
  const key = 'f'.repeat(64)
  const headers = sign.signHeaders({ deviceId: 'd', key, method: 'POST', path: r.path, body: '{"a":1}', now: 1700000000000, nonce: r.nonce })
  assert.equal(headers['X-Botyard-Sign'], createHmac('sha256', createHash('sha256').update(key).digest('hex')).update(signedText(r)).digest('hex'))
  assert.notEqual(sign.newNonce(), sign.newNonce())
  assert.match(sign.newNonce(), /^[0-9a-f]{32}$/)
  assert.equal(sign.wirePath("/jobs?q=it's%20(new)!*"), '/jobs?q=it%27s%20%28new%29%21%2A')
})

test('a signed request gets in with no key, a signed body arrives whole, and a changed one is refused', async () => {
  await withDoor(async ({ send, code, handIn }) => {
    const { held } = await handIn(code())
    const hello = await send(held, '/hello')
    assert.equal(hello.status, 200, hello.text)
    // A body: the guard's limit is saved from what was signed.
    const saved = await send(held, '/guard', { method: 'POST', body: { enabled: true, limit: 12345 } })
    assert.deepEqual([saved.status, saved.body.limit, saved.body.enabled], [200, 12345, true])
    // The same request with the body swapped on the way: refused, and nothing changes.
    const swapped = await send(held, '/guard', { method: 'POST', body: { enabled: true, limit: 12345 }, sentBody: JSON.stringify({ enabled: false, limit: 1 }) })
    assert.deepEqual([swapped.status, swapped.body.code], [401, 'body'])
    const now = await send(held, '/guard', { method: 'POST', body: {} })
    assert.deepEqual([now.body.limit, now.body.enabled], [12345, true])
    // A signature for one path does not open another, and a query is part of what is signed.
    assert.equal((await send(held, '/hello', { sentPath: '/devices' })).status, 401)
    assert.equal((await send(held, '/jobs?pile=all', { sentPath: '/jobs?pile=done' })).status, 401)
    assert.equal((await send(held, `/jobs?q=${encodeURIComponent("it's (new) å!")}`)).status, 200, 'marks a network library rewrites are signed as they are sent')
    // A method is too.
    assert.equal((await send(held, '/guard', { method: 'POST', body: {}, headers: doorHeaders({ base: 'http://x', headers: {} }, held, { method: 'GET', path: '/guard', body: '{}' }) })).status, 401)
  })
})

test('a signed request is good once: the same nonce again is refused', async () => {
  await withDoor(async ({ send, code, handIn }) => {
    const { held } = await handIn(code())
    const nonce = sign.newNonce()
    const now = Date.now()
    assert.equal((await send(held, '/hello', { nonce, now })).status, 200)
    const again = await send(held, '/hello', { nonce, now })
    assert.deepEqual([again.status, again.body.code], [401, 'replay'])
    assert.equal((await send(held, '/hello')).status, 200, 'the next request, with its own nonce, is fine')
  })
  const nonces = nonceStore()
  assert.deepEqual([nonces.take('d:n', 1000), nonces.take('d:n', 2000), nonces.take('d:m', 2000), nonces.take('e:n', 2000)], [true, false, true, true])
})

test('a clock more than five minutes off is told the door\'s own time with a code, and is not counted as a wrong key', async () => {
  await withDoor(async ({ send, code, handIn }) => {
    const { held } = await handIn(code())
    assert.equal(SIGN_WINDOW_MS, 5 * 60 * 1000)
    assert.equal((await send(held, '/hello', { now: Date.now() - 4 * 60 * 1000 })).status, 200)
    assert.equal((await send(held, '/hello', { now: Date.now() + 4 * 60 * 1000 })).status, 200)
    for (const off of [-6 * 60 * 1000, 6 * 60 * 1000, -3 * 60 * 60 * 1000]) {
      const before = Date.now()
      const stale = await send(held, '/hello', { now: Date.now() + off })
      assert.deepEqual([stale.status, stale.body.code], [401, 'clock'])
      assert.ok(stale.body.now >= before && stale.body.now <= Date.now(), 'the door says its own time')
      // What the app says: the plain sentence, with both clocks.
      const said = refusalOf(stale.status, stale.body, stale.body.now + off)
      assert.match(said.message, /^The phone's clock and the PC's clock disagree\. The PC says \d\d:\d\d and the phone says \d\d:\d\d\. Set the phone's date and time to automatic, then try again\.$/)
      assert.equal(said.code, 'clock')
    }
    // A phone whose clock is wrong can ask as often as it likes without locking itself out.
    for (let i = 0; i < 12; i += 1) await send(held, '/hello', { now: 1 })
    assert.equal((await send(held, '/hello')).status, 200)
  })
})

test('a signature made with another key, for an unknown device, or for a phone that was cut off is refused, and guesses lock out', async () => {
  await withDoor(async ({ devices, send, code, handIn }) => {
    const { held } = await handIn(code())
    const other = (await handIn(code())).held
    assert.equal((await send({ ...held, token: other.token }, '/hello')).status, 401)
    assert.equal((await send({ ...held, deviceId: 'no-such-device' }, '/hello')).status, 401)
    assert.equal((await send(held, '/hello', { headers: { 'X-Botyard-Sign': 'zz' } })).body.code, 'signature')
    revokeDevice(devices, other.deviceId)
    assert.equal((await send(other, '/hello')).status, 401, 'a phone that was cut off cannot sign its way in')
    assert.equal((await send(held, '/hello')).status, 200)
    for (let i = 0; i < 10; i += 1) await send({ ...held, token: 'wrong' }, '/hello')
    assert.equal((await send(held, '/hello')).status, 429)
  })
})

test('a signed picture and a signed call to an own page arrive as the bytes that were signed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'door-link-own-'))
  const dir = path.join(home, 'pages', 'notes')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ title: 'Notes', script: 'page.js', server: 'server.mjs' }))
  fs.writeFileSync(path.join(dir, 'page.js'), 'export const mount = () => {}')
  fs.writeFileSync(path.join(dir, 'server.mjs'), 'export default ({ method, path, body }) => ({ body: { method, path, got: body } })')
  const saved = process.env.BOTYARD_HOME
  process.env.BOTYARD_HOME = home
  try {
    await withDoor(async ({ send, code, handIn, calls }) => {
      const { held } = await handIn(code())
      const own = await send(held, '/own/notes/api/save', { method: 'POST', body: { a: 1, text: 'åäö' } })
      assert.deepEqual([own.status, own.body.got], [200, { a: 1, text: 'åäö' }])
      const png = Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(70_000, 7)])
      const at = `/chats/${BOT}/pictures?name=hud.png`
      const up = await send(held, at, { method: 'POST', raw: png, headers: { 'Content-Type': 'image/png' } })
      assert.equal(up.status, 201, up.text)
      const file = calls.find((c) => c.path === '/companies/co/issues/chat/attachments').body.get('file')
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png)
      // The app hashes a picture's file itself (read as base64) and names the hash: the same request.
      const hashed = doorHeaders({ base: 'http://x', headers: {} }, held, { method: 'POST', path: at, bodyHash: sign.sha256Hex(sign.fromBase64(png.toString('base64'))) })
      assert.equal((await send(null, at, { method: 'POST', raw: png, headers: { ...hashed, 'Content-Type': 'image/png' } })).status, 201)
      const wrong = await send(held, at, { method: 'POST', raw: png, sentBody: Buffer.alloc(70_004, 7), headers: { 'Content-Type': 'image/png' } })
      assert.deepEqual([wrong.status, wrong.body.code], [401, 'body'])
    })
  } finally {
    if (saved === undefined) delete process.env.BOTYARD_HOME
    else process.env.BOTYARD_HOME = saved
  }
})

// ── versions ────────────────────────────────────────────────────────────────────────────

test('hello says the service\'s version and its features by name, beside the ways in', async () => {
  await withDoor(async ({ send }) => {
    const { body } = await send({ token: TOKEN }, '/hello')
    assert.equal(body.version, JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
    assert.deepEqual(body.features, FEATURES)
    for (const name of ['pair-code', 'signed-requests', 'app-version']) assert.ok(body.features.includes(name), name)
    assert.deepEqual([body.away, body.edge], [null, null])
  })
})

test('an app below the door\'s floor gets 426 with a code on every path; recent apps and apps that name no version get in', async () => {
  await withDoor(async ({ base, send }) => {
    const ask = (at, version) => fetch(`${base}/v1${at}`, { headers: { Authorization: `Bearer ${TOKEN}`, ...(version === undefined ? {} : { [APP_HEADER]: version }) } })
    assert.equal(older('0.9.9', MIN_APP), true, 'the floor is above the version this test sends as too old')
    for (const at of ['/hello', '/summary', '/no-such-path']) {
      const res = await ask(at, '0.9.9')
      assert.equal(res.status, 426, at)
      const body = await res.json()
      assert.deepEqual([body.code, body.minimum], ['app-too-old', MIN_APP])
      assert.match(body.error, /Update the app/)
      assert.match(refusalOf(426, body).message, /^Update the Botyard app\./)
    }
    const pairing = await send(null, '/pair', { method: 'POST', body: {}, headers: { [APP_HEADER]: '0.1.0' } })
    assert.equal(pairing.status, 426, 'an app too old is told so before it pairs')
    for (const version of [undefined, APP_VERSION, UNNAMED_APP, '99.0.0', 'not a version']) assert.equal((await ask('/hello', version)).status, 200, String(version))
  })
  // Every app there is today is at or above the floor, named or not.
  assert.equal(older(APP_VERSION, MIN_APP), false)
  assert.equal(older(UNNAMED_APP, MIN_APP), false)
  assert.equal(appTooOld(APP_VERSION), null)
  // Raising the floor above the last app that sent no version turns those away too.
  assert.equal(appTooOld(undefined, '1.16.0').code, 'app-too-old')
  assert.equal(appTooOld('1.16.0', '1.16.0'), null)
  assert.deepEqual([older('1.9.0', '1.10.0'), older('1.10.0', '1.9.0'), older('2.0', '2.0.0'), older('1.15.0-beta', '1.15.0')], [true, false, false, false])
})
