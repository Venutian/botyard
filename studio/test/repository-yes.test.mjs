/**
 * The owner's yes to a repository a run may have made: what it shows first, who may give it, when, and what goes on after
 * it (engine/repositories.mjs, lib/repository-yes.mjs). The calls go the way the map, the phone and a bot make them.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { ownerKeyHeaders, SCRIPTS_KEY_FILE } from '../server/engine/caller.mjs'
import { startEngine } from '../server/engine/main.mjs'
import { wakePrompt } from '../server/engine/prompt.mjs'
import { enter, lookAt, whoWorks } from '../server/engine/repositories.mjs'
import { issueToken, workspaceFor } from '../server/engine/runner.mjs'
import { stepWait, waitOf } from '../server/engine/step-wait.mjs'
import { studioSummary } from '../server/lib/engine.mjs'
import { repositoriesProbe } from '../server/lib/health.mjs'
import { whyNoGit } from '../server/lib/repositories.mjs'
import { acceptRepository, repositoryPage, waitingRepositories } from '../server/lib/repository-yes.mjs'
import { gitSpawnSync } from '../server/lib/safe-git.mjs'
import { projectPage } from '../server/lib/work.mjs'
import { phoneHandler } from '../server/phone.mjs'
import { repositoriesHtml, repositoryScreen } from '../src/ui/studio-shape.js'
import { git, jobIn, plant, ran, repository, runMade, scratch, yard } from './fixtures/run-made.mjs'

const TOKEN = 'k'.repeat(40)
const place = (y) => `/projects/${y.project.id}/workspaces/${y.project.workspaces[0].id}/repository`
const waits = async (t, options) => { const y = await runMade(t, options); y.project = (await y.call('GET', `/projects/${y.project.id}`)).body; return y }
const nobody = { programs: () => [] }

test('the owner sees every program the repository names, and looking starts none of them', async (t) => {
  const y = await waits(t)
  fs.mkdirSync(path.join(y.dir, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(y.dir, '.git', 'hooks', 'post-merge'), `#!/bin/sh\necho hook >> '${y.mark}'\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(y.dir, '.git', 'more'), '[core]\n\tsshCommand = included-program\n')
  git(y.dir, 'config', 'include.path', 'more')
  git(y.dir, 'config', 'core.fsmonitor', 'watch-program')
  git(y.dir, 'config', 'http.https://example.invalid/.extraheader', 'Authorization: basic c2VjcmV0')
  git(y.dir, 'config', 'made.up', 'unknown')
  ran(y.mark)
  const { status, body } = await y.call('GET', place(y))
  assert.equal(status, 200)
  assert.equal(body.state, 'waiting')
  assert.equal(body.git, path.join(y.dir, '.git'))
  assert.equal(body.above, false)
  const names = body.programs.map((p) => p.name)
  for (const name of ['filter.planted.clean', 'filter.planted.smudge', 'merge.planted.driver', 'remote.origin.url', 'core.fsmonitor', 'core.sshcommand', 'include.path']) assert.ok(names.includes(name), name)
  assert.match(body.programs.find((p) => p.name === 'filter.planted.clean').value, /echo filter/)
  assert.deepEqual(body.hooks.map((h) => h.name), ['post-merge'])
  assert.ok(body.others.some((o) => o.name === 'made.up' && o.value === 'unknown'), 'a setting nobody has thought of is shown too')
  assert.equal(JSON.stringify(body).includes('c2VjcmV0'), false, 'a sign-in in the settings is not')
  assert.deepEqual(ran(y.mark), [])
})

test('the yes is the owner\'s: git works after it and the next job gets a folder of its own; before it neither', async (t) => {
  const y = await waits(t)
  const before = await workspaceFor(y.store, await jobIn(y, 'Before'))
  assert.equal(before.mode, 'shared_workspace')
  const page = (await y.call('GET', place(y))).body
  assert.equal((await y.call('POST', place(y), { seen: page.seen })).status, 400, 'nothing is taken for a yes that is not one')
  assert.match(whyNoGit(y.dir), /runs no git in/)
  const yes = await y.call('POST', place(y), { accept: true, seen: page.seen })
  assert.equal(yes.status, 200, JSON.stringify(yes.body))
  assert.equal(whyNoGit(y.dir), '')
  assert.equal(gitSpawnSync(['-C', y.dir, 'rev-parse', 'main'], { encoding: 'utf8' }).stdout.trim(), git(y.dir, 'rev-parse', 'main'))
  const after = await workspaceFor(y.store, await jobIn(y, 'After'))
  assert.equal(after.mode, 'isolated_workspace')
  assert.equal(git(after.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), after.branchName)
  assert.deepEqual((await y.call('GET', `/companies/${y.company}/waiting-repositories`)).body, [])
  assert.equal((await y.call('POST', place(y), { accept: true, seen: page.seen })).status, 409, 'once')
  assert.ok(y.store.row("SELECT 1 AS yes FROM activity WHERE action = 'project.repository_accepted'"), 'and it is in the record of what was done')
})

test('what was accepted is that repository: one put in its place waits again', async (t) => {
  const y = await waits(t)
  const { seen } = (await y.call('GET', place(y))).body
  assert.equal((await y.call('POST', place(y), { accept: true, seen })).status, 200)
  fs.writeFileSync(path.join(y.dir, 'moved'), '')
  fs.renameSync(path.join(y.dir, '.git'), path.join(y.dir, 'real.git'))
  fs.writeFileSync(path.join(y.dir, '.git'), `gitdir: ${path.join(y.dir, 'real.git')}\n`)
  assert.match(whyNoGit(y.dir), /is not the one Botyard has written down/)
})

test('no bot, no script and no call without a key accepts a repository, or is shown it', async (t) => {
  const home = scratch(t)
  const engine = await startEngine({ dataDir: home, port: 0, runs: false, tracks: false, keyMode: 'enforce', log: () => {} })
  t.after(() => engine.stop())
  const keys = path.join(home, 'keys')
  const owner = ownerKeyHeaders(keys)
  const ask = async (method, url, body, headers) => {
    const res = await fetch(`${engine.apiUrl}/api${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json() }
  }
  const company = (await ask('GET', '/companies', null, owner)).body[0].id
  const dir = scratch(t)
  const project = (await ask('POST', `/companies/${company}/projects`, { name: 'Lighthouse', workspace: { cwd: dir } }, owner)).body
  plant(dir, path.join(scratch(t), 'mark'))
  const where = `/projects/${project.id}/workspaces/${project.workspaces[0].id}/repository`
  const { seen } = (await ask('GET', where, null, owner)).body
  assert.ok(seen)
  // A bot that leads and may shape projects is still a bot.
  const bot = (await ask('POST', `/companies/${company}/agents`, { name: 'Lead', role: 'ceo', adapterType: 'claude_local', permissions: { mayShapeProjects: true } }, owner)).body
  engine.store.put('runs', { id: 'run-1', companyId: company, agentId: bot.id, status: 'running', createdAt: new Date().toISOString() })
  const others = {
    bot: { authorization: `Bearer ${issueToken(engine.store, 'run-1', bot.id)}` },
    script: { 'x-botyard-key': fs.readFileSync(path.join(keys, SCRIPTS_KEY_FILE), 'utf8').trim(), 'x-botyard-script': 'tidy' },
    nobody: {},
  }
  for (const [who, headers] of Object.entries(others)) {
    const yes = await ask('POST', where, { accept: true, seen }, headers)
    assert.ok([401, 403].includes(yes.status), `${who}: ${yes.status}`)
    const look = await ask('GET', where, null, headers)
    assert.ok([401, 403].includes(look.status), `${who} looks: ${look.status}`)
    // Taking the folder off and putting it back does not make it theirs either.
    await ask('DELETE', `/projects/${project.id}/workspaces/${project.workspaces[0].id}`, null, headers)
    await ask('POST', `/projects/${project.id}/workspaces`, { cwd: dir, isPrimary: true, started: true }, headers)
    assert.match(whyNoGit(dir), /runs no git in/, who)
  }
  // A call with no key in the mode that still lets it through as the owner is not the owner in person.
  await engine.stop()
  const loose = await startEngine({ dataDir: home, port: 0, runs: false, tracks: false, keyMode: 'log', log: () => {} })
  t.after(() => loose.stop())
  const list = (await (await fetch(`${loose.apiUrl}/api/projects/${project.id}`)).json()).workspaces
  const got = await fetch(`${loose.apiUrl}/api/projects/${project.id}/workspaces/${list[0].id}/repository`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accept: true, seen }) })
  assert.equal(got.status, 403)
  assert.match(whyNoGit(dir), /runs no git in/)
})

test('not while a run works there, is being started there, or left a program working there', async (t) => {
  const y = await waits(t)
  const { seen } = (await y.call('GET', place(y))).body
  const refused = async (why) => {
    const got = await y.call('POST', place(y), { accept: true, seen })
    assert.equal(got.status, 409)
    assert.match(got.body.error, why)
    assert.match((await y.call('GET', place(y))).body.works, /a run|a program/)
  }
  const job = await jobIn(y)
  const run = { id: randomUUID(), companyId: y.company, issueId: job.id, status: 'running', contextSnapshot: { cwd: path.join(y.dir) }, createdAt: new Date().toISOString() }
  y.store.put('runs', run)
  await refused(new RegExp(`Not while a run on ${job.identifier} is in that folder`))
  y.store.put('runs', { ...run, status: 'succeeded' })
  const leave = enter(y.dir)
  await refused(/a run that is starting/)
  leave()
  assert.equal(whoWorks(y.store, y.dir, { programs: () => [y.dir] }), 'a program a run left working')
  if (process.platform === 'linux') {
    const left = spawn('sleep', ['60'], { cwd: y.dir, env: { ...process.env, BOTYARD_RUN_ID: 'run-9' }, stdio: 'ignore' })
    await new Promise((resolve) => left.once('spawn', resolve))
    await refused(/a program a run left working/)
    left.kill('SIGKILL')
    await new Promise((resolve) => left.once('exit', resolve))
  }
  assert.equal(whoWorks(y.store, y.dir, nobody), '')
  assert.equal((await y.call('POST', place(y), { accept: true, seen })).status, 200)
})

test('the yes is to what was shown: a setting or a hook changed since is looked at again, a damaged repository is not accepted', async (t) => {
  const y = await waits(t)
  const first = (await y.call('GET', place(y))).body.seen
  git(y.dir, 'config', 'core.fsmonitor', 'another-program')
  const late = await y.call('POST', place(y), { accept: true, seen: first })
  assert.equal(late.status, 409)
  assert.match(late.body.error, /changed since you looked/)
  const second = (await y.call('GET', place(y))).body.seen
  fs.mkdirSync(path.join(y.dir, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(y.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\n')
  assert.equal((await y.call('POST', place(y), { accept: true, seen: second })).status, 409)
  assert.equal((await y.call('POST', place(y), { accept: true })).status, 409)
  const { seen } = (await y.call('GET', place(y))).body
  fs.rmSync(path.join(y.dir, '.git', 'HEAD'))
  const broken = (await y.call('GET', place(y))).body
  assert.equal(broken.state, 'damaged')
  assert.equal((await y.call('POST', place(y), { accept: true, seen })).status, 409)
  assert.match(whyNoGit(y.dir), /runs no git in/)
})

test('a settings file git cannot read, or one that is too big, keeps the yes back', async (t) => {
  const y = await waits(t)
  fs.appendFileSync(path.join(y.dir, '.git', 'config'), '[include]\n\tpath = big\n')
  fs.writeFileSync(path.join(y.dir, '.git', 'big'), `# ${'x'.repeat(300 * 1024)}\n`)
  const page = (await y.call('GET', place(y))).body
  assert.deepEqual(page.unread, [path.join(y.dir, '.git', 'big')])
  assert.equal((await y.call('POST', place(y), { accept: true, seen: page.seen })).status, 409)
  assert.deepEqual(lookAt(path.join(repository(path.join(scratch(t), 'own')), '.git')).programs, [], 'an ordinary repository names none')
})

/** The map's and the phone's side, over the engine of this yard. */
const over = (y) => ({ fetcher: async (url, init = {}) => {
  const at = new URL(url)
  const got = await y.call(init.method || 'GET', at.pathname.replace('/api', '') + at.search, init.body ? JSON.parse(init.body) : {})
  return new Response(got.text ?? JSON.stringify(got.body), { status: got.status })
} })

