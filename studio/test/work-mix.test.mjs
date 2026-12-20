/**
 * The work mix (lib/work-mix.mjs) and its guard (engine/guard.mjs guardMix): what each job is, how much of the crew's
 * jobs may be its own upkeep, and that the same work is not opened again and again.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { createJob } from '../server/engine/write.mjs'
import { refusalsSince, setMixSettings } from '../server/engine/guard.mjs'
import { childrenOf, kindOf, mixOf, mixSettings, refusable, workKey } from '../server/lib/work-mix.mjs'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const MIN = 60_000
const SIGN = (name) => `Do it.\n\n<!-- crew-script: ${name} -->`
const settings = (own = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mix-'))
  fs.writeFileSync(path.join(dir, 'work-mix.json'), JSON.stringify(own))
  return mixSettings(path.join(dir, 'work-mix.json'))
}

function yard() {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lamp', status: 'in_progress' })
  return store
}

test('a job is work when it is a project\'s, upkeep when it is the crew\'s own, and a hunt when the yard says', () => {
  const s = settings({ hunt: ['^Scout:'] })
  const k = (job, extra = {}) => kindOf(job, { settings: s, ...extra })
  assert.equal(k({ title: 'Lamp: the shade', projectId: 'p1' }), 'work')
  assert.equal(k({ title: 'Lamp: the shade' }, { projects: ['Lamp'] }), 'work', 'filed in no project, but named for one')
  assert.equal(k({ title: 'Ruling: Lamp: allow one merge of its main' }, { projects: ['Lamp'] }), 'work')
  assert.equal(k({ title: 'Ruling: which bot audits next' }, { projects: ['Lamp'] }), 'upkeep')
  assert.equal(k({ title: 'Doctor: Builder, 2026-12-01', projectId: 'p1' }), 'upkeep', 'an audit of the crew, wherever it is filed')
  assert.equal(k({ title: 'Improve: logs are long', projectId: 'p1' }), 'upkeep')
  assert.equal(k({ title: 'Crew digest 02 Dec 02:33: 10 to act on' }), 'upkeep')
  assert.equal(k({ title: 'Tidy the temp folders' }), 'upkeep', 'in no project and naming none')
  assert.equal(k({ title: 'Scout: what sells this week' }), 'hunt')
  // A step that carries another job's work is that job's kind; a job under a parent is the parent's.
  const jobs = { 'LH-1': { title: 'Lamp: the shade', projectId: 'p1' }, 'LH-2': { title: 'Improve: logs are long' } }
  const lookup = (ref) => jobs[ref] || null
  assert.equal(k({ title: 'Check LH-1: Lamp: the shade' }, { lookup }), 'work')
  assert.equal(k({ title: 'Answer a bot: LH-1 (Lamp: the shade) has waited' }, { lookup }), 'work')
  assert.equal(k({ title: 'Ruling: land LH-2? Improve: logs are long' }, { lookup }), 'upkeep')
  assert.equal(k({ title: 'Mail list', parentId: 'x' }, { parent: () => ({ title: 'Plan: Lamp offer', projectId: 'p1' }) }), 'work')
  // A build the lead opens from its plan: filed in its project, under a plan that is in none. It is the project's work.
  assert.equal(k({ title: 'Lamp: rebuild the rejected shades', projectId: 'p1', parentId: 'plan' }, { parent: () => ({ title: 'Plan: next work across the ranked projects, 10 Dec' }) }), 'work')
  assert.equal(k({ title: 'Tidy the notes', parentId: 'plan' }, { parent: () => ({ title: 'Plan: next work across the ranked projects, 10 Dec' }) }), 'upkeep', 'in no project, it is its parent\'s kind')
})

test('a plan in no project that opened project jobs is work; one that opened none is upkeep', () => {
  // 13 Dec 2026: the lead's 67 plans of the week counted as upkeep and held every audit and second read back.
  const s = settings()
  const plan = { id: 'plan', title: 'Plan: next work across the ranked projects, 13 Dec' }
  const builds = [{ id: 'b1', title: 'Lamp: the shade', projectId: 'p1', parentId: 'plan' }, { id: 'b2', title: 'Tidy the notes', parentId: 'plan' }]
  const under = childrenOf(builds)
  const k = (job, children = (id) => under.get(id) || []) => kindOf(job, { settings: s, children, parent: (id) => (id === 'plan' ? plan : null) })
  assert.equal(k(plan), 'work')
  assert.equal(k(plan, () => []), 'upkeep', 'a plan that made no job')
  assert.equal(k(plan, () => [{ title: 'Tidy the notes' }]), 'upkeep', 'a plan whose jobs are in no project')
  assert.equal(k(builds[1]), 'upkeep', 'a job in no project under the plan is not made work by the plan\'s builds')
  assert.equal(k({ id: 'd', title: 'Doctor: Builder, 2026-12-13' }, () => [{ projectId: 'p1' }]), 'upkeep', 'an audit stays upkeep whatever it opened')
  const now = Date.parse('2026-12-13T12:00:00Z')
  const at = '2026-12-13T08:00:00Z'
  const mix = mixOf([{ ...plan, createdAt: at }, ...builds.map((b) => ({ ...b, createdAt: at })), { id: 'e', title: 'Plan: next work, 12 Dec', createdAt: at }], { now, settings: s })
  assert.deepEqual([mix.work, mix.upkeep], [2, 2], 'the plan that opened a build is work; the empty plan and the job in no project are upkeep')
})

test('the same work is one key whatever its day, time, round or job number', () => {
  assert.equal(workKey('Scout: 02 Dec 01:35, write the test: lamp-idea'), workKey('Scout: 05 Dec 13:05, write the test: lamp-idea'))
  assert.equal(workKey('Check LH-4: Lamp: shade'), workKey('Check LH-4 (round 2): Lamp: shade'))
  assert.notEqual(workKey('Lamp: rows 131 and 42'), workKey('Lamp: rows 12 and 7'))
  assert.equal(refusable({ title: 'Rule on landing: LH-3' }), false)
  assert.equal(refusable({ title: 'Unblock: LH-3 cannot land' }), false)
  assert.equal(refusable({ title: 'Check LH-6918' }), false)
  assert.equal(refusable({ title: 'Ruling: Lamp: accept the fix?' }), false)
  assert.equal(refusable({ title: 'Land LH-6918' }), false)
  assert.equal(refusable({ title: 'Check the logs' }), true)
  assert.equal(refusable({ title: 'Doctor: x', priority: 'critical' }), false)
  assert.equal(refusable({ title: 'Doctor: x' }), true)
})

test('the mix counts the jobs opened in the window and says when upkeep is over its share', () => {
  const at = (h) => new Date(NOW - h * 3_600_000).toISOString()
  const jobs = [
    ...Array.from({ length: 8 }, (_, i) => ({ identifier: `LH-${i + 1}`, title: `Lamp: part ${i}`, projectId: 'p1', createdAt: at(1) })),
    { identifier: 'LH-20', title: 'Doctor: Builder', createdAt: at(2) },
    { identifier: 'LH-21', title: 'Check LH-1: Lamp: part 0', createdAt: at(2) },
    { identifier: 'LH-22', title: 'Crew digest: 3 to act on', createdAt: at(24 * 10) },
  ]
  const mix = mixOf(jobs, { now: NOW, settings: settings({ upkeepShare: 0.1 }) })
  assert.deepEqual([mix.work, mix.upkeep, mix.hunt, mix.total], [9, 1, 0, 10])
  assert.equal(mix.share, 0.1)
  assert.equal(mix.over, false)
  assert.equal(mixOf([...jobs, { title: 'Improve: x', createdAt: at(1) }], { now: NOW, settings: settings({ upkeepShare: 0.1 }) }).over, true)
})

test('with no settings of its own a yard is never held back, only measured', () => {
  const s = settings({})
  assert.equal(s.upkeepShare, 1)
  assert.equal(s.repeatLimit, 0)
})

test('the guard refuses the crew\'s upkeep past its share, but never project work, landing, critical work or the owner', () => {
  setMixSettings(settings({ upkeepShare: 0.1, minJobs: 10 }))
  try {
    const store = yard()
    const bot = { actor: { agent: 'b1' } }
    for (let i = 0; i < 9; i++) createJob(store, 'co', { title: `Lamp: part ${i}`, projectId: 'p1' }, { now: NOW + i * MIN, ...bot })
    createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-09' }, { now: NOW + 10 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Improve: the logs are long' }, { now: NOW + 11 * MIN, ...bot }),
      (err) => err.status === 429 && /Mix guard: the crew's own upkeep would be 18% of the 11 jobs/.test(err.message))
    assert.throws(() => createJob(store, 'co', { title: 'Crew digest: 4 to act on', description: SIGN('Notice digest') }, { now: NOW + 11 * MIN, actor: { user: 'local-board' } }),
      (err) => err.status === 429, 'a signed script is held like a bot')
    // Never refused: project work, landing, critical work, the owner's own jobs.
    createJob(store, 'co', { title: 'Lamp: part 10', projectId: 'p1' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Unblock: LH-3 cannot land' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Crew: the engine is down', priority: 'critical' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Improve: what I want' }, { now: NOW + 12 * MIN, actor: { user: 'local-board' } })
    // Checks, rulings and landing of work already built pass, with upkeep over its share; new upkeep does not.
    createJob(store, 'co', { title: 'Check LH-6918' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Ruling: allow the merge?' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Land LH-6918' }, { now: NOW + 12 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Improve: another note' }, { now: NOW + 12 * MIN, ...bot }), (err) => err.status === 429)
    // Work that finishes what was built passes too (the lead bot's landings and the fix rounds of crew fixes were once refused):
    // a fix round, a landing titled the owner's way, and a new job that goes on from a built commit.
    createJob(store, 'co', { title: 'Fix 2 of Crew watch fix: refusals, 2026-12-09' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Crew: the sandbox watch fix lands in main' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Crew watch fix: refusals, next try', baseRef: '4c57c0a5' }, { now: NOW + 12 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Crew watch fix: refusals, a new one' }, { now: NOW + 12 * MIN, ...bot }), (err) => err.status === 429, 'new upkeep is still held')
    // A check of project work is project work.
    createJob(store, 'co', { title: 'Check LH-1: Lamp: part 0' }, { now: NOW + 13 * MIN, ...bot })
  } finally { setMixSettings(null) }
})

test('a listed title is project work wherever it is filed, and a crew title stays upkeep', () => {
  const own = { upkeepShare: 0.1, minJobs: 10, work: ['^Answer buyer mail \\d{14}-[0-9a-f]{8}$', '^Doctor: listed$'] }
  setMixSettings(settings(own))
  try {
    const s = settings(own)
    const mail = 'Answer buyer mail 01797534371170-9b72697c'
    assert.equal(kindOf({ title: mail }, { settings: s }), 'work')
    assert.equal(kindOf({ title: 'Answer buyer mail to the crew: tidy' }, { settings: s }), 'upkeep')
    assert.equal(kindOf({ title: 'Doctor: listed' }, { settings: s }), 'upkeep', 'upkeep is tested first')
    const store = yard()
    const bot = { actor: { agent: 'b1' } }
    for (let i = 0; i < 9; i++) createJob(store, 'co', { title: `Lamp: part ${i}`, projectId: 'p1' }, { now: NOW + i * MIN, ...bot })
    createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-09' }, { now: NOW + 10 * MIN, ...bot })
    createJob(store, 'co', { title: mail }, { now: NOW + 11 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Answer buyer mail to the crew: tidy' }, { now: NOW + 12 * MIN, ...bot }), (err) => err.status === 429)
    assert.throws(() => createJob(store, 'co', { title: 'Improve: another note' }, { now: NOW + 12 * MIN, ...bot }), (err) => err.status === 429)
  } finally { setMixSettings(null) }
})

test('a kept upkeep title is never refused by the share, still counts as upkeep, and other upkeep is still held', () => {
  const own = { upkeepShare: 0.1, minJobs: 10, repeatLimit: 3, kept: ['^Doctor:', '^Crew digest\\b'] }
  setMixSettings(settings(own))
  try {
    const s = settings(own)
    assert.equal(kindOf({ title: 'Doctor: Builder, 2026-12-20' }, { settings: s }), 'upkeep')
    const store = yard()
    const bot = { actor: { agent: 'b1' } }
    for (let i = 0; i < 9; i++) createJob(store, 'co', { title: `Lamp: part ${i}`, projectId: 'p1' }, { now: NOW + i * MIN, ...bot })
    createJob(store, 'co', { title: 'Improve: the logs are long' }, { now: NOW + 10 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Improve: another note' }, { now: NOW + 11 * MIN, ...bot }), (err) => err.status === 429)
    createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-20' }, { now: NOW + 11 * MIN, ...bot })
    createJob(store, 'co', { title: 'Crew digest 20 Dec 07:10: 4 to act on', description: SIGN('Notice digest') }, { now: NOW + 11 * MIN, actor: { user: 'local-board' } })
    // The repeat limit still holds for a kept title.
    createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-21' }, { now: NOW + 12 * MIN, ...bot })
    createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-22' }, { now: NOW + 13 * MIN, ...bot })
    assert.throws(() => createJob(store, 'co', { title: 'Doctor: Builder, 2026-12-23' }, { now: NOW + 14 * MIN, ...bot }), (err) => err.status === 429 && /Repeat guard/.test(err.message))
  } finally { setMixSettings(null) }
})

test('the same work is not opened a fourth time in the window: a loop stops at the limit', () => {
  setMixSettings(settings({ repeatLimit: 3 }))
  try {
    const store = yard()
    const open = (h) => createJob(store, 'co', { title: `Scout: ${h} Dec 01:35, write the test: lamp-idea`, projectId: 'p1' }, { now: NOW + h * 3_600_000, actor: { agent: 'b1' } })
    open(1); open(2); open(3)
    assert.throws(() => open(4), (err) => err.status === 429 && /Repeat guard: .* is the same work as 3 jobs opened in the last 7 days/.test(err.message))
    // A week later it may be tried again.
    open(24 * 8)
  } finally { setMixSettings(null) }
})

test('looking for new work is held to the yard\'s number a day', () => {
  setMixSettings(settings({ hunt: ['^Scout:'], huntPerDay: 2 }))
  try {
    const store = yard()
    const open = (n, h) => createJob(store, 'co', { title: `Scout: field ${n}` }, { now: NOW + h * 3_600_000, actor: { agent: 'b1' } })
    open(1, 0); open(2, 1)
    assert.throws(() => open(3, 2), (err) => err.status === 429 && /2 jobs looking for new work/.test(err.message))
    open(4, 26)
  } finally { setMixSettings(null) }
})

test('every refusal is counted by opener and work, so a refusal asked for again and again is seen', () => {
  setMixSettings(settings({ repeatLimit: 1 }))
  try {
    const store = yard()
    const open = (m) => createJob(store, 'co', { title: 'Scout: 01 Dec 01:35, write the test: lamp-idea', projectId: 'p1' }, { now: NOW + m * MIN, actor: { agent: 'b1' } })
    open(0)
    for (const m of [1, 2, 3]) assert.throws(() => open(m), (err) => err.status === 429)
    const [row, ...rest] = refusalsSince(store, NOW + 4 * MIN)
    assert.equal(rest.length, 0, 'one row for the one piece of work')
    assert.equal(row.count, 3)
    assert.equal(row.who, 'bot:b1')
    assert.match(row.title, /write the test: lamp-idea/)
    assert.match(row.why, /^Repeat guard:/)
    assert.deepEqual(refusalsSince(store, NOW + 30 * 3_600_000), [], 'a day later the window holds none')
  } finally { setMixSettings(null) }
})
