/**
 * What a waiting card says and does besides its answer (src/cardActs.ts): its facts, the ways to set it aside,
 * and above all that a pasted key is never sent through the outside link, where Cloudflare can read it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { KEY_OVER_EDGE, SNOOZE_CHOICES, asideWords, factsShown, nothingWaits, offEdge } from '../src/cardActs.ts'

// ── a key never goes through the outside link ──
const KEY = 'lh-test-key-0123456789'
async function tryToSend(way) {
  const sent = []
  const out = await offEdge(async () => way, async () => { sent.push(KEY); return { ok: true, file: 'keys/tiles.key', replaced: false } })
    .then((answer) => ({ answer }), (err) => ({ err }))
  return { sent, ...out }
}

// Through Cloudflare: nothing is sent, and the owner is told why and what to do instead.
const edge = await tryToSend('edge')
assert.deepEqual(edge.sent, [], 'a key was sent through the outside link')
assert.equal(edge.err?.message, KEY_OVER_EDGE)
assert.match(KEY_OVER_EDGE, /Cloudflare can read/)
assert.match(KEY_OVER_EDGE, /on the PC, or here at home or over Tailscale/)

// At home, over WireGuard, over Tailscale, and in the PC window (no way to name): it is sent, once.
for (const way of ['home', 'away', 'tailnet', null]) {
  const ok = await tryToSend(way)
  assert.deepEqual(ok.sent, [KEY], `the key was not sent ${way ?? 'from the PC window'}`)
  assert.equal(ok.answer.file, 'keys/tiles.key')
}

// No way answers at all: nothing is sent, and the reason is the one the way gave.
{
  const sent = []
  await assert.rejects(offEdge(async () => { throw new Error('Cannot reach the studio') }, async () => sent.push(KEY)), /Cannot reach the studio/)
  assert.deepEqual(sent, [])
}

// Every key the app sends goes through that check: the card's key and Setup's, and nothing posts a key around it.
const api = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8')
assert.match(api, /const sendKey = [^\n]*\n\s*offEdge\(\(\) => currentRoute\(c, \{ fresh: true \}\)/, 'sendKey no longer asks the way afresh through offEdge')
assert.match(api, /export const saveCardKey = [^\n]*\n\s*sendKey</)
assert.match(api, /export const saveSetupKey = [^\n]*sendKey</)
assert.equal(api.match(/questions\/\$\{id\}\/key`/g)?.length, 1, 'a second way to post a card key')
assert.equal((api.match(/action: 'key'/g) ?? []).length, 1, 'a second way to post a Setup key')
// And the request itself refuses the outside link, should the way change between the check and the send.
assert.match(api, /if \(notEdge && way\.name === 'edge'\) throw new Error\(KEY_OVER_EDGE\)/)

// ── what happens, cost, risk, how to undo ──
assert.equal(factsShown(undefined), null)
assert.equal(factsShown(null, true), null)
assert.equal(factsShown({}), null)
assert.deepEqual(factsShown({ what: ['Merge into main', '', 'Build the release'], cost: 'Nothing', risk: 'Old saves break', undo: 'Revert the merge' }), {
  what: ['Merge into main', 'Build the release'],
  rows: [{ label: 'Cost', text: 'Nothing' }, { label: 'Risk', text: 'Old saves break' }, { label: 'How to undo', text: 'Revert the merge' }],
})
// A part not said is left out; a card only the owner may answer says when it does not say how to undo.
assert.deepEqual(factsShown({ cost: 'EUR 20' }), { what: [], rows: [{ label: 'Cost', text: 'EUR 20' }] })
assert.deepEqual(factsShown({ cost: 'EUR 20' }, true).rows[1], { label: 'How to undo', text: 'the bot did not say', warn: true })
assert.deepEqual(factsShown({}, true), { what: [], rows: [{ label: 'How to undo', text: 'the bot did not say', warn: true }] })
// Odd shapes from a newer or broken door never throw.
for (const odd of [7, 'text', [], { what: 'one step', cost: 5 }, { what: [null, 3] }]) assert.doesNotThrow(() => factsShown(odd, true))

// ── set aside ──
assert.deepEqual(SNOOZE_CHOICES.map((c) => c.id), ['hour', 'tomorrow', 'monday'])
assert.deepEqual(SNOOZE_CHOICES.map((c) => c.label), ['For an hour', 'Tomorrow, 9:00', 'Monday, 9:00'])
assert.equal(asideWords(new Date(2026, 11, 21, 9, 0).toISOString()), 'Set aside until Monday 09:00')
assert.equal(asideWords('not a time'), '')
assert.equal(asideWords(null), '')

// ── a card about a repository is not passed over with "nothing waits" ──
assert.equal(nothingWaits([]), 'Nothing waits for you.')
assert.match(nothingWaits([{ repository: {} }]), /repository needs you to look at it/)
assert.match(nothingWaits([{ repository: {} }, { left: 'rebase:/x' }]), /left in a repository that git would run/)
assert.equal(nothingWaits([{ left: 'rebase:/x', archived: true }]), 'Nothing waits for you.')

console.log('card acts: ok')
