/** Crash-proof track steps (journal.mjs): the step journal, going on after a restart, retry rules, idempotency keys and replay. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { openStore } from '../server/engine/store.mjs'
import { answer } from '../server/engine/api.mjs'
import { checkTrack, replayRequest, saveTrack, startRequest, stopTrip, tickTracks } from '../server/engine/tracks.mjs'
import { RETRY_DEFAULTS, journalOf, resumeTrips, retryRuleOf, takeScriptEffects } from '../server/engine/journal.mjs'

const OWNER = { user: 'local-board' }
const T0 = Date.parse('2026-12-01T09:00:00Z')
const S = 1000

function yard(file = ':memory:') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-durable-'))
  const store = openStore(file === 'disk' ? path.join(dataDir, 'studio.db') : file)
  seed(store)
  return { store, dataDir }
}
function seed(store) {
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
}

/** Scripts that answer from a table; a script set to `hang` never ends and its keeper looks alive; `lose` dies with no result. */
function fakeIo(scripts = {}) {
  const ran = []
  const alive = new Set()
  return {
    ran,
    hung: alive,
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      const line = spec.args.at(-1)
      ran.push(line)
      const act = scripts[line]
      if (!act) throw new Error(`no fake for ${line}`)
      const said = act(spec, ran.filter((l) => l === line).length) || {}
      if (said.hang) { alive.add(spec.pidFile); fs.writeFileSync(spec.pidFile, JSON.stringify({ keeper: spec.pidFile })); return 1 }
      if (said.lose) return 1
      if (said.out) fs.writeFileSync(spec.env.BOTYARD_STEP_OUT, JSON.stringify(said.out))
      fs.writeFileSync(spec.logFile, '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode: said.exitCode ?? 0, timedOut: Boolean(said.timedOut) }))
      return 1
    },
    alive: (pid) => alive.has(pid),
    inMain: async () => true,
  }
}
/** A hung script that now ends with a pass. */
function finish(io, dataDir, out = { verdict: 'pass' }) {
  for (const pidFile of io.hung) {
    const dir = path.dirname(pidFile)
    fs.writeFileSync(path.join(dir, 'out.json'), JSON.stringify(out))
    fs.writeFileSync(path.join(dir, 'log.ndjson'), '')
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ exitCode: 0, timedOut: false }))
  }
  io.hung.clear()
}

const THREE = {
  key: 'three', title: 'Three scripts', delivers: 'nothing',
  steps: [
    { id: 'one', kind: 'script', command: 'one', leaves: ['a'] },
    { id: 'two', kind: 'script', command: 'two', needs: ['a'], leaves: ['b'] },
    { id: 'three', kind: 'script', command: 'three', needs: ['b'] },
    { id: 'look', kind: 'gate', title: 'You look' },
  ],
  lines: [
    { from: 'one', to: 'two', on: 'pass' }, { from: 'one', to: 'look', on: 'fail' },
    { from: 'two', to: 'three', on: 'pass' }, { from: 'two', to: 'look', on: 'fail' },
    { from: 'three', to: 'look', on: 'always' },
  ],
}
const rows = (store, stepId) => store.objects('SELECT raw FROM trip_steps WHERE step_id = ? ORDER BY created_at, try_number', stepId)
const tripOf = (store) => store.object('SELECT raw FROM trips')

test('every step a job takes is written to the journal: what went in, what came out, its attempt and its time', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', THREE, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'three', title: 'Count things', inputs: {} }, { now: T0, actor: OWNER })
  const io = fakeIo({ one: () => ({ out: { leaves: { a: 'apple' } } }), two: () => ({ out: { leaves: { b: 'banana' } } }), three: () => ({}) })
  await tickTracks(store, { dataDir, io, now: T0 })
  const lines = journalOf(store, tripOf(store).id)
  const of = (step) => lines.filter((l) => l.stepId === step).map((l) => l.event)
  assert.deepEqual(of('one'), ['queued', 'started', 'passed'])
  assert.deepEqual(of('two'), ['queued', 'started', 'passed'])
  const started = lines.find((l) => l.stepId === 'two' && l.event === 'started')
  assert.equal(started.input.findings, undefined)
  const passed = lines.find((l) => l.stepId === 'two' && l.event === 'passed')
  assert.equal(passed.output.leaves.b, 'banana')
  assert.equal(passed.attempt, 1)
  assert.equal(passed.try, 1)
  assert.equal(typeof passed.ms, 'number')
  assert.ok(passed.at)
  // The gate is waiting: its card is a side effect kept under the try's key.
  assert.equal(store.row("SELECT COUNT(*) AS n FROM effects WHERE kind = 'card'").n, 1)
})

