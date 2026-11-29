/**
 * Standing rules for cards (server/engine/card-rules.mjs) and the kind a card states (card-kind.mjs): the stated
 * kind is used, the card's words can only raise it to one of the owner's five; an answer given "always" is a
 * rule that answers later cards of that kind at once, marked with the rule and taken back like a default; the
 * five owner kinds never get a rule; a draft is tried on the last 30 days without writing; a removed rule stops.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { openStore } from '../server/engine/store.mjs'
import { DAY_MS, DECISION_KINDS, OWNER_KINDS, REVERSE_FOR_MS, decisionOf, kindOf } from '../server/engine/card-kind.mjs'
import { answerFor, listRules, previewRule, removeRule, saveRule } from '../server/engine/card-rules.mjs'
import { applyDefaults, digest, reverseDefault } from '../server/engine/digest.mjs'
import { saveTrack, startRequest, tickTracks, tripView } from '../server/engine/tracks.mjs'
import { createCard, createJob, putDocument, settleCard } from '../server/engine/write.mjs'

const OWNER = { user: 'local-board' }
const BOT = { agent: 'b1', run: 'r1' }
const T0 = Date.parse('2026-11-25T09:00:00Z')
const HOUR = 3600 * 1000

function yard() {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  for (const [id, name] of [['b1', 'Builder'], ['b2', 'Checker']]) store.put('agents', { id, companyId: 'co', name, status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  for (const [id, name] of [['p1', 'Lighthouse'], ['p2', 'Harbour']]) store.put('projects', { id, companyId: 'co', name, status: 'active' })
  const job = (title, more = {}) => createJob(store, 'co', { title, assigneeAgentId: 'b1', projectId: 'p1', ...more }, { now: T0, actor: OWNER })
  return { store, job }
}

const choice = (prompt, options = ['Blue (recommended)', 'Red'], more = {}) => ({
  kind: 'ask_user_questions', title: prompt,
  payload: { questions: [{ id: 'q', prompt, options: options.map((label, n) => ({ id: `o${n + 1}`, label })) }] }, ...more,
})
const yesNo = (title, more = {}) => ({ kind: 'request_confirmation', title, payload: { prompt: title, acceptLabel: 'Yes, merge it', rejectLabel: 'No, wait' }, ...more })
const ask = (store, job, body, now = T0, actor = BOT) => createCard(store, job.id, body, { now, actor })
const cardOf = (store, id) => store.object('SELECT raw FROM cards WHERE id = ?', id)
const rulesOf = (store) => listRules(store, 'co').rules
const pick = (option) => ({ answers: [{ questionId: 'q', optionIds: [option] }] })

test('the kinds a card may state: the five that are the owner\'s, the ordinary ones, and other', () => {
  assert.deepEqual(OWNER_KINDS, ['money', 'release', 'delete', 'art', 'signin'])
  assert.deepEqual(DECISION_KINDS.map(([id]) => id), ['money', 'release', 'delete', 'art', 'signin', 'merge', 'send', 'access', 'choice', 'gate', 'other'])
  assert.ok(DECISION_KINDS.every(([, words]) => words))
})

test('the stated kind is used; with none stated the card is "other"; a kind that is not on the list is refused', () => {
  const { store, job } = yard()
  const merge = ask(store, job('Lamp'), choice('Which way with the lamp branch?', undefined, { decisionKind: 'merge' }))
  assert.deepEqual([merge.decisionKind, merge.owner.decision, merge.owner.kind], ['merge', 'merge', 'default'])
  const plain = ask(store, job('Pier'), choice('Which colour for the pier?'))
  assert.deepEqual([plain.decisionKind, plain.owner.decision], [undefined, 'other'])
  // The kind may be said in the payload too, and "sign-in" is read as signin.
  const signIn = ask(store, job('Account'), choice('Which account holds the notes?', undefined, { payload: { ...choice('Which account holds the notes?').payload, decisionKind: 'Sign-in' } }))
  assert.deepEqual([signIn.decisionKind, signIn.owner.kind, signIn.owner.topic, signIn.owner.why], ['signin', 'must', 'sign-in', 'It needs your sign-in'])
  assert.throws(() => ask(store, job('Typo'), choice('Which colour for the buoy?', undefined, { decisionKind: 'mergee' })), (err) => err.status === 400 && /one of: money, release, delete, art, signin, merge, send, access, choice, gate, other/.test(err.message))
  assert.equal(store.rows('SELECT id FROM cards').length, 3, 'the refused card was not saved')
})

test('a stated owner kind is the owner\'s whatever the card\'s words or default say; nothing lowers it', () => {
  for (const kind of OWNER_KINDS) {
    const card = choice('Which colour for the lamp?', undefined, { decisionKind: kind })
    assert.deepEqual([kindOf(card).kind, decisionOf(card)], ['must', { decision: kind, stated: kind, raised: false }], kind)
    // A default on the card, or the card calling itself a default, changes nothing.
    assert.equal(kindOf({ ...card, payload: { ...card.payload, ownerKind: 'default', default: 'o1' } }).kind, 'must', kind)
  }
  const { store, job } = yard()
  const spend = ask(store, job('Font'), choice('Which font for the sign?', undefined, { decisionKind: 'money' }))
  assert.deepEqual([spend.owner.kind, spend.owner.decision, spend.owner.applyAt], ['must', 'money', null])
  assert.deepEqual(applyDefaults(store, { now: T0 + 30 * DAY_MS }), [], 'no default is ever applied to it')
})

test('the words are a safety net that only raises: an ordinary stated kind whose words name one of the five is the owner\'s', () => {
  const raised = (title, to) => assert.deepEqual([decisionOf(choice(title, undefined, { decisionKind: 'choice' })), kindOf(choice(title, undefined, { decisionKind: 'choice' })).kind], [{ decision: to, stated: 'choice', raised: true }, 'must'], title)
  raised('Buy the font licence for 49 EUR?', 'money')
  raised('Submit build 14 to the App Store for review?', 'release')
  raised('Delete the unmerged branch harbour-lamp?', 'delete')
  raised('Is this the final art for the cover?', 'art')
  raised('I need you to sign in to the store account', 'signin')
  // Words that name one of the five never turn a stated owner kind into another: the stated one stands.
  assert.deepEqual(decisionOf(choice('Buy the font licence for 49 EUR?', undefined, { decisionKind: 'release' })), { decision: 'release', stated: 'release', raised: false })
  // Ordinary words leave an ordinary kind as it was stated.
  assert.deepEqual(decisionOf(choice('Which colour for the lamp?', undefined, { decisionKind: 'choice' })), { decision: 'choice', stated: 'choice', raised: false })
})

test('"always for this kind" saves a rule, and a later card that matches is answered at once as the owner would, marked with the rule', () => {
  const { store, job } = yard()
  const first = ask(store, job('Lamp'), yesNo('Merge the lamp branch?', { decisionKind: 'merge' }))
  assert.equal(first.status, 'pending')
  const answered = settleCard(store, first.issueId, first.id, 'accept', { always: true }, { now: T0 + HOUR, actor: OWNER })
  assert.deepEqual([answered.status, answered.madeRule.kind, answered.madeRule.bot, answered.madeRule.project, answered.madeRule.answerWords], ['accepted', 'merge', 'Builder', 'Lighthouse', 'Yes'])
  assert.equal(answered.madeRule.line, 'Merging finished work, from Builder, in Lighthouse: Yes')
  assert.equal(cardOf(store, first.id).answeredByRule, undefined, 'the owner answered this one himself')
  assert.equal(cardOf(store, first.id).madeRule, undefined, 'the rule is told in the answer, not kept on the card')
  const [rule] = rulesOf(store)
  assert.deepEqual([rule.uses, rule.lastUsedAt], [0, null])

  // The owner's own answer to a card of the same kind, to compare with.
  const own = ask(store, job('Own'), yesNo('Merge the own branch?', { decisionKind: 'choice' }), T0 + 2 * HOUR)
  const byOwner = settleCard(store, own.issueId, own.id, 'accept', {}, { now: T0 + 2 * HOUR, actor: OWNER })

  store.db.exec('DELETE FROM wakes')
  const later = ask(store, job('Pier'), yesNo('Merge the pier branch?', { decisionKind: 'merge' }), T0 + 3 * HOUR)
  assert.equal(later.status, 'accepted', 'the bot that asked is given the answer in the same call')
  const stored = cardOf(store, later.id)
  // The same as the owner's answer in every field a bot or a gate reads.
  for (const field of ['status', 'result', 'resolvedByUserId', 'resolvedByAgentId']) assert.deepEqual(stored[field], byOwner[field], field)
  assert.equal(stored.resolvedAt, new Date(T0 + 3 * HOUR).toISOString())
  assert.equal(store.rows("SELECT id FROM wakes WHERE agent_id = 'b1' AND status = 'queued'").length, 1, 'the bot is woken as after the owner\'s answer')
  assert.equal(store.rows("SELECT id FROM activity WHERE action = 'issue.interaction_accepted'").length, 3)
  // The one difference: the mark that says which rule did it.
  assert.deepEqual(stored.answeredByRule, { id: rule.id, kind: 'merge', line: rule.line })
  assert.equal(stored.resolvedBy, 'rule')
  assert.deepEqual([stored.owner.rule.id, stored.owner.default.label, stored.owner.appliedAt, stored.owner.reverseUntil], [rule.id, 'Yes, merge it', new Date(T0 + 3 * HOUR).toISOString(), new Date(T0 + 3 * HOUR + REVERSE_FOR_MS).toISOString()])
  assert.equal(store.rows("SELECT id FROM activity WHERE action = 'issue.interaction_answered_by_rule'").length, 1)
  // The rule records how often and when it was last used.
  ask(store, job('Buoy'), yesNo('Merge the buoy branch?', { decisionKind: 'merge' }), T0 + 5 * HOUR)
  assert.deepEqual([rulesOf(store)[0].uses, rulesOf(store)[0].lastUsedAt], [2, new Date(T0 + 5 * HOUR).toISOString()])
})

test('a rule is for one kind, and for the bot and the project it was made for unless the owner said any', () => {
  const { store, job } = yard()
  const first = ask(store, job('Lamp'), yesNo('Merge the lamp branch?', { decisionKind: 'merge' }))
  settleCard(store, first.issueId, first.id, 'accept', { always: { bot: 'this', project: 'this' } }, { now: T0, actor: OWNER })
  const status = (title, kind, more, actor = BOT) => ask(store, job(title, more), yesNo(`${title}?`, { decisionKind: kind }), T0 + HOUR, actor).status
  assert.equal(status('Merge pier', 'merge'), 'accepted')
  assert.equal(status('Use the pier tool', 'access'), 'pending', 'another kind')
  assert.equal(status('Merge buoy', 'merge', { projectId: 'p2' }), 'pending', 'another project')
  assert.equal(status('Merge rope', 'merge', { assigneeAgentId: 'b2' }, { agent: 'b2', run: 'r2' }), 'pending', 'another bot')
  // "Any bot" in this project.
  const wide = ask(store, job('Tool'), yesNo('May the bots use the pier tool?', { decisionKind: 'access' }))
  const made = settleCard(store, wide.issueId, wide.id, 'reject', { reason: 'Not on this project', always: { bot: 'any', project: 'this' } }, { now: T0, actor: OWNER }).madeRule
  assert.deepEqual([made.botId, made.projectId, made.line], [null, 'p1', 'A tool, folder or command a bot may use, from any bot, in Lighthouse: No: Not on this project'])
  const refused = ask(store, job('Tool again', { assigneeAgentId: 'b2' }), yesNo('May Checker use the crane tool?', { decisionKind: 'access' }), T0 + HOUR, { agent: 'b2', run: 'r2' })
  assert.deepEqual([refused.status, refused.result], ['rejected', { outcome: 'rejected', reason: 'Not on this project' }])
  // The same kind, bot and project again is the rule already there with the new answer, not a second rule.
  const again = ask(store, job('Tool three', { projectId: 'p2' }), yesNo('May the bots use the winch tool?', { decisionKind: 'access' }))
  settleCard(store, again.issueId, again.id, 'accept', { always: { bot: 'any', project: 'any' } }, { now: T0, actor: OWNER })
  assert.equal(rulesOf(store).length, 3)
  // The narrowest rule answers: any bot in Lighthouse says no, any bot anywhere says yes.
  assert.equal(status('May Builder use the hoist tool', 'access'), 'rejected')
  assert.equal(status('May Builder use the hoist tool', 'access', { projectId: 'p2' }), 'accepted')
})

test('a rule repeats a choice by its label, or gives what the bot recommends; a card it cannot answer waits for the owner', () => {
  const { store, job } = yard()
  // The owner picked the recommended choice: the rule gives each later card its own recommended choice.
  const first = ask(store, job('Lamp'), choice('Which colour for the lamp?', undefined, { decisionKind: 'choice' }))
  const made = settleCard(store, first.issueId, first.id, 'respond', { ...pick('o1'), always: true }, { now: T0, actor: OWNER }).madeRule
  assert.deepEqual([made.answer, made.answerWords], [{ type: 'recommended' }, 'The answer the bot recommends'])
  const later = ask(store, job('Pier'), choice('Which wood for the pier?', ['Oak', 'Pine (recommended)'], { decisionKind: 'choice' }), T0 + HOUR)
  assert.deepEqual([later.status, later.result, later.owner.default.label], ['answered', { answers: [{ questionId: 'q', optionIds: ['o2'] }] }, 'Pine (recommended)'])
  assert.equal(ask(store, job('Rope'), choice('Which rope for the buoy?', ['Hemp', 'Nylon'], { decisionKind: 'choice' }), T0 + HOUR).status, 'pending', 'no recommended choice, so the rule has no answer')
  // The owner picked another choice: the rule gives that choice wherever a card offers it, by its words.
  const second = ask(store, job('Sign'), choice('Which way to build the sign?', ['Fast (recommended)', 'Careful'], { decisionKind: 'other' }))
  const byLabel = settleCard(store, second.issueId, second.id, 'respond', { ...pick('o2'), always: { bot: 'any', project: 'any' } }, { now: T0, actor: OWNER }).madeRule
  assert.deepEqual([byLabel.answer, byLabel.answerWords], [{ type: 'option', label: 'careful' }, 'The choice "careful"'])
  const careful = ask(store, job('Dock'), choice('Which way to build the dock?', ['Quick', 'Careful (recommended)']), T0 + HOUR)
  assert.deepEqual([careful.status, careful.result], ['answered', { answers: [{ questionId: 'q', optionIds: ['o2'] }] }])
  assert.equal(ask(store, job('Crane'), choice('Which way to build the crane?', ['Quick', 'Slow']), T0 + HOUR).status, 'pending')
  // An answer in the owner's own words, or to several questions at once, cannot be repeated by a rule: refused, and the card still waits.
  const typed = ask(store, job('Name'), choice('What is the boat called?', ['Gull (recommended)', 'Tern']))
  assert.throws(() => settleCard(store, typed.issueId, typed.id, 'respond', { answers: [{ questionId: 'q', optionIds: ['o2'], otherText: 'Heron' }], always: true }, { now: T0, actor: OWNER }), (err) => err.status === 400 && /cannot be a rule/.test(err.message))
  assert.equal(cardOf(store, typed.id).status, 'pending')
})

test('the five owner kinds, and sending or publishing, never get a rule: refused when it is made, when it is tried, and when a rule would match', () => {
  const { store, job } = yard()
  for (const kind of [...OWNER_KINDS, 'send']) {
    const card = ask(store, job(`A ${kind} card`), yesNo(`Go on with the ${kind} step for the lamp?`, { decisionKind: kind, payload: { prompt: 'Go on?', default: 'accept' } }))
    assert.throws(() => settleCard(store, card.issueId, card.id, 'accept', { always: true }, { now: T0, actor: OWNER }), (err) => err.status === 403 && /No rule can answer a card about money/.test(err.message), kind)
    assert.equal(cardOf(store, card.id).status, 'pending', `${kind}: the refused answer left the card waiting`)
    assert.throws(() => saveRule(store, { companyId: 'co', kind, botId: null, projectId: null, answer: { type: 'accept' } }, { now: T0, actor: OWNER }), (err) => err.status === 403, kind)
    assert.throws(() => previewRule(store, 'co', { kind, answer: { type: 'accept' } }, { now: T0, actor: OWNER }), (err) => err.status === 403, kind)
    assert.throws(() => previewRule(store, 'co', { jobId: card.issueId, cardId: card.id, verb: 'accept' }, { now: T0, actor: OWNER }), (err) => err.status === 403, kind)
    // The card can still be answered the ordinary way.
    assert.equal(settleCard(store, card.issueId, card.id, 'accept', {}, { now: T0, actor: OWNER }).status, 'accepted')
  }
  assert.deepEqual(rulesOf(store), [])
  // A rule that was written into the store by hand for one of the five answers nothing.
  store.put('card_rules', { id: 'forged', companyId: 'co', kind: 'money', botId: null, projectId: null, answer: { type: 'accept' }, uses: 0, createdAt: new Date(T0).toISOString(), removedAt: null })
  const spend = ask(store, job('Font'), yesNo('Go on with the font?', { decisionKind: 'money' }), T0 + HOUR)
  assert.equal(spend.status, 'pending')
  // A card that states an ordinary kind but whose words are about money is the owner's: the rule for its stated kind does not answer it.
  saveRule(store, { companyId: 'co', kind: 'merge', botId: null, projectId: null, answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  assert.equal(ask(store, job('Plain merge'), yesNo('Merge the rope branch?', { decisionKind: 'merge' }), T0 + HOUR).status, 'accepted')
  const dressed = ask(store, job('Dressed up'), yesNo('Merge the branch and buy the font licence for 49 EUR?', { decisionKind: 'merge' }), T0 + HOUR)
  assert.deepEqual([dressed.status, dressed.owner.kind, dressed.owner.decision], ['pending', 'must', 'money'])
  assert.throws(() => settleCard(store, dressed.issueId, dressed.id, 'accept', { always: true }, { now: T0 + HOUR, actor: OWNER }), (err) => err.status === 403)
  // A card the engine keeps for the owner's own answer is never answered by a rule, and cannot make one.
  const own = ask(store, job('Kept'), yesNo('Merge the keel branch?', { decisionKind: 'merge', ownerKind: 'must', mustWhy: 'It uses your own account' }), T0 + HOUR)
  assert.equal(own.status, 'pending')
  assert.throws(() => settleCard(store, own.issueId, own.id, 'accept', { always: true }, { now: T0 + HOUR, actor: OWNER }), (err) => err.status === 403 && /waits for your own answer/.test(err.message))
})

test('only the owner makes, tries and removes a rule: a bot is refused', () => {
  const { store, job } = yard()
  const rule = saveRule(store, { companyId: 'co', kind: 'merge', answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  assert.throws(() => saveRule(store, { companyId: 'co', kind: 'access', answer: { type: 'accept' } }, { now: T0, actor: BOT }), (err) => err.status === 403)
  assert.throws(() => removeRule(store, rule.id, { now: T0, actor: BOT }), (err) => err.status === 403)
  assert.throws(() => previewRule(store, 'co', { kind: 'merge', answer: { type: 'accept' } }, { now: T0, actor: BOT }), (err) => err.status === 403)
  const card = ask(store, job('Tool'), yesNo('May Builder use the pier tool?', { decisionKind: 'access' }))
  assert.throws(() => settleCard(store, card.issueId, card.id, 'accept', { always: true }, { now: T0, actor: BOT }), (err) => err.status === 403)
  assert.equal(rulesOf(store).length, 1)
  // A rule needs a kind from the list and an answer it can give.
  assert.throws(() => saveRule(store, { companyId: 'co', kind: 'whatever', answer: { type: 'accept' } }, { now: T0, actor: OWNER }), (err) => err.status === 400)
  assert.throws(() => saveRule(store, { companyId: 'co', kind: 'merge', answer: { type: 'maybe' } }, { now: T0, actor: OWNER }), (err) => err.status === 400)
  assert.throws(() => saveRule(store, { companyId: 'co', kind: 'merge', botId: 'nobody', answer: { type: 'accept' } }, { now: T0, actor: OWNER }), (err) => err.status === 404)
})

test('an answer a rule gave is taken back like a default: the card is open again as the owner\'s, the bot is told, and the rule does not answer it again', () => {
  const { store, job } = yard()
  const rule = saveRule(store, { companyId: 'co', kind: 'merge', botId: null, projectId: null, answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  const j = job('Pier')
  const card = ask(store, j, yesNo('Merge the pier branch?', { decisionKind: 'merge' }), T0 + HOUR)
  assert.equal(card.status, 'accepted')
  const before = store.rows('SELECT id FROM comments WHERE job_id = ?', j.id).length
  const back = reverseDefault(store, j.id, card.id, { now: T0 + 2 * DAY_MS, actor: OWNER })
  assert.deepEqual([back.status, back.result, back.owner.kind, back.owner.why, back.answeredByRule, back.owner.rule], ['pending', null, 'must', 'You took back the answer a rule gave', null, null])
  assert.deepEqual([back.owner.reversedAnswer, back.owner.reversedRule.id], ['Yes, merge it', rule.id])
  const told = store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY created_at', j.id)
  assert.equal(told.length, before + 1)
  assert.match(told.at(-1).body, /took back the answer that a standing rule gave to "Merge the pier branch\?" \(Yes, merge it\)\. Stop acting on it/)
  // It waits for the owner alone; the bot's same question again is the same open card, not one the rule answers.
  const again = ask(store, j, yesNo('Merge the pier branch?', { decisionKind: 'merge' }), T0 + 3 * DAY_MS)
  assert.deepEqual([again.id, again.status, again.asked], [card.id, 'pending', 2])
  // After seven days the engine no longer takes it back.
  const late = ask(store, job('Buoy'), yesNo('Merge the buoy branch?', { decisionKind: 'merge' }), T0 + HOUR)
  assert.throws(() => reverseDefault(store, late.issueId, late.id, { now: T0 + HOUR + REVERSE_FOR_MS + 1, actor: OWNER }), /seven days to take this answer back are over/)
})

test('a draft rule is tried on the last 30 days before it is saved: how many cards, the newest few, and nothing written', () => {
  const { store, job } = yard()
  const titles = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']
  // Seven merge cards over the last week, one from 40 days ago, one of another kind, one from another bot.
  titles.forEach((n, i) => ask(store, job(`Merge ${n}`), yesNo(`Merge branch ${n}?`, { decisionKind: 'merge' }), T0 - (7 - i) * DAY_MS))
  ask(store, job('Old'), yesNo('Merge the old branch?', { decisionKind: 'merge' }), T0 - 40 * DAY_MS)
  ask(store, job('Tool'), yesNo('May Builder use the pier tool?', { decisionKind: 'access' }), T0 - DAY_MS)
  ask(store, job('Other bot', { assigneeAgentId: 'b2' }), yesNo('Merge the rope branch?', { decisionKind: 'merge' }), T0 - DAY_MS, { agent: 'b2', run: 'r2' })
  ask(store, job('Spend'), yesNo('Merge and pay for the font, 49 EUR?', { decisionKind: 'merge' }), T0 - DAY_MS)
  const snapshot = () => JSON.stringify([store.rows('SELECT id, status, raw FROM cards ORDER BY id'), store.rows('SELECT * FROM card_rules'), store.rows('SELECT id FROM activity'), store.rows('SELECT id FROM wakes')])
  const was = snapshot()
  const out = previewRule(store, 'co', { kind: 'merge', botId: 'b1', projectId: null, answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  assert.deepEqual([out.days, out.count, out.cards.length], [30, 7, 5])
  assert.deepEqual(out.cards.map((c) => c.title), ['Merge branch seven?', 'Merge branch six?', 'Merge branch five?', 'Merge branch four?', 'Merge branch three?'], 'the newest first')
  assert.deepEqual([out.cards[0].job, out.cards[0].answer, out.cards[0].askedAt], ['LH-7', 'Yes, merge it', new Date(T0 - DAY_MS).toISOString()])
  assert.deepEqual([out.rule.id, out.rule.line], ['', 'Merging finished work, from Builder, in any project: Yes'])
  assert.equal(previewRule(store, 'co', { kind: 'merge', answer: { type: 'accept' } }, { now: T0, actor: OWNER }).count, 8, 'any bot')
  assert.throws(() => previewRule(store, 'co', { kind: 'send', answer: { type: 'accept' } }, { now: T0, actor: OWNER }), (err) => err.status === 403, 'sending is never a rule')
  // The same try, made from the answer the owner is about to give to a card.
  const open = store.objects("SELECT raw FROM cards WHERE status = 'pending' ORDER BY created_at DESC").find((c) => c.title === 'Merge branch seven?')
  const fromCard = previewRule(store, 'co', { jobId: open.issueId, cardId: open.id, verb: 'accept', always: { bot: 'this', project: 'any' } }, { now: T0, actor: OWNER })
  assert.deepEqual([fromCard.count, fromCard.rule.botId, fromCard.rule.projectId], [7, 'b1', null])
  assert.equal(snapshot(), was, 'a try writes nothing')
  assert.deepEqual(rulesOf(store), [])
})

test('rules are listed, and a removed rule stops at once while the cards it answered stay answered', () => {
  const { store, job } = yard()
  const rule = saveRule(store, { companyId: 'co', kind: 'merge', botId: 'b1', projectId: 'p1', answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  saveRule(store, { companyId: 'co', kind: 'access', answer: { type: 'reject', reason: 'Ask each time' } }, { now: T0 + 1000, actor: OWNER })
  const answered = ask(store, job('Pier'), yesNo('Merge the pier branch?', { decisionKind: 'merge' }), T0 + HOUR)
  const listed = listRules(store, 'co')
  assert.deepEqual(listed.rules.map((r) => [r.kind, r.bot, r.project, r.answerWords, r.uses]), [['access', '', '', 'No: Ask each time', 0], ['merge', 'Builder', 'Lighthouse', 'Yes', 1]])
  assert.deepEqual(listed.kinds.filter((k) => !k.rule).map((k) => k.id), [...OWNER_KINDS, 'send'], 'the list says which kinds can never have a rule')
  assert.deepEqual(removeRule(store, rule.id, { now: T0 + 2 * HOUR, actor: OWNER }), { ok: true, id: rule.id })
  assert.deepEqual(rulesOf(store).map((r) => r.kind), ['access'])
  assert.equal(ask(store, job('Buoy'), yesNo('Merge the buoy branch?', { decisionKind: 'merge' }), T0 + 2 * HOUR + 1).status, 'pending', 'the next card waits for the owner')
  assert.deepEqual([cardOf(store, answered.id).status, cardOf(store, answered.id).answeredByRule.id], ['accepted', rule.id], 'the card it answered stays answered')
  assert.equal(answerFor(store.object('SELECT raw FROM card_rules WHERE id = ?', rule.id), answered, store.object('SELECT raw FROM jobs WHERE id = ?', answered.issueId)), null)
  assert.throws(() => removeRule(store, rule.id, { now: T0 + 3 * HOUR, actor: OWNER }), (err) => err.status === 404)
  // An answer it gave can still be taken back after the rule is gone.
  assert.equal(reverseDefault(store, answered.issueId, answered.id, { now: T0 + 3 * HOUR, actor: OWNER }).status, 'pending')
})

test('the digest says which cards a rule answered, with the rule, beside the ones answered by default', () => {
  const { store, job } = yard()
  const rule = saveRule(store, { companyId: 'co', kind: 'merge', answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  const byRule = ask(store, job('Pier'), yesNo('Merge the pier branch?', { decisionKind: 'merge' }), T0 + HOUR)
  const byDefault = ask(store, job('Lamp'), choice('Which colour for the lamp?'), T0)
  applyDefaults(store, { now: T0 + DAY_MS })
  const view = digest(store, 'co', { now: T0 + DAY_MS + HOUR })
  assert.equal(view.appliedCount, 2)
  const ruled = view.applied.find((a) => a.id === byRule.id)
  assert.deepEqual([ruled.by, ruled.rule.id, ruled.rule.line, ruled.answer, ruled.canReverse, ruled.job], ['rule', rule.id, 'Merging finished work, from any bot, in any project: Yes', 'Yes, merge it', true, 'LH-1'])
  const usual = view.applied.find((a) => a.id === byDefault.id)
  assert.deepEqual([usual.by, usual.rule], ['default', undefined])
  assert.equal(view.waiting, 0, 'a card a rule answered does not wait')
})

/** A gate between two bot steps, and one before a script (its yes cannot be undone, so it is the owner's). */
const GATED = {
  key: 'gated', inputs: ['brief'], delivers: 'nothing',
  steps: [
    { id: 'draft', kind: 'bot', bot: 'Builder', needs: ['brief'], leaves: ['report'] },
    { id: 'look', kind: 'gate', title: 'A look at the draft', words: 'The draft is ready. Go on to the polish?' },
    { id: 'polish', kind: 'bot', bot: 'Builder', needs: ['report'], leaves: ['report'] },
    { id: 'send', kind: 'gate', title: 'Send it?', words: 'The polished text is ready to send.' },
    { id: 'post', kind: 'script', command: 'post it', timeoutSec: 60 },
  ],
  lines: [
    { from: 'draft', to: 'look', on: 'always' }, { from: 'look', to: 'polish', on: 'pass' },
    { from: 'polish', to: 'send', on: 'always' }, { from: 'send', to: 'post', on: 'pass' }, { from: 'post', to: 'send', on: 'fail' },
  ],
}