test('the owner is told where it waits: the project\'s page, "Needs you" and the Health page, in the same words', async (t) => {
  const y = await waits(t)
  const options = over(y)
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  const [row, ...rest] = await waitingRepositories(options)
  assert.equal(rest.length, 0, 'an ordinary repository is not named')
  assert.equal(row.project, 'Lighthouse')
  assert.match(row.words, /Making job folders, landing, fetch and push wait until you accept it on the project's page, on the PC or the phone\. Jobs go on in the folder itself\./)
  const page = await projectPage(y.project.id, options)
  assert.deepEqual(page.repositories, [{ folderId: row.folderId, state: 'waiting', words: row.words }])
  const need = (await studioSummary(options)).needsYou.find((n) => n.repository)
  assert.deepEqual({ kind: need.kind, title: need.title, repository: need.repository }, { kind: 'review', title: 'Lighthouse: a repository waits for your yes', repository: { projectId: y.project.id, folderId: row.folderId } })
  const health = await repositoriesProbe({ list: () => waitingRepositories(options) }).run()
  assert.equal(health.state, 'needs_setup')
  assert.match(health.detail, /runs no git in 1 project folder\. /)
  const seen = await repositoryPage(y.project.id, row.folderId, options)
  await acceptRepository(y.project.id, row.folderId, seen.seen, options)
  assert.equal((await repositoriesProbe({ list: () => waitingRepositories(options) }).run()).state, 'ready')
  assert.equal((await studioSummary(options)).needsYou.some((n) => n.repository), false)
})

const serve = async (t, y) => {
  const home = scratch(t)
  const handler = phoneHandler({
    token: TOKEN, engine: over(y), sessions: async () => [], devices: path.join(home, 'devices.json'), guard: home, firstRunFile: path.join(home, 'first-run.json'),
    away: path.join(home, 'away.json'), edge: path.join(home, 'edge.json'), crew: path.join(home, 'crew'), previews: path.join(home, 'previews'), plans: async () => ({}), timers: async () => [],
  })
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() }))
  return `http://127.0.0.1:${server.address().port}`
}

