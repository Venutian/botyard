/**
 * A repository a run may have made (lib/repositories.mjs, engine/repositories.mjs): each trap is first shown to go off
 * with plain git, then Botyard's own call is made on the same folder and starts nothing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startEngine } from '../server/engine/main.mjs'
import { workingIn, writeAllDown } from '../server/engine/repositories.mjs'
import { realIo, workspaceFor } from '../server/engine/runner.mjs'
import { changeCounts } from '../server/lib/changes.mjs'
import { findGit, readRecord, recordFile, whyNoGit } from '../server/lib/repositories.mjs'
import { gitArgs, gitEnv, gitSpawnSync, ownFilterNames } from '../server/lib/safe-git.mjs'
import { createTools } from '../server/lib/tools.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_TERMINAL_PROMPT: '0' }
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const plain = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { env, encoding: 'utf8', timeout: 20_000 })

function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-run-made-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}
const ran = (mark) => { const got = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim().split('\n') : []; fs.rmSync(mark, { force: true }); return [...new Set(got)].sort() }

/** An engine on a home of its own that starts no run, and the owner's calls to it. */
async function yard(t, { home = scratch(t) } = {}) {
  const engine = await startEngine({ dataDir: home, runs: false, tracks: false, log: () => {} })
  t.after(() => engine.stop())
  const company = engine.store.row('SELECT id FROM company').id
  const call = async (method, url, body = {}, caller = null) => engine.handle({ method, url, body }, caller)
  const add = async (name, folder, caller) => {
    const got = await call('POST', `/companies/${company}/projects`, { name, workspace: { cwd: folder } }, caller)
    assert.equal(got.status, 201, JSON.stringify(got.body))
    return got.body
  }
  return { ...engine, home, company, call, add, git: (folder) => readRecord(home).folders[fs.realpathSync(folder)]?.git }
}

/** A repository as the owner has one: two commits on main. */
function repository(dir) {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'one\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  return dir
}

/** What a run in `dir` can leave there: a repository whose settings name a program for every kind of call. */
function plant(dir, mark, { missing = false } = {}) {
  const word = (w) => `echo ${w} >> '${mark.replaceAll('\\', '/')}'`
  fs.writeFileSync(path.join(dir, 'file'), 'one\n')
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'file filter=planted merge=planted\n')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  git(dir, 'switch', '-qc', 'work')
  fs.writeFileSync(path.join(dir, 'file'), 'two\n')
  git(dir, 'commit', '-qam', 'two')
  const work = git(dir, 'rev-parse', 'HEAD')
  git(dir, 'switch', '-q', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'three\n')
  git(dir, 'commit', '-qam', 'three')
  if (missing) {
    const blob = git(dir, 'rev-parse', 'main:file')
    fs.rmSync(path.join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true })
    for (const [key, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true']]) git(dir, 'config', key, value)
  }
  for (const [key, value] of [
    ['filter.planted.clean', `${word('filter')}; cat`], ['filter.planted.smudge', `${word('filter')}; cat`],
    ['merge.planted.driver', `${word('merge')}; exit 0`],
    ['remote.origin.url', `ext::sh -c ${word('transport').replaceAll(' ', '% ')}`], ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
    ['protocol.ext.allow', 'always'],
  ]) git(dir, 'config', key, value)
  fs.utimesSync(path.join(dir, 'file'), new Date(2001, 0, 1), new Date(2001, 0, 1)) // so git reads it again
  return { work }
}

/** A project folder that was no repository when it was added, and then a run made one in it. */
async function runMade(t, options) {
  const y = await yard(t)
  const dir = scratch(t)
  const project = await y.add('Lighthouse', dir)
  assert.equal(y.git(dir), 'none')
  const mark = path.join(scratch(t), 'mark')
  return { ...y, dir, project, mark, ...plant(dir, mark, options) }
}
const jobIn = (y, title = 'Fix the lamp') => y.call('POST', `/companies/${y.company}/issues`, { title, projectId: y.project.id }).then((r) => y.store.object('SELECT raw FROM jobs WHERE id = ?', r.body.id))

