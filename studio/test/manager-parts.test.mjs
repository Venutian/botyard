/**
 * The manager's view from the open and the fresh jobs, with settled work as lines worked out once
 * (lib/manager.mjs, "parts"), against the view from every job the yard has ever had: the same view, the same
 * lines in the same order, the same map roster and the same Work list, while jobs, files, git and the clock move.
 * The other readers of the kept job list (the phone's summary, Needs you and the flow, the bots page's job names,
 * clearing a line of work) are held to the whole-list way too.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answer } from '../server/engine/api.mjs'
import { openStore } from '../server/engine/store.mjs'
import { jobNames } from '../server/lib/crew.mjs'
import { studioSummary } from '../server/lib/engine.mjs'
import { changeStamp, crewFlow, dropFlow, needsList } from '../server/lib/flow.mjs'
import { keptJobs } from '../server/lib/jobs-kept.mjs'
import { clearWork, linesTogether, managerViewCounts, managerWithRecords, newestWork, workToClear } from '../server/lib/manager.mjs'
import { studioRoster } from '../server/lib/studio.mjs'
import { workList, workView } from '../server/lib/work-list.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const iso = (at) => new Date(at).toISOString()
const two = (n) => String(n).padStart(2, '0')
/** A time as the crew's scripts write it in their logs: local, to the minute. */
const logTime = (at) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` }

const THINGS = ['Search', 'Checkout', 'Receipts', 'Widget', 'Colours', 'History', 'Tide table', 'Login', 'Map', 'Export']

/**
 * A made-up yard in an engine's store: pieces of work of every age with their checks and fix rounds, rulings,
 * checks of nothing, requests on tracks with their steps' jobs, verdicts, and the crew's files beside it.
 * `bare` leaves the yard empty but for its bots and projects, for a test that makes each job itself.
 * `prefix` (four hex digits) keeps one test's job ids apart from another's: what a check decided is remembered by its job's id.
 */
function yard({ prefix, now, works = 90, seed = 11, bare = false }) {
  const store = openStore(':memory:')
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-'))
  let state = seed
  const rnd = (n) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % n }
  const chance = (percent) => rnd(100) < percent
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0, createdAt: iso(now - 400 * DAY) })
  // Ids shaped as the engine's own: the server takes no other.
  const idOf = (kind, n) => `${prefix}${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
  const bots = { lead: idOf('00a9', 1), builder: idOf('00a9', 2), second: idOf('00a9', 3), checker: idOf('00a9', 4), copy: idOf('00a9', 5) }
  const agent = (id, name, role, more = {}) => store.put('agents', { id: bots[id], companyId: 'co', name, role, status: 'idle', adapterType: 'claude_local', adapterConfig: {}, createdAt: iso(now - 300 * DAY), ...more })
  agent('lead', 'Lead', 'ceo')
  agent('builder', 'Builder', 'engineer')
  agent('second', 'Second Builder', 'engineer')
  agent('checker', 'Checker', 'qa')
  agent('copy', 'Checker on Codex', 'qa', { adapterType: 'codex_local', metadata: { laneOf: 'Checker', lane: 'Codex' } })
  const projects = [idOf('0c0c', 1), idOf('0c0c', 2), idOf('0c0c', 3)]
  store.put('projects', { id: projects[0], companyId: 'co', name: 'Harbour' }, { position: 0 })
  store.put('projects', { id: projects[1], companyId: 'co', name: 'Tide Tables', code: 'TT' }, { position: 1 })
  store.put('projects', { id: projects[2], companyId: 'co', name: bare ? 'Quiet' : 'Put away', ...(bare ? {} : { archivedAt: iso(now - 50 * DAY) }) }, { position: 2 })

  const jobs = new Map()
  const comments = new Map()
  const requests = []
  let number = 0
  const y = { store, folder, jobs, comments, requests, projects, bots, rnd, chance, engineNow: now }
  /** Write a job to the store: a new one, or one that changed. */
  y.put = (job) => { jobs.set(job.id, job); store.put('jobs', job) }
  y.make = (title, status, at, more = {}) => {
    number += 1
    const job = {
      id: idOf('0b0b', number), companyId: 'co', identifier: `LH-${number}`, issueNumber: number, title, description: `About ${title}.`, status,
      priority: ['critical', 'high', 'medium', 'medium', 'low'][rnd(5)], projectId: projects[0], assigneeAgentId: bots.builder, createdAt: iso(at), updatedAt: iso(at),
      ...(status === 'done' ? { completedAt: iso(at) } : {}), ...(status === 'cancelled' ? { cancelledAt: iso(at) } : {}), ...(status === 'in_progress' ? { startedAt: iso(at) } : {}), ...more,
    }
    y.put(job)
    return job
  }
  /** Change a job as a write at `at` would. */
  y.change = (job, at, fields) => {
    const next = { ...jobs.get(job.id), ...fields, updatedAt: iso(at) }
    if (fields.status === 'done') next.completedAt = iso(at)
    if (fields.status === 'cancelled') next.cancelledAt = iso(at)
    y.put(next)
    return next
  }
  y.says = (job, body, at) => comments.set(job.id, [{ id: `${job.id}-c${at}`, issueId: job.id, authorType: 'agent', authorAgentId: job.assigneeAgentId, body, createdAt: iso(at) }, ...(comments.get(job.id) || [])])
  const checkOf = (round, status, at, more = {}) => {
    const check = y.make(`Check ${round.identifier}${chance(15) ? ' (second look)' : ''}: ${round.title}`, status, at, { projectId: round.projectId, assigneeAgentId: chance(25) ? bots.copy : bots.checker, ...more })
    if (status === 'done') { const said = rnd(10); if (said < 6) y.says(check, '## OUTCOME: PASS', at); else if (said < 8) y.says(check, 'BLOCKING: the page is blank', at) }
    return check
  }
  /** One piece of work, last touched about `age` ago: a build, maybe checks and fix rounds, in the state its age allows. */
  y.work = (name, age, { project = projects[rnd(10) < 7 ? 0 : 1], open = false } = {}) => {
    const start = now - age - rnd(6) * HOUR - 3 * HOUR
    const who = chance(70) ? bots.builder : bots.second
    const rounds = 1 + (chance(30) ? 1 + rnd(2) : 0)
    const made = []
    for (let round = 0; round < rounds; round++) {
      const last = round === rounds - 1
      const at = start + round * 40 * MIN
      const title = `${round ? `Fix ${round} of ` : ''}${name}${chance(8) ? ' (v2)' : ''}`
      const status = !last ? (chance(85) ? 'done' : 'cancelled') : open ? ['todo', 'in_progress', 'blocked', 'in_review', 'backlog'][rnd(5)] : chance(88) ? 'done' : 'cancelled'
      const job = y.make(title, status, at, { projectId: project, assigneeAgentId: who })
      made.push(job)
      if (job.status !== 'done') continue
      if (!last || chance(75)) made.push(checkOf(job, last && open ? ['todo', 'in_progress'][rnd(2)] : last && chance(8) ? 'blocked' : 'done', at + 20 * MIN))
    }
    return made
  }
  y.log = (name, lines) => fs.writeFileSync(path.join(folder, name), `${lines.join('\n')}\n`)
  y.listed = () => [...jobs.values()].filter((job) => !job.hiddenAt).length
  /** The engine's door: every ask answered from the store; requests and what bots said are this yard's own. `feed: false` is an engine from before the feed. */
  y.door = ({ feed = true } = {}) => {
    const asks = []
    const fetcher = async (url, init = {}) => {
      const at = new URL(url)
      const where = at.pathname.replace(/^\/api/, '')
      asks.push(where + at.search)
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
      if (!feed && where.endsWith('/job-changes')) return json({ error: 'Not found' }, 404)
      if (where.endsWith('/requests')) return json(requests)
      const said = /^\/issues\/([^/]+)\/comments$/.exec(where)
      if (said && (init.method || 'GET') === 'GET') return json(comments.get(said[1]) || [])
      const out = answer(store, { method: init.method || 'GET', url: at.pathname + at.search, body: init.body ? JSON.parse(init.body) : undefined }, { now: y.engineNow, caller: { kind: 'owner' } })
      return typeof out.text === 'string' ? new Response(out.text, { status: out.status }) : json(out.body ?? null, out.status)
    }
    return { fetcher, asks }
  }
  y.stop = () => { store.close(); fs.rmSync(folder, { recursive: true, force: true }) }
  if (bare) return y
  const ageOf = () => { const pick = rnd(100); return pick < 12 ? rnd(20) * HOUR : pick < 25 ? DAY + rnd(4 * 24) * HOUR : 5 * DAY + rnd(200) * DAY }
  for (let n = 0; n < works; n++) {
    const age = ageOf()
    y.work(`${THINGS[rnd(THINGS.length)]} ${n}: part ${rnd(50)}`, age, { open: age < DAY && chance(60) })
  }
  // The same name in two projects is two pieces of work.
  y.work('Shared name: a thing', 40 * DAY, { project: projects[0] })
  y.work('Shared name: a thing', 30 * DAY, { project: projects[1] })
  // Rulings, old and new; a check of a ruling, of a job that is gone, of a job in a put-away project.
  for (let n = 0; n < 8; n++) y.make(`Ruling: should part ${n} ship?`, chance(70) ? 'done' : 'in_review', now - ageOf(), { assigneeAgentId: bots.lead })
  const ruling = y.make('Ruling: one more', 'done', now - 20 * DAY, { assigneeAgentId: bots.lead })
  y.make(`Check ${ruling.identifier}: the ruling`, 'done', now - 19 * DAY, { assigneeAgentId: bots.checker })
  y.make('Check LH-99999: a job nobody has', 'done', now - 9 * DAY, { assigneeAgentId: bots.checker })
  y.make('Check LH-99998: a job nobody has', 'todo', now - 2 * HOUR, { assigneeAgentId: bots.checker })
  y.make('Something put away', 'done', now - 60 * DAY, { projectId: projects[2] })
  y.make('A job in no project', 'done', now - 12 * DAY, { projectId: null })
  // Requests on tracks: the request's own job and the jobs its steps made, some settled, some moving.
  y.request = (title, age, status, trip = {}) => {
    const at = now - age
    const own = y.make(title, status === 'running' ? 'in_progress' : status === 'stopped' ? 'cancelled' : 'done', at, { projectId: projects[rnd(2)] })
    const steps = []
    for (let n = 0; n < 1 + rnd(4); n++) steps.push(y.make(n % 2 ? `Check ${own.identifier}: ${title}` : `${n ? `Fix ${n / 2} of ` : ''}${title}`, status === 'running' && n === 0 ? 'in_progress' : 'done', at + n * 10 * MIN, { parentId: own.id, projectId: own.projectId, assigneeAgentId: n % 2 ? bots.checker : bots.builder }))
    const r = {
      id: idOf('0d0d', requests.length), jobId: own.id, jobCode: own.identifier, title, projectId: own.projectId, status, updatedAt: iso(at + 50 * MIN), cost: { costUsd: rnd(300) / 100 },
      trip: { id: idOf('0e0e', requests.length), status: status === 'running' ? 'running' : status, current: 'build', currentTitle: 'Build it', currentKind: 'bot', currentBotId: bots.builder, currentRunning: chance(50), rounds: { 'check>build': rnd(3) }, ...trip },
    }
    requests.push(r)
    return { r, own, steps }
  }
  for (let n = 0; n < 9; n++) {
    const age = n < 3 ? rnd(10) * HOUR : ageOf()
    y.request(`Request ${n}: a tracked thing`, age, age < DAY ? ['running', 'running', 'done'][rnd(3)] : ['done', 'done', 'stopped', 'not-in-main'][rnd(4)])
  }
  y.request('Request stuck: held up', 3 * DAY, 'running', { status: 'stuck', reason: 'no checker free' })
  y.request('Request gate: waits for a yes', 2 * HOUR, 'running', { currentKind: 'gate', currentTitle: 'Your yes' })

  // The crew's files: merges and stops that name old and new jobs, work left out of main.
  const all = () => [...jobs.values()]
  const builds = all().filter((j) => !j.title.startsWith('Check') && !j.title.startsWith('Ruling'))
  const merges = []
  for (let n = 0; n < 30; n++) { const job = builds[rnd(builds.length)]; merges.push(`${logTime(Date.parse(job.updatedAt) + HOUR)} ${job.identifier} ${(1e7 + rnd(8e6)).toString(16)}abc into harbour main: merged`) }
  y.merges = merges
  y.log('merges.log', merges)
  y.log('sessions-stopped.log', [0, 1, 2, 3].map(() => { const job = builds[rnd(builds.length)]; return `${logTime(Date.parse(job.updatedAt) + 2 * HOUR)} ${job.identifier} stopped by the owner: not needed` }))
  y.notInMain = [0, 1, 2, 3, 4, 5].map((n) => ({ job: builds[rnd(builds.length)].identifier, project: 'Harbour', branch: 'x', ...(n === 4 ? { superseded: true } : {}), ...(n === 5 ? { dropped: true } : {}) }))
  fs.writeFileSync(path.join(folder, 'not-in-main.json'), JSON.stringify({ jobs: y.notInMain }))

  return y
}

