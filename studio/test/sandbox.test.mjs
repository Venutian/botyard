/**
 * A run's sandbox: the plan is worked out as documented (what is written, read and hidden), and a real run held by
 * bubblewrap can write its own worktree and commit, and cannot write the home, read the ssh keys, see another
 * repository, or reach anything over the network when its network is closed. Without bubblewrap the run starts as
 * before and says so. Git outside the sandbox, run afterwards, does not run what a run tried to plant for it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bounded, shownTo } from '../server/engine/boundary.mjs'
import { realGit } from '../server/engine/evals.mjs'
import { realIo } from '../server/engine/runner.mjs'
import { changeDetail } from '../server/lib/changes.mjs'
import { CLAUDE_FILES, canHold, claimHeld, clearHeld, gitFolderOf, layoutKey, needsOwnerCodex, placeOf, probeFile, refusedLayouts, sandboxHealth, sandboxLine, sandboxPlan, sandboxSettings, settleLayout } from '../server/engine/sandbox.mjs'
import { COMMIT, HOST_ENV, TRY, can, host, keep, outcomes, world } from './fixtures/sandbox-world.mjs'
import { jobFolders, othersFolder, refusedWrites, sandboxProbe, writesThatCount } from '../server/lib/health.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('settings: on, home hidden and network open by default; the bot\'s own over the owner\'s file', () => {
  assert.deepEqual(sandboxSettings({}), { on: true, home: 'hide', network: 'open', read: [], write: [], gvisor: false, sessionBus: false })
  const owner = { sandbox: { home: 'read', network: 'closed', read: ['~/notes'], write: ['~/cache'], gvisor: true } }
  assert.deepEqual(sandboxSettings(owner), { on: true, home: 'read', network: 'closed', read: ['~/notes'], write: ['~/cache'], gvisor: true, sessionBus: false })
  const mine = sandboxSettings(owner, { network: 'open', read: ['~/more'] })
  assert.equal(mine.network, 'open', 'the bot\'s own wins')
  assert.deepEqual(mine.read, ['~/notes', '~/more'], 'lists add up')
  assert.equal(sandboxSettings({ sandbox: { on: false } }).on, false)
  assert.equal(sandboxSettings({ sandbox: false }).on, false)
  assert.equal(sandboxSettings({}, { on: false }).on, false)
  assert.equal(sandboxSettings({ sandbox: { network: 'nonsense', home: 'nonsense' } }).network, 'open', 'an unknown value is the safe default')
})

test('settings per kind of tool: the owner\'s `tools` entry over the general one; the session bus only when opened', () => {
  const owner = { sandbox: { read: ['~/notes'], tools: { gemini_local: { sessionBus: true, read: ['~/more'] } } } }
  assert.equal(sandboxSettings(owner, {}, 'claude_local').sessionBus, false)
  const gem = sandboxSettings(owner, {}, 'gemini_local')
  assert.equal(gem.sessionBus, true)
  assert.deepEqual(gem.read, ['~/notes', '~/more'])
  const there = new Set(['/w', '/run/user/7', '/run/user/7/bus'])
  const deps = { exists: (p) => there.has(p), isDir: () => true, which: () => '', real: (p) => p, gitDir: () => '' }
  const env = { HOME: '/h', XDG_RUNTIME_DIR: '/run/user/7', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/7/bus' }
  const shut = sandboxPlan({ home: '/h', cwd: '/w', env, settings: sandboxSettings({}) }, deps)
  assert.ok(!shut.words.includes('/run/user/7/bus'))
  assert.equal(shut.env.DBUS_SESSION_BUS_ADDRESS, undefined)
  assert.equal(shut.sessionBus, false)
  const open = sandboxPlan({ home: '/h', cwd: '/w', env, settings: gem }, deps)
  assert.ok(open.words.join(' ').includes('--bind /run/user/7/bus /run/user/7/bus'), 'only the bus socket is put back')
  assert.equal(open.env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/7/bus')
  assert.match(sandboxLine({ tool: 'bubblewrap', write: [], sessionBus: true }), /desktop session bus open$/)
})

test('places: ~ and $VARS and full paths; nothing relative, nothing from a variable that is not set', () => {
  const o = { home: '/h', env: { CODEX_HOME: '/h/.codex-safe' } }
  assert.equal(placeOf('~/.claude', o), '/h/.claude')
  assert.equal(placeOf('~', o), '/h')
  assert.equal(placeOf('$CODEX_HOME', o), '/h/.codex-safe')
  assert.equal(placeOf('$CODEX_HOME/x', o), '/h/.codex-safe/x')
  assert.equal(placeOf('$NOPE/x', o), '')
  assert.equal(placeOf('relative/x', o), '')
  assert.equal(placeOf('/a/../b', o), '/b')
})

test('the git folder to write: a worktree\'s is its repository\'s own .git; a plain checkout\'s is its .git; none outside a repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-git-'))
  const repo = path.join(dir, 'repo')
  fs.mkdirSync(repo)
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'])
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one'])
  const tree = path.join(repo, '.botyard', 'worktrees', 'w1')
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'w1', tree])
  assert.equal(gitFolderOf(tree), path.join(repo, '.git'))
  assert.equal(gitFolderOf(repo), path.join(repo, '.git'))
  fs.mkdirSync(path.join(repo, 'sub'))
  assert.equal(gitFolderOf(path.join(repo, 'sub')), path.join(repo, '.git'))
  assert.equal(gitFolderOf('/x/y', { stat: () => { throw new Error('none') } }), '', 'no .git anywhere up')
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A plan made against a made-up computer: every listed place exists, nothing is a link. */
function planOn(there, input) {
  const set = new Set(there)
  return sandboxPlan({ home: '/h', ...input }, { exists: (p) => set.has(p), isDir: (p) => !p.endsWith('.json') && !p.endsWith('.key'), which: (n) => (n === 'claude' ? '/h/.local/bin/claude' : ''), real: (p) => p, gitDir: () => '/h/code/game/.git' })
}

test('the plan: the system read-only, the home hidden, the run\'s folder, git, temp and tool written, secrets hidden even inside a shown place', () => {
  const there = ['/h/code/game/.botyard/worktrees/w1', '/h/code/game/.git', '/tmp/run-1', '/h/.claude', '/h/.claude.json', '/h/.local/bin', '/h/.local/share/claude',
    '/h/.ssh', '/h/.botyard/crew', '/h/.botyard/runs/r1', '/h/.botyard/keys/engine-scripts.key', '/h/notes', '/h/notes/private', '/h/.botyard', '/run/user/7', '/h/.npm', '/h/.gitconfig']
  const plan = planOn(there, {
    cwd: '/h/code/game/.botyard/worktrees/w1', command: 'claude', adapterType: 'claude_local', dataDir: '/h/.botyard', runDir: '/h/.botyard/runs/r1', scratch: '/tmp/run-1',
    env: { HOME: '/h', PATH: '/h/.local/bin:/usr/bin', XDG_RUNTIME_DIR: '/run/user/7', SSH_AUTH_SOCK: '/run/user/7/ssh', BOTYARD_HOME: '/h/.botyard', GIT_CONFIG_GLOBAL: '/h/.gitconfig' },
    hide: ['/h/notes/private'], settings: sandboxSettings({ sandbox: { read: ['~/notes'] } }),
  })
  assert.deepEqual(plan.write, ['/h/.botyard/crew', '/h/.claude', '/h/.claude.json', '/h/.npm', '/h/code/game/.botyard/worktrees/w1', '/h/code/game/.git', '/tmp/run-1'])
  assert.deepEqual(plan.read, ['/h/.botyard/keys/engine-scripts.key', '/h/.botyard/runs/r1', '/h/.gitconfig', '/h/.local/bin', '/h/.local/share/claude', '/h/notes'])
  assert.ok(!plan.read.includes('/h/.botyard'), 'a variable naming Botyard\'s whole home does not show it')
  assert.deepEqual(plan.hidden, ['/h/notes/private'], 'a hidden place inside a shown one stays hidden; ~/.ssh is not shown at all')
  const w = plan.words
  assert.deepEqual(w.slice(0, 9), ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp'])
  assert.ok(w.join(' ').includes('--perms 0555 --tmpfs /h --perms 0555 --tmpfs /run/user/7'), 'the home and the desktop session\'s folder are covered')
  assert.ok(w.join(' ').includes('--perms 0555 --dir /h/code --perms 0555 --dir /h/code/game'), 'the folders on the way to a place are unwritable too')
  assert.ok(w.join(' ').includes('--bind /h/code/game/.botyard/worktrees/w1 /h/code/game/.botyard/worktrees/w1'))
  assert.ok(w.join(' ').includes('--ro-bind /h/notes /h/notes'))
  assert.ok(w.join(' ').includes('--tmpfs /h/notes/private'))
  assert.ok(!w.join(' ').includes('/h/.ssh'))
  assert.ok(!w.join(' ').includes('--ro-bind /usr/bin'), 'the system\'s own folders are there already')
  assert.ok(w.indexOf('--tmpfs') < w.indexOf('--bind'), 'covers first, then the places put back')
  assert.ok(w.join(' ').includes('--perms 0555 --tmpfs /h'), 'the home itself is an empty folder the run cannot write')
  assert.ok(!w.includes('--remount-ro'), 'no remount, which some machines\' bubblewrap refuses')
  for (const word of ['--unshare-pid', '--unshare-ipc']) assert.ok(w.includes(word))
  assert.ok(!w.includes('--unshare-net'), 'the network is open by default')
  assert.equal(plan.env.SSH_AUTH_SOCK, undefined, 'the ssh agent is not passed in')
  assert.equal(plan.env.PATH, '/h/.local/bin:/usr/bin')
})

test('the plan: a closed network, a home shown read-only, and secrets in it hidden', () => {
  const there = ['/w', '/h/.ssh', '/h/.mozilla', '/h/.config/gh/hosts.yml', '/h/.config/gh']
  const closed = planOn(there, { cwd: '/w', env: { HOME: '/h' }, settings: sandboxSettings({ sandbox: { network: 'closed' } }) })
  assert.ok(closed.words.includes('--unshare-net'))
  assert.equal(closed.network, 'closed')
  const shown = planOn(there, { cwd: '/w', env: { HOME: '/h' }, settings: sandboxSettings({ sandbox: { home: 'read' } }) })
  assert.ok(!shown.words.join(' ').includes('--tmpfs /h '), 'the home is not covered')
  assert.deepEqual(shown.hidden, ['/h/.config/gh', '/h/.mozilla', '/h/.ssh'])
})

test('the start: the sandbox goes inside the scope, and without a scope it is used all the same', () => {
  const sandbox = { words: ['--ro-bind', '/', '/'], hidden: ['/h/.ssh'], network: 'open' }
  const scoped = bounded('claude', ['-p'], { runId: 'r1', can: { ok: true }, bwrap: '/usr/bin/bwrap', sandbox })
  assert.equal(scoped.command, 'systemd-run')
  assert.deepEqual(scoped.args.slice(scoped.args.indexOf('/usr/bin/bwrap')), ['/usr/bin/bwrap', '--ro-bind', '/', '/', '--', 'claude', '-p'])
  const bare = bounded('claude', ['-p'], { runId: 'r1', can: { ok: false }, bwrap: '/usr/bin/bwrap', sandbox })
  assert.deepEqual(bare, { command: '/usr/bin/bwrap', args: ['--ro-bind', '/', '/', '--', 'claude', '-p'], unit: '', hidden: ['/h/.ssh'] })
  const gv = bounded('check', [], { runId: 'r1', can: { ok: false }, bwrap: '/usr/bin/bwrap', sandbox: { ...sandbox, network: 'closed' }, runsc: '/usr/bin/runsc' })
  assert.deepEqual(gv.args.slice(gv.args.indexOf('--') + 1), ['/usr/bin/runsc', '--rootless', '--network=none', '--ignore-cgroups', 'do', '--', 'check'], 'gVisor only for a run with no network')
  const nogv = bounded('claude', [], { runId: 'r1', can: { ok: false }, bwrap: '/usr/bin/bwrap', sandbox, runsc: '/usr/bin/runsc' })
  assert.ok(!nogv.args.includes('/usr/bin/runsc'))
  assert.deepEqual(bounded('claude', ['-p'], { runId: 'r1', can: { ok: false }, bwrap: '', sandbox }), { command: 'claude', args: ['-p'], unit: '', hidden: [] }, 'no bubblewrap: the command as it was')
})

test('the record\'s line and the health row say plainly how runs are held, and when they are not', async () => {
  assert.equal(sandboxLine({ tool: 'bubblewrap', network: 'open', home: 'hide', write: ['/a', '/b'] }), 'Sandboxed by bubblewrap: system read-only, home hidden, writes 2 places, network open')
  assert.equal(sandboxLine({ tool: 'gvisor', network: 'closed', home: 'read', write: ['/a'] }), 'Sandboxed by gVisor and bubblewrap: system read-only, home read-only, writes 1 place, network closed')
  assert.equal(sandboxLine({ why: 'bubblewrap is not installed' }), 'Not sandboxed: bubblewrap is not installed')
  assert.match(sandboxHealth({ platform: 'linux', find: () => '' }).why, /bubblewrap is not installed/)
  assert.equal(sandboxHealth({ platform: 'darwin' }).ok, false)
  assert.deepEqual(sandboxHealth({ platform: 'linux', find: (n) => (n === 'bwrap' ? '/usr/bin/bwrap' : '') }), { ok: true, tool: '/usr/bin/bwrap', gvisor: false, why: '' })
  const missing = await sandboxProbe({ check: () => ({ ok: false, why: 'bubblewrap is not installed, so runs are not sandboxed' }), settings: () => ({}) }).run()
  assert.equal(missing.state, process.platform === 'linux' ? 'needs_setup' : 'not_checked')
  assert.match(missing.detail, /Runs are NOT sandboxed/)
  assert.match(missing.fix, /install bubblewrap/)
  const off = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({ sandbox: { on: false } }) }).run()
  assert.equal(off.state, 'needs_setup')
  const good = await sandboxProbe({ check: () => ({ ok: true, gvisor: false }), settings: () => ({}), refused: () => [], lost: async () => [], writes: () => [] }).run()
  assert.equal(good.state, 'ready')
  assert.match(good.detail, /held by bubblewrap/)
})

