/**
 * A run's sandbox: what the run's tool can see and change on this computer.
 *
 * Every run of a bot is started inside bubblewrap (`bwrap`, free, in every Linux distribution) when it is installed:
 *
 * - The system is read-only.
 * - The owner's home is hidden: the run sees an empty, read-only home with only the places it needs put back. Those
 *   are the run's tool (its program, read-only; its own settings and cache folders, writable), the folders on its
 *   PATH, the files its settings point at, and what the owner lists. `home: "read"` in the settings shows the whole
 *   home read-only instead, still with the secret places hidden.
 * - It can write only its own folder (the job's worktree, and the repository's git folder so it can commit), its own
 *   temp folder, its tool's own folders, and what the owner lists as `write`.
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
 * The git folder a run must be able to write to commit: for a worktree, the repository's own `.git` (objects, refs and
 * the worktree's entry all live there); for a plain checkout, its `.git`. '' when the folder is not in a repository.
 */
export function gitFolderOf(cwd, { read = (f) => fs.readFileSync(f, 'utf8'), stat = (p) => fs.statSync(p) } = {}) {
  let at = path.resolve(cwd || '/')
  for (;;) {
    const dot = path.join(at, '.git')
    let s = null
    try { s = stat(dot) } catch { s = null }
    if (s?.isDirectory()) return dot
    if (s?.isFile()) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(read(dot))
        if (!m) return ''
        const own = path.resolve(at, m[1].trim())
        let common = own
        try { common = path.resolve(own, read(path.join(own, 'commondir')).trim()) } catch { /* not a linked worktree */ }
        return common
      } catch { return '' }
    }
    const up = path.dirname(at)
    if (up === at) return ''
    at = up
  }
}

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
 * The whole plan for one run: which places it reads and writes, what is hidden, and bubblewrap's words for it.
 * @param input.cwd the run's folder; input.env its environment; input.command its program; input.adapterType its tool
 * @param input.dataDir Botyard's home; input.runDir the run's own folder there; input.scratch its temp folder
 * @param input.extraRead / input.extraWrite places the engine knows the run needs (its instructions file)
 * @param input.hide the places boundary.hiddenFor lists (keys, the owner's hidden places)
 * @param input.held set for a tool whose own sandbox is left to this one (`{ write }`, the folders that sandbox let it write)
 * @returns {{ words: string[], write: string[], read: string[], hidden: string[], network: string, home: string, env: object }}
 */
export function sandboxPlan(input, deps = {}) {
  const { cwd, env = {}, command = '', adapterType = '', dataDir = '', runDir = '', scratch = '', extraRead = [], extraWrite = [], hide = [], held = null, settings = sandboxSettings() } = input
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
  // A hook runs outside any sandbox, at the next commit or merge: no run changes one, in the git folder of its project
  // or of a place it may write that is or holds a repository. A worktree's `.git` is a file that names its git folder,
  // and is held too, or the run could put a folder with hooks of its own there.
  const repos = new Set(git ? [canon(git)] : [])
  const gitFiles = []
  for (const w of write) {
    const g = path.basename(w) === '.git' ? w : path.join(w, '.git')
    if (exists(path.join(g, 'HEAD'))) repos.add(canon(g))
    else if (path.basename(g) === '.git' && exists(g) && !isDir(g) && !isLink(g) && written(g) && !veiled(g)) gitFiles.push(g)
  }
  // A read-only mount holds only what is under it: a folder above it can be renamed aside and copied back without it.
  // A mount point cannot be renamed, so each git folder, and each folder between it and the place it is written
  // through, is mounted on itself. Outermost first, and before the read-only mounts inside, which they would cover.
  const points = new Set()
  for (const target of [...repos, ...gitFiles.map((f) => path.dirname(f))]) {
    const outer = done.find(([k, d]) => k === 'w' && inside(target, d))?.[1]
    if (!outer || veiled(target)) continue
    for (let p = target; p !== outer; p = path.dirname(p)) points.add(p)
  }
  for (const p of [...points].sort((a, b) => a.split('/').length - b.split('/').length)) words.push('--bind', p, p)
  for (const f of gitFiles) words.push('--ro-bind', f, f)
  // A repository's shared config stays read-only: a worktree shares it with the main checkout, so a run's
  // `git config user.name` would change who everyone there commits as (git-identity.mjs), and `core.hooksPath` would
  // name hooks of the run's own. The rest of the git folder stays writable for commits, and the worktree's own config
  // (`git config --worktree`) too.
  const shared = git ? path.join(canon(git), 'config') : ''
  for (const g of repos) {
    const config = path.join(g, 'config')
    if (exists(config) && written(config) && !veiled(config)) words.push('--ro-bind', config, config)
    // A missing hooks folder is covered too, or the run could make it. (A linked one cannot be covered: a link is not a
    // place to mount on, so only its target is made read-only.)
    const hooks = path.join(g, 'hooks')
    if (!written(hooks) || veiled(hooks)) continue
    if (exists(hooks)) words.push('--ro-bind', hooks, hooks)
    else if (exists(g) && !isLink(hooks)) words.push('--perms', '0555', '--tmpfs', hooks)
  }
  // The tool writes its own settings folder as it works; the files there that say what it may do stay as they are.
  // That holds for the owner's own settings too, in a run that is given ~/.codex for its sign-in.
  if (held) {
    const pinned = new Set(env.CODEX_HOME ? ['config.toml', 'gitconfig'].map((name) => path.join(canon(env.CODEX_HOME), name)) : [])
    if (ownerCodex) pinned.add(path.join(canon(path.join(home, '.codex')), 'config.toml'))
    for (const p of pinned) if (exists(p) && written(p)) words.push('--ro-bind', p, p)
  }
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
  return { words, write: keep(write).sort(), read: keep(read).sort(), hidden: hidden.sort(), gitConfig: shared && exists(shared) ? shared : '', network: settings.network, home: settings.home, sessionBus: Boolean(bus && exists(bus)), env: outEnv }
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

/**
 * Whether bubblewrap can build this layout here: a dry start of the same words with `true`, asked once per layout and
 * kept a day. A machine whose bubblewrap cannot (a mount it refuses, user namespaces switched off) runs as before,
 * and the answer says why, for the run's record and the health checklist.
 * @returns {{ ok: boolean, why: string, cached: boolean }}
 */
export function canHold(bwrap, words, { env, key, file = '', run = spawnSync, now = Date.now() } = {}) {
  const kept = file ? readProbes(file) : {}
  const hit = key && kept[key]
  if (hit && now - Number(hit.at) < PROBE_KEEP_MS) return { ok: Boolean(hit.ok), why: String(hit.why || ''), cached: true }
  let ok = false
  let why = ''
  try {
    const got = run(bwrap, [...words, '--', 'true'], { env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 15_000 })
    ok = got.status === 0
    if (!ok) why = String(got.stderr || got.error?.message || `bubblewrap ended with ${got.status ?? got.signal}`).trim().split('\n')[0].slice(0, 300)
  } catch (err) { why = String(err?.message || err).slice(0, 300) }
  if (file && key) {
    try {
      const next = Object.fromEntries(Object.entries({ ...kept, [key]: { ok, why, at: now } }).filter(([, v]) => now - Number(v?.at) < PROBE_KEEP_MS).sort((a, b) => b[1].at - a[1].at).slice(0, PROBE_MOST))
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(next))
      fs.renameSync(`${file}.${process.pid}.tmp`, file)
    } catch { /* the answer is only kept to save a second; never a reason to stop a run */ }
  }
  return { ok, why, cached: false }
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
