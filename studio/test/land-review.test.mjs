/** The look at the whole change before it lands (docs/diff-review.md): off, the owner's card, or the ruler's read. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { putDocument } from '../server/engine/write.mjs'
import { saveRule } from '../server/engine/card-rules.mjs'
import { kindOf, ruleKindOf } from '../server/engine/card-kind.mjs'
import { BUILD_TRACK, answerGate, checkTrack, commentsNote, onlyIfMet, saveTrack, startRequest, tickTracks, tripView, tripWork } from '../server/engine/tracks.mjs'

const OWNER = { user: 'local-board' }
const T0 = Date.parse('2026-12-01T12:00:00Z')

function yard() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-review-'))
  const repo = path.join(dataDir, 'repo')
  fs.mkdirSync(repo)
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  for (const [id, name] of [['b1', 'Builder'], ['r1', 'Ruler']]) store.put('agents', { id, companyId: 'co', name, status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: repo, isPrimary: true })
  return { store, dataDir }
}

function fakeIo() {
  const ran = []
  return {
    ran,
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      const line = spec.args.at(-1)
      ran.push(line)
      if (spec.env.BOTYARD_STEP_OUT) fs.writeFileSync(spec.env.BOTYARD_STEP_OUT, JSON.stringify({ leaves: line === 'land it' ? { commit: spec.env.BOTYARD_IN_COMMIT } : {} }))
      fs.writeFileSync(spec.logFile, '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode: 0, timedOut: false }))
      return 1
    },
    alive: () => false,
    inMain: async () => true,
  }
}

function botDoes(store, jobId, docs, now) {
  for (const [key, body] of Object.entries(docs)) putDocument(store, jobId, key, { body }, { now, actor: { agent: 'x' } })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', jobId), status: 'done' })
}
const workingJob = (store, tripId, stepId) => store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status = 'working'", tripId, stepId)[0]?.jobId
const saidOn = (store, jobId) => [store.object('SELECT raw FROM jobs WHERE id = ?', jobId)?.description || '', ...store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', jobId).map((c) => c.body)].join('\n')

// The built-in track's last part, small: the build, the tests, the two looks (each for one setting) and the landing.
const LOOK = {
  key: 'look', inputs: ['brief'], optional: ['land_review'], defaults: { land_review: '' },
  steps: [
    { id: 'build', kind: 'bot', bot: 'Builder', title: 'Build', needs: ['brief'], leaves: ['commit'] },
    { id: 'tests', kind: 'script', title: 'Tests', command: 'run tests', needs: ['commit'] },
    BUILD_TRACK.steps.find((s) => s.id === 'look-rule'),
    BUILD_TRACK.steps.find((s) => s.id === 'look'),
    { id: 'land', kind: 'script', title: 'Land in main', command: 'land it', needs: ['commit'], leaves: ['commit'] },
  ],
  lines: [
    { from: 'build', to: 'tests', on: 'pass' }, { from: 'build', to: 'look', on: 'fail' },
    { from: 'tests', to: 'look-rule', on: 'pass' }, { from: 'tests', to: 'look', on: 'fail' },
    { from: 'look-rule', to: 'look', on: 'pass' }, { from: 'look-rule', to: 'build', on: 'fail', rounds: 2, then: 'look' },
    { from: 'look', to: 'land', on: 'pass' },
    { from: 'land', to: 'look', on: 'fail' },
  ],
}

async function toLook(landReview, setup = () => {}) {
  const { store, dataDir } = yard()
  const io = fakeIo()
  saveTrack(store, 'co', { ...LOOK, defaults: { land_review: '' }, steps: LOOK.steps.map((s) => (s.id === 'look-rule' ? { ...s, bot: 'Ruler', orBot: undefined } : s)) }, { now: T0, actor: OWNER })
  setup(store)
  const request = startRequest(store, 'co', { track: 'look', title: 'Lamp colour', projectId: 'p1', inputs: { brief: 'Make the lamp amber', land_review: landReview } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  const buildJob = workingJob(store, tripId, 'build')
  botDoes(store, buildJob, { commit: 'abc1234def' }, T0 + 1500)
  await tick(2)
  await tick(3)
  return { store, io, tripId, request, tick, buildJob }
}

test('with no land_review the looks are skipped and the work lands as before', async () => {
  const { store, io, tripId } = await toLook('')
  const view = tripView(store, tripId)
  assert.equal(view.status, 'done')
  assert.deepEqual(io.ran, ['run tests', 'land it'])
  assert.equal(store.rows('SELECT id FROM cards').length, 0)
  assert.match(view.steps.find((s) => s.id === 'look').latest.snapshot.summary, /Not run: land_review is not owner/)
})

test('land_review=owner: a merge card with the diff waits; approve lands it', async () => {
  const { store, io, tripId, tick } = await toLook('owner')
  assert.equal(tripView(store, tripId).current, 'look')
  const card = store.object("SELECT raw FROM cards WHERE status = 'pending'")
  assert.equal(card.decisionKind, 'merge')
  assert.match(card.title, /^Ready to land: /)
  assert.deepEqual(card.payload.diffReview, { tripId, commit: 'abc1234def' })
  assert.equal(card.payload.acceptLabel, 'Approve and land')
  assert.equal(card.payload.rejectLabel, 'Send back to build')
  // Nobody's yes is applied by itself, and a standing rule may still answer it.
  assert.equal(kindOf(card).kind, 'must')
  assert.equal(kindOf(card).topic, 'no-default')
  assert.equal(ruleKindOf(card), 'merge')
  // What the review sheet reads: the commit, the folder and main to compare in, the brief, the checks, the gate.
  const work = tripWork(store, tripId)
  assert.equal(work.commit, 'abc1234def')
  assert.equal(work.main, 'main')
  assert.ok(work.folder.endsWith('repo'))
  assert.equal(work.brief, 'Make the lamp amber')
  assert.deepEqual(work.gate, { step: 'look', title: 'Look at the change', landReview: true, cardId: card.id, backTo: 'build' })
  assert.deepEqual(work.checks.map((c) => [c.id, c.state]), [['tests', 'passed'], ['look-rule', 'skipped']])
  answerGate(store, tripId, { action: 'approve' }, { now: T0 + 4000, actor: OWNER })
  await tick(5)
  assert.equal(tripView(store, tripId).status, 'done')
  assert.deepEqual(io.ran, ['run tests', 'land it'])
  assert.equal(tripWork(store, tripId).gate, null)
})

test('sent back with line comments, the builder gets them in its own job as its next brief', async () => {
  const { store, tripId, tick, buildJob } = await toLook('owner')
  assert.throws(() => answerGate(store, tripId, { action: 'back' }, { actor: OWNER }), /a note goes with the work/)
  answerGate(store, tripId, {
    action: 'back', note: 'Close, two things.',
    comments: [{ path: 'src/lamp.js', line: 12, text: 'Use the theme colour, not a hex.' }, { path: 'src/lamp.js', line: 3, side: 'old', text: 'Keep this guard.' }, { path: '', text: 'dropped' }],
  }, { now: T0 + 4000, actor: OWNER })
  await tick(5)
  const view = tripView(store, tripId)
  assert.equal(view.current, 'build')
  assert.equal(workingJob(store, tripId, 'build'), buildJob, 'the same job, branch and folder')
  const said = saidOn(store, buildJob)
  assert.match(said, /Close, two things\./)
  assert.match(said, /- src\/lamp\.js:12: Use the theme colour, not a hex\./)
  assert.match(said, /- src\/lamp\.js:3 \(before the change\): Keep this guard\./)
  assert.doesNotMatch(said, /dropped/)
})

test('a plain no on the card also goes back to the build, and reject stops the request with nothing merged', async () => {
  const no = await toLook('owner')
  const { settleCard } = await import('../server/engine/write.mjs')
  const card = no.store.object("SELECT raw FROM cards WHERE status = 'pending'")
  settleCard(no.store, no.request.jobId, card.id, 'reject', { reason: 'wrong shade' }, { now: T0 + 4000, actor: OWNER })
  await no.tick(5)
  assert.equal(tripView(no.store, no.tripId).current, 'build')
  assert.match(saidOn(no.store, no.buildJob), /wrong shade/)

  const stop = await toLook('owner')
  answerGate(stop.store, stop.tripId, { action: 'stop', note: 'Not this way at all.' }, { now: T0 + 4000, actor: OWNER })
  await stop.tick(5)
  const view = tripView(stop.store, stop.tripId)
  assert.equal(view.status, 'stopped')
  assert.match(view.reason, /Not this way at all/)
  assert.equal(stop.store.object('SELECT raw FROM requests WHERE id = ?', stop.request.id).status, 'stopped')
  assert.deepEqual(stop.io.ran, ['run tests'])
})

test('a standing rule for merging finished work answers the look card, as it answers any merge card', async () => {
  const { store, io, tripId, tick } = await toLook('owner', (s) => saveRule(s, { companyId: 'co', kind: 'merge', projectId: 'p1', answer: { type: 'accept' } }, { now: T0, actor: OWNER }))
  const card = store.object('SELECT raw FROM cards')
  assert.equal(card.status, 'accepted')
  assert.equal(card.resolvedBy, 'rule')
  await tick(5)
  assert.equal(tripView(store, tripId).status, 'done')
  assert.deepEqual(io.ran, ['run tests', 'land it'])
})

test('land_review=ruler: the ruler reads the change; FAIL sends its line comments back, STOP rejects, PASS lands', async () => {
  const run = async (said) => {
    const r = await toLook('ruler')
    assert.equal(tripView(r.store, r.tripId).current, 'look-rule')
    const job = workingJob(r.store, r.tripId, 'look-rule')
    assert.match(saidOn(r.store, job), /git diff main\.\.\.<commit>/)
    botDoes(r.store, job, { verdict: said }, T0 + 3500)
    await r.tick(5)
    await r.tick(6)
    return r
  }
  const pass = await run('PASS: clean change')
  assert.equal(tripView(pass.store, pass.tripId).status, 'done')
  assert.equal(pass.store.rows('SELECT id FROM cards').length, 0)

  const fail = await run('FAIL\nsrc/lamp.js:12: use the theme colour')
  assert.equal(tripView(fail.store, fail.tripId).current, 'build')
  assert.match(saidOn(fail.store, fail.buildJob), /src\/lamp\.js:12: use the theme colour/)

  const stop = await run('STOP: the brief asked for the opposite')
  assert.equal(tripView(stop.store, stop.tripId).status, 'stopped')
  assert.deepEqual(stop.io.ran, ['run tests'])
})

test('onlyIf is checked when a track is saved and read the same way when it runs', () => {
  assert.throws(() => checkTrack({ ...LOOK, steps: LOOK.steps.map((s) => (s.id === 'look' ? { ...s, onlyIf: 'nobody=owner' } : s)) }, { selfKey: 'x' }), /onlyIf names one of the track's inputs/)
  assert.throws(() => checkTrack({ ...LOOK, steps: LOOK.steps.map((s) => (s.id === 'tests' ? { ...s, landReview: true } : s)) }, { selfKey: 'x' }), /a gate or a bot step/)
  assert.equal(onlyIfMet('land_review=owner', { land_review: 'Owner' }), true)
  assert.equal(onlyIfMet('land_review=owner', { land_review: 'ruler' }), false)
  assert.equal(onlyIfMet('land_review', { land_review: 'off' }), false)
  assert.equal(onlyIfMet('land_review', { land_review: 'yes' }), true)
  assert.ok(checkTrack(BUILD_TRACK, { selfKey: 'build-check-land' }).steps.find((s) => s.id === 'look').landReview)
})

test('line comments become one note, a line each', () => {
  assert.equal(commentsNote([{ path: 'a.js', line: 4, text: ' tidy\n this ' }], 'Mostly fine.'), 'Mostly fine.\n\n## Comments on the change\n- a.js:4: tidy this')
  assert.equal(commentsNote([], 'Only words.'), 'Only words.')
  assert.equal(commentsNote([{ path: 'b.md', text: 'whole file' }]), '## Comments on the change\n- b.md: whole file')
})