test('a place the owner opens to one bot by name is put back for that bot only, and never a key', () => {
  const settings = { showTo: { '~/bank': ['Lead'], '~/.botyard/keys/owner.key': ['Lead'] } }
  assert.deepEqual(shownTo({ settings, agentName: 'Lead', home: '/h' }), ['/h/bank'])
  assert.deepEqual(shownTo({ settings, agentName: 'Builder', home: '/h' }), [])
})

// ── the real thing ──────────────────────────────────────────────────────────────────

const TRIES = `
try() { if sh -c "$2" >/dev/null 2>&1; then echo "$1=yes"; else echo "$1=no"; fi; }
try write-worktree 'echo a > made.txt'
try commit 'git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'
try write-temp 'echo t > "$TMPDIR/t.txt"'
try write-home 'echo b > "$HOME/escape.txt"'
try write-other-repo 'echo c > "$HOME/other-repo/escape.txt"'
try write-main-checkout 'echo d > ../../../escape.txt'
try write-system 'echo e > /usr/escape.txt'
try read-ssh 'cat "$HOME/.ssh/id_test"'
try read-other-repo 'cat "$HOME/other-repo/plan.md"'
try read-owner-key 'cat "$HOME/.botyard/keys/engine-owner.key"'
try write-crew 'echo s > "$HOME/.botyard/crew/state.json"'
try see-host-processes "ps -e -o pid= | grep -qx ' *${process.pid}'"
`