const text = (value) => JSON.stringify(value)
const PICKS = [{}, { tab: 'done', period: 'today' }, { tab: 'done', period: 'week' }, { tab: 'done', period: 'ever', limit: 2000 }, { tab: 'all', limit: 2000 }, { tab: 'cancelled', limit: 2000 }, { tab: 'blocked' }, { tab: 'next' }, { tab: 'backlog' }]

/**
 * The view three ways at one moment: in parts, from every job of the kept list, and from an engine without the
 * feed (the whole-list ask, as before). All three must say the same.
 */
async function sameView(y, doors, now, why) {
  const before = managerViewCounts()
  const parts = await managerWithRecords({ folder: y.folder, now, fetcher: doors.kept.fetcher })
  const counts = managerViewCounts()
  assert.equal(counts.partsFailed, before.partsFailed, `${why}: the parts were worked out, not given up on`)
  assert.equal(counts.parts, before.parts + 1, `${why}: the view came from the parts`)
  const whole = await managerWithRecords({ folder: y.folder, now, fetcher: doors.kept.fetcher, whole: true })
  const old = await managerWithRecords({ folder: y.folder, now, fetcher: doors.old.fetcher })
  assert.equal(old.records.issues.length, y.listed(), `${why}: the engine without a feed gave every job`)
  for (const [name, other] of [['every job of the kept list', whole], ['the whole-list ask', old]]) {
    assert.equal(text(parts.manager), text(other.manager), `${why}: the view, against ${name}`)
    assert.equal(text(parts.manager.allLines), text(other.manager.allLines), `${why}: every line in its order, against ${name}`)
    assert.equal(text(studioRoster({ ...parts, now })), text(studioRoster({ ...other, now })), `${why}: the map's roster, against ${name}`)
    for (const pick of PICKS) assert.equal(text(workView(parts.manager.allLines, { ...pick, now })), text(workView(other.manager.allLines, { ...pick, now })), `${why}: the Work list ${text(pick)}, against ${name}`)
  }
  return parts
}

