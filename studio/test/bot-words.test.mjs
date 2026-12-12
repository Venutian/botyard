/**
 * What a bot is on, worded once for every place the page says it (src/ui/bot-words.js), and the Chats list with
 * the bots nobody has written to folded under the chats in use (src/ui/chat-list.js).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { botDoing, jobTail, stageRef } from '../src/ui/bot-words.js'
import { chatList } from '../src/ui/chat-list.js'

const job = (more = {}) => ({ id: 'j', ref: 'LH-4', title: 'Add a lamp', stage: 'Building', minutes: 12, ...more })

test('a bot with a run going on its job says the job in every length', () => {
  const d = botDoing({ status: 'running', job: job() })
  assert.deepEqual(d, { state: 'working', short: 'Building LH-4', tag: 'Building LH-4', line: 'Building: Add a lamp', full: 'Building LH-4 Add a lamp, 12 min in' })
  // A stage that already names its job is not given the ref twice.
  assert.equal(stageRef(job({ stage: 'Checking LH-4' })), 'Checking LH-4')
  // Several jobs at once: how many, in the short places.
  const many = botDoing({ status: 'running', job: job({ stage: 'Checking LH-4' }), jobs: [job({ stage: 'Checking LH-4' }), job({ ref: 'LH-5', stage: 'Checking LH-5' })] })
  assert.equal(many.short, 'checking 2')
  assert.equal(many.line, 'checking 2')
})

test('a bot that holds a job with no run going reads Holds everywhere, and is never said to be working', () => {
  const held = botDoing({ status: 'idle', job: job({ stage: 'Holds', held: 3 }) })
  assert.equal(held.state, 'holds')
  assert.deepEqual([held.short, held.tag, held.line, held.full], ['Holds LH-4', 'Holds LH-4', 'Holds LH-4, no run going', 'Holds LH-4 Add a lamp, no run going'])
  // The manager did not say `held`, but the bot has a job and is not running: the same.
  assert.equal(botDoing({ status: 'idle', job: job({ stage: 'Holds' }) }).state, 'holds')
  assert.equal(jobTail(job({ held: 1 })), ', no run going')
  assert.equal(jobTail(job()), ', 12 min in')
  assert.equal(jobTail(job({ minutes: 0 })), '')
})

test('a free, paused or stopped bot says so, with its last job where there is room', () => {
  const last = { ref: 'LH-3', title: 'A sign', at: 1 }
  assert.deepEqual(botDoing({ status: 'idle', last }, { ago: () => '3 h' }), { state: 'free', short: 'Free', tag: 'Free, last on LH-3', line: 'Free, last on LH-3', full: 'Free. Last on LH-3 A sign, 3 h ago' })
  assert.equal(botDoing({ status: 'idle' }).full, 'Free')
  assert.equal(botDoing(null).short, 'Free')
  const resting = botDoing({ status: 'paused', resting: true, why: 'Rests until 14:00' })
  assert.deepEqual([resting.state, resting.short, resting.tag, resting.full], ['paused', 'Paused', 'Rests until 14:00', 'Rests until 14:00'])
  assert.equal(botDoing({ status: 'paused', job: job() }).short, 'Paused', 'paused comes before its job')
  assert.equal(botDoing({ status: 'error', job: job() }).line, 'Stopped on an error')
  // A run with no job of its own: a chat reply, a routine.
  assert.deepEqual([botDoing({ status: 'running' }).state, botDoing({ status: 'running' }).short], ['working', 'Working'])
})

test('the Chats list puts the chats in use first and folds the bots nobody has written to', () => {
  const row = (c) => `<r>${c.name}</r>`
  const chats = [{ name: 'A', lastMessage: { text: 'hi' } }, { name: 'B' }, { name: 'C', lastMessage: { text: 'yo' } }, { name: 'D' }]
  assert.equal(chatList(chats, row), '<r>A</r><r>C</r><details class="chat-rest"><summary>2 more you have not written to</summary><r>B</r><r>D</r></details>')
  assert.equal(chatList([{ name: 'B' }, { name: 'D' }], row), '<r>B</r><r>D</r>', 'nothing said anywhere: all listed, nothing to fold under')
  assert.equal(chatList([{ name: 'A', lastMessage: { text: 'hi' } }], row), '<r>A</r>')
  assert.equal(chatList(null, row), '')
})
