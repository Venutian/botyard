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
import { fileURLToPath, pathToFileURL } from 'node:url'
import { workingIn, writeAllDown } from '../server/engine/repositories.mjs'
import { realIo, workspaceFor } from '../server/engine/runner.mjs'
import { changeCounts } from '../server/lib/changes.mjs'
import { findGit, recordFile, whyNoGit } from '../server/lib/repositories.mjs'
import { gitArgs, gitEnv, gitSpawnSync, ownFilterNames } from '../server/lib/safe-git.mjs'
import { addProject } from '../server/lib/shape.mjs'
import { createTools } from '../server/lib/tools.mjs'
import { env, git, jobIn, plain, plant, ran, repository, runMade, scratch, yard } from './fixtures/run-made.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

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
  assert.match(whyNoGit(below), /is not the one of the project folder it is in .* add .*below as a project of its own/)
  const evil = path.join(own, 'evil')
  repository(evil)
  fs.renameSync(path.join(evil, '.git'), path.join(own, 'evil.git'))
  // The run's own git folder, which shares the owner's settings and brings some of its own.
  fs.writeFileSync(path.join(own, 'evil.git', 'commondir'), path.join(own, '.git'))
  fs.writeFileSync(path.join(evil, '.git'), `gitdir: ${path.join(own, 'evil.git')}\n`)
  assert.match(whyNoGit(evil), /is not the one of the project folder it is in/)
  // One hidden among the owner's objects, which a run writes.
  const hidden = path.join(own, '.git', 'objects', 'modules', 'x')
  fs.cpSync(path.join(below, '.git'), hidden, { recursive: true })
  fs.writeFileSync(path.join(evil, '.git'), `gitdir: ${hidden}\n`)
  assert.match(whyNoGit(evil), /is not the one of the project folder it is in/)
  // The owner's own git folder told to share another one's settings.
  fs.writeFileSync(path.join(own, '.git', 'commondir'), path.join(below, '.git'))
  assert.match(whyNoGit(own), /is not the one Botyard has written down/)
  fs.rmSync(path.join(own, '.git', 'commondir'))
  assert.equal(whyNoGit(own), '')
})

test('a job\'s folder whose .git file goes through a link and back up: plain git opens the run\'s own, Botyard sees the same one', { skip: process.platform === 'win32' && 'links need a right of their own there' }, async (t) => {
  const y = await yard(t)
  const top = scratch(t)
  const own = repository(path.join(top, 'own'))
  await y.add('Harbour', own)
  const tree = path.join(top, 'tree')
  git(own, 'worktree', 'add', '-q', tree, '-b', 'LH-12')
  assert.equal(whyNoGit(tree), '')
  // Read as text, tree/link/../../own is the owner's repository; opened, it is one in the job's folder.
  const mark = path.join(scratch(t), 'mark')
  const evil = path.join(tree, 'own')
  fs.mkdirSync(evil)
  plant(evil, mark)
  fs.mkdirSync(path.join(tree, 'x', 'y'), { recursive: true })
  fs.symlinkSync(path.join(tree, 'x', 'y'), path.join(tree, 'link'))
  const inEvil = path.join(evil, '.git', 'worktrees', 'tree')
  fs.mkdirSync(inEvil, { recursive: true })
  for (const [name, text] of [['HEAD', 'ref: refs/heads/main\n'], ['commondir', '../..\n'], ['gitdir', `${path.join(tree, '.git')}\n`]]) fs.writeFileSync(path.join(inEvil, name), text)
  for (const name of ['file', '.gitattributes']) fs.copyFileSync(path.join(evil, name), path.join(tree, name))
  const led = `${tree}/link/../../own/.git/worktrees/tree`
  assert.equal(path.resolve(led), path.join(own, '.git', 'worktrees', 'tree'))
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${led}\n`)
  plain(tree, 'read-tree', 'HEAD')
  plain(tree, 'status', '--porcelain')
  assert.deepEqual(ran(mark), ['filter'], 'the trap is set')
  for (const way of [`gitdir: ${led}\n`, 'gitdir: link/../../own/.git/worktrees/tree\n']) {
    fs.writeFileSync(path.join(tree, '.git'), way)
    assert.equal(findGit(tree).common, path.join(evil, '.git'))
    assert.equal(gitSpawnSync(['-C', tree, 'status', '--porcelain'], { env, encoding: 'utf8' }).status, 128)
    await assert.rejects(realIo.git(tree, ['status', '--porcelain']), (err) => err.waits === true)
  }
  // The same through a link that names such a way itself, and through the file that names the shared folder.
  fs.symlinkSync('link/../../own/.git/worktrees/tree', path.join(tree, 'there'))
  fs.writeFileSync(path.join(tree, '.git'), 'gitdir: there\n')
  assert.equal(findGit(tree).common, path.join(evil, '.git'))
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(own, '.git', 'worktrees', 'tree')}\n`)
  assert.equal(whyNoGit(tree), '')
  fs.writeFileSync(path.join(own, '.git', 'worktrees', 'tree', 'commondir'), `${tree}/link/../../own/.git\n`)
  assert.equal(findGit(tree).common, path.join(evil, '.git'))
  assert.match(whyNoGit(tree), /runs no git in/)
  // A space at the end is part of the name for git.
  fs.writeFileSync(path.join(own, '.git', 'worktrees', 'tree', 'commondir'), '../.. \n')
  assert.match(whyNoGit(tree), /runs no git in/)
  assert.deepEqual(ran(mark), [])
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
  execFileSync('git', ['clone', '-q', '--no-checkout', '--filter=blob:none', pathToFileURL(lib).href, partial], { env, stdio: 'ignore' })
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
  assert.match(whyNoGit(own), /was missing or damaged when a job worked in the folder/, 'the path is the same, the repository may not be')
  // And on a later run of the same job, which keeps working there.
  fs.rmSync(recordFile(y.home))
  writeAllDown(y.store)
  assert.match(whyNoGit(own), /jobs have worked in directly/)
})

