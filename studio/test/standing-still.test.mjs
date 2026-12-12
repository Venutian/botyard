/**
 * A yard that stands still says so (server/lib/standing-still.mjs): the rule on its own, one afternoon as it was
 * measured, the look that keeps its answer, and what "Needs you", the phone's line and the Health page are told.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULTS, lookAtYard, readYard, runMinutes, standing, standingHealth, standingNeeds, standingSeen, stillSettings } from '../server/lib/standing-still.mjs'
import { liveView } from '../server/lib/live.mjs'
import { newsOf, pushOf } from '../server/lib/ntfy.mjs'
import { movingProbe } from '../server/lib/health.mjs'
import { startEngine } from '../server/engine/main.mjs'
import { fillSampleYard } from '../tools/sample-yard.mjs'
import { studioSummary } from '../server/lib/engine.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = Date.parse('2026-03-04T12:00:00Z')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'standing-still-'))
/** One run of `minutes` that ended `ago` minutes before `now`. */
const run = (now, minutes, ago = 0) => ({ start: now - (ago + minutes) * MIN, end: now - ago * MIN })

test('the minutes of runs are counted inside the hour only, and a run still going counts up to now', () => {
  assert.equal(runMinutes([], T0, HOUR), 0)
  assert.equal(runMinutes([run(T0, 10, 5), run(T0, 7, 30)], T0, HOUR), 17)
  // Began 90 minutes ago, ended 40 minutes ago: 20 of its minutes are in the hour.
  assert.equal(runMinutes([{ start: T0 - 90 * MIN, end: T0 - 40 * MIN }], T0, HOUR), 20)
  assert.equal(runMinutes([{ start: T0 - 25 * MIN, end: null }], T0, HOUR), 25)
  // Three bots at once count three times: this is work done, not time passed.
  assert.equal(runMinutes([run(T0, 60), run(T0, 60), run(T0, 60)], T0, HOUR), 180)
  assert.equal(runMinutes([{ start: NaN, end: null }, { start: T0 - 2 * HOUR, end: T0 - 90 * MIN }], T0, HOUR), 0)
})

test('the rule: still only at a pace that lets work run, held for the whole hour, with jobs in bots\' hands and under half an hour of runs', () => {
  const quiet = { pace: 'run', since: T0 - 2 * HOUR, openJobs: 15, minutes: 20, now: T0 }
  assert.deepEqual(standing(quiet), { still: true, why: '' })
  assert.equal(standing({ ...quiet, pace: 'crawl' }).still, true)
  assert.equal(standing({ ...quiet, pace: 'none' }).still, true, 'a yard with no pace tool may always work')
  assert.deepEqual(standing({ ...quiet, pace: 'stop' }), { still: false, why: 'stop' })
  assert.deepEqual(standing({ ...quiet, pace: '' }), { still: false, why: 'pace-unknown' })
  assert.deepEqual(standing({ ...quiet, openJobs: 0 }), { still: false, why: 'no-jobs' })
  assert.deepEqual(standing({ ...quiet, minutes: 30 }), { still: false, why: 'working' })
  assert.deepEqual(standing({ ...quiet, since: T0 - 59 * MIN }), { still: false, why: 'too-soon' })
  assert.deepEqual(standing(quiet, { ...DEFAULTS, on: false }), { still: false, why: 'off' })
})

test('once still it ends at 45 minutes of runs in the hour, not on an hour just over the line', () => {
  const was = { pace: 'run', since: T0, openJobs: 4, now: T0, wasStill: true }
  assert.equal(standing({ ...was, minutes: 31 }).still, true)
  assert.equal(standing({ ...was, minutes: 44 }).still, true, 'the pace changing does not end it either')
  assert.deepEqual(standing({ ...was, minutes: 45 }), { still: false, why: 'working' })
  assert.equal(standing({ ...was, minutes: 20 }, { on: true, minutes: 10, overMinutes: 120 }).still, true)
  assert.deepEqual(standing({ ...was, minutes: 65 }, { on: true, minutes: 10, overMinutes: 120 }), { still: false, why: 'working' })
  assert.deepEqual(standing({ ...was, minutes: 5, pace: 'stop' }), { still: false, why: 'stop' })
  assert.deepEqual(standing({ ...was, minutes: 5, openJobs: 0 }), { still: false, why: 'no-jobs' })
})

