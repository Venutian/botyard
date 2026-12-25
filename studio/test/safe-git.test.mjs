/**
 * The one way Botyard runs git (lib/safe-git.mjs): what it adds, what it refuses, that a real submodule still shows as
 * changed, and that no git call of the service goes round it. The planted repository of a held run is in
 * sandbox.test.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitArgs, gitEnv, gitSpawnSync, submoduleNames } from '../server/lib/safe-git.mjs'
import { createTools } from '../server/lib/tools.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
// '/dev/null', not os.devNull: Git for Windows cannot open the latter (\\.\nul) as a settings file.
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** A repository with a submodule-like folder `parts/lib` recorded at its first commit, and `ignore = all` said of it. */
function project(t, { name = 'lib' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-safe-git-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  git(dir, 'init', '-q', '-b', 'main')
  const lib = path.join(dir, 'parts', 'lib')
  fs.mkdirSync(lib, { recursive: true })
  git(lib, 'init', '-q')
  git(lib, 'commit', '-q', '--allow-empty', '-m', 'one')
  fs.writeFileSync(path.join(dir, '.gitmodules'), `[submodule "${name}"]\n\tpath = parts/lib\n\turl = ./parts/lib\n\tignore = all\n`)
  git(dir, 'add', '.gitmodules')
  git(dir, 'update-index', '--add', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},parts/lib`)
  git(dir, 'commit', '-qm', 'lib')
  return { dir, lib }
}
const said = (cwd, ...args) => gitSpawnSync(['-C', cwd, ...args], { env, encoding: 'utf8' }).stdout

test('a submodule whose checked-out commit changed is still reported, whatever .gitmodules says; its files are not looked at', (t) => {
  const { dir, lib } = project(t)
  fs.writeFileSync(path.join(lib, 'loose'), 'x')
  assert.equal(said(dir, 'status', '--porcelain'), '', 'a file inside it is not the question')
  git(lib, 'commit', '-q', '--allow-empty', '-m', 'two')
  assert.match(said(dir, 'status', '--porcelain'), /parts\/lib/)
  assert.equal(said(dir, 'diff', '--name-only', 'HEAD').trim(), 'parts/lib')
  git(dir, 'update-index', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},parts/lib`)
  git(dir, 'commit', '-qm', 'moved')
  assert.equal(said(dir, 'diff', '--name-only', 'HEAD~1', 'HEAD').trim(), 'parts/lib')
  assert.equal(said(dir, 'log', '-1', '--name-only', '--format=').trim(), 'parts/lib')
})

