/** Tracks in Botyard's engine (docs/tracks.md): saved as data, run step by step, back-lines with rounds, gates, snapshots, rerun, and "finished means in main". */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { putDocument } from '../server/engine/write.mjs'
import {
  BUILD_TRACK, SAMPLE_TRACK, startOf, baseOf, answerGate, checkTrack, getRequest, pauseTrip, rerunTrip, resumeTrip, saveTrack, startRequest, stopTrip, tickTracks, trackIo, tripView, verdictOf, rulingCommit,
} from '../server/engine/tracks.mjs'

const OWNER = { user: 'local-board' }
const T0 = Date.parse('2026-11-18T12:00:00Z')

function yard() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-tracks-'))
  const repo = path.join(dataDir, 'repo')
  fs.mkdirSync(repo)
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  for (const [id, name] of [['b1', 'Builder'], ['c1', 'Checker'], ['j1', 'Judge']]) store.put('agents', { id, companyId: 'co', name, status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: repo, isPrimary: true })
  return { store, dataDir, repo }
}

/** A stand-in for the outside world: scripts answer from a table, git answers from a flag. */
function fakeIo(scripts = {}, { inMain = async () => true } = {}) {
  const ran = []
  return {
    ran,
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      const line = spec.args.at(-1)
      ran.push({ line, env: spec.env, cwd: spec.cwd })
      const act = scripts[line]
      if (!act) throw new Error(`no fake for ${line}`)
      const { exitCode = 0, out = null, stdout = '' } = act(spec) || {}
      if (out) fs.writeFileSync(spec.env.BOTYARD_STEP_OUT, JSON.stringify(out))
      fs.writeFileSync(spec.logFile, stdout ? `${JSON.stringify({ stream: 'stdout', chunk: stdout })}\n` : '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode, timedOut: false }))
      return 1
    },
    alive: () => false,
    inMain,
  }
}

/** A bot finishing its step's job: documents it leaves, then the job is done. */
function botDoes(store, jobId, docs, now) {
  // The bot writes after its step started: on a job sent back, that is after it was sent back.
  const started = Math.max(0, ...store.objects("SELECT raw FROM trip_steps WHERE job_id = ? AND status = 'working'", jobId).map((r) => Date.parse(r.startedAt) || 0))
  now = Math.max(now, started + 1)
  for (const [key, body] of Object.entries(docs)) putDocument(store, jobId, key, { body }, { now, actor: { agent: 'x' } })
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', jobId)
  store.put('jobs', { ...job, status: 'done' })
}
// A check's FAIL blocks only with its proof (findings.mjs): the test's checks carry the command and what it printed.
const PROOF = '\nRUN: node test/lamp.test.mjs\nGOT: 1 failed: test/lamp.test.mjs'
// What a job was told: its description, and what was written on it since (a round sent back is a comment on the same job).
const saidOn = (store, jobId) => [store.object('SELECT raw FROM jobs WHERE id = ?', jobId)?.description || '', ...store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', jobId).map((c) => c.body)].join('\n')
const workingJob = (store, tripId, stepId) => store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status = 'working'", tripId, stepId)[0]?.jobId

const CREW = {
  key: 'crew', title: 'Build, check, land', inputs: ['brief'],
  steps: [
    { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build what the brief asks.', needs: ['brief'], leaves: ['commit'] },
    { id: 'tests', kind: 'script', command: 'run tests', needs: ['commit'], leaves: ['tests'] },
    { id: 'check', kind: 'bot', bot: 'Checker', words: 'Check the build against the brief.', needs: ['brief', 'commit'], leaves: ['verdict'] },
    { id: 'decide', kind: 'gate', title: 'Owner decides' },
    { id: 'land', kind: 'script', command: 'land it', needs: ['commit'], leaves: ['commit'] },
  ],
  lines: [
    { from: 'build', to: 'tests', on: 'pass' }, { from: 'build', to: 'decide', on: 'fail' },
    { from: 'tests', to: 'check', on: 'pass' }, { from: 'tests', to: 'build', on: 'fail', rounds: 2, then: 'decide' },
    { from: 'check', to: 'land', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 2, then: 'decide' },
    { from: 'decide', to: 'land', on: 'pass' },
    { from: 'land', to: 'decide', on: 'fail' },
  ],
}

test('a track is refused unless every rule holds', () => {
  const ok = checkTrack(CREW, { selfKey: 'crew' })
  assert.equal(ok.steps.length, 5)
  assert.equal(ok.delivers, 'change')
  const bad = (change, why) => assert.throws(() => checkTrack(change(structuredClone(CREW)), { selfKey: 'crew' }), (err) => why.test(err.message), why)
  bad((t) => { t.lines = t.lines.filter((l) => !(l.from === 'land' && l.on === 'fail')); return t }, /"land" can fail and has nothing after a fail/)
  bad((t) => { delete t.lines.find((l) => l.from === 'check' && l.on === 'fail').rounds; return t }, /needs its rounds/)
  bad((t) => { delete t.lines.find((l) => l.from === 'check' && l.on === 'fail').then; return t }, /needs a "then"/)
  bad((t) => { t.lines.find((l) => l.from === 'check' && l.on === 'fail').then = 'tests'; return t }, /a gate or a ruling step/)
  bad((t) => { t.steps[2].needs.push('plan'); return t }, /needs "plan", which no earlier step leaves/)
  bad((t) => { t.lines.push({ from: 'build', to: 'check', on: 'pass' }); return t }, /two ways on for a pass/)
  bad((t) => { t.lines.push({ from: 'land', to: 'build', on: 'pass' }); return t }, /A pass goes forward/)
  bad((t) => { t.steps.push({ id: 'lost', kind: 'gate' }); return t }, /No line reaches "lost"/)
  bad((t) => { t.steps.push({ id: 'twice', kind: 'track', track: 'crew' }); return t }, /cannot run the track it is in/)
  bad((t) => { t.steps.push({ id: 'other', kind: 'track', track: 'nowhere' }); return t }, /not saved here/)
  bad((t) => { t.steps[0].id = 'Build Step'; return t }, /needs an id/)
  bad((t) => { t.steps[1].kind = 'robot'; return t }, /one of: bot, script, gate, track/)
  // A ruling step may take the work when the rounds are used.
  const ruled = structuredClone(CREW)
  ruled.steps.splice(3, 0, { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, leaves: ['verdict'] })
  ruled.lines.find((l) => l.from === 'check' && l.on === 'fail').then = 'rule'
  ruled.lines.push({ from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'decide', on: 'fail' })
  assert.equal(checkTrack(ruled, { selfKey: 'crew' }).steps[3].ruling, true)
})

test('saving keeps versions, and the same track saved again is not a new version; bots may not save one', () => {
  const { store } = yard()
  const first = saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  assert.equal(first.version, 1)
  assert.equal(saveTrack(store, 'co', CREW, { now: T0 + 1, actor: OWNER }).unchanged, true)
  const second = saveTrack(store, 'co', { ...CREW, steps: CREW.steps.map((s) => (s.id === 'build' ? { ...s, model: 'big' } : s)) }, { now: T0 + 2, actor: OWNER })
  assert.equal(second.version, 2)
  assert.equal(store.count('track_versions'), 2)
  assert.throws(() => saveTrack(store, 'co', CREW, { actor: { agent: 'b1' } }), /Only the owner/)
})

test('verdicts are read in the crew\'s words', () => {
  for (const t of ['PASS', 'pass: all good', 'MET', 'Approved']) assert.equal(verdictOf(t), 'pass', t)
  for (const t of ['FAIL', 'NOT MET: two rows', 'Rejected']) assert.equal(verdictOf(t), 'fail', t)
  assert.equal(verdictOf('looks fine'), null)
  // A verdict document that repeats its name, as the crew's bots write it, plain or in bold.
  assert.equal(verdictOf('VERDICT: PASS'), 'pass')
  assert.equal(verdictOf('**VERDICT:** FAIL. The hero image is blurry.'), 'fail')
  assert.equal(verdictOf('Verdict: met'), 'pass')
})

test('a request moves along its track: a failed check goes back with its findings, rounds are counted, the gate decides, and it is finished only in main', async () => {
  const { store, dataDir, repo } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  let testsPass = true
  let landed = false
  const io = fakeIo({
    'run tests': () => (testsPass ? { out: { verdict: 'pass', leaves: { tests: '12 passed' }, numbers: { passed: 12 } } } : { exitCode: 1, stdout: '3 failed' }),
    'land it': (spec) => ({ out: { leaves: { commit: `${spec.env.BOTYARD_IN_COMMIT}-merged` } } }),
  }, { inMain: async (where, commit, branch) => { assert.equal(where, repo); assert.equal(branch, 'main'); return landed } })
  const request = startRequest(store, 'co', { track: 'crew', title: 'Add a lighthouse', projectId: 'p1', inputs: { brief: 'A lighthouse on the hill' } }, { now: T0, actor: { agent: 'lead-bot' } })
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'in_progress')
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  // The builder gets a job under the request, with the brief.
  const build1 = workingJob(store, tripId, 'build')
  const job1 = store.object('SELECT raw FROM jobs WHERE id = ?', build1)
  assert.equal(job1.parentId, request.jobId)
  assert.equal(job1.assigneeAgentId, 'b1')
  assert.match(job1.description, /A lighthouse on the hill/)
  assert.equal(store.object("SELECT raw FROM wakes WHERE agent_id = 'b1'").payload.issueId, build1, 'the bot is woken')
  // The request names the bot on its step now, for its line on the Work sheet.
  assert.equal(getRequest(store, request.id).trip.currentBotId, 'b1')
  store.put('runs', { id: 'r1', companyId: 'co', agentId: 'b1', issueId: build1, status: 'succeeded', usageJson: { costUsd: 1.25, inputTokens: 100, outputTokens: 10 } })
  botDoes(store, build1, { commit: 'aaa1111' }, T0)
  await tick(2)
  // Tests passed with the commit handed in; the checker got its job.
  assert.equal(io.ran[0].env.BOTYARD_IN_COMMIT, 'aaa1111')
  const check1 = workingJob(store, tripId, 'check')
  assert.ok(check1)
  store.put('runs', { id: 'r2', companyId: 'co', agentId: 'c1', issueId: check1, status: 'succeeded', usageJson: { costUsd: 0.5 } })
  botDoes(store, check1, { verdict: 'FAIL: the lamp does not turn' + PROOF }, T0)
  await tick(3)
  // Back to build, round 1, with the findings and the commit it continues.
  const build2 = workingJob(store, tripId, 'build')
  const job2 = store.object('SELECT raw FROM jobs WHERE id = ?', build2)
  // The work goes back to the job it was built on: the same bot, branch and folder, with the findings on it.
  assert.equal(build2, build1)
  assert.equal(job2.status, 'todo')
  assert.match(saidOn(store, build2), /Sent back to you, round 2/)
  assert.match(saidOn(store, build2), /the lamp does not turn/)
  assert.match(saidOn(store, build2), /from commit aaa1111/)
  const wakes = store.objects("SELECT raw FROM wakes WHERE agent_id = 'b1'").filter((w) => w.payload.issueId === build1)
  assert.ok(wakes.length + wakes.reduce((n, w) => n + (w.coalescedCount || 0), 0) >= 2, 'its bot is woken on it again')
  let view = tripView(store, tripId)
  assert.deepEqual(view.rounds, { 'check>build': 1 })
  assert.equal(view.steps.find((s) => s.id === 'build').tries.length, 2)
  assert.equal(view.steps.find((s) => s.id === 'check').tries[0].status, 'stale', 'the failed check is kept, no longer read')
  assert.equal(view.steps.find((s) => s.id === 'check').tries[0].snapshot.verdict, 'fail')
  // Round 2 fails at the tests, round 3 at the check: both back-lines count their own rounds.
  botDoes(store, build2, { commit: 'bbb2222' }, T0)
  testsPass = false
  await tick(4)
  assert.deepEqual(tripView(store, tripId).rounds, { 'check>build': 1, 'tests>build': 1 })
  assert.match(saidOn(store, workingJob(store, tripId, 'build')), /3 failed/)
  testsPass = true
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'ccc3333' }, T0)
  await tick(5)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL again' + PROOF }, T0)
  await tick(6)
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'ddd4444' }, T0)
  await tick(7)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL a third time' + PROOF }, T0)
  await tick(8)
  // Two rounds back from the check are used: the gate decides, and shows the findings.
  view = tripView(store, tripId)
  assert.equal(view.current, 'decide')
  const card = store.object("SELECT raw FROM cards WHERE status = 'pending'")
  assert.equal(card.issueId, request.jobId)
  assert.match(card.summary, /FAIL a third time/)
  assert.throws(() => answerGate(store, tripId, { action: 'approve' }, { actor: { agent: 'b1' } }), /Only the owner/)
  // The checks failed, so the gate never offers to land it: its yes sends the work back to the build with the findings.
  assert.equal(card.payload.acceptLabel, 'Send it back to build')
  assert.match(card.payload.prompt, /The work did not pass, so going on to land is not offered here/)
  answerGate(store, tripId, { action: 'approve' }, { now: T0 + 9000, actor: OWNER })
  await tick(10)
  const build5 = store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build'))
  assert.match(saidOn(store, build5.id), /FAIL a third time/)
  assert.equal(io.ran.filter((r) => r.line === 'land it').length, 0, 'nothing landed on the yes')
  botDoes(store, build5.id, { commit: 'eee5555' }, T0)
  await tick(11)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'PASS' }, T0)
  await tick(12)
  // Landed by the script once a check passed, but not in main yet: not finished.
  view = tripView(store, tripId)
  assert.equal(view.status, 'not-in-main')
  assert.equal(view.commit, 'eee5555-merged')
  assert.equal(getRequest(store, request.id).status, 'not-in-main')
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'in_progress')
  landed = true
  await tick(80)
  assert.equal(tripView(store, tripId).status, 'done')
  const shown = getRequest(store, request.jobCode)
  assert.equal(shown.status, 'done')
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'done')
  // Every round went back to the one build job, which landed: it stays done, and is never closed as superseded.
  const builds = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = 'build' ORDER BY created_at", tripId)
  assert.equal(builds.length, 5)
  assert.deepEqual([...new Set(builds.map((b) => b.jobId))], [build1])
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', build1).status, 'done')
  assert.ok(!store.objects('SELECT raw FROM comments WHERE job_id = ?', build1).some((c) => /^Superseded/.test(c.body)))
  assert.equal(store.objects('SELECT raw FROM comments WHERE job_id = ?', build1).filter((c) => /botyard-send-back/.test(c.body)).length, 4)
  // Cost is added up across every step and round of the request.
  assert.equal(shown.cost.usd, 1.75)
  assert.equal(shown.cost.inputTokens, 100)
})

