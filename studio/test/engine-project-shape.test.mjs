/**
 * Who may shape projects (server/engine/project-shape.mjs), asked of the real engine over its own
 * port: the owner with the owner's key, a crew script with the scripts' key, and bots with a run's
 * pass, on every path that makes or changes a project or its folders.
 *
 * Pinned here: a bot without the permission is refused on all six paths and told who to ask; a bot
 * with it, a script and the owner go through; no bot puts Botyard's own data or keys folder on a
 * project; a yard from before the permission keeps it for the bots that used it; and the health page
 * says so for a week.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { ownerKeyHeaders } from '../server/engine/caller.mjs'
import { openStore } from '../server/engine/store.mjs'
import { storeFile } from '../server/engine/names.mjs'
import { SHAPE_ACTIONS, UPGRADE_KEY, keepShapers, refusalFor, upgradeNote, yardFolderProblem } from '../server/engine/project-shape.mjs'
import { SHAPERS_SAID_FOR_MS, createHealth, shapersKept, shapersProbe } from '../server/lib/health.mjs'
import { botSettings, saveBot } from '../server/lib/shape.mjs'
import { botForm, changedFields } from '../src/ui/studio-shape.js'

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-shape-')))
const sha = (text) => createHash('sha256').update(text).digest('hex')

/** A yard with a running engine, a lead, a builder and a checker, and a pass for each as a run would hold it. */
async function yard(t, { keysDir = '' } = {}) {
  const dir = temp()
  const dataDir = path.join(dir, 'yard')
  const lines = []
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: (line) => lines.push(line), ...(keysDir ? { keysDir } : {}) })
  t.after(() => engine.stop())
  const keys = keysDir || path.join(dataDir, 'keys')
  const key = (name) => fs.readFileSync(path.join(keys, name), 'utf8').trim()
  const as = {
    owner: ownerKeyHeaders(keys),
    script: { 'x-botyard-key': key('engine-scripts.key'), 'x-botyard-script': 'find-projects' },
  }
  const ask = async (who, method, url, body) => {
    const res = await fetch(engine.apiUrl + url, { method, headers: { 'Content-Type': 'application/json', ...who }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  const company = (await ask(as.owner, 'GET', '/api/companies')).body[0].id
  const bot = async (name, role, reportsTo = null) => {
    const made = await ask(as.owner, 'POST', `/api/companies/${company}/agents`, { name, role, reportsTo, adapterType: 'claude_local', adapterConfig: { model: 'm' }, instructions: `You are ${name}.` })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    // The pass a run of this bot would be told: kept by the engine as its hash, as the runner keeps it.
    const pass = `stu_test_${name.toLowerCase()}`
    engine.store.setMeta(`run-token:${sha(pass)}`, JSON.stringify({ runId: `run-${name.toLowerCase()}`, agentId: made.body.id }))
    as[name.toLowerCase()] = { Authorization: `Bearer ${pass}` }
    return made.body
  }
  const lead = await bot('Lead', 'ceo')
  const builder = await bot('Builder', 'engineer', lead.id)
  const checker = await bot('Checker', 'qa', lead.id)
  const folder = (name) => { const at = path.join(dir, 'work', name); fs.mkdirSync(at, { recursive: true }); return at }
  const changes = () => engine.store.rows(`SELECT COUNT(*) AS n FROM activity WHERE action LIKE 'project.%'`)[0].n
  return { dir, dataDir, keys, engine, lines, as, ask, company, lead, builder, checker, folder, changes }
}

test('a bot made to lead the crew starts with the permission, and no other bot does', async (t) => {
  const y = await yard(t)
  assert.equal(y.lead.permissions.shapeProjects, true)
  assert.equal(y.builder.permissions.shapeProjects, false)
  assert.equal(y.checker.permissions.shapeProjects, false)
})

test('each of the six paths refuses a bot without the permission and serves one with it, a script and the owner', async (t) => {
  const y = await yard(t)
  const refused = (res, what) => {
    assert.equal(res.status, 403, `${what}: ${JSON.stringify(res.body)}`)
    assert.match(res.body.error, /^Builder may not make or change projects or their folders\. Ask Lead, who may, in a comment on your job, or ask the owner on a card/, what)
  }
  // The six paths, each as a call that would work for someone allowed. `made` is filled as the allowed callers go.
  const made = {}
  const paths = {
    'make a project': (who, n) => y.ask(who, 'POST', `/api/companies/${y.company}/projects`, { name: `Tide ${n}`, workspace: { cwd: y.folder(`tide-${n}`) } }),
    'change a project': (who, n) => y.ask(who, 'PATCH', `/api/projects/${made.project}`, { description: `What it is for, take ${n}` }),
    'add a folder': (who, n) => y.ask(who, 'POST', `/api/projects/${made.project}/workspaces`, { cwd: y.folder(`extra-${n}`) }),
    'change a folder': (who, n) => y.ask(who, 'PATCH', `/api/projects/${made.project}/workspaces/${made.folder}`, { name: `site ${n}` }),
    'remove a folder': (who) => y.ask(who, 'DELETE', `/api/projects/${made.project}/workspaces/${made.folder}`),
    'archive a project': (who) => y.ask(who, 'DELETE', `/api/projects/${made.project}`),
  }
  // Something for the refused calls to aim at: a project with two folders, made by the owner.
  const first = await paths['make a project'](y.as.owner, 'first')
  assert.equal(first.status, 201)
  made.project = first.body.id
  made.folder = (await paths['add a folder'](y.as.owner, 'first')).body.id

  const before = y.changes()
  const was = JSON.stringify((await y.ask(y.as.owner, 'GET', `/api/projects/${made.project}`)).body)
  for (const [what, call] of Object.entries(paths)) refused(await call(y.as.builder, 'refused'), what)
  assert.equal(y.changes(), before, 'a refused call leaves nothing in the record')
  assert.equal(JSON.stringify((await y.ask(y.as.owner, 'GET', `/api/projects/${made.project}`)).body), was, 'and changes nothing')

  // Each caller that may: the whole round, on a project of its own.
  for (const [who, name] of [[y.as.lead, 'lead'], [y.as.script, 'script'], [y.as.owner, 'owner']]) {
    const project = await paths['make a project'](who, name)
    assert.equal(project.status, 201, `${name}: ${JSON.stringify(project.body)}`)
    made.project = project.body.id
    assert.equal((await paths['change a project'](who, name)).status, 200, name)
    const folder = await paths['add a folder'](who, name)
    assert.equal(folder.status, 201, name)
    made.folder = folder.body.id
    assert.equal((await paths['change a folder'](who, name)).status, 200, name)
    assert.equal((await paths['remove a folder'](who)).status, 200, name)
    const archived = await paths['archive a project'](who)
    assert.equal(archived.status, 200, name)
    assert.ok(archived.body.archivedAt, name)
  }
  // The record says who did it: the bot by its id, the script by its name, the owner as the owner.
  const by = y.engine.store.rows(`SELECT DISTINCT actor_id AS id FROM activity WHERE action = 'project.created'`).map((r) => r.id).sort()
  assert.deepEqual(by, [y.lead.id, 'local-board', 'script:find-projects'].sort())
})

test('the owner gives the permission and takes it away in the bot\'s settings; a bot cannot give it to itself', async (t) => {
  const y = await yard(t)
  const make = (who, name) => y.ask(who, 'POST', `/api/companies/${y.company}/projects`, { name })
  assert.equal((await make(y.as.builder, 'Harbour Lights')).status, 403)
  const self = await y.ask(y.as.builder, 'PATCH', `/api/agents/${y.builder.id}`, { permissions: { shapeProjects: true } })
  assert.equal(self.status, 403)
  assert.match(self.body.error, /Only the owner/)
  assert.equal((await y.ask(y.as.script, 'PATCH', `/api/agents/${y.builder.id}`, { title: 'Builds' })).body.permissions.shapeProjects, false, 'a script that seeds a bot leaves the permission as it was')

  const given = await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.builder.id}`, { permissions: { shapeProjects: true } })
  assert.equal(given.status, 200)
  assert.equal(given.body.permissions.shapeProjects, true)
  assert.equal((await make(y.as.builder, 'Harbour Lights')).status, 201)
  // The change is kept as a revision of the bot's settings, so it can be seen and taken back.
  const revisions = y.engine.store.objects('SELECT raw FROM agent_revisions WHERE agent_id = ?', y.builder.id)
  assert.ok(revisions.some((r) => r.changedKeys.includes('permissions') && r.afterConfig.permissions.shapeProjects === true))

  assert.equal((await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.builder.id}`, { permissions: { shapeProjects: false } })).status, 200)
  assert.equal((await make(y.as.builder, 'Quiet Cove')).status, 403)
  assert.equal((await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.builder.id}`, { permissions: { shapeProjects: 'yes' } })).status, 400)
})

test('a refused bot is told who to ask: its lead when one may, another bot that may, or the owner', async (t) => {
  const y = await yard(t)
  const s = y.engine.store
  const bot = (id) => s.object('SELECT raw FROM agents WHERE id = ?', id)
  assert.equal(refusalFor(s, bot(y.builder.id)), 'Builder may not make or change projects or their folders. Ask Lead, who may, in a comment on your job, or ask the owner on a card, saying what should change and why. The owner can allow it in your settings, under "May shape projects"')
  // The checker answers to the builder now, who may not: the ask goes on up to the lead.
  await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.checker.id}`, { reportsTo: y.builder.id })
  assert.match(refusalFor(s, bot(y.checker.id)), /^Checker may not .* Ask Lead, who may/)
  // Nobody above it may, but another bot does.
  await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.lead.id}`, { permissions: { shapeProjects: false } })
  await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.checker.id}`, { reportsTo: y.lead.id, permissions: { shapeProjects: true } })
  assert.match(refusalFor(s, bot(y.builder.id)), /Ask Checker, who may/)
  // No bot may: the owner is the one to ask. The lead is told the same, since it lost the permission too.
  await y.ask(y.as.owner, 'PATCH', `/api/agents/${y.checker.id}`, { permissions: { shapeProjects: false } })
  const res = await y.ask(y.as.lead, 'POST', `/api/companies/${y.company}/projects`, { name: 'Salt Marsh' })
  assert.equal(res.status, 403)
  assert.equal(res.body.error, 'Lead may not make or change projects or their folders. Ask the owner on a card, saying what should change and why. The owner can allow it in your settings, under "May shape projects"')
})