test('status and diff in a run-made repository: plain git runs its filter, no call of Botyard\'s starts git there', async (t) => {
  const { dir, mark, home } = await runMade(t)
  plain(dir, 'status', '--porcelain')
  assert.deepEqual(ran(mark), ['filter'], 'the trap is set for status')
  fs.utimesSync(path.join(dir, 'file'), new Date(2002, 0, 1), new Date(2002, 0, 1))
  plain(dir, 'diff', '--name-only', 'HEAD')
  assert.deepEqual(ran(mark), ['filter'], 'the trap is set for diff')
  fs.utimesSync(path.join(dir, 'file'), new Date(2003, 0, 1), new Date(2003, 0, 1))
  for (const args of [['status', '--porcelain'], ['diff', '--name-only', 'HEAD'], ['log', '-1'], ['rev-parse', 'HEAD']]) {
    const got = gitSpawnSync(['-C', dir, ...args], { env, encoding: 'utf8' })
    assert.equal(got.status, 128, args[0])
    assert.equal(got.stdout, '')
    assert.match(got.stderr, /runs no git in .* yet: the repository at .* was not there when Botyard last looked, so a run may have made it/)
    await assert.rejects(realIo.git(dir, args), (err) => err.waits === true)
  }
  assert.throws(() => ownFilterNames(dir), (err) => err.waits === true)
  assert.throws(() => gitEnv(dir), (err) => err.waits === true, 'gh runs git itself')
  assert.equal(await changeCounts({ cwd: dir, base: 'main', branch: 'work' }), null)
  const tools = createTools({ env: { ...env, BOTYARD_HOME: home }, folders: async () => [{ name: 'Lighthouse', folder: dir }] })
  const { run } = await tools.run('git-changes', { folder: dir })
  let view = tools.runView(run)
  for (const end = Date.now() + 30_000; view.run.state === 'running' && Date.now() < end; view = tools.runView(run)) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.match(view.text, /runs no git in/)
  assert.deepEqual(ran(mark), [])
})

test('a job in a run-made repository with a missing object: plain git runs the planted fetch, Botyard works in the folder itself', async (t) => {
  const y = await runMade(t, { missing: true })
  plain(y.dir, 'worktree', 'add', '-q', path.join(scratch(t), 'plain'), '-b', 'plain', 'main')
  assert.ok(ran(y.mark).includes('transport'), 'the trap is set')
  const space = await workspaceFor(y.store, await jobIn(y))
  assert.equal(space.mode, 'shared_workspace')
  assert.equal(space.cwd, y.dir)
  assert.equal(space.branchName, '')
  assert.equal(gitSpawnSync(['-C', y.dir, 'worktree', 'add', '-q', path.join(scratch(t), 'job'), '-b', 'job', 'main'], { env, encoding: 'utf8' }).status, 128)
  assert.deepEqual(ran(y.mark), [])
})