test('a blocked step fails with its words, and the next round starts from the last commit a passing try left', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }) })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  // The first build passes with a report line that names its branch after the commit.
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111 on LH-1-build' }, T0)
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL: no lamp' + PROOF }, T0)
  await tick(3)
  // Round 2 starts from aaa1111, and its bot stops: blocked, nothing new built, no question for the owner.
  const round2 = workingJob(store, tripId, 'build')
  assert.match(saidOn(store, round2), /from commit aaa1111/)
  const { addComment } = await import('../server/engine/write.mjs')
  addComment(store, round2, { body: 'Nothing built: the branch does not hold the work.\nCOMMIT: 1f36db3 (no new commit)' }, { now: T0, actor: { agent: 'b1' } })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', round2), status: 'blocked' })
  await tick(4)
  // Blocked is a fail: the build's own fail line is to the gate here, with the bot's words.
  const view = tripView(store, tripId)
  assert.equal(view.current, 'decide')
  assert.match(store.object("SELECT raw FROM cards WHERE status = 'pending'").summary, /Nothing built/)
  // Sent back to build by the owner: it starts from the commit the passing try left, not the blocked one.
  answerGate(store, tripId, { action: 'back', to: 'build', note: 'go on from your first commit' }, { now: T0 + 5000, actor: OWNER })
  await tick(6)
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build')).startFrom, 'aaa1111')
})

test('a gate with nothing to land says so: its yes sends the work back from the commit the findings name, its no stops it', async () => {
  const SHA = '44a585bf9bd60064cfa56b214a688f7a92316a86'
  for (const answer of ['accept', 'reject']) {
    const { store, dataDir } = yard()
    saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
    const io = fakeIo({})
    const request = startRequest(store, 'co', { track: 'crew', title: 'Redesign the site', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
    const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
    await tick(1)
    const tripId = store.row('SELECT id FROM trips').id
    // The build stops at once: the work it should go on from is on another commit.
    const build = workingJob(store, tripId, 'build')
    const { addComment } = await import('../server/engine/write.mjs')
    addComment(store, build, { body: `Stopped: the fixes are in commit ${SHA}, which is not under this branch.` }, { now: T0, actor: { agent: 'b1' } })
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', build), status: 'blocked' })
    await tick(2)
    assert.equal(tripView(store, tripId).current, 'decide')
    const card = store.object("SELECT raw FROM cards WHERE status = 'pending'")
    // The card names the request and says what each answer does: there is nothing to land.
    assert.match(card.title, /^Your call: .*Redesign the site/)
    assert.equal(card.payload.acceptLabel, 'Send it back to build')
    assert.equal(card.payload.rejectLabel, 'Stop it')
    assert.match(card.payload.prompt, /a step failed/)
    assert.match(card.payload.prompt, /from 44a585bf9bd6, the commit the findings name/)
    assert.match(card.payload.prompt, /Build starts again from 44a585bf9bd6.*There is nothing to land yet: no build passed/)
    assert.match(card.payload.prompt, /Stop it: The request stops here and nothing is merged/)
    // Answered as the card says, the way the tray answers it: yes or no, with an optional note for a stop.
    answerGate(store, tripId, { action: 'answer', yes: answer === 'accept', note: answer === 'reject' ? 'Not now' : '' }, { now: T0 + 3000, actor: OWNER })
    await tick(4)
    if (answer === 'accept') {
      // Back to the build, from the named commit, with the findings as its note.
      const again = store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build'))
      assert.equal(again.startFrom, SHA)
      assert.match(again.description, /not under this branch/)
      assert.equal(tripView(store, tripId).status, 'running')
    } else {
      assert.equal(tripView(store, tripId).status, 'stopped')
      assert.equal(store.object('SELECT raw FROM requests WHERE id = ?', request.id).status, 'stopped')
      assert.equal(tripView(store, tripId).reason, 'Not now')
    }
  }
})

/** A small crew track with the scored review before landing, as the built-in one has it. */
const SCORED = {
  key: 'scored', inputs: ['brief'], optional: ['reviewer', 'public_paths', 'public_projects', 'public_mark'],
  defaults: { reviewer: 'Judge', public_paths: 'site/,marketing/' },
  steps: [
    { id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'], leaves: ['commit'] },
    { id: 'check', kind: 'bot', bot: 'Checker', needs: ['brief', 'commit'], leaves: ['verdict'] },
    { id: 'review', kind: 'bot', bot: '$reviewer', orBot: 'Checker', onlyFor: 'public', needs: ['commit'], leaves: ['verdict'] },
    { id: 'decide', kind: 'gate' },
    { id: 'land', kind: 'script', command: 'land it', needs: ['commit'], leaves: ['commit'] },
  ],
  lines: [
    { from: 'build', to: 'check', on: 'pass' }, { from: 'build', to: 'decide', on: 'fail' },
    { from: 'check', to: 'review', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 1, then: 'decide' },
    { from: 'review', to: 'land', on: 'pass' }, { from: 'review', to: 'build', on: 'fail', rounds: 1, then: 'decide' },
    { from: 'decide', to: 'land', on: 'pass' }, { from: 'land', to: 'decide', on: 'fail' },
  ],
}

test('work the public will see cannot land without the reviewer\'s PASS; a fail goes back to the build with the findings', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', SCORED, { now: T0, actor: OWNER })
  const io = { ...fakeIo({ 'land it': (spec) => ({ out: { leaves: { commit: spec.env.BOTYARD_IN_COMMIT } } }) }), changedFiles: async () => ['site/index.html', 'src/app.mjs'] }
  startRequest(store, 'co', { track: 'scored', title: 'New home page', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'VERDICT: PASS' }, T0)
  await tick(3)
  // The check passed, and still nothing lands: the page goes to the reviewer, the bot the track names.
  const review = store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'review'))
  assert.equal(review.assigneeAgentId, 'j1')
  assert.equal(io.ran.length, 0)
  assert.equal(tripView(store, tripId).current, 'review')
  // The reviewer fails it: back to the build, with the findings.
  botDoes(store, review.id, { verdict: 'VERDICT: FAIL. The hero image is blurry at 375 px.' }, T0)
  await tick(4)
  assert.match(saidOn(store, workingJob(store, tripId, 'build')), /blurry at 375 px/)
  assert.equal(io.ran.length, 0)
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'bbb2222' }, T0)
  await tick(5)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'VERDICT: PASS' }, T0)
  await tick(6)
  botDoes(store, workingJob(store, tripId, 'review'), { verdict: 'VERDICT: PASS' }, T0)
  await tick(7)
  // Only after the reviewer's PASS does the land step run.
  assert.deepEqual(io.ran.map((r) => r.line), ['land it'])
  assert.equal(tripView(store, tripId).status, 'done')
})

