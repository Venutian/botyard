import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asScript, careNote, careOf, goalInput, goalNote, parseCare, planOf, readGoal, shipStanding, withCare, writeGoal } from '../server/lib/goal.mjs'

// A project's goal lives in its description in the engine, where Lead reads it (setup-bots.py, GOALS).
const HARBOUR = 'Harbour, a medieval settlement game (three.js). GOAL (owner, 11 Nov 2026): production ready; the crew works on it until it is. OPEN NOW: M9 waits on the owner\'s ruling.'
const NIGHT = 'Being built by the free crew. GOAL: Quay story app. DONE WHEN Phase 1: 3 nights play. FIRST: story format. PARKED: Claude, shop.'

test('a goal is read out of a project description in its marked parts', () => {
  const g = readGoal(HARBOUR)
  assert.equal(g.about, 'Harbour, a medieval settlement game (three.js).')
  assert.equal(g.goal, 'production ready; the crew works on it until it is.')
  assert.equal(g.open, "M9 waits on the owner's ruling.")
  assert.equal(g.setBy, 'owner, 11 Nov 2026')
  const n = readGoal(NIGHT)
  assert.deepEqual([n.goal, n.doneWhen, n.first, n.parked], ['Quay story app.', 'Phase 1: 3 nights play.', 'story format.', 'Claude, shop.'])
})

test('a description with no marks is all about the project, with no goal', () => {
  assert.deepEqual(readGoal('Throwaway tests'), { about: 'Throwaway tests', goal: '', doneWhen: '', shipBy: '', care: '', first: '', parked: '', open: '', setBy: '' })
  assert.equal(readGoal(null).goal, '')
})

test('the owner\'s edit is written the way Lead writes it, keeping his OPEN NOW line', () => {
  const was = readGoal(HARBOUR)
  const text = writeGoal({ ...was, goal: 'Ship M9 to M15', doneWhen: 'a fresh critic scores none below 6' }, { now: new Date('2026-11-12T12:00:00Z') })
  assert.equal(text, "Harbour, a medieval settlement game (three.js). GOAL (owner, 12 Nov 2026): Ship M9 to M15 DONE WHEN: a fresh critic scores none below 6 OPEN NOW: M9 waits on the owner's ruling.")
  const back = readGoal(text)
  assert.equal(back.goal, 'Ship M9 to M15')
  assert.equal(back.doneWhen, 'a fresh critic scores none below 6')
})

test('removing the goal leaves only what the project is', () => {
  assert.equal(writeGoal({ about: 'Throwaway tests', goal: '' }), 'Throwaway tests')
})

test('what the owner sends is plain text within each field\'s length', () => {
  assert.deepEqual(goalInput({ goal: '  two\n lines ', extra: 'x' }), { goal: 'two lines' }, 'a field not sent is left out, so the save keeps it')
  assert.throws(() => goalInput({ goal: 'x'.repeat(1501) }), /limited to 1500/)
})

test('Lead is told the new goal in words he acts on', () => {
  const note = goalNote('Harbour', { goal: 'Ship it', doneWhen: 'tests pass' })
  assert.match(note, /changed the goal of Harbour/)
  assert.match(note, /GOAL: Ship it/)
  assert.match(note, /brief its next step/)
  assert.match(goalNote('Harbour', { goal: '' }), /no goal now/)
})

test('a plan is the Plan job\'s goal and Lead\'s last PLAN report', () => {
  const plan = planOf({ id: 'i', title: 'Plan: Lighthouse rows', status: 'done', updatedAt: '2026-11-11T22:46:38Z', description: '# Goal: x\n\nGOAL: rows 1 and 50 pass. DONE WHEN (by script): 90 or less.' },
    [{ body: 'PLAN: first one\n\nSTEPS:\n1. a' }, { body: 'thanks' }])
  assert.equal(plan.title, 'Lighthouse rows')
  assert.equal(plan.goal, 'rows 1 and 50 pass.')
  assert.match(plan.report, /^PLAN: first one/)
  assert.equal(planOf(null), null)
})

test('SHIP BY is read as a date, written back after DONE WHEN, and says how many days are left', () => {
  const g = readGoal('A game. GOAL (owner, 6 Dec 2026): ship it. DONE WHEN: 0 rows fail. SHIP BY: 2027-01-20 (the test stop line) FIRST: row 42.')
  assert.equal(g.shipBy, '2027-01-20')
  assert.equal(g.first, 'row 42.')
  assert.match(writeGoal({ ...g, goal: 'ship it' }, { now: new Date('2026-12-06') }), /DONE WHEN: 0 rows fail\. SHIP BY: 2027-01-20 FIRST: row 42\./)
  assert.deepEqual(shipStanding(g, new Date('2027-01-10T12:00:00Z')), { shipBy: '2027-01-20', daysLeft: 11, overdue: false })
  assert.equal(shipStanding(g, new Date('2027-02-01T00:00:00Z')).overdue, true)
  assert.equal(shipStanding(readGoal('GOAL: x')), null)
})