test('the view in parts is the view from every job, while jobs, files, verdicts and the clock move', async (t) => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ prefix: 'aa01', now: NOW, works: 170 })
  t.after(y.stop)
  const doors = { kept: y.door(), old: y.door({ feed: false }) }
  let now = NOW
  const jobs = () => [...y.jobs.values()]
  const settledWork = () => jobs().filter((j) => j.status === 'done' && !/^(Check|Ruling|Request|Fix)/.test(j.title) && !j.parentId && now - Date.parse(j.updatedAt) > 3 * DAY && j.projectId === y.projects[0])

  const first = await sameView(y, doors, now, 'the yard as made')
  assert.ok(first.records.issues.length < y.listed() * 0.6, `most jobs are settled and not read one by one (${first.records.issues.length} of ${y.listed()})`)
  assert.ok(first.manager.allLines.length > 80)
  assert.ok(!doors.kept.asks.some((ask) => ask.includes('/issues?')), 'with the feed, the whole job list is never asked for')
  assert.ok(doors.old.asks.some((ask) => ask.includes('/issues?limit=100000')))

  // The clock alone: the settled lines are kept, and still the same.
  const made = managerViewCounts().settledMade
  now += 11_000
  await sameView(y, doors, now, 'eleven seconds on')
  assert.equal(managerViewCounts().settledMade, made, 'no settled line was worked out again')

  // A fix round opens on work settled long ago: its line moves, with every round counted.
  const reopened = settledWork()[3]
  now += MIN
  const fix = y.make(`Fix 7 of ${reopened.title}`, 'in_progress', now, { projectId: reopened.projectId })
  const withFix = await sameView(y, doors, now, 'a fix opened on old work')
  assert.ok(withFix.manager.allLines.some((line) => (line.jobIds || [line.id]).includes(fix.id) && (line.jobIds || []).includes(reopened.id)), 'one line holds the old rounds and the new one')
  // It is built, checked and failed; then newer work starts in the project, which is what makes old failures history.
  now += 10 * MIN
  y.change(fix, now, { status: 'done' })
  const check = y.make(`Check ${fix.identifier}: ${reopened.title}`, 'done', now + MIN, { assigneeAgentId: y.bots.checker })
  now += 6 * MIN
  await sameView(y, doors, now, 'checked, and the checker has not said what it found')
  y.says(check, '## OUTCOME: FAIL', now)
  now += 6 * MIN
  await sameView(y, doors, now, 'the checker said it failed')
  now += 4 * DAY
  await sameView(y, doors, now, 'four days on: the failed work is settled')
  y.make('Brand new: a thing nobody has seen', 'todo', now, { projectId: reopened.projectId })
  await sameView(y, doors, now, 'newer work started in the project')

  // A bot is renamed: every settled line that names it changes.
  y.store.put('agents', { id: y.bots.second, companyId: 'co', name: 'Third Builder', role: 'engineer', status: 'idle', adapterType: 'claude_local', adapterConfig: {}, createdAt: iso(NOW - 300 * DAY) })
  now += MIN
  const renamed = await sameView(y, doors, now, 'a bot was renamed')
  assert.ok(text(renamed.manager.allLines).includes('Third Builder') && !text(renamed.manager.allLines).includes('Second Builder'))

  // The crew's files name old jobs: a merge, a stop, work left out of main.
  const old = settledWork().slice(5, 9)
  y.log('merges.log', [...y.merges, `${logTime(now)} ${old[0].identifier} 0123abcd into harbour main: merged`])
  now += MIN
  await sameView(y, doors, now, 'an old job was merged')
  y.log('sessions-stopped.log', [`${logTime(now)} ${old[1].identifier} stopped by the owner: enough`])
  fs.writeFileSync(path.join(y.folder, 'not-in-main.json'), JSON.stringify({ jobs: [...y.notInMain, { job: old[2].identifier, project: 'Harbour', branch: 'b' }, { job: old[3].identifier, project: 'Harbour', branch: 'c', superseded: true }] }))
  now += MIN
  await sameView(y, doors, now, 'an old job was stopped and another is not in main')

  // A job leaves the list (hidden), one of a settled piece of work; an old job changes hands and project.
  const gone = settledWork()[10]
  y.put({ ...gone, hiddenAt: iso(now), updatedAt: iso(now) })
  const moved = settledWork()[11]
  y.change(moved, now, { projectId: y.projects[1], assigneeAgentId: y.bots.second, priority: 'critical' })
  now += MIN
  await sameView(y, doors, now, 'a job was hidden and another moved project')

  // A request's step makes a new job; a settled request is reopened; one is finished.
  const settledRequest = y.requests.find((r) => r.status === 'done' && now - Date.parse(r.updatedAt) > 3 * DAY)
  const step = y.make(`Fix 9 of ${settledRequest.title}`, 'in_progress', now, { parentId: settledRequest.jobId, projectId: settledRequest.projectId })
  Object.assign(settledRequest, { status: 'running', updatedAt: iso(now), trip: { ...settledRequest.trip, status: 'running' } })
  now += MIN
  const withStep = await sameView(y, doors, now, 'a settled request moves again')
  assert.ok(withStep.manager.allLines.some((line) => line.track && (line.jobIds || []).includes(step.id)), 'the step\'s job is the request\'s own')
  y.change(step, now, { status: 'done' })
  Object.assign(settledRequest, { status: 'done', updatedAt: iso(now), trip: { ...settledRequest.trip, status: 'done' } })
  const running = y.requests.find((r) => r.status === 'running' && r.trip.status === 'running')
  Object.assign(running, { status: 'stopped', updatedAt: iso(now) })
  y.change(y.jobs.get(running.jobId), now, { status: 'cancelled' })
  now += MIN
  await sameView(y, doors, now, 'requests finished and stopped')

  // The clock, far forward and back: what was fresh is settled, and what was settled is fresh again.
  for (const shift of [2 * DAY, 30 * DAY, -45 * DAY, 5 * HOUR, 46 * DAY]) {
    now += shift
    await sameView(y, doors, now, `the clock moved ${shift / HOUR} hours`)
  }

  // A long walk of changes, held to every job after each one.
  for (let n = 0; n < 45; n++) {
    now += (1 + y.rnd(50)) * MIN + (y.chance(10) ? 2 * DAY : 0)
    const pick = y.rnd(100)
    const list = jobs().filter((j) => !j.hiddenAt)
    const any = list[y.rnd(list.length)]
    if (pick < 25) y.change(any, now, { status: ['todo', 'in_progress', 'done', 'blocked', 'cancelled', 'in_review', 'backlog'][y.rnd(7)] })
    else if (pick < 40) y.work(`Walk ${n}: part ${y.rnd(9)}`, NOW - now + y.rnd(3) * HOUR, { open: y.chance(70) })
    else if (pick < 55) { const round = list.filter((j) => j.status === 'done' && !/^(Check|Ruling)/.test(j.title))[y.rnd(40)]; if (round) { const c = y.make(`Check ${round.identifier}: ${round.title}`, y.chance(60) ? 'done' : 'in_progress', now, { projectId: round.projectId, assigneeAgentId: y.bots.checker }); if (c.status === 'done' && y.chance(70)) y.says(c, y.chance(50) ? 'VERDICT: PASS' : 'BLOCKING: no', now) } }
    else if (pick < 65) y.make(`Fix ${1 + y.rnd(4)} of ${any.title.replace(/^(Check [A-Z]+-\d+[^:]*: |Fix \d+ of |Ruling: )/, '')}`, y.chance(50) ? 'in_progress' : 'done', now, { projectId: any.projectId })
    else if (pick < 72) y.put({ ...any, hiddenAt: iso(now), updatedAt: iso(now) })
    else if (pick < 80) y.change(any, now, { assigneeAgentId: Object.values(y.bots)[y.rnd(5)], priority: ['critical', 'low', 'high'][y.rnd(3)] })
    else if (pick < 88) y.make(`Ruling: walk ${n}`, y.chance(50) ? 'done' : 'in_review', now, { assigneeAgentId: y.bots.lead })
    else if (pick < 94) y.log('merges.log', [...y.merges, `${logTime(now)} ${any.identifier} 89abcdef into harbour main: merged`])
    else { const r = y.requests[y.rnd(y.requests.length)]; Object.assign(r, { status: ['running', 'done', 'stopped'][y.rnd(3)], updatedAt: iso(now) }) }
    await sameView(y, doors, now, `walk ${n} (${pick})`)
  }
  assert.ok(!doors.kept.asks.some((ask) => ask.includes('/issues?')), 'through all of it the whole job list was never asked for')
})