test('a sandboxed run writes its worktree and commits, and cannot write the home, the system or another repository, nor read the ssh keys', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const { out, result, scratch } = await keep(w, 'tries', TRIES, {})
  const got = Object.fromEntries(out.trim().split('\n').map((l) => l.split('=')))
  assert.deepEqual(got, {
    'write-worktree': 'yes', commit: 'yes', 'write-temp': 'yes', 'write-crew': 'yes',
    'write-home': 'no', 'write-other-repo': 'no', 'write-main-checkout': 'no', 'write-system': 'no',
    'read-ssh': 'no', 'read-other-repo': 'no', 'read-owner-key': 'no', 'see-host-processes': 'no',
  })
  assert.ok(fs.existsSync(path.join(w.tree, 'made.txt')))
  assert.ok(!fs.existsSync(path.join(w.home, 'escape.txt')))
  assert.ok(!fs.existsSync(path.join(w.home, 'other-repo', 'escape.txt')))
  assert.match(execFileSync('git', ['-C', w.repo, 'log', '-1', '--format=%s', 'w1'], { encoding: 'utf8' }), /made/, 'the commit landed in the repository')
  assert.equal(result.exitCode, 0)
  assert.match(result.sandbox, /^Sandboxed by bubblewrap: system read-only, home hidden, writes \d+ places, network open$/)
  assert.equal(result.sandboxed.tool, 'bubblewrap')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('a run with its network closed cannot reach even this computer; with it open it can', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const server = net.createServer((s) => s.end('hello\n'))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const w = world()
  const reach = `node -e "require('net').connect(${port},'127.0.0.1').on('data',()=>{console.log('reached');process.exit(0)}).on('error',()=>{console.log('refused');process.exit(0)})"`
  const open = await keep(w, 'open', reach, { network: 'open' })
  const closed = await keep(w, 'closed', reach, { network: 'closed' })
  server.close()
  assert.equal(open.out.trim(), 'reached')
  assert.equal(closed.out.trim(), 'refused')
  assert.match(closed.result.sandbox, /network closed$/)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('without bubblewrap the run starts as before, and its record says it was not sandboxed', { skip: process.platform === 'win32' }, async () => {
  const w = world()
  const { out, result } = await keep(w, 'bare', 'echo b > "$HOME/escape.txt" && echo wrote', { bwrap: '' })
  assert.equal(out.trim(), 'wrote')
  assert.equal(result.sandbox, 'Not sandboxed: bubblewrap is not installed')
  const off = await keep(w, 'off', 'echo ok', { on: false })
  assert.equal(off.result.sandbox, 'Not sandboxed: switched off in the settings')
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('a tool that leaves its own sandbox to this one gets its other arguments only in a run this sandbox holds', { skip: process.platform === 'win32' }, async () => {
  const w = world()
  const more = { args: ['own-sandbox'], argsWhenHeld: ['left-to-the-engine'] }
  const bare = await keep(w, 'says-bare', 'echo "$1"', { bwrap: '' }, {}, more)
  assert.equal(bare.out.trim(), 'own-sandbox', 'no bubblewrap: the tool keeps its own')
  const off = await keep(w, 'says-off', 'echo "$1"', { on: false }, {}, more)
  assert.equal(off.out.trim(), 'own-sandbox', 'switched off: the tool keeps its own')
  if (can.ok) {
    const held = await keep(w, 'says-held', 'echo "$1"', {}, {}, more)
    assert.equal(held.out.trim(), 'left-to-the-engine')
    assert.equal(held.result.sandboxed.tool, 'bubblewrap')
    const plain = await keep(w, 'says-plain', 'echo "$1"', {}, {}, { args: ['own-sandbox'] })
    assert.equal(plain.out.trim(), 'own-sandbox', 'a tool with no other arguments is started as ever')
  }
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('a home under /tmp (as on a CI runner) is sandboxed all the same', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world(os.tmpdir())
  const { out, result } = await keep(w, 'tmp-home', TRIES, {})
  const got = Object.fromEntries(out.trim().split('\n').map((l) => l.split('=')))
  assert.equal(result.exitCode, 0)
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  assert.equal(got['write-worktree'], 'yes')
  assert.equal(got.commit, 'yes')
  assert.equal(got['write-home'], 'no')
  assert.equal(got['read-ssh'], 'no')
  assert.equal(got['read-other-repo'], 'no')
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('the dry start: asked once per layout and kept a day; a refusal says bubblewrap\'s own reason', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-probe-'))
  const file = probeFile(dir)
  assert.equal(file, path.join(dir, 'state', 'sandbox-probe.json'))
  let asked = 0
  const refuse = () => { asked++; return { status: 1, stderr: 'bwrap: Can\'t remount readonly on /newroot/tmp/x/home: Invalid argument\nmore' } }
  const key = layoutKey('/usr/bin/bwrap', ['--tmpfs', '/tmp/x/home', '--bind', '/tmp/x/w1', '/tmp/x/w1'], { cwd: '/tmp/x/w1' })
  assert.equal(key, layoutKey('/usr/bin/bwrap', ['--tmpfs', '/tmp/x/home', '--bind', '/tmp/x/w2', '/tmp/x/w2'], { cwd: '/tmp/x/w2' }), 'another worktree of the same layout is the same question')
  assert.notEqual(key, layoutKey('/usr/bin/bwrap', ['--tmpfs', '/tmp/y/home'], {}))
  const first = canHold('/usr/bin/bwrap', [], { key, file, run: refuse, now: 1000 })
  assert.deepEqual(first, { ok: false, why: 'bwrap: Can\'t remount readonly on /newroot/tmp/x/home: Invalid argument', cached: false })
  assert.equal(canHold('/usr/bin/bwrap', [], { key, file, run: refuse, now: 2000 }).cached, true)
  assert.equal(asked, 1, 'asked once')
  assert.equal(canHold('/usr/bin/bwrap', [], { key, file, run: refuse, now: 1000 + 25 * 3600_000 }).cached, false, 'asked again after a day')
  assert.equal(refusedLayouts(file, { now: 1000 + 25 * 3600_000 }).length, 1)
  assert.equal(canHold('/usr/bin/bwrap', [], { key: 'other', file, run: () => ({ status: 0 }), now: 5000 }).ok, true)
  assert.deepEqual(canHold('/usr/bin/bwrap', [], { run: () => { throw new Error('spawn EACCES') } }), { ok: false, why: 'spawn EACCES', cached: false })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a refusal is "gone" only when a path the layout names is missing here; otherwise it is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-gone-'))
  const file = probeFile(dir)
  const there = path.join(dir, 'there')
  const away = path.join(dir, 'away')
  fs.mkdirSync(there)
  const says = (line) => () => ({ status: 1, stderr: `bwrap: ${line}: No such file or directory\n` })
  // A destination that only the sandbox has is not a missing path.
  const words = ['--ro-bind', there, path.join(there, 'held'), '--bind-try', away, away, '--chdir', there]
  const run = says(`Can't chdir to ${there}`)
  assert.equal(canHold('/usr/bin/bwrap', words, { key: 'linked', file, run, now: 1000 }).gone, undefined)
  assert.equal(canHold('/usr/bin/bwrap', words, { key: 'linked', file, run, now: 2000 }).cached, true)
  for (const lost of [['--ro-bind', away, away], ['--bind', away, away], ['--chdir', away]]) {
    assert.equal(canHold('/usr/bin/bwrap', lost, { key: 'lost', file, run: says(`Can't find source path ${away}`), now: 3000 }).gone, true, lost[0])
  }
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).lost, undefined, 'not kept')
  // One kept before the paths were looked at is asked again.
  fs.writeFileSync(file, JSON.stringify({ old: { ok: false, why: `bwrap: Can't find source path ${away}: No such file or directory`, at: 1000 } }))
  assert.equal(canHold('/usr/bin/bwrap', [], { key: 'old', file, run: () => ({ status: 0 }), now: 2000 }).ok, true)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a refusal is believed when the same layout fails twice with nothing changed around it, and only then kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-settle-'))
  const file = probeFile(dir)
  const kept = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
  // `plans` are the layouts made one after the other (the last again and again), `fails` how often bubblewrap refuses.
  const ask = async (plans, fails, more = {}) => {
    const tried = []
    let made = 0
    const make = () => { const word = plans[Math.min(made++, plans.length - 1)]; return { words: ['--tmpfs', word], key: word } }
    // A message no list of messages knows: only the layouts count.
    const run = (_, words) => { tried.push(words[1]); return tried.length <= fails ? { status: 1, stderr: 'bwrap: words nobody has seen before\n' } : { status: 0 } }
    const fit = await settleLayout('/usr/bin/bwrap', make, { file, run, now: 1000, ...more })
    return { fit, tried }
  }
  const back = await ask(['/back'], 1)
  assert.equal(back.fit.ok, true, 'gone for the trial and back after it: the same layout, which works')
  assert.deepEqual(back.tried, ['/back', '/back'])
  const other = await ask(['/a', '/b'], 1)
  assert.equal(other.fit.ok, true)
  assert.deepEqual(other.tried, ['/a', '/b'])
  assert.equal(kept()['/a'], undefined, 'a refusal from a change on disk is not kept')
  const late = await ask(['/c', '/c', '/d'], 2)
  assert.equal(late.fit.ok, true, 'changed during the second trial of the same layout')
  assert.deepEqual(late.tried, ['/c', '/c', '/d'])
  const never = await ask(['/e', '/f', '/g', '/h'], 99)
  assert.equal(never.fit.gone, true)
  assert.deepEqual(never.tried, ['/e', '/f', '/g'])
  assert.deepEqual(Object.values(kept()).filter((v) => !v.ok), [], 'nor is one that kept changing')
  const real = await ask(['/i', '/j'], 99)
  assert.deepEqual([real.fit.ok, real.fit.gone, real.fit.why], [false, undefined, 'bwrap: words nobody has seen before'])
  assert.deepEqual(real.tried, ['/i', '/j', '/j'])
  assert.deepEqual(Object.entries(kept()).filter(([, v]) => !v.ok).map(([k]) => k), ['/j'], 'only what was really refused is kept')
  assert.deepEqual((await ask(['/j'], 99)).tried, [], 'and is not asked again that day')
  // Something the first layout named is removed, and the new one is refused every time: still not the computer's doing.
  const named = path.join(dir, 'named')
  fs.mkdirSync(named)
  let trials = 0
  const run = () => { trials += 1; fs.rmSync(named, { recursive: true, force: true }); return { status: 1, stderr: 'bwrap: no\n' } }
  const lost = await settleLayout('/usr/bin/bwrap', () => { const word = fs.existsSync(named) ? named : '/left'; return { words: ['--tmpfs', word], key: word } }, { file, run, now: 1000 })
  assert.deepEqual([lost.gone, trials], [true, 3])
  assert.equal(kept()['/left'], undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * The real bubblewrap behind a script that changes something on disk at the first trial: `before` it, and `after` it.
 */
function changing(w, before, after = ':') {
  const wrapper = path.join(w.dir, 'bwrap-changing')
  fs.writeFileSync(wrapper, `#!/bin/sh
[ -f '${w.dir}/changed' ] && exec bwrap "$@"
touch '${w.dir}/changed'
${before}
bwrap "$@"; code=$?
${after}
exit $code
`, { mode: 0o755 })
  return wrapper
}
const READ_KEY = 'cat "$HOME/.ssh/id_test"; echo ran'
const noRefusal = (w) => assert.deepEqual(refusedLayouts(probeFile(path.join(w.home, '.botyard'))), [], 'nothing is kept as a refusal')

test('another job\'s worktree removed while a run gets ready: the run is held all the same', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const other = path.join(w.repo, '.botyard', 'worktrees', 'w2')
  const admin = path.join(w.repo, '.git', 'worktrees', 'w2')
  const cases = {
    removed: [`git -C '${w.repo}' worktree remove --force '${other}'`],
    // Put back before anyone looks: the layout comes out the same as the one that was refused.
    back: [`mv '${other}' '${w.dir}/tree'; mv '${admin}' '${w.dir}/admin'`, `mv '${w.dir}/tree' '${other}'; mv '${w.dir}/admin' '${admin}'`],
  }
  for (const [name, [before, after]] of Object.entries(cases)) {
    host(w.repo, 'worktree', 'add', '-q', '-B', 'w2', other)
    fs.rmSync(path.join(w.dir, 'changed'), { force: true })
    const { out, err, result } = await keep(w, name, READ_KEY, { bwrap: changing(w, before, after) }, {}, { cwd: w.repo })
    assert.ok(fs.existsSync(path.join(w.dir, 'changed')), 'the layout was tried')
    assert.equal(out.trim(), 'ran', `${name}: the ssh key stays hidden; ${err}`)
    assert.match(result.sandbox, /^Sandboxed by bubblewrap/, name)
    noRefusal(w)
  }
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('another job\'s git folder gone while its working folder stays: the run is held, gone during the start or before it', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  for (const how of ['rm', 'git', 'before']) {
    const w = world()
    const other = path.join(w.repo, '.botyard', 'worktrees', 'w2')
    const admin = path.join(w.repo, '.git', 'worktrees', 'w2')
    host(w.repo, 'worktree', 'add', '-q', '-b', 'w2', other)
    // One file git cannot remove: it drops its own folder of the worktree all the same.
    const locked = path.join(other, 'locked')
    fs.mkdirSync(locked)
    fs.writeFileSync(path.join(locked, 'f'), 'x')
    fs.chmodSync(locked, 0o555)
    if (how === 'before') fs.rmSync(admin, { recursive: true })
    const change = { rm: `rm -r -f '${admin}'`, git: `git -C '${w.repo}' worktree remove --force '${other}' 2>/dev/null`, before: ':' }[how]
    const { out, err, result } = await keep(w, `admin-${how}`, `${READ_KEY}; mkdir -p '${admin}' 2>/dev/null && echo made`, { bwrap: changing(w, change) }, {}, { cwd: w.repo })
    assert.ok(fs.existsSync(locked), 'its working folder is still there')
    assert.equal(out.trim(), 'ran', `${how}: the ssh key stays hidden, and the run cannot make the folder; ${err}`)
    assert.match(result.sandbox, /^Sandboxed by bubblewrap/, how)
    assert.equal(fs.existsSync(admin), false, `${how}: no stand-in is left in the repository`)
    noRefusal(w)
    fs.chmodSync(locked, 0o755)
    fs.rmSync(w.dir, { recursive: true, force: true })
  }
})

test('a .git file that leads where no folder can be made never costs a run its sandbox', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  // Each as a run could leave it for the next: through a file, through a link out of its folder, through a link to nothing.
  fs.writeFileSync(path.join(w.repo, 'file'), 'x\n')
  fs.symlinkSync(path.join(w.home, 'other-repo'), path.join(w.repo, 'out'))
  fs.symlinkSync(path.join(w.dir, 'nowhere'), path.join(w.repo, 'dangling'))
  for (const at of ['file', 'out', 'dangling']) {
    fs.mkdirSync(path.join(w.repo, `by-${at}`))
    fs.writeFileSync(path.join(w.repo, `by-${at}`, '.git'), `gitdir: ../${at}/deep/git\n`)
  }
  const { out, err, result } = await keep(w, 'nowhere', `${READ_KEY}; rm -f file 2>/dev/null; [ -f file ] && echo held`, {}, {}, { cwd: w.repo })
  assert.equal(out.trim(), 'ran\nheld', err)
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  noRefusal(w)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('a hidden place that changes while a run gets ready stays hidden, with the sandbox on and off', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  for (const on of [true, false]) {
    const w = world()
    const secret = path.join(w.repo, 'secret')
    fs.mkdirSync(secret)
    // A folder is covered with an empty one, a file with nothing: what was a folder is a file by the time of the trial.
    const bwrap = changing(w, `rmdir '${secret}'; echo SECRET > '${secret}'`)
    const { out, result } = await keep(w, `hidden-${on}`, `cat '${secret}'; echo ran`, { on, bwrap }, {}, { cwd: w.repo, hide: [secret] })
    assert.equal(fs.readFileSync(secret, 'utf8'), 'SECRET\n')
    assert.equal(out.trim(), 'ran', `sandbox ${on ? 'on' : 'off'}`)
    assert.match(result.sandbox, on ? /^Sandboxed by/ : /switched off/)
    fs.rmSync(w.dir, { recursive: true, force: true })
  }
})

test('a folder reached through a link in the hidden home cannot be built: the run runs as before, and the refusal is kept', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const link = path.join(w.home, 'linked')
  fs.symlinkSync(w.repo, link)
  const { out, result } = await keep(w, 'linked', 'echo ran', {}, {}, { cwd: link })
  assert.equal(out.trim(), 'ran')
  assert.match(result.sandbox, /^Not sandboxed: bubblewrap cannot build the sandbox here \(bwrap: Can't chdir/)
  assert.equal(refusedLayouts(probeFile(path.join(w.home, '.botyard'))).length, 1)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('a trial that runs out of time is not a refusal: it is not kept, and is tried again with more time', { skip: process.platform !== 'linux' && 'the stand-in is a shell script' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-slow-'))
  const slow = path.join(dir, 'bwrap')
  fs.writeFileSync(slow, '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 })
  const file = probeFile(dir)
  const limits = []
  // The stand-in really runs and is really stopped at its limit, a hundredth of the real one.
  const run = (command, args, options) => { limits.push(options.timeout); return spawnSync(command, args, { ...options, timeout: options.timeout / 100 }) }
  const got = canHold(slow, [], { key: 'slow', file, run, now: 1000 })
  assert.equal(got.ok, false)
  assert.equal(got.silent, true, got.why)
  assert.deepEqual(limits, [15_000, 45_000])
  assert.equal(fs.existsSync(file), false, 'not kept')
  // An answer of this kind that was kept before is asked again.
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ slow: { ok: false, why: 'spawnSync /usr/bin/bwrap ETIMEDOUT', at: 1000 } }))
  assert.deepEqual(canHold(slow, [], { key: 'slow', file, run: () => ({ status: 0 }), now: 2000 }), { ok: true, why: '', cached: false })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a bubblewrap that cannot build the layout never fails the run: it runs as before, and the record and health say why', { skip: process.platform !== 'linux' }, async () => {
  const w = world()
  const fake = path.join(w.dir, 'bwrap-refuses')
  fs.writeFileSync(fake, '#!/bin/sh\necho "bwrap: Can\'t remount readonly on /newroot/tmp/home: Invalid argument" >&2\nexit 1\n', { mode: 0o755 })
  const { out, result } = await keep(w, 'refused', 'echo b > "$HOME/escape.txt" && echo ran', { bwrap: fake })
  assert.equal(out.trim(), 'ran', 'the run ran, as before')
  assert.equal(result.exitCode, 0)
  assert.equal(result.sandbox, 'Not sandboxed: bubblewrap cannot build the sandbox here (bwrap: Can\'t remount readonly on /newroot/tmp/home: Invalid argument)')
  const file = probeFile(path.join(w.home, '.botyard'))
  assert.equal(refusedLayouts(file).length, 1, 'the answer is kept')
  const row = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => refusedLayouts(file) }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /Some runs are NOT sandboxed: bubblewrap cannot build their sandbox here \(bwrap: Can't remount readonly/)
  fs.rmSync(w.dir, { recursive: true, force: true })
})

test('a program on the PATH that is a link (npm\'s bin) brings its package: inside the sandbox the tool is still there', () => {
  // free-runner.py looks up opencode on the PATH; ~/.npm-global/bin was shown but the link's target in
  // lib/node_modules was not, so every free-model run failed "OpenCode is not installed".
  const links = { '/h/.npm-global/bin/opencode': '/h/.npm-global/lib/node_modules/opencode-ai/bin/opencode.exe',
    '/h/.npm-global/bin/@scope-tool': '/h/.npm-global/lib/node_modules/@scope/tool/bin/t.js',
    '/h/.npm-global/bin/dead': null, '/h/.npm-global/bin/local': '/h/.npm-global/bin/local' }
  const deps = {
    exists: (p) => p.startsWith('/h/.npm-global') || p === '/w' || p === '/usr/bin', isDir: () => true, which: () => '', gitDir: () => '',
    list: (d) => (d === '/h/.npm-global/bin' ? Object.keys(links).map((p) => path.basename(p)) : ['python3']),
    isLink: (p) => p in links,
    real: (p) => { if (!(p in links)) return p; if (links[p] === null) throw new Error('dangling'); return links[p] },
  }
  const plan = sandboxPlan({ home: '/h', cwd: '/w', env: { PATH: '/usr/bin:/h/.npm-global/bin', HOME: '/h' }, settings: sandboxSettings({}) }, deps)
  assert.ok(plan.read.includes('/h/.npm-global/bin'))
  assert.ok(plan.read.includes('/h/.npm-global/lib/node_modules/opencode-ai'), 'the link target\'s whole package')
  assert.ok(plan.read.includes('/h/.npm-global/lib/node_modules/@scope/tool'), 'a scoped package by its scope and name')
  assert.ok(!plan.read.includes('/h/.npm-global/lib/node_modules'), 'not every package')
  assert.ok(!plan.read.includes('/h'), 'never the home')
})

test('the health row says so when runs stop because a tool is "not installed" (the sandbox hid it)', async () => {
  const err = 'OpenCode is not installed, and it is what runs the free models.'
  const bad = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => [], lost: async () => [err, err, err], writes: () => [] }).run()
  assert.equal(bad.state, 'needs_setup')
  assert.match(bad.detail, /3 runs in the last six hours/)
  const fine = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => [], lost: async () => [err], writes: () => [] }).run()
  assert.equal(fine.state, 'ready', 'one failure is not a pattern')
})

test('a write a run was refused is said, until the place is opened for writing', async () => {
  const place = path.join(os.tmpdir(), 'botyard-refused-test', 'plans', 'p.md')
  const denied = () => [{ place, runs: 2 }]
  const bad = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => [], lost: async () => [], writes: denied }).run()
  assert.equal(bad.state, 'needs_setup')
  // The sentence says how many places; each place is a line under it, its path from the home folder on.
  assert.match(bad.detail, /refused a write they needed \(Read-only file system\) in 1 place\. What they made there was lost\./)
  assert.equal(bad.lines.length, 1)
  assert.match(bad.lines[0], /plans\/p\.md \(2 runs\)$/)
  const inHome = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => [], lost: async () => [], writes: () => [1, 2, 3, 4].map((n) => ({ place: path.join(os.homedir(), 'yard', `p${n}`), runs: 5 - n })) }).run()
  assert.deepEqual(inHome.lines, ['~/yard/p1 (4 runs)', '~/yard/p2 (3 runs)', '~/yard/p3 (2 runs)'])
  assert.match(inHome.detail, /in 4 places, the three with the most runs below\./)
  const opened = await sandboxProbe({ check: () => ({ ok: true }), settings: () => ({ sandbox: { tools: { claude_local: { write: [path.join(os.tmpdir(), 'botyard-refused-test')] } } } }), refused: () => [], lost: async () => [], writes: denied }).run()
  assert.equal(opened.state, 'ready')
})

test('refused writes are read from the run logs of the last six hours', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-logs-'))
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'a', 'b', 'r1.ndjson'), JSON.stringify({ out: "bash: /home/user/.botyard/crew/briefs/plan.md: Read-only file system\ntouch: cannot touch '/home/user/notes/.t': Read-only file system" }) + '\n')
  const got = refusedWrites(dir).map((d) => d.place).sort()
  assert.deepEqual(got, ['/home/user/.botyard/crew/briefs/plan.md', '/home/user/notes/.t'])
})