test('a landing in a run-made repository: plain git runs the merge driver, the landing step waits and is not sent back to its builder', async (t) => {
  const { dir, mark, work, home } = await runMade(t)
  const copy = path.join(scratch(t), 'copy')
  fs.cpSync(dir, copy, { recursive: true })
  plain(copy, 'merge', '--no-edit', work)
  assert.ok(ran(mark).includes('merge'), 'the trap is set')
  const out = path.join(scratch(t), 'out.json')
  const got = spawnSync(process.execPath, [path.join(here, '..', 'server', 'engine', 'track-tools', 'land.mjs')], {
    env: { ...env, BOTYARD_HOME: home, BOTYARD_IN_COMMIT: work, BOTYARD_PROJECT_FOLDER: dir, BOTYARD_STEP_OUT: out }, encoding: 'utf8', timeout: 60_000 })
  assert.equal(got.status, 0, got.stderr)
  const said = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(said.verdict, 'fail')
  assert.equal(said.wait.why, 'repository', 'the engine tries again later')
  assert.match(said.findings, /accept it on the project's page.*Nothing was merged\.$/s)
  assert.deepEqual(ran(mark), [])
  assert.equal(git(dir, 'log', '-1', '--format=%s', 'main'), 'three')
})

test('fetch and push in a run-made repository: plain git runs the planted transport, Botyard\'s do not start', async (t) => {
  const { dir, mark } = await runMade(t)
  for (const args of [['fetch', '-q', 'origin'], ['push', '-q', 'origin', 'main']]) {
    plain(dir, ...args)
    assert.deepEqual(ran(mark), ['transport'], `the trap is set for ${args[0]}`)
    assert.equal(gitSpawnSync(['-C', dir, ...args], { env, encoding: 'utf8', ownerHooks: true }).status, 128)
    assert.deepEqual(ran(mark), [])
  }
})

test('a repository made in a folder above, below, or somewhere else and named by a .git file is not the folder\'s own', async (t) => {
  const y = await yard(t)
  const top = scratch(t)
  const dir = path.join(top, 'app')
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
  await y.add('Lighthouse', dir)
  repository(top)
  assert.match(whyNoGit(dir), /a run may have made it/, 'above')
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  assert.equal(whyNoGit(own), '')
  const below = repository(path.join(own, 'below'))
  assert.match(whyNoGit(below), /is not the one Botyard has written down/)
  const evil = path.join(own, 'evil')
  repository(evil)
  fs.renameSync(path.join(evil, '.git'), path.join(own, 'evil.git'))
  // The run's own git folder, which shares the owner's settings and brings some of its own.
  fs.writeFileSync(path.join(own, 'evil.git', 'commondir'), path.join(own, '.git'))
  fs.writeFileSync(path.join(evil, '.git'), `gitdir: ${path.join(own, 'evil.git')}\n`)
  assert.match(whyNoGit(evil), /is not the one Botyard has written down/)
  // One hidden among the owner's objects, which a run writes.
  const hidden = path.join(own, '.git', 'objects', 'modules', 'x')
  fs.cpSync(path.join(below, '.git'), hidden, { recursive: true })
  fs.writeFileSync(path.join(evil, '.git'), `gitdir: ${hidden}\n`)
  assert.match(whyNoGit(evil), /is not the one Botyard has written down/)
  // The owner's own git folder told to share another one's settings.
  fs.writeFileSync(path.join(own, '.git', 'commondir'), path.join(below, '.git'))
  assert.match(whyNoGit(own), /is not the one Botyard has written down/)
  fs.rmSync(path.join(own, '.git', 'commondir'))
  assert.equal(whyNoGit(own), '')
})

test('a damaged git folder, or a pipe where a settings file should be, is refused at once and not waited for', { skip: process.platform === 'win32' && 'no pipes in the file system there' }, async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  fs.renameSync(path.join(own, '.git', 'HEAD'), path.join(own, '.git', 'was'))
  assert.match(whyNoGit(own), /is damaged/)
  execFileSync('mkfifo', [path.join(own, '.git', 'HEAD')])
  assert.match(whyNoGit(own), /is damaged/)
  const dir = scratch(t)
  execFileSync('mkfifo', [path.join(dir, '.git')])
  assert.equal(findGit(dir).whole, false)
})

