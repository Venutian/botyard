/**
 * A run signs its commits through its environment only, and never changes who a repository commits as: the shared
 * `config` is read-only in the sandbox, a run without the sandbox has its user.* change put back, and the health
 * checklist names a repo that commits as someone else (engine/git-identity.mjs).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { driftedRepos, firstName, identityEnv, identityIn, putBack, sharedConfigOf, yardIdentity } from '../server/engine/git-identity.mjs'
import { sandboxHealth, sandboxPlan, sandboxSettings } from '../server/engine/sandbox.mjs'
import { gitIdentityProbe } from '../server/lib/health.mjs'
import { openStore } from '../server/engine/store.mjs'
import { createJob } from '../server/engine/write.mjs'
import { tick } from '../server/engine/runner.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const keeper = path.join(here, '..', 'server', 'engine', 'run-one.mjs')
const YARD = '12345+yard@users.noreply.github.com'
const can = process.platform === 'linux' ? sandboxHealth({ run: spawnSync }) : { ok: false }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A repository set to the yard's identity, with worktree config on and one job worktree. */
function repoWithWorktree(base = os.tmpdir()) {
  // A fresh machine (a CI runner) may have no ~/.cache yet.
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'git-identity-')))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(repo)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe', encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Owner')
  git('config', 'user.email', YARD)
  git('config', 'extensions.worktreeConfig', 'true')
  git('commit', '-q', '--allow-empty', '-m', 'one')
  const tree = path.join(repo, '.botyard', 'worktrees', 'w1')
  git('worktree', 'add', '-q', '-b', 'w1', tree)
  return { dir, repo, tree, git, config: path.join(repo, '.git', 'config') }
}

/** The tool a bad bot runs: it sets the identity the way the free bot did, then commits. */
const MEDDLES = `git config user.name "Ada The Tester" 2>/dev/null; echo "shared=$?"
git config user.email ada@example.invalid 2>/dev/null
git config --worktree core.editor true; echo "worktree=$?"
echo a > made.txt && git add made.txt && git commit -qm made && echo committed`

function keep(w, name, script, sandbox, env = {}) {
  const tool = path.join(w.dir, `${name}.sh`)
  fs.writeFileSync(tool, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const home = path.join(w.dir, 'home')
  const runDir = path.join(home, '.botyard', 'runs', name)
  fs.mkdirSync(runDir, { recursive: true })
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'git-identity-run-'))
  const spec = {
    runId: `git-identity-${name}-${process.pid}`, command: tool, args: [], cwd: w.tree,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, TMPDIR: scratch, LANG: 'C.UTF-8', ...identityEnv('Ada The Tester', { email: YARD }), ...env },
    logFile: path.join(w.dir, `${name}.log`), resultFile: path.join(runDir, 'result.json'), pidFile: path.join(w.dir, `${name}.pid.json`),
    timeoutSec: 60, graceSec: 2, limits: { endGraceSec: 0 }, bounded: false, hide: [],
    sandbox: { ...sandboxSettings({}), adapterType: 'opencode_local', dataDir: path.join(home, '.botyard'), ...sandbox },
  }
  const specFile = path.join(w.dir, `${name}.spec.json`)
  fs.writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, [keeper, specFile], { stdio: 'ignore' })
  return new Promise((resolve) => child.on('close', () => {
    const events = fs.readFileSync(spec.logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const of = (s) => events.filter((e) => e.stream === s).map((e) => e.chunk).join('')
    fs.rmSync(scratch, { recursive: true, force: true })
    resolve({ out: of('stdout'), err: of('stderr'), result: JSON.parse(fs.readFileSync(spec.resultFile, 'utf8')) })
  }))
}

const SHARED = (w) => identityIn(w.config)

test('a run\'s identity: its bot\'s first name and the yard\'s address, as the four git variables; none with no address', () => {
  assert.equal(firstName('Ada The Tester'), 'Ada')
  assert.equal(firstName('  '), 'bot')
  assert.deepEqual(identityEnv('Max The Maker', { name: 'Owner', email: YARD }), { GIT_AUTHOR_NAME: 'Max', GIT_AUTHOR_EMAIL: YARD, GIT_COMMITTER_NAME: 'Max', GIT_COMMITTER_EMAIL: YARD })
  assert.deepEqual(identityEnv('Max', { name: 'Owner', email: '' }), {})
})