test('whether work is public is decided from its project and the paths it changes, not from the brief', async () => {
  const run = async ({ files, defaults = {}, brief = 'b' }) => {
    const { store, dataDir } = yard()
    saveTrack(store, 'co', { ...SCORED, defaults: { ...SCORED.defaults, ...defaults } }, { now: T0, actor: OWNER })
    const io = { ...fakeIo({ 'land it': () => ({ out: { leaves: { commit: 'aaa1111' } } }) }), changedFiles: async () => files }
    startRequest(store, 'co', { track: 'scored', title: 'Change', projectId: 'p1', inputs: { brief } }, { now: T0, actor: OWNER })
    const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
    await tick(1)
    const tripId = store.row('SELECT id FROM trips').id
    botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
    await tick(2)
    botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'VERDICT: PASS' }, T0)
    await tick(3)
    return tripView(store, tripId)
  }
  // Internal code only: the review does not run, and it says why; the work lands.
  const inner = await run({ files: ['src/engine.mjs', 'test/engine.test.mjs'] })
  assert.equal(inner.status, 'done')
  assert.match(inner.steps.find((s) => s.id === 'review').latest.snapshot.summary, /^Not run: nothing it changes is seen by the public/)
  // A changed marketing file, a public project, a brief with the mark, or files that cannot be read: it is scored.
  assert.equal((await run({ files: ['marketing/kit/cover.png'] })).current, 'review')
  assert.equal((await run({ files: ['src/x.mjs'], defaults: { public_projects: 'harbour' } })).current, 'review')
  assert.equal((await run({ files: ['src/x.mjs'], defaults: { public_mark: 'SCORED BAR' }, brief: 'SCORED BAR: page bar' })).current, 'review')
  assert.equal((await run({ files: null })).current, 'review')
  // A commit already in main shows no changed files: that is not "nothing public", it is scored.
  assert.equal((await run({ files: [] })).current, 'review')
  // A brief that leaves the mark out does not skip it when the files are public.
  assert.equal((await run({ files: ['site/about.html'], defaults: { public_mark: 'SCORED BAR' }, brief: 'nothing said' })).current, 'review')
})

test('the built-in crew track scores public work before landing, and its ruling cannot skip the score', () => {
  const lines = BUILD_TRACK.lines
  // The scored review goes on to the look before landing, which is skipped unless the studio sets land_review.
  assert.deepEqual(lines.filter((l) => l.to === 'land').map((l) => l.from).sort(), ['look', 'owner'])
  assert.ok(lines.some((l) => l.from === 'review' && l.to === 'look-rule' && l.on === 'pass'))
  assert.ok(lines.some((l) => l.from === 'rule' && l.to === 'review' && l.on === 'pass'))
  assert.ok(lines.some((l) => l.from === 'check' && l.to === 'review' && l.on === 'pass'))
  assert.deepEqual(lines.find((l) => l.from === 'review' && l.on === 'fail'), { from: 'review', to: 'build', on: 'fail', rounds: 2, then: 'rule' })
  // Only the ruler's ASK OWNER reaches the owner's gate on this track.
  assert.deepEqual(lines.filter((l) => l.to === 'owner').map((l) => `${l.from}:${l.on}`), ['rule:ask'])
  assert.equal(BUILD_TRACK.steps.find((s) => s.id === 'review').onlyFor, 'public')
  // The ruling is the ruler's (a bot other than the checker, when the studio names one), else the lead's.
  const rule = BUILD_TRACK.steps.find((s) => s.id === 'rule')
  assert.deepEqual([rule.bot, rule.orBot], ['$ruler', '$lead'])
  assert.equal(checkTrack(BUILD_TRACK, { selfKey: 'build-check-land' }).optional.includes('reviewer'), true)
})

/** A crew track with the ruler deciding every failure past its rounds; only his ASK OWNER reaches the owner. */
const RULED = {
  key: 'ruled', inputs: ['brief'],
  steps: [
    { id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'], leaves: ['commit'] },
    { id: 'check', kind: 'bot', bot: 'Checker', needs: ['commit'], leaves: ['verdict'] },
    { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, leaves: ['verdict'] },
    { id: 'decide', kind: 'gate' },
    { id: 'land', kind: 'script', command: 'land it', needs: ['commit'], leaves: ['commit'] },
  ],
  lines: [
    { from: 'build', to: 'check', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' },
    { from: 'check', to: 'land', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' }, { from: 'rule', to: 'decide', on: 'ask' },
    { from: 'decide', to: 'land', on: 'pass' }, { from: 'land', to: 'rule', on: 'fail' },
  ],
}

test('a failure past its rounds goes to the ruler, who passes it, sends it back with his plan, stops it, or asks the owner', async () => {
  const run = async (said) => {
    const { store, dataDir } = yard()
    saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
    const io = fakeIo({ 'land it': () => ({ out: { leaves: { commit: 'aaa1111' } } }) })
    const request = startRequest(store, 'co', { track: 'ruled', title: 'Kit', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
    const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
    await tick(1)
    const tripId = store.row('SELECT id FROM trips').id
    botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
    await tick(2)
    botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL: row 2 wrong' + PROOF }, T0)
    await tick(3)
    botDoes(store, workingJob(store, tripId, 'build'), { commit: 'bbb2222' }, T0)
    await tick(4)
    botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL: row 2 still wrong' + PROOF }, T0)
    await tick(5)
    // The check's round is used: the ruler is asked, the owner is not.
    assert.equal(tripView(store, tripId).current, 'rule')
    assert.equal(store.rows("SELECT id FROM cards WHERE status = 'pending'").length, 0, 'no card to the owner')
    botDoes(store, workingJob(store, tripId, 'rule'), { verdict: said }, T0)
    await tick(6)
    return { store, tripId, request, io }
  }
  // PASS: it lands, with no card to the owner.
  const pass = await run('PASS: good enough as it is')
  assert.equal(tripView(pass.store, pass.tripId).status, 'done')
  assert.equal(pass.store.rows('SELECT id FROM cards').length, 0)
  // FAIL with a plan: back to the build, the plan as its note.
  const fail = await run('FAIL. Plan: start from bbb2222, redo row 2 with the town in frame, prove it with a capture.')
  assert.equal(tripView(fail.store, fail.tripId).current, 'build')
  assert.match(saidOn(fail.store, workingJob(fail.store, fail.tripId, 'build')), /redo row 2 with the town in frame/)
  assert.equal(fail.store.rows('SELECT id FROM cards').length, 0)
  // STOP: the request ends, with his reason, and nothing is asked of the owner.
  const stop = await run('STOP: the kit is not worth a sixth round')
  assert.equal(tripView(stop.store, stop.tripId).status, 'stopped')
  assert.match(tripView(stop.store, stop.tripId).reason, /not worth a sixth round/)
  assert.equal(stop.store.object('SELECT raw FROM requests WHERE id = ?', stop.request.id).status, 'stopped')
  assert.equal(stop.store.rows('SELECT id FROM cards').length, 0)
  // ASK OWNER: only now does the owner get a card, with his options.
  const ask = await run('ASK OWNER: redesign with the artist (my pick) or a sixth fix round')
  assert.equal(tripView(ask.store, ask.tripId).current, 'decide')
  assert.match(ask.store.object("SELECT raw FROM cards WHERE status = 'pending'").summary, /redesign with the artist \(my pick\)/)
})

test('a ruler who sends the same work back past his own rounds stops it instead of being asked again', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({ 'land it': () => ({ out: { leaves: { commit: 'aaa1111' } } }) })
  startRequest(store, 'co', { track: 'ruled', title: 'Kit', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  const fails = async (n) => {
    botDoes(store, workingJob(store, tripId, 'build'), { commit: `c${n}c${n}c${n}c` }, T0); await tick(n * 10 + 1)
    botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL' + PROOF }, T0); await tick(n * 10 + 2)
    if (workingJob(store, tripId, 'build')) { botDoes(store, workingJob(store, tripId, 'build'), { commit: `d${n}d${n}d${n}d` }, T0); await tick(n * 10 + 3); botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL' + PROOF }, T0); await tick(n * 10 + 4) }
    botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'FAIL. Try again from the last commit.' }, T0); await tick(n * 10 + 5)
  }
  await fails(1)
  assert.equal(tripView(store, tripId).current, 'build')
  await fails(2)
  const view = tripView(store, tripId)
  assert.equal(view.status, 'stopped')
  assert.match(view.reason, /sent it back 1 time and it still failed/)
  assert.equal(store.rows('SELECT id FROM cards').length, 0)
})

test('a track that delivers a change and leaves no commit is stuck, never done', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', { key: 'nocommit', steps: [{ id: 'only', kind: 'script', command: 'ok' }, { id: 'decide', kind: 'gate' }], lines: [{ from: 'only', to: 'decide', on: 'fail' }] }, { actor: OWNER })
  const request = startRequest(store, 'co', { track: 'nocommit', title: 'Tidy', projectId: 'p1' }, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io: fakeIo({ ok: () => ({}) }), now: T0 })
  const shown = getRequest(store, request.id)
  assert.equal(shown.trip.status, 'stuck')
  assert.match(shown.trip.reason, /no step left a commit/)
  assert.equal(shown.status, 'working')
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'in_progress')
})

test('pause holds a trip, resume goes on, and a rerun from a step keeps every snapshot before it', async () => {
  const { store, dataDir } = yard()
  const io = fakeIo({ one: () => ({ out: { leaves: { a: 'first' } } }), two: (spec) => ({ out: { leaves: { b: `${spec.env.BOTYARD_IN_A}+${spec.env.BOTYARD_IN_NOTE || ''}` } } }) })
  saveTrack(store, 'co', {
    key: 'two', delivers: 'nothing',
    steps: [{ id: 's1', kind: 'script', command: 'one', leaves: ['a'] }, { id: 's2', kind: 'script', command: 'two', needs: ['a'], leaves: ['b'] }, { id: 'stop', kind: 'gate' }],
    lines: [{ from: 's1', to: 's2', on: 'pass' }, { from: 's1', to: 'stop', on: 'fail' }, { from: 's2', to: 'stop', on: 'fail' }],
  }, { actor: OWNER })
  const request = startRequest(store, 'co', { track: 'two', title: 'Two steps' }, { now: T0, actor: OWNER })
  const tripId = store.row('SELECT id FROM trips').id
  pauseTrip(store, tripId, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 1000 })
  assert.equal(io.ran.length, 0, 'a paused trip starts nothing')
  assert.throws(() => pauseTrip(store, tripId, { actor: { agent: 'b1' } }), /Only the owner/)
  resumeTrip(store, tripId, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 2000 })
  assert.deepEqual(io.ran.map((r) => r.line), ['one', 'two'])
  assert.equal(getRequest(store, request.id).status, 'done')
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'done')
  // Rerun from the second step with a note: the first is not run again, its value is read from its snapshot.
  rerunTrip(store, tripId, { step: 's2', note: 'louder' }, { now: T0 + 3000, actor: OWNER })
  assert.equal(getRequest(store, request.id).status, 'working', 'a rerun opens the request again')
  await tickTracks(store, { dataDir, io, now: T0 + 4000 })
  assert.deepEqual(io.ran.map((r) => r.line), ['one', 'two', 'two'])
  const view = tripView(store, tripId)
  assert.equal(view.steps[0].tries.length, 1)
  assert.equal(view.steps[1].latest.snapshot.leaves.b, 'first+louder')
  assert.equal(view.steps[1].tries[0].status, 'stale')
  assert.equal(view.status, 'done')
  assert.throws(() => rerunTrip(store, tripId, { step: 'nope' }, { actor: OWNER }), /Say which step/)
})

