/**
 * A run's sandbox: what the run's tool can see and change on this computer.
 *
 * Every run of a bot is started inside bubblewrap (`bwrap`, free, in every Linux distribution) when it is installed:
 *
 * - The system is read-only.
 * - The owner's home is hidden: the run sees an empty, read-only home with only the places it needs put back. Those
 *   are the run's tool (its program, read-only; its own settings and cache folders, writable but for what changes
 *   what the person's own tool does: codexHolds, claudeHolds), the folders on its
 *   PATH, the files its settings point at, and what the owner lists. `home: "read"` in the settings shows the whole
 *   home read-only instead, still with the secret places hidden.
 * - It can write only its own folder (the job's worktree), what a commit needs in the repository's git folder (gitHolds),
 *   its own temp folder, its tool's own folders, and what the owner lists as `write`.
 * - Secret places stay hidden even inside a place that is shown: ssh and gpg keys, cloud and git credentials, browser
 *   profiles, the desktop's key ring and session bus. Botyard's own home is hidden except the crew folder, the run's
 *   own folder and the scripts' key.
 * - It has its own process and message-queue namespaces: it sees only its own processes.
 * - The network is open by default (the model APIs need it). A run marked `network: "closed"` (a check that needs no
 *   AI) has none at all, not even the engine's API.
 *
 * gVisor (`runsc`) is used on top when it is installed and the owner switches it on (`gvisor: true`): the tool then
 * talks to gVisor's own kernel, not this computer's. Without bubblewrap the run starts as before and the health page
 * says so. Neither does one whose bubblewrap cannot build the layout (canHold: a dry start, kept a day per layout).
 * A busy computer is neither: a trial that does not answer, or a path that keeps going away, stops the run.
 *
 * Settings: `sandbox` in `config/runs.json` ({ on, home, network, read, write, gvisor, sessionBus, bwrap, tools: {
 * <adapter type>: { the same } } }), and `sandbox` in a bot's own settings over that. `on: false` switches it off.
 *
 * Where no sandbox holds a run (another system, no bubblewrap, switched off), the owner key is still not there to read
 * (it is not a file: caller.mjs), bubblewrap alone still hides the keys folder where it is installed (boundary.mjs),
 * and each tool is given its own rules for Botyard's keys and settings (key-rules.mjs).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lift, searcher } from './find-repositories.mjs'
import { GIT_WORKTREES, JOB_MARK, OPEN_MARK, worktreeDir } from './names.mjs'

/** Places that hold keys, passwords and sign-ins. Never shown to a run, whatever else is shown around them. */
export const SECRETS = [
  '~/.ssh', '~/.gnupg', '~/.aws', '~/.azure', '~/.kube', '~/.docker/config.json', '~/.netrc', '~/.git-credentials',
  '~/.password-store', '~/.pki', '~/.local/share/keyrings', '~/.config/gh', '~/.config/hub', '~/.config/gcloud',
  '~/.mozilla', '~/.thunderbird', '~/snap/firefox', '~/.var/app', '~/.config/google-chrome', '~/.config/google-chrome-beta',
  '~/.config/chromium', '~/.config/BraveSoftware', '~/.config/microsoft-edge', '~/.config/vivaldi', '~/.config/opera',
  '~/.config/Signal', '~/.config/discord', '~/.config/Slack', '~/.config/evolution', '~/.local/share/evolution',
  '~/.config/Code/User/globalStorage', '~/.vscode', '~/.npmrc', '~/.pypirc', '~/.cargo/credentials', '~/.cargo/credentials.toml',
]

/**
 * Each tool's own places. `write`: its settings, sessions and cache, which it changes as it works. `read`: its program.
 * Found by running each tool in the sandbox and watching what it refused (studio/test/sandbox.test.mjs proves them).
 */
export const TOOL_PLACES = {
  claude_local: { write: ['~/.claude', '~/.claude.json', '~/.cache/claude', '~/.cache/claude-cli-nodejs', '~/.local/state/claude'], read: ['~/.local/share/claude', '~/.local/bin'] },
  codex_local: { write: ['$CODEX_HOME', '~/.codex'], read: [] },
  opencode_local: { write: ['~/.local/share/opencode', '~/.cache/opencode', '~/.local/state/opencode'], read: ['~/.config/opencode', '$XDG_CONFIG_HOME'] },
  gemini_local: { write: ['~/.gemini'], read: [] },
  acp_local: { write: ['~/.gemini'], read: [] },
}

/**
 * What in a person's `~/.codex` changes what their own Codex does or runs (its documentation and source, 0.169): settings,
 * hooks, command rules, instructions and memories, the variables it starts with, skills, prompts, helper agents, plugins,
 * what it was told of the models, timed work, its background service and the program itself where Codex installed it
 * there. The text is what stands in for a file that is not there, so that a run cannot make it.
 */
export const CODEX_FILES = { 'config.toml': '', 'managed_config.toml': '', 'environments.toml': '', 'hooks.json': '{}\n', 'AGENTS.md': '', 'AGENTS.override.md': '', '.env': '', 'models_cache.json': '' }
export const CODEX_FOLDERS = ['rules', 'skills', 'prompts', 'agents', 'plugins', '.tmp', 'packages', 'memories', 'automations', 'app-server-daemon']
/** Codex runs what is in these (a shell's start-up lines, programs it puts on the PATH) and cannot work without them. */
export const CODEX_PRIVATE = ['tmp', 'shell_snapshots']
/** What Codex itself writes there as it works: sign-ins, sessions, history, databases. Whatever else is there is held. */
const CODEX_STATE = /^(auth\..*|\.credentials\.json|installation_id|(archived_)?sessions|history\.jsonl|session_index\.jsonl|log|generated_images|thread-writer-locks|.*\.sqlite(-\w+)?|.*\.lock)$/

/**
 * What in a person's `~/.claude` changes what their own Claude Code does or runs: what its documentation names ("Explore
 * the .claude directory", "Scheduled tasks") and what its own sandbox refuses to write (read in the program, 2.1.322).
 * Settings and the hooks in them, what their organisation sends and what they approved of it (with the signatures),
 * instructions (also the one for a bare `/loop`), timed tasks, key bindings, and the older global file `.config.json`,
 * which Claude reads instead of `~/.claude.json` when it has content (2.1.318 and 2.1.322 also when it can be written and
 * `~/.claude.json` is missing: so the stand-in is made without the write bit). The text is what stands in for a file that
 * is not there, so that a run cannot make it; each says nothing.
 */
export const CLAUDE_FILES = { 'settings.json': '{}\n', 'settings.local.json': '{}\n', 'cowork_settings.json': '{}\n', 'remote-settings.json': '{}\n', 'remote-settings.json.signature.json': '', 'remote-settings.json.signature-iat.json': '', 'remote-settings-consent.json': '{}\n', 'policy-limits.json': '{"restrictions": {}}\n', 'policy-limits.json.signature.json': '', 'policy-limits.json.signature-iat.json': '', 'policy-limits.json.stamp.json': '', 'keybindings.json': '{"bindings": []}\n', 'daemon.json': '{}\n', 'launch.json': '{"version": "0.0.1", "configurations": []}\n', 'scheduled_tasks.json': '{"tasks": []}\n', 'loop.md': '', 'CLAUDE.md': '', 'AGENTS.md': '', '.config.json': '' }
/** Folders of the same kind: programs, prompts, plugins, timed and background work, the browser's and the editor's links. */
export const CLAUDE_FOLDERS = ['hooks', 'commands', 'agents', 'skills', 'plugins', 'cowork_plugins', 'output-styles', 'rules', 'workflows', 'routines', 'themes', 'local', 'downloads', 'chrome', 'ide', 'jobs', 'daemon', 'seed-admin', 'scheduled-tasks', 'dev-mods']
/**
 * Claude writes what it then runs into these as it works (shell lines, a program that stands in for `rm`), and `backups`
 * holds copies of `~/.claude.json`.
 */
export const CLAUDE_PRIVATE = ['shell-snapshots', 'session-env', 'rm-guard', 'backups']
/** The folders Claude Code writes as it works: sessions, projects and their memory, histories, caches. */
const CLAUDE_STATE_FOLDERS = ['projects', 'sessions', 'agent-memory', 'teams', 'todos', 'tasks', 'plans', 'file-history', 'paste-cache', 'image-cache', 'uploads', 'debug', 'logs', 'statsig', 'telemetry', 'cache', 'usage-data', 'feedback', 'feedback-bundles']
/** And the files: the sign-in, the prompt history, counts, and the lock files of all of these. */
const CLAUDE_STATE_FILES = /^(\.credentials\.json|history\.jsonl|stats-cache\.json|mcp-needs-auth-cache\.json|\.last-[\w.-]+|.*\.lock)$/

/** What every run gets: shared package caches (written, so installs work) and the browsers a check opens. */
export const COMMON = { write: ['~/.npm', '~/.cache/node-gyp', '~/.cache/pip'], read: ['~/.cache/ms-playwright', '~/.gitconfig', '~/.config/git', '~/.local/lib', '~/.nvm', '~/.volta', '~/.bun', '~/.deno', '~/.cargo/bin', '~/.rustup', '~/.pyenv', '~/go/bin'] }

const listOf = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean) : [])

