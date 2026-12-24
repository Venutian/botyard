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

const here = path.dirname(fileURLToPath(import.meta.url))
const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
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
  assert.deepEqual(round, [], 'use gitArgs or gitSpawnSync (studio/server/lib/safe-git.mjs), or safe_git.command (crew/safe_git.py)')
})
