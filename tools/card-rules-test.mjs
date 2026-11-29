/** Standing rules on the phone (src/cardRules.ts): the answers a card offers for a rule, the ask, and a try's lines. */
import assert from 'node:assert/strict'
import { NO_PICKS, alwaysPicks, ruleAsk, tryLines } from '../src/cardRules.ts'

const rule = { kind: 'merge', words: 'Merging finished work' }
const confirm = { id: 'c1', kind: 'confirm', title: 'Merge the lamp branch?', prompt: '', accept: 'Yes, merge it', reject: 'No, wait', rule }
const choice = { id: 'c2', kind: 'choice', title: 'Which colour?', rule: { kind: 'choice', words: 'A choice between ways to do the work' }, items: [{ id: 'q', prompt: 'Which colour?', multiple: false, required: true, options: [{ id: 'o1', label: 'Blue (recommended)', hint: '' }, { id: 'o2', label: 'Red', hint: '' }] }] }

// A yes-or-no card offers its yes and its no.
assert.deepEqual(alwaysPicks(confirm), [{ label: 'Yes, merge it', verb: 'accept' }, { label: 'No, wait', verb: 'reject' }])
// A question that asks one thing offers each choice.
assert.deepEqual(alwaysPicks(choice), [
  { label: 'Blue (recommended)', verb: 'respond', answers: [{ questionId: 'q', optionIds: ['o1'] }] },
  { label: 'Red', verb: 'respond', answers: [{ questionId: 'q', optionIds: ['o2'] }] },
])
// A card the server gave no rule to offer (one of the five the owner answers himself) offers nothing.
assert.deepEqual(alwaysPicks({ ...confirm, rule: undefined }), [])
assert.deepEqual(alwaysPicks({ ...choice, rule: undefined }), [])
// Several questions, or several picks in one, cannot be one answer.
assert.deepEqual(alwaysPicks({ ...choice, items: [choice.items[0], { ...choice.items[0], id: 'q2' }] }), [])
assert.deepEqual(alwaysPicks({ ...choice, items: [{ ...choice.items[0], multiple: true }] }), [])
assert.match(NO_PICKS, /more than one thing/)

// The ask for the door carries the card, the answer and whose cards the rule is for.
assert.deepEqual(ruleAsk('j1', 'c1', alwaysPicks(confirm)[0], { bot: 'this', project: 'any' }), { jobId: 'j1', cardId: 'c1', verb: 'accept', always: { bot: 'this', project: 'any' } })
assert.deepEqual(ruleAsk('j1', 'c2', alwaysPicks(choice)[1], { bot: 'any', project: 'any' }), { jobId: 'j1', cardId: 'c2', verb: 'respond', answers: [{ questionId: 'q', optionIds: ['o2'] }], always: { bot: 'any', project: 'any' } })

// A try, as lines: the newest cards, then how many more.
const found = { rule: {}, days: 30, count: 7, line: 'It would have answered 7 cards in the last 30 days.', cards: [{ id: 'a', jobId: 'j', job: 'LH-7', title: 'Merge branch seven?', askedAt: '', answer: 'Yes, merge it' }, { id: 'b', jobId: 'k', job: '', title: 'Merge branch six?', askedAt: '', answer: 'Yes, merge it' }] }
assert.deepEqual(tryLines(found), ['LH-7 · Merge branch seven?: Yes, merge it', 'Merge branch six?: Yes, merge it', 'and 5 more'])
assert.deepEqual(tryLines({ ...found, count: 2 }), ['LH-7 · Merge branch seven?: Yes, merge it', 'Merge branch six?: Yes, merge it'])
assert.deepEqual(tryLines({ ...found, count: 0, cards: [] }), [])

console.log('card-rules-test: ok')
