/** Helpers for the tests of a repository a run may have made: a yard, an owner's repository, and one with traps in it. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../../server/engine/main.mjs'
import { readRecord } from '../../server/lib/repositories.mjs'

// '/dev/null' by name: git on Windows knows it, and cannot open what os.devNull is there.
export const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_TERMINAL_PROMPT: '0' }
export const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
export const plain = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { env, encoding: 'utf8', timeout: 20_000 })

export function scratch(t) {
  // .native: the temp folder on Windows can be named the short way (NAME~1), and git answers with the long one.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-run-made-')))
  // These run before an engine started on the folder is stopped, and Windows does not delete a file that is open.
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) } catch (err) { if (process.platform !== 'win32') throw err } })
  return dir
}
export const ran = (mark) => { const got = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim().split('\n') : []; fs.rmSync(mark, { force: true }); return [...new Set(got)].sort() }

/** An engine on a home of its own that starts no run, and the owner's calls to it. */
export async function yard(t, { home = scratch(t) } = {}) {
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
export function repository(dir) {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'file'), 'one\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  return dir
}

/** What a run in `dir` can leave there: a repository whose settings name a program for every kind of call. */
export function plant(dir, mark, { missing = false } = {}) {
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
    const object = path.join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2))
    fs.chmodSync(object, 0o666) // git writes it read-only, which stops a delete on Windows
    fs.rmSync(object)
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
export async function runMade(t, options) {
  const y = await yard(t)
  const dir = scratch(t)
  const project = await y.add('Lighthouse', dir)
  assert.equal(y.git(dir), 'none')
  const mark = path.join(scratch(t), 'mark')
  return { ...y, dir, project, mark, ...plant(dir, mark, options) }
}
export const jobIn = (y, title = 'Fix the lamp') => y.call('POST', `/companies/${y.company}/issues`, { title, projectId: y.project.id }).then((r) => y.store.object('SELECT raw FROM jobs WHERE id = ?', r.body.id))