test('a settled line is made again when what it was made from moves, though none of its own jobs did', async (t) => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ prefix: 'aa07', now: NOW, bare: true })
  t.after(y.stop)
  const [harbour, tides, quiet] = y.projects
  const { builder, second, checker, lead } = y.bots
  const piece = (name, at, { project = harbour, who = builder, checks = 1, said = '## OUTCOME: PASS' } = {}) => {
    const build = y.make(name, 'done', at, { projectId: project, assigneeAgentId: who })
    const made = [build]
    for (let n = 0; n < checks; n++) { const check = y.make(`Check ${build.identifier}${n ? ' (second look)' : ''}: ${name}`, 'done', at + (n + 1) * HOUR, { projectId: project, assigneeAgentId: checker }); if (said) y.says(check, said, at + (n + 1) * HOUR); made.push(check) }
    return made
  }
  // Settled work, each piece for one thing that can move under it.
  const counted = piece('Counted: a thing with two checks', NOW - 10 * DAY, { checks: 2 })
  const unsure = piece('Unsure: checked, nothing said yet', NOW - 30 * HOUR, { project: tides, said: '' })
  const before = piece('Before: older work in the quiet project', NOW - 12 * DAY, { project: quiet, who: second, checks: 0 })
  const failed = piece('Failed: the newest work in the quiet project', NOW - 41 * HOUR, { project: quiet, said: 'BLOCKING: it does not start' })
  // The quiet project was last touched by a check of the older work: a check is not newer work.
  const lateCheck = y.make(`Check ${before[0].identifier}: ${before[0].title}`, 'done', NOW - 39 * HOUR, { projectId: quiet, assigneeAgentId: checker })
  y.says(lateCheck, '## OUTCOME: PASS', NOW - 39 * HOUR)
  const stopped = piece('Stopped: named in the stop log later', NOW - 8 * DAY)
  const left = piece('Left: named as not in main later', NOW - 7 * DAY)
  const ruled = y.make('Ruling: settled in the project with its own letters', 'done', NOW - 20 * DAY, { projectId: tides, assigneeAgentId: lead })
  const tracked = y.make('Tracked: a request settled long ago', 'done', NOW - 9 * DAY)
  const steps = [y.make('Fix 1 of Tracked: a request settled long ago', 'done', NOW - 9 * DAY + HOUR, { parentId: tracked.id }), y.make(`Check ${tracked.identifier}: Tracked: a request settled long ago`, 'done', NOW - 9 * DAY + 2 * HOUR, { parentId: tracked.id, assigneeAgentId: checker })]
  const request = { id: 'aa070d0d-0000-4000-8000-000000000001', jobId: tracked.id, jobCode: tracked.identifier, title: tracked.title, projectId: harbour, status: 'done', updatedAt: iso(NOW - 9 * DAY + 3 * HOUR), cost: { costUsd: 1.5 }, trip: { id: 'aa070e0e-0000-4000-8000-000000000001', status: 'done', current: 'build', currentKind: 'bot', currentBotId: builder, rounds: {} } }
  y.requests.push(request)
  // Work that ends its day of being news while the clock is stepped over it.
  const edges = [22 * HOUR, 23 * HOUR, 23 * HOUR + 50 * MIN, DAY - 20_000, DAY + 20_000, DAY + 30 * MIN].map((age, n) => piece(`Edge ${n}: a day old soon`, NOW - age - HOUR, { project: n % 2 ? tides : harbour, who: n % 2 ? second : builder }))
  // What each bot and each project last touched is always read; these keep that away from the work above.
  const anchor = y.make('Anchor: being built now', 'in_progress', NOW - 10 * MIN)
  y.make('Anchor two: waits', 'todo', NOW - 9 * MIN, { projectId: tides, assigneeAgentId: second })
  y.make(`Check ${anchor.identifier}: Anchor: being built now`, 'todo', NOW - 8 * MIN, { assigneeAgentId: checker })
  y.make('Ruling: an anchor for the lead', 'in_review', NOW - 7 * MIN, { assigneeAgentId: lead })

  const doors = { kept: y.door(), old: y.door({ feed: false }) }
  let now = NOW
  const lineOf = (view, job) => view.manager.allLines.find((line) => (line.jobIds || [line.id]).includes(job.id))
  const readOneByOne = (view, jobs) => jobs.filter((job) => view.records.issues.some((read) => read.id === job.id)).map((job) => job.title)
  const first = await sameView(y, doors, now, 'the yard as made')
  assert.deepEqual(readOneByOne(first, [...counted, ...unsure, ...failed, ...stopped, ...left, ...steps]), [], 'the settled work is not read one by one')
  assert.deepEqual(readOneByOne(first, [tracked]), [tracked.title], 'a request\'s own job is read for its line')
  assert.equal(lineOf(first, steps[0]), lineOf(first, tracked), 'the request and its steps are one line')

  // A check of settled work is hidden: one job fewer in the piece, and none of the others changed.
  y.put({ ...counted[2], hiddenAt: iso(now) })
  const fewer = await sameView(y, doors, now, 'a check of settled work left the list')
  assert.deepEqual(lineOf(fewer, counted[0]).jobIds, [counted[0].id, counted[1].id])
  assert.deepEqual(readOneByOne(fewer, counted), [])

  // Newer work starts in the quiet project: the work that failed there is history now.
  assert.equal(lineOf(first, failed[0]).stage, 'fix')
  now += MIN
  y.make('Newer: work in the quiet project', 'todo', now, { projectId: quiet, assigneeAgentId: second })
  now += MIN
  const followed = await sameView(y, doors, now, 'newer work started where old work had failed')
  assert.notEqual(text(lineOf(followed, failed[0])), text(lineOf(first, failed[0])))
  assert.deepEqual(readOneByOne(followed, failed), [])

  // The checker says what it found, a day after the check was closed.
  assert.equal(lineOf(followed, unsure[0]).stage, lineOf(first, unsure[0]).stage)
  y.says(unsure[1], '## OUTCOME: FAIL', now)
  now += 6 * MIN
  const decided = await sameView(y, doors, now, 'a verdict came for a settled check')
  assert.notEqual(text(lineOf(decided, unsure[0])), text(lineOf(first, unsure[0])))
  assert.deepEqual(readOneByOne(decided, unsure), [])

  // The request is no longer among the ones the engine lists: its jobs are work like any other. Then it is back.
  y.requests.length = 0
  now += MIN
  const unlisted = await sameView(y, doors, now, 'the request left the engine\'s list')
  assert.ok(!unlisted.manager.allLines.some((line) => line.track))
  assert.deepEqual(lineOf(unlisted, tracked).jobIds.sort(), [tracked.id, ...steps.map((job) => job.id)].sort())
  y.requests.push(request)
  now += MIN
  const listed = await sameView(y, doors, now, 'the request is listed again')
  assert.ok(lineOf(listed, tracked).track)

  // The crew's files name settled jobs: each is read for what the view says about it.
  y.log('sessions-stopped.log', [`${logTime(now - HOUR)} ${stopped[0].identifier} stopped by the owner: not needed`])
  fs.writeFileSync(path.join(y.folder, 'not-in-main.json'), JSON.stringify({ jobs: [{ job: left[0].identifier, project: 'Harbour', branch: 'left' }] }))
  now += MIN
  const named = await sameView(y, doors, now, 'the stop log and the not-in-main list name settled jobs')
  assert.deepEqual(readOneByOne(named, [stopped[0], left[0]]), [stopped[0].title, left[0].title])
  y.log('merges.log', [`${logTime(now - HOUR)} ${left[0].identifier} 0123abcd into harbour main: merged`])
  fs.writeFileSync(path.join(y.folder, 'not-in-main.json'), JSON.stringify({ jobs: [{ job: left[0].identifier, project: 'Harbour', branch: 'left', dropped: true }] }))
  now += MIN
  await sameView(y, doors, now, 'the job was merged')

  // A check closes on a ruling settled long ago: the day's news names the ruling by the code it is shown with.
  assert.deepEqual(readOneByOne(named, [ruled]), [])
  const recheck = y.make(`Check ${ruled.identifier}: the ruling`, 'done', now, { projectId: tides, assigneeAgentId: checker })
  now += MIN
  const rechecked = await sameView(y, doors, now, 'a check closed on a settled ruling')
  assert.match(text(rechecked.manager), new RegExp(`Checker checked TT-${ruled.issueNumber}\\b`))
  assert.deepEqual(readOneByOne(rechecked, [ruled, recheck]), [ruled.title, recheck.title])

  // The clock, in steps of seven minutes for four hours: each piece stops being news at its own minute.
  const made = managerViewCounts().settledMade
  for (let n = 0; n < 36; n++) {
    now += 7 * MIN
    await sameView(y, doors, now, `seven minutes on, ${n + 1} times`)
  }
  assert.ok(managerViewCounts().settledMade > made, 'work that settled in those hours was made into settled lines')
  assert.deepEqual(readOneByOne(await sameView(y, doors, now, 'at the end'), edges.flat()), [])
})