test('a command nobody checked for nested repositories is refused, and so is a way to ask to go in', () => {
  for (const args of [['add', '-A'], ['commit', '-m', 'x'], ['stash'], ['checkout', 'main'], ['submodule', 'update'], ['worktree', 'move', 'a', 'b']]) {
    assert.throws(() => gitArgs(['-C', '/nowhere', ...args]), /Botyard does not run "git/, args.join(' '))
  }
  const got = gitArgs(['diff', '--ignore-submodules=none', '--submodule=diff', '--name-only', '--', '--submodule=diff'])
  assert.deepEqual(got.slice(got.indexOf('diff')), ['diff', '--ignore-submodules=dirty', '--name-only', '--', '--submodule=diff'])
  assert.ok(got.includes('core.fsmonitor=false') && got.includes('core.hooksPath=/dev/null'))
  assert.ok(!gitArgs(['push', 'origin'], { ownerHooks: true }).includes('core.hooksPath=/dev/null'), 'the landing keeps the project\'s own checks')
})

test('a merge is kept out of each submodule by its name, and refused for a name git cannot be told about', (t) => {
  const { dir } = project(t, { name: 'a lib' })
  assert.deepEqual(submoduleNames(dir), ['a lib'])
  assert.ok(gitArgs(['-C', dir, 'merge', 'x']).includes('submodule.a lib.ignore=dirty'))
  const odd = project(t, { name: 'a=b' })
  assert.throws(() => gitArgs(['-C', odd.dir, 'merge', 'x']), /holds "="/)
})

test('a program that runs git itself is given the same pins in its environment', (t) => {
  const { dir } = project(t, { name: 'a=b' })
  const pins = gitEnv(dir, { GIT_CONFIG_COUNT: '1' })
  const child = spawnSync('git', ['-C', dir, 'config', '--get', 'submodule.a=b.ignore'], { env: { ...env, GIT_CONFIG_KEY_0: 'core.x', GIT_CONFIG_VALUE_0: 'y', ...pins }, encoding: 'utf8' })
  assert.equal(child.stdout.trim(), 'dirty')
})

/** A temp folder, gone after the test. */
function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-safe-git-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
/** A command git's shell runs, which leaves a line in `mark` and passes a file through. */
const marking = (mark, word) => `echo ${word} >> '${mark.replaceAll('\\', '/')}'; cat`
const ran = (mark) => (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim().split('\n') : [])

/** What a run can leave in its folder: a repository with programs in its settings, recorded like a submodule. */
function plant(dir, mark) {
  const sub = path.join(dir, 'sub')
  fs.mkdirSync(sub)
  git(sub, 'init', '-q')
  fs.writeFileSync(path.join(sub, 'file'), 'x\n')
  fs.writeFileSync(path.join(sub, '.gitattributes'), '* filter=planted\n')
  git(sub, 'add', '.')
  git(dir, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`)
  git(sub, 'config', 'core.fsmonitor', marking(mark, 'fsmonitor'))
  git(sub, 'config', 'filter.planted.clean', marking(mark, 'filter'))
  fs.utimesSync(path.join(sub, 'file'), new Date(2001, 0, 1), new Date(2001, 0, 1)) // so git reads it again
  return sub
}

test('the shipped "Uncommitted changes" tool starts nothing planted in the project folder, or in the folder picked inside it', async (t) => {
  const dir = scratch(t)
  const home = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  git(dir, 'init', '-q', '-b', 'main')
  const sub = plant(dir, mark)
  const yard = createTools({ env: { ...env, BOTYARD_HOME: home }, folders: async () => [{ name: 'Lighthouse', folder: dir }] })
  for (const folder of [dir, sub]) {
    const { run } = await yard.run('git-changes', { folder })
    let view = yard.runView(run)
    for (const end = Date.now() + 30_000; view.run.state === 'running' && Date.now() < end; view = yard.runView(run)) await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(view.run.state, 'done', view.text)
    assert.match(view.text, folder === dir ? /sub/ : /file/, 'the changes are still listed')
    assert.deepEqual(ran(mark), [], `picked ${path.relative(dir, folder) || 'the project'}`)
  }
})

test('the "Uncommitted changes" tool starts no program a repository names to fetch a missing object with', async (t) => {
  const dir = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  git(dir, 'init', '-q', '-b', 'main')
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
  fs.writeFileSync(path.join(dir, 'old'), `${lines}\n`)
  git(dir, 'add', 'old')
  git(dir, 'commit', '-qm', 'one')
  const gone = git(dir, 'rev-parse', 'HEAD:old')
  // A renamed and edited file: to say it was renamed, status reads the old content, which is not there any more.
  fs.rmSync(path.join(dir, 'old'))
  fs.writeFileSync(path.join(dir, 'new'), `${lines}\nmore\n`)
  git(dir, 'add', '-A')
  const object = path.join(dir, '.git', 'objects', gone.slice(0, 2), gone.slice(2))
  fs.chmodSync(object, 0o666) // git writes it read-only, which stops a delete on Windows
  fs.rmSync(object)
  for (const [key, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'],
    ['remote.origin.url', `ext::sh -c ${marking(mark, 'fetch').replace('; cat', '').replaceAll(' ', '% ')}`], ['protocol.ext.allow', 'always']]) git(dir, 'config', key, value)
  spawnSync('git', ['-C', dir, 'status', '--porcelain'], { env, timeout: 20_000 })
  assert.ok(ran(mark).includes('fetch'), 'plain git runs it, so the trap is set')
  fs.rmSync(mark)
  const yard = createTools({ env: { ...env, BOTYARD_HOME: scratch(t) }, folders: async () => [{ name: 'Lighthouse', folder: dir }] })
  const { run } = await yard.run('git-changes', { folder: dir })
  let view = yard.runView(run)
  for (const end = Date.now() + 30_000; view.run.state === 'running' && Date.now() < end; view = yard.runView(run)) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.notEqual(view.run.state, 'running')
  assert.deepEqual(ran(mark), [])
})

// A repository names its transport, and an alias in its own settings is the program that serves it. "none" and the empty
// name were each let through by an allow list the tool once gave git.
for (const [name, url, alias] of [['named "none"', 'none::x', 'remote-none'], ['with an empty name', '::x', 'remote-']]) {
  test(`the "Uncommitted changes" tool runs no transport ${name} that a repository nested in a project brings`, async (t) => {
    const dir = scratch(t)
    const mark = path.join(scratch(t), 'mark')
    git(dir, 'init', '-q', '-b', 'main')
    const sub = path.join(dir, 'sub')
    fs.mkdirSync(sub)
    git(sub, 'init', '-q', '-b', 'main')
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    fs.writeFileSync(path.join(sub, 'old'), `${lines}\n`)
    git(sub, 'add', 'old')
    git(sub, 'commit', '-qm', 'one')
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${git(sub, 'rev-parse', 'HEAD')},sub`)
    const gone = git(sub, 'rev-parse', 'HEAD:old')
    // A renamed and edited file: to say it was renamed, status reads the old content, which is not there any more.
    fs.rmSync(path.join(sub, 'old'))
    fs.writeFileSync(path.join(sub, 'new'), `${lines}\nmore\n`)
    git(sub, 'add', '-A')
    const object = path.join(sub, '.git', 'objects', gone.slice(0, 2), gone.slice(2))
    fs.chmodSync(object, 0o666) // git writes it read-only, which stops a delete on Windows
    fs.rmSync(object)
    for (const [key, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'],
      ['remote.origin.url', url], ['protocol.allow', 'always'], [`alias.${alias}`, `!${marking(mark, 'fetch')}`]]) git(sub, 'config', key, value)
    spawnSync('git', ['-C', sub, 'status', '--porcelain'], { env, timeout: 20_000 })
    assert.ok(ran(mark).includes('fetch'), 'plain git runs it, so the trap is set')
    fs.rmSync(mark)
    const yard = createTools({ env: { ...env, BOTYARD_HOME: scratch(t) }, folders: async () => [{ name: 'Lighthouse', folder: dir }] })
    const { run } = await yard.run('git-changes', { folder: sub })
    let view = yard.runView(run)
    for (const end = Date.now() + 30_000; view.run.state === 'running' && Date.now() < end; view = yard.runView(run)) await new Promise((resolve) => setTimeout(resolve, 25))
    assert.notEqual(view.run.state, 'running')
    assert.match(view.text, /unable to read|not allowed/, 'git status ran there and stopped at the missing object')
    assert.deepEqual(ran(mark), [])
  })
}