test('a track\'s gate states the kind "gate": a rule for gates passes a gate the engine can take back, and never one before a script', async () => {
  const { store } = yard()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-card-rules-'))
  saveRule(store, { companyId: 'co', kind: 'gate', answer: { type: 'accept' } }, { now: T0, actor: OWNER })
  saveTrack(store, 'co', GATED, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'gated', title: 'Harbour notice', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const io = { startKeeper() { throw new Error('the script must not start') }, alive: () => false }
  const tick = (now) => tickTracks(store, { dataDir, io, now })
  const tripId = () => store.row('SELECT id FROM trips').id
  const finish = (stepId) => {
    const jobId = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status = 'working'", tripId(), stepId)[0].jobId
    putDocument(store, jobId, 'report', { body: 'The notice, drafted.' }, { now: T0, actor: { agent: 'b1' } })
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', jobId), status: 'done' })
  }
  await tick(T0 + 1000)
  finish('draft')
  await tick(T0 + 2000)
  // The gate's card was answered by the rule as it was made, and the trip goes on by itself.
  const look = store.objects('SELECT raw FROM cards')[0]
  assert.deepEqual([look.decisionKind, look.status, look.answeredByRule.kind], ['gate', 'accepted', 'gate'])
  await tick(T0 + 3000)
  assert.equal(tripView(store, tripId()).current, 'polish')
  // The gate before the script is the owner's: the rule leaves it waiting.
  finish('polish')
  await tick(T0 + 4000)
  await tick(T0 + 5000)
  const send = store.objects("SELECT raw FROM cards WHERE status = 'pending'")
  assert.deepEqual(send.map((c) => [c.owner.kind, c.answeredByRule]), [['must', undefined]])
  assert.equal(tripView(store, tripId()).current, 'send')
})

test('the engine lists rules, tries a draft, removes a rule and takes an answer "always" on its own paths', async () => {
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-card-rules-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body) => engine.handle({ method, url, body })
  const id = (await call('GET', '/api/companies')).body[0].id
  const job = (await call('POST', `/api/companies/${id}/issues`, { title: 'Lamp' })).body
  const made = await call('POST', `/api/issues/${job.id}/interactions`, yesNo('Merge the lamp branch?', { decisionKind: 'merge' }))
  assert.deepEqual([made.status, made.body.decisionKind, made.body.status], [201, 'merge', 'pending'])
  assert.equal((await call('POST', `/api/issues/${job.id}/interactions`, yesNo('Merge the lamp branch?', { decisionKind: 'nonsense' }))).status, 400)
  const tried = await call('POST', `/api/companies/${id}/card-rules/preview`, { jobId: job.id, cardId: made.body.id, verb: 'accept', always: { bot: 'any', project: 'any' } })
  assert.deepEqual([tried.status, tried.body.count, tried.body.cards[0].title, tried.body.rule.kind], [200, 1, 'Merge the lamp branch?', 'merge'])
  assert.deepEqual((await call('GET', `/api/companies/${id}/card-rules`)).body.rules, [], 'a try saved nothing')
  assert.equal((await call('POST', `/api/companies/${id}/card-rules/preview`, { kind: 'money', answer: { type: 'accept' } })).status, 403)
  const answered = await call('POST', `/api/issues/${job.id}/interactions/${made.body.id}/accept`, { always: { bot: 'any', project: 'any' } })
  assert.deepEqual([answered.status, answered.body.status, answered.body.madeRule.kind], [200, 'accepted', 'merge'])
  const listed = (await call('GET', `/api/companies/${id}/card-rules`)).body
  assert.deepEqual(listed.rules.map((r) => [r.kind, r.uses]), [['merge', 0]])
  assert.equal(listed.kinds.length, DECISION_KINDS.length)
  const next = await call('POST', `/api/issues/${job.id}/interactions`, yesNo('Merge the pier branch?', { decisionKind: 'merge' }))
  assert.deepEqual([next.body.status, next.body.answeredByRule.id], ['accepted', listed.rules[0].id])
  // A money card answered "always" is refused whole.
  const spend = await call('POST', `/api/issues/${job.id}/interactions`, yesNo('Go on with the font?', { decisionKind: 'money' }))
  const refused = await call('POST', `/api/issues/${job.id}/interactions/${spend.body.id}/accept`, { always: true })
  assert.equal(refused.status, 403)
  assert.match(refused.body.error, /No rule can answer a card about money/)
  assert.equal((await call('GET', `/api/issues/${job.id}/interactions`)).body.find((c) => c.id === spend.body.id).status, 'pending')
  const gone = await call('DELETE', `/api/card-rules/${listed.rules[0].id}`)
  assert.deepEqual([gone.status, gone.body], [200, { ok: true, id: listed.rules[0].id }])
  assert.equal((await call('DELETE', `/api/card-rules/${listed.rules[0].id}`)).status, 404)
  assert.equal((await call('POST', `/api/issues/${job.id}/interactions`, yesNo('Merge the buoy branch?', { decisionKind: 'merge' }))).body.status, 'pending')
  await engine.stop()
})