test('a ship date that is not a date is refused', () => {
  assert.throws(() => goalInput({ shipBy: 'next month' }), /YYYY-MM-DD/)
  assert.equal(goalInput({ shipBy: '2027-01-20' }).shipBy, '2027-01-20')
})

test('the care level is a mark of its own: read, written, checked', () => {
  const g = readGoal('Site. GOAL: fast. DONE WHEN: Lighthouse 90. SHIP BY: 2026-12-27 CARE: watch every 3 days FIRST: x')
  assert.equal(g.care, 'watch every 3 days')
  assert.equal(g.doneWhen, 'Lighthouse 90.')
  assert.deepEqual(parseCare(g.care), { level: 'watch', every: 3 })
  assert.deepEqual(parseCare('Watch'), { level: 'watch', every: 7 })
  assert.equal(parseCare('urgent'), null)
  assert.equal(readGoal('CARE: whatever').care, '', 'a word it does not know is no level')
  assert.match(writeGoal({ ...g, goal: 'faster' }, { now: new Date('2026-12-08T12:00:00Z') }), /SHIP BY: 2026-12-27 CARE: watch every 3 days FIRST: x$/)
  assert.deepEqual(goalInput({ care: 'keep' }), { care: 'keep' })
  assert.deepEqual(goalInput({ care: 'watch', careEvery: 14 }), { care: 'watch every 14 days' })
  assert.deepEqual(goalInput({ care: '' }), { care: '' })
  assert.throws(() => goalInput({ care: 'loud' }), /Care is one of build, keep, watch, frozen/)
})

test('a save that keeps the goal keeps who set it', () => {
  const g = readGoal('GOAL (Lead, 1 Dec 2026): fast. DONE WHEN: 90.')
  assert.match(writeGoal({ ...g, doneWhen: '95.' }, { setBy: g.setBy }), /^GOAL \(Lead, 1 Dec 2026\): fast\. DONE WHEN: 95\.$/)
})

test('changing only the care touches only its mark, line breaks and all', () => {
  const was = 'Idea. GOAL: one sale. DONE WHEN: EUR 500 paid\nMONEY: EUR 50\nOPEN NOW: mail out'
  const now = withCare(was, 'watch')
  assert.equal(now, `${was}\nCARE: watch`)
  assert.equal(withCare(now, 'frozen'), `${was}\nCARE: frozen`)
  assert.equal(withCare(now, ''), was)
  assert.equal(withCare('A CARE: keep. FIRST: z', 'build'), 'A FIRST: z\nCARE: build')
})

test('with no mark the level is build, and a done-looking project is proposed a quieter one', () => {
  assert.deepEqual(careOf(readGoal('GOAL: x. DONE WHEN: Lighthouse 90.')), { level: 'build', every: 0, set: false, proposed: '', why: '' })
  assert.equal(careOf(readGoal('DONE WHEN: none; the build path is proven. Completed.')).proposed, 'keep', 'nothing to check: keep, not watch')
  assert.equal(careOf(readGoal('DONE WHEN: the scores are met and stay so.')).proposed, 'watch')
  assert.equal(careOf(readGoal('GOAL: x. DONE WHEN: Lighthouse 90.'), { status: 'completed' }).proposed, 'watch')
  assert.equal(careOf(readGoal('GOAL: app. DONE WHEN: parked until the game ships. PARKED: everything.')).proposed, 'frozen')
  assert.deepEqual(careOf(readGoal('DONE WHEN: none. CARE: build')), { level: 'build', every: 0, set: true, proposed: '', why: '' }, 'a level the owner set is not second-guessed')
})

test('the lead is told what a care level means for him', () => {
  assert.match(careNote('Site', 'watch'), /^Site is now at care level watch\. It is done: plan nothing for it\. A script checks it/)
  assert.match(careNote('Site', 'build'), /back to build/)
  assert.match(goalNote('Site', { goal: 'g', care: 'keep' }), /CARE: keep\. It is done/)
})

test('the studio notes carry the script mark, so they never count as the owner speaking (NGE-6698)', () => {
  assert.match(asScript(careNote('Site', 'watch')), /^Site is now at care level watch[\s\S]*<!-- ngen-script: /) // release-check: allow
})
