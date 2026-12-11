/**
 * The care guard (guard.mjs): a project's CARE mark says how much attention it gets, and the engine holds every bot and
 * script to it. A finished project gets no planned jobs, a frozen one no job and no run; the owner is never refused.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { createJob, patchProject } from '../server/engine/write.mjs'
import { tick } from '../server/engine/runner.mjs'
import { careRefusal, keepCare } from '../server/engine/guard.mjs'
import { createProject } from '../server/engine/projects.mjs'

const NOW = Date.parse('2026-12-08T12:00:00Z')
const SIGN = (name) => `A check.\n\n<!-- crew-script: ${name} -->`

function yard(care) {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Lead', status: 'idle', permissions: { shapeProjects: true }, adapterType: 'claude_local', adapterConfig: { command: '/bin/true' } })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Site', description: `The site. DONE WHEN: Lighthouse 90.${care ? `\nCARE: ${care}` : ''}` }, { position: 0 })
  return store
}
const make = (store, body, actor) => createJob(store, 'co', { projectId: 'p1', title: 'Website: fresh Lighthouse check', ...body }, { now: NOW, actor })
const refused = (fn) => assert.throws(fn, (err) => err.status === 409 && /^Care guard:/.test(err.message))

test('build is the default: bots and scripts open jobs as before', () => {
  const store = yard('')
  make(store, {}, { agent: 'b1' })
  make(store, { description: SIGN('Next work') }, { user: 'local-board' })
  assert.equal(store.rows('SELECT id FROM jobs').length, 2)
})

test('keep: a bot or script opens no job; the owner, an asked-for job and a step of started work still go', () => {
  const store = yard('keep')
  refused(() => make(store, {}, { agent: 'b1' }))
  refused(() => make(store, {}, { user: 'script:unstick' }))
  refused(() => make(store, { description: SIGN('Unstick') }, { user: 'local-board' }))
  refused(() => make(store, { title: 'Red check' }, { user: 'script:care-watch' }))
  make(store, {}, { user: 'local-board' })
  const asked = make(store, { description: 'OWNER ASKED: in his chat, 8 Dec\nFix the footer.' }, { agent: 'b1' })
  make(store, { parentId: asked.id, title: 'Fix 1 of it' }, { user: 'script:review-guard' })
  make(store, { title: 'Its build step' }, { user: 'engine:tracks' })
  // The review guard's next round of work already open there goes on; a repeat of it, or a step of closed work, does not.
  make(store, { title: 'Website: fresh Lighthouse check · Check (round 2)' }, { user: 'script:review-guard' })
  make(store, { title: 'Fix 1 of Website: fresh Lighthouse check · Build' }, { user: 'script:review-guard' })
  refused(() => make(store, {}, { user: 'script:review-guard' }))
  refused(() => make(store, { title: 'Old work · Check' }, { user: 'script:review-guard' }))
  assert.equal(store.rows('SELECT id FROM jobs').length, 6)
})

test('watch: only the watch check opens a job (for a red check), besides the owner', () => {
  const store = yard('watch every 3 days')
  refused(() => make(store, {}, { agent: 'b1' }))
  make(store, { title: 'Watch: Site: lighthouse fails' }, { user: 'script:care-watch' })
  assert.equal(store.rows('SELECT id FROM jobs').length, 1)
})

test('frozen: no bot or script job at all, and no run starts on its jobs', async () => {
  const store = yard('frozen')
  refused(() => make(store, { description: 'OWNER ASKED: yes' }, { agent: 'b1' }))
  refused(() => make(store, {}, { user: 'script:care-watch' }))
  make(store, { assigneeAgentId: 'b1' }, { user: 'local-board' })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-care-'))
  const report = await tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', now: NOW })
  assert.deepEqual(report.started, [])
  assert.match(report.held?.[0]?.why || '', /frozen/)
  assert.equal(store.object("SELECT raw FROM wakes WHERE agent_id = 'b1'").status, 'queued', 'the wake waits, it is not lost')
})

test('a bot that rewrites the description keeps the care mark; the owner can change it', () => {
  const store = yard('watch')
  const bot = patchProject(store, 'p1', { description: 'The site. DONE WHEN: Lighthouse 95.' }, { now: NOW, actor: { agent: 'b1' } })
  assert.match(bot.description, /DONE WHEN: Lighthouse 95\.\nCARE: watch$/)
  const sneaky = patchProject(store, 'p1', { description: 'The site. CARE: build' }, { now: NOW, actor: { user: 'script:next-work' } })
  assert.match(sneaky.description, /CARE: watch$/)
  assert.doesNotMatch(sneaky.description, /CARE: build/)
  const owner = patchProject(store, 'p1', { description: 'The site.\nCARE: frozen' }, { now: NOW, actor: { user: 'local-board' } })
  assert.equal(owner.description, 'The site.\nCARE: frozen')
  assert.equal(keepCare('x', 'y', { user: 'local-board' }), 'y')
})

test('the care is handed to one script: the one that made the project, or the one the owner names', () => {
  const store = yard('build')
  const made = createProject(store, store.object('SELECT raw FROM company LIMIT 1').id, { name: 'Test One', description: 'GOAL: a test.\nCARE: build' }, { now: NOW, actor: { user: 'script:tests' } })
  assert.equal(made.careBy, 'script:tests')
  assert.match(patchProject(store, made.id, { description: 'GOAL: a test.\nCARE: frozen' }, { now: NOW, actor: { user: 'script:tests' } }).description, /CARE: frozen$/, 'its maker winds it down')
  assert.match(patchProject(store, made.id, { description: 'GOAL: a test.\nCARE: build' }, { now: NOW, actor: { user: 'script:other' } }).description, /CARE: frozen$/, 'another script cannot')
  assert.throws(() => patchProject(store, 'p1', { careBy: 'script:tests' }, { now: NOW, actor: { user: 'script:tests' } }), /Only the owner/)
  patchProject(store, 'p1', { careBy: 'script:tests' }, { now: NOW, actor: { user: 'local-board' } })
  assert.match(patchProject(store, 'p1', { description: 'The site.\nCARE: keep' }, { now: NOW, actor: { user: 'script:tests' } }).description, /CARE: keep$/)
  assert.throws(() => patchProject(store, 'p1', { careBy: 'anyone' }, { now: NOW, actor: { user: 'local-board' } }), /careBy is/)
})

test('the refusal says how to get past it the right way', () => {
  assert.match(careRefusal('keep', {}, 'bot:b1'), /OWNER ASKED:/)
  assert.match(careRefusal('watch', {}, 'bot:b1'), /watch check turns red/)
  assert.equal(careRefusal('build', {}, 'bot:b1'), '')
  assert.equal(careRefusal('frozen', {}, ''), '')
})