/**
 * The sandbox settings of one run: the bot's own over the owner's settings for its kind of tool (`tools.<adapter type>`)
 * over the owner's settings for every run over the defaults.
 */
export function sandboxSettings(settings = {}, own = {}, adapterType = '') {
  const all = settings?.sandbox && typeof settings.sandbox === 'object' ? settings.sandbox : {}
  const kind = all.tools && typeof all.tools === 'object' && all.tools[adapterType] && typeof all.tools[adapterType] === 'object' ? all.tools[adapterType] : {}
  const base = { ...all, ...kind, read: [...listOf(all.read), ...listOf(kind.read)], write: [...listOf(all.write), ...listOf(kind.write)] }
  const mine = own && typeof own === 'object' ? own : {}
  const pick = (name, fallback) => (mine[name] !== undefined ? mine[name] : base[name] !== undefined ? base[name] : fallback)
  return {
    on: pick('on', true) !== false && settings?.sandbox !== false && own !== false,
    home: pick('home', 'hide') === 'read' ? 'read' : 'hide',
    network: pick('network', 'open') === 'closed' ? 'closed' : 'open',
    read: [...listOf(base.read), ...listOf(mine.read)],
    write: [...listOf(base.write), ...listOf(mine.write)],
    gvisor: pick('gvisor', false) === true,
    // The desktop session bus lets a tool reach the key ring (where a tool like Antigravity keeps its sign-in), and so
    // every secret in it: shut unless the owner opens it, for the kinds of tool that need it.
    sessionBus: pick('sessionBus', false) === true,
    // The bubblewrap program to use, when the owner names one ('' is a computer with none: runs start without a sandbox).
    ...(typeof pick('bwrap', undefined) === 'string' ? { bwrap: pick('bwrap', undefined) } : {}),
  }
}

/** `~/x`, `$VAR/x` and full paths, as full paths; anything else ('' for a variable that is not set, or a relative path). */
export function placeOf(text, { home, env = {} } = {}) {
  let t = String(text || '').trim()
  if (!t) return ''
  const v = /^\$([A-Za-z_][A-Za-z0-9_]*)(\/.*)?$/.exec(t)
  if (v) {
    if (!env[v[1]]) return ''
    t = String(env[v[1]]) + (v[2] || '')
  }
  if (t === '~') return home
  if (t.startsWith('~/')) return path.join(home, t.slice(2))
  return path.isAbsolute(t) ? path.normalize(t) : ''
}

const inside = (place, root) => place === root || place.startsWith(root.endsWith('/') ? root : `${root}/`)

/**
 * Whether a Codex run needs `~/.codex`, the owner's own Codex folder: its CODEX_HOME is that folder or is not set, or
 * the sign-in there is a link into it (Codex renews the file the link leads to). crew/folders.py judges the same.
 */
export function needsOwnerCodex({ home, env = {}, cwd = '' }, { real = fs.realpathSync, readlink = fs.readlinkSync } = {}) {
  if (!env.CODEX_HOME) return true
  const canon = (p) => { try { return real(p) } catch { return p } }
  const spelled = (p) => path.join(canon(path.dirname(p)), path.basename(p))
  const theirs = canon(path.join(home, '.codex'))
  const mine = path.resolve(cwd || '/', env.CODEX_HOME)
  if (canon(mine) === theirs) return true
  // Each step of the link: the owner's auth.json may itself be a link to somewhere else.
  let at = path.join(mine, 'auth.json')
  for (let step = 0; step < 40; step++) {
    let to = ''
    try { to = readlink(at) } catch { return false }
    at = path.resolve(canon(path.dirname(at)), to)
    if (inside(spelled(at), theirs)) return true
  }
  return false
}

/**
 * The git folders of the repository a folder is in: `own`, the one its working tree uses (a linked worktree's is its
 * folder under `.git/worktrees`), and `common`, the one it shares with its other worktrees (the same for a plain
 * checkout). Both '' when the folder is not in a repository.
 */
export function gitFoldersOf(cwd, { read = (f) => fs.readFileSync(f, 'utf8'), stat = (p) => fs.statSync(p) } = {}) {
  const none = { own: '', common: '' }
  let at = path.resolve(cwd || '/')
  for (;;) {
    const dot = path.join(at, '.git')
    let s = null
    try { s = stat(dot) } catch { s = null }
    if (s?.isDirectory()) return { own: dot, common: dot }
    if (s?.isFile()) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(read(dot))
        if (!m) return none
        const own = path.resolve(at, m[1].trim())
        let common = own
        try { common = path.resolve(own, read(path.join(own, 'commondir')).trim()) } catch { /* not a linked worktree */ }
        return { own, common }
      } catch { return none }
    }
    const up = path.dirname(at)
    if (up === at) return none
    at = up
  }
}

/** The git folder a run's commits land in: a worktree's is its repository's own `.git`, a plain checkout's its `.git`. */
export const gitFolderOf = (cwd, deps) => gitFoldersOf(cwd, deps).common

/** The folder a command's program lives in, followed through links (a tool installed by npm is a link to its package). */
function programPlaces(command, env, { which, real }) {
  const found = command && path.isAbsolute(command) ? command : which(command, env)
  if (!found) return []
  const out = [path.dirname(found)]
  try { const r = real(found); if (r !== found) out.push(path.dirname(r)) } catch { /* a dangling link */ }
  return out
}

const onPath = (name, env) => {
  for (const dir of String(env?.PATH || '').split(':').filter(Boolean)) {
    try { const p = path.join(dir, name); if (fs.statSync(p).isFile()) return p } catch { /* not here */ }
  }
  return ''
}

const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/opt', '/snap', '/nix']

/** The real paths of the links in a folder on the PATH that point out of it (a dangling link is left out). */
function linkTargets(dir, deps = {}) {
  const list = deps.list || ((d) => { try { return fs.readdirSync(d) } catch { return [] } })
  const isLink = deps.isLink || ((p) => { try { return fs.lstatSync(p).isSymbolicLink() } catch { return false } })
  const real = deps.real || fs.realpathSync
  const out = []
  for (const name of list(dir)) {
    const p = path.join(dir, name)
    if (!isLink(p)) continue
    try { const r = real(p); if (!inside(r, dir)) out.push(r) } catch { /* a dangling link */ }
  }
  return out
}

/** The npm package root a program inside `node_modules` belongs to: its whole package is needed, not only its bin folder. */
const packageRoot = (dir) => {
  const at = dir.lastIndexOf('/node_modules/')
  if (at < 0) return dir
  const rest = dir.slice(at + '/node_modules/'.length).split('/')
  return dir.slice(0, at) + '/node_modules/' + (rest[0].startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1)).join('/')
}

/**
 * The mounts laid over the places a run may write, one per path: 'rw' (put back writable), 'ro' (read-only), 'cover' (an
 * empty read-only folder where there is none), 'own' (an empty folder in memory, the run's own), or bubblewrap's words
 * for it. A read-only mount holds only what is under it: a folder above it could be renamed aside and copied back without
 * it. A mount point cannot be renamed, so each folder between a held place and the place it is written through is mounted
 * on itself. `make` lists the files that must be there before the start, because a file that is not there cannot be
 * mounted on (makeHeld); `clear` the folders that must not stay behind empty (clearHeld).
 */