test('an engine that restarts mid-job goes on from the last step that ended, and runs nothing before it again', async () => {
  const { store, dataDir } = yard('disk')
  const file = store.file
  saveTrack(store, 'co', THREE, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'three', title: 'Count things', inputs: {} }, { now: T0, actor: OWNER })
  const io = fakeIo({ one: () => ({ out: { leaves: { a: 'apple' } } }), two: () => ({ hang: true }), three: () => ({}) })
  await tickTracks(store, { dataDir, io, now: T0 })
  assert.equal(tripOf(store).current, 'two')
  store.close()

  // The engine is started again: the store is the same file.
  const again = openStore(file)
  const resumed = resumeTrips(again, T0 + 60 * S)
  assert.equal(resumed.length, 1)
  assert.equal(resumed[0].current, 'two')
  assert.equal(resumed[0].lastEnded.stepId, 'one')
  // The script went on under its own keeper while the engine was away, and has ended now.
  finish(io, dataDir, { verdict: 'pass', leaves: { b: 'banana' } })
  await tickTracks(again, { dataDir, io, now: T0 + 61 * S })
  assert.deepEqual(io.ran, ['one', 'two', 'three'], 'no step ran twice')
  assert.equal(tripOf(again).current, 'look')
  assert.ok(journalOf(again, tripOf(again).id).some((l) => l.event === 'resumed' && l.stepId === 'two'))
  again.close()
})

test('a try started again after a crash before it was saved finds its side effects by key: one job, one script, one card', async () => {
  const { store, dataDir } = yard()
  const BOT = {
    key: 'bot-gate', delivers: 'nothing', inputs: ['brief'],
    steps: [{ id: 'build', kind: 'bot', bot: 'Builder', needs: ['brief'] }, { id: 'run', kind: 'script', command: 'go' }, { id: 'look', kind: 'gate' }],
    lines: [{ from: 'build', to: 'run', on: 'pass' }, { from: 'build', to: 'look', on: 'fail' }, { from: 'run', to: 'look', on: 'always' }],
  }
  saveTrack(store, 'co', BOT, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'bot-gate', title: 'Make a lamp', inputs: { brief: 'a lamp' } }, { now: T0, actor: OWNER })
  const io = fakeIo({ go: () => ({ hang: true }) })
  // The engine dies after it made the step's job and before it saved the try: the try is still "waiting".
  const crash = (stepId) => { const row = rows(store, stepId).at(-1); store.put('trip_steps', { ...row, status: 'waiting', jobId: undefined, cardId: undefined, folder: undefined }) }
  await tickTracks(store, { dataDir, io, now: T0 })
  const job = rows(store, 'build')[0].jobId
  crash('build')
  await tickTracks(store, { dataDir, io, now: T0 + S })
  assert.equal(rows(store, 'build')[0].jobId, job, 'the same job, not a second one')
  assert.equal(store.row("SELECT COUNT(*) AS n FROM jobs WHERE title LIKE '%Make a lamp ·%'").n, 1)
  // The bot ends its job; the script starts and the engine dies before it saved that.
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', job), status: 'done' })
  await tickTracks(store, { dataDir, io, now: T0 + 2 * S })
  assert.deepEqual(io.ran, ['go'])
  const folder = rows(store, 'run')[0].folder
  crash('run')
  store.put('trip_steps', { ...rows(store, 'run')[0], status: 'waiting' })
  await tickTracks(store, { dataDir, io, now: T0 + 3 * S })
  assert.deepEqual(io.ran, ['go'], 'the script was not started twice')
  assert.equal(rows(store, 'run')[0].folder, folder)
  finish(io, dataDir)
  await tickTracks(store, { dataDir, io, now: T0 + 4 * S })
  crash('look')
  await tickTracks(store, { dataDir, io, now: T0 + 5 * S })
  assert.equal(store.row("SELECT COUNT(*) AS n FROM cards WHERE status = 'pending'").n, 1, 'one card, not two')
})