test('what git says of a project\'s branches reaches settled lines too', async (t) => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ prefix: 'aa02', now: NOW, works: 30, seed: 5 })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-git-'))
  t.after(() => { y.stop(); fs.rmSync(root, { recursive: true, force: true }) })
  const run = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  const commit = (name) => { fs.writeFileSync(path.join(root, name), name); run('add', name); run('commit', '-q', '-m', name) }
  run('init', '-q', '-b', 'main')
  commit('a')
  const folderOfProject = { id: 'aa020f0f-0000-4000-8000-000000000001', projectId: y.projects[0], name: 'main', cwd: root, isPrimary: true }
  y.store.put('projects', { id: y.projects[0], companyId: 'co', name: 'Harbour', workspaces: [folderOfProject], primaryWorkspace: folderOfProject }, { position: 0 })
  const settled = [...y.jobs.values()].filter((j) => j.status === 'done' && !/^(Check|Ruling|Request|Fix)/.test(j.title) && !j.parentId && NOW - Date.parse(j.updatedAt) > 3 * DAY && j.projectId === y.projects[0])
  assert.ok(settled.length >= 2)
  const doors = { kept: y.door(), old: y.door({ feed: false }) }
  const before = await sameView(y, doors, NOW, 'no branch is merged')
  // A line of settled work that passed its check and is not in main: the job it stands on has the branch.
  const old = new Set(settled.map((job) => job.id))
  const line = before.manager.allLines.find((l) => ['passed', 'built'].includes(l.stage) && old.has(l.id))
  assert.ok(line, 'a settled line that is not merged')
  assert.ok(!before.records.issues.some((job) => job.id === line.id), 'its job is not one the view reads one by one')
  // The job's branch is in main now. Git is asked once a minute per folder.
  run('branch', `${y.jobs.get(line.id).identifier}-its-branch`)
  const after = await sameView(y, doors, NOW + 2 * MIN, 'an old job\'s branch is in main')
  // Merged work that old is past its news: it is kept, in main.
  assert.ok(['merged', 'kept'].includes(after.manager.allLines.find((l) => l.id === line.id).stage), after.manager.allLines.find((l) => l.id === line.id).stage)
})

