/**
 * The breaker (server/engine/breaker.mjs), end to end with a stand-in for the bot's tool and a real git
 * repository: a job whose runs only say something is stopped after the limit, a job that commits each run is
 * not, a script's second note on a job its bot put aside starts no run, and the owner's chat is never held.
 * Then the rule itself on plain facts, and the signal that shows what it did.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { tick } from '../server/engine/runner.mjs'
import { addComment, createJob, openChat, patchJob, wake } from '../server/engine/write.mjs'
import { BREAKER, breakerSettings, emptyStreak, isEvent, judge, latestNews, newsTimes, stoppedNow } from '../server/engine/breaker.mjs'
import { crewSignals } from '../server/engine/signals.mjs'
import { breakerProbe, breakerState } from '../server/lib/health.mjs'

const COMPANY = 'co-1'
const NOW = Date.parse('2026-12-11T12:00:00Z')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SCRIPT = { user: 'script:fill' }
const BOT = 'bot-builder'

/** What Claude Code says at the end of a good run. */
const SAYS = `echo '{"type":"system","subtype":"init","session_id":"0b0e7c7e-1111-4222-8333-444455556666","model":"test-model"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Looked into it.","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":10,"output_tokens":5}}'`
/** The same, after a commit in the folder the run was started in (git keeps whole seconds: a bot's commit is never in its run's first). */
const COMMITS = `sleep 1.1\ngit -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m "work of $BOTYARD_RUN_ID"\n${SAYS}`