function newHolds({ exists, isDir, isLink, canon, written, outer }) {
  const at = new Map()
  const make = []
  const clear = []
  const shut = (p) => at.has(p) && at.get(p) !== 'rw' && at.get(p)[0] !== '--bind-try'
  // Up to the place it is written through, or to one already decided: above that everything is held or mounted. Under a
  // held one nothing can be renamed, and nothing is opened.
  const way = (p) => {
    const top = outer(p)
    if (!top) return
    const steps = []
    let d = p
    for (; d !== top && !at.has(d); d = path.dirname(d)) steps.push(d)
    if (!shut(d)) for (const step of steps) at.set(step, 'rw')
  }
  // A link cannot be mounted on, only what it leads to.
  const there = (p, kind = 'ro') => { const c = canon(p); if (written(c)) { way(path.dirname(c)); at.set(c, kind) } }
  /** Whether what a run would make at `p` is refused, or stays in memory, already: the nearest place above it is held. */
  const closed = (p) => {
    const top = outer(p)
    if (!top) return true
    let d = path.dirname(p)
    while (d !== top && inside(d, top) && !at.has(d)) d = path.dirname(d)
    return shut(d)
  }
  /**
   * Where a name that is not there would be made, '' where nothing can be. A `.git` file may name a git folder that is
   * gone (another job's, removed) or never was: a stand-in under a read-only folder, a file or a link that leads out is
   * one bubblewrap cannot make, and it would refuse the whole layout. A file in the way is held, so the run cannot put a
   * folder in its place.
   */
  const spot = (p) => {
    let d = path.dirname(p)
    while (!exists(d) && !isLink(d) && d !== path.dirname(d)) d = path.dirname(d)
    if (!exists(d)) return ''
    const c = path.join(canon(d), path.relative(d, p))
    if (!isDir(d)) { if (!at.has(canon(d)) && !closed(canon(d))) there(d); return '' }
    return written(c) && !closed(c) ? c : ''
  }
  /** The same for one made from outside before the start: also under a read-only folder, when that folder is there. */
  const outside = (p) => { const d = path.dirname(p); return exists(d) && isDir(d) && canon(d) === d ? p : spot(p) }
  const unmade = (p, find, hold) => { const c = !isLink(p) && written(p) ? find(p) : ''; if (c) hold(c) }
  return {
    make,
    clear,
    way,
    spot,
    put: (p, words) => at.set(p, words),
    // Read-only, with what is opened inside it put over it afterwards: it keeps its names as they are.
    lock: (p) => { if (written(p)) { way(path.dirname(p)); at.set(p, 'ro') } },
    open: (p) => { if (exists(p) && !isLink(p) && !shut(p)) at.set(p, 'rw') },
    ro: (p) => { if (exists(p)) there(p) },
    own: (p) => { if (exists(p)) there(p, 'own'); else unmade(p, spot, (c) => at.set(c, 'own')) },
    file: (p, text, mode) => { if (exists(p)) there(p); else unmade(p, outside, (c) => { make.push({ path: c, text, ...(mode ? { mode } : {}) }); at.set(c, 'ro') }) },
    folder: (p) => { if (exists(p)) there(p); else unmade(p, spot, (c) => at.set(c, 'cover')) },
    // The real folder, made where there is none: what git outside puts in it later is seen, and not written.
    real: (p) => { if (exists(p)) there(p); else unmade(p, outside, (c) => { make.push({ path: c, dir: true }); at.set(c, 'ro') }) },
    has: (p) => at.has(p),
    drop: (which) => { for (const p of [...at.keys()]) if (which(p)) at.delete(p) },
    save: () => [new Map(at), make.length, clear.length],
    load: ([was, made, cleared]) => { at.clear(); for (const [p, kind] of was) at.set(p, kind); make.length = made; clear.length = cleared },
    // Bubblewrap's words for all of it, counted.
    size: () => { let n = 0; for (const kind of at.values()) n += Array.isArray(kind) ? kind.length : kind === 'cover' ? 4 : kind === 'own' ? 2 : 3; return n },
    // The mounts that cost: bubblewrap reads the whole list of mounts again for each of these.
    binds: () => { let n = 0; for (const kind of at.values()) if (kind === 'rw' || kind === 'ro' || (Array.isArray(kind) && kind[0].includes('bind'))) n += 1; return n },
    // A folder with one file in it, made where there is none, read-only. One the project fills itself stays open, but in
    // its place. A file or a link of that name is the project's and is left alone.
    kept: (p, name, text) => {
      if (isLink(p) || !written(p) || (exists(p) && !isDir(p))) return
      const file = path.join(p, name)
      let names = []
      let mine = true
      try {
        names = exists(p) ? fs.readdirSync(p) : []
        mine = !names.length || (names.length === 1 && names[0] === name && fs.readFileSync(file, 'utf8') === text)
      } catch { mine = false /* not readable: somebody's */ }
      if (!mine) { way(p); return }
      if (!names.length) make.push({ path: file, text, folder: true })
      way(path.dirname(p))
      at.set(p, 'ro')
    },
    // Outermost first: a mount covers what was mounted under it before. A place gone by the start is left out ("try").
    words: () => [...at].sort((a, b) => a[0].split('/').length - b[0].split('/').length).flatMap(([p, kind]) => {
      if (Array.isArray(kind)) return kind
      if (kind === 'cover') return ['--perms', '0555', '--tmpfs', p]
      return kind === 'own' ? ['--tmpfs', p] : [kind === 'rw' ? '--bind-try' : '--ro-bind-try', p, p]
    }),
  }
}

/** What a commit, a merge or a fetch in a worktree writes in the shared git folder. */
const COMMON_WRITES = ['objects', 'refs', 'logs', 'reftable', 'lfs', 'rr-cache']
/** Folders in a git folder that lead git to programs or to another repository, held also where there is none. */
const LEADS = ['hooks', 'remotes', 'branches', GIT_WORKTREES, 'modules']
/**
 * What keeps git from taking a checkout's own folder for a git folder. When `.git` is not usable (a run can remove `HEAD`
 * from it) git tries the folder around it, and reads `commondir` there before any settings: a folder of that name ends git
 * with an error. It ignores itself, so `status`, `add`, `stash -u` and `clean -fd` pass it by.
 */
const STOP = { name: 'commondir', file: '.gitignore', text: '# Kept by Botyard: with this folder here, git never takes the project folder for a git folder and runs what is in it.\n*\n' }
const GIT_NAMES = [...COMMON_WRITES, ...LEADS, 'HEAD', 'config', 'config.worktree', 'commondir', 'description', 'index', 'info', 'packed-refs', 'shallow', 'FETCH_HEAD', 'ORIG_HEAD']
/** Where a run finds the shared git folder as it is, read-only, inside its own view of it. */
const REAL = 'held'

/**
 * The shared git folder as a run in a worktree sees it: a folder in memory at its place, so git can make its lock files at
 * the top (to clear the mark of a cherry-pick or a rebase it locks `packed-refs`), and nothing made there reaches the disk.
 * What a commit writes is the real folder, the other folders are read-only, and each file is a link to the real one: read
 * as it is now, also after git outside replaced it, and never written.
 *
 * Git locks what a link leads to, but follows only five links (lockfile.c, MAXDEPTH): so `packed-refs` is five links away
 * from the real file, and its lock is made here. The rewrite itself must fail, or a `git gc` in the run would leave the
 * real one without the branches it had packed: a folder stands where git writes the new file. A git that follows more links
 * locks beside the real file, is refused, and says so.
 */
function sharedView(holds, g, { exists, isDir, isLink, canon, list, open: opened }) {
  holds.put(g, ['--tmpfs', g])
  holds.put(path.join(g, REAL), ['--ro-bind', g, path.join(g, REAL)])
  const link = (name, to) => holds.put(path.join(g, name), ['--symlink', to, path.join(g, name)])
  let names = list(g).filter((n) => n !== REAL && exists(path.join(g, n)))
  // A run in the checkout itself can fill the folder with names, until bubblewrap refuses the layout: then only git's own.
  if (names.length > 80) names = names.filter((n) => GIT_NAMES.includes(n))
  for (const name of names) {
    const p = path.join(g, name)
    const open = COMMON_WRITES.includes(name) && !isLink(p)
    if (open) opened(p)
    if (isDir(p) || isLink(p) || name === 'HEAD') holds.put(p, [open ? '--bind-try' : '--ro-bind-try', canon(p), p])
    else if (!name.startsWith('packed-refs')) link(name, `${REAL}/${name}`)
  }
  // What is not there leads to where it would be, so making it is refused aloud and not lost with the run.
  for (const name of [...COMMON_WRITES, 'shallow', 'config.worktree']) if (!names.includes(name)) link(name, `${REAL}/${name}`)
  for (const name of LEADS) if (!names.includes(name)) holds.put(path.join(g, name), ['--perms', '0555', '--tmpfs', path.join(g, name)])
  const step = (n) => (n ? `packed-refs.${n}` : 'packed-refs')
  for (let n = 0; n < 5; n++) link(step(n), step(n + 1))
  link(step(5), `${REAL}/packed-refs`)
  holds.put(path.join(g, `${step(5)}.new`), ['--perms', '0555', '--tmpfs', path.join(g, `${step(5)}.new`)])
}

/**
 * The most mounts the git holds of one run may take. Bubblewrap reads the list of mounts again for each, so the time grows
 * with the square of them (400 take 1.4 seconds, 820 take 5), and past 9000 words in all it refuses the layout, which would
 * leave the run with no sandbox at all. So both have a limit, and what does not fit is read-only as a whole. Other jobs'
 * folders are opened for writing only up to MOST_OPEN, read-only up to MOST_READ, and shown empty after that.
 */
export const MOST_HOLDS = 1000
export const MOST_WORDS = 7000
export const MOST_OPEN = 500
export const MOST_READ = 700
/** And the ones used last, this many, also past that. */
const NEWEST_OPEN = 12

/**
 * Host git runs outside any sandbox, so the names in a git folder that can lead it to code are held from the run, as far
 * as a mount can hold them (the list, why each is held as it is and what stays open: studio/DECISIONS.md, "What a
 * sandboxed run cannot leave for git outside to run, and what it still can").
 *
 * - A git folder the run only shares (its folder is a linked worktree): what a commit writes and the worktree's own folder
 *   under `worktrees` are open, and the rest is out of reach (sharedView). A mount on a single file is gone once git
 *   outside replaces that file; this stays.
 * - A git folder whose own working tree the run writes (a plain checkout, a submodule): git makes its index, HEAD and
 *   lock files at the top of it, so it stays writable, and each name that leads to code is held by itself. A run can
 *   still make it unusable, so the folder around it is kept from being taken in its place (STOP).
 *
 * That goes for the run's own repository, for each place opened for it, and for every repository that is there when it starts
 * deeper in one of those (`roots`): a run in the folder that holds all the projects has all of them below it. The jobs'
 * folders of those repositories are held too: their `.git` file, and their own folder under `worktrees`.
 * @returns `lend`: the git folders in which a new job folder may be made for the run (second-worktree.mjs); `unread`,
 *   `crowded` and `others`: what is read-only as a whole, because it was not looked through or did not fit.
 */