test('a script whose keeper died is tried again after its backoff, as the same round, before its fail line is taken', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', THREE, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'three', title: 'Count things', inputs: {} }, { now: T0, actor: OWNER })
  const io = fakeIo({ one: (spec, n) => (n === 1 ? { lose: true } : { out: { leaves: { a: 'apple' } } }), two: () => ({ hang: true }) })
  await tickTracks(store, { dataDir, io, now: T0 })
  // Twenty seconds on, the keeper is gone with no result: the try is lost, and the rule (2 attempts, 30 s) tries again.
  await tickTracks(store, { dataDir, io, now: T0 + 21 * S })
  const [first, second] = rows(store, 'one')
  assert.equal(first.status, 'retried')
  assert.equal(first.snapshot.error, 'lost')
  assert.equal(second.status, 'waiting')
  assert.equal(second.attempt, 2)
  assert.equal(second.try, 1, 'a retry is the same round')
  assert.equal(second.notBefore, new Date(T0 + 51 * S).toISOString())
  await tickTracks(store, { dataDir, io, now: T0 + 40 * S })
  assert.deepEqual(io.ran, ['one'], 'it waits out its backoff')
  await tickTracks(store, { dataDir, io, now: T0 + 52 * S })
  assert.deepEqual(io.ran, ['one', 'one', 'two'])
  assert.equal(rows(store, 'one').at(-1).status, 'passed')
  assert.equal(tripOf(store).current, 'two')
  const events = journalOf(store, tripOf(store).id).filter((l) => l.stepId === 'one').map((l) => `${l.event}#${l.attempt}`)
  assert.deepEqual(events, ['queued#1', 'started#1', 'retried#1', 'queued#2', 'started#2', 'passed#2'])
})

test('a retry rule set in the track data: per kind or per step, with attempts, backoff and which failures it covers', async () => {
  assert.deepEqual(retryRuleOf({}, { kind: 'script' }), RETRY_DEFAULTS.script)
  const shape = checkTrack({ ...THREE, retry: { script: { attempts: 3, backoffSec: 5, factor: 3, on: 'fail' } }, steps: THREE.steps.map((s) => (s.id === 'two' ? { ...s, retry: { attempts: 1 } } : s)) })
  assert.deepEqual(retryRuleOf(shape, shape.steps[0]), { attempts: 3, backoffSec: 5, factor: 3, on: 'fail' })
  assert.equal(retryRuleOf(shape, shape.steps[1]).attempts, 1)
  assert.equal(checkTrack(THREE).retry, undefined, 'a track with no rules keeps its old shape')
  for (const [bad, why] of [[{ retry: { script: { attempts: 0 } } }, /attempts is 1 to 10/], [{ retry: { script: { on: 'always' } } }, /on is one of error, timeout, fail/], [{ retry: { gate: { attempts: 2 } } }, /never retried/], [{ retry: { robot: {} } }, /not "robot"/]]) {
    assert.throws(() => checkTrack({ ...THREE, ...bad }), why)
  }
  assert.throws(() => checkTrack({ ...THREE, steps: THREE.steps.map((s) => (s.kind === 'gate' ? { ...s, retry: { attempts: 2 } } : s)) }), /never retried/)

  // A flaky script retried on any fail, with the backoff growing by its factor; past its attempts the fail line is taken.
  const { store, dataDir } = yard()
  saveTrack(store, 'co', { ...THREE, retry: { script: { attempts: 3, backoffSec: 10, factor: 2, on: 'fail' } } }, { now: T0, actor: OWNER })
  startRequest(store, 'co', { track: 'three', title: 'Count things', inputs: {} }, { now: T0, actor: OWNER })
  const io = fakeIo({ one: () => ({ exitCode: 1 }) })
  await tickTracks(store, { dataDir, io, now: T0 })
  assert.equal(rows(store, 'one').at(-1).notBefore, new Date(T0 + 10 * S).toISOString())
  await tickTracks(store, { dataDir, io, now: T0 + 10 * S })
  assert.equal(rows(store, 'one').at(-1).notBefore, new Date(T0 + 30 * S).toISOString(), 'twice as long the second time')
  await tickTracks(store, { dataDir, io, now: T0 + 30 * S })
  assert.deepEqual(io.ran, ['one', 'one', 'one'])
  assert.equal(rows(store, 'one').at(-1).status, 'failed')
  assert.equal(tripOf(store).current, 'look', 'past its attempts, the fail line')
})