test('at a gate the owner sends the work back to a chosen step with a note, or adds context and the step before runs again', async () => {
  const { store, dataDir } = yard()
  const io = fakeIo({ draft: (spec) => ({ out: { leaves: { text: `draft(${spec.env.BOTYARD_IN_NOTE || ''})` } } }), polish: (spec) => ({ out: { leaves: { text: `${spec.env.BOTYARD_IN_TEXT}+polish(${spec.env.BOTYARD_IN_NOTE || ''})` } } }) })
  saveTrack(store, 'co', {
    key: 'write', delivers: 'nothing',
    steps: [{ id: 'draft', kind: 'script', command: 'draft', leaves: ['text'] }, { id: 'polish', kind: 'script', command: 'polish', needs: ['text'], leaves: ['text'] }, { id: 'look', kind: 'gate', needs: ['text'] }],
    lines: [{ from: 'draft', to: 'polish', on: 'pass' }, { from: 'draft', to: 'look', on: 'fail' }, { from: 'polish', to: 'look', on: 'always' }],
  }, { actor: OWNER })
  startRequest(store, 'co', { track: 'write', title: 'A page' }, { now: T0, actor: OWNER })
  const tripId = store.row('SELECT id FROM trips').id
  await tickTracks(store, { dataDir, io, now: T0 })
  assert.match(store.object("SELECT raw FROM cards WHERE status = 'pending'").summary, /draft\(\)\+polish\(\)/)
  assert.throws(() => answerGate(store, tripId, { action: 'back', to: 'look', note: 'x' }, { actor: OWNER }), /a step before the gate/)
  assert.throws(() => answerGate(store, tripId, { action: 'back', to: 'draft' }, { actor: OWNER }), /a note goes with the work/)
  answerGate(store, tripId, { action: 'back', to: 'draft', note: 'shorter' }, { now: T0 + 1, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 2 })
  assert.match(store.object("SELECT raw FROM cards WHERE status = 'pending'").summary, /draft\(shorter\)\+polish\(\)/)
  answerGate(store, tripId, { action: 'context', note: 'warmer' }, { now: T0 + 3, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 4 })
  assert.match(store.object("SELECT raw FROM cards WHERE status = 'pending'").summary, /draft\(shorter\)\+polish\(warmer\)/)
  assert.deepEqual(io.ran.map((r) => r.line), ['draft', 'polish', 'draft', 'polish', 'polish'])
  answerGate(store, tripId, { action: 'approve' }, { now: T0 + 5, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 6 })
  assert.equal(tripView(store, tripId).status, 'done')
  assert.throws(() => answerGate(store, tripId, { action: 'approve' }, { actor: OWNER }), /not waiting at a gate/)
})

test('a "no" on the gate\'s card sends the work back to the step before it', async () => {
  const { store, dataDir } = yard()
  const io = fakeIo({ make: () => ({ out: { leaves: {} } }) })
  saveTrack(store, 'co', { key: 'mk', delivers: 'nothing', steps: [{ id: 'make', kind: 'script', command: 'make' }, { id: 'ok', kind: 'gate' }], lines: [{ from: 'make', to: 'ok', on: 'always' }] }, { actor: OWNER })
  const request = startRequest(store, 'co', { track: 'mk', title: 'Make' }, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 })
  const card = store.object("SELECT raw FROM cards WHERE status = 'pending'")
  const { settleCard } = await import('../server/engine/write.mjs')
  settleCard(store, request.jobId, card.id, 'reject', { reason: 'not like this' }, { now: T0 + 1, actor: OWNER })
  await tickTracks(store, { dataDir, io, now: T0 + 2 })
  assert.equal(io.ran.length, 2)
  assert.equal(tripView(store, store.row('SELECT id FROM trips').id).current, 'ok')
})

test('a step can run another saved track and take what it leaves', async () => {
  const { store, dataDir } = yard()
  const io = fakeIo({ inner: () => ({ out: { leaves: { score: '9' } } }), outer: (spec) => ({ out: { leaves: { said: `score ${spec.env.BOTYARD_IN_SCORE}` } } }) })
  saveTrack(store, 'co', { key: 'scoring', delivers: 'nothing', steps: [{ id: 'score', kind: 'script', command: 'inner', leaves: ['score'] }, { id: 'g', kind: 'gate' }], lines: [{ from: 'score', to: 'g', on: 'fail' }] }, { actor: OWNER })
  saveTrack(store, 'co', {
    key: 'outer', delivers: 'nothing',
    steps: [{ id: 'sub', kind: 'track', track: 'scoring', leaves: ['score'] }, { id: 'say', kind: 'script', command: 'outer', needs: ['score'], leaves: ['said'] }, { id: 'g', kind: 'gate' }],
    lines: [{ from: 'sub', to: 'say', on: 'pass' }, { from: 'sub', to: 'g', on: 'fail' }, { from: 'say', to: 'g', on: 'fail' }],
  }, { actor: OWNER })
  const request = startRequest(store, 'co', { track: 'outer', title: 'Score it' }, { now: T0, actor: OWNER })
  for (let n = 0; n < 3; n++) await tickTracks(store, { dataDir, io, now: T0 + n })
  const shown = getRequest(store, request.id)
  assert.equal(shown.status, 'done')
  assert.equal(shown.trips[0].steps[1].latest.snapshot.leaves.said, 'score 9')
  assert.equal(shown.trips[0].innerTrips.length, 1)
})

test('stopping a trip lets go of the step at work and stops the request', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const request = startRequest(store, 'co', { track: 'crew', title: 'X', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io: fakeIo(), now: T0 })
  const tripId = store.row('SELECT id FROM trips').id
  const job = workingJob(store, tripId, 'build')
  stopTrip(store, tripId, { now: T0, actor: OWNER })
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', job).status, 'cancelled')
  assert.equal(getRequest(store, request.id).status, 'stopped')
})

test('the built-in sample runs a real script and waits at the owner\'s gate, with no bot and no key', async () => {
  const { store, dataDir, repo } = yard()
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a')
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b')
  const request = startRequest(store, 'co', { track: SAMPLE_TRACK.key, title: 'Count the harbour', projectId: 'p1' }, { now: Date.now(), actor: OWNER })
  const tripId = store.row('SELECT id FROM trips').id
  for (let n = 0; n < 100; n++) {
    await tickTracks(store, { dataDir, io: trackIo, now: Date.now() })
    if (tripView(store, tripId).current === 'approve') break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const view = tripView(store, tripId)
  assert.equal(view.current, 'approve')
  assert.equal(view.steps[0].latest.snapshot.leaves.report, 'This folder holds 2 files and folders.')
  assert.equal(view.steps[0].latest.snapshot.numbers.entries, 2)
  answerGate(store, tripId, { action: 'approve' }, { actor: OWNER })
  await tickTracks(store, { dataDir, io: trackIo, now: Date.now() })
  assert.equal(getRequest(store, request.id).status, 'done')
})

test('tracks, requests and trips through the engine\'s API', async () => {
  const { startEngine } = await import('../server/engine/main.mjs')
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-tracks-api-')), 'data'), runs: false, log: () => {} })
  try {
    const co = (await engine.handle({ url: '/api/companies' })).body[0].id
    const list = await engine.handle({ url: `/api/companies/${co}/tracks` })
    assert.equal(list.status, 200)
    assert.ok(list.body.some((t) => t.key === 'sample-check' && t.current.steps.length === 2), 'the sample is there in a new yard')
    const refused = await engine.handle({ method: 'POST', url: `/api/companies/${co}/tracks`, body: { key: 'bad', steps: [{ id: 'a', kind: 'script', command: 'x' }] } })
    assert.equal(refused.status, 400)
    assert.match(refused.body.error, /nothing after a fail/)
    const started = await engine.handle({ method: 'POST', url: `/api/companies/${co}/requests`, body: { track: 'sample-check', title: 'Count' } })
    assert.equal(started.status, 201)
    const request = await engine.handle({ url: `/api/requests/${started.body.id}` })
    assert.equal(request.body.trips.length, 1)
    assert.equal(request.body.trips[0].steps.length, 2)
    const trip = await engine.handle({ url: `/api/trips/${request.body.trips[0].id}` })
    assert.equal(trip.body.track.key, 'sample-check')
    const paused = await engine.handle({ method: 'POST', url: `/api/trips/${trip.body.id}/pause`, body: {} })
    assert.equal(paused.body.status, 'paused')
    const gate = await engine.handle({ method: 'POST', url: `/api/trips/${trip.body.id}/gate`, body: { action: 'approve' } })
    assert.equal(gate.status, 409)
    assert.equal((await engine.handle({ url: `/api/companies/${co}/requests` })).body.length, 1)
  } finally {
    await engine.stop()
  }
})
// ── fix rounds start from the work ───────────────────────────────────────────────

test('a fix round after a build that said NOT MET still starts from that build\'s commit, not from main', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', {
    key: 'rounds', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'], leaves: ['commit'] },
      { id: 'decide', kind: 'gate' },
    ],
    lines: [{ from: 'build', to: 'build', on: 'fail', rounds: 2, then: 'decide' }, { from: 'build', to: 'decide', on: 'pass' }],
  }, { now: T0, actor: OWNER })
  const io = fakeIo({})
  startRequest(store, 'co', { track: 'rounds', title: 'Site', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  let n = 0
  const tick = () => tickTracks(store, { dataDir, io, now: T0 + ++n * 1000 })
  await tick()
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'ddd4444', outcome: 'NOT MET: not deployed yet' }, T0)
  await tick()
  // It goes back to the same job, whose branch holds that commit, and is told to go on from it.
  const round2 = store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build'))
  assert.match(saidOn(store, round2.id), /from commit ddd4444/)
  // The round after that goes on from the newest commit, too.
  botDoes(store, round2.id, { commit: 'eee5555', outcome: 'NOT MET' }, T0)
  await tick()
  assert.equal(workingJob(store, tripId, 'build'), round2.id)
  assert.match(store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position DESC LIMIT 1', round2.id)[0].body, /from commit eee5555/)
})

// The land step's guard (nothing lands without its passes) has its own tests: engine-land-guard.test.mjs.

test('every scored review is kept in the reviews table with its piece kind and verdict; a skipped one is not', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', SCORED, { now: T0, actor: OWNER })
  const io = { ...fakeIo({ 'land it': () => ({ out: { leaves: { commit: 'aaa1111' } } }) }), changedFiles: async () => ['marketing/steam/capsule.png'] }
  startRequest(store, 'co', { track: 'scored', title: 'Steam kit', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'PASS' }, T0)
  await tick(3)
  botDoes(store, workingJob(store, tripId, 'review'), { verdict: 'VERDICT: FAIL. The capsule is blurry.' }, T0)
  await tick(4)
  const kept = store.objects('SELECT raw FROM reviews')
  assert.equal(kept.length, 1)
  assert.deepEqual([kept[0].piece.kind, kept[0].verdict, kept[0].source], ['kit', 'fail', 'track'])
  assert.match(kept[0].text, /capsule is blurry/)
})

test('a request has one open card at a time: a new question updates it and says how often it was asked', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({ 'land it': () => ({ out: { leaves: { commit: 'aaa1111' } } }) })
  startRequest(store, 'co', { track: 'ruled', title: 'Kit', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  // The build fails straight to the ruler, who asks the owner; the owner sends it back; it fails again and is asked again.
  for (let round = 0; round < 2; round++) {
    const b = workingJob(store, tripId, 'build')
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', b), status: 'cancelled' })
    await tick(round * 10 + 2)
    botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'ASK OWNER: redesign or stop' }, T0)
    await tick(round * 10 + 3)
    if (round === 0) { answerGate(store, tripId, { action: 'back', to: 'build', note: 'one more try' }, { now: T0 + 4000, actor: OWNER }); await tick(round * 10 + 5) }
  }
  const pending = store.objects("SELECT raw FROM cards WHERE status = 'pending'")
  assert.equal(pending.length, 1, 'one open card')
  assert.match(pending[0].title, /\(asked 2 times\)$/)
})

