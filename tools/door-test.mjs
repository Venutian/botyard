/** What the app sends the door and how it reads a refusal (src/door.ts). The door's own tests run the same code against a real door. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { APP_HEADER, APP_VERSION, doorHeaders, doorPath, has, isSecure, refusalOf, signs, tooOld } from '../src/door.ts'

// The version the app says is the one in app.json.
assert.equal(APP_VERSION, JSON.parse(fs.readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo.version)

const held = { token: 'k'.repeat(64), deviceId: 'dev-1', features: ['signed-requests', 'something-new'] }
const home = { base: 'http://192.168.1.20:5288', headers: {} }
const tunnel = { base: 'http://10.88.0.1:5288', headers: {} }
const edge = { base: 'https://studio.example.org', headers: { 'X-Botyard-Gate': 'c'.repeat(64) } }

// Every request says the app's version, whichever way it goes.
for (const way of [home, tunnel, edge]) assert.equal(doorHeaders(way, held, { method: 'GET', path: '/hello' })[APP_HEADER], APP_VERSION)

// Plain HTTP is signed, with no key in it; HTTPS carries the key and the way's own header.
assert.deepEqual([signs(home, held), signs(tunnel, held), signs(edge, held)], [true, true, false])
assert.equal(isSecure('HTTPS://studio.example.org'), true)
for (const way of [home, tunnel]) {
  const h = doorHeaders(way, held, { method: 'POST', path: '/guard', body: '{}' })
  assert.equal(h.Authorization, undefined)
  assert.equal(JSON.stringify(h).includes(held.token), false)
  assert.equal(h['X-Botyard-Device'], 'dev-1')
}
assert.equal(doorHeaders(edge, held, { method: 'GET', path: '/hello' }).Authorization, `Bearer ${held.token}`)
assert.equal(doorHeaders(edge, held, { method: 'GET', path: '/hello' })['X-Botyard-Sign'], undefined)

// What to do is decided from the door's feature names, never from a version number.
assert.equal(has(held, 'signed-requests'), true)
assert.equal(has(held, 'not-a-feature'), false)
assert.equal(has({}, 'signed-requests'), false)
assert.equal(signs(home, { ...held, features: ['pair-code'] }), false)
// Handing a code in carries no key at all.
assert.deepEqual(doorHeaders(home, { token: '' }, { method: 'POST', path: '/pair', body: '{}' }), { [APP_HEADER]: APP_VERSION })

assert.equal(doorPath("/jobs?q=it's"), '/v1/jobs?q=it%27s')

// A refusal keeps the door's words, its status and its code; fields the app does not know are ignored.
const plain = refusalOf(409, { error: 'That is the device you are using', somethingNew: [1, 2] })
assert.deepEqual([plain.message, plain.status, plain.code, plain.canInit], ['That is the device you are using', 409, undefined, undefined])
assert.equal(refusalOf(400, { error: 'No git here', canInit: true }).canInit, true)
for (const odd of [null, undefined, 'text', 7, [], { error: 7 }]) assert.equal(refusalOf(404, odd).message, 'The studio answered 404')
// A code the app does not know is a plain refusal with the door's words.
assert.deepEqual([refusalOf(401, { error: 'Something new', code: 'brand-new-code' }).message, refusalOf(401, { error: 'Something new', code: 'brand-new-code' }).code], ['Something new', 'brand-new-code'])
// The codes it does know get the app's own plain words.
const at = new Date(2026, 0, 5, 14, 5).getTime()
assert.equal(
  refusalOf(401, { error: 'x', code: 'clock', now: at }, at + 75 * 60 * 1000).message,
  'The phone\'s clock and the PC\'s clock disagree. The PC says 14:05 and the phone says 15:20. Set the phone\'s date and time to automatic, then try again.',
)
assert.equal(refusalOf(401, { code: 'clock' }).message, 'The phone\'s clock and the PC\'s clock disagree. Set the phone\'s date and time to automatic, then try again.')
assert.equal(refusalOf(426, { error: 'x', code: 'app-too-old', minimum: '9.0.0' }).message, 'Update the Botyard app. This one is too old for the Botyard on your PC.')

// The one switch behind the "Update the app" screen.
let told = 0
const stop = tooOld.subscribe(() => { told += 1 })
assert.equal(tooOld.get(), false)
tooOld.set(true)
tooOld.set(true)
assert.deepEqual([tooOld.get(), told], [true, 1])
tooOld.set(false)
stop()
tooOld.set(true)
assert.deepEqual([tooOld.get(), told], [true, 2])
tooOld.set(false)

console.log('door headers and refusals: ok')