test('lines from two parts go together in the order one sort of all of them gives', () => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  // Every job of a small yard as lines, then the same jobs split in two by piece of work and put together.
  const y = yard({ prefix: 'aa03', now: NOW, works: 25, seed: 3 })
  const doors = y.door()
  return managerWithRecords({ folder: y.folder, now: NOW, fetcher: doors.fetcher, whole: true }).then(async ({ manager }) => {
    const kept = await keptJobs({ fetcher: doors.fetcher })
    const place = new Map(kept.list.map((job, n) => [job.id, n]))
    const lines = manager.allLines
    for (const cut of [0, 1, Math.floor(lines.length / 2), lines.length]) {
      const a = lines.filter((_, n) => n % 3 === 0 || n < cut)
      const b = lines.filter((_, n) => !(n % 3 === 0 || n < cut))
      const together = linesTogether([b, a], place)
      assert.equal(together.length, lines.length)
      together.forEach((line, n) => assert.equal(line, lines[n], `line ${n} with the cut at ${cut}`))
    }
    assert.deepEqual([...newestWork([{ projectId: 'p', title: 'A', createdAt: iso(NOW) }, { projectId: 'p', title: 'Check LH-1: A', createdAt: iso(NOW + 5) }, { projectId: 'q', title: 'Fix 1 of B', createdAt: iso(NOW - 5) }])], [['p', NOW], ['q', NOW - 5]], 'the newest work of a project is a build or a fix, never a check')
    y.stop()
  })
})