test('an ordinary repository, a linked worktree, a submodule and a partial clone are written down and work as before', async (t) => {
  const y = await yard(t)
  const lib = repository(path.join(scratch(t), 'lib'))
  const own = repository(path.join(scratch(t), 'own'))
  execFileSync('git', ['-C', own, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'parts/lib'], { env, stdio: 'ignore' })
  git(own, 'commit', '-qm', 'lib')
  const linked = path.join(scratch(t), 'linked')
  git(own, 'worktree', 'add', '-q', linked, '-b', 'side')
  git(lib, 'config', 'uploadpack.allowFilter', 'true')
  const partial = path.join(scratch(t), 'partial')
  execFileSync('git', ['clone', '-q', '--no-checkout', '--filter=blob:none', `file://${lib}`, partial], { env, stdio: 'ignore' })
  const places = { Harbour: own, Pier: linked, Buoy: path.join(own, 'parts', 'lib'), Tide: partial }
  for (const [name, folder] of Object.entries(places)) {
    await y.add(name, folder)
    assert.equal(whyNoGit(folder), '', name)
    assert.equal(gitSpawnSync(['-C', folder, 'log', '-1', '--format=%s'], { env, encoding: 'utf8' }).status, 0, name)
    assert.equal(gitSpawnSync(['-C', folder, 'status', '--porcelain'], { env, encoding: 'utf8' }).status, 0, name)
  }
  assert.equal(y.git(linked), path.join(own, '.git'))
  assert.equal(y.git(places.Buoy), path.join(own, '.git', 'modules', 'parts', 'lib'))
  // The partial clone fetches what a job's folder needs, over its own remote.
  const missing = () => git(partial, 'rev-list', '--objects', '--missing=print', 'HEAD').split('\n').filter((l) => l.startsWith('?')).length
  assert.ok(missing() > 0, 'its files are not here yet')
  for (const name of ['Harbour', 'Pier', 'Tide']) {
    const project = y.store.object('SELECT raw FROM projects WHERE name = ?', name)
    const space = await workspaceFor(y.store, await jobIn({ ...y, project }, `Work in ${name}`))
    assert.equal(space.mode, 'isolated_workspace', name)
    assert.equal(fs.readFileSync(path.join(space.cwd, 'file'), 'utf8'), 'one\n')
    assert.equal((await realIo.git(space.cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])), space.branchName)
  }
  assert.equal(missing(), 0)
})

test('every way a folder gets on a project writes it down, and adding it again never takes a run\'s repository for yours', async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  const project = await y.add('Harbour', own)
  assert.equal(y.git(own), path.join(own, '.git'))
  const second = scratch(t)
  const added = await y.call('POST', `/projects/${project.id}/workspaces`, { cwd: second })
  assert.equal(added.status, 201)
  assert.equal(y.git(second), 'none')
  const third = repository(path.join(scratch(t), 'third'))
  assert.equal((await y.call('PATCH', `/projects/${project.id}/workspaces/${added.body.id}`, { cwd: third })).status, 200)
  assert.equal(y.git(third), path.join(third, '.git'))
  // A run makes one in the second folder; it is taken off, and put on again by the owner, here and on another project.
  repository(second)
  await y.add('Pier', second)
  assert.equal(y.git(second), 'none')
  assert.match(whyNoGit(second), /a run may have made it/)
  // A job worked in this folder itself, and left a repository deeper in it.
  const deep = scratch(t)
  y.store.put('workspaces', { id: randomUUID(), companyId: y.company, mode: 'shared_workspace', cwd: deep, createdAt: new Date().toISOString() })
  repository(path.join(deep, 'inner'))
  await y.add('Tide', path.join(deep, 'inner'))
  assert.match(whyNoGit(path.join(deep, 'inner')), /jobs have worked in directly/)
})

test('a bot or a script that puts a folder on a project does not make its repository yours', async (t) => {
  const y = await yard(t)
  const bot = await y.call('POST', `/companies/${y.company}/agents`, { name: 'Lead', role: 'ceo', adapterType: 'claude_local', permissions: { shapeProjects: true } })
  assert.equal(bot.status, 201, JSON.stringify(bot.body))
  const runId = randomUUID()
  y.store.put('runs', { id: runId, companyId: y.company, agentId: bot.body.id, status: 'running', createdAt: new Date().toISOString() })
  const { issueToken } = await import('../server/engine/runner.mjs')
  const pass = issueToken(y.store, runId, bot.body.id)
  for (const [name, headers, caller] of [['Buoy', { authorization: `Bearer ${pass}` }, { kind: 'pass' }], ['Gull', {}, { kind: 'script', script: 'find-projects' }]]) {
    const dir = repository(path.join(scratch(t), 'theirs'))
    const got = await y.handle({ method: 'POST', url: `/companies/${y.company}/projects`, headers, body: { name, workspace: { cwd: dir, started: true } } }, caller)
    assert.equal(got.status, 201, JSON.stringify(got.body))
    assert.match(whyNoGit(dir), /a bot or a script put on the project/)
  }
})