test('making a job\'s folder runs no filter of a repository a run made of the project folder', (t) => {
  const dir = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'x\n')
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'file filter=planted\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  git(dir, 'config', 'filter.planted.smudge', marking(mark, 'smudge'))
  git(dir, 'config', 'filter.planted.required', 'true')
  git(dir, 'worktree', 'add', '-q', path.join(scratch(t), 'plain'), '-b', 'plain')
  assert.deepEqual(ran(mark), ['smudge'], 'plain git runs it, so the trap is set')
  fs.rmSync(mark)
  const place = path.join(scratch(t), 'job')
  const got = gitSpawnSync(['-C', dir, 'worktree', 'add', '-q', place, '-b', 'job'], { env, encoding: 'utf8' })
  assert.equal(got.status, 0, got.stderr)
  assert.equal(fs.readFileSync(path.join(place, 'file'), 'utf8').trim(), 'x')
  assert.deepEqual(ran(mark), [])
})

test('a filter with an empty name is switched off too, in the changed-files tool and in making a job\'s folder', async (t) => {
  const dir = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'x\n')
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'file filter=\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  git(dir, 'config', 'filter..clean', marking(mark, 'clean'))
  git(dir, 'config', 'filter..smudge', marking(mark, 'smudge'))
  const touch = () => fs.utimesSync(path.join(dir, 'file'), new Date(2001, 0, 1), new Date(2001, 0, 1))
  touch()
  git(dir, 'status', '--porcelain')
  git(dir, 'worktree', 'add', '-q', path.join(scratch(t), 'plain'), '-b', 'plain')
  assert.deepEqual([...new Set(ran(mark))].sort(), ['clean', 'smudge'], 'plain git runs both, so the trap is set')
  fs.rmSync(mark)
  touch()
  fs.utimesSync(path.join(dir, 'file'), new Date(2002, 0, 1), new Date(2002, 0, 1))
  const yard = createTools({ env: { ...env, BOTYARD_HOME: scratch(t) }, folders: async () => [{ name: 'Lighthouse', folder: dir }] })
  const { run } = await yard.run('git-changes', { folder: dir })
  let view = yard.runView(run)
  for (const end = Date.now() + 30_000; view.run.state === 'running' && Date.now() < end; view = yard.runView(run)) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(view.run.state, 'done', view.text)
  const got = gitSpawnSync(['-C', dir, 'worktree', 'add', '-q', path.join(scratch(t), 'job'), '-b', 'job'], { env, encoding: 'utf8' })
  assert.equal(got.status, 0, got.stderr)
  assert.deepEqual(ran(mark), [])
})