test('a round that ended leaves no job open, a stuck request says so once, and a step is never a request of its own', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }) })
  const request = startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  const job = (id) => store.object('SELECT raw FROM jobs WHERE id = ?', id)
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
  await tick(2)
  // The check's bot gives up: its job blocked, no question. The track sends the work back for round 2.
  const check = workingJob(store, tripId, 'check')
  store.put('jobs', { ...job(check), status: 'blocked' })
  await tick(3)
  const round2 = workingJob(store, tripId, 'build')
  assert.ok(round2, 'round 2 of the build is at work')
  // The blocked check is not left blocked: on the next turn it is closed, with why.
  const settled = await tick(4)
  assert.equal(job(check).status, 'cancelled')
  assert.ok(settled.settled.includes(job(check).identifier))
  assert.match(store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', check).at(-1).body, /Closed by the track: the work went back to an earlier step/)
  assert.equal(job(round2).status, 'todo', 'the round at work is never touched')
  // A track started on one of its own steps is refused.
  assert.throws(() => startRequest(store, 'co', { track: 'crew', jobId: round2, inputs: { brief: 'b' } }, { now: T0, actor: OWNER }), /is a step of a track already/)
  // A trip that gets stuck: its request's job says so once, as blocked; a stopped one is closed.
  const trip = store.object('SELECT raw FROM trips WHERE id = ?', tripId)
  store.put('trips', { ...trip, status: 'stuck', reason: 'Step "land" has nothing after it' })
  await tick(5)
  assert.equal(job(request.jobId).status, 'blocked')
  assert.equal(job(round2).status, 'todo', 'a stuck trip\'s working step is left to the owner')
  await tick(6)
  assert.equal(store.objects('SELECT raw FROM comments WHERE job_id = ?', request.jobId).filter((c) => /cannot go on/.test(c.body)).length, 1, 'said once')
})

test('one request a goal: asking again for a goal that is moving is refused and names the one that carries it', async () => {
  const { store } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const first = startRequest(store, 'co', { track: 'crew', title: 'Harbour: the lamp lights', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  assert.throws(() => startRequest(store, 'co', { track: 'crew', title: 'Fix 1 of Harbour: the lamp lights', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER }),
    new RegExp(`${first.jobCode} already carries this goal`))
  // Another goal, or the same goal once the first is stopped, is asked for as before.
  startRequest(store, 'co', { track: 'crew', title: 'Harbour: the door opens', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  store.put('requests', { ...store.object('SELECT raw FROM requests WHERE id = ?', first.id), status: 'stopped' })
  assert.ok(startRequest(store, 'co', { track: 'crew', title: 'Harbour: the lamp lights', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER }))
})

test('a step is tried at most five times in a trip, whichever lines send it back; then the trip waits for a person', async () => {
  const { store, dataDir } = yard()
  const LOOP = {
    key: 'loop', title: 'Loop', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit'] },
      { id: 'check', kind: 'bot', bot: 'Checker', words: 'Check.', needs: ['commit'], leaves: ['verdict'] },
      { id: 'review', kind: 'bot', bot: 'Judge', words: 'Review.', needs: ['commit'], leaves: ['verdict'] },
      { id: 'decide', kind: 'gate', title: 'Owner decides' },
    ],
    lines: [
      { from: 'build', to: 'check', on: 'pass' }, { from: 'build', to: 'decide', on: 'fail' },
      { from: 'check', to: 'review', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 9, then: 'decide' },
      { from: 'review', to: 'build', on: 'fail', rounds: 9, then: 'decide' }, { from: 'review', to: 'decide', on: 'pass' },
    ],
  }
  saveTrack(store, 'co', LOOP, { now: T0, actor: OWNER })
  const request = startRequest(store, 'co', { track: 'loop', title: 'Harbour: lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  let n = 0
  const tick = () => tickTracks(store, { dataDir, io: fakeIo(), now: T0 + ++n * 1000 })
  await tick()
  const tripId = store.row('SELECT id FROM trips').id
  for (let round = 0; round < 12; round++) {
    const build = workingJob(store, tripId, 'build')
    if (!build) break
    botDoes(store, build, { commit: `aaa${1000 + round}` }, T0)
    await tick()
    const check = workingJob(store, tripId, 'check')
    if (!check) break
    botDoes(store, check, { verdict: 'FAIL: no lamp' + PROOF }, T0)
    await tick()
  }
  const trip = store.object('SELECT raw FROM trips WHERE id = ?', tripId)
  assert.equal(trip.status, 'stuck')
  assert.match(trip.reason, /"build" was tried 5 times/)
  assert.equal(store.row("SELECT COUNT(*) AS n FROM trip_steps WHERE trip_id = ? AND step_id = 'build'", tripId).n, 5)
  await tick()
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId).status, 'blocked', 'its request waits for a person, once')
})

test('a step whose bot left its job open long after its last run fails; one that was held or has a run going waits', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const io = fakeIo()
  await tickTracks(store, { dataDir, io, now: T0 })
  const tripId = store.row('SELECT id FROM trips').id
  const job = workingJob(store, tripId, 'build')
  const HOUR = 3_600_000
  const ended = (status, hoursAgo, at) => store.put('runs', { id: 'r-left', companyId: 'co', agentId: 'b1', issueId: job, status, startedAt: new Date(at - hoursAgo * HOUR - 60_000).toISOString(), finishedAt: status === 'running' ? null : new Date(at - hoursAgo * HOUR).toISOString() })
  const later = T0 + 8 * HOUR
  // Held by a pace: it is waiting its turn.
  ended('failed', 7, later)
  await tickTracks(store, { dataDir, io, now: later })
  assert.equal(workingJob(store, tripId, 'build'), job, 'a held job is left alone')
  // A run is going: it is being worked on.
  ended('running', 7, later)
  await tickTracks(store, { dataDir, io, now: later + 1000 })
  assert.equal(workingJob(store, tripId, 'build'), job)
  // Its run ended well an hour ago: the bot may still close it.
  ended('succeeded', 1, later)
  await tickTracks(store, { dataDir, io, now: later + 2000 })
  assert.equal(workingJob(store, tripId, 'build'), job)
  // Seven hours ago, and the job is still open: the step fails with the reason, and the track moves on.
  ended('succeeded', 7, later)
  await tickTracks(store, { dataDir, io, now: later + 3000 })
  const row = store.objects('SELECT raw FROM trip_steps WHERE job_id = ?', job)[0]
  assert.equal(row.status, 'failed')
  assert.match(row.snapshot.findings, /ended 7 hours ago without closing the job/)
})

const HOUR = 3_600_000

/** A step whose bot's run ended well seven hours before `later`, its job still open. */
async function leftOpen() {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const io = fakeIo()
  await tickTracks(store, { dataDir, io, now: T0 })
  const job = workingJob(store, store.row('SELECT id FROM trips').id, 'build')
  const later = T0 + 8 * HOUR
  store.put('runs', { id: 'r-left', companyId: 'co', agentId: 'b1', issueId: job, status: 'succeeded', startedAt: new Date(later - 7 * HOUR - 60_000).toISOString(), finishedAt: new Date(later - 7 * HOUR).toISOString() })
  const statusAt = async (now) => {
    await tickTracks(store, { dataDir, io, now })
    return store.objects('SELECT raw FROM trip_steps WHERE job_id = ?', job)[0].status
  }
  const listed = (text, ...under) => {
    const file = path.join(dataDir, 'crew', ...under, 'waits.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const waiting = (startedAt, ...under) => listed(JSON.stringify([{ issueId: job, agentId: 'b1', doneFiles: ['/tmp/done'], startedAt: startedAt / 1000 }]), ...under)
  return { store, job, later, statusAt, listed, waiting }
}

test('a bot waiting for what it started is not failed for leaving its job open', async () => {
  for (const under of [['bot-writes'], []]) {
    const { later, statusAt, waiting } = await leftOpen()
    waiting(later - 7 * HOUR, ...under)
    assert.equal(await statusAt(later), 'working', `list under crew/${under.join('')}`)
  }
})

test('when the wait is over, the six hours count from when it was last seen', async () => {
  const { later, statusAt, listed, waiting } = await leftOpen()
  waiting(later - 7 * HOUR, 'bot-writes')
  assert.equal(await statusAt(later), 'working')
  listed('[]', 'bot-writes')
  assert.equal(await statusAt(later + 5 * HOUR), 'working')
  assert.equal(await statusAt(later + 6 * HOUR), 'failed')
})

test('a job with a card waiting for the owner is not failed for being left open', async () => {
  const { store, job, later, statusAt } = await leftOpen()
  store.put('cards', { id: 'card-1', companyId: 'co', issueId: job, kind: 'ask_user_questions', status: 'pending', payload: {}, createdAt: new Date(T0).toISOString() })
  assert.equal(await statusAt(later), 'working')
  assert.equal(await statusAt(later + 4 * 24 * HOUR), 'working')
})

test('no wait and no card, a wait held too long, or a broken list does not keep a left job open', async () => {
  const cases = {
    nothing: () => {},
    'four days old': ({ later, waiting }) => waiting(later - 4 * 24 * HOUR, 'bot-writes'),
    'broken list': ({ listed }) => listed('[{', 'bot-writes'),
    'not a list': ({ listed }) => listed('{"a":1}', 'bot-writes'),
    'empty entry': ({ listed }) => listed('[null]', 'bot-writes'),
  }
  for (const [name, set] of Object.entries(cases)) {
    const at = await leftOpen()
    set(at)
    assert.equal(await at.statusAt(at.later), 'failed', name)
  }
})

test('a request whose own job was cancelled stops its trip', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const request = startRequest(store, 'co', { track: 'crew', title: 'X', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  await tickTracks(store, { dataDir, io: fakeIo(), now: T0 })
  const tripId = store.row('SELECT id FROM trips').id
  const step = workingJob(store, tripId, 'build')
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId), status: 'cancelled' })
  await tickTracks(store, { dataDir, io: fakeIo(), now: T0 + 1000 })
  assert.equal(tripView(store, tripId).status, 'stopped')
  assert.equal(getRequest(store, request.id).status, 'stopped')
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', step).status, 'cancelled', 'the step it held is closed')
})

test('a stuck trip whose job was closed since ends there, so it is no longer shown as held up', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const job = (id) => store.object('SELECT raw FROM jobs WHERE id = ?', id)
  const stuckOne = async (title, closedAs, n) => {
    const request = startRequest(store, 'co', { track: 'crew', title, projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
    await tickTracks(store, { dataDir, io: fakeIo(), now: T0 + n * 10_000 })
    const trip = store.objects('SELECT raw FROM trips WHERE request_id = ?', request.id)[0]
    store.put('trips', { ...trip, status: 'stuck', reason: '"build" was tried 5 times and "check" still failed' })
    await tickTracks(store, { dataDir, io: fakeIo(), now: T0 + n * 10_000 + 1000 })
    assert.equal(job(request.jobId).status, 'blocked', 'the stuck trip blocks its job, as before')
    // A ruling or the owner closes the job: the trip, stuck until now, ends on the next turn and says why.
    store.put('jobs', { ...job(request.jobId), status: closedAs })
    const turn = await tickTracks(store, { dataDir, io: fakeIo(), now: T0 + n * 10_000 + 2000 })
    assert.ok(turn.settled.includes(job(request.jobId).identifier))
    const ended = tripView(store, trip.id)
    assert.equal(ended.status, 'stopped')
    assert.match(ended.reason, new RegExp(`was ${closedAs === 'done' ? 'closed as done' : 'cancelled'} while the track was stuck`))
    assert.equal(getRequest(store, request.id).status, 'stopped')
    assert.equal(job(request.jobId).status, closedAs, 'the job keeps the state it was given')
  }
  await stuckOne('Lamp: the shade', 'done', 1)
  await stuckOne('Lamp: the base', 'cancelled', 2)
})

test('a check that says FAIL and proves none of its findings is read as notes: the work goes on, the notes are kept', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }), 'land it': () => ({ out: { verdict: 'pass', leaves: { commit: 'aaa1111' } } }) })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL\nBLOCKING\n1. I suspect the lamp may flicker.' }, T0)
  await tick(3)
  const view = tripView(store, tripId)
  const check = view.steps.find((s) => s.id === 'check').tries[0]
  assert.equal(check.status, 'passed')
  assert.match(check.snapshot.leaves.notes, /none of its 1 blocking item\(s\) carried a failing test or a reproduction/)
  assert.match(check.snapshot.demoted, /notes/)
  assert.equal(view.steps.find((s) => s.id === 'build').tries.length, 1, 'nothing was sent back')
  assert.ok(io.ran.some((r) => r.line === 'land it'), 'it went on to land')
})

