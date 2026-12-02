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
 * says so.
 *
 * Settings: `sandbox` in `config/runs.json` ({ on, home, network, read, write, gvisor, sessionBus, tools: { <adapter
 * type>: { the same } } }), and `sandbox` in a bot's own settings over that. `on: false` switches it off.
 */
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
 * @returns {{ words: string[], write: string[], read: string[], hidden: string[], network: string, home: string, env: object }}
 */
export function sandboxPlan(input, deps = {}) {
  const { cwd, env = {}, command = '', adapterType = '', dataDir = '', runDir = '', scratch = '', extraRead = [], extraWrite = [], hide = [], settings = sandboxSettings() } = input
  const home = input.home || env.HOME || os.homedir()
  const exists = deps.exists || fs.existsSync
  const isDir = deps.isDir || ((p) => { try { return fs.statSync(p).isDirectory() } catch { return false } })
  const which = deps.which || onPath
  const real = deps.real || fs.realpathSync
  const gitDir = deps.gitDir || gitFolderOf
  const at = (t) => placeOf(t, { home, env })
  const runtime = env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? path.normalize(env.XDG_RUNTIME_DIR) : ''

  const write = new Set()
  const read = new Set()
  // Each place by its real path: a place reached through a link (a worktree's node_modules) is mounted where it really is.
  const canon = (p) => { try { return real(p) } catch { return p } }
  const addW = (p) => { if (p && exists(p)) write.add(canon(p)) }
  const addR = (p) => { if (p && exists(p)) read.add(canon(p)) }

  // Its own folder and git folder, its temp folder.
  if (cwd) addW(path.resolve(cwd))
  const git = cwd ? gitDir(cwd) : ''
  if (git) addW(git)
  if (scratch) addW(scratch)
  // Its tool, and what every run needs.
  const tool = TOOL_PLACES[adapterType] || { write: [], read: [] }
  for (const p of [...tool.write, ...COMMON.write]) addW(at(p))
  for (const p of [...tool.read, ...COMMON.read]) addR(at(p))
  // Its program, the folders on its PATH, and the places its settings name (a gitconfig, a settings file).
  for (const p of programPlaces(command, env, { which, real })) addR(packageRoot(p))
  // A place that holds the whole home or Botyard's home is never shown by being named (`BOTYARD_HOME=~/.botyard`).
  const tooWide = (p) => inside(home, p) || (dataDir && inside(dataDir, p)) || (runtime && inside(p, runtime))
  for (const dir of String(env.PATH || '').split(':')) if (dir && path.isAbsolute(dir) && !tooWide(path.normalize(dir))) addR(path.normalize(dir))
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.includes(':') || ['PWD', 'OLDPWD', 'HOME', 'SHELL'].includes(key)) continue
    const p = path.normalize(value)
    if (!tooWide(p)) addR(p)
  }
  // Botyard's own home: the crew's folder (its scripts keep their state there), the run's folder, the scripts' key.
  if (dataDir) {
    addW(path.join(dataDir, 'crew'))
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
  for (const p of settings.read) addR(at(p))
  for (const p of settings.write) addW(at(p))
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
  for (const c of covers) words.push('--tmpfs', c)
  const mounts = [...keep(read).map((p) => ['r', p]), ...keep(write).map((p) => ['w', p])]
    .sort((a, b) => a[1].split('/').length - b[1].split('/').length || (a[0] === 'r' ? -1 : 1))
  const done = []
  for (const [kind, p] of mounts) {
    // A place inside one already shown as much (a folder on the PATH inside a shown program folder) needs no mount of its own.
    if (done.some(([k, d]) => inside(p, d) && (k === 'w' || kind === 'r'))) continue
    // The system's own folders are already there, read-only.
    if (kind === 'r' && !covers.some((c) => inside(p, c)) && !inside(p, '/tmp')) continue
    done.push([kind, p])
    words.push(kind === 'w' ? '--bind' : '--ro-bind', p, p)
  }
  for (const p of hidden) words.push(...(isDir(p) ? ['--tmpfs', p] : ['--ro-bind', '/dev/null', p]))
  // The session bus, when opened: only its socket is put back, not the rest of the session's folder.
  const bus = settings.sessionBus && runtime ? path.join(runtime, 'bus') : ''
  if (bus && exists(bus)) words.push('--bind', bus, bus)
  for (const c of covers) words.push('--remount-ro', c)
  words.push('--unshare-pid', '--unshare-ipc', '--unshare-uts', '--hostname', 'botyard-run')
  if (settings.network === 'closed') words.push('--unshare-net')
  words.push('--chdir', cwd ? path.resolve(cwd) : '/')

  // The ways out of the run through the desktop session are not passed in.
  const outEnv = { ...env }
  for (const key of ['SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'GNOME_KEYRING_CONTROL', ...(settings.sessionBus ? [] : ['DBUS_SESSION_BUS_ADDRESS'])]) delete outEnv[key]
  return { words, write: keep(write).sort(), read: keep(read).sort(), hidden: hidden.sort(), network: settings.network, home: settings.home, sessionBus: Boolean(bus && exists(bus)), env: outEnv }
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