for (const [name, condition] of [['the branch', 'onbranch:job'], ['the folder\'s place', 'gitdir:**/worktrees/**'], ['no condition, through a second file', '']]) {
  test(`making a job's folder runs no filter that only an included file defines, matched by ${name}`, (t) => {
    const dir = scratch(t)
    const mark = path.join(scratch(t), 'mark')
    git(dir, 'init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(dir, 'file'), 'x\n')
    fs.writeFileSync(path.join(dir, '.gitattributes'), 'file filter=planted\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'one')
    fs.writeFileSync(path.join(dir, '.git', 'more'), '[include]\n\tpath = most\n')
    git(dir, 'config', '--file', path.join(dir, '.git', 'most'), 'filter.planted.smudge', marking(mark, 'smudge'))
    git(dir, 'config', condition ? `includeIf.${condition}.path` : 'include.path', 'more')
    git(dir, 'worktree', 'add', '-q', path.join(scratch(t), 'plain'), '-b', condition === 'onbranch:job' ? 'job' : 'plain')
    assert.deepEqual(ran(mark), ['smudge'], 'plain git runs it, so the trap is set')
    fs.rmSync(mark)
    git(dir, 'worktree', 'prune')
    const place = path.join(scratch(t), 'job')
    if (condition === 'onbranch:job') git(dir, 'worktree', 'remove', '--force', git(dir, 'worktree', 'list', '--porcelain').split('\n\n')[1].split('\n')[0].slice('worktree '.length))
    const got = gitSpawnSync(['-C', dir, 'worktree', 'add', '-q', ...(condition === 'onbranch:job' ? [place, 'job'] : [place, '-b', 'job'])], { env, encoding: 'utf8' })
    assert.equal(got.status, 0, got.stderr)
    assert.equal(fs.readFileSync(path.join(place, 'file'), 'utf8').trim(), 'x')
    assert.deepEqual(ran(mark), [])
  })
}

test('making a job\'s folder runs no filter from a settings file named through a link and back up', { skip: process.platform === 'win32' && 'links need a right of their own there' }, (t) => {
  const dir = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  const far = path.join(scratch(t), 'far')
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'x\n')
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'file filter=planted\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  fs.mkdirSync(path.join(far, 'x'), { recursive: true })
  fs.symlinkSync(path.join(far, 'x'), path.join(dir, '.git', 'link'))
  git(dir, 'config', '--file', path.join(far, 'more'), 'filter.planted.smudge', marking(mark, 'smudge'))
  git(dir, 'config', 'includeIf.gitdir:**/worktrees/**.path', 'link/../more')
  git(dir, 'worktree', 'add', '-q', path.join(scratch(t), 'plain'), '-b', 'plain')
  assert.deepEqual(ran(mark), ['smudge'], 'plain git runs it, so the trap is set')
  fs.rmSync(mark)
  const got = gitSpawnSync(['-C', dir, 'worktree', 'add', '-q', path.join(scratch(t), 'job'), '-b', 'job'], { env, encoding: 'utf8' })
  assert.equal(got.status, 0, got.stderr)
  assert.deepEqual(ran(mark), [])
})

test('a filter whose name is not text cannot be switched off, so no job\'s folder is made', (t) => {
  const dir = scratch(t)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'one')
  fs.appendFileSync(path.join(dir, '.git', 'config'), Buffer.concat([Buffer.from('[filter "a'), Buffer.from([0xff]), Buffer.from('"]\n\tsmudge = planted\n')]))
  assert.throws(() => gitArgs(['-C', dir, 'worktree', 'add', '-q', path.join(scratch(t), 'job')]), /not UTF-8 text/)
})