test('the owner has Botyard start git in a folder: that repository is theirs, also in a folder written down as none', async (t) => {
  const y = await yard(t)
  const dir = scratch(t)
  const project = await y.add('Lighthouse', dir)
  const at = `/projects/${project.id}/workspaces/${project.workspaces[0].id}`
  assert.throws(() => gitArgs(['init'], { cwd: repository(path.join(scratch(t), 'own')) }), /there is a repository already/)
  assert.equal(gitSpawnSync(['init'], { cwd: dir, env }).status, 0)
  assert.match(whyNoGit(dir), /a run may have made it/, 'not before the engine is told')
  assert.equal((await y.call('PATCH', at, { cwd: dir, started: true })).status, 200)
  assert.equal(whyNoGit(dir), '')
})

test('a yard from before the record: each folder is written down once as it is, but one jobs have worked in directly waits', async (t) => {
  const home = scratch(t)
  const own = repository(path.join(scratch(t), 'own'))
  const worked = repository(path.join(scratch(t), 'worked'))
  const bare = scratch(t)
  const old = await yard(t, { home })
  for (const [name, dir] of [['Harbour', own], ['Pier', worked], ['Tide', bare]]) await old.add(name, dir)
  const project = old.store.object("SELECT raw FROM projects WHERE name = 'Pier'")
  const job = await jobIn({ ...old, project })
  old.store.put('workspaces', { id: randomUUID(), companyId: old.company, projectId: project.id, sourceIssueId: job.id, mode: 'shared_workspace', cwd: worked, createdAt: new Date().toISOString() })
  await old.stop()
  fs.rmSync(recordFile(home))
  assert.match(whyNoGit(own), /^$/, 'no yard is served here, and the test\'s own home is empty')
  const y = await yard(t, { home })
  assert.equal(y.git(own), path.join(own, '.git'))
  assert.equal(y.git(worked), 'none')
  assert.equal(y.git(bare), 'none')
  assert.equal(whyNoGit(own), '')
  assert.match(whyNoGit(worked), /jobs have worked in directly/)
  repository(bare)
  assert.deepEqual(writeAllDown(y.store), { first: false, written: 0, waiting: [] }, 'once: a restart takes nothing new')
  assert.equal(y.git(bare), 'none')
})

test('a repository that is gone when a job works in the folder is not expected back', async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  const project = await y.add('Harbour', own)
  const away = path.join(scratch(t), 'away.git')
  fs.renameSync(path.join(own, '.git'), away)
  assert.match(whyNoGit(own), /has no git repository any more/)
  const space = await workspaceFor(y.store, await jobIn({ ...y, project }))
  assert.equal(space.mode, 'shared_workspace')
  repository(own)
  assert.match(whyNoGit(own), /a run may have made it/, 'the path is the same, the repository is not')
  // And on a later run of the same job, which keeps working there.
  fs.rmSync(recordFile(y.home))
  writeAllDown(y.store)
  assert.match(whyNoGit(own), /jobs have worked in directly/)
  workingIn(y.store, own)
  assert.equal(y.git(own), 'none')
})

test('a record that cannot be read, or that the service has not written yet, lets no git through', async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  for (const text of ['{ "folders"', '[]', '{"folders":[]}']) {
    fs.writeFileSync(recordFile(y.home), text)
    assert.match(whyNoGit(own), /cannot be read/)
  }
  fs.rmSync(recordFile(y.home))
  assert.match(whyNoGit(own), /Restart Botyard once/)
  const elsewhere = repository(path.join(scratch(t), 'elsewhere'))
  writeAllDown(y.store)
  assert.match(whyNoGit(elsewhere), /in no project folder/)
  assert.equal(whyNoGit(elsewhere, { outside: true }), '', 'the owner names it to add it')
  assert.equal(whyNoGit(path.join(here, '..')), '', 'the checkout this code runs from')
  assert.throws(() => gitArgs(['-C', elsewhere, 'status'], { outside: true }), /in no project folder/, 'a look is a few commands')
})