function gitHolds(holds, { git, own, write, roots = [], job = '', skip = () => false }, { exists, isDir, isLink, canon, look, list = (d) => { try { return fs.readdirSync(d) } catch { return [] } } }) {
  const written = (p) => write.some((w) => inside(p, w))
  const text = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
  const direct = new Set()
  const common = new Set()
  const sort = (g) => (path.basename(g) === '.git' && written(path.dirname(g)) ? direct : common).add(g)
  if (git) (own === git ? direct.add(git) : sort(git))
  // A `.git` that is a file names the git folder: swapped for a folder, it would bring hooks of its own.
  const gitFile = (tree) => {
    const f = path.join(tree, '.git')
    if (!exists(f) || isDir(f) || isLink(f) || !written(f)) return
    holds.way(tree)
    holds.ro(f)
  }
  const trees = new Set()
  /** Other jobs' folders (linked worktrees), each with its folder under `worktrees` when that is the run's to write. */
  const linked = new Map()
  const isGit = (g) => isDir(g) && ['HEAD', 'config', 'objects'].some((n) => exists(path.join(g, n)))
  /** The git folder of a folder whose `.git` is a file, put with the others. */
  const byFile = (tree) => {
    trees.add(tree)
    const at = gitFoldersOf(tree)
    if (at.common && written(canon(at.common))) { if (at.own === at.common) direct.add(canon(at.own)); else sort(canon(at.common)) }
  }
  for (const w of write) {
    const g = path.basename(w) === '.git' ? w : path.join(w, '.git')
    // Also one an earlier run left without its HEAD: the next could write its settings, and then put HEAD back.
    if (isGit(g)) sort(canon(g))
    else if (exists(g) && !isDir(g)) byFile(path.dirname(g))
    else if (exists(path.join(w, 'HEAD')) && exists(path.join(w, 'objects'))) common.add(w)
  }

  // The names each git folder a working tree uses can lead git to code by. A missing one is stood in for, or the run
  // could make it: an empty `config.worktree` says nothing, and `commondir` naming its own folder changes nothing
  // (an empty one would stop git).
  const each = (g, linkedOwn) => {
    holds.file(path.join(g, 'config.worktree'), '')
    if (linkedOwn) for (const name of ['commondir', 'gitdir']) holds.ro(path.join(g, name))
    else {
      holds.file(path.join(g, 'commondir'), '.\n')
      holds.file(path.join(g, 'config'), '')
      for (const name of [...LEADS, path.join('objects', 'info')]) holds[name === GIT_WORKTREES ? 'real' : 'folder'](path.join(g, name))
    }
    // The folder is held, also where there is none yet: a submodule's git folder made by the run would be used by the next
    // `git submodule update` outside, hooks and all. In a worktree's own folder an empty one must not stay behind: git
    // takes it for a submodule and does not remove the worktree.
    const modules = path.join(g, 'modules')
    if (linkedOwn && !isLink(modules) && !list(modules).length) holds.clear.push(modules)
    holds.folder(modules)
    submodules(modules)
  }
  // A submodule's git folder is a git folder like any other; its name may hold slashes. `core.worktree` names its tree.
  const modulesIn = (dir, depth = 0) => (depth < 6 ? list(dir) : []).flatMap((name) => {
    const m = path.join(dir, name)
    if (!isDir(m) || isLink(m)) return []
    return exists(path.join(m, 'HEAD')) ? [m] : modulesIn(m, depth + 1)
  })
  const treeOf = (m) => { const tree = /^\s*worktree\s*=\s*"?([^"\n]+)"?\s*$/m.exec(text(path.join(m, 'config'))); return tree ? canon(path.resolve(m, tree[1])) : '' }
  const submodules = (dir) => {
    const all = modulesIn(dir)
    // Too many to open each: the folder they are in is read-only, and their working trees are closed with the rest.
    if (all.length > 1 && all.length * 14 > room() / 2) { crowded.push(dir); return }
    for (const m of all) {
      holds.open(m)
      each(m, false)
      if (treeOf(m)) gitFile(treeOf(m))
    }
  }
  /** The folder of one job under `worktrees`, written by the run, and the files that lead git elsewhere held in it. */
  const openOne = (a, tree) => {
    if (a) { holds.open(a); each(a, true) }
    if (tree) gitFile(tree)
  }
  // The folders under `worktrees`: the run's own is written. Those of other trees it writes come after everything else.
  const worktrees = (g) => {
    for (const name of list(path.join(g, GIT_WORKTREES))) {
      let a = path.join(g, GIT_WORKTREES, name)
      // One that is open for a run, or was left so (second-worktree.mjs), is a link to a folder in this git folder.
      if (isLink(a) && canon(a) === path.join(g, `${OPEN_MARK}${name}`)) a = canon(a)
      if (!isDir(a) || isLink(a)) continue
      const dot = text(path.join(a, 'gitdir')).trim()
      const tree = dot ? canon(path.dirname(path.resolve(a, dot))) : ''
      if (a === own || write.includes(tree)) openOne(a, tree)
      else if (tree && exists(tree) && written(tree)) linked.set(tree, a)
    }
  }
  const lend = []
  const crowded = []
  /** What the run writes, and what of that is read-only as a whole: the nearest one above a place decides. */
  const kept = new Set(write)
  const shut = new Set()
  const inShut = (p) => {
    let [near, closed] = ['', false]
    for (const k of kept) if (k.length > near.length && inside(p, k)) near = k
    for (const s of shut) if (s.length > near.length && inside(p, s)) [near, closed] = [s, true]
    return closed
  }
  const room = () => Math.min(MOST_HOLDS - holds.binds(), Math.floor((MOST_WORDS - holds.size()) / 3))
  /** The git folder itself, or where a missing one would be made: '' when the run cannot write or make it. */
  const place = (g) => (!written(g) ? '' : exists(g) ? g : holds.spot(g))
  const openDirect = (named) => {
    const g = place(named)
    if (!g) return
    holds.way(g)
    if (path.basename(g) === '.git') holds.kept(path.join(path.dirname(g), STOP.name), STOP.file, STOP.text)
    each(g, false)
    worktrees(g)
    if (path.basename(g) === '.git' && !isLink(path.join(g, GIT_WORKTREES))) lend.push(g)
  }
  const openCommon = (named) => {
    const g = place(named)
    if (!g || direct.has(g)) return
    holds.way(g)
    sharedView(holds, g, { exists, isDir, isLink, canon, list, open: (p) => kept.add(p) })
    shut.add(g)
    kept.delete(g)
    holds.folder(path.join(g, 'objects', 'info'))
    // A worktree kept inside the git folder is put back over it.
    for (const p of write) if (p !== g && inside(p, g) && exists(path.join(p, '.git'))) { holds.open(p); kept.add(p) }
    worktrees(g)
  }

  // The repositories that are deeper in the run's folder and in each folder opened for it (find-repositories.mjs).
  /** Read-only as a whole. What was opened inside it stays open, and nothing else that was mounted there. */
  const close = (p) => {
    if (inShut(p)) return
    kept.delete(p)
    shut.add(p)
    holds.lock(p)
    holds.drop((k) => k !== p && inside(k, p) && inShut(k))
    for (const w of write) if (w !== p && inside(w, p) && !inShut(w)) holds.open(w)
  }
  /**
   * Shown empty: it costs bubblewrap no time, where each read-only folder costs more than the one before. The folders on the
   * way to it are held in their place like those to any other (`way`), or one could be moved aside with the job folder in it.
   */
  const empty = (p) => {
    if (inShut(p)) return
    if ([...write, ...kept].some((w) => w !== p && inside(w, p))) return close(p)
    kept.delete(p)
    shut.add(p)
    holds.drop((k) => inside(k, p))
    holds.way(path.dirname(p))
    holds.put(p, ['--perms', '0555', '--tmpfs', p])
    emptied += 1
  }
  let emptied = 0
  const found = new Set()
  const deeper = (at, search) => {
    const got = search(at, (dir) => {
      if (isDir(path.join(dir, '.git'))) return true
      const f = gitFoldersOf(dir)
      if (f.own === f.common || write.includes(dir)) return true
      if (!linked.has(dir)) linked.set(dir, '')
      return false
    })
    for (const dir of got.repositories) if (dir !== at && !linked.has(dir) && !write.includes(dir)) found.add(dir)
    for (const dir of got.bare) if (dir !== at) found.add(dir)
    return got.unread
  }
  const unread = []
  for (const root of roots) if (path.basename(root) !== '.git') unread.push(...deeper(root, look({ skip: (p) => roots.includes(p) || skip(p) })))
  for (const p of unread) close(p)
  for (const g of [...direct]) openDirect(g)
  for (const g of [...common]) openCommon(g)
  for (const tree of trees) gitFile(tree)

  // Each of the rest is held name by name as long as there is room, the ones nearest the top first, and read-only as a
  // whole after that. When not even that fits, it is the folder above them. What a hold takes is not guessed but tried,
  // and taken back when it does not leave room to close the ones that are left: a run can prepare the folder for the next.
  const near = (a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1)
  /** Words that must stay free: for the job folders not looked at yet, which can each be shown empty. */
  let owed = 0
  const attempt = (hold, after, most = MOST_HOLDS) => {
    const was = [direct, common, trees, linked, kept, shut].map((all) => [all, [...all]])
    const [mounts, lent] = [holds.save(), lend.length]
    hold()
    if (holds.binds() + after <= most && holds.size() + 3 * after + owed <= MOST_WORDS) return true
    holds.load(mounts)
    lend.length = lent
    for (const [all, had] of was) { all.clear(); for (const x of had) if (all instanceof Map) all.set(...x); else all.add(x) }
    return false
  }
  /** For each of `places`: the mounts it takes to close the ones after it, with the folders on the way to them. */
  const later = (places) => {
    const seen = new Set()
    const out = []
    for (const p of [...places].reverse()) {
      out.unshift(seen.size)
      const root = roots.filter((r) => inside(p, r)).sort(near).pop() || p
      for (let d = p; d !== root && inside(d, root); d = path.dirname(d)) seen.add(d)
    }
    return out
  }
  /** The places that can each be closed if they must be. When there are too many, folders above them are closed at once. */
  const fit = (places) => {
    const left = [...places].filter((p) => !inShut(p)).sort(near)
    if (!left.length || later(['', ...left])[0] <= room() / 2) return left
    for (const root of [...roots].sort((a, b) => near(b, a))) {
      const mine = left.filter((p) => inside(p, root) && !inShut(p))
      if (mine.length) for (const p of lift(mine, root, Math.max(1, Math.floor(room() / 4)))) { if (!left.includes(p)) crowded.push(p); close(p) }
    }
    return left.filter((p) => !inShut(p))
  }
  const openRepository = (dir) => {
    kept.add(dir)
    const g = path.join(dir, '.git')
    const [d, c] = [new Set(direct), new Set(common)]
    if (isGit(g)) sort(canon(g))
    else if (exists(g) && !isDir(g)) byFile(dir)
    else if (!exists(g)) common.add(dir)
    // A submodule's git folder is held with the repository it is in.
    for (const n of [...direct]) if (!d.has(n) && !holds.has(n)) openDirect(n)
    for (const n of [...common]) if (!c.has(n) && !holds.has(n)) openCommon(n)
    if (trees.has(dir)) gitFile(dir)
  }
  const byRepository = (dirs, after = 0) => {
    const rest = later(dirs)
    dirs.forEach((dir, i) => { if (!inShut(dir) && !attempt(() => openRepository(dir), rest[i] + after)) { crowded.push(dir); close(dir) } })
  }
  byRepository(fit(found), Math.min(2 * linked.size, room() / 2))
  // Other jobs' folders: this job's own from before first, then the ones used last. Past the room there is, read-only, and
  // past that empty, one by one: with the folder they are all in read-only, no job could get one there (second-worktree.mjs).
  const used = (a) => { try { return fs.statSync(path.join(a, 'index')).mtimeMs } catch { return 0 } }
  const mine = (a) => Boolean(job && a) && text(path.join(a, JOB_MARK)).trim() === job
  const done = new Set()
  const inTrees = look({ skip })
  let others = 0
  const openTree = ({ tree, a }, after, most, read = MOST_HOLDS) => {
    if (inShut(tree)) return
    let left = []
    found.clear()
    if (!attempt(() => {
      kept.add(tree)
      left = deeper(tree, inTrees)
      for (const p of left) close(p)
      if (!inShut(tree)) openOne(a, tree)
    }, after, most)) {
      if (holds.binds() + after < read && holds.size() + 6 + 3 * after + owed <= MOST_WORDS) { others += 1; close(tree) } else empty(tree)
      return
    }
    unread.push(...left)
    byRepository([...found].sort(near), after)
  }
  // Again as long as one that was opened had another in it.
  for (;;) {
    const all = [...linked].filter(([tree]) => !done.has(tree) && !inShut(tree)).map(([tree, a]) => ({ tree, a, mine: mine(a), used: a ? used(a) : 0 }))
      .sort((x, y) => Number(y.mine) - Number(x.mine) || y.used - x.used)
    if (!all.length) break
    for (const { tree } of all) done.add(tree)
    const first = all.filter((t, i) => t.mine || i < NEWEST_OPEN)
    const rest = all.slice(first.length)
    // Each of them can be shown empty when there is room for that and for the folders on the way to them all.
    owed = 4 * all.length + 600
    const ways = attempt(() => { for (const { tree } of all) if (!inShut(tree)) holds.way(path.dirname(tree)) }, 100)
    owed = ways ? 4 * all.length : 0
    if (ways) {
      for (const t of all) { owed -= 4; openTree(t, 0, first.includes(t) ? MOST_HOLDS : MOST_OPEN, MOST_READ) }
      continue
    }
    const after = later(all.map((t) => t.tree))
    first.forEach((t, i) => openTree(t, Math.min(after[i], room() / 2)))
    const fits = new Set(fit(rest.map((t) => t.tree)))
    others += rest.length - fits.size
    const kin = rest.filter((t) => fits.has(t.tree))
    const then = later(kin.map((t) => t.tree))
    kin.forEach((t, i) => openTree(t, then[i], MOST_OPEN))
  }
  const all = [...new Set([...trees, ...linked.keys(), ...kept])].filter((p) => exists(path.join(p, '.git')))
  return { lend: lend.filter((g) => !inShut(worktreeDir(path.dirname(g), ''))), unread, crowded, others, emptied, repositories: { open: all.filter((p) => !inShut(p)), before: [...all, ...shut] } }
}