test('one afternoon as it was measured: the stalled hours are still, every working hour is not', () => {
  const at = (minutes) => standing({ pace: 'run', since: T0 - 3 * HOUR, openJobs: 15, minutes, now: T0 }).still
  for (const minutes of [20, 16, 26, 17]) assert.equal(at(minutes), true, `${minutes} minutes of runs in an hour`)
  // The quietest hours of the working days before it, and the one hour in which the fault began.
  for (const minutes of [33, 76, 120, 711]) assert.equal(at(minutes), false, `${minutes} minutes of runs in an hour`)
})

test('the settings: the defaults, the owner\'s numbers, and nonsense is the default', () => {
  assert.deepEqual(stillSettings({}), DEFAULTS)
  assert.deepEqual(stillSettings({ standingStill: { minutes: 10, overMinutes: 120 } }), { on: true, minutes: 10, overMinutes: 120 })
  assert.deepEqual(stillSettings({ standingStill: { on: false, minutes: 'many', overMinutes: -4 } }), { on: false, minutes: 30, overMinutes: 60 })
  assert.equal(stillSettings({ standingStill: { minutes: 90, overMinutes: 45 } }).minutes, 45, 'never more than the span looked at')
  assert.deepEqual(stillSettings({ standingStill: 'yes' }), DEFAULTS)
})

/** A store with the columns the look reads. */
function store(dir, { runs = [], jobs = [], cards = 0 } = {}) {
  const file = path.join(dir, 'studio.db')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE runs (id TEXT, started_at TEXT, finished_at TEXT)')
  db.exec('CREATE TABLE jobs (identifier TEXT, status TEXT, assignee_agent_id TEXT, conversation_agent_id TEXT, hidden_at TEXT, last_activity_at TEXT, updated_at TEXT, created_at TEXT)')
  db.exec('CREATE TABLE cards (id TEXT, status TEXT)')
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString())
  runs.forEach((r, i) => db.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(`r${i}`, iso(r.start), iso(r.end)))
  for (const j of jobs) db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(j.ref, j.status, j.bot === undefined ? 'bot-1' : j.bot, j.chat || null, j.hidden || null, iso(j.touched ?? T0), iso(T0), iso(T0))
  for (let i = 0; i < cards; i += 1) db.prepare('INSERT INTO cards VALUES (?, ?)').run(`c${i}`, 'pending')
  db.prepare('INSERT INTO cards VALUES (?, ?)').run('old', 'answered')
  db.close()
  return file
}