test('on the phone: the same page and the same yes, behind the phone\'s key, and refused to a bot\'s run that holds it', async (t) => {
  const y = await waits(t)
  const base = await serve(t, y)
  const where = `${base}/v1/projects/${y.project.id}/repositories/${y.project.workspaces[0].id}`
  const call = async (method, body, token = TOKEN) => {
    const res = await fetch(where, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json() }
  }
  const saved = process.env.BOTYARD_REFUSE_BOTS
  t.after(() => { if (saved === undefined) delete process.env.BOTYARD_REFUSE_BOTS; else process.env.BOTYARD_REFUSE_BOTS = saved })
  if (process.platform === 'linux') {
    delete process.env.BOTYARD_REFUSE_BOTS
    const seen = (await repositoryPage(y.project.id, y.project.workspaces[0].id, over(y))).seen
    const ask = 'fetch(process.argv[1], { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.argv[2] }, body: JSON.stringify({ accept: true, seen: process.argv[3] }) }).then((r) => process.stdout.write(String(r.status)))'
    const child = spawn(process.execPath, ['-e', ask, where, TOKEN, seen], { env: { ...process.env, BOTYARD_RUN_ID: 'run-9' }, stdio: ['ignore', 'pipe', 'inherit'] })
    let got = ''
    child.stdout.on('data', (piece) => { got += piece })
    await new Promise((resolve) => child.once('close', resolve))
    assert.equal(got, '403')
  }
  process.env.BOTYARD_REFUSE_BOTS = 'off'
  assert.equal((await call('GET', null, '')).status, 401)
  assert.equal((await call('POST', { accept: true }, '')).status, 401)
  const page = await call('GET')
  assert.equal(page.status, 200)
  assert.ok(page.body.programs.some((p) => p.name === 'filter.planted.clean'))
  assert.equal((await call('POST', { seen: page.body.seen })).status, 400)
  assert.match(whyNoGit(y.dir), /runs no git in/)
  assert.equal((await call('POST', { accept: true, seen: page.body.seen })).status, 200)
  assert.equal(whyNoGit(y.dir), '')
})