/**
 * A tool held by this sandbox alone writes its own settings folder as it works; the files there that say what it may do
 * stay as they are. The person's own `~/.codex`, given to a run for the sign-in, is held but for what Codex writes: the
 * sign-in alone when the run's Codex keeps its state elsewhere, else its state too (CODEX_STATE), and an empty folder of
 * the run's own for each it runs things from (CODEX_PRIVATE). The top of the folder stays writable: Codex renews a sign-in
 * with a new file beside the old one, so a name nobody has listed could still be made there.
 */
function codexHolds(holds, { mine, theirs }, { list = (d) => { try { return fs.readdirSync(d) } catch { return [] } } }) {
  if (mine) for (const name of ['config.toml', 'gitconfig']) holds.ro(path.join(mine, name))
  if (!theirs) return
  const same = !mine || mine === theirs
  for (const [name, text] of Object.entries(CODEX_FILES)) holds.file(path.join(theirs, name), text)
  for (const name of CODEX_FOLDERS) holds.folder(path.join(theirs, name))
  for (const name of CODEX_PRIVATE) holds[same ? 'own' : 'folder'](path.join(theirs, name))
  for (const name of list(theirs)) if (!CODEX_PRIVATE.includes(name) && !(same ? CODEX_STATE.test(name) : name.startsWith('auth.'))) holds.ro(path.join(theirs, name))
}

/**
 * The person's own Claude Code folder, in a run that writes it for the sign-in and its sessions: held but for what Claude
 * writes there (CLAUDE_STATE_FOLDERS and CLAUDE_STATE_FILES), with an empty folder of the run's own for each it runs things
 * from (CLAUDE_PRIVATE). The top of the folder stays writable, as Codex's does, so a sign-in can be renewed with a new file
 * and a name nobody has listed could still be made there.
 *
 * A held name that is a link (settings kept with a person's dotfiles) cannot be mounted on, only what it leads to: in a
 * writable folder the run could take the link away and write a file of that name. Then the top of the folder is read-only
 * for the run and the state is opened inside it, so what is not there is made before the start, and stays.
 */
function claudeHolds(holds, dir, { exists, isLink, list = (d) => { try { return fs.readdirSync(d) } catch { return [] } } }) {
  const names = list(dir)
  const state = (name) => CLAUDE_STATE_FOLDERS.includes(name) || CLAUDE_STATE_FILES.test(name)
  if (names.some((name) => !state(name) && isLink(path.join(dir, name)))) {
    holds.lock(dir)
    const stand = (name, kind, entry) => {
      const p = path.join(dir, name)
      if (exists(p) || isLink(p)) return
      holds.make.push({ path: p, ...entry })
      holds.put(p, kind)
    }
    for (const name of CLAUDE_STATE_FOLDERS) stand(name, 'rw', { dir: true })
    stand('history.jsonl', 'rw', { text: '' })
    for (const name of CLAUDE_FOLDERS) stand(name, 'ro', { dir: true })
    for (const name of CLAUDE_PRIVATE) stand(name, 'own', { dir: true })
    // Not the lock files: one that is mounted cannot be removed by the run that waits for it.
    for (const name of names) if (state(name) && !name.endsWith('.lock')) holds.open(path.join(dir, name))
  }
  for (const [name, text] of Object.entries(CLAUDE_FILES)) holds.file(path.join(dir, name), text, name === '.config.json' ? 0o444 : undefined)
  for (const name of CLAUDE_FOLDERS) holds.folder(path.join(dir, name))
  for (const name of CLAUDE_PRIVATE) holds.own(path.join(dir, name))
  for (const name of names) if (!CLAUDE_PRIVATE.includes(name) && !state(name)) holds.ro(path.join(dir, name))
}

/**
 * The files a plan holds that were not there, made before the start: each appears whole, so git outside never reads half
 * of one, and one made meanwhile is left as it is. Returns the paths that could not be made.
 */