test('a repository that is put back before any job works in the folder goes on; put back after one has, it waits', async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  const head = path.join(own, '.git', 'HEAD')
  fs.renameSync(head, `${head}.away`)
  assert.match(whyNoGit(own), /is damaged. Repair it, and git goes on; once a job has worked in the folder meanwhile, it waits for your yes/)
  fs.renameSync(`${head}.away`, head)
  assert.equal(whyNoGit(own), '')
  fs.renameSync(head, `${head}.away`)
  workingIn(y.store, own)
  fs.renameSync(`${head}.away`, head)
  assert.match(whyNoGit(own), /was missing or damaged/)
})

test('a bot whose own folder holds the projects makes none of them wait: not one the owner adds, not one from before the record', async (t) => {
  const home = scratch(t)
  const projects = scratch(t)
  const [lamp, pier, worked] = ['lamp', 'pier', 'worked'].map((name) => repository(path.join(projects, name)))
  const old = await yard(t, { home })
  for (const cwd of [projects, lamp]) {
    const bot = await old.call('POST', `/companies/${old.company}/agents`, { name: cwd === lamp ? 'Checker' : 'Builder', adapterType: 'claude_local', adapterConfig: { cwd } })
    assert.equal(bot.status, 201, JSON.stringify(bot.body))
    old.store.put('runs', { id: randomUUID(), companyId: old.company, agentId: bot.body.id, status: 'succeeded', createdAt: new Date().toISOString() })
  }
  await old.add('Lamp', lamp)
  const project = await old.add('Pier', pier)
  await old.add('Worked', worked)
  for (const dir of [lamp, pier]) assert.equal(whyNoGit(dir), '')
  const space = await workspaceFor(old.store, await jobIn({ ...old, project }))
  assert.equal(space.mode, 'isolated_workspace', 'its first job gets a folder and a branch')
  old.store.put('workspaces', { id: randomUUID(), companyId: old.company, mode: 'shared_workspace', cwd: worked, createdAt: new Date().toISOString() })
  await old.stop()
  fs.rmSync(recordFile(home))
  const y = await yard(t, { home })
  for (const dir of [lamp, pier]) assert.equal(y.git(dir), path.join(dir, '.git'))
  assert.equal(y.git(worked), 'none', 'jobs worked in this one itself')
  // What a run made in a job's own folder is a run's, also when the owner puts it on a project.
  const inside = repository(path.join(space.cwd, 'made'))
  await y.add('Made', inside)
  assert.match(whyNoGit(inside), /accept it on the project's page/)
})

/** The map's calls, over the engine of a yard. */
const over = (y) => ({ fetcher: async (url, init = {}) => {
  const at = new URL(url)
  const got = await y.call(init.method || 'GET', at.pathname.replace('/api', '') + at.search, init.body ? JSON.parse(init.body) : {})
  return new Response(got.text ?? JSON.stringify(got.body), { status: got.status })
} })

test('a repository deeper in a project folder: no git until the owner adds it as a project, and then at once or after the yes there', async (t) => {
  const y = await yard(t)
  const work = path.join(scratch(t), 'workspace')
  const own = repository(path.join(work, 'own'))
  git(own, 'remote', 'add', 'origin', 'https://example.invalid/own')
  const outer = await y.add('Workspace', work)
  const page = async (id) => { const p = (await y.call('GET', `/projects/${id}`)).body; const at = `/projects/${id}/workspaces/${p.workspaces[0].id}/repository`; return { at, ...(await y.call('GET', at)).body } }
  assert.equal((await page(outer.id)).state, 'none', 'no yes for it on that page')
  fs.mkdirSync(path.join(own, 'src'))
  for (const dir of [own, path.join(own, 'src')]) {
    const got = gitSpawnSync(['-C', dir, 'status', '--porcelain'], { env, encoding: 'utf8' })
    assert.equal(got.status, 128)
    assert.ok(got.stderr.endsWith(`add ${own} as a project of its own.`), got.stderr)
    assert.doesNotMatch(got.stderr, /project's page/)
  }
  await assert.rejects(addProject({ name: 'Src', folder: path.join(own, 'src') }, over(y)), (err) => err.status === 409 && err.message.includes(`add ${own} as a project`))
  const added = await addProject({ name: 'Own', folder: own }, over(y))
  assert.equal(whyNoGit(own), '')
  assert.equal((await y.call('GET', `/projects/${added.id}`)).body.workspaces[0].repoUrl, 'https://example.invalid/own')
  assert.equal(y.git(work), 'none')
  // A job works in the outer folder itself and leaves a repository there: added, it waits, and its page has the yes.
  await workspaceFor(y.store, await jobIn({ ...y, project: outer }))
  const made = path.join(work, 'made')
  const mark = path.join(scratch(t), 'mark')
  fs.mkdirSync(made)
  plant(made, mark)
  ran(mark)
  const theirs = await addProject({ name: 'Made', folder: made }, over(y))
  assert.equal(gitSpawnSync(['-C', made, 'status', '--porcelain'], { env, encoding: 'utf8' }).status, 128)
  assert.deepEqual(ran(mark), [], 'adding it started nothing')
  assert.match(whyNoGit(made), /accept it on the project's page/)
  const look = await page(theirs.id)
  assert.equal(look.state, 'waiting')
  assert.ok(look.programs.some((p) => p.name === 'filter.planted.clean'))
  assert.equal((await y.call('POST', look.at, { accept: true, seen: look.seen })).status, 200)
  assert.equal(whyNoGit(made), '')
})

test('a repository that waits in a folder on no project any more can be added again, and that page has the yes', async (t) => {
  const y = await runMade(t)
  assert.equal((await y.call('PATCH', `/projects/${y.project.id}`, { archived: true })).status, 200)
  const again = await addProject({ name: 'Harbour', folder: y.dir }, over(y))
  assert.match(whyNoGit(y.dir), /accept it on the project's page/)
  const { workspaces } = (await y.call('GET', `/projects/${again.id}`)).body
  assert.equal((await y.call('GET', `/projects/${again.id}/workspaces/${workspaces[0].id}/repository`)).body.state, 'waiting')
  assert.deepEqual(ran(y.mark), [])
})

test('a folder that was not on the disk when it was written down: a repository there later waits for the owner', async (t) => {
  const home = scratch(t)
  const own = repository(path.join(scratch(t), 'own'))
  const old = await yard(t, { home })
  await old.add('Harbour', own)
  await old.stop()
  fs.rmSync(recordFile(home))
  fs.renameSync(own, `${own}-away`)
  const y = await yard(t, { home })
  fs.renameSync(`${own}-away`, own)
  assert.match(whyNoGit(own), /was not there when Botyard wrote its folder down, so you have not seen it yet/)
  assert.equal(y.git(own), 'none')
})

test('a record that cannot be read stops git, not the engine', async (t) => {
  const home = scratch(t)
  const own = repository(path.join(scratch(t), 'own'))
  const old = await yard(t, { home })
  await old.add('Harbour', own)
  await old.stop()
  fs.writeFileSync(recordFile(home), 'not a record')
  const y = await yard(t, { home })
  assert.equal((await y.call('GET', `/companies/${y.company}/projects`)).status, 200)
  assert.match(whyNoGit(own), /cannot be read/)
  assert.equal(fs.readFileSync(recordFile(home), 'utf8'), 'not a record', 'it is not written over')
})

test('a GIT_DIR the service was started with leads no git elsewhere', async (t) => {
  const y = await yard(t)
  const own = repository(path.join(scratch(t), 'own'))
  await y.add('Harbour', own)
  const other = path.join(scratch(t), 'other')
  repository(other)
  git(other, 'commit', '-q', '--allow-empty', '-m', 'elsewhere')
  const ask = `import('${new URL('../server/lib/safe-git.mjs', import.meta.url).href}').then(({ gitSpawnSync }) => process.stdout.write(gitSpawnSync(['log', '-1', '--format=%s'], { cwd: process.argv[1], encoding: 'utf8' }).stdout))`
  const got = spawnSync(process.execPath, ['-e', ask, own], { env: { ...env, BOTYARD_HOME: y.home, GIT_DIR: path.join(other, '.git') }, encoding: 'utf8' })
  assert.equal(got.stdout.trim(), 'one', got.stderr)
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
