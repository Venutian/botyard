/** The Models screen's words for a free model (src/freeModels.ts): state with when it was asked, why, back at; and what is never called a fault. */
import assert from 'node:assert/strict'
import { agoWords, freeCounts, freeFacts, freeTone } from '../src/freeModels.ts'

const NOW = 1_800_000_000
const words = new Map([['available', 'Available'], ['busy', 'Busy now'], ['rate_limited', 'Rate limited'], ['unavailable', 'Unavailable'], ['check_failed', 'Check failed'], ['not_checked', 'Not checked']])
const clock = (stamp) => `at ${stamp - NOW}`
const model = (state, more = {}) => ({ id: 'provider-a/model-one', label: 'Model One', state, ...more })

assert.deepEqual([freeTone('available'), freeTone('busy'), freeTone('rate_limited'), freeTone('unavailable'), freeTone('check_failed'), freeTone('not_checked')], ['good', 'warn', 'warn', 'warn', 'warn', 'grey'])
assert.deepEqual(agoWords(NOW - 20, NOW), 'just now')
assert.equal(agoWords(NOW - 600, NOW), '10 min ago')
assert.equal(agoWords(NOW - 7200, NOW), '2 h ago')

// One line per fact: the state and when it was asked, what the provider said, and when to ask again.
assert.deepEqual(freeFacts(model('rate_limited', { checkedAt: NOW - 600, why: 'Daily limit reached', retryAt: NOW + 3600 }), words, NOW, clock).lines, ['Rate limited, asked 10 min ago', 'Said: Daily limit reached', 'Back at at 3600'])
assert.deepEqual(freeFacts(model('busy', { checkedAt: NOW - 60, retryAt: NOW - 5 }), words, NOW, clock).lines, ['Busy now, asked 1 min ago', 'Worth asking again now'])
// A model nobody asked says so, in grey, and is not a fault.
const unasked = freeFacts(model('not_checked'), words, NOW, clock)
assert.deepEqual(unasked.lines, ['Not checked, never asked'])
assert.equal(unasked.tone, 'grey')
// A rate limit with no time from the provider shows no invented time.
assert.equal(freeFacts(model('rate_limited', { checkedAt: NOW, why: '429' }), words, NOW, clock).lines.length, 2)

// A missing tier is strong (the door leaves it out); unchecked models are counted as waiting, never as out.
const counts = freeCounts([model('available'), model('available', { tier: 'light' }), model('not_checked'), model('rate_limited')])
assert.deepEqual(counts, { answering: 2, strong: 1, waiting: 1 })
console.log('free-models-test: ok')