test('a round the owner sends back from another commit gets a job of its own cut from it', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }) })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  const first = workingJob(store, tripId, 'build')
  botDoes(store, first, { commit: 'aaa1111' }, T0)
  await tick(2)
  const SHA = '44a585bf9bd60064cfa56b214a688f7a92316a86'
  for (let n = 0; n < 3; n++) {
    botDoes(store, workingJob(store, tripId, 'check'), { verdict: `FAIL: dark. Start again from ${SHA}.${PROOF}` }, T0)
    await tick(3 + n * 2)
    if (workingJob(store, tripId, 'build')) { assert.equal(workingJob(store, tripId, 'build'), first); botDoes(store, first, { commit: 'aaa1111' }, T0); await tick(4 + n * 2) }
  }
  assert.equal(tripView(store, tripId).current, 'decide')
  // The card's yes sends it back from the one commit the findings name, which is not where the job's branch is.
  answerGate(store, tripId, { action: 'approve' }, { now: T0 + 20_000, actor: OWNER })
  await tick(21)
  const again = workingJob(store, tripId, 'build')
  assert.notEqual(again, first)
  assert.equal(store.object('SELECT raw FROM jobs WHERE id = ?', again).startFrom, SHA)
})

test('a check that closed with no verdict is not read as notes: it stays a fail', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }), 'land it': () => ({ out: { verdict: 'pass' } }) })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  botDoes(store, workingJob(store, tripId, 'build'), { commit: 'aaa1111' }, T0)
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'check'), { report: 'I looked at it.' }, T0)
  await tick(3)
  const check = tripView(store, tripId).steps.find((s) => s.id === 'check').tries[0]
  assert.equal(check.snapshot.verdict, 'fail')
  assert.equal(check.snapshot.demoted, undefined)
  assert.ok(!io.ran.some((r) => r.line === 'land it'), 'nothing landed')
})

test('a job sent back is idle from when it was sent back, and the round before\'s documents are not its answer', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({ 'run tests': () => ({ out: { verdict: 'pass' } }) })
  startRequest(store, 'co', { track: 'crew', title: 'Add a lamp', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (ms) => tickTracks(store, { dataDir, io, now: T0 + ms })
  await tick(1000)
  const tripId = store.row('SELECT id FROM trips').id
  const build = workingJob(store, tripId, 'build')
  store.put('runs', { id: 'r1', companyId: 'co', agentId: 'b1', issueId: build, status: 'succeeded', startedAt: new Date(T0).toISOString(), finishedAt: new Date(T0 + 1500).toISOString() })
  botDoes(store, build, { commit: 'aaa1111' }, T0)
  await tick(2000)
  // The check fails ten hours later; the build goes back to its own job, whose last run ended ten hours before.
  botDoes(store, workingJob(store, tripId, 'check'), { verdict: 'FAIL: dark' + PROOF }, T0)
  const later = 10 * 3_600_000
  await tick(later)
  assert.equal(workingJob(store, tripId, 'build'), build)
  await tick(later + 60_000)
  assert.equal(workingJob(store, tripId, 'build'), build, 'not failed at once for its last round\'s quiet hours')
  // Closed again with nothing new: the old commit document is not read as this round's answer.
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', build), status: 'done' })
  await tick(later + 120_000)
  const tries = tripView(store, tripId).steps.find((s) => s.id === 'build').tries
  assert.equal(tries.at(-1).status === 'stale' ? tries.at(-1).snapshot.verdict : tries.at(-1).snapshot?.verdict, 'fail')
  assert.match(tries.at(-1).snapshot.findings, /did not leave commit/)
})

test('a ruling that says PASS and names the commit hands that commit to the next step, so a build that never left one is not stuck', async () => {
  const { store, dataDir } = yard()
  const RULED = {
    key: 'ruled', title: 'Build, rule, land', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'land', kind: 'script', command: 'land it', needs: ['commit', 'report'], leaves: ['commit'] },
    ],
    lines: [{ from: 'build', to: 'land', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' }, { from: 'land', to: 'rule', on: 'fail' }],
  }
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({ 'land it': () => ({ out: { verdict: 'pass', leaves: { commit: 'abc1234' } } }) })
  startRequest(store, 'co', { track: 'ruled', title: 'Fix the sims', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  // The build's job is cancelled: it leaves no commit, and the trip goes to the ruling.
  const build = workingJob(store, tripId, 'build')
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', build), status: 'cancelled' })
  await tick(2)
  assert.equal(tripView(store, tripId).current, 'rule')
  // The ruling's PASS names the commit to land, in its own words (nothing else holds it).
  botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'PASS. Land commit 53e702cc (branch x) as it is.' }, T0)
  await tick(3)
  await tick(4)
  assert.notEqual(tripView(store, tripId).status, 'stuck', tripView(store, tripId).reason)
  assert.equal(io.ran.at(-1).line, 'land it')
  assert.equal(io.ran.at(-1).env.BOTYARD_IN_COMMIT, '53e702cc')
  assert.equal(rulingCommit('FAIL. Land 53e702cc'), '', 'a FAIL names no commit to land')
  assert.equal(rulingCommit('VERDICT: PASS. Land 53e702cc as it is'), '53e702cc')
  assert.equal(rulingCommit('PASS: land the branch'), '')
  assert.equal(rulingCommit('VERDICT: PASS. Land NGE-1 (9fcf12fa, merged with main as 472eeec1) as it is.'), '9fcf12fa', 'the first commit named after "land"')
  assert.equal(rulingCommit('PASS. NGE-1 lands as it is, at 9fcf12fa'), '9fcf12fa')
  // As a ruling's verdict is stored, word for word but for the job's number.
  assert.equal(rulingCommit("PASS. NGE-1 (9fcf12fa, merged with main as 472eeec1) lands as it is.\nWAIVER: the check (only its device run) and the review, for this change only."), '9fcf12fa')
  assert.equal(rulingCommit('PASS. Land the defaced facade as it is'), '', 'a word of letters a to f is not a commit')
  assert.equal(rulingCommit('PASS. It is good. The check ran on 9fcf12fa.'), '', 'a commit in another sentence is not the one to land')
  assert.equal(rulingCommit("VERDICT: PASS\nNEXT: Karen's scored look round on 17f00f84 (the track's review step, which follows this PASS)"), '17f00f84', 'a PASS naming its commit for the review hands it on')
  assert.equal(rulingCommit('PASS. Review of 17f00f84 next. Land 53e702cc as it is'), '53e702cc', 'a land sentence wins over a review one')
  assert.equal(rulingCommit("FAIL. Karen's scored look round on 17f00f84"), '', 'a FAIL hands nothing on')
  assert.equal(rulingCommit("PASS. Karen's scored look round comes next"), '', 'a PASS with no commit names none')
  assert.equal(rulingCommit('PASS. The review of the defaced facade is next'), '', 'a word of letters a to f is not a commit')
  // The PASS's own opening sentence names the commit that passed (18 Dec 2026: "PASS from bfab2feb. WAIVER: ..." stuck its trip).
  assert.equal(rulingCommit('PASS from bfab2feb. WAIVER: the check and the scored review, only as far as they read the missing 1.5.0 builds.'), 'bfab2feb')
  assert.equal(rulingCommit('VERDICT: PASS on 9f03fcef (LH-12 tip)'), '9f03fcef')
  assert.equal(rulingCommit('PASS: be0960c4 meets the brief'), 'be0960c4')
  assert.equal(rulingCommit('PASS from 9fcf12fa. Land 53e702cc as it is'), '53e702cc', 'a land sentence wins over the opening one')
  assert.equal(rulingCommit('FAIL from 9fcf12fa'), '', 'a FAIL hands nothing on')
})

test('a ruling that sends the work back opens a new budget of tries, so a build cancelled past the cap is not stuck after the ruling', async () => {
  const { store, dataDir } = yard()
  const RULED = {
    key: 'ruled2', title: 'Build, rule, land', inputs: ['brief'], maxTries: 1,
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'land', kind: 'script', command: 'land it', needs: ['commit'], leaves: ['commit'] },
    ],
    lines: [{ from: 'build', to: 'land', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 2, then: 'rule' }, { from: 'land', to: 'rule', on: 'fail' }],
  }
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({})
  startRequest(store, 'co', { track: 'ruled2', title: 'Fix', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build')), status: 'cancelled' })
  await tick(2)
  botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'FAIL. Rebuild from 1c569e41 and fix the scratch.' }, T0)
  await tick(3)
  await tick(4)
  const view = tripView(store, tripId)
  assert.notEqual(view.status, 'stuck', view.reason)
  assert.equal(view.current, 'build')
})

