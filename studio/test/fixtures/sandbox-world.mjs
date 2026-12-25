/**
 * What the tests of a run's sandbox share: a made-up home with a project whose job has a worktree, a real run of a small
 * script by the keeper (run-one.mjs), held by bubblewrap, and git outside the sandbox.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandboxHealth, sandboxSettings } from '../../server/engine/sandbox.mjs'

const keeper = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'engine', 'run-one.mjs')

export const can = process.platform === 'linux' ? sandboxHealth({ run: spawnSync }) : { ok: false }

/**
 * A made-up home with an ssh key, another repository and a project whose job has a worktree, and a run of a tool that
 * tries everything and writes down what happened (on its stdout, which is the run's log).
 */
export function world(base = path.join(os.homedir(), '.cache')) {
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'botyard-sandbox-test-')))
  const home = path.join(dir, 'home')
  for (const d of ['.ssh', 'other-repo', 'code', '.botyard/crew', '.botyard/keys', '.botyard/runs/r1']) fs.mkdirSync(path.join(home, d), { recursive: true })
  fs.writeFileSync(path.join(home, '.ssh', 'id_test'), 'SECRET KEY\n')
  fs.writeFileSync(path.join(home, 'other-repo', 'plan.md'), 'another project\n')
  fs.writeFileSync(path.join(home, '.botyard', 'keys', 'engine-owner.key'), 'owner\n')
  const repo = path.join(home, 'code', 'game')
  fs.mkdirSync(repo)
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'one')
  const tree = path.join(repo, '.botyard', 'worktrees', 'w1')
  git('worktree', 'add', '-q', '-b', 'w1', tree)
  return { dir, home, repo, tree }
}

/** A folder with another git in it, for the runs and for git outside: `BOTYARD_TEST_GIT=/opt/git-new/bin node --test ...`. */
const otherGit = process.env.BOTYARD_TEST_GIT ? `${process.env.BOTYARD_TEST_GIT}:` : ''

export function keep(w, name, script, sandbox, extraEnv = {}, more = {}) {
  const tool = path.join(w.dir, `${name}.sh`)
  fs.writeFileSync(tool, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const runDir = path.join(w.home, '.botyard', 'runs', 'r1')
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-run-'))
  const spec = {
    runId: `sandbox-${name}-${process.pid}`, command: tool, args: [], cwd: w.tree,
    env: { PATH: `${otherGit}/usr/local/bin:/usr/bin:/bin`, HOME: w.home, TMPDIR: scratch, LANG: 'C.UTF-8', ...extraEnv },
    logFile: path.join(w.dir, `${name}.log`), resultFile: path.join(runDir, `${name}.result.json`), pidFile: path.join(w.dir, `${name}.pid.json`),
    timeoutSec: 60, graceSec: 2, limits: { endGraceSec: 0 }, bounded: false, hide: [path.join(w.home, '.botyard', 'keys', 'engine-owner.key')],
    sandbox: { ...sandboxSettings({}), adapterType: 'claude_local', dataDir: path.join(w.home, '.botyard'), ...sandbox },
    ...more,
  }
  const specFile = path.join(w.dir, `${name}.spec.json`)
  fs.writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, [keeper, specFile], { stdio: 'ignore' })
  return new Promise((resolve) => child.on('close', () => {
    const lines = fs.readFileSync(spec.logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const said = (stream) => lines.filter((e) => e.stream === stream).map((e) => e.chunk).join('')
    resolve({ out: said('stdout'), err: said('stderr'), result: JSON.parse(fs.readFileSync(spec.resultFile, 'utf8')), scratch })
  }))
}

export const outcomes = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split('=')))
export const TRY = `try() { if sh -c "$2" >/dev/null 2>&1; then echo "$1=yes"; else echo "$1=no"; fi; }\n`

export const HOST_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...(otherGit ? { PATH: `${otherGit}${process.env.PATH}` } : {}), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
export const host = (dir, ...a) => {
  const got = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: HOST_ENV })
  assert.equal(got.status, 0, `git ${a.join(' ')}: ${got.stderr}`)
  return got.stdout.trim()
}
export const COMMIT = `try commit 'echo a > made.txt && git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'\n`

/** `n` job folders of a repository, made without git: what git keeps of each and a file in it. The last was used last. */
export function jobFolders(repo, n, place = (i) => path.join(repo, '.botyard', 'worktrees', `j${i}`)) {
  return Array.from({ length: n }, (_, i) => {
    const [tree, a] = [place(i), path.join(repo, '.git', 'worktrees', `j${i}`)]
    for (const d of [tree, a]) fs.mkdirSync(d, { recursive: true })
    for (const [f, text] of [[path.join(tree, '.git'), `gitdir: ${a}\n`], [path.join(tree, 'kept'), 'kept\n'], [path.join(a, 'gitdir'), `${tree}/.git\n`], [path.join(a, 'commondir'), '../..\n'], [path.join(a, 'HEAD'), 'ref: refs/heads/main\n'], [path.join(a, 'index'), '']]) fs.writeFileSync(f, text)
    fs.utimesSync(path.join(a, 'index'), 1e9 + i, 1e9 + i)
    return tree
  })
}