test('the page shows what a run wrote as text, never as part of the page, and holds the button back while a run works', () => {
  const nasty = '<img src=x onerror=alert(1)>'
  const r = { state: 'waiting', folder: '~/lamp', git: `~/lamp/${nasty}`, words: 'Botyard runs no git yet.', origin: nasty, above: true, works: '', unread: [], more: 2, seen: 's',
    programs: [{ name: nasty, value: nasty, file: '~/lamp/.git/config', when: 'on fetch and push' }], others: [{ name: 'made.up', value: nasty, file: nasty }], hooks: [{ name: nasty, file: nasty }] }
  const html = repositoryScreen(r)
  assert.equal(html.includes('<img'), false)
  assert.match(html, /What git would start here/)
  assert.match(html, /in a folder above the project's/)
  assert.match(html, /2 more are not shown/)
  assert.doesNotMatch(html, /data-act="repository-accept" disabled/)
  assert.match(repositoryScreen({ ...r, works: 'a run on LH-12' }), /data-act="repository-accept" disabled/)
  assert.match(repositoryScreen({ ...r, unread: ['~/lamp/.git/big'] }), /data-act="repository-accept" disabled/)
  assert.match(repositoriesHtml({ id: 'p', name: 'Lighthouse', repositories: [{ folderId: 'f', state: 'waiting', words: nasty }] }), /data-act="repository" data-pid="p" data-folder="f"/)
  assert.doesNotMatch(repositoriesHtml({ id: 'p', name: 'Lighthouse', repositories: [{ folderId: 'f', state: 'gone', words: 'x' }] }), /data-act/)
})

test('work goes on meanwhile: a landing waits as long as it takes, and the bot is told why it has no branch', async (t) => {
  const row = { attempt: 40, snapshot: { verdict: 'fail', findings: 'Botyard runs no git in ~/lamp yet.', wait: waitOf({ why: 'repository' }) } }
  assert.equal(row.snapshot.wait.why, 'repository')
  assert.equal(stepWait(row, 0).again.waitSec, 1800)
  assert.ok(stepWait({ ...row, snapshot: { ...row.snapshot, wait: waitOf({ why: 'folder' }) } }, 0).refused, 'another reason still goes to a ruling')
  const y = await waits(t)
  const prompt = wakePrompt({ agent: { name: 'Builder' }, job: { identifier: 'LH-12', title: 'Fix the lamp', status: 'todo' }, noGit: whyNoGit(y.dir) })
  assert.match(prompt, /- repository: Botyard runs no git in .*So you work in the project's folder itself, with no branch of your own\./)
  assert.doesNotMatch(wakePrompt({ agent: { name: 'Builder' }, job: { identifier: 'LH-12', title: 'Fix the lamp', status: 'todo' } }), /- repository:/)
})