test('a ruling that passes a brief starts the build, and a ruling that passes a build still hands its commit on', async () => {
  // The crew-track shape: a brief check, a written brief, a build, a ruling, a scored review, landing.
  // Project and jobs are made up: project "Lighthouse", jobs LH-n (this yard's prefix).
  const TRACK = {
    key: 'brief-then-build', title: 'Brief, build, review, land', inputs: ['words'],
    steps: [
      { id: 'brief', kind: 'script', title: 'Brief check', command: 'brief check', leaves: ['brief'] },
      { id: 'write-brief', kind: 'bot', bot: 'Builder', title: 'Write the brief', needs: ['words'], leaves: ['brief'] },
      { id: 'build', kind: 'bot', bot: 'Builder', title: 'Build', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', title: 'Ruling', ruling: true, leaves: ['verdict'] },
      { id: 'review', kind: 'bot', bot: 'Checker', title: 'Scored review', needs: ['brief', 'commit'], leaves: ['verdict'] },
      { id: 'land', kind: 'script', title: 'Land', command: 'land it', needs: ['commit'], leaves: ['commit'] },
    ],
    lines: [
      { from: 'brief', to: 'build', on: 'pass' }, { from: 'brief', to: 'write-brief', on: 'fail' },
      { from: 'write-brief', to: 'build', on: 'pass' }, { from: 'write-brief', to: 'rule', on: 'fail' },
      { from: 'build', to: 'review', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' },
      { from: 'rule', to: 'review', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
      { from: 'review', to: 'land', on: 'pass' }, { from: 'review', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
      { from: 'land', to: 'rule', on: 'fail' },
    ],
  }
  const setup = (briefCheck) => {
    const { store, dataDir } = yard()
    store.put('projects', { ...store.object('SELECT raw FROM projects WHERE id = ?', 'p1'), name: 'Lighthouse' }, { position: 0 })
    saveTrack(store, 'co', TRACK, { now: T0, actor: OWNER })
    const io = fakeIo({
      'brief check': () => briefCheck,
      'land it': () => ({ out: { verdict: 'pass', leaves: { commit: 'abc1234' } } }),
    })
    startRequest(store, 'co', { track: 'brief-then-build', title: 'Fit the lamp', projectId: 'p1', inputs: { words: 'Fit the lamp in the hall.' } }, { now: T0, actor: OWNER })
    const tripId = store.row('SELECT id FROM trips').id
    const tick = async (n) => { await tickTracks(store, { dataDir, io, now: T0 + n * 1000 }); return tripView(store, tripId) }
    return { store, dataDir, io, tripId, tick }
  }

  // The brief check fails, the written brief fails its check, and the ruling passes the brief with no
  // commit named. Nothing has been built, so the trip must start the build, not go to the review.
  {
    const { store, tripId, tick } = setup({ exitCode: 1, out: { verdict: 'fail', findings: 'missing COSTS', leaves: {} } })
    await tick(1)
    assert.equal(tripView(store, tripId).current, 'write-brief')
    botDoes(store, workingJob(store, tripId, 'write-brief'), { brief: 'LH brief: fit the lamp', verdict: 'FAIL: the brief check still fails' + PROOF }, T0)
    await tick(2)
    assert.equal(tripView(store, tripId).current, 'rule')
    botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'VERDICT: PASS for the brief, with the brief check waived. COSTS: one build session.' }, T0)
    const view = await tick(3)
    assert.notEqual(view.status, 'stuck', view.reason)
    assert.equal(view.current, 'build', 'a ruling passing a brief starts its build')
    const buildJob = workingJob(store, tripId, 'build')
    assert.ok(buildJob, 'the build step has a job')
    assert.match(store.object('SELECT raw FROM jobs WHERE id = ?', buildJob).identifier, /^LH-/, 'made-up job code')
    assert.match(saidOn(store, buildJob), /LH brief: fit the lamp/, 'the build is handed the brief that was passed')
  }

  // A ruling passing a build names no new work to do: it still hands its commit on, as today, to the review.
  {
    const { store, io, tripId, tick } = setup({ out: { verdict: 'pass', leaves: { brief: 'LH brief: fit the lamp' } } })
    await tick(1)
    assert.equal(tripView(store, tripId).current, 'build')
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build')), status: 'cancelled' })
    await tick(2)
    assert.equal(tripView(store, tripId).current, 'rule')
    botDoes(store, workingJob(store, tripId, 'rule'), { verdict: 'PASS. Land commit 53e702cc as it is.' }, T0)
    const view = await tick(3)
    assert.notEqual(view.status, 'stuck', view.reason)
    assert.equal(view.current, 'review', 'a ruling passing a build goes on as its pass line says')
    assert.match(saidOn(store, workingJob(store, tripId, 'review')), /53e702cc/, 'the review is handed the commit the ruling named')
    botDoes(store, workingJob(store, tripId, 'review'), { verdict: 'PASS: true to the brief' }, T0)
    await tick(4)
    await tick(5)
    assert.equal(tripView(store, tripId).status, 'done')
    assert.equal(io.ran.at(-1).env.BOTYARD_IN_COMMIT, '53e702cc')
  }
})

test('a trip stuck for a missing commit goes on by itself once a passing ruling names it, and stays stuck while a need is missing', async () => {
  const { store, dataDir } = yard()
  const RULED = {
    key: 'ruled', title: 'Build, rule, land', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'land', kind: 'script', command: 'land it', needs: ['commit', 'report'], leaves: ['commit'] },
    ],
    lines: [{ from: 'build', to: 'land', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' }, { from: 'land', to: 'rule', on: 'fail' }],
  }
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({ 'land it': () => ({ out: { verdict: 'pass', leaves: { commit: 'abc1234' } } }) })
  startRequest(store, 'co', { track: 'ruled', title: 'Fix the sims', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  const build = workingJob(store, tripId, 'build')
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', build), status: 'cancelled' })
  await tick(2)
  // The ruling passes but names no commit: the landing is stuck.
  const rule = workingJob(store, tripId, 'rule')
  botDoes(store, rule, { verdict: 'PASS. Good work.' }, T0)
  await tick(3)
  await tick(4)
  assert.equal(tripView(store, tripId).status, 'stuck')
  assert.match(tripView(store, tripId).reason, /needs commit, report, and nothing left it/)
  const journalLines = () => store.rows("SELECT id FROM step_journal WHERE trip_id = ? AND raw LIKE '%resumed%'", tripId).length
  await tick(5)
  assert.equal(tripView(store, tripId).status, 'stuck', 'still missing a need: stays stuck')
  assert.equal(journalLines(), 0)
  // The ruling's words now name the commit (the owner's fix of the row): the trip goes on by itself.
  const row = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = 'rule' AND status = 'passed'", tripId)[0]
  store.put('trip_steps', { ...row, snapshot: { ...row.snapshot, leaves: { ...row.snapshot.leaves, verdict: "VERDICT: PASS\nNEXT: Karen's scored look round on 17f00f84" } } })
  await tick(6)
  await tick(7)
  assert.notEqual(tripView(store, tripId).status, 'stuck', tripView(store, tripId).reason)
  assert.equal(io.ran.at(-1).env.BOTYARD_IN_COMMIT, '17f00f84')
  assert.equal(journalLines(), 1)
})

/** The real stuck shape: a build sent back (its try stale, a commit left) then failed with none, and a ruling with a verdict. */
async function staleBuildThenRuling(verdict, { leaveCommit = true } = {}) {
  const { store, dataDir } = yard()
  const RULED = {
    key: 'ruled', title: 'Build, rule, review', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'review', kind: 'script', command: 'review it', needs: ['commit', 'report'], leaves: ['verdict'] },
    ],
    lines: [{ from: 'build', to: 'review', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'rule', to: 'review', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 1, then: 'rule' }, { from: 'review', to: 'rule', on: 'fail' }],
  }
  saveTrack(store, 'co', RULED, { now: T0, actor: OWNER })
  const io = fakeIo({ 'review it': () => ({ out: { verdict: 'pass', leaves: { verdict: 'PASS' } } }) })
  startRequest(store, 'co', { track: 'ruled', title: 'Paint the frames', projectId: 'p1', inputs: { brief: 'b' } }, { now: T0, actor: OWNER })
  const tick = (n) => tickTracks(store, { dataDir, io, now: T0 + n * 1000 })
  await tick(1)
  const tripId = store.row('SELECT id FROM trips').id
  const build = workingJob(store, tripId, 'build')
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', build), status: 'cancelled' })
  await tick(2)
  if (leaveCommit) {
    // An earlier try of the build, sent back since (stale), that did leave a commit.
    const failed = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = 'build'", tripId)[0]
    store.put('trip_steps', { ...failed, id: 'stale-try', status: 'stale', try: 0, createdAt: new Date(T0 - 1000).toISOString(), snapshot: { verdict: 'pass', leaves: { commit: '17f00f844045803316b8da1efc2e55b49c8ada0c', report: 'built' }, findings: '' } })
  }
  botDoes(store, workingJob(store, tripId, 'rule'), { verdict }, T0)
  await tick(3)
  await tick(4)
  return { store, tripId, io, view: () => tripView(store, tripId) }
}

test('a passing ruling that names no commit hands on the commit the build left in a stale try', async () => {
  const { view, io } = await staleBuildThenRuling('PASS. VERDICT: PASS to the scored review. WAIVER: the check.')
  assert.notEqual(view().status, 'stuck', view().reason)
  assert.equal(io.ran.at(-1).line, 'review it')
  assert.equal(io.ran.at(-1).env.BOTYARD_IN_COMMIT, '17f00f844045803316b8da1efc2e55b49c8ada0c')
})

test('a ruling that does not pass hands no commit on, and a build that never left one stays stuck', async () => {
  for (const verdict of ['FAIL. Fix the palette.', 'STOP. Not worth it.', 'ASK OWNER. Spend or not?']) {
    const { io } = await staleBuildThenRuling(verdict)
    assert.ok(!io.ran.some((r) => r.line === 'review it'), `${verdict} went on`)
  }
  const { view, io, store, tripId } = await staleBuildThenRuling('PASS. Good work.', { leaveCommit: false })
  assert.equal(view().status, 'stuck')
  assert.match(view().reason, /needs commit, report, and nothing left it/)
  assert.ok(!io.ran.some((r) => r.line === 'review it'))
  assert.equal(store.rows("SELECT id FROM step_journal WHERE trip_id = ? AND raw LIKE '%resumed%'", tripId).length, 0)
})

test('a request starts from the commit its job or its brief names, when nobody handed the track one', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', CREW, { now: T0, actor: OWNER })
  const io = fakeIo({}, {})
  const buildOf = async (request) => {
    await tickTracks(store, { dataDir, io, now: T0 })
    const trip = store.objects('SELECT raw FROM trips WHERE request_id = ?', request.id)[0]
    return store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, trip.id, 'build'))
  }
  const ask = (title, more) => startRequest(store, 'co', { track: 'crew', title, projectId: 'p1', inputs: { brief: 'b', ...(more.inputs || {}) }, ...more.body }, { now: T0, actor: OWNER })
  // A queued job made with a start commit, put on the track later by a script that did not say it again.
  store.put('jobs', { id: 'q1', companyId: 'co', identifier: 'LH-90', title: 'Lamp, second round', description: 'Build the lamp.', status: 'todo', projectId: 'p1', startFrom: '43a1b9d1', createdAt: new Date(T0).toISOString() })
  assert.equal((await buildOf(ask('', { body: { jobId: 'q1' } }))).startFrom, '43a1b9d1')
  // The brief says it in the middle of a line.
  assert.equal((await buildOf(ask('Crowns', { body: { words: 'WHERE: render/. Start from commit 4e7d8d84 (the last round), merged with main.' } }))).startFrom, '4e7d8d84')
  // What the track is handed wins; a brief that names none starts from the main line.
  assert.equal((await buildOf(ask('Bells', { body: { words: 'Start from commit 4e7d8d84.' }, inputs: { base: 'aaaaaaa1' } }))).startFrom, 'aaaaaaa1')
  assert.ok(!(await buildOf(ask('Ropes', { body: { words: 'Start from the main line, see commit notes.' } }))).startFrom)
  assert.equal(startOf(null, 'nothing'), '')
})