test('no bot puts Botyard\'s own data folder or keys folder on a project, whatever it may otherwise do', async (t) => {
  const outside = path.join(temp(), 'my-keys')
  for (const keysDir of ['', outside]) {
    const y = await yard(t, keysDir ? { keysDir } : {})
    const crew = path.join(y.dataDir, 'crew')
    const fetched = path.join(y.dataDir, 'projects', 'tide-tables')
    for (const dir of [crew, fetched, path.join(y.keys, 'deeper')]) fs.mkdirSync(dir, { recursive: true })
    const link = path.join(y.folder('links'), 'looks-harmless')
    fs.symlinkSync(y.keys, link)
    const project = (await y.ask(y.as.owner, 'POST', `/api/companies/${y.company}/projects`, { name: 'Tide Tables', workspace: { cwd: y.folder('tide') } })).body
    const own = project.workspaces[0].id

    const no = [
      [y.dataDir, /inside Botyard's own data folder/], [crew, /inside Botyard's own data folder/], [path.join(y.dataDir, 'projects'), /inside Botyard's own data folder/],
      [y.keys, /keeps its keys/], [path.join(y.keys, 'deeper'), /keeps its keys/], [link, /keeps its keys/],
      [y.dir, /holds Botyard's own data or keys/], [path.parse(y.dir).root, /holds Botyard's own data or keys/],
      ...(keysDir ? [[path.dirname(outside), /holds Botyard's own data or keys/]] : []),
    ]
    const before = y.changes()
    for (const [cwd, why] of no) {
      for (const [what, res] of [
        ['a new project', await y.ask(y.as.lead, 'POST', `/api/companies/${y.company}/projects`, { name: `Nope ${no.indexOf(no.find((n) => n[0] === cwd))}`, workspace: { cwd } })],
        ['a folder added', await y.ask(y.as.lead, 'POST', `/api/projects/${project.id}/workspaces`, { cwd })],
        ['a folder moved', await y.ask(y.as.lead, 'PATCH', `/api/projects/${project.id}/workspaces/${own}`, { cwd })],
      ]) {
        assert.equal(res.status, 403, `${what} at ${cwd}: ${JSON.stringify(res.body)}`)
        assert.match(res.body.error, why, `${what} at ${cwd}`)
      }
    }
    assert.equal(y.changes(), before, 'nothing was made or changed, the refused new projects included')
    assert.equal(y.engine.store.rows(`SELECT COUNT(*) AS n FROM projects WHERE name LIKE 'Nope%'`)[0].n, 0)

    // Where Botyard itself puts a project it fetched is a project's place, and so is any folder of the owner's.
    assert.equal((await y.ask(y.as.lead, 'POST', `/api/projects/${project.id}/workspaces`, { cwd: fetched })).status, 201)
    assert.equal((await y.ask(y.as.lead, 'POST', `/api/projects/${project.id}/workspaces`, { cwd: y.folder('second') })).status, 201)
    // A folder already on a project is renamed without its place being asked again.
    assert.equal((await y.ask(y.as.lead, 'PATCH', `/api/projects/${project.id}/workspaces/${own}`, { name: 'site' })).status, 200)
    // The owner's own choice is the owner's.
    assert.equal((await y.ask(y.as.owner, 'POST', `/api/projects/${project.id}/workspaces`, { cwd: crew })).status, 201)
  }
  assert.equal(yardFolderProblem('/anywhere', {}), '', 'with no data folder named there is nothing to compare with')
})

/** A store as a yard from before the permission left it: bots with no answer, and a record of who shaped projects. */
function oldYard() {
  const dataDir = path.join(temp(), 'yard')
  fs.mkdirSync(dataDir, { recursive: true })
  const store = openStore(storeFile(dataDir))
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 1 })
  const bot = (id, name, role, more = {}) => store.put('agents', { id, companyId: 'co', name, role, status: 'idle', reportsTo: id === 'lead' ? null : 'lead', adapterType: 'claude_local', adapterConfig: {}, permissions: { canCreateAgents: true }, ...more })
  bot('lead', 'Lead', 'ceo')
  bot('builder', 'Builder', 'engineer')
  bot('checker', 'Checker', 'qa')
  bot('freelancer', 'Freelancer', 'engineer')
  bot('gone', 'Gone', 'engineer', { status: 'terminated' })
  bot('told', 'Told', 'engineer', { permissions: { shapeProjects: false } })
  bot('bare', 'Bare', 'general', { permissions: undefined })
  let n = 0
  const did = (agent, action, at) => store.put('activity', { id: `a${++n}`, action, entityType: 'project', entityId: 'p1', actorType: 'agent', actorId: agent, agentId: agent, runId: null, details: {}, createdAt: at })
  did('builder', 'project.created', '2026-11-16T04:00:00.000Z')
  did('builder', 'project.updated', '2026-11-16T04:06:00.000Z')
  did('freelancer', 'project.workspace_updated', '2026-12-02T11:25:00.000Z')
  did('gone', 'project.archived', '2026-11-01T00:00:00.000Z')
  did('told', 'project.workspace_added', '2026-11-01T00:00:00.000Z')
  // What is not shaping a project keeps nobody the permission, and neither does what the owner or a script did.
  did('checker', 'issue.updated', '2026-12-01T00:00:00.000Z')
  store.put('activity', { id: 'u1', action: 'project.created', entityType: 'project', entityId: 'p1', actorType: 'user', actorId: 'script:find-projects', agentId: null, runId: null, details: {}, createdAt: '2026-12-10T00:00:00.000Z' })
  return { dataDir, store }
}

test('a yard from before the permission keeps it for the bots that lead or that shaped projects, once', async (t) => {
  assert.ok(SHAPE_ACTIONS.includes('project.workspace_created'), 'the name an older record used counts')
  const old = oldYard()
  old.store.close()
  const lines = []
  const engine = await startEngine({ dataDir: old.dataDir, port: 0, runs: false, log: (line) => lines.push(line) })
  const may = (id) => engine.store.object('SELECT raw FROM agents WHERE id = ?', id).permissions?.shapeProjects
  assert.deepEqual(['lead', 'builder', 'freelancer', 'checker', 'bare'].map(may), [true, true, true, false, false])
  assert.equal(may('gone'), undefined, 'a removed bot is left as it was')
  assert.equal(may('told'), false, 'a bot whose settings already said no is not given it back')
  assert.equal(engine.store.object('SELECT raw FROM agents WHERE id = ?', 'lead').permissions.canCreateAgents, true, 'its other switches are kept')
  assert.ok(lines.some((l) => /"May shape projects" is now a setting on each bot\. Kept by: Lead, Builder, Freelancer\. Every other bot asks its lead or the owner\./.test(l)), lines.join('\n'))
  const note = upgradeNote(engine.store)
  assert.equal(note.decided, 5)
  assert.deepEqual(note.kept.map((k) => [k.name, k.leads, k.times]), [['Lead', true, 0], ['Builder', false, 2], ['Freelancer', false, 1]])
  assert.equal(note.kept[1].last, '2026-11-16T04:06:00.000Z')

  // The yard keeps working: the builder that made projects before still can, through the engine's own port.
  const pass = 'stu_test_builder'
  engine.store.setMeta(`run-token:${sha(pass)}`, JSON.stringify({ runId: 'run-b', agentId: 'builder' }))
  const res = await fetch(`${engine.apiUrl}/api/companies/co/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pass}` }, body: JSON.stringify({ name: 'Harbour Lights' }) })
  assert.equal(res.status, 201)

  // Once: the owner takes it from the builder, and the next start does not hand it back.
  engine.store.put('agents', { ...engine.store.object('SELECT raw FROM agents WHERE id = ?', 'builder'), permissions: { shapeProjects: false } })
  assert.equal(keepShapers(engine.store), null)
  await engine.stop()
  const again = await startEngine({ dataDir: old.dataDir, port: 0, runs: false, log: (line) => lines.push(line) })
  t.after(() => again.stop())
  assert.equal(again.store.object('SELECT raw FROM agents WHERE id = ?', 'builder').permissions.shapeProjects, false)
  assert.equal(lines.filter((l) => l.includes('May shape projects')).length, 1, 'said in the log once')

  // The health page says it for a week, read from the store itself, and then no more.
  const kept = await shapersKept(storeFile(old.dataDir))
  assert.deepEqual(kept.kept.map((k) => k.name), ['Lead', 'Builder', 'Freelancer'])
  const at = Date.parse(kept.at)
  const rows = async (now) => (await createHealth({ probes: [shapersProbe({ kept: () => shapersKept(storeFile(old.dataDir)), now: () => now })], now: () => now }).rows()).rows
  const [row] = await rows(at + 3600_000)
  assert.equal(row.id, 'shape-projects')
  assert.equal(row.state, 'ready')
  assert.match(row.detail, /Kept on upgrade: Lead \(leads the crew\), Builder \(changed projects 2 times\), Freelancer \(changed projects 1 time\)\. Every other bot asks its lead or you\. Change it in a bot's settings, under Projects\. This note is shown until \d+ \w+\.$/)
  assert.ok(row.detail.length < 400, 'the whole of it fits a row')
  assert.deepEqual(await rows(at + SHAPERS_SAID_FOR_MS + 1), [])
})

test('a new yard has nothing to bring over and its health page says nothing of it', async (t) => {
  const y = await yard(t)
  assert.equal(upgradeNote(y.engine.store), null)
  assert.ok(y.engine.store.meta(UPGRADE_KEY), 'the mark is there, so bots added later are not "brought over"')
  assert.ok(!y.lines.some((l) => l.includes('May shape projects')))
  assert.equal(await shapersKept(storeFile(y.dataDir)), null)
  assert.deepEqual((await createHealth({ probes: [shapersProbe({ kept: () => shapersKept(storeFile(y.dataDir)) })] }).rows()).rows, [])
})

test('the bot\'s settings show the permission and save it, on the page\'s form and through the map', async () => {
  const LEAD = '11111111-1111-4111-8111-111111111111'
  const BOB = '22222222-2222-4222-8222-222222222222'
  const bots = [
    { id: LEAD, name: 'Lead', role: 'ceo', status: 'idle', reportsTo: null, adapterType: 'claude_local', adapterConfig: { model: 'claude-sonnet-5-5' }, permissions: { shapeProjects: true } },
    { id: BOB, name: 'Builder', role: 'engineer', status: 'idle', reportsTo: LEAD, adapterType: 'claude_local', adapterConfig: { model: 'claude-haiku-5-5' }, permissions: {} },
  ]
  const calls = []
  const fetcher = async (url, init = {}) => {
    const p = new URL(url).pathname.replace('/api', '')
    const body = init.body ? JSON.parse(init.body) : undefined
    if (init.method && init.method !== 'GET') calls.push({ path: p, method: init.method, body })
    const one = /^\/agents\/([^/]+)$/.exec(p)
    const answer = p === '/companies' ? [{ id: 'co', name: 'Yard' }] : p === '/companies/co/agents' ? bots : one ? bots.find((b) => b.id === one[1]) : []
    return new Response(JSON.stringify(answer), { status: 200 })
  }
  const options = { fetcher, crewRepo: temp(), pcSkills: () => [] }
  const lead = await botSettings(LEAD, options)
  const builder = await botSettings(BOB, options)
  assert.equal(lead.shapesProjects, true)
  assert.equal(builder.shapesProjects, false)

  await saveBot(BOB, { shapesProjects: true }, options)
  assert.deepEqual(calls.at(-1), { path: `/agents/${BOB}`, method: 'PATCH', body: { permissions: { shapeProjects: true } } })
  await assert.rejects(saveBot(BOB, { shapesProjects: 'yes' }, options), /Say yes or no to "May shape projects"/)

  // The page's form: a tick box in the editor, ticked for the lead, and not in "Add a bot" (a new bot starts by its role).
  const edit = botForm(lead, lead.choices)
  assert.match(edit, /<input type="checkbox" name="shapesProjects" checked>/)
  assert.match(edit, /<b>May shape projects<\/b>/)
  assert.match(botForm(builder, builder.choices), /<input type="checkbox" name="shapesProjects" >/)
  assert.ok(!botForm(builder, builder.choices, { adding: true }).includes('shapesProjects'))
  // Only a change is sent.
  const form = { name: builder.name, title: builder.title, does: builder.does, role: builder.role, reportsTo: builder.reportsTo, ai: builder.ai, model: builder.model, minutes: builder.minutes, atOnce: builder.atOnce, mayNot: ['push'], shapesProjects: false }
  assert.equal('shapesProjects' in changedFields(form, builder), false)
  assert.deepEqual(changedFields({ ...form, shapesProjects: true }, builder).shapesProjects, true)
})
