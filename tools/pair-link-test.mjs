/** Reading a pairing link (src/pairLink.ts), scanned or pasted, and what the first screen says when connecting fails. */
import assert from 'node:assert/strict'
import { NOT_A_LINK, connectProblem, holdsLink, parsePairLink } from '../src/pairLink.ts'

const CODE = 'ab'.repeat(32)
const GATE = 'c'.repeat(64)

// A new link: a code, good once.
assert.deepEqual(parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&code=${CODE}`), { kind: 'code', host: '192.168.1.20:5288', code: CODE })
// With the way in from away from home, so a phone that has never been home can pair.
assert.deepEqual(
  parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&code=${CODE}&edge=https%3A%2F%2Fstudio.example.org&gate=${GATE}`),
  { kind: 'code', host: '192.168.1.20:5288', code: CODE, edge: { host: 'https://studio.example.org', gate: GATE } },
)
// An old link, with the key itself: still read, exactly as before.
assert.deepEqual(
  parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&token=${'f'.repeat(64)}&device=11111111-2222-4333-8444-555555555555`),
  { kind: 'key', host: '192.168.1.20:5288', token: 'f'.repeat(64), deviceId: '11111111-2222-4333-8444-555555555555', away: undefined, edge: undefined },
)
assert.deepEqual(parsePairLink(`botyard://connect?host=h%3A1&token=t&edge=https%3A%2F%2Fstudio.example.org&gate=${GATE}`).edge, { host: 'https://studio.example.org', gate: GATE })

// Pasted text: spaces, a line before it, a line after it.
assert.equal(parsePairLink(`  Paste this:\n botyard://connect?host=h%3A1&code=${CODE} \nthanks`).code, CODE)
assert.equal(holdsLink(` botyard://connect?host=h&code=${CODE}`), true)
assert.equal(holdsLink('192.168.1.20:5288'), false)
assert.equal(holdsLink(null), false)

// A field this app does not know is ignored; a newer PC may add to the link.
assert.deepEqual(parsePairLink(`botyard://connect?host=h%3A1&code=${CODE}&v=2&colour=blue&flag`), { kind: 'code', host: 'h:1', code: CODE })
// The way in from away is taken only over HTTPS with a well-formed gate.
assert.equal(parsePairLink(`botyard://connect?host=h&code=${CODE}&edge=http%3A%2F%2Fstudio.example.org&gate=${GATE}`).edge, undefined)
assert.equal(parsePairLink(`botyard://connect?host=h&code=${CODE}&edge=https%3A%2F%2Fstudio.example.org&gate=short`).edge, undefined)
// A code that is not a code is not one, and a key beside it is used instead.
assert.equal(parsePairLink('botyard://connect?host=h&code=1234'), null)
assert.equal(parsePairLink('botyard://connect?host=h&code=1234&token=t').kind, 'key')

// Not a link, or not a whole one: nothing, and never an error.
for (const text of [null, undefined, '', 'hello', 'https://example.org/connect?host=h&token=t', 'botyard://connect', 'botyard://connect?', 'botyard://connect?token=t', `botyard://connect?code=${CODE}`, 'botyard://connect?host=%E0%A4%A&token=t', 'botyard://other?host=h&token=t']) {
  assert.equal(parsePairLink(text), null, String(text))
}
assert.match(NOT_A_LINK, /botyard:\/\/connect/)

// By hand: an HTTPS address that answers 404 is the way in from away, which needs the full link.
assert.match(connectProblem('https://studio.example.org', { status: 404, message: 'The studio answered 404' }), /^This address needs the full pairing link\./)
assert.match(connectProblem(' HTTPS://studio.example.org ', { status: 404 }), /full pairing link/)
assert.match(connectProblem('192.168.1.20:8080', { status: 404, message: 'The studio answered 404' }), /not Botyard's phone door/)
assert.match(connectProblem('192.168.1.20:5288', { status: 401, message: 'Wrong or missing token' }), /did not accept that token/)
assert.equal(connectProblem('192.168.1.20:5288', { message: 'Cannot reach the studio on home Wi-Fi. Check the PC is on and on this network.' }), 'Cannot reach the studio on home Wi-Fi. Check the PC is on and on this network.')
assert.match(connectProblem('192.168.1.20:5288', null), /did not work/)

console.log('pairing link tests pass')

// A tailnet's address in the link (Tailscale or Headscale) is kept, and only a real tailnet address is.
{
  const code = 'a'.repeat(64)
  const got = parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&code=${code}&tailnet=100.90.1.2%3A5288`)
  assert.equal(got.tailnet, '100.90.1.2:5288')
  assert.equal(parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&code=${code}&tailnet=evil.example.com%3A80`).tailnet, undefined)
  assert.equal(parsePairLink(`botyard://connect?host=192.168.1.20%3A5288&code=${code}&tailnet=100.200.1.2%3A5288`).tailnet, undefined) // release-check: allow
}
console.log('pair-link tailnet: ok')