test('the store is read for the runs that touch the hour, the jobs in bots\' hands and the waiting cards', async () => {
  const dir = tmp()
  const file = store(dir, {
    runs: [run(T0, 10, 5), { start: T0 - 3 * HOUR, end: T0 - 2 * HOUR }, { start: T0 - 20 * MIN, end: null }, { start: T0 - 3 * 86_400_000, end: null }],
    jobs: [
      { ref: 'J-1', status: 'todo', touched: T0 - 5 * HOUR }, { ref: 'J-2', status: 'in_progress', touched: T0 - 9 * HOUR }, { ref: 'J-3', status: 'in_review', touched: T0 - HOUR },
      { ref: 'J-4', status: 'todo', touched: T0 - 2 * HOUR },
      { ref: 'J-5', status: 'blocked' }, { ref: 'J-6', status: 'backlog' }, { ref: 'J-7', status: 'done' }, { ref: 'J-8', status: 'cancelled' },
      { ref: 'J-9', status: 'todo', bot: null }, { ref: 'J-10', status: 'in_progress', chat: 'bot-1' }, { ref: 'J-11', status: 'todo', hidden: new Date(T0).toISOString() },
    ],
    cards: 2,
  })
  const seen = await readYard(file, T0, HOUR)
  assert.equal(seen.openJobs, 4, 'to do, in progress and in review with a bot; not blocked, backlog, closed, unassigned, a chat or hidden')
  assert.deepEqual(seen.oldest, ['J-2', 'J-1', 'J-4'], 'the longest untouched first, three at most')
  assert.equal(seen.cards, 2)
  assert.equal(seen.runs.length, 2, 'the run that ended before the hour and the one nobody closed for days are left out')
  assert.equal(runMinutes(seen.runs, T0, HOUR), 30)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A watch over a made-up yard: `look(minutesFromStart, { minutes, pace, openJobs })` is one look. */
function watch(dir) {
  const file = path.join(dir, 'standing-still.json')
  const lines = []
  const look = (after, { minutes = 0, pace = 'run', openJobs = 3, cards = 0, settings = DEFAULTS } = {}) => {
    const at = T0 + after * MIN
    return lookAtYard({ file, settings, pace: async () => pace, now: () => at, log: (line) => lines.push(line),
      // Bots work side by side: more than an hour of runs in an hour is several runs at once.
      yard: async () => ({ runs: Array.from({ length: Math.ceil(minutes / 60) }, (_, i) => run(at, i ? 60 : minutes - 60 * (Math.ceil(minutes / 60) - 1))), openJobs, oldest: ['J-2', 'J-1'], cards }) })
  }
  return { file, lines, look, seenAt: (after) => ({ file, now: () => T0 + after * MIN }) }
}

test('the watch: a quiet hour is a fault once the watch has run through it, it is said once, and it ends when the yard works again', async () => {
  const dir = tmp()
  const w = watch(dir)
  // The first look begins the hour: nothing is known about the time before it.
  let seen = await w.look(0, { minutes: 4 })
  assert.equal(seen.stillSince, null)
  assert.equal(seen.why, 'too-soon')
  assert.deepEqual(standingNeeds(w.seenAt(0)), [])
  for (const after of [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]) assert.equal((await w.look(after, { minutes: 4 })).stillSince, null, `after ${after} minutes`)
  seen = await w.look(60, { minutes: 4, cards: 2 })
  assert.equal(seen.began, true)
  assert.equal(seen.stillSince, T0, 'since the start of the hour that was looked at')
  assert.equal(w.lines.length, 1)
  assert.match(w.lines[0], /\[standing-still\] the yard stands still: 4 minutes of bot runs in the last hour at pace Run, with 3 jobs in bots' hands \(the longest untouched: J-2, J-1\)\. 2 cards wait for your answer\./)

  const [need] = standingNeeds(w.seenAt(60))
  assert.equal(need.kind, 'failed')
  assert.match(need.title, /^The yard has stood still since \d\d:\d\d on \d+ Mar$/)
  assert.match(need.detail, /^4 minutes of bot runs in the last hour at pace Run, with 3 jobs in bots' hands/)

  // Later looks keep the same fault, with the same title: it is told once.
  seen = await w.look(65, { minutes: 12 })
  assert.equal(seen.began, false)
  assert.equal(standingNeeds(w.seenAt(65))[0].title, need.title)
  // An hour just over the line does not end it; 45 minutes of runs and more does.
  seen = await w.look(70, { minutes: 40 })
  assert.equal(seen.stillSince, T0)
  seen = await w.look(75, { minutes: 75 })
  assert.equal(seen.ended, true)
  assert.equal(seen.stillSince, null)
  assert.deepEqual(standingNeeds(w.seenAt(75)), [])
  assert.match(w.lines[1], /the yard moves again after standing still since .* \(working; 75 minutes of runs in the last hour\)/)
  assert.equal(w.lines.length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the watch: a pace just changed, Stop, and a service that was down each begin the hour again', async () => {
  const dir = tmp()
  const w = watch(dir)
  await w.look(0)
  for (let after = 5; after <= 55; after += 5) await w.look(after)
  // The owner changes the pace two minutes before the hour is full: the hour begins again.
  assert.equal((await w.look(58, { pace: 'sprint' })).why, 'too-soon')
  for (let after = 60; after <= 115; after += 5) assert.equal((await w.look(after, { pace: 'sprint' })).stillSince, null, `after ${after} minutes`)
  assert.equal((await w.look(118, { pace: 'sprint' })).began, true)
  // Stop ends it, and coming back from Stop is not a fault at once.
  let seen = await w.look(120, { pace: 'stop' })
  assert.equal(seen.ended, true)
  assert.equal(seen.why, 'stop')
  seen = await w.look(125, { pace: 'run' })
  assert.equal(seen.stillSince, null)
  assert.equal(seen.why, 'too-soon')
  fs.rmSync(dir, { recursive: true, force: true })

  // A service that did not look for hours saw none of them.
  const dir2 = tmp()
  const w2 = watch(dir2)
  await w2.look(0)
  seen = await w2.look(300)
  assert.equal(seen.stillSince, null)
  assert.equal(seen.since, T0 + 300 * MIN)
  // And an old answer is not shown as the present.
  assert.equal(standingSeen(w2.seenAt(400)), null)
  assert.deepEqual(standingNeeds(w2.seenAt(400)), [])
  assert.equal(standingHealth(w2.seenAt(400)).state, 'not_checked')
  fs.rmSync(dir2, { recursive: true, force: true })
})

test('the watch: no job in a bot\'s hands, or the check switched off, is never a fault', async () => {
  const dir = tmp()
  const w = watch(dir)
  for (let after = 0; after <= 120; after += 5) assert.equal((await w.look(after, { openJobs: 0 })).stillSince, null)
  assert.match(standingHealth(w.seenAt(120)).detail, /No job is in a bot's hands/)
  const off = { ...DEFAULTS, on: false }
  for (let after = 125; after <= 240; after += 5) assert.equal((await w.look(after, { settings: off })).stillSince, null)
  assert.match(standingHealth(w.seenAt(240)).detail, /switched off/)
  assert.equal(w.lines.length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a process that does not watch reports nothing from a file it was not given', () => {
  assert.deepEqual(standingNeeds(), [])
  assert.equal(standingHealth().state, 'not_checked')
})

test('the fault reaches the phone\'s line and is pushed once: the same stall is the same key, the next stall a new one', async () => {
  const dir = tmp()
  const w = watch(dir)
  await w.look(0)
  for (let after = 5; after <= 60; after += 5) await w.look(after)
  const first = liveView({ summary: { needsYou: standingNeeds(w.seenAt(60)) } })
  assert.equal(first.faults.length, 1)
  assert.match(first.faults[0].key, /^failed:The yard has stood still since /)
  const settings = { cards: true, done: true, faults: true }
  const told = newsOf({ decisions: [], faults: [], done: [] }, first, settings)
  assert.deepEqual(told.map((n) => n.type), ['fault'])
  // Ten minutes on, still standing: nothing new to push.
  await w.look(65)
  await w.look(70)
  const later = liveView({ summary: { needsYou: standingNeeds(w.seenAt(70)) } })
  assert.deepEqual(newsOf(first, later, settings), [])
  // It works again, then stands still again hours later: a new fault.
  await w.look(75, { minutes: 90 })
  for (let after = 80; after <= 400; after += 5) await w.look(after, { minutes: after < 300 ? 90 : 0 })
  const again = liveView({ summary: { needsYou: standingNeeds(w.seenAt(400)) } })
  assert.equal(again.faults.length, 1)
  assert.notEqual(again.faults[0].key, first.faults[0].key)
  assert.equal(newsOf(later, again, settings).length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the Health row: ready while the crew works, a fix to follow while the yard stands still', async () => {
  const dir = tmp()
  const w = watch(dir)
  await w.look(0, { minutes: 80 })
  let rows = await movingProbe({ seen: () => standingHealth(w.seenAt(0)) }).run()
  assert.equal(rows.id, 'moving')
  assert.equal(rows.state, 'ready')
  assert.equal(rows.detail, "80 minutes of bot runs in the last hour at pace Run, with 3 jobs in bots' hands.")
  await w.look(5, { minutes: 3 })
  rows = await movingProbe({ seen: () => standingHealth(w.seenAt(5)) }).run()
  assert.equal(rows.state, 'ready')
  assert.match(rows.detail, /^3 minutes of bot runs in the last hour at pace Run, with 3 jobs in bots' hands\. The pace or the service changed at .*, so this is not counted as standing still before a full hour has passed\.$/)
  for (let after = 10; after <= 60; after += 5) await w.look(after, { minutes: 3 })
  rows = await movingProbe({ seen: () => standingHealth(w.seenAt(60)) }).run()
  assert.equal(rows.state, 'needs_setup')
  assert.match(rows.detail, /^The yard has stood still since .*: 3 minutes of bot runs in the last hour at pace Run/)
  assert.match(rows.fix, /the job that plans the next work/)
  await w.look(65, { pace: 'stop' })
  rows = await movingProbe({ seen: () => standingHealth(w.seenAt(65)) }).run()
  assert.equal(rows.state, 'ready')
  assert.equal(rows.detail, 'The pace is Stop: nothing is meant to run.')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the fault is marked urgent on the line, ahead of the others, and a push without details says only that the yard stands still', async () => {
  const dir = tmp()
  const w = watch(dir)
  await w.look(0)
  for (let after = 5; after <= 60; after += 5) await w.look(after, { minutes: 6 })
  const others = Array.from({ length: 12 }, (_, i) => ({ kind: 'failed', id: '', title: `The helper h${i} failed at 10:00 on 4 Mar`, detail: 'exit 1' }))
  const line = liveView({ summary: { needsYou: [...others, ...standingNeeds(w.seenAt(60))] } })
  assert.equal(line.faults.length, 10)
  const [fault] = line.faults
  assert.equal(fault.urgent, true)
  assert.match(fault.title, /^The yard has stood still since /)
  assert.match(fault.detail, /^6 minutes of bot runs in the last hour at pace Run, with 3 jobs in bots' hands \(the longest untouched: J-2, J-1\)\./)
  assert.deepEqual(line.faults[1], { key: 'failed:The helper h0 failed at 10:00 on 4 Mar', title: 'The helper h0 failed at 10:00 on 4 Mar' }, 'another fault is as it was')

  const quiet = pushOf({ type: 'fault', ...fault }, { topic: 't', details: false })
  assert.equal(quiet.message, 'The yard has stood still: little or nothing ran in the last hour while jobs are open.')
  assert.equal(quiet.priority, 5)
  assert.doesNotMatch(JSON.stringify(quiet), /J-2|Run|6 minutes/, 'nothing of the yard is on the push service')
  assert.equal(pushOf({ type: 'fault', ...fault }, { topic: 't', details: true }).message, fault.title)
  const other = pushOf({ type: 'fault', ...line.faults[1] }, { topic: 't', details: false })
  assert.equal(other.message, 'A run failed or a job is stuck.')
  assert.equal(other.priority, 4)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('end to end: the service\'s own look puts the fault under "Needs you" and on the phone\'s line, and takes it away when the yard works again', async (t) => {
  const dataDir = tmp()
  const homeDir = tmp()
  const before = process.env.BOTYARD_HOME
  process.env.BOTYARD_HOME = homeDir
  const engine = await startEngine({ dataDir, port: null, runs: false, log: () => {} })
  t.after(async () => {
    await engine.stop()
    if (before === undefined) delete process.env.BOTYARD_HOME; else process.env.BOTYARD_HOME = before
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(homeDir, { recursive: true, force: true })
  })
  await fillSampleYard(engine, { dataDir, now: Date.now() })
  const fetcher = async (url, init = {}) => {
    const out = await engine.handle({ method: init.method || 'GET', url: new URL(url).pathname + new URL(url).search, body: init.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify(out.body), { status: out.status })
  }
  const needs = async () => (await studioSummary({ fetcher, fresh: true })).needsYou
  const mine = (list) => list.filter((n) => /stood still/.test(n.title))
  assert.deepEqual(mine(await needs()), [], 'nothing before the service has looked')

  // The watch has run at this pace for two hours (what its file says), and the hour held four minutes of runs.
  const file = path.join(homeDir, 'state', 'standing-still.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ at: Date.now() - MIN, pace: 'run', since: Date.now() - 2 * HOUR, stillSince: null }))
  const lines = []
  const look = (minutes) => lookAtYard({ settings: DEFAULTS, pace: async () => 'run', log: (line) => lines.push(line),
    yard: async (at) => ({ runs: Array.from({ length: Math.ceil(minutes / 60) }, () => run(at, Math.min(minutes, 60))), openJobs: 2, oldest: ['J-1'], cards: 1 }) })
  assert.equal((await look(4)).began, true)
  const list = await needs()
  assert.equal(mine(list).length, 1)
  const line = liveView({ summary: { needsYou: list } })
  const fault = line.faults.find((f) => f.urgent)
  assert.match(fault.title, /^The yard has stood still since /)
  assert.match(fault.detail, /^4 minutes of bot runs in the last hour at pace Run, with 2 jobs in bots' hands \(the longest untouched: J-1\)\. 1 card waits for your answer\./)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).stillSince > 0, true, 'kept across a restart')

  assert.equal((await look(120)).ended, true)
  assert.deepEqual(mine(await needs()), [])
  assert.equal(lines.length, 2)
})