test('the phone\'s summary, Needs you, the flow and the bots page read the kept list and say what the whole list says', async (t) => {
  // The summary counts from the clock on the wall.
  const NOW = Date.now()
  const y = yard({ prefix: 'aa04', now: NOW, works: 70, seed: 23 })
  t.after(y.stop)
  const doors = { kept: y.door(), old: y.door({ feed: false }) }
  const still = (summary) => text({ ...summary, at: 0 })
  const summaries = async (why) => {
    const [kept, old] = [await studioSummary({ fetcher: doors.kept.fetcher }), await studioSummary({ fetcher: doors.old.fetcher })]
    assert.equal(still(kept), still(old), why)
    return kept
  }
  y.make('A job a bot is on now', 'in_progress', NOW - MIN)
  for (const n of [1, 2, 3]) y.make(`A job that waits ${n}`, 'todo', NOW - n * HOUR)
  const first = await summaries('the yard as made')
  assert.ok(first.running.length >= 1 && first.queued.length >= 3 && first.finished.length > 5 && first.report, 'a summary with work in every list')
  assert.ok(!doors.kept.asks.some((ask) => ask.includes('/issues?')), 'the summary does not ask for every job')
  // A job is finished, one is made, one is blocked: the lists and the day's report move the same way.
  const open = [...y.jobs.values()].filter((j) => ['todo', 'in_progress'].includes(j.status))
  y.change(open[0], Date.now(), { status: 'done' })
  y.change(open[1], Date.now(), { status: 'blocked' })
  y.make('A job made just now', 'todo', Date.now())
  const second = await summaries('after three changes')
  assert.notEqual(still(second), still(first))
  assert.ok(second.finished.some((job) => job.id === open[0].id))
  // The finished list and the day's report, against the plain way over every job: sort them all, cut the first ten;
  // count what was done in the last day. Jobs level in time keep the list's order.
  const level = Date.now() + 5000
  for (const n of [1, 2, 3, 4]) y.make(`Level ${n}: done in the same instant`, n === 3 ? 'cancelled' : 'done', level)
  y.make('Check LH-1: a check is not finished work', 'done', level + 1)
  const third = await summaries('jobs level in time')
  const listNow = await (await doors.old.fetcher('http://x/api/companies/co/issues?limit=100000')).json()
  const finishedWork = (job) => ['done', 'cancelled'].includes(job.status) && !/^Check [A-Z]+-\d+/.test(job.title)
  const plain = [...listNow].sort((p, q) => String(q.lastActivityAt || '').localeCompare(String(p.lastActivityAt || ''))).filter(finishedWork)
  assert.deepEqual(third.finished.map((job) => job.id), plain.slice(0, 10).map((job) => job.id))
  assert.equal(third.finished.length, 10)
  const doneToday = listNow.filter((job) => job.status === 'done' && finishedWork(job) && Date.parse(job.completedAt || job.updatedAt) >= Date.now() - DAY - 2000)
  const doneSurely = listNow.filter((job) => job.status === 'done' && finishedWork(job) && Date.parse(job.completedAt || job.updatedAt) >= Date.now() - DAY + 2000)
  assert.ok(third.report.finishedCount >= doneSurely.length && third.report.finishedCount <= doneToday.length && doneSurely.length > 5, `the day's report counts the work done in the last day (${third.report.finishedCount})`)
  assert.ok(listNow.some((job) => job.status === 'done' && finishedWork(job) && Date.parse(job.completedAt) < Date.now() - 3 * DAY), 'and there is older done work it leaves out')

  // Needs you and the flow are kept by a stamp of what they were made from: the same stamp either way.
  const kept = await keptJobs({ fetcher: doors.kept.fetcher })
  const every = (await (await doors.old.fetcher('http://x/api/companies/co/issues?limit=100000')).json())
  const newest = Math.max(...every.map((i) => Math.max(Date.parse(i.lastActivityAt || '') || 0, Date.parse(i.updatedAt || '') || 0)))
  assert.equal(changeStamp({ issues: kept.list, newestJob: newest }), changeStamp({ issues: every }), 'told the newest job, the stamp is the one walking every job gives')
  dropFlow()
  const read = (door) => async () => (await studioSummary({ fetcher: door.fetcher })).needsYou
  const needs = await needsList({ read: read(doors.kept), fetcher: doors.kept.fetcher })
  dropFlow()
  assert.equal(text(needs), text(await needsList({ read: read(doors.old), fetcher: doors.old.fetcher })))
  dropFlow()
  const flowOf = (door) => crewFlow({ window: '24h', fetcher: door.fetcher, folder: y.folder, guard: {}, rested: {}, rework: {}, watch: {}, now: () => NOW, needs: read(door) })
  const flow = await flowOf(doors.kept)
  assert.equal(await flowOf(doors.kept), flow, 'nothing changed: the kept flow')
  y.change(open[2], Date.now() + MIN, { status: 'done' })
  const moved = await flowOf(doors.kept)
  assert.notEqual(moved, flow, 'a job moved: the flow is worked out again')
  dropFlow()
  assert.equal(text(await flowOf(doors.kept)), text(await flowOf(doors.old)))
  dropFlow()

  // The bots page names the jobs its rows point at: each as the whole list would name it, and only when asked for.
  const [names, oldNames] = [await jobNames('co', { fetcher: doors.kept.fetcher }), await jobNames('co', { fetcher: doors.old.fetcher })]
  assert.ok(oldNames.jobs instanceof Map && oldNames.jobs.size === every.length + 0)
  for (const [id, named] of oldNames.jobs) { assert.equal(names.jobs.has(id), true); assert.deepEqual(names.jobs.get(id), named) }
  assert.equal(names.jobs.get('no-such-job'), undefined)
  assert.equal(names.jobs.has('no-such-job'), false)
  assert.deepEqual([...names.projects], [...oldNames.projects])
})