/** A yard with one project (a real git repository) and one bot whose "tool" is a shell script. The store is a file, as the health page reads it. */
function yard({ script = SAYS, breaker } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-breaker-'))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'a game\n')
  git('add', '.')
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh\n${script}\n`)
  fs.chmodSync(tool, 0o755)
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false }, ...(breaker ? { breaker } : {}) }))
  const file = path.join(dataDir, 'studio.db')
  const store = openStore(file)
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p-game', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  store.put('agents', { id: BOT, companyId: COMPANY, name: 'Builder', title: 'Builds', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: tool, model: 'test-model', timeoutSec: 30, graceSec: 1 }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } })
  return { dir, repo, store, file, dataDir, opts: () => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now: Date.now() }) }
}

const jobOf = (s, id) => s.store.object('SELECT raw FROM jobs WHERE id = ?', id)
const runsOn = (s, id) => s.store.row('SELECT COUNT(*) AS n FROM runs WHERE job_id = ?', id).n
const notes = (s, id) => s.store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', id)
const lines = (s, action) => s.store.rows('SELECT raw FROM activity WHERE action = ?', action).map((r) => JSON.parse(r.raw))
/** The engine's numbers for the last day, up to this moment. */
const signals = (s) => crewSignals(s.store, { now: Date.now() + 1000 })
/** A script asks for the job to be run again: a plain re-wake. */
const again = (s, id) => wake(s.store, BOT, { issueId: id, source: 'automation', reason: 'issue_assigned' }, { actor: SCRIPT })

/** Turn the engine until the next run on this job has started and ended; @returns the run as it was booked and measured. */
async function nextRun(s, jobId, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const report = await tick(s.store, s.opts())
    const done = report.finished.find((f) => f.issueId === jobId)
    if (done) return done
    if (Date.now() > end) throw new Error('the run did not end in time')
    await sleep(80)
  }
}

test('a job whose runs only say something is stopped after the limit, says why, and starts again on news', async () => {
  const s = yard({ breaker: { runs: 3 } })
  const job = createJob(s.store, COMPANY, { title: 'Port the menu', projectId: 'p-game', assigneeAgentId: BOT }, { now: NOW, actor: SCRIPT })
  for (let i = 0; i < 3; i += 1) {
    const run = await nextRun(s, job.id)
    assert.equal(run.status, 'succeeded')
    assert.deepEqual(run.progress.made, [], 'a run that only talks has left nothing')
    // The bot's own words on its job: not progress, and they wake nobody.
    addComment(s.store, job.id, { body: `Still looking into it, pass ${i + 1}.` }, { actor: { agent: BOT, run: run.id } })
    again(s, job.id)
  }
  const report = await tick(s.store, s.opts())
  assert.equal(report.started.length, 0, 'the fourth run is not started')
  assert.match(report.skipped[0].why, /last 3 runs on this job changed nothing/)
  assert.equal(runsOn(s, job.id), 3)
  let now = jobOf(s, job.id)
  assert.equal(now.status, 'blocked')
  assert.equal(now.breaker.runs, 3)
  const said = notes(s, job.id).at(-1)
  assert.equal(said.authorUserId, 'engine:runs')
  assert.match(said.body, /The last 3 runs on this job changed nothing: no commit, no new status, no document, no card/)
  assert.match(said.body, /starts again by itself when a person or another bot writes on it or sets it to todo/)
  assert.equal(s.store.row("SELECT COUNT(*) AS n FROM wakes WHERE status = 'queued'").n, 0, 'nothing is left waiting to start')

  // The signal: the engine's numbers and the health page both name it.
  assert.deepEqual(stoppedNow(s.store).map((j) => [j.job, j.runs]), [['LH-1', 3]])
  assert.equal(signals(s).breaker.stopped, 1)
  const row = await breakerProbe({ state: () => breakerState(s.file) }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /1 job is stopped because the last runs changed nothing: LH-1 \(3 runs, 0 h ago\)/)

  // A script that only sets it back to todo starts nothing: the job is blocked again, and is not told twice.
  const before = notes(s, job.id).length
  patchJob(s.store, job.id, { status: 'todo' }, { actor: SCRIPT })
  const poked = await tick(s.store, s.opts())
  assert.equal(poked.started.length, 0)
  assert.match(poked.skipped[0].why, /stopped by the breaker and nothing has changed/)
  assert.equal(jobOf(s, job.id).status, 'blocked')
  assert.equal(notes(s, job.id).length, before)
  assert.equal(signals(s).breaker.skippedWhileStopped, 1)

  // News starts it again by itself: here the owner writes what was missing.
  addComment(s.store, job.id, { body: 'The menu is in ui/menu.gd; start there.' }, {})
  const run = await nextRun(s, job.id)
  assert.equal(run.status, 'succeeded')
  now = jobOf(s, job.id)
  assert.equal(now.breaker, undefined, 'the mark is taken off')
  assert.equal(lines(s, 'breaker.restarted').length, 1)
  assert.equal((await breakerProbe({ state: () => breakerState(s.file) }).run()).state, 'ready')
  s.store.close?.()
})

test('a job that commits on each run is never stopped, however often a script wakes it', async () => {
  const s = yard({ script: COMMITS, breaker: { runs: 2 } })
  const job = createJob(s.store, COMPANY, { title: 'Port the menu', projectId: 'p-game', assigneeAgentId: BOT }, { now: NOW, actor: SCRIPT })
  for (let i = 0; i < 4; i += 1) {
    const run = await nextRun(s, job.id)
    assert.deepEqual(run.progress.made, ['commit'], 'the commit on its branch is what the run left')
    again(s, job.id)
  }
  const report = await tick(s.store, s.opts())
  assert.equal(report.started.length, 1, 'the fifth run starts like the first')
  assert.equal(jobOf(s, job.id).breaker, undefined)
  assert.equal(lines(s, 'breaker.stopped').length, 0)
  await nextRun(s, job.id)
  s.store.close?.()
})

test('a script is heard once: its second note on a job the bot put aside starts no run, and news still does', async () => {
  const s = yard()
  const nag = { user: 'script:nag' }
  const job = createJob(s.store, COMPANY, { title: 'Land the fix', projectId: 'p-game', assigneeAgentId: BOT }, { now: NOW, actor: SCRIPT })
  // The first run: the bot cannot go on and blocks its job, saying why.
  const [first] = (await tick(s.store, s.opts())).started
  patchJob(s.store, job.id, { status: 'blocked', comment: 'Blocked: the folder is read-only.' }, { actor: { agent: BOT, run: first.id } })
  const booked = await nextRun(s, job.id)
  assert.deepEqual(booked.progress, { made: ['state'], status: 'blocked', jobStatus: 'blocked' })

  // The script's first note is news: the bot is run, and finds nothing changed.
  addComment(s.store, job.id, { body: 'Blocked by the sandbox for 15 minutes: look again.' }, { actor: nag })
  const second = await nextRun(s, job.id)
  assert.deepEqual(second.progress.made, [])
  assert.equal(runsOn(s, job.id), 2)

  // The same script again, with other words: no run at all, and the job is left as it is.
  for (const minutes of [30, 45, 60]) {
    addComment(s.store, job.id, { body: `Still blocked after ${minutes} minutes in /tmp/run-${minutes}x: look again.` }, { actor: nag })
    const report = await tick(s.store, s.opts())
    assert.equal(report.started.length, 0)
    assert.match(report.skipped[0].why, /heard already wrote on the job again, and nothing has changed/)
  }
  assert.equal(runsOn(s, job.id), 2)
  assert.equal(jobOf(s, job.id).status, 'blocked')
  assert.equal(jobOf(s, job.id).breaker, undefined, 'the job is not marked: its bot had said what it waits on')
  assert.equal(signals(s).breaker.skippedNothingNew, 3)
  assert.match((await breakerProbe({ state: () => breakerState(s.file) }).run()).detail, /3 wakes that brought nothing new started no run/)

  // With the rule switched off in the yard's settings the same note runs the bot again.
  fs.writeFileSync(path.join(s.dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false }, breaker: { skipRepeats: false } }))
  addComment(s.store, job.id, { body: 'Still blocked after 75 minutes: look again.' }, { actor: nag })
  await nextRun(s, job.id)
  assert.equal(runsOn(s, job.id), 3)
  fs.writeFileSync(path.join(s.dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false } }))

  // Another bot's word is news whatever came before.
  s.store.put('agents', { id: 'bot-lead', companyId: COMPANY, name: 'Lead', status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  addComment(s.store, job.id, { body: 'The folder is writable now.' }, { actor: { agent: 'bot-lead' } })
  await nextRun(s, job.id)
  assert.equal(runsOn(s, job.id), 4)
  s.store.close?.()
})

test('the owner\'s chat with a bot is never held: every message gets its run', async () => {
  const s = yard({ breaker: { runs: 2 } })
  const chat = openChat(s.store, COMPANY, BOT, { now: NOW })
  for (let i = 0; i < 4; i += 1) {
    // Even asked for by a script, a chat's run starts.
    if (i % 2) again(s, chat.id); else addComment(s.store, chat.id, { body: `Message ${i}` }, {})
    const run = await nextRun(s, chat.id)
    assert.equal(run.status, 'succeeded')
    assert.equal(run.progress, undefined, 'a chat\'s run is not measured')
  }
  assert.equal(runsOn(s, chat.id), 4)
  assert.equal(lines(s, 'breaker.stopped').length + lines(s, 'breaker.skipped').length, 0)
  s.store.close?.()
})

test('a run that starts a job to outlive it has left something; and the replay tool finds on a store what the breaker would have held back', async () => {
  // The breaker is off in this yard, so the history holds what it would have stopped.
  const s = yard({ breaker: { runs: 0 } })
  const waits = createJob(s.store, COMPANY, { title: 'Run the long suite', projectId: 'p-game', assigneeAgentId: BOT }, { now: NOW, actor: SCRIPT })
  const [first] = (await tick(s.store, s.opts())).started
  // The keeper leaves this beside the run's result for a job started with botyard-detach (detached.mjs).
  fs.writeFileSync(path.join(s.dataDir, 'runs', first.id, 'detached-1.log'), '')
  assert.deepEqual((await nextRun(s, waits.id)).progress.made, ['detached'])
  patchJob(s.store, waits.id, { status: 'done' }, { actor: SCRIPT })

  const spins = createJob(s.store, COMPANY, { title: 'Port the menu', projectId: 'p-game', assigneeAgentId: BOT }, { now: NOW, actor: SCRIPT })
  for (let i = 0; i < 5; i += 1) { await nextRun(s, spins.id); if (i < 4) again(s, spins.id) }
  assert.equal(runsOn(s, spins.id), 5, 'with the stop switched off nothing holds it')
  s.store.close?.()

  const out = execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'tools', 'breaker-replay.mjs'), '--store', s.file, '--days', '1', '--runs', '3,4', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const [three, four] = JSON.parse(out).reports
  assert.equal(three.runs, 6)
  assert.deepEqual([three.notStarted, three.byRule.stopped, three.byRule.held, three.jobsStopped], [2, 1, 1, 1], 'after three empty runs the fourth and fifth would not have started')
  assert.deepEqual([four.notStarted, four.jobsStopped], [1, 1])
  assert.deepEqual(three.jobs.map((j) => [j.job, j.skipped, j.runs]), [['LH-2', 2, 5]], 'the job that left something each run is not touched')
  assert.deepEqual(three.heldBackRunsThatChangedSomething, [])
  assert.deepEqual(three.leftStopped.map((j) => j.job), ['LH-2'])
})

// ── the rule on plain facts ─────────────────────────────────────────────────────────

const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString()
const ran = (minutes, extra = {}) => ({ agentId: 'b', status: 'succeeded', startedAt: at(minutes), reason: 'issue_assigned', progress: { made: [], status: null, jobStatus: 'in_progress' }, ...extra })
const byScript = { reason: 'issue_assigned', requestedByActorType: 'user', requestedByActorId: 'script:fill' }

test('the count: empty good runs in a row, failed ones stepped over, ended by progress, news, an event or another bot', () => {
  const four = [ran(40), ran(30), ran(20), ran(10)]
  assert.equal(emptyStreak(four, 'b'), 4)
  assert.equal(emptyStreak([ran(40), ran(30, { status: 'failed' }), ran(20, { status: 'timed_out' }), ran(10)], 'b'), 2, 'a failed run is no fault of the job: not counted, and it does not end the count')
  assert.equal(emptyStreak([ran(40), ran(30), ran(20, { progress: { made: ['commit'] } }), ran(10)], 'b'), 2)
  assert.equal(emptyStreak([ran(40), ran(30, { status: 'failed', progress: { made: ['commit'] } }), ran(20)], 'b'), 1, 'a run that left something ends the count, however it ended')
  assert.equal(emptyStreak(four, 'b', at(25)), 2, 'only runs started after the news count')
  assert.equal(emptyStreak([ran(40), ran(30, { progress: undefined }), ran(20)], 'b'), 1, 'a run never measured ends the count')
  assert.equal(emptyStreak([ran(40), ran(30, { agentId: 'other' }), ran(20)], 'b'), 1)
  assert.equal(emptyStreak([ran(40), ran(30, { reason: 'heavy_job_done' }), ran(20), ran(10)], 'b'), 2, 'a run an event woke is counted and ends the count')
  assert.equal(isEvent('heavy_job_done') && isEvent('card_answered') && !isEvent('issue_assigned') && !isEvent('issue_commented') && !isEvent('retry_failed_run') && !isEvent(''), true)
})

test('news: people and other bots always, a script once until the job changes, the engine\'s own notes never', () => {
  const note = (minutes, who, body = 'x') => ({ at: at(minutes), body, ...(who.startsWith('bot:') ? { bot: who.slice(4) } : { user: who }) })
  const facts = {
    comments: [
      note(1, 'script:nag', 'The wait on /tmp/run-oHG2kR/install.done is dead'),
      note(2, 'script:nag', 'The wait on /tmp/run-0JjYtL/install.done is dead'),
      note(3, 'bot:b', 'My own words'),
      note(4, 'engine:runs', 'Started again once on this job'),
      note(5, 'script:other', 'Another script, first time'),
      note(6, 'local-board', 'The owner writes'),
      note(7, 'script:nag', 'Heard again after the owner spoke'),
      note(8, 'script:nag', 'And not a second time'),
      note(9, 'local-board', 'Signed by a script\n\n<!-- botyard-script: Nag -->'),
      note(10, 'bot:lead', 'Another bot'),
    ],
    answered: [at(11)],
    changes: [{ actor_type: 'user', actor_id: 'script:fill', at: at(12) }, { actor_type: 'agent', actor_id: 'b', at: at(13) }, { actor_type: 'agent', actor_id: 'lead', at: at(14) }, { actor_type: 'user', actor_id: 'local-board', at: at(15) }],
  }
  assert.deepEqual(newsTimes(facts, 'b'), [1, 5, 6, 7, 10, 11, 14, 15].map(at))
  assert.equal(latestNews(facts, 'b', at(7)), at(15))
  assert.equal(latestNews(facts, 'b', at(7), { until: at(9) }), '', 'what came later is left out of a replay')
  assert.deepEqual(newsTimes(facts, 'b', at(1)).slice(0, 2), [at(2), at(5)], 'since the job last changed the script is heard again, once')
})

test('the rule: stops at the limit, holds a stopped job, lets a person, another bot and an event through', () => {
  const four = [ran(40), ran(30), ran(20), ran(10)]
  const open = { status: 'in_progress' }
  assert.equal(judge({ job: open, agentId: 'b', wake: byScript, runs: four.slice(1) }), null, 'three empty runs: one more')
  const stop = judge({ job: open, agentId: 'b', wake: byScript, runs: four })
  assert.equal(stop.breaker.kind, 'stopped')
  assert.equal(stop.breaker.runs, 4)
  assert.match(stop.say, /The last 4 runs on this job changed nothing/)
  assert.equal(judge({ job: open, agentId: 'b', wake: byScript, runs: four, news: () => at(35) }), null, 'news since: the count starts over')
  assert.equal(judge({ job: open, agentId: 'b', wake: byScript, runs: four, limits: { runs: 0, skipRepeats: true } }), null, 'runs: 0 switches the stop off')
  assert.equal(judge({ job: open, agentId: 'b', wake: { reason: 'issue_assigned', requestedByActorType: 'user', requestedByActorId: 'local-board' }, runs: four }), null, 'the owner asked for this run')
  assert.equal(judge({ job: open, agentId: 'b', wake: { reason: 'issue_assigned', requestedByActorType: 'agent', requestedByActorId: 'lead' }, runs: four }), null, 'another bot asked for it')
  assert.equal(judge({ job: open, agentId: 'b', wake: { ...byScript, reason: 'heavy_job_done' }, runs: four }), null, 'an event is news in itself')
  assert.equal(judge({ job: { ...open, conversationAgentId: 'b' }, agentId: 'b', wake: byScript, runs: four }), null, 'a chat is never judged')

  const stopped = { status: 'blocked', breaker: { at: at(50), runs: 4, agentId: 'b' } }
  assert.equal(judge({ job: stopped, agentId: 'b', wake: byScript, runs: four }).breaker.kind, 'held')
  assert.equal(judge({ job: stopped, agentId: 'b', wake: byScript, runs: four, news: () => at(55) }).breaker.kind, 'restarted')
  assert.equal(judge({ job: stopped, agentId: 'other', wake: byScript, runs: four }).breaker.why, 'Given to another bot')
  assert.equal(judge({ job: stopped, agentId: 'b', wake: { ...byScript, reason: 'heavy_job_done' }, runs: four }).breaker.why, 'Woken by heavy job done')
  assert.equal(judge({ job: stopped, agentId: 'b', wake: { reason: 'on_demand', requestedByActorType: 'user', requestedByActorId: 'local-board' }, runs: four }).breaker.kind, 'restarted')

  // A script's note on a job its bot put aside: only when the job is as the last run left it, and that run ended well.
  const parked = { status: 'blocked' }
  const last = [ran(10, { progress: { made: ['state'], status: 'blocked', jobStatus: 'blocked' } })]
  const noted = { reason: 'issue_commented', requestedByActorType: 'user', requestedByActorId: 'script:nag', comment: { user: 'script:nag', body: 'look again' } }
  assert.equal(judge({ job: parked, agentId: 'b', wake: noted, runs: last }).breaker.kind, 'nothing_new')
  assert.equal(judge({ job: parked, agentId: 'b', wake: noted, runs: last, news: () => at(12) }), null, 'the note is news: the script had not been heard')
  assert.equal(judge({ job: open, agentId: 'b', wake: noted, runs: last }), null, 'an open job is run, and the stop ends it: it is never left waiting without a word')
  assert.equal(judge({ job: parked, agentId: 'b', wake: { ...noted, coalescedCount: 1 }, runs: last }), null, 'another ask was folded into this wake')
  assert.equal(judge({ job: parked, agentId: 'b', wake: noted, runs: [ran(10, { status: 'failed', progress: { made: [], jobStatus: 'blocked' } })] }), null, 'the last run failed: the note is a reason to try again')
  assert.equal(judge({ job: parked, agentId: 'b', wake: noted, runs: last, limits: { runs: 4, skipRepeats: false } }), null)
})

test('the limits are the yard\'s: defaults, the owner\'s numbers, and off', () => {
  assert.deepEqual(breakerSettings({}), { runs: 4, skipRepeats: true })
  assert.deepEqual(breakerSettings({}), BREAKER)
  assert.deepEqual(breakerSettings({ breaker: { runs: 6, skipRepeats: false } }), { runs: 6, skipRepeats: false })
  assert.deepEqual(breakerSettings({ breaker: { runs: 0 } }), { runs: 0, skipRepeats: true })
  assert.deepEqual(breakerSettings({ breaker: { runs: 'many' } }), { runs: 4, skipRepeats: true })
})