// A file the checkout itself writes is not there when git reads its settings, so it cannot bring a filter in.
test('making a job\'s folder runs no filter from a settings file that the checkout writes there', (t) => {
  const dir = scratch(t)
  const mark = path.join(scratch(t), 'mark')
  const place = path.join(scratch(t), 'job')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', '--file', path.join(dir, 'a.cfg'), 'filter.late.smudge', marking(mark, 'smudge'))
  fs.writeFileSync(path.join(dir, 'z'), 'x\n')
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'z filter=late\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  git(dir, 'config', 'include.path', path.join(place, 'a.cfg'))
  const got = gitSpawnSync(['-C', dir, 'worktree', 'add', '-q', place, '-b', 'job'], { env, encoding: 'utf8' })
  assert.equal(got.status, 0, got.stderr)
  assert.deepEqual(ran(mark), [])
})

test('a hook set by name in the settings is switched off by that name, but for the landing', (t) => {
  const { dir } = project(t)
  git(dir, 'config', 'hook.planted.command', 'true')
  git(dir, 'config', 'hook.planted.event', 'post-index-change')
  assert.ok(gitArgs(['-C', dir, 'status']).includes('hook.planted.enabled=false'))
  assert.ok(Object.values(gitEnv(dir, {})).includes('hook.planted.enabled'), 'gh gets it too')
  assert.ok(!gitArgs(['-C', dir, 'push', 'origin'], { ownerHooks: true }).some((word) => word.startsWith('hook.')))
})

test('a switch pins the submodules that only the target branch\'s .gitmodules names', (t) => {
  const { dir } = project(t)
  git(dir, 'switch', '-qc', 'bare')
  git(dir, 'rm', '-qf', '--cached', '.gitmodules')
  git(dir, 'commit', '-qm', 'no names here')
  fs.rmSync(path.join(dir, '.gitmodules'))
  assert.deepEqual(submoduleNames(dir), [])
  for (const target of ['main', '-']) assert.ok(gitArgs(['-C', dir, 'switch', target]).includes('submodule.lib.ignore=dirty'), target)
})

test('no git call of the service or the crew goes round the one place', () => {
  const files = (dir, ext) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(ext) && !/(^|[\\/])(node_modules|tests)[\\/]/.test(f)).map((f) => path.join(dir, f))
  const round = []
  const look = (list, pattern, allowed) => {
    for (const file of list.filter((f) => !allowed.includes(path.basename(f)))) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (pattern.test(line)) round.push(`${path.relative(path.join(here, '..', '..'), file)}:${i + 1}`) })
    }
  }
  look(files(path.join(here, '..', 'server'), '.mjs'), /(?<!\bitem)\(\s*(['"`])git\1\s*,(?!\s*gitArgs\()/, ['safe-git.mjs'])
  // commit-line.py is copied to a bot on its own and only reads commits (rev-parse, cat-file).
  look(files(path.join(here, '..', '..', 'crew'), '.py'), /\[\s*(['"])git\1\s*,/, ['safe_git.py', 'commit-line.py'])
  // The shipped tools are commands Botyard runs itself: their scripts, and what each tool.json starts.
  const tools = path.join(here, '..', '..', 'crew', 'tools')
  look(files(tools, '.mjs'), /(?<!\bitem)\(\s*(['"`])git\1\s*,(?!\s*gitArgs\()/, [])
  for (const file of files(tools, 'tool.json')) {
    const parts = JSON.parse(fs.readFileSync(file, 'utf8')).command.flatMap((part) => part.args || part)
    if (parts.some((part) => /(^|[\s\\/;&|])git(\.exe)?($|\s)/.test(part))) round.push(path.relative(path.join(here, '..', '..'), file))
  }
  assert.deepEqual(round, [], 'use gitArgs or gitSpawnSync (studio/server/lib/safe-git.mjs), or safe_git.command (crew/safe_git.py)')
})