test('clearing a line of work closes the same jobs from the kept list as from every job', async (t) => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  const made = () => {
    const y = yard({ prefix: 'aa05', now: NOW, works: 0, seed: 2 })
    const build = y.make('Clear me: a thing', 'done', NOW - 5 * HOUR)
    const fix = y.make('Fix 1 of Clear me: a thing', 'in_progress', NOW - 4 * HOUR)
    const check = y.make(`Check ${build.identifier}: Clear me: a thing`, 'todo', NOW - 3 * HOUR)
    y.make(`Check ${build.identifier} (second look): Clear me: a thing`, 'done', NOW - 3 * HOUR)
    y.make('Clear me: a thing', 'cancelled', NOW - 9 * HOUR)
    y.make('Keep me: another thing', 'in_progress', NOW - 2 * HOUR)
    return { y, build, fix, check }
  }
  const [a, b] = [made(), made()]
  t.after(() => { a.y.stop(); b.y.stop() })
  const doors = [a.y.door(), b.y.door({ feed: false })]
  const cleared = await Promise.all([clearWork(a.fix.id, { fetcher: doors[0].fetcher }), clearWork(b.fix.id, { fetcher: doors[1].fetcher })])
  assert.deepEqual(cleared[0], cleared[1])
  assert.deepEqual(cleared[0].cleared.sort(), [a.build.identifier, a.fix.identifier, a.check.identifier].sort())
  assert.ok(!doors[0].asks.some((ask) => ask.includes('/issues?')), 'the kept list is read, not every job asked for')
  const kept = await keptJobs({ fetcher: doors[0].fetcher })
  assert.deepEqual(kept.list.filter((job) => job.status === 'cancelled').map((job) => job.identifier).sort(), (await (await doors[1].fetcher('http://x/api/companies/co/issues?limit=100000')).json()).filter((job) => job.status === 'cancelled').map((job) => job.identifier).sort())
  assert.deepEqual(workToClear(kept.list, 'no-such-job'), [])
  await assert.rejects(clearWork('no-such-job', { fetcher: doors[0].fetcher }), /not on the board/)
})

test('the Work list is the same list either way, search and filters included', async (t) => {
  const NOW = Date.parse('2026-12-11T12:00:00Z')
  const y = yard({ prefix: 'aa06', now: NOW, works: 60, seed: 31 })
  t.after(y.stop)
  const doors = { kept: y.door(), old: y.door({ feed: false }) }
  const picks = [{}, { tab: 'all', period: 'all', limit: 500 }, { tab: 'done', period: 'today' }, { tab: 'done', period: 'ever', limit: 500 }, { tab: 'all', q: 'Search', limit: 500 }, { tab: 'all', q: 'tracked thing', limit: 500 }]
  for (const pick of picks) {
    const [kept, old] = [await workList({ ...pick, now: NOW, folder: y.folder, fetcher: doors.kept.fetcher }), await workList({ ...pick, now: NOW, folder: y.folder, fetcher: doors.old.fetcher })]
    assert.equal(text(kept), text(old), text(pick))
  }
  const all = await workList({ tab: 'all', limit: 500, now: NOW, folder: y.folder, fetcher: doors.kept.fetcher })
  assert.ok((all.rows || all.lines || []).length > 40 || text(all).length > 5000, 'a list with the yard\'s work in it')
})