test('a failed request is replayed from any step: what came before is kept, not run again, and the journal says who replayed it', async () => {
  const { store, dataDir } = yard()
  saveTrack(store, 'co', THREE, { now: T0, actor: OWNER })
  const request = startRequest(store, 'co', { track: 'three', title: 'Count things', inputs: {} }, { now: T0, actor: OWNER })
  const io = fakeIo({ one: () => ({ out: { leaves: { a: 'apple' } } }), two: (spec, n) => (n === 1 ? { exitCode: 2 } : { out: { leaves: { b: 'banana' } } }), three: () => ({}) })
  await tickTracks(store, { dataDir, io, now: T0 })
  stopTrip(store, tripOf(store).id, { now: T0 + S, actor: OWNER, reason: 'Two failed' })
  assert.equal(tripOf(store).status, 'stopped')
  // Named by its job's code, through the engine's API.
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
  const out = answer(store, { method: 'POST', url: `/api/requests/${job.identifier}/replay`, body: { step: 'two', note: 'The disk is back' } }, { dataDir, now: T0 + 2 * S, actor: OWNER })
  assert.equal(out.status, 200, JSON.stringify(out.body))
  assert.equal(out.body.status, 'running')
  await tickTracks(store, { dataDir, io, now: T0 + 3 * S })
  assert.deepEqual(io.ran, ['one', 'two', 'two', 'three'], 'step one is not run again')
  assert.equal(tripOf(store).current, 'look')
  const replayed = journalOf(store, tripOf(store).id).find((l) => l.event === 'replayed')
  assert.equal(replayed.stepId, 'two')
  assert.equal(replayed.from, 'stopped')
  assert.equal(replayed.note, 'The disk is back')
  assert.throws(() => replayRequest(store, 'nothing', { step: 'two' }, { actor: OWNER }), /Request not found/)
  assert.throws(() => replayRequest(store, request.id, { step: 'two' }, { actor: { agent: 'b1' } }), /Only the owner/)
  // The journal is read through the API too.
  const read = answer(store, { url: `/api/trips/${tripOf(store).id}/journal` }, { dataDir, actor: OWNER })
  assert.ok(read.body.journal.length > 5)
})

test('a release script has each store call once in a trip, and the engine takes what it kept into the store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-durable-once-'))
  const file = path.join(dir, 'effects.json')
  const lib = path.resolve('server/engine/track-tools/release-lib.mjs')
  const script = `import { once } from ${JSON.stringify(lib)}; let calls = 0; const a = await once('play-upload:x:1', async () => { calls += 1; return { versionCode: 7 } }); console.log(JSON.stringify({ a, calls }))`
  const run = () => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, BOTYARD_EFFECTS: file, BOTYARD_STEP_KEY: 'trip/upload/1' }, encoding: 'utf8' }).stdout)
  assert.deepEqual(run(), { a: { versionCode: 7 }, calls: 1 })
  assert.deepEqual(run(), { a: { versionCode: 7 }, calls: 0 }, 'the second try gets the kept answer and does not call the store')
  const { store } = yard()
  assert.equal(takeScriptEffects(store, file, { tripId: 't1', rowId: 'r1' }), 1)
  assert.equal(takeScriptEffects(store, file, { tripId: 't1', rowId: 'r2' }), 0, 'taken once')
  assert.deepEqual(store.object('SELECT raw FROM effects WHERE key = ?', 'script:t1:play-upload:x:1').result, { versionCode: 7 })
})