export function makeHeld(files = []) {
  const failed = []
  for (const { path: p, text, folder, dir, mode = 0o666 } of files) {
    if (dir) {
      try { fs.mkdirSync(p, { recursive: true }) } catch { failed.push(p) }
      continue
    }
    const next = `${p}.new-${process.pid}`
    try {
      if (folder) fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(next, text, { flag: 'wx', mode })
      fs.linkSync(next, p)
    } catch (err) { if (err.code !== 'EEXIST' || !fs.existsSync(p)) failed.push(p) }
    try { fs.unlinkSync(next) } catch { /* never made */ }
  }
  return failed
}

/** Who holds a folder that must be cleared: one empty file per run in the computer's temp folder, named by its process. */
export const holdersOf = (p) => path.join(os.tmpdir(), `botyard-held-${process.getuid?.() ?? 0}`, encodeURIComponent(p).slice(-200))

/** Told before the start: a process (this one, or a job it left working outside the run) holds these folders. */
export function claimHeld(folders = [], pid = process.pid) {
  for (const p of folders) { try { fs.mkdirSync(holdersOf(p), { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(holdersOf(p), String(pid)), '') } catch { /* then it stays behind, empty */ } }
}

/**
 * Takes away the folders a run held that are still empty, unless another process that lives holds one: removed outside, a
 * mount on it is gone in every sandbox. One left for that is cleared by the next run that held it.
 */
export function clearHeld(folders = []) {
  for (const p of folders) if (freeHeld(p, { claimed: true })) { try { fs.rmdirSync(p) } catch { /* not empty, or never made */ } }
}

/** This process no longer holds `p`. True when no other that lives does. `claimed`: false too when nobody ever said so. */
export function freeHeld(p, { claimed = false } = {}) {
  try {
    fs.rmSync(path.join(holdersOf(p), String(process.pid)), { force: true })
    if (fs.readdirSync(holdersOf(p)).some((pid) => { try { process.kill(Number(pid), 0); return true } catch (err) { return err.code === 'EPERM' } })) return false
    fs.rmSync(holdersOf(p), { recursive: true, force: true })
    return true
  } catch { return !claimed }
}

/**
 * The whole plan for one run: which places it reads and writes, what is hidden, and bubblewrap's words for it.
 * @param input.cwd the run's folder; input.env its environment; input.command its program; input.adapterType its tool
 * @param input.dataDir Botyard's home; input.runDir the run's own folder there; input.scratch its temp folder
 * @param input.extraRead / input.extraWrite places the engine knows the run needs (its instructions file)
 * @param input.hide the places boundary.hiddenFor lists (keys, the owner's hidden places)
 * @param input.job the job the run works on: job folders made for it before in another repository are its own
 * @param input.held set for a tool whose own sandbox is left to this one (`{ write }`, the folders that sandbox let it write)
 * @returns {{ words: string[], write: string[], read: string[], hidden: string[], make: object[], clear: string[], drop: string[], network: string, home: string, env: object }}
 *   `drop`: the run's own copies of Claude's global files, taken away when the run ends
 *   `lend`: the git folders a new job folder may be made in for the run; `notes`: lines for the run's log
 */
export function sandboxPlan(input, deps = {}) {
  const { cwd, env = {}, command = '', adapterType = '', dataDir = '', runDir = '', scratch = '', extraRead = [], extraWrite = [], hide = [], held = null, job = '', settings = sandboxSettings() } = input
  const home = input.home || env.HOME || os.homedir()
  const exists = deps.exists || fs.existsSync
  const isDir = deps.isDir || ((p) => { try { return fs.statSync(p).isDirectory() } catch { return false } })
  const which = deps.which || onPath
  const real = deps.real || fs.realpathSync
  const gitDir = deps.gitDir || gitFolderOf
  const isLink = deps.isLink || ((p) => { try { return fs.lstatSync(p).isSymbolicLink() } catch { return false } })
  const ownerCodex = adapterType === 'codex_local' && needsOwnerCodex({ home, env, cwd }, deps)
  const at = (t) => placeOf(t, { home, env })
  const runtime = env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? path.normalize(env.XDG_RUNTIME_DIR) : ''

  const write = new Set()
  const read = new Set()
  // Each place by its real path: a place reached through a link (a worktree's node_modules) is mounted where it really is.
  const canon = (p) => { try { return real(p) } catch { return p } }
  // A place that holds the whole home or Botyard's home is never put back (a tool kept in a folder above the home would
  // show all of it); only the owner's own lists may name one.
  const holds = (p) => inside(home, p) || (dataDir && inside(dataDir, p))
  const addW = (p, own = false) => { if (p && exists(p) && (own || !holds(canon(p)))) write.add(canon(p)) }
  const addR = (p, own = false) => { if (p && exists(p) && (own || !holds(canon(p)))) read.add(canon(p)) }

  // Its own folder and git folder, its temp folder.
  if (cwd) addW(path.resolve(cwd))
  const git = cwd ? gitDir(cwd) : ''
  if (git) addW(git)
  if (scratch) addW(scratch)
  // Its tool, and what every run needs.
  const tool = TOOL_PLACES[adapterType] || { write: [], read: [] }
  // The owner's own Codex folder only when this run's sign-in is in it (needsOwnerCodex).
  for (const p of [...tool.write.filter((w) => w !== '~/.codex' || ownerCodex), ...COMMON.write]) addW(at(p))
  for (const p of [...tool.read, ...COMMON.read]) addR(at(p))
  // Its program, the folders on its PATH, and the places its settings name (a gitconfig, a settings file).
  // (a program in a folder too wide to show, one that also holds the home, is shown by itself)
  const program = command && path.isAbsolute(command) ? command : which(command, env)
  for (const p of programPlaces(command, env, { which, real })) {
    const root = packageRoot(p)
    if (holds(canon(root)) && program) { addR(program); try { addR(real(program)) } catch { /* a dangling link */ } } else addR(root)
  }
  // A place that holds the whole home or Botyard's home is never shown by being named (`BOTYARD_HOME=~/.botyard`).
  const tooWide = (p) => inside(home, p) || (dataDir && inside(dataDir, p)) || (runtime && inside(p, runtime))
  for (const dir of String(env.PATH || '').split(':')) {
    if (!dir || !path.isAbsolute(dir) || tooWide(path.normalize(dir))) continue
    addR(path.normalize(dir))
    // A program on the PATH that is a link (npm puts `bin/opencode` as a link into `lib/node_modules/opencode-ai`) needs
    // its target's package too, or inside the sandbox it is a dangling link and the tool looks not installed (runs fail "OpenCode is not installed"). The system's own folders are already there.
    if (SYSTEM_DIRS.some((d) => inside(path.normalize(dir), d))) continue
    for (const target of linkTargets(path.normalize(dir), deps)) {
      const root = packageRoot(path.dirname(target))
      if (!holds(canon(root))) addR(root)
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.includes(':') || ['PWD', 'OLDPWD', 'HOME', 'SHELL'].includes(key)) continue
    const p = path.normalize(value)
    if (!tooWide(p)) addR(p)
  }
  // Botyard's own home: the crew's folder (its scripts keep their state there), the run's folder, the scripts' key.
  // A run held in place of the tool's own sandbox gets the crew's folder read-only, as that sandbox had it: the guards
  // and the links to them are in it, and only the folders the bot's settings name are written.
  if (dataDir) {
    if (held) addR(path.join(dataDir, 'crew'))
    else addW(path.join(dataDir, 'crew'))
    // The crew's one folder for what a bot's scripts write (botyard-wait's list of waits), and what the settings name.
    if (held) addW(path.join(dataDir, 'crew', 'bot-writes'))
    for (const p of held?.write || []) addW(p)
    if (runDir) addR(runDir)
    addR(path.join(dataDir, 'keys', 'engine-scripts.key'))
  }
  // The files its command line names (a settings file, a script) and their folders: a script loads its neighbours.
  for (const a of input.args || []) {
    const t = String(a)
    if (!t.startsWith('/') || t.includes('\n') || t.length >= 4096 || !exists(t)) continue
    const p = path.normalize(t)
    const dirs = isDir(p) ? [p] : [path.dirname(p), path.dirname(canon(p))]
    if (!isDir(p)) addR(p)
    for (const d of dirs) if (!tooWide(d)) addR(d)
  }
  for (const p of extraRead) addR(at(p) || p)
  for (const p of extraWrite) addW(at(p) || p)
  // The owner's own lists.
  for (const p of settings.read) addR(at(p), true)
  for (const p of settings.write) addW(at(p), true)
  for (const p of write) read.delete(p)

  // Claude Code's folders: the person's `~/.claude`, and the one CLAUDE_CONFIG_DIR names. Their global files hold the MCP
  // servers Claude starts, and Claude rewrites them all the time: a run that may write one gets a copy of its own, made
  // beside its temp folder (which it cannot reach there), and what it writes is dropped with the copy.
  const readText = deps.readFile || ((f) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } })
  const writes = (p) => [...write].some((w) => inside(p, w))
  const theirClaude = path.join(home, '.claude')
  const claudeDirs = [...new Set([theirClaude, at(env.CLAUDE_CONFIG_DIR)].filter((d) => d && isDir(d)).map(canon))]
  const globals = [path.join(home, '.claude.json'), path.join(theirClaude, '.config.json'), ...(env.CLAUDE_CONFIG_DIR ? ['.claude.json', '.config.json'].map((n) => path.join(at(env.CLAUDE_CONFIG_DIR), n)) : [])]
  const copies = []
  for (const file of new Set(globals)) {
    if (!exists(file) || !writes(canon(file))) continue
    const text = readText(file)
    if (!text) continue
    const copy = scratch ? `${path.resolve(scratch)}.claude-${copies.length}.json` : ''
    if (!copy || writes(copy)) { copies.push({ file }); continue }
    copies.push({ file, copy, text })
  }
  // The file itself is not mounted to be written: the copy goes where it would be. With nowhere for a copy, it is read.
  for (const { file, copy } of copies) { write.delete(canon(file)); if (!copy) read.add(canon(file)) }

  // Nothing secret is shown by being under a shown place, and nothing in the system's own folders is "shown" (it is there).
  // By their real paths too: a hidden place inside a linked folder (a notes vault that is a link) is hidden where it really is.
  const secrets = [...SECRETS.map(at), ...hide].filter((p) => p && exists(p)).flatMap((p) => [...new Set([p, canon(p)])])
  const shown = (p) => settings.home === 'read' ? inside(p, home) || [...read, ...write].some((s) => inside(p, s)) : [...read, ...write].some((s) => inside(p, s))
  const hidden = [...new Set(secrets.filter((p) => shown(p) || !inside(p, home)))]
  const asked = new Set([...settings.read, ...settings.write].map(at).filter(Boolean).flatMap((p) => [p, canon(p)]))
  const veiled = (p) => hidden.some((h) => inside(p, h)) && !asked.has(p)
  const keep = (list) => [...list].filter((p) => !veiled(p))

  // Bubblewrap's words, in the order they must be mounted: system, covers, then each place from the outside in.
  const words = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp']
  const covers = []
  if (settings.home === 'hide' && home && home !== '/') covers.push(home)
  // Botyard's home is covered where it would show: under a home shown read-only, or outside the home (not in /tmp, which is the run's own).
  if (dataDir && (settings.home === 'read' || !inside(dataDir, home)) && !inside(dataDir, '/tmp')) covers.push(dataDir)
  if (runtime && exists(runtime)) covers.push(runtime)
  // A cover is an empty folder the run cannot write (0555), made so at once: no later remount, which some machines'
  // bubblewrap refuses (a home under /tmp on GitHub's Ubuntu runners: "Can't remount readonly").
  for (const c of covers) words.push('--perms', '0555', '--tmpfs', c)
  const mounts = [...keep(read).map((p) => ['r', p]), ...keep(write).map((p) => ['w', p])]
    .sort((a, b) => a[1].split('/').length - b[1].split('/').length || (a[0] === 'r' ? -1 : 1))
  // The folders on the way to a place inside a cover are made first, as unwritable as the cover: left to bubblewrap
  // they would be writable (only in memory, never on the disk, but a write the run should be refused all the same).
  const made = new Set()
  const way = (p) => {
    const c = covers.filter((cv) => inside(p, cv) && p !== cv).sort((a, b) => b.length - a.length)[0]
    if (!c) return
    const steps = path.relative(c, path.dirname(p)).split(path.sep).filter((x) => x && x !== '.')
    let at = c
    for (const step of steps) {
      at = path.join(at, step)
      if (!made.has(at)) { made.add(at); words.push('--perms', '0555', '--dir', at) }
    }
  }
  const done = []
  for (const [kind, p] of mounts) {
    // A place inside one already shown as much (a folder on the PATH inside a shown program folder) needs no mount of its own.
    if (done.some(([k, d]) => inside(p, d) && (k === 'w' || kind === 'r'))) continue
    // The system's own folders are already there, read-only.
    if (kind === 'r' && !covers.some((c) => inside(p, c)) && !inside(p, '/tmp')) continue
    done.push([kind, p])
    way(p)
    words.push(kind === 'w' ? '--bind' : '--ro-bind', p, p)
  }
  const written = (p) => [...write].some((w) => inside(p, w))
  // What host git would run code from stays as it is (gitHolds), and so do the files that say what the tool may do.
  const outer = (p) => done.filter(([k, d]) => k === 'w' && inside(p, d)).map(([, d]) => d).sort((a, b) => a.length - b.length)[0]
  const keeps = newHolds({ exists, isDir, isLink, canon, written: (p) => written(p) && !veiled(p), outer })
  const own = cwd && !deps.gitDir ? gitFoldersOf(cwd).own : ''
  // The folders looked through for repositories: the run's own, each one opened for it, and the crew's. Not its tool's.
  const roots = [...new Set([cwd && path.resolve(cwd), ...[...settings.write, ...extraWrite, ...(held?.write || [])].map((p) => at(p) || p), dataDir && path.join(dataDir, 'crew')].filter((p) => p && isDir(p)).map(canon))].filter((p) => write.has(p) && !veiled(p))
  const git_ = gitHolds(keeps, { git: git && canon(git), own: own && canon(own), write: [...write], roots, job, skip: (p) => veiled(p) || p === dataDir }, { exists, isDir, isLink, canon, list: deps.list, look: deps.look || searcher })
  const shared = git ? path.join(canon(git), 'config') : ''
  if (held) codexHolds(keeps, { mine: env.CODEX_HOME ? canon(env.CODEX_HOME) : '', theirs: ownerCodex ? canon(path.join(home, '.codex')) : '' }, { list: deps.list })
  for (const dir of claudeDirs) if (writes(dir)) claudeHolds(keeps, dir, { exists, isLink, list: deps.list })
  keeps.own(path.join(home, '.cache', 'claude'))
  // Inside a folder the run writes, the file is held read-only under its copy: replaced outside, the copy's mount goes.
  for (const { file } of copies) keeps.ro(file)
  words.push(...keeps.words())
  // A home shown read-only has the file at its place: the copy goes over what it leads to.
  for (const { file, copy } of copies) if (copy) words.push('--bind-try', copy, settings.home === 'read' || writes(canon(path.dirname(file))) ? canon(file) : file)
  for (const p of hidden) way(p)
  for (const p of hidden) words.push(...(isDir(p) ? ['--perms', '0555', '--tmpfs', p] : ['--ro-bind', '/dev/null', p]))
  // The session bus, when opened: only its socket is put back, not the rest of the session's folder.
  const bus = settings.sessionBus && runtime ? path.join(runtime, 'bus') : ''
  if (bus && exists(bus)) words.push('--bind', bus, bus)
  words.push('--unshare-pid', '--unshare-ipc', '--unshare-uts', '--hostname', 'botyard-run')
  if (settings.network === 'closed') words.push('--unshare-net')
  words.push('--chdir', cwd ? path.resolve(cwd) : '/')

  // The ways out of the run through the desktop session are not passed in.
  const outEnv = { ...env }
  for (const key of ['SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'GNOME_KEYRING_CONTROL', ...(settings.sessionBus ? [] : ['DBUS_SESSION_BUS_ADDRESS'])]) delete outEnv[key]
  return { words, write: keep(write).sort(), read: keep(read).sort(), hidden: hidden.sort(), gitConfig: shared && exists(shared) ? shared : '', gitOwn: own, make: [...keeps.make, ...copies.filter((c) => c.copy).map((c) => ({ path: c.copy, text: c.text, mode: 0o600 }))], clear: keeps.clear, lend: git_.lend, repositories: git_.repositories, notes: gitNotes(git_), drop: copies.flatMap((c) => (c.copy ? [c.copy] : [])), network: settings.network, home: settings.home, sessionBus: Boolean(bus && exists(bus)), env: outEnv }
}

/** What the git holds took from the run beyond the usual, in lines for its log. */
function gitNotes({ unread, crowded, others, emptied }) {
  const some = (list) => `${list.slice(0, 20).join(', ')}${list.length > 20 ? ` and ${list.length - 20} more` : ''}`
  return [
    ...(unread.length ? [`Read-only in this run, because Botyard could not look through all of it for git repositories: ${some(unread)}.`] : []),
    ...(crowded.length ? [`Read-only in this run, because there are more git repositories here than can be held one by one: ${some(crowded)}.`] : []),
    ...(others ? [`${others} other job folder${others === 1 ? ' is' : 's are'} read-only in this run (the ones used longest ago): there are too many to hold each open.`] : []),
    ...(emptied ? [`${emptied} other job folder${emptied === 1 ? '' : 's'}, used longest ago, ${emptied === 1 ? 'is' : 'are'} shown empty in this run: there are too many to hold each.`] : []),
  ]
}

/** The one line a run's record carries about how it was held. */
export function sandboxLine({ tool = '', network = 'open', home = 'hide', write = [], sessionBus = false, why = '' } = {}) {
  if (!tool) return `Not sandboxed: ${why || 'bubblewrap is not installed'}`
  const by = tool === 'gvisor' ? 'gVisor and bubblewrap' : 'bubblewrap'
  return `Sandboxed by ${by}: system read-only, home ${home === 'read' ? 'read-only' : 'hidden'}, writes ${write.length} place${write.length === 1 ? '' : 's'}, network ${network}${sessionBus ? ', desktop session bus open' : ''}`
}

/** Whether runs can be sandboxed here, for the health page: bubblewrap installed and able to start, gVisor installed. */
export function sandboxHealth({ platform = process.platform, find = (n) => onPath(n, process.env), run } = {}) {
  if (platform !== 'linux') return { ok: false, tool: '', gvisor: false, why: 'Sandboxing runs needs Linux; runs start without one' }
  const bwrap = find('bwrap')
  const gvisor = Boolean(find('runsc'))
  if (!bwrap) return { ok: false, tool: '', gvisor, why: 'bubblewrap is not installed, so runs are not sandboxed (install the bubblewrap package)' }
  if (run) {
    try {
      const got = run(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--unshare-ipc', 'true'], { stdio: 'ignore', timeout: 8000 })
      if (got.status !== 0) return { ok: false, tool: '', gvisor, why: 'bubblewrap is installed but cannot start here (user namespaces are off?), so runs are not sandboxed' }
    } catch (err) { return { ok: false, tool: '', gvisor, why: `bubblewrap could not be started: ${err.message}` } }
  }
  return { ok: true, tool: bwrap, gvisor, why: '' }
}

// ── whether this machine's bubblewrap can build a layout ────────────────────────────

export const PROBE_FILE = 'sandbox-probe.json'
const PROBE_KEEP_MS = 24 * 3600_000
const PROBE_MOST = 200

/** Where the answers are kept: `<Botyard's home>/state/sandbox-probe.json` ('' with no home). */
export const probeFile = (dataDir) => (dataDir ? path.join(dataDir, 'state', PROBE_FILE) : '')

/**
 * A layout's shape: its words with the places that change from run to run (the run's folder, its temp folder, its
 * worktree) named instead of spelled, so runs of one bot on one project share one answer.
 */
export function layoutKey(bwrap, words, places = {}) {
  let text = [bwrap, ...words].join('\0')
  for (const [name, at] of Object.entries(places).filter(([, at]) => at && at.length > 1).sort((a, b) => b[1].length - a[1].length)) text = text.split(at).join(`<${name}>`)
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

const readProbes = (file) => { try { const got = JSON.parse(fs.readFileSync(file, 'utf8')); return got && typeof got === 'object' && !Array.isArray(got) ? got : {} } catch { return {} } }

/** An answer is only kept to save a second: a file that cannot be written is never a reason to stop a run. */
function keepAnswer(file, key, answer) {
  if (!file || !key) return
  try {
    const next = Object.fromEntries(Object.entries({ ...readProbes(file), [key]: answer }).filter(([, v]) => answer.at - Number(v?.at) < PROBE_KEEP_MS).sort((a, b) => b[1].at - a[1].at).slice(0, PROBE_MOST))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(next))
    fs.renameSync(`${file}.${process.pid}.tmp`, file)
  } catch { /* asked again next time */ }
}

const TRIAL_TIMES = [1, 3]
/** No answer in time, or no process or memory to spare for one: a busy computer, not a layout it cannot build. */
const NO_ANSWER = /ETIMEDOUT|\bE(AGAIN|NOMEM|MFILE|NFILE)\b|Cannot allocate memory|Resource temporarily unavailable/

/** Whether a path the layout needs on this computer is missing: what a bind shows, and the folder the run starts in. */
const namesMissing = (words) => words.some((w, i) => ['--ro-bind', '--bind', '--dev-bind', '--chdir'].includes(w) && !fs.existsSync(words[i + 1]))

/**
 * Whether bubblewrap can build this layout here: a dry start of the same words with `true`, asked once per layout and
 * kept a day. A machine whose bubblewrap cannot (a mount it refuses, user namespaces switched off) runs as before,
 * and the answer says why, for the run's record and the health checklist.
 * Two answers say nothing about the computer and are never kept: a trial that did not answer (`silent`, asked again with
 * three times the time) and one of a layout that needs a path this computer no longer has (`gone`). Any other refusal may
 * still come from a change on disk, which one trial cannot tell: a run asks through settleLayout, which says
 * `keepRefusal: false` here and keeps the refusal itself once it is sure. A refusal kept without `sure` is asked again.
 * @returns {{ ok: boolean, why: string, cached: boolean, silent?: true, gone?: true }}
 */
export function canHold(bwrap, words, { env, key, file = '', run = spawnSync, now = Date.now(), keepRefusal = true } = {}) {
  const hit = key && file && readProbes(file)[key]
  if (hit && now - Number(hit.at) < PROBE_KEEP_MS && (hit.ok || hit.sure)) return { ok: Boolean(hit.ok), why: String(hit.why || ''), cached: true }
  let ok = false
  let why = ''
  let silent = false
  for (const times of TRIAL_TIMES) {
    try {
      // SIGKILL: a trial that is past its time is over, whatever it does with a softer signal.
      const got = run(bwrap, [...words, '--', 'true'], { env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: times * (15_000 + 10 * words.length), killSignal: 'SIGKILL' })
      ok = got.status === 0
      const said = ok ? '' : String(got.stderr || got.error?.message || `bubblewrap ended with ${got.status ?? got.signal}`).trim()
      why = said.split('\n')[0].slice(0, 300)
      silent = !ok && (got.signal === 'SIGKILL' || got.signal === 'SIGTERM' || NO_ANSWER.test(`${got.error?.code} ${said}`))
    } catch (err) {
      why = String(err?.message || err).slice(0, 300)
      silent = NO_ANSWER.test(`${err?.code} ${why}`)
    }
    if (!silent) break
  }
  if (silent) return { ok, why, cached: false, silent }
  if (!ok && namesMissing(words)) return { ok, why, cached: false, gone: true }
  if (ok || keepRefusal) keepAnswer(file, key, { ok, why, at: now, ...(ok ? {} : { sure: true }) })
  return { ok, why, cached: false }
}

/** How many times a layout may turn out to have changed under its trial before the run is given up. */
const MOST_CHANGES = 3

/**
 * Tries a run's layout until the answer is about this computer and not about something that changed on it meanwhile.
 * Every word of a layout is made from what was on disk a moment before (what is shown, the covers inside another job's git
 * folder, a file or a folder at a hidden place), and what bubblewrap says when that is no longer so depends on where it
 * stumbles. So its message is not read: after a refusal the layout is made again.
 *
 * - It came out different: the disk changed, and the new one is tried. After MOST_CHANGES of those: `gone`.
 * - It came out the same: it is tried once more, because a folder removed for the trial and put back after it leaves no
 *   trace in the words. Refused twice, with the same words before, between and after: bubblewrap cannot build it here.
 *   Only this refusal is kept.
 *
 * When something an earlier layout named was removed after it was made, no refusal is believed, also not of a new layout
 * that is refused every time: what was left behind may be the reason. The answer is `gone`.
 *
 * The first trial itself can leave something behind (a stand-in for a missing file), so an honest refusal can come after
 * one change.
 * @param make gives `{ words, env, key }`, from the disk as it is now
 * @param between runs before each new layout: takes back what the last one made, and may throw to end the run
 * @param over true when the run has nothing left to start for: the last answer is given as it is
 * @returns canHold's answer about the layout made last
 */
export async function settleLayout(bwrap, make, { file = '', between = async () => {}, over = () => false, run, now } = {}) {
  /** The places a layout names that are there once it is made. */
  const placed = ({ words }) => words.filter((w) => w.startsWith('/') && fs.existsSync(w))
  let layout = make()
  let there = placed(layout)
  let removed = false
  let changes = 0
  let again = false
  for (;;) {
    const fit = canHold(bwrap, layout.words, { env: layout.env, key: layout.key, file, run, now, keepRefusal: false })
    if (fit.ok || fit.silent || over()) return fit
    // Looked at before `between`, which takes back what the layout itself had made.
    removed ||= !there.every((p) => fs.existsSync(p))
    if (fit.cached) return removed ? { ...fit, gone: true } : fit
    await between()
    const next = make()
    const same = !fit.gone && next.words.length === layout.words.length && next.words.every((w, i) => w === layout.words[i])
    if (same && again) {
      if (removed) return { ...fit, gone: true }
      keepAnswer(file, layout.key, { ok: false, why: fit.why, at: now ?? Date.now(), sure: true })
      return fit
    }
    if (!same && ++changes === MOST_CHANGES) return { ...fit, gone: true }
    again = same
    layout = next
    there = placed(layout)
  }
}

/** The layouts this machine's bubblewrap refused in the last day, newest first (for the health checklist). */
export function refusedLayouts(file, { now = Date.now() } = {}) {
  return Object.entries(file ? readProbes(file) : {}).filter(([key, v]) => !key.startsWith(HIDE_KEY) && v && !v.ok && now - Number(v.at) < PROBE_KEEP_MS).map(([, v]) => v).sort((a, b) => b.at - a.at)
}

/** What the keeper names its question "can bubblewrap hide Botyard's keys from a run no sandbox holds" (run-one.mjs). */
export const HIDE_KEY = 'hide-'

/** The times in the last day bubblewrap could not even hide the keys from a run with no sandbox, newest first. */
export function refusedHides(file, { now = Date.now() } = {}) {
  return Object.entries(file ? readProbes(file) : {}).filter(([key, v]) => key.startsWith(HIDE_KEY) && v && !v.ok && now - Number(v.at) < PROBE_KEEP_MS).map(([, v]) => v).sort((a, b) => b.at - a.at)
}