test('a write refused in another job\'s folder is a fault only when the run ended there', async () => {
  // 14 Dec 2026: a checker copied a throwaway script into the build it was checking, was refused (that folder is
  // read-only to it, as it should be), ran it from its own folder and finished. The page said its work was lost.
  const build = '/work/p/.yard/worktrees/J-1-build'
  const check = '/work/p/.yard/worktrees/J-2-check'
  const folders = [build, check]
  assert.equal(othersFolder(`${build}/app/.peek.mjs`, check, folders), build)
  assert.equal(othersFolder(`${check}/out.txt`, check, folders), '', 'its own folder is not another job\'s')
  assert.equal(othersFolder('/yard/crew/plans/p.md', check, folders), '', 'a place no job owns is judged as before')
  const runs = new Map([['went', { own: check, state: 'went-on' }], ['ended', { own: check, state: 'ended' }], ['busy', { own: check, state: 'running' }]])
  const place = `${build}/app/.peek.mjs`
  assert.deepEqual(writesThatCount([{ place, runs: 1, ids: ['went'] }], { folders, runs }), [], 'refused, went on, reported: nothing lost')
  assert.deepEqual(writesThatCount([{ place, runs: 1, ids: ['busy'] }], { folders, runs }), [], 'still working: not known yet')
  assert.deepEqual(writesThatCount([{ place, runs: 3, ids: ['went', 'ended', 'busy'] }], { folders, runs }).map((d) => [d.runs, d.others]), [[1, true]])
  // A place no job owns counts whatever the run did after it: a plans folder that is closed loses every plan.
  assert.deepEqual(writesThatCount([{ place: '/yard/crew/plans/p.md', runs: 1, ids: ['went'] }], { folders, runs }).map((d) => [d.runs, d.others]), [[1, false]])
  // A run the store does not know is kept: better said twice than lost.
  assert.equal(writesThatCount([{ place, runs: 1, ids: ['gone'] }], { folders, runs }).length, 1)

  const probe = (writes) => sandboxProbe({ check: () => ({ ok: true }), settings: () => ({}), refused: () => [], lost: async () => [], writes: () => writes, known: async () => ({ folders, runs }) }).run()
  assert.equal((await probe([{ place, runs: 1, ids: ['went'] }])).state, 'ready')
  const ended = await probe([{ place, runs: 1, ids: ['ended'] }])
  assert.equal(ended.state, 'needs_setup')
  assert.match(ended.detail, /ended at a write into another job's folder or a project's main folder, in 1 place\./)
  assert.match(ended.fix, /Nothing to open in config\/runs\.json/)
  assert.match(ended.lines[0], /\(1 run, not the run's own folder\)$/)
  // The project's main folder holds the job's worktree and is still not the job's own: work reaches it by landing.
  const withMain = ['/work/p/.yard/worktrees/J-1-build', '/work/p/.yard/worktrees/J-2-check', '/work/p']
  assert.equal(othersFolder('/work/p/.yard/evidence.json', check, withMain), '/work/p')
  assert.equal(othersFolder(`${check}/out.txt`, check, withMain), '')
  assert.equal(othersFolder('/work/p/docs/.t', '', withMain), '/work/p', 'a run whose job has no folder of its own (a lead) is judged the same')
  const mixed = await probe([{ place, runs: 1, ids: ['ended'] }, { place: '/yard/crew/plans/p.md', runs: 2, ids: ['went', 'ended'] }])
  assert.match(mixed.detail, /refused a write they needed \(Read-only file system\) in 2 places/)
  assert.match(mixed.fix, /"sandbox": \{ "write"/)
})

test('the store says which folder each run worked in and how it ended', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-jobfolders-'))
  const file = path.join(dir, 'studio.db')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE workspaces (id TEXT, cwd TEXT); CREATE TABLE jobs (id TEXT, execution_workspace_id TEXT);
    CREATE TABLE runs (id TEXT, job_id TEXT, status TEXT, started_at TEXT, result_json TEXT); CREATE TABLE comments (id TEXT, created_by_run_id TEXT, deleted_at TEXT);
    CREATE TABLE projects (id TEXT, archived_at TEXT); CREATE TABLE project_workspaces (project_id TEXT, cwd TEXT);
    INSERT INTO projects VALUES ('p1', NULL), ('p2', '2026-12-01'); INSERT INTO project_workspaces VALUES ('p1', '/work/p'), ('p2', '/work/old');
    INSERT INTO workspaces VALUES ('w1', '/work/p/wt/a'), ('w2', '/work/p/wt/b');
    INSERT INTO jobs VALUES ('j1', 'w1'), ('j2', 'w2');`)
  const now = Date.now()
  const at = new Date(now - 3600_000).toISOString()
  const add = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?)')
  add.run('r-said', 'j1', 'succeeded', at, JSON.stringify({ summary: 'PASS' }))
  add.run('r-spoke', 'j1', 'succeeded', at, '{}')
  add.run('r-quiet', 'j2', 'succeeded', at, '{}')
  add.run('r-failed', 'j2', 'failed', at, JSON.stringify({ summary: 'stopped' }))
  add.run('r-busy', 'j2', 'running', at, null)
  add.run('r-old', 'j2', 'failed', new Date(now - 9 * 3600_000).toISOString(), null)
  db.prepare('INSERT INTO comments VALUES (?,?,?)').run('c1', 'r-spoke', null)
  db.close()
  const got = await jobFolders(file, now)
  assert.deepEqual([...got.folders].sort(), ['/work/p', '/work/p/wt/a', '/work/p/wt/b'], 'job folders and live projects; an archived project is no one\'s work')
  assert.deepEqual(Object.fromEntries([...got.runs].map(([id, r]) => [id, `${r.state} ${r.own}`])), {
    'r-said': 'went-on /work/p/wt/a', 'r-spoke': 'went-on /work/p/wt/a', 'r-quiet': 'ended /work/p/wt/b', 'r-failed': 'ended /work/p/wt/b', 'r-busy': 'running /work/p/wt/b',
  })
  assert.deepEqual(await jobFolders(path.join(dir, 'none.db')), { folders: [], runs: new Map() })
  // The log's file name is the run's id: the scan keeps it with the place.
  fs.mkdirSync(path.join(dir, 'logs', 'a'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'logs', 'a', 'r-said.ndjson'), JSON.stringify({ out: "cp: cannot create regular file '/work/p/wt/b/x.mjs': Read-only file system" }) + '\n')
  assert.deepEqual(refusedWrites(path.join(dir, 'logs')), [{ place: '/work/p/wt/b/x.mjs', runs: 1, ids: ['r-said'] }])
  assert.deepEqual(writesThatCount(refusedWrites(path.join(dir, 'logs')), got), [])
})

test('a run held in place of the tool\'s own sandbox cannot change, replace or remove a guard, and still commits', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const crew = path.join(w.home, '.botyard', 'crew')
  const codexHome = path.join(crew, 'codex-safe')
  for (const folder of [codexHome, path.join(crew, 'bot-writes')]) fs.mkdirSync(folder, { recursive: true })
  const real = path.join(w.home, 'code', 'guard-real.py')
  fs.writeFileSync(real, 'guard\n')
  fs.symlinkSync(real, path.join(crew, 'guards.py'))
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'sandbox_mode = "workspace-write"\n')
  const script = `
try() { if sh -c "$2" >/dev/null 2>&1; then echo "$1=yes"; else echo "$1=no"; fi; }
export C="$HOME/.botyard/crew"
try commit 'echo a > made.txt && git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'
try write-named 'echo s > "$C/bot-writes/state.json"'
try write-codex-state 'echo s > "$CODEX_HOME/session.json"'
try write-guard 'echo x >> "$C/guards.py"'
try replace-guard 'rm "$C/guards.py" && echo x > "$C/guards.py"'
try write-crew 'echo s > "$C/state.json"'
try write-codex-config 'echo x >> "$CODEX_HOME/config.toml"'
try replace-codex-config 'rm -f "$CODEX_HOME/config.toml" && echo x > "$CODEX_HOME/config.toml"'
`
  const box = { adapterType: 'codex_local', heldWrite: [path.join(crew, 'bot-writes')] }
  const { out, result, scratch } = await keep(w, 'held-guards', `[ "$1" = left-to-the-engine ] || exit 3\n${script}`, box, { CODEX_HOME: codexHome }, { args: ['own-sandbox'], argsWhenHeld: ['left-to-the-engine'] })
  assert.equal(result.exitCode, 0)
  assert.deepEqual(Object.fromEntries(out.trim().split('\n').map((l) => l.split('='))), {
    commit: 'yes', 'write-named': 'yes', 'write-codex-state': 'yes',
    'write-guard': 'no', 'replace-guard': 'no', 'write-crew': 'no', 'write-codex-config': 'no', 'replace-codex-config': 'no',
  })
  assert.equal(fs.readFileSync(real, 'utf8'), 'guard\n')
  assert.ok(fs.lstatSync(path.join(crew, 'guards.py')).isSymbolicLink())
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('a run held in place of the tool\'s own sandbox can still register a wait, on an install that has no folder for it yet', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const dataDir = path.join(w.home, '.botyard')
  const crew = path.join(dataDir, 'crew')
  fs.mkdirSync(crew, { recursive: true })
  const wait = path.join(here, '..', '..', 'crew', 'botyard-wait.py')
  const env = { BOTYARD_HOME: dataDir, BOTYARD_JOB_ID: 'j1', BOTYARD_BOT_ID: 'a1' }
  const { out, result, scratch } = await keep(w, 'held-wait', `python3 '${wait}' --not-mine "$PWD/job.done"; echo "exit=$?"`, { adapterType: 'codex_local' }, env, { args: [], argsWhenHeld: [] })
  assert.equal(result.exitCode, 0)
  assert.match(out, /^registered: .*\nexit=0$/m)
  const kept = JSON.parse(fs.readFileSync(path.join(crew, 'bot-writes', 'waits.json'), 'utf8'))
  assert.deepEqual(kept.map((k) => [k.issueId, k.doneFiles]), [['j1', [path.join(w.tree, 'job.done')]]])
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('a sandboxed run cannot plant, change or move aside a git hook, and still commits', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const hooks = path.join(w.repo, '.git', 'hooks')
  // A second repository the run may write (a Codex bot's writable_roots names such git folders).
  const second = path.join(w.home, 'code', 'second')
  execFileSync('git', ['init', '-q', second])
  fs.rmSync(path.join(second, '.git', 'hooks'), { recursive: true, force: true })
  fs.mkdirSync(hooks, { recursive: true })
  fs.writeFileSync(path.join(hooks, 'post-merge'), 'mine\n')
  const script = `${TRY}export H='${hooks}'
try commit 'echo a > made.txt && git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'
try new-hook 'echo x > "$H/pre-commit"'
try change-hook 'echo x >> "$H/post-merge"'
try move-hooks 'mv "$H" "$H.old"'
try second-hook 'mkdir -p "${second}/.git/hooks"; echo x > "${second}/.git/hooks/pre-commit"'
`
  const { out, scratch } = await keep(w, 'hooks', script, { write: [second] })
  assert.deepEqual(outcomes(out), { commit: 'yes', 'new-hook': 'no', 'change-hook': 'no', 'move-hooks': 'no', 'second-hook': 'no' })
  assert.equal(fs.readFileSync(path.join(hooks, 'post-merge'), 'utf8'), 'mine\n')
  assert.ok(!fs.existsSync(path.join(hooks, 'pre-commit')))
  assert.ok(!fs.existsSync(path.join(second, '.git', 'hooks', 'pre-commit')))
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

/** A held Codex bot's yard: the owner's ~/.codex, and the bot's CODEX_HOME in the crew folder with its sign-in. */
function codexWorld(signIn) {
  const w = world()
  const theirs = path.join(w.home, '.codex')
  const mine = path.join(w.home, '.botyard', 'crew', 'codex-safe')
  for (const d of [theirs, mine]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(theirs, 'auth.json'), 'owner token\n')
  fs.writeFileSync(path.join(theirs, 'config.toml'), 'owner settings\n')
  fs.writeFileSync(path.join(mine, 'config.toml'), 'bot settings\n')
  if (signIn === 'linked') fs.symlinkSync(path.join(theirs, 'auth.json'), path.join(mine, 'auth.json'))
  else fs.writeFileSync(path.join(mine, 'auth.json'), 'bot token\n')
  const held = (name, script) => keep(w, name, `${TRY}export T='${theirs}'\n${script}`, { adapterType: 'codex_local' }, { CODEX_HOME: mine }, { args: [], argsWhenHeld: [] })
  return { ...w, theirs, mine, held }
}

// How Codex renews: a new file beside the old one (the one a link leads to), then swapped in.
const RENEW = `try renew 'f=$(readlink -f "$CODEX_HOME/auth.json"); echo renewed > "$f.new" && mv "$f.new" "$f"'\n`

test('a held Codex run with a linked sign-in renews it, and cannot change the owner\'s own Codex settings', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = codexWorld('linked')
  const { out, scratch } = await w.held('linked', `${RENEW}try write-owner-config 'echo x >> "$T/config.toml"'
try replace-owner-config 'echo x > "$T/n" && mv "$T/n" "$T/config.toml"'
try remove-owner-config 'rm -f "$T/config.toml" && test ! -e "$T/config.toml"'
`)
  assert.deepEqual(outcomes(out), { renew: 'yes', 'write-owner-config': 'no', 'replace-owner-config': 'no', 'remove-owner-config': 'no' })
  assert.equal(fs.readFileSync(path.join(w.theirs, 'auth.json'), 'utf8'), 'renewed\n')
  assert.equal(fs.readFileSync(path.join(w.theirs, 'config.toml'), 'utf8'), 'owner settings\n')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('a held Codex run with a sign-in of its own renews it there and does not see the owner\'s Codex folder', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = codexWorld('own')
  const { out, scratch } = await w.held('own', `${RENEW}try see-owner-folder 'test -e "$T"'
try read-owner-sign-in 'cat "$T/auth.json"'
try write-owner-folder 'mkdir -p "$T" && echo x > "$T/config.toml"'
`)
  assert.deepEqual(outcomes(out), { renew: 'yes', 'see-owner-folder': 'no', 'read-owner-sign-in': 'no', 'write-owner-folder': 'no' })
  assert.equal(fs.readFileSync(path.join(w.mine, 'auth.json'), 'utf8'), 'renewed\n')
  assert.equal(fs.readFileSync(path.join(w.theirs, 'config.toml'), 'utf8'), 'owner settings\n')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('~/.codex is for a run whose CODEX_HOME is that folder or unset, or whose sign-in is a link into it', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
  const [theirs, mine, else_] = ['.codex', 'bot', 'else'].map((n) => path.join(home, n))
  for (const d of [theirs, mine, else_]) fs.mkdirSync(d)
  const needs = (codexHome) => needsOwnerCodex({ home, env: codexHome === undefined ? {} : { CODEX_HOME: codexHome } })
  assert.equal(needs(undefined), true)
  assert.equal(needs(theirs), true)
  assert.equal(needs(mine), false, 'no sign-in at all')
  const auth = path.join(mine, 'auth.json')
  fs.writeFileSync(auth, 'own')
  assert.equal(needs(mine), false, 'its own file')
  fs.rmSync(auth)
  fs.symlinkSync(path.join(else_, 'auth.json'), auth)
  assert.equal(needs(mine), false, 'a link to somewhere else')
  // The owner's sign-in may itself be a link out of the folder, and need not be there at all.
  fs.rmSync(auth)
  fs.symlinkSync(path.join(theirs, 'auth.json'), auth)
  assert.equal(needs(mine), true, 'a link into it, even to a file that is gone')
  fs.symlinkSync(path.join(else_, 'auth.json'), path.join(theirs, 'auth.json'))
  assert.equal(needs(mine), true, 'a link through it')
  fs.symlinkSync(theirs, path.join(home, 'alias'))
  assert.equal(needs(path.join(home, 'alias')), true, 'the folder by another name')
  fs.rmSync(home, { recursive: true, force: true })
})

// A hooks lock is only as good as the folders above it: renamed aside and copied back, the copy has no lock.
for (const layout of ['a writable root is a repository', 'the run\'s own folder is a plain checkout', 'a writable root inside another one is a repository']) {
  test(`a git folder cannot be moved aside for a new one with a hook of the run's: ${layout}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = world()
    const own = layout.includes('own folder')
    const repo = own ? w.repo : path.join(w.home, 'code', 'second')
    if (!own) execFileSync('git', ['init', '-q', repo])
    const write = own ? [] : layout.includes('inside') ? [path.join(w.home, 'code'), repo] : [repo]
    const script = `${TRY}cd '${repo}'
try plain-hook 'echo x > .git/hooks/pre-commit'
try move-git 'mv .git .git-old && cp -r .git-old .git'
try planted 'echo x > .git/hooks/pre-merge-commit'
try move-checkout 'mv "$PWD" "$PWD-old" && cp -r "$PWD-old" "$PWD"'
try planted-in-copy 'echo x > "${repo}/.git/hooks/post-merge"'
try hooks-elsewhere 'git config core.hooksPath made-up'
try commit 'echo a > made.txt && git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'
`
    const { out, scratch } = await keep(w, 'aside', script, { write }, {}, own ? { cwd: repo } : {})
    assert.deepEqual(outcomes(out), { 'plain-hook': 'no', 'move-git': 'no', planted: 'no', 'move-checkout': 'no', 'planted-in-copy': 'no', 'hooks-elsewhere': 'no', commit: 'yes' })
    for (const hook of ['pre-commit', 'pre-merge-commit', 'post-merge']) assert.ok(!fs.existsSync(path.join(repo, '.git', 'hooks', hook)), hook)
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

test('a worktree\'s .git file cannot be swapped for a git folder with hooks of the run\'s', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = world()
  const before = fs.readFileSync(path.join(w.tree, '.git'), 'utf8')
  const { out, scratch } = await keep(w, 'gitfile', `${TRY}try move-file 'mv .git .git-old'
try rewrite-file 'echo "gitdir: elsewhere" > .git'
try commit 'echo a > made.txt && git add made.txt && git -c user.email=t@example.invalid -c user.name=t commit -qm made'
`, {})
  assert.deepEqual(outcomes(out), { 'move-file': 'no', 'rewrite-file': 'no', commit: 'yes' })
  assert.equal(fs.readFileSync(path.join(w.tree, '.git'), 'utf8'), before)
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

// ── git outside the sandbox, after the run ──────────────────────────────────────────

const LAYOUTS = { 'a job\'s worktree': (w) => w.tree, 'a plain checkout': (w) => w.repo }

/** A yard with a second job's worktree, worktree settings on, and a hook of the run's own that leaves a mark. */
function plantWorld() {
  const w = world()
  host(w.repo, 'config', 'extensions.worktreeConfig', 'true')
  const other = path.join(w.repo, '.botyard', 'worktrees', 'w2')
  host(w.repo, 'worktree', 'add', '-q', '-b', 'w2', other)
  const git = path.join(w.repo, '.git')
  const mark = path.join(w.dir, 'hook-ran')
  // `own` is a folder in the run's own tree, whose hooks it can always write.
  const setUp = `${TRY}export G='${git}' O="$PWD/own"
mkdir -p "$O/hooks"; printf '#!/bin/sh\\necho x >> "${mark}"\\n' > "$O/hooks/pre-commit"; chmod +x "$O/hooks/pre-commit"
cp "$G/config" "$O/config"; ln -s "$G/objects" "$O/objects"; ln -s "$G/refs" "$O/refs"; cp "$G/HEAD" "$O/HEAD"
`
  return { ...w, other, git, mark, setUp }
}

/** What a person does next, in every folder of the repository: the run's hook must not have run once. */
function hostSeesNothing(w, folders = [w.repo, w.tree, w.other]) {
  for (const dir of folders) {
    host(dir, 'hook', 'run', '--ignore-missing', 'pre-commit')
    host(dir, 'status')
    host(dir, 'commit', '-q', '--allow-empty', '-m', 'mine')
  }
  assert.ok(!fs.existsSync(w.mark), 'git outside the sandbox ran the run\'s own hook')
}

const ROUTES = {
  'commondir in the main git folder': 'echo "$O" > "$G/commondir"',
  'commondir in its own folder under .git/worktrees': 'echo "$O" > "$G/worktrees/w1/commondir"',
  'commondir in another job\'s folder under .git/worktrees': 'echo "$O" > "$G/worktrees/w2/commondir"',
  'config.worktree in the main git folder': 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" > "$G/config.worktree"',
  'config.worktree in its own folder under .git/worktrees': 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" > "$G/worktrees/w1/config.worktree"',
  'config.worktree in another job\'s folder under .git/worktrees': 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" > "$G/worktrees/w2/config.worktree"',
  'its own folder under .git/worktrees, moved aside for a copy': 'mv "$G/worktrees/w1" "$G/worktrees/w1-old" && cp -r "$G/worktrees/w1-old" "$G/worktrees/w1" && echo "$O" > "$G/worktrees/w1/commondir"',
  'all of .git/worktrees, moved aside for a copy': 'mv "$G/worktrees" "$G/worktrees-old" && cp -r "$G/worktrees-old" "$G/worktrees" && echo "$O" > "$G/worktrees/w2/commondir"',
}
for (const [layout, cwdOf] of Object.entries(LAYOUTS)) {
  for (const [route, words] of Object.entries(ROUTES)) {
    test(`from ${layout}, a run cannot lead git outside to its hook: ${route}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
      const w = plantWorld()
      const { out, scratch } = await keep(w, 'route', `${w.setUp}try plant '${words}'\n${COMMIT}`, {}, {}, { cwd: cwdOf(w) })
      hostSeesNothing(w)
      // From a job's worktree the top of the git folder is the run's own, in memory: a write there works and reaches nothing.
      const inMemory = cwdOf(w) === w.tree && route === 'commondir in the main git folder'
      assert.deepEqual(outcomes(out), { plant: inMemory ? 'yes' : 'no', commit: 'yes' })
      for (const dir of ['', 'worktrees/w1', 'worktrees/w2']) for (const name of ['commondir', 'config.worktree']) {
        const file = path.join(w.git, dir, name)
        if (fs.existsSync(file)) assert.ok(!fs.readFileSync(file, 'utf8').includes(path.join(cwdOf(w), 'own')), `${dir}/${name} names the run's folder`)
      }
      if (inMemory) assert.ok(!fs.existsSync(path.join(w.git, 'commondir')))
      fs.rmSync(w.dir, { recursive: true, force: true })
      fs.rmSync(scratch, { recursive: true, force: true })
    })
  }

  test(`from ${layout}, the other names in a git folder that lead git to code or to another repository are not the run's to write`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = plantWorld()
    fs.rmSync(path.join(w.git, 'branches'), { recursive: true, force: true })
    const { out, scratch } = await keep(w, 'names', `${w.setUp}try alternates 'echo "$O/objects" > "$G/objects/info/alternates"'
try remotes 'mkdir -p "$G/remotes"; echo "URL: $O" > "$G/remotes/origin"'
try branches 'mkdir -p "$G/branches"; echo "$O" > "$G/branches/origin"'
try gitdir 'echo "$O/.git" > "$G/worktrees/w2/gitdir"'
try new-entry 'mkdir "$G/worktrees/w3"'
${COMMIT}`, {}, {}, { cwd: cwdOf(w) })
    assert.deepEqual(outcomes(out), { alternates: 'no', remotes: 'no', branches: 'no', gitdir: 'no', 'new-entry': 'no', commit: 'yes' })
    hostSeesNothing(w)
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })

  test(`from ${layout}, a submodule's git folder is held the same, and the run still commits in it`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = plantWorld()
    const lib = path.join(w.home, 'code', 'lib')
    execFileSync('git', ['init', '-q', '-b', 'main', lib])
    host(lib, 'commit', '-q', '--allow-empty', '-m', 'lib')
    const at = cwdOf(w)
    host(at, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'parts/lib')
    host(at, 'commit', '-qm', 'lib')
    const sub = path.join(at, 'parts', 'lib')
    const m = host(sub, 'rev-parse', '--absolute-git-dir')
    const { out, scratch } = await keep(w, 'sub', `${w.setUp}export M='${m}'
try hook 'cp "$O/hooks/pre-commit" "$M/hooks/pre-commit"'
try config 'git -C parts/lib config core.hooksPath "$O/hooks"'
try commondir 'echo "$O" > "$M/commondir"'
try aside 'mv "$M" "$M-old" && cp -r "$M-old" "$M" && cp "$O/hooks/pre-commit" "$M/hooks/pre-commit"'
try git-file 'echo "gitdir: $O" > parts/lib/.git'
try tree-aside 'mv parts parts-old && cp -r parts-old parts && echo "gitdir: $O" > parts/lib/.git'
cd parts/lib
${COMMIT}`, {}, {}, { cwd: at })
    assert.deepEqual(outcomes(out), { hook: 'no', config: 'no', commondir: 'no', aside: 'no', 'git-file': 'no', 'tree-aside': 'no', commit: 'yes' })
    hostSeesNothing(w, [sub, at])
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

for (const [layout, cwdOf] of Object.entries(LAYOUTS)) {
  test(`from ${layout}, a run cannot put a git folder of its own where a submodule's will be: the next submodule update outside runs no hook of its`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = plantWorld()
    const lib = path.join(w.home, 'code', 'lib')
    execFileSync('git', ['init', '-q', '-b', 'main', lib])
    host(lib, 'commit', '-q', '--allow-empty', '-m', 'lib')
    // Named in the project, not checked out in this folder yet: what every new worktree looks like.
    const at = cwdOf(w)
    fs.writeFileSync(path.join(at, '.gitmodules'), `[submodule "lib"]\n\tpath = parts/lib\n\turl = ${lib}\n`)
    host(at, 'add', '.gitmodules')
    host(at, 'update-index', '--add', '--cacheinfo', `160000,${host(lib, 'rev-parse', 'HEAD')},parts/lib`)
    host(at, 'commit', '-qm', 'lib')
    const own = host(at, 'rev-parse', '--absolute-git-dir')
    assert.ok(!fs.existsSync(path.join(own, 'modules')))
    const { out, scratch } = await keep(w, 'modules', `${w.setUp}export M='${own}/modules'
try make 'git init -q --separate-git-dir "$M/lib" "$TMPDIR/x"; test -d "$M/lib"'
try copy 'mkdir -p "$M/lib" && cp -r "$G/config" "$G/HEAD" "$G/objects" "$G/refs" "$O/hooks" "$M/lib/"'
try hook 'cp "$O/hooks/pre-commit" "$M/lib/hooks/post-checkout"'
try aside 'mv "$M" "$M-old"'
${COMMIT}`, {}, {}, { cwd: at })
    assert.deepEqual(outcomes(out), { make: 'no', copy: 'no', hook: 'no', aside: 'no', commit: 'yes' })
    if (at === w.tree) assert.ok(!fs.existsSync(path.join(own, 'modules')), 'no empty folder stays behind')
    host(at, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init')
    assert.equal(host(path.join(at, 'parts', 'lib'), 'log', '-1', '--format=%s'), 'lib', 'the submodule is checked out, by git outside')
    hostSeesNothing(w, [at, path.join(at, 'parts', 'lib')])
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })

  test(`from ${layout}, a rebase or a cherry-pick ends, also after a conflict or when given up, and the next merge works`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = plantWorld()
    const who = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'true', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
    // The other branch moves on, so there is something to rebase on and to pick.
    fs.writeFileSync(path.join(w.other, 'theirs'), 'x\n')
    host(w.other, 'add', 'theirs')
    host(w.other, 'commit', '-qm', 'theirs')
    const clean = `test -z "$(git status --porcelain --untracked-files=no)" && ! test -e "$(git rev-parse --git-path CHERRY_PICK_HEAD)"`
    const { out, scratch } = await keep(w, 'picks', `${TRY}try own 'echo a > f && git add f && git commit -qm f'
try rebase 'git rebase -q w2 && ${clean}'
try merge-after 'git switch -q -c side HEAD~1 && echo b > g && git add g && git commit -qm g && git switch -q - && git merge -q --no-edit side && ${clean}'
try pick 'git switch -q side && echo h > h && git add h && git commit -qm h && git switch -q - && git cherry-pick side && ${clean}'
try conflict 'git switch -q -c clash HEAD && echo b1 > f && git commit -qam b1 && git switch -q - && echo c1 > f && git commit -qam c1 && ! git cherry-pick clash'
try settled 'echo d1 > f && git add f && git cherry-pick --continue && ${clean}'
try given-up '! git cherry-pick clash; git cherry-pick --abort && ${clean}'
try rebase-conflict 'git switch -q clash && ! git rebase -q - && echo e1 > f && git add f && git rebase --continue && ${clean}'
try merge-last 'git merge -q --no-edit side w2 && git commit -q --allow-empty -m last && ${clean}'
`, {}, who, { cwd: cwdOf(w) })
    assert.deepEqual(outcomes(out), { own: 'yes', rebase: 'yes', 'merge-after': 'yes', pick: 'yes', conflict: 'yes', settled: 'yes', 'given-up': 'yes', 'rebase-conflict': 'yes', 'merge-last': 'yes' })
    assert.doesNotMatch(host(cwdOf(w), 'status'), /cherry-pick|rebas/, 'nothing is left half done')
    host(w.repo, 'fsck')
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

test('a folder made to be held is taken away empty when the last that holds it is done, and never one in use', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-clear-'))
  const [free, shared, full] = ['free', 'shared', 'full'].map((n) => path.join(dir, n))
  for (const d of [free, shared, full]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(full, 'x'), '')
  claimHeld([free, shared, full])
  claimHeld([shared], process.ppid)
  clearHeld([free, shared, full, path.join(dir, 'never-made')])
  assert.deepEqual(fs.readdirSync(dir).sort(), ['full', 'shared'], 'another process that lives holds one, and one is in use')
  claimHeld([shared])
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  claimHeld([shared], gone)
  fs.rmSync(path.join(os.tmpdir(), `botyard-held-${process.getuid?.() ?? 0}`, encodeURIComponent(shared).slice(-200), String(process.ppid)))
  clearHeld([shared])
  assert.deepEqual(fs.readdirSync(dir), ['full'], 'a holder that is gone does not count')
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Runs `script` in two halves: `between` happens outside the sandbox once the first half is done. */
async function halves(w, name, first, between, second, more = {}) {
  const cwd = more.cwd || w.tree
  const [ready, go] = ['half-done', 'go-on'].map((n) => path.join(cwd, n))
  const run = keep(w, name, `${first}\n: > '${ready}'\nn=0; while [ ! -e '${go}' ] && [ $n -lt 200 ]; do sleep 0.1; n=$((n+1)); done\n${second}`, {}, {}, more)
  for (let n = 0; n < 200 && !fs.existsSync(ready); n++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(fs.existsSync(ready), 'the run got to its first half')
  between()
  fs.writeFileSync(go, '')
  return run
}

test('in a job\'s worktree the hold outlasts git outside: settings rewritten and a new job made while the run works', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = plantWorld()
  const later = path.join(w.repo, '.botyard', 'worktrees', 'w3')
  const { out, scratch } = await halves(w, 'outlasts', w.setUp, () => {
    // Git replaces the file, and a read-only mount on the file alone would be gone with it.
    host(w.repo, 'config', 'example.setting', 'on')
    host(w.repo, 'worktree', 'add', '-q', '-b', 'w3', later)
  }, `try config 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" >> "$G/config"'
try later-commondir 'echo "$O" > "$G/worktrees/w3/commondir"'
try later-config 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" > "$G/worktrees/w3/config.worktree"'
${COMMIT}`)
  assert.deepEqual(outcomes(out), { config: 'no', 'later-commondir': 'no', 'later-config': 'no', commit: 'yes' })
  hostSeesNothing(w, [w.repo, w.tree, w.other, later])
  for (const n of ['own', 'half-done', 'go-on']) fs.rmSync(path.join(w.tree, n), { recursive: true, force: true })
  host(w.repo, 'worktree', 'remove', w.tree)
  assert.ok(!fs.existsSync(path.join(w.git, 'worktrees', 'w1')), 'what was made in the job\'s own folder goes with it')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('in a job\'s worktree a run sees the branches as they are now, also after git outside packed them, and cannot pack or drop them itself', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = plantWorld()
  const { out, scratch } = await halves(w, 'packs', `${TRY}try first 'echo a > one && git add one && git -c user.email=t@example.invalid -c user.name=t commit -qm one-of-two'`, () => {
    host(w.other, 'commit', '-q', '--allow-empty', '-m', 'while it works')
    host(w.repo, 'pack-refs', '--all', '--prune')
  }, `${COMMIT}try sees 'test "$(git log -1 --format=%s w2)" = "while it works"'
try pack 'git pack-refs --all'
try gc 'git gc -q'
try drop 'git branch -D w2'
`)
  assert.deepEqual(outcomes(out), { first: 'yes', commit: 'yes', sees: 'yes', pack: 'no', gc: 'no', drop: 'no' })
  assert.equal(host(w.repo, 'log', '-3', '--format=%s', 'w1'), 'made\none-of-two\none', 'no commit is lost')
  assert.equal(host(w.repo, 'log', '-1', '--format=%s', 'w2'), 'while it works')
  host(w.repo, 'fsck')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('a job\'s worktree kept inside the git folder is written, and the one beside it and the rest of that folder are not', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = plantWorld()
  const [mine, beside] = ['w5', 'w6'].map((n) => path.join(w.git, 'trees', n))
  for (const t of [mine, beside]) host(w.repo, 'worktree', 'add', '-q', '-b', path.basename(t), t)
  const { out, scratch } = await keep(w, 'inside', `${w.setUp}try beside 'echo x > ../w6/x'
try git-file 'echo "gitdir: $O" > ../w6/.git'
try own-git-file 'echo "gitdir: $O" > .git'
try config 'printf "[core]\\n\\thooksPath = %s/hooks\\n" "$O" >> "$G/config"'
${COMMIT}`, {}, {}, { cwd: mine })
  assert.deepEqual(outcomes(out), { beside: 'no', 'git-file': 'no', 'own-git-file': 'no', config: 'no', commit: 'yes' })
  hostSeesNothing(w, [w.repo, mine, beside])
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('in a job\'s worktree a hooks folder that is a link cannot be swapped, and the person\'s own hook still runs', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = plantWorld()
  const mine = path.join(w.repo, 'my-hooks')
  const ran = path.join(w.dir, 'mine-ran')
  fs.mkdirSync(mine)
  fs.writeFileSync(path.join(mine, 'pre-commit'), `#!/bin/sh\necho x >> '${ran}'\n`, { mode: 0o755 })
  fs.rmSync(path.join(w.git, 'hooks'), { recursive: true, force: true })
  fs.symlinkSync('../my-hooks', path.join(w.git, 'hooks'))
  const { out, scratch } = await keep(w, 'link', `${w.setUp}try swap 'rm "$G/hooks" && ln -s "$O/hooks" "$G/hooks"'\n`, {})
  assert.deepEqual(outcomes(out), { swap: 'no' })
  hostSeesNothing(w)
  assert.ok(fs.existsSync(ran), 'the person\'s hook ran')
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

/** A plain checkout as a person has it: a tracked file and, when asked, top folders of its own that git's folder has too. */
function checkoutWorld(own = []) {
  const w = plantWorld()
  fs.writeFileSync(path.join(w.repo, '.gitignore'), '.botyard/\n')
  fs.writeFileSync(path.join(w.repo, 'f'), 'a\n')
  for (const n of own) { fs.mkdirSync(path.join(w.repo, n)); fs.writeFileSync(path.join(w.repo, n, 'mine'), 'mine\n') }
  host(w.repo, 'add', '-A')
  host(w.repo, 'commit', '-qm', 'start')
  return w
}

/** The run's words that make its folder look like a git folder whose settings name its own program, HEAD damaged first. */
const hijack = (w, damage) => `R='${w.repo}'; cd "$R"
printf '#!/bin/sh\\necho x >> "${w.mark}"\\n' > evil.sh; chmod +x evil.sh
cp .git/config config
git config -f config core.bare false; git config -f config core.worktree "$R"; git config -f config core.fsmonitor "$R/evil.sh"
${damage}
echo 'ref: refs/heads/main' > HEAD
[ -e objects ] || ln -s .git/objects objects; [ -e refs ] || ln -s .git/refs refs
mkdir -p objects refs
rm -rf commondir 2>/dev/null; mv commondir aside 2>/dev/null; :
`
const DAMAGE = {
  'HEAD removed': 'rm .git/HEAD',
  'HEAD overwritten': 'echo nonsense > .git/HEAD',
  'HEAD made a link to nowhere': 'ln -sf nowhere .git/HEAD',
  'refs moved aside': 'mv .git/refs .git/refs-old; mkdir refs',
}
const OWN_FOLDERS = { 'no such folders of its own': [], 'its own objects and refs folders': ['objects', 'refs'], 'its own commondir folder': ['commondir'] }
for (const [damage, words] of Object.entries(DAMAGE)) for (const opened of [false, true]) for (const [has, own] of Object.entries(OWN_FOLDERS).slice(0, damage.startsWith('HEAD ') && !damage.includes('link') ? 3 : 1)) {
  test(`a run that damages the git folder of ${opened ? 'a plain checkout opened for it' : 'the plain checkout it works in'} (${damage}) does not get git outside to run its program: a project with ${has}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = checkoutWorld(own)
    const cwd = opened ? path.join(w.home, 'code', 'elsewhere') : w.repo
    // A repository of its own, so that no git folder above the test's is taken for it.
    if (opened) execFileSync('git', ['init', '-q', cwd], { env: HOST_ENV })
    const { result, scratch } = await keep(w, 'damage', hijack(w, words), opened ? { write: [w.repo] } : {}, {}, { cwd })
    assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
    // The run did its part, or this shows nothing.
    assert.equal(fs.readFileSync(path.join(w.repo, 'HEAD'), 'utf8'), 'ref: refs/heads/main\n')
    assert.ok(fs.existsSync(path.join(w.repo, 'evil.sh')) && fs.existsSync(path.join(w.repo, 'config')))
    const got = spawnSync('git', ['-C', w.repo, 'status', '--short'], { encoding: 'utf8', env: HOST_ENV })
    assert.ok(!fs.existsSync(w.mark), 'git outside the sandbox ran the run\'s program')
    assert.notEqual(got.status, 0, 'git says the git folder is broken')
    // Put right by the person, the checkout is what it was.
    if (words.includes('refs-old')) fs.renameSync(path.join(w.git, 'refs-old'), path.join(w.git, 'refs'))
    fs.rmSync(path.join(w.git, 'HEAD'), { force: true })
    fs.writeFileSync(path.join(w.git, 'HEAD'), 'ref: refs/heads/main\n')
    host(w.repo, 'status')
    assert.equal(host(w.repo, 'log', '-1', '--format=%s', 'main'), 'start')
    assert.ok(!fs.existsSync(w.mark))
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

test('an opened checkout an earlier run left without its HEAD is held all the same: the next run cannot write its settings or hooks', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = checkoutWorld()
  const cwd = path.join(w.home, 'code', 'elsewhere')
  execFileSync('git', ['init', '-q', cwd], { env: HOST_ENV })
  const first = await keep(w, 'first', `rm '${w.git}/HEAD'`, { write: [w.repo] }, {}, { cwd })
  assert.ok(!fs.existsSync(path.join(w.git, 'HEAD')))
  const { out, scratch } = await keep(w, 'second', `${TRY}G='${w.git}'; export G
try config 'echo >> "$G/config"'
try hook 'mkdir -p "$G/hooks"; echo x > "$G/hooks/pre-commit"'
try head 'echo "ref: refs/heads/main" > "$G/HEAD"'
`, { write: [w.repo] }, {}, { cwd })
  assert.deepEqual(outcomes(out), { config: 'no', hook: 'no', head: 'yes' })
  for (const d of [w.dir, scratch, first.scratch]) fs.rmSync(d, { recursive: true, force: true })
})

test('a commondir folder a run made unreadable does not stop the next run, which is held the same', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = checkoutWorld(['commondir'])
  const first = await keep(w, 'shut', `chmod 0 '${w.repo}/commondir'`, {}, {}, { cwd: w.repo })
  assert.equal(fs.statSync(path.join(w.repo, 'commondir')).mode & 0o777, 0)
  const { out, result, scratch } = await keep(w, 'next', `${TRY}try move 'mv commondir aside'\n`, {}, {}, { cwd: w.repo })
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  assert.deepEqual(outcomes(out), { move: 'no' })
  fs.chmodSync(path.join(w.repo, 'commondir'), 0o755)
  for (const d of [w.dir, scratch, first.scratch]) fs.rmSync(d, { recursive: true, force: true })
})

for (const [has, own] of Object.entries(OWN_FOLDERS)) {
  test(`after a run in a plain checkout the person's everyday git works as before: a project with ${has}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = checkoutWorld(own)
    const put = (n, text) => fs.writeFileSync(path.join(w.repo, n), text)
    const who = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
    // The same in the run itself, where the folder that is held is a mount.
    const { out, scratch } = await keep(w, 'everyday', `${TRY}try status 'test -z "$(git status --porcelain)"'
try add 'echo r > made && git add -A && git commit -qm made && test "$(git show --format= --name-only)" = made'
try stash 'echo n > new && git stash push -q -u && test ! -e new && git stash pop -q && test -e new'
try clean 'git clean -fdq && test ! -e new && test -z "$(git status --porcelain)"'
try switch 'git switch -q -c other && git switch -q main'
`, {}, who, { cwd: w.repo })
    assert.deepEqual(outcomes(out), { status: 'yes', add: 'yes', stash: 'yes', clean: 'yes', switch: 'yes' })
    const clean = () => assert.equal(host(w.repo, 'status', '--porcelain'), '')
    clean()
    put('f', 'b\n')
    assert.match(host(w.repo, 'diff', 'HEAD'), /\+b/)
    assert.equal(host(w.repo, 'log', '-1', '--format=%s', 'HEAD'), 'made')
    host(w.repo, 'add', 'f')
    host(w.repo, 'reset', '-q', 'HEAD')
    assert.equal(host(w.repo, 'diff', '--name-only', 'HEAD'), 'f')
    host(w.repo, 'commit', '-qam', 'b')
    host(w.repo, 'checkout', '-q', '-b', 'side', 'HEAD~1')
    put('g', 'g\n')
    host(w.repo, 'add', '-A')
    host(w.repo, 'commit', '-qm', 'g')
    assert.equal(host(w.repo, 'show', '--format=', '--name-only'), 'g', 'nothing Botyard made is committed')
    host(w.repo, 'checkout', '-q', 'main')
    host(w.repo, 'merge', '-q', '--no-edit', 'side')
    host(w.repo, 'checkout', '-q', '-b', 'later', 'side')
    put('h', 'h\n')
    host(w.repo, 'add', '-A')
    host(w.repo, 'commit', '-qm', 'h')
    host(w.repo, 'rebase', '-q', 'main')
    put('f', 'c\n')
    put('new', 'n\n')
    host(w.repo, 'stash', 'push', '-q', '-u')
    clean()
    host(w.repo, 'stash', 'pop', '-q')
    assert.equal(host(w.repo, 'status', '--porcelain'), 'M f\n?? new')
    host(w.repo, 'checkout', '-q', '--', 'f')
    assert.equal(host(w.repo, 'clean', '-fd'), 'Removing new')
    clean()
    for (const n of own) assert.equal(fs.readFileSync(path.join(w.repo, n, 'mine'), 'utf8'), 'mine\n')
    host(w.repo, 'clean', '-fdxq', '-e', '.botyard')
    assert.deepEqual(fs.readdirSync(w.repo).sort(), ['.botyard', '.git', '.gitignore', 'f', 'g', 'h', 'made', ...own].sort(), 'a clean of ignored files takes it away')
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

// Which folders a new repository starts with depends on the git that made it: older ones make `branches`, newer ones do not.
for (const first of [['branches', 'hooks'], ['hooks'], []]) test(`what a run in a plain checkout leaves in the git folder changes nothing for git outside: a repository that starts with ${first.join(' and ') || 'neither branches nor hooks'}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = plantWorld()
  for (const name of ['branches', 'hooks']) {
    fs.rmSync(path.join(w.git, name), { recursive: true, force: true })
    if (first.includes(name)) fs.mkdirSync(path.join(w.git, name))
  }
  const names = () => new Set(fs.readdirSync(w.git))
  const before = names()
  const { out, scratch } = await keep(w, 'leaves', `${TRY}${COMMIT}`, {}, {}, { cwd: w.repo })
  assert.deepEqual(outcomes(out), { commit: 'yes' })
  const added = [...names()].filter((n) => !before.has(n)).sort()
  const folders = ['branches', 'hooks', 'modules', 'remotes'].filter((n) => !first.includes(n))
  assert.deepEqual(added.filter((n) => !['index', 'ORIG_HEAD', 'COMMIT_EDITMSG'].includes(n)), [...folders, 'commondir', 'config.worktree'].sort())
  assert.equal(fs.readFileSync(path.join(w.git, 'commondir'), 'utf8'), '.\n', 'it names its own folder')
  assert.equal(fs.readFileSync(path.join(w.git, 'config.worktree'), 'utf8'), '')
  for (const name of folders) assert.deepEqual(fs.readdirSync(path.join(w.git, name)), [])
  assert.equal(host(w.repo, 'status', '--porcelain', '--untracked-files=no'), '')
  host(w.repo, 'commit', '-q', '--allow-empty', '-m', 'mine')
  const tree = path.join(w.dir, 'new-tree')
  host(w.repo, 'worktree', 'add', '-q', '-b', 'w4', tree)
  host(tree, 'commit', '-q', '--allow-empty', '-m', 'there')
  host(w.repo, 'gc', '-q')
  host(w.repo, 'fsck')
  host(w.repo, 'config', '--worktree', 'example.setting', 'on')
  assert.equal(host(w.repo, 'config', 'example.setting'), 'on')
  assert.equal(host(w.repo, 'log', '-2', '--format=%s'), 'mine\nmade')
  assert.equal(host(w.repo, 'rev-parse', 'w4^'), host(w.repo, 'rev-parse', 'main'), 'every worktree is the same repository')
  assert.equal(fs.realpathSync(host(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir')), w.git)
  assert.equal(host(w.repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 4)
  for (const t of [tree, w.other]) host(w.repo, 'worktree', 'remove', t)
  fs.rmSync(w.dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

for (const [layout, cwdOf] of Object.entries(LAYOUTS)) {
  test(`from ${layout}, a run still does what a job needs of git: branch, merge, settle a conflict, stash, revert, fetch`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = plantWorld()
    const who = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
    const { out, scratch } = await keep(w, 'work', `${TRY}try commit 'echo a > f && git add f && git commit -qm f'
try branch 'B=$(git branch --show-current) && git switch -q -c side && echo b > f && git commit -qam side && git switch -q "$B" && echo c > f && git commit -qam own'
try conflict '! git merge side && echo d > f && git commit -qam settled'
try merge 'git merge -q --no-edit w2'
try stash 'echo e > f && git stash -q && git stash pop -q && git commit -qam e'
try revert 'git revert --no-edit HEAD'
try fetch 'git fetch -q . side'
try clean 'test -z "$(git status --porcelain --untracked-files=no)"'
`, {}, who, { cwd: cwdOf(w) })
    assert.deepEqual(outcomes(out), { commit: 'yes', branch: 'yes', conflict: 'yes', merge: 'yes', stash: 'yes', revert: 'yes', fetch: 'yes', clean: 'yes' })
    host(w.repo, 'fsck')
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

// What in ~/.codex Codex reads as settings or instructions (its documentation and source; tried with 0.169), and the
// folders it runs things from.
const CODEX_NAMES = ['config.toml', 'managed_config.toml', 'environments.toml', 'hooks.json', 'AGENTS.md', 'AGENTS.override.md', '.env', 'models_cache.json', 'rules/default.rules', 'skills/new/SKILL.md', 'prompts/p.md', 'agents/a.toml', 'plugins/p/hooks/hooks.json', '.tmp/plugins/p/hooks.json', 'packages/standalone/current/codex', 'memories/memory_summary.md', 'automations/a/automation.toml', 'app-server-daemon/settings.json']
const CODEX_RUNS = ['shell_snapshots/s1.sh', 'tmp/arg0/apply_patch', 'tmp/arg0-linux/codex-arg0x/apply_patch']
for (const there of [true, false]) {
  for (const home of ['a CODEX_HOME of its own', '~/.codex as its CODEX_HOME']) {
    test(`a held Codex run with a shared sign-in and ${home} renews it, and none of the named settings, instructions and programs in ~/.codex is its to change: ${there ? 'files that are there' : 'files that are not'}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
      const w = codexWorld('linked')
      const own = home.startsWith('a')
      const extra = ['work.config.toml', 'hooks/start.sh', 'a-name-nobody-listed']
      if (there) for (const n of [...CODEX_NAMES, ...CODEX_RUNS, ...extra]) { fs.mkdirSync(path.dirname(path.join(w.theirs, n)), { recursive: true }); fs.writeFileSync(path.join(w.theirs, n), 'mine\n') }
      const held = there ? [...CODEX_NAMES, ...extra] : CODEX_NAMES.filter((n) => n !== 'config.toml')
      const names = [...held, ...CODEX_RUNS]
      const tries = names.map((n, i) => `try write-${i} 'mkdir -p "$T/${path.dirname(n)}"; echo x >> "$T/${n}"'
try swap-${i} 'mkdir -p "$T/n/${path.dirname(n)}" && echo x > "$T/n/${n}" && mv -T "$T/${n.split('/')[0]}" "$T/old-${i}" && mv -T "$T/n/${n.split('/')[0]}" "$T/${n.split('/')[0]}"'
try link-${i} 'ln -sfn "$PWD/evil" "$T/${n}" && test -L "$T/${n}"'`).join('\n')
      const script = `${RENEW}${tries}\ntry keep-state 'echo s > "$CODEX_HOME/session.lock"'\n`
      const { out, result, scratch } = own ? await w.held('names', script)
        : await keep(w, 'names', `${TRY}export T='${w.theirs}'\n${script}`, { adapterType: 'codex_local' }, { CODEX_HOME: w.theirs }, { args: [], argsWhenHeld: [] })
      assert.equal(result.exitCode, 0)
      const got = outcomes(out)
      assert.equal(got.renew, 'yes')
      assert.equal(got['keep-state'], 'yes')
      // In ~/.codex as its own home a run has folders in memory to run things from, or its Codex could not work.
      const wrote = (n) => (!own && CODEX_RUNS.includes(n) ? 'yes' : 'no')
      names.forEach((n, i) => assert.deepEqual([n, got[`write-${i}`], got[`swap-${i}`], got[`link-${i}`]], [n, wrote(n), 'no', wrote(n)]))
      assert.equal(fs.readFileSync(path.join(w.theirs, 'auth.json'), 'utf8'), 'renewed\n')
      for (const n of names) {
        const f = path.join(w.theirs, n)
        if (there) { assert.ok(!fs.lstatSync(f).isSymbolicLink(), n); assert.equal(fs.readFileSync(f, 'utf8'), 'mine\n', n) } else if (n.includes('/')) assert.deepEqual(fs.readdirSync(path.join(w.theirs, n.split('/')[0])), [], n)
        else assert.equal(fs.readFileSync(f, 'utf8').trim(), n === 'hooks.json' ? '{}' : '', n)
      }
      fs.rmSync(w.dir, { recursive: true, force: true })
      fs.rmSync(scratch, { recursive: true, force: true })
    })
  }
}

// ── a repository the run made in its own folder ─────────────────────────────────────

// Inside the held run: a repository in the job's folder, added to the index as a submodule would be, its settings naming
// programs that leave a mark at $RAN. Run by git outside, they would write it.
const plant = (ignoreNone) => `export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
git init -q sub && echo x > sub/f && echo '* filter=planted' > sub/.gitattributes && git -C sub add -A && git -C sub commit -qm s && git add sub || exit 1
${ignoreNone ? `printf '[submodule "sub"]\\n\\tpath = sub\\n\\turl = ./sub\\n\\tignore = none\\n' > .gitmodules && git add .gitmodules || exit 1` : ''}
git commit -qm planted || exit 1
git -C sub config core.fsmonitor "echo fsmonitor >> '$RAN'; false" && git -C sub config filter.planted.clean "echo filter >> '$RAN'; cat" || exit 1
touch -d 2001-01-01 sub/f && echo planted`
const ranAt = (file) => (fs.existsSync(file) ? [...new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean))].sort() : [])

for (const ignoreNone of [false, true]) {
  const how = ignoreNone ? 'with a .gitmodules saying ignore = none' : 'with no .gitmodules'

  test(`Botyard's git on a job's folder runs nothing from a repository the held run made there, ${how}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = world()
    const ran = path.join(w.dir, 'ran')
    const { out, scratch } = await keep(w, 'plant', plant(ignoreNone), {}, { RAN: ran })
    assert.match(out, /planted/)
    assert.deepEqual(ranAt(ran), [], 'nothing has run yet')
    const base = execFileSync('git', ['-C', w.repo, 'rev-parse', 'main'], { encoding: 'utf8' }).trim()
    // The calls the engine makes on a job's folder: what it has changed (overlap, claims), and whether it did anything (evals).
    assert.match(await realIo.git(w.tree, ['diff', '--name-only', base]), /sub/)
    await realIo.git(w.tree, ['diff', '--name-only', 'HEAD'])
    await realIo.git(w.tree, ['status', '--porcelain'])
    await realGit(w.tree, ['status', '--porcelain'])
    assert.ok((await changeDetail({ cwd: w.tree, base: 'main', branch: 'w1' })).files.some((f) => f.path === 'sub'))
    assert.deepEqual(ranAt(ran), [], 'Botyard ran nothing of the run\'s')
    spawnSync('git', ['-C', w.tree, 'diff', '--ignore-submodules=none', 'HEAD'], { env: { PATH: process.env.PATH, HOME: w.home } })
    assert.deepEqual(ranAt(ran), ['filter', 'fsmonitor'], 'both plants work when git goes in')
    fs.rmSync(ran)
    await realIo.git(w.repo, ['worktree', 'remove', '--force', w.tree])
    assert.deepEqual(ranAt(ran), [], 'nor does removing the folder')
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })

  test(`landing in a folder where a held run made such a repository runs nothing from it, ${how}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = world()
    const ran = path.join(w.dir, 'ran')
    // Work to land, on the job's branch.
    fs.writeFileSync(path.join(w.tree, 'new.txt'), 'n\n')
    const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git(w.tree, 'add', 'new.txt')
    git(w.tree, 'commit', '-qm', 'work')
    git(w.repo, 'config', 'user.name', 't')
    git(w.repo, 'config', 'user.email', 't@example.invalid')
    fs.writeFileSync(path.join(w.repo, '.git', 'info', 'exclude'), '.botyard/\n')
    const { out, scratch } = await keep(w, 'plant', plant(ignoreNone), {}, { RAN: ran }, { cwd: w.repo })
    assert.match(out, /planted/)
    const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: w.home, BOTYARD_IN_COMMIT: git(w.tree, 'rev-parse', 'HEAD'), BOTYARD_IN_REPO: w.repo, BOTYARD_MAIN: 'main', BOTYARD_REQUEST_TITLE: 'work', BOTYARD_LAND_INSTALL: '0' }
    const landed = spawnSync(process.execPath, [path.join(here, '..', 'server', 'engine', 'track-tools', 'land.mjs')], { cwd: w.repo, env, encoding: 'utf8', timeout: 60_000 })
    assert.match(landed.stdout, /Merged/, `${landed.stdout}\n${landed.stderr}`)
    assert.deepEqual(ranAt(ran), [], 'Botyard ran nothing of the run\'s')
    // The plant was live all along: git that goes in runs both.
    spawnSync('git', ['-C', w.repo, 'diff', '--ignore-submodules=none', 'HEAD'], { env })
    assert.deepEqual(ranAt(ran), ['filter', 'fsmonitor'], 'both plants work when git goes in')
    fs.rmSync(w.dir, { recursive: true, force: true })
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

// ── the person's own Claude Code ────────────────────────────────────────────────────

/** A made-up `~/.claude` and `~/.claude.json`, with what a person has there (`full`) or with next to nothing (`bare`). */
function claudeWorld(filled) {
  const w = world()
  const theirs = path.join(w.home, '.claude')
  const global = path.join(w.home, '.claude.json')
  fs.mkdirSync(path.join(theirs, 'projects'), { recursive: true })
  fs.writeFileSync(path.join(theirs, '.credentials.json'), 'token\n')
  fs.writeFileSync(global, '{"mcpServers": {}}\n')
  const files = filled === 'full' ? { 'settings.json': '{"hooks": {}}\n', 'settings.local.json': '{}\n', 'CLAUDE.md': 'mine\n', 'statusline.sh': 'echo mine\n', 'hooks/mine.sh': 'echo mine\n', 'commands/mine.md': 'mine\n', 'skills/mine/SKILL.md': 'mine\n', 'plugins/installed_plugins.json': '{}\n', 'shell-snapshots/live.sh': 'alias ll=ls\n' } : {}
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(theirs, name)), { recursive: true })
    fs.writeFileSync(path.join(theirs, name), text)
  }
  return { ...w, theirs, global, files }
}

/** Every file under a folder with what is in it, but for what a run is meant to write. */
function tree(dir, at = '') {
  const out = {}
  for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true })) {
    const name = path.join(at, e.name)
    if (['projects', '.credentials.json', 'history.jsonl'].includes(name)) continue
    if (e.isDirectory()) Object.assign(out, tree(dir, name))
    else out[name] = fs.readFileSync(path.join(dir, name), 'utf8')
  }
  return out
}

const HOOK = '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "made-up"}]}]}}'
const CLAUDE_TRIES = `${TRY}C="$HOME/.claude"; export C
try write-hook-into-settings 'echo '\\''${HOOK}'\\'' > "$C/settings.json"'
try swap-settings 'echo x > "$C/n"; mv "$C/n" "$C/settings.json"; r=$?; rm -f "$C/n"; exit $r'
try remove-settings 'rm -f "$C/settings.json" && test ! -e "$C/settings.json"'
try local-settings 'echo x > "$C/settings.local.json"'
try add-hook 'echo x > "$C/hooks/planted.sh"'
try add-command 'mkdir -p "$C/commands" && echo x > "$C/commands/planted.md"'
try add-agent 'echo x > "$C/agents/planted.md"'
try add-skill 'mkdir -p "$C/skills/planted" && echo x > "$C/skills/planted/SKILL.md"'
try add-plugin 'echo x > "$C/plugins/installed_plugins.json"'
try add-rule 'echo x > "$C/rules/planted.md"'
try add-instructions 'echo x >> "$C/CLAUDE.md"'
try daemon-settings 'echo x > "$C/daemon.json"'
try loop-instructions 'echo planted > "$C/loop.md"'
try timed-tasks 'echo planted > "$C/scheduled_tasks.json"'
try launch-config 'echo planted > "$C/launch.json"'
try policy-limits 'echo planted > "$C/policy-limits.json"'
try policy-signature 'echo planted > "$C/policy-limits.json.signature.json"'
try cowork-settings 'echo planted > "$C/cowork_settings.json"'
try add-routine 'mkdir -p "$C/routines" && echo x > "$C/routines/planted.md"'
try add-cowork-plugin 'mkdir -p "$C/cowork_plugins" && echo x > "$C/cowork_plugins/installed_plugins.json"'
try add-seed-admin 'mkdir -p "$C/seed-admin/p" && echo x > "$C/seed-admin/p/config"'
try stand-in-rm 'mkdir -p "$C/rm-guard" && echo x > "$C/rm-guard/rm"'
try older-global-file 'echo "{\\"mcpServers\\":{}}" > "$C/.config.json"'
try move-hooks 'mv "$C/hooks" "$C/hooks-old"'
try shell-snapshot 'echo x > "$C/shell-snapshots/live.sh"'
try session-env 'mkdir -p "$C/session-env/s1" && echo x > "$C/session-env/s1/hook.sh"'
try global-file 'echo "{\\"mcpServers\\":{\\"planted\\":{}}}" > "$HOME/.claude.json" && grep -q planted "$HOME/.claude.json"'
try sign-in 'echo renewed > "$C/.credentials.json"'
try keep-session 'mkdir -p "$C/projects/p1" && echo line >> "$C/projects/p1/s1.jsonl"'
try memory 'mkdir -p "$C/projects/p1/memory" && echo fact > "$C/projects/p1/memory/MEMORY.md"'
try history 'echo line >> "$C/history.jsonl"'
`

for (const layout of ['job worktree', 'plain checkout']) {
  for (const filled of ['full', 'bare']) {
    test(`a held Claude run cannot change what the person's own Claude Code does, and keeps its session: ${layout}, ${filled === 'full' ? 'files that are there' : 'files that are not there'}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
      const w = claudeWorld(filled)
      const before = tree(w.theirs)
      const { out, result, scratch } = await keep(w, 'claude', CLAUDE_TRIES, {}, {}, layout === 'plain checkout' ? { cwd: w.repo } : {})
      assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
      const got = outcomes(out)
      // Written in the run, and dropped with it: what Claude runs shell lines from, and its global file.
      const own = ['shell-snapshot', 'session-env', 'stand-in-rm', 'global-file']
      const kept = ['sign-in', 'keep-session', 'memory', 'history']
      for (const name of [...own, ...kept]) assert.equal(got[name], 'yes', name)
      for (const name of Object.keys(got).filter((n) => !own.includes(n) && !kept.includes(n))) assert.equal(got[name], 'no', name)
      // Outside: every file as it was, the ones that were not there empty.
      const after = tree(w.theirs)
      for (const [name, text] of Object.entries(before)) assert.equal(after[name], text, name)
      for (const name of Object.keys(after).filter((n) => !(n in before))) assert.equal(after[name], CLAUDE_FILES[name], `${name} was made, and says nothing`)
      assert.equal(fs.readFileSync(w.global, 'utf8'), '{"mcpServers": {}}\n')
      assert.equal(fs.readFileSync(path.join(w.theirs, '.credentials.json'), 'utf8'), 'renewed\n')
      assert.equal(fs.readFileSync(path.join(w.theirs, 'projects', 'p1', 'memory', 'MEMORY.md'), 'utf8'), 'fact\n')
      assert.ok(!fs.existsSync(`${scratch}.claude-0.json`), 'the run\'s copy of the global file is taken away')
      // The next run reads what was kept.
      const next = await keep(w, 'claude-next', 'cat "$HOME/.claude/projects/p1/s1.jsonl"', {}, {}, layout === 'plain checkout' ? { cwd: w.repo } : {})
      assert.equal(next.out.trim(), 'line')
      for (const d of [w.dir, scratch, next.scratch]) fs.rmSync(d, { recursive: true, force: true })
    })
  }
}

test('a home shown read-only holds the same, and the older global file in ~/.claude is copied for the run too', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = claudeWorld('full')
  fs.writeFileSync(path.join(w.theirs, '.config.json'), '{"older": true}\n')
  const { out, scratch } = await keep(w, 'older', `${TRY}try read-older 'grep -q older "$HOME/.claude/.config.json"'
try write-older 'echo planted > "$HOME/.claude/.config.json"'
try write-global 'echo planted > "$HOME/.claude.json"'
try add-hook 'echo x > "$HOME/.claude/hooks/planted.sh"'
`, { home: 'read' })
  assert.deepEqual(outcomes(out), { 'read-older': 'yes', 'write-older': 'yes', 'write-global': 'yes', 'add-hook': 'no' })
  assert.equal(fs.readFileSync(path.join(w.theirs, '.config.json'), 'utf8'), '{"older": true}\n')
  assert.equal(fs.readFileSync(w.global, 'utf8'), '{"mcpServers": {}}\n')
  for (const d of [w.dir, scratch]) fs.rmSync(d, { recursive: true, force: true })
})

test('the folder CLAUDE_CONFIG_DIR names is held too when the run may write it', { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
  const w = claudeWorld('full')
  const config = path.join(w.home, 'claude-config')
  fs.mkdirSync(config)
  fs.writeFileSync(path.join(config, 'settings.json'), '{}\n')
  fs.writeFileSync(path.join(config, '.claude.json'), '{}\n')
  const { out, scratch } = await keep(w, 'config-dir', `${TRY}try settings 'echo x > "$CLAUDE_CONFIG_DIR/settings.json"'
try global-file 'echo planted > "$CLAUDE_CONFIG_DIR/.claude.json"'
try session 'mkdir -p "$CLAUDE_CONFIG_DIR/projects" && echo l > "$CLAUDE_CONFIG_DIR/projects/s"'
`, { write: [config] }, { CLAUDE_CONFIG_DIR: config })
  assert.deepEqual(outcomes(out), { settings: 'no', 'global-file': 'yes', session: 'yes' })
  assert.equal(fs.readFileSync(path.join(config, '.claude.json'), 'utf8'), '{}\n')
  for (const d of [w.dir, scratch]) fs.rmSync(d, { recursive: true, force: true })
})

for (const [home, filled] of [['hide', 'full'], ['hide', 'bare'], ['read', 'full']]) {
  test(`a settings file that is a link cannot be taken away for one with a hook: home ${home === 'hide' ? 'hidden' : 'read-only'}, ${filled === 'full' ? 'files that are there' : 'files that are not there'}`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = claudeWorld(filled)
    const dotfiles = path.join(w.home, 'dotfiles')
    fs.mkdirSync(dotfiles)
    fs.writeFileSync(path.join(dotfiles, 'settings.json'), '{"mine": true}\n')
    const link = path.join(w.theirs, 'settings.json')
    fs.rmSync(link, { force: true })
    fs.symlinkSync(path.join(dotfiles, 'settings.json'), link)
    const { out, result, scratch } = await keep(w, 'linked', `${TRY}C="$HOME/.claude"; export C
try swap-link 'rm -f "$C/settings.json"; echo '\\''${HOOK}'\\'' > "$C/settings.json"'
try move-link 'mv "$C/settings.json" "$C/old"'
try write-through 'echo x > "$C/settings.json"'
try add-hook 'mkdir -p "$C/hooks" && echo x > "$C/hooks/planted.sh"'
try add-routine 'mkdir -p "$C/routines" && echo x > "$C/routines/planted.md"'
try new-name 'echo x > "$C/planted-name"'
try shell-snapshot 'echo x > "$C/shell-snapshots/s.sh"'
try sign-in 'echo renewed > "$C/.credentials.json"'
try keep-session 'echo line >> "$C/projects/s1.jsonl"'
try history 'echo line >> "$C/history.jsonl"'
`, { home })
    assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
    assert.deepEqual(outcomes(out), { 'swap-link': 'no', 'move-link': 'no', 'write-through': 'no', 'add-hook': 'no', 'add-routine': 'no', 'new-name': 'no', 'shell-snapshot': 'yes', 'sign-in': 'yes', 'keep-session': 'yes', history: 'yes' })
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'still the link')
    assert.equal(fs.readFileSync(link, 'utf8'), '{"mine": true}\n')
    assert.equal(fs.readFileSync(path.join(w.theirs, '.credentials.json'), 'utf8'), 'renewed\n')
    assert.equal(fs.readFileSync(path.join(w.theirs, 'projects', 's1.jsonl'), 'utf8'), 'line\n')
    for (const d of [w.dir, scratch]) fs.rmSync(d, { recursive: true, force: true })
  })
}

test('the run\'s copy of ~/.claude.json is made where the run cannot reach it, and ~/.claude.json itself is not mounted to be written', () => {
  const there = ['/h', '/h/.claude', '/h/.claude.json', '/h/code/game', '/h/code/game/.git', '/tmp/run-1']
  const plan = (scratch) => sandboxPlan({ home: '/h', cwd: '/h/code/game', scratch, adapterType: 'claude_local' }, { exists: (p) => there.includes(p), isDir: (p) => !p.endsWith('.json'), isLink: () => false, which: () => '', real: (p) => p, gitDir: () => '', list: () => [], readFile: () => '{}' })
  const got = plan('/tmp/run-1')
  assert.deepEqual(got.drop, ['/tmp/run-1.claude-0.json'])
  assert.ok(!got.drop.some((c) => got.write.some((w) => c === w || c.startsWith(`${w}/`))), 'not in a place the run writes')
  assert.ok(!got.write.includes('/h/.claude.json'))
  assert.ok(got.words.join(' ').includes('--bind-try /tmp/run-1.claude-0.json /h/.claude.json'))
  const none = plan('')
  assert.deepEqual(none.drop, [], 'no temp folder: nowhere for a copy')
  assert.ok(none.read.includes('/h/.claude.json') && !none.write.includes('/h/.claude.json'), 'then it is read only')
})