test('the yard\'s identity is read from the owner\'s own global config, never a config a bot runs under; the variable wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-identity-home-'))
  fs.writeFileSync(path.join(dir, '.gitconfig'), `[user]\n\tname = Owner\n\temail = ${YARD}\n`)
  const botConfig = path.join(dir, 'bot-gitconfig')
  fs.writeFileSync(botConfig, '[user]\n\tname = t\n\temail = t@users.noreply.github.com\n')
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: botConfig, GIT_CONFIG_NOSYSTEM: '1' }
  const run = (...a) => spawnSync(...a)
  assert.deepEqual(yardIdentity({ env, run }), { name: 'Owner', email: YARD })
  assert.deepEqual(yardIdentity({ env: { ...env, BOTYARD_GIT_NOREPLY: '9+other@users.noreply.github.com' }, run }), { name: 'Owner', email: '9+other@users.noreply.github.com' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the sandbox plan shows a worktree a view of the shared git folder: its config only to read, and what a commit writes open', () => {
  const w = repoWithWorktree()
  const plan = sandboxPlan({ cwd: w.tree, env: { HOME: path.join(w.dir, 'home'), PATH: '/usr/bin:/bin' }, settings: sandboxSettings({}) })
  const at = (word, p) => plan.words.findIndex((x, i) => x === word && plan.words[i + 1] === p)
  const git = path.join(w.repo, '.git')
  const view = plan.words.lastIndexOf(git) - 1
  assert.ok(plan.words.lastIndexOf('--ro-bind', plan.words.lastIndexOf(git)) >= 0)
  const fresh = plan.words.findIndex((x, i) => x === '--tmpfs' && plan.words[i + 1] === git)
  assert.ok(fresh > at('--bind', git) && view > fresh, 'an empty folder over the mount, and the real one in it, only to read')
  assert.deepEqual(plan.words.slice(view, view + 3), ['--ro-bind', git, path.join(git, 'held')])
  for (const name of ['objects', 'refs', 'logs', 'worktrees/w1']) assert.ok(at('--bind-try', path.join(git, name)) > fresh, `${name} is writable in it`)
  assert.deepEqual(plan.words.slice(plan.words.indexOf(w.config) - 2, plan.words.indexOf(w.config) + 1), ['--symlink', 'held/config', w.config])
  assert.equal(plan.words.lastIndexOf(w.config), plan.words.indexOf(w.config), 'nothing opens its config again')
  assert.equal(plan.gitConfig, w.config)
  assert.equal(sharedConfigOf(w.tree), w.config)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('putBack sets user.* back where it changed and leaves everything else', () => {
  const w = repoWithWorktree()
  const before = SHARED(w)
  w.git('config', 'user.name', 'Ada The Tester')
  w.git('config', '--add', 'user.email', 'ada@example.invalid')
  w.git('config', 'core.autocrlf', 'false')
  const back = putBack(w.config, before)
  assert.equal(back.length, 2)
  assert.match(back[0], /user\.name Ada The Tester → Owner/)
  assert.deepEqual(SHARED(w), before)
  assert.equal(w.git('config', 'core.autocrlf').trim(), 'false', 'another setting made meanwhile stays')
  assert.deepEqual(putBack(w.config, before), [], 'nothing changed, nothing put back')
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('sandboxed: a run\'s `git config user.name X` in its worktree is refused, in its own worktree config too, and it commits under its environment\'s name', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = repoWithWorktree(path.join(os.homedir(), '.cache'))
  const before = fs.readFileSync(w.config, 'utf8')
  const { out, err, result } = await keep(w, 'boxed', MEDDLES, {})
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  assert.match(out, /shared=[1-9]/, 'the shared config could not be written')
  assert.match(out, /worktree=[1-9]/, 'nor the worktree\'s own, which could name hooks of the run\'s')
  assert.match(out, /committed/)
  assert.equal(fs.readFileSync(w.config, 'utf8'), before, 'the shared config is byte for byte as it was')
  assert.ok(!fs.existsSync(`${w.config}.lock`), 'no lock file left behind')
  assert.doesNotMatch(err, /put back/, 'nothing needed putting back')
  assert.equal(w.git('log', '-1', '--format=%an <%ae>|%cn <%ce>', 'w1').trim(), `Ada <${YARD}>|Ada <${YARD}>`)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

for (const [name, box, line] of [['no-bwrap', { bwrap: '' }, /bubblewrap is not installed/], ['switched-off', { on: false }, /switched off/]]) {
  test(`without the sandbox (${name}): the run's change to the shared identity is put back when it ends, and its log says so`, { skip: process.platform === 'win32' }, async () => {
    const w = repoWithWorktree()
    const before = SHARED(w)
    const { out, err, result } = await keep(w, name, MEDDLES, box)
    assert.match(result.sandbox, line)
    assert.match(out, /shared=0/, 'unsandboxed, the write itself went through')
    assert.match(out, /committed/)
    assert.deepEqual(SHARED(w), before, 'and was put back at the end')
    assert.match(err, /put back the repository's shared git identity this run changed \(user\.name Ada The Tester → Owner; user\.email ada@example\.invalid → 12345\+yard/)
    assert.equal(w.git('log', '-1', '--format=%an <%ae>', 'w1').trim(), `Ada <${YARD}>`, 'its commit was signed by its environment all along')
    fs.rmSync(w.dir, { recursive: true, force: true })
  })
}

test('the engine gives every run its identity through the environment, and a run\'s `git config user.name` leaves the repo as it was', async () => {
  process.env.BOTYARD_GIT_NOREPLY = YARD
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-identity-engine-')))
  const w = repoWithWorktree(dir)
  const before = fs.readFileSync(w.config, 'utf8')
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh
env | grep -E '^GIT_(AUTHOR|COMMITTER)_' > identity.txt
${MEDDLES}
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":1,"output_tokens":1}}'
`, { mode: 0o755 })
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Yard', issuePrefix: 'YD', issueCounter: 1 })
  store.put('projects', { id: 'p', companyId: 'co', name: 'Game', primaryWorkspace: { cwd: w.repo } }, { position: 0 })
  store.put('agents', { id: 'fred', companyId: 'co', name: 'Ada The Tester', title: 'Builds', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: tool, timeoutSec: 30, graceSec: 1 }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } })
  const dataDir = path.join(dir, 'data')
  const job = createJob(store, 'co', { title: 'Meddle', projectId: 'p', assigneeAgentId: 'fred' }, { now: Date.now() })
  const opts = () => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now: Date.now() })
  const run = (await tick(store, opts())).started[0]
  assert.ok(run, 'the run started')
  let done
  for (let n = 0; n < 200 && !done; n++) { done = (await tick(store, opts())).finished.find((f) => f.id === run.id); if (!done) await sleep(80) }
  assert.ok(done, 'the run ended')
  const trees = path.join(w.repo, '.botyard', 'worktrees')
  const mine = fs.readdirSync(trees).map((t) => path.join(trees, t, 'identity.txt')).find((f) => fs.existsSync(f))
  assert.ok(mine, 'the run wrote down its identity in its worktree')
  const seen = Object.fromEntries(fs.readFileSync(mine, 'utf8').trim().split('\n').map((l) => l.split('=')))
  assert.deepEqual(seen, { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: YARD, GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: YARD })
  assert.equal(fs.readFileSync(w.config, 'utf8').replace(/\n\[worktree\][^[]*/g, ''), before.replace(/\n\[worktree\][^[]*/g, ''), 'the shared identity is as it was')
  assert.deepEqual(identityIn(w.config), { 'user.name': ['Owner'], 'user.email': [YARD] })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the health row names a repo that commits as someone else, with the sentence that sets it back; a clean one is ready', async () => {
  const good = repoWithWorktree()
  const bad = repoWithWorktree()
  const bare = repoWithWorktree()
  bad.git('config', 'user.name', 'Ada The Tester')
  bare.git('config', '--unset', 'user.name')
  bare.git('config', '--unset', 'user.email')
  const yard = () => ({ name: 'Owner', email: YARD })
  assert.deepEqual(driftedRepos([good.tree, bare.repo], yard()), [], 'the yard\'s own identity and none at all are both fine')
  const okRow = await gitIdentityProbe({ folders: async () => [good.repo, good.tree, bare.repo], yard }).run()
  assert.equal(okRow.state, 'ready')
  const row = await gitIdentityProbe({ folders: async () => [good.repo, bad.tree, '/no/such/folder'], yard }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, new RegExp(`1 repo commits as someone else.*${bad.repo.replace(/[.+]/g, '\\$&')} \\(Ada The Tester <`))
  assert.match(row.fix, new RegExp(`git -C ${bad.repo.replace(/[.+]/g, '\\$&')} config user\\.name "Owner"`))
  assert.doesNotMatch(row.fix, /user\.email/, 'only what differs is set back')
  const none = await gitIdentityProbe({ folders: async () => [], yard: () => ({ name: '', email: '' }) }).run()
  assert.equal(none.state, 'not_checked')
  for (const w of [good, bad, bare]) fs.rmSync(w.dir, { recursive: true, force: true })
})