/** The commit the last send-back written on a job tells its bot to go on from. */
const sentBackFrom = (store, jobId) => [...saidOn(store, jobId).matchAll(/and folder, from commit (\w+)/g)].at(-1)?.[1]

/** A build, a check and a ruling that can send the work back, with the build's first round done on aaa1111. */
async function buildCheckRule(inputs = {}) {
  const { store, dataDir } = yard()
  const REDO = {
    key: 'redo', title: 'Build, check, rule', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'check', kind: 'bot', bot: 'Checker', words: 'Check.', needs: ['commit'], leaves: ['verdict'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'land', kind: 'script', command: 'land it', needs: ['commit'], leaves: ['commit'] },
    ],
    lines: [{ from: 'build', to: 'check', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'check', to: 'land', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 1, then: 'rule' }, { from: 'rule', to: 'land', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 3, then: 'rule' }, { from: 'land', to: 'rule', on: 'fail' }],
  }
  saveTrack(store, 'co', REDO, { now: T0, actor: OWNER })
  const io = fakeIo({})
  startRequest(store, 'co', { track: 'redo', title: 'Draw the harbour', projectId: 'p1', inputs: { brief: 'b', ...inputs } }, { now: T0, actor: OWNER })
  let n = 0
  const tick = () => tickTracks(store, { dataDir, io, now: T0 + (n += 1) * 1000 })
  await tick()
  const tripId = store.row('SELECT id FROM trips').id
  const does = async (step, docs) => { botDoes(store, workingJob(store, tripId, step), docs, T0 + n * 1000); await tick() }
  const next = () => store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build'))
  await does('build', { commit: 'aaa1111', report: 'Drew it.\nCHANGE: LARGE' })
  return { does, next, store, tripId }
}

test('a round that changed nothing does not set where the next round starts', async () => {
  // The closing line in the report, or only in the last comment beside a report document.
  for (const inComment of [false, true]) {
    const { does, next, store, tripId } = await buildCheckRule()
    await does('check', { verdict: 'FAIL: too dark' + PROOF })
    if (inComment) {
      const { addComment } = await import('../server/engine/write.mjs')
      addComment(store, workingJob(store, tripId, 'build'), { body: 'Nothing kept.\nCHANGE: NONE' }, { now: T0 + 3500, actor: { agent: 'b1' } })
    }
    await does('build', { commit: 'e4a8ba3', report: inComment ? 'No change.' : 'No change.\n**CHANGE:** NONE\nCOMMIT: e4a8ba3' })
    await does('check', { verdict: 'FAIL: still dark' + PROOF })
    await does('rule', { verdict: 'FAIL. Lighten the sky.' })
    assert.equal(sentBackFrom(store, next().id), 'aaa1111', inComment ? 'comment' : 'report')
  }
})

test('a report that quotes the round before keeps its own real work: only its last CHANGE line counts', async () => {
  const quoted = 'The round before ended:\nCHANGE: NONE\nThis time I lightened the sky.'
  // The closing line in the report itself, or in the last comment beside a report document that only quotes.
  for (const inComment of [false, true]) {
    const { does, next, store, tripId } = await buildCheckRule()
    await does('check', { verdict: 'FAIL: too dark' + PROOF })
    if (inComment) {
      const { addComment } = await import('../server/engine/write.mjs')
      addComment(store, workingJob(store, tripId, 'build'), { body: `${quoted}\nCHANGE: LARGE\nCOMMIT: bbb2222` }, { now: T0 + 3500, actor: { agent: 'b1' } })
    }
    await does('build', { commit: 'bbb2222', report: inComment ? quoted : `${quoted}\nCHANGE: LARGE\nCOMMIT: bbb2222` })
    await does('check', { verdict: 'FAIL: a bit more' + PROOF })
    await does('rule', { verdict: 'FAIL. A bit more.' })
    assert.equal(sentBackFrom(store, next().id) || next().startFrom, 'bbb2222', inComment ? 'comment' : 'report')
  }
})

test('a failing ruling that names a start commit sets where the next round starts, until a newer try leaves work', async () => {
  const { does, next, store } = await buildCheckRule()
  await does('check', { verdict: 'FAIL: too dark' + PROOF })
  await does('build', { commit: 'bbb2222', report: 'Again.' })
  await does('check', { verdict: 'FAIL: worse' + PROOF })
  await does('rule', { verdict: 'FAIL. The last round made it worse.\nStart from commit c0ffee12 and lighten the sky.' })
  assert.equal(next().startFrom, 'c0ffee12')
  // That round changes nothing: the ruling's commit still holds.
  await does('build', { commit: 'e4a8ba3', report: 'No change.\nCHANGE: NONE' })
  await does('check', { verdict: 'FAIL: unchanged' + PROOF })
  await does('rule', { verdict: 'FAIL. Do the plan.' })
  assert.equal(next().startFrom, 'c0ffee12')
  // A round with real work is newer than the ruling's commit.
  await does('build', { commit: 'ddd4444', report: 'Lightened.' })
  await does('check', { verdict: 'FAIL: a little more' + PROOF })
  await does('rule', { verdict: 'FAIL. A little more. Do not start from commit fff9999 again.' })
  // The same job carries on, told the commit of its own newest work.
  assert.equal(sentBackFrom(store, next().id), 'ddd4444')
})

test('a ruling that sends a job back to where it was cut gets a new job, not the branch with the rejected work', async () => {
  const { does, next } = await buildCheckRule({ base: 'abc0001' })
  await does('check', { verdict: 'FAIL: too dark' + PROOF })
  const first = next().id
  await does('build', { commit: 'bbb2222', report: 'Again.' })
  await does('check', { verdict: 'FAIL: worse' + PROOF })
  await does('rule', { verdict: 'FAIL. Both rounds are worse.\nStart from commit abc0001.' })
  assert.notEqual(next().id, first)
  assert.equal(next().startFrom, 'abc0001')
})

/** A build whose newest try was cut from a1d0001 and left nothing, then a ruling, then a scored look that fails. */
async function cancelledBuildRuled(verdict) {
  const { store, dataDir } = yard()
  const LOOK = {
    key: 'look', title: 'Build, rule, review', inputs: ['brief'],
    steps: [
      { id: 'build', kind: 'bot', bot: 'Builder', words: 'Build.', needs: ['brief'], leaves: ['commit', 'report'] },
      { id: 'rule', kind: 'bot', bot: 'Judge', ruling: true, words: 'Decide.', leaves: ['verdict'] },
      { id: 'review', kind: 'bot', bot: 'Checker', words: 'Score.', needs: ['commit'], leaves: ['verdict'] },
    ],
    lines: [{ from: 'build', to: 'review', on: 'pass' }, { from: 'build', to: 'rule', on: 'fail' }, { from: 'rule', to: 'review', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 3, then: 'rule' }, { from: 'review', to: 'build', on: 'fail', rounds: 3, then: 'rule' }],
  }
  saveTrack(store, 'co', LOOK, { now: T0, actor: OWNER })
  const io = fakeIo({})
  startRequest(store, 'co', { track: 'look', title: 'Paint the lamp', projectId: 'p1', inputs: { brief: 'b', base: 'a1d0001' } }, { now: T0, actor: OWNER })
  let n = 0
  const tick = () => tickTracks(store, { dataDir, io, now: T0 + (n += 1) * 1000 })
  await tick()
  const tripId = store.row('SELECT id FROM trips').id
  const next = () => store.object('SELECT raw FROM jobs WHERE id = ?', workingJob(store, tripId, 'build'))
  const does = async (step, docs) => { botDoes(store, workingJob(store, tripId, step), docs, T0 + n * 1000); await tick() }
  store.put('jobs', { ...next(), status: 'cancelled' })
  await tick()
  await does('rule', { verdict })
  return { does, next, store, tripId }
}

const LOOK_FAIL = { verdict: 'FAIL: the sky is flat' + PROOF }

test('a review that fails the commit a ruling passed starts the next round from that commit, not an older one', async () => {
  const { does, next, store, tripId } = await cancelledBuildRuled('PASS on 5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e')
  await does('review', LOOK_FAIL)
  assert.equal(next().startFrom, '5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e')
  assert.equal(baseOf(store, tripId, 'build'), '5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab1e')
})

test('a later build try that leaves work of its own replaces the commit a ruling passed', async () => {
  const { does, next, store, tripId } = await cancelledBuildRuled('PASS on 5ca1ab1e')
  await does('review', LOOK_FAIL)
  await does('build', { commit: 'ddd4444', report: 'Lightened.' })
  await does('review', LOOK_FAIL)
  assert.equal(baseOf(store, tripId, 'build'), 'ddd4444')
  assert.equal(sentBackFrom(store, next().id) || next().startFrom, 'ddd4444')
})

test('between a passing and a failing ruling that both name a commit, the newer one sets the start', async () => {
  const passLast = await cancelledBuildRuled('FAIL. Not yet.\nStart from commit c0ffee12.')
  passLast.store.put('jobs', { ...passLast.next(), status: 'cancelled' })
  await passLast.does('build', {})
  await passLast.does('rule', { verdict: 'PASS on 5ca1ab1e' })
  assert.equal(baseOf(passLast.store, passLast.tripId, 'build'), '5ca1ab1e')
  const failLast = await cancelledBuildRuled('PASS on 5ca1ab1e')
  await failLast.does('review', LOOK_FAIL)
  failLast.store.put('jobs', { ...failLast.next(), status: 'cancelled' })
  await failLast.does('build', {})
  await failLast.does('rule', { verdict: 'FAIL. Worse.\nStart from commit c0ffee12.' })
  assert.equal(baseOf(failLast.store, failLast.tripId, 'build'), 'c0ffee12')
})

test('a passing ruling that names no commit, or one on another step\'s work, leaves the next start as it was', async () => {
  const { does, store, tripId } = await buildCheckRule()
  await does('check', { verdict: 'FAIL: too dark' + PROOF })
  await does('build', { commit: 'bbb2222', report: 'Again.' })
  const at = new Date(T0 + 60_000).toISOString()
  const ruling = (id, stepId, verdict) => store.put('trip_steps', { id, tripId, stepId, tryNumber: 1, status: 'stale', snapshot: { verdict: 'pass', leaves: { verdict } }, createdAt: at })
  ruling('bare', 'rule', 'PASS. Good work.')
  assert.equal(baseOf(store, tripId, 'build'), 'bbb2222')
  // The check is not a ruling, so what it passed is not a ruled start.
  ruling('check-says', 'check', 'PASS on 5ca1ab1e')
  assert.equal(baseOf(store, tripId, 'build'), 'bbb2222')
  // The ruling's fail line leads to the build only: what it passes says nothing about where the check starts.
  ruling('named', 'rule', 'PASS on 5ca1ab1e')
  assert.equal(baseOf(store, tripId, 'check'), '')
  assert.equal(baseOf(store, tripId, 'build'), '5ca1ab1e')
})
