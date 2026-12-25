/**
 * The Tools page's server side (docs/tools.md): the tools a yard has, and running one for the owner.
 *
 * A tool is a folder with a `tool.json` (lib/tool-manifest.mjs). They come from three places, a later one
 * replacing an earlier one of the same id:
 *
 *   crew/tools/<id>/                 the few that ship with Botyard and work on any fresh install
 *   each folder in "from"            folders the owner listed in `$BOTYARD_HOME/config/tools.json`
 *   $BOTYARD_HOME/tools/<id>/        the yard's own
 *
 * `config/tools.json`, all optional:
 *   { "from": ["/abs/folder/of/tools"], "folders": ["/abs/folder/to/pick/files/from"],
 *     "heavy": ["/abs/heavy-job-wrapper"], "path": ["/abs/bin"] }
 *
 * What a run is held to:
 *   - only a listed tool starts, with the argument list its manifest builds from checked inputs; no shell;
 *   - a file input is a real path inside the yard's folders (projects, the library's roots, "folders", and
 *     what earlier runs made), never a hidden file or folder, never the keys or the settings;
 *   - one run of a tool at a time unless the tool says `many`, and a few runs in all;
 *   - a time limit, after which it is stopped; "Stop" stops it sooner; stopping Botyard stops it too;
 *   - a tool that is `heavy` goes through the yard's heavy-job wrapper when one is named;
 *   - a tool that changes things outside the yard (`outside`) is listed and never started here;
 *   - every run is recorded in its own folder under `tool-runs/`: who, when, the inputs, the argument list,
 *     how it ended, and where the results are.
 *
 * A manifest is code the owner trusts, like a page of their own: it names a program that runs as the owner.
 * The folders tools are read from are the owner's to fill; nothing a bot's run may write is read here unless
 * the owner listed it.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn as nodeSpawn } from 'node:child_process'
import { homeShort, places, repoRoot, toolRunsDir, toolsDir } from './home.mjs'
import { BUILT_IN, KINDS, OUTSIDE, ToolError, TOOL_ID, buildArgs, checkInputs, inputView, readManifest, spanWords } from './tool-manifest.mjs'

// Killed from outside, not stopped here: SIGKILL, or code 137 from a wrapper that passed the kill on (128 + 9). On a
// PC this is nearly always the kernel freeing memory: a model tool that needs more than is free is killed mid-run.
export const KILLED_WORDS = 'The system killed it, almost always because the computer ran out of memory. Try again when less is running.'
export const killedBySystem = (code, sig) => sig === 'SIGKILL' || code === 137

export { ToolError }

const RUN_ID = /^\d{8}T\d{6}-[a-f0-9]{6}$/
const MAX_LIVE = 6
const KEEP_RUNS = 100
const MAX_OUTPUT = 4 * 1024 * 1024
const CHUNK = 64 * 1024
const KILL_WAIT_MS = 5000
const MAX_RESULTS = 200
const MAX_LISTED = 400
const FOLDERS_KEEP_MS = 30_000

/** What a result is served as. Anything else is a file to save. */
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', opus: 'audio/ogg',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', json: 'application/json', csv: 'text/plain; charset=utf-8', pdf: 'application/pdf',
}
const extOf = (file) => path.extname(file).slice(1).toLowerCase()
export const typeOf = (file) => TYPES[extOf(file)] || 'application/octet-stream'
/** How the page shows a result: a picture, a video, a sound, text to read, or a file to save. */
export const showAs = (file) => { const t = typeOf(file); return t.startsWith('image/') ? 'picture' : t.startsWith('video/') ? 'video' : t.startsWith('audio/') ? 'sound' : t.startsWith('text/') || t === 'application/json' ? 'text' : 'file' }

/** Variables of the service that a tool's program is not given: keys, tokens and passwords. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIAL|API_?KEY|_KEY$|^BOTYARD_PHONE_|^BOTYARD_OWNER_)/i

const inside = (file, folder) => file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`)
const hiddenBelow = (file, folder) => path.relative(folder, file).split(path.sep).some((part) => part.startsWith('.') && part !== '.')
const real = (file) => { try { return fs.realpathSync(file) } catch { return '' } }
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const writeJson = (file, value) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 1)); fs.renameSync(tmp, file) }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' } }

/** A run's id: when it started, to the second, and a few random characters. It sorts by time and is a safe folder name. */
function newRunId(now) {
  const d = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15)
  return `${d}-${crypto.randomBytes(3).toString('hex')}`
}

/** A program by name: an absolute path that can be run, or '' when it is not on this computer. */
export function findProgram(name, dirs) {
  const runnable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false } }
  if (path.isAbsolute(name)) return runnable(name) ? name : ''
  if (name.includes('/') || name.includes(path.sep)) return ''
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of dirs) for (const ext of exts) { const file = path.join(dir, name + ext); if (runnable(file)) return file }
  return ''
}

/** The yard's project folders, asked of the engine: none when it does not answer. */
async function projectFolders() {
  try {
    const { call, companyId } = await import('./engine.mjs')
    const projects = await call(`/companies/${await companyId()}/projects`)
    const out = []
    for (const project of Array.isArray(projects) ? projects : []) {
      if (project.archivedAt) continue
      for (const space of [project.primaryWorkspace, ...(project.workspaces || [])]) if (space?.cwd) out.push({ name: String(project.name || 'Project'), folder: String(space.cwd) })
    }
    return out
  } catch { return [] }
}

/**
 * The tools of one yard and their runs.
 *
 * @param {object} [options]
 * @param {object} [options.env]                 where the home folder is read from
 * @param {string} [options.shipped]             the folder of tools that come with Botyard
 * @param {() => Promise<{name, folder}[]>} [options.folders]   the yard's project folders
 * @param {string} [options.locked]              why nothing runs here (the sample yard), or ''
 */
export function createTools({ env = process.env, shipped = path.join(repoRoot(), 'crew', 'tools'), spawn = nodeSpawn, now = Date.now, folders = projectFolders, locked = '', log = () => {} } = {}) {
  const runsDir = () => toolRunsDir(env)
  const settingsFile = () => path.join(places(env).config, 'tools.json')
  /** runId → { child, tool, limit, kill, stopping, over, bytes } */
  const live = new Map()
  let keptFolders = { at: 0, list: [] }

  function settings() {
    const raw = readJson(settingsFile()) || {}
    const paths = (value) => (Array.isArray(value) ? value.filter((one) => typeof one === 'string' && path.isAbsolute(one)).slice(0, 40) : [])
    return { from: paths(raw.from), folders: paths(raw.folders), path: paths(raw.path), heavy: Array.isArray(raw.heavy) && raw.heavy.every((one) => typeof one === 'string') && path.isAbsolute(raw.heavy[0] || '') ? raw.heavy.slice(0, 10) : [] }
  }

  const searchDirs = (set) => [...set.path, ...String(env.PATH || process.env.PATH || '').split(path.delimiter).filter(Boolean)]

  /** Every tool folder in one place: `{ tools: Map, problems: [] }` added to. */
  function readFrom(folder, from, into) {
    let names = []
    try { names = fs.readdirSync(folder) } catch { return }
    for (const id of names.sort()) {
      const dir = path.join(folder, id)
      const file = path.join(dir, 'tool.json')
      if (!fs.existsSync(file)) continue
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        into.tools.set(id, readManifest(raw, { id, folder: real(dir) || dir, from }))
      } catch (err) {
        into.problems.push({ id: String(id).slice(0, 60), from, why: String(err?.message || err).slice(0, 300) })
      }
    }
  }

  /** Every tool this yard has, read fresh: a manifest that changed is in force on the next look. */
  function load() {
    const set = settings()
    const into = { tools: new Map(), problems: [] }
    readFrom(shipped, 'shipped', into)
    for (const folder of set.from) readFrom(folder, folder, into)
    readFrom(toolsDir(env), 'own', into)
    return { ...into, set }
  }

  /** The program a tool starts, and why it cannot start when it cannot. */
  function standing(tool, set) {
    const dirs = searchDirs(set)
    // {node} is the Node.js that runs Botyard, so a tool written in JavaScript needs nothing installed.
    const first = tool.command[0] === '{node}' ? process.execPath : tool.command[0].replaceAll('{tool}', tool.folder)
    const program = findProgram(first, dirs)
    if (locked) return { program, why: locked, blocked: 'locked' }
    if (tool.outside) return { program, why: `${OUTSIDE[tool.outside]}, so it is not started from this page. A bot does it on a job, where the step that leaves the yard asks you on a card.`, blocked: 'outside' }
    if (!program) return { program: '', why: `Not on this computer: ${path.basename(first)} was not found.`, blocked: 'missing' }
    const missing = tool.needs.filter((name) => !findProgram(name, dirs))
    if (missing.length) return { program, why: `Needs ${missing.join(' and ')}, which ${missing.length === 1 ? 'is' : 'are'} not on this computer.`, blocked: 'missing' }
    return { program, why: '', blocked: '' }
  }

  /** The folders a file may be picked from: `{ id, name, folder }`, each a real folder that is there. */
  async function roots() {
    const set = settings()
    if (now() - keptFolders.at > FOLDERS_KEEP_MS) keptFolders = { at: now(), list: await folders().catch(() => []) }
    let library = []
    try { library = (await import('./project-files.mjs')).readRoots(env).map((root) => ({ name: `${root.project}${root.label ? `: ${root.label}` : ''}`, folder: root.folder })) } catch { library = [] }
    const out = []
    const seen = new Set()
    const add = (name, folder) => {
      const at = real(folder)
      if (!at || seen.has(at)) return
      try { if (!fs.statSync(at).isDirectory()) return } catch { return }
      seen.add(at)
      out.push({ id: `r${out.length}`, name: String(name).slice(0, 80), folder: at })
    }
    add('Results of earlier runs', runsDir())
    for (const one of keptFolders.list) add(one.name, one.folder)
    for (const one of library) add(one.name, one.folder)
    for (const folder of set.folders) add(path.basename(folder) || folder, folder)
    return out
  }

  /** Places no input may name, whatever folder they sit in: the keys and the settings. */
  const closed = () => [places(env).keys, places(env).config].map((dir) => real(dir) || dir)

  /** A picked path as the run gets it: real, inside one of the yard's folders, there, and of the asked kind. */
  function locateIn(list) {
    return (file, input) => {
      const what = input.folder ? 'folder' : 'file'
      const at = real(file)
      if (!at) throw new ToolError(400, `${input.label}: that ${what} is not there`)
      const root = list.find((one) => inside(at, one.folder))
      if (!root || closed().some((dir) => inside(at, dir))) throw new ToolError(400, `${input.label}: that ${what} is outside the yard's folders`)
      if (hiddenBelow(at, root.folder)) throw new ToolError(400, `${input.label}: hidden files and folders are not picked`)
      const stat = fs.statSync(at)
      if (input.folder ? !stat.isDirectory() : !stat.isFile()) throw new ToolError(400, `${input.label} is a ${what}`)
      if (!input.folder && input.accept?.length && !input.accept.includes(extOf(at))) throw new ToolError(400, `${input.label} takes ${input.accept.map((ext) => `.${ext}`).join(', ')}`)
      return at
    }
  }

  /** The picker: the yard's folders, or what is in one of them. */
  async function files({ dir = '', accept = '', folder = false } = {}) {
    const list = await roots()
    if (!dir) return { at: '', up: null, entries: list.map((root) => ({ name: root.name, path: root.folder, folder: true })) }
    const at = locateIn(list)(String(dir), { label: 'The folder', folder: true })
    const root = list.find((one) => inside(at, one.folder))
    const wanted = String(accept || '').split(',').map((ext) => ext.trim().toLowerCase()).filter((ext) => /^[a-z0-9]{1,10}$/.test(ext))
    const entries = []
    let cut = false
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(at, entry.name)
      let stat = null
      try { stat = fs.statSync(full) } catch { continue }
      // A link that leaves the yard's folders is not offered: the run would refuse it anyway.
      const target = real(full)
      if (!target || !list.some((one) => inside(target, one.folder))) continue
      if (stat.isDirectory()) entries.push({ name: entry.name, path: full, folder: true })
      else if (stat.isFile() && !folder && (!wanted.length || wanted.includes(extOf(entry.name)))) entries.push({ name: entry.name, path: full, folder: false, size: stat.size, show: showAs(entry.name) })
      if (entries.length >= MAX_LISTED) { cut = true; break }
    }
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name))
    return { at, name: at === root.folder ? root.name : path.basename(at), up: at === root.folder ? '' : path.dirname(at), entries, cut }
  }

  const runDir = (id) => path.join(runsDir(), id)
  const readRun = (id) => (RUN_ID.test(String(id)) ? readJson(path.join(runDir(id), 'run.json')) : null)
  const saveRun = (run) => writeJson(path.join(runDir(run.id), 'run.json'), run)

  /** The run ids there are, newest first. */
  function runIds() {
    try { return fs.readdirSync(runsDir()).filter((name) => RUN_ID.test(name)).sort().reverse() } catch { return [] }
  }

  /** A run as a list shows it. */
  const brief = (run) => ({ id: run.id, tool: run.tool, name: run.name, by: run.by, at: run.at, endedAt: run.endedAt || null, state: run.state, says: run.says || '', results: (run.results || []).length })

  function recent(limit = 20) {
    const out = []
    for (const id of runIds()) { const run = readRun(id); if (run) out.push(brief(run)); if (out.length >= limit) break }
    return out
  }

  /** A run this process did not see end (Botyard stopped while it ran) is written down as lost; old runs go. */
  function tidy() {
    const ids = runIds()
    for (const id of ids.slice(0, KEEP_RUNS)) {
      const run = readRun(id)
      if (run?.state !== 'running' || live.has(id)) continue
      if (run.pid && alive(run.pid)) { try { process.kill(-run.pid, 'SIGTERM') } catch { /* gone */ } }
      saveRun({ ...run, state: 'stopped', says: 'Botyard stopped while it ran, so it was stopped', endedAt: now() })
    }
    for (const id of ids.slice(KEEP_RUNS)) if (!live.has(id)) fs.rmSync(runDir(id), { recursive: true, force: true })
  }

  /** The files a run made: what is new in its results folder, and any path it printed that is a file in the yard. */
  function resultsOf(run, list) {
    const found = new Map()
    const add = (file) => {
      if (found.size >= MAX_RESULTS || found.has(file)) return
      let stat = null
      try { stat = fs.statSync(file) } catch { return }
      if (!stat.isFile()) return
      found.set(file, { path: file, name: path.basename(file), size: stat.size, at: stat.mtimeMs, show: showAs(file) })
    }
    const walk = (dir, depth, since) => {
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || found.size >= MAX_RESULTS) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { if (depth < 3) walk(full, depth + 1, since) } else if (entry.isFile()) {
          if (since) { try { if (fs.statSync(full).mtimeMs < since) continue } catch { continue } }
          add(full)
        }
      }
    }
    // The run's own folder holds only what the run made; a folder input held files before, so only newer ones count.
    if (run.resultsIn === run.out) walk(run.out, 0, 0)
    else { walk(run.resultsIn, 0, run.at - 1000); walk(run.out, 0, 0) }
    if (run.printed) {
      const text = tail(path.join(runDir(run.id), 'output.log'), 256 * 1024)
      for (const line of text.split('\n')) {
        const word = line.trim()
        if (!path.isAbsolute(word) || word.length > 1000) continue
        const at = real(word)
        if (at && (inside(at, run.out) || list.some((one) => inside(at, one.folder) && !hiddenBelow(at, one.folder)))) add(at)
      }
    }
    return [...found.values()].sort((a, b) => a.at - b.at)
  }

  function tail(file, bytes) {
    try {
      const size = fs.statSync(file).size
      const fd = fs.openSync(file, 'r')
      try { const buf = Buffer.alloc(Math.min(size, bytes)); fs.readSync(fd, buf, 0, buf.length, size - buf.length); return buf.toString('utf8') } finally { fs.closeSync(fd) }
    } catch { return '' }
  }

  /** The cards: every tool with its form, whether it can start, what is running and how its last run went. */
  async function list() {
    const { tools, problems, set } = load()
    const runs = recent(60)
    const heavyWrapper = set.heavy.length && findProgram(set.heavy[0], []) ? set.heavy : []
    const cards = [...tools.values()].map((tool) => {
      const { why, blocked } = standing(tool, set)
      const running = [...live.entries()].filter(([, one]) => one.tool === tool.id).map(([id]) => id)
      return {
        id: tool.id, name: tool.name, does: tool.does, kind: tool.kind, note: tool.note, own: tool.from !== 'shipped',
        inputs: tool.inputs.map(inputView), reads: tool.reads, heavy: Boolean(tool.heavy), queued: tool.heavy === true && heavyWrapper.length > 0,
        outside: tool.outside, limit: spanWords(tool.limitMs), answer: tool.answer, many: tool.many,
        runnable: !blocked, why, blocked, running, last: runs.find((run) => run.tool === tool.id) || null,
      }
    }).sort((a, b) => a.name.localeCompare(b.name))
    const used = new Set(cards.map((card) => card.kind))
    return { kinds: KINDS.filter(([id]) => used.has(id)).map(([id, name]) => ({ id, name })), tools: cards, problems, runs: runs.slice(0, 20), heavy: heavyWrapper.length > 0, home: toolsDir(env) }
  }

  /** Start a tool. Gives back the run's id at once; the page reads how it goes with `runView`. */
  async function run(id, given, { by = 'owner (page)' } = {}) {
    if (!TOOL_ID.test(String(id))) throw new ToolError(400, 'That is not a tool')
    const { tools, set } = load()
    const tool = tools.get(id)
    if (!tool) throw new ToolError(404, 'This yard has no tool by that name')
    const { program, why, blocked } = standing(tool, set)
    if (blocked) throw new ToolError(409, why)
    if (!tool.many && [...live.values()].some((one) => one.tool === tool.id)) throw new ToolError(409, `${tool.name} is already running. Wait for it, or stop it`)
    if (live.size >= MAX_LIVE) throw new ToolError(429, `${MAX_LIVE} tools are running. Wait for one to end`)
    const list = await roots()
    const values = checkInputs(tool, given, { locate: locateIn(list) })

    tidy()
    const at = now()
    let runId = newRunId(at)
    while (fs.existsSync(runDir(runId))) runId = newRunId(at)
    const out = path.join(runDir(runId), 'out')
    fs.mkdirSync(out, { recursive: true })
    const vars = { out, tool: tool.folder, home: places(env).home }
    const fillBuiltIn = (text) => String(text).replace(/\{([a-z]+)\}/g, (whole, place) => (BUILT_IN.includes(place) ? vars[place] : whole))
    const args = buildArgs(tool, values, vars)
    const wrapper = tool.heavy === true && set.heavy.length && findProgram(set.heavy[0], []) ? set.heavy : []
    const argv = [...wrapper, program, ...args]
    const cwd = tool.cwd === '{out}' ? out : tool.cwd === '{tool}' ? tool.folder : values[tool.cwd.slice(1, -1)]
    const resultsIn = tool.results === '{out}' ? out : values[tool.results.slice(1, -1)] || out

    const childEnv = {}
    for (const [key, value] of Object.entries({ ...process.env, ...env })) if (typeof value === 'string' && !SECRET_NAME.test(key)) childEnv[key] = value
    childEnv.PATH = searchDirs(set).join(path.delimiter)
    for (const [key, value] of Object.entries(tool.env)) childEnv[key] = fillBuiltIn(value)
    Object.assign(childEnv, { BOTYARD_HOME: places(env).home, BOTYARD_TOOL: tool.id, BOTYARD_TOOL_RUN: runId, BOTYARD_TOOL_OUT: out, BOTYARD_SET_BY: by })

    const record = {
      id: runId, tool: tool.id, name: tool.name, by, at, inputs: values, command: argv, cwd, heavy: wrapper.length > 0,
      limitMs: tool.limitMs, out, resultsIn, printed: tool.printed, answer: tool.answer, state: 'running', says: '', exit: null, endedAt: null, pid: null, results: [],
    }
    const logFile = path.join(runDir(runId), 'output.log')
    fs.writeFileSync(logFile, '')
    let child
    try {
      // An argument list, never a shell: no value is read as anything but the one argument it was put in.
      child = spawn(argv[0], argv.slice(1), { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true, shell: false })
    } catch (err) {
      saveRun({ ...record, state: 'failed', says: `It could not be started: ${String(err?.message || err).slice(0, 200)}`, endedAt: now() })
      throw new ToolError(500, `${tool.name} could not be started: ${String(err?.message || err).slice(0, 200)}`)
    }
    record.pid = child.pid || null
    saveRun(record)
    const entry = { child, tool: tool.id, bytes: 0, stopping: false, over: false, limit: null, kill: null }
    live.set(runId, entry)
    const sink = fs.createWriteStream(logFile, { flags: 'a' })
    const take = (chunk) => {
      if (entry.bytes >= MAX_OUTPUT) return
      const room = MAX_OUTPUT - entry.bytes
      entry.bytes += chunk.length
      sink.write(chunk.length > room ? chunk.subarray(0, room) : chunk)
      if (entry.bytes >= MAX_OUTPUT) sink.write('\n[The rest of the output was not kept: it passed 4 MB.]\n')
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    const signal = (name) => { try { if (process.platform === 'win32') child.kill(name); else process.kill(-child.pid, name) } catch { /* already gone */ } }
    entry.signal = signal
    entry.limit = setTimeout(() => {
      entry.over = true
      signal('SIGTERM')
      entry.kill = setTimeout(() => signal('SIGKILL'), KILL_WAIT_MS)
      entry.kill.unref?.()
    }, tool.limitMs)
    entry.limit.unref?.()

    let ended = false
    const finish = (code, sig, error) => {
      if (ended) return
      ended = true
      clearTimeout(entry.limit)
      clearTimeout(entry.kill)
      entry.finished = true
      // It counts as running until its record says how it ended: in between, the page would show a run that is done as stopped.
      sink.end(() => {
        const state = error ? 'failed' : entry.over ? 'over' : entry.stopping ? 'stopped' : code === 0 ? 'done' : 'failed'
        const says = error ? `It could not be started: ${String(error.message || error).slice(0, 200)}`
          : entry.over ? `Stopped after ${spanWords(tool.limitMs)}: over its time limit`
            : entry.stopping ? 'Stopped'
              : code === 0 ? '' : killedBySystem(code, sig) ? KILLED_WORDS
                : sig ? `It was ended by ${sig}` : `It ended with code ${code}`
        let results = []
        try { results = resultsOf(record, list) } catch (err) { log(`[tools] ${runId}: the results could not be listed: ${err.message}`) }
        try { saveRun({ ...record, state, says, exit: code, signal: sig || null, endedAt: now(), results }) } catch (err) { log(`[tools] ${runId}: the record could not be written: ${err.message}`) }
        live.delete(runId)
        entry.done?.()
      })
    }
    entry.ended = new Promise((resolve) => { entry.done = resolve })
    child.on('error', (err) => finish(null, null, err))
    child.on('close', (code, sig) => finish(code, sig, null))
    log(`[tools] ${by} started ${tool.id} (${runId})`)
    return { run: runId }
  }

  /** Stop a run that is going. */
  function stop(runId) {
    if (!RUN_ID.test(String(runId))) throw new ToolError(400, 'That is not a run')
    const entry = live.get(runId)
    if (!entry || entry.finished) throw new ToolError(409, 'That run is not going any more')
    entry.stopping = true
    entry.signal('SIGTERM')
    clearTimeout(entry.kill)
    entry.kill = setTimeout(() => entry.signal('SIGKILL'), KILL_WAIT_MS)
    entry.kill.unref?.()
    return { ok: true }
  }

  /** One run for the page: its record, and its output from byte `from` on. */
  function runView(runId, { from = 0 } = {}) {
    const run = readRun(runId)
    if (!run) throw new ToolError(404, 'That run is not kept any more')
    const file = path.join(runDir(run.id), 'output.log')
    let size = 0
    try { size = fs.statSync(file).size } catch { size = 0 }
    let start = Math.max(0, Math.min(Number(from) || 0, size))
    let text = ''
    if (size > start) {
      const fd = fs.openSync(file, 'r')
      try {
        const buf = Buffer.alloc(Math.min(CHUNK, size - start))
        fs.readSync(fd, buf, 0, buf.length, start)
        // Never cut a character in two: the cut moves back to where one starts.
        let end = buf.length
        if (start + end < size) while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1
        text = buf.subarray(0, end).toString('utf8')
        start += end
      } finally { fs.closeSync(fd) }
    }
    const going = live.has(run.id)
    return {
      run: { ...brief(run), state: going ? 'running' : run.state === 'running' ? 'stopped' : run.state, inputs: run.inputs, heavy: run.heavy, answer: run.answer, limit: spanWords(run.limitMs), exit: run.exit, folder: run.resultsIn, folderShown: homeShort(run.resultsIn),
        results: (run.results || []).map((one, n) => ({ n, name: one.name, size: one.size, show: one.show, path: one.path })) },
      text, next: start, more: start < size,
    }
  }

  /** One result of a run, by its place in the run's list: the path is the record's, checked again before it is read. */
  async function resultFile(runId, n) {
    const run = readRun(runId)
    const one = run?.results?.[Number(n)]
    if (!one || !Number.isInteger(Number(n))) throw new ToolError(404, 'That result is not kept any more')
    const at = real(one.path)
    const list = await roots()
    if (!at || !(inside(at, real(run.out) || run.out) || list.some((root) => inside(at, root.folder)))) throw new ToolError(404, 'That result is not there any more')
    const stat = fs.statSync(at)
    if (!stat.isFile()) throw new ToolError(404, 'That result is not there any more')
    return { file: at, name: one.name, type: typeOf(at), size: stat.size, show: showAs(at) }
  }

  /** Stop everything that runs: Botyard is stopping. */
  async function close() {
    const waits = []
    for (const [, entry] of live) { entry.stopping = true; entry.signal('SIGTERM'); waits.push(entry.ended) }
    if (!waits.length) return
    const gone = Promise.all(waits)
    await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, KILL_WAIT_MS).unref?.())])
    for (const [, entry] of live) entry.signal('SIGKILL')
  }

  try { tidy() } catch { /* an unreadable folder is said when a run is asked for */ }
  return { list, run, stop, runView, resultFile, files, recent, roots, close, settingsFile }
}

let shared = null
/** The service's own tools, made on first use. */
export function tools() {
  if (!shared) shared = createTools({ log: (line) => console.log(line), locked: process.env.BOTYARD_DEMO === '1' ? 'This is the sample yard: its tools are listed, and none of them runs here.' : '' })
  return shared
}
/** Stop the service's tool runs, if any were ever started. */
export async function closeTools() {
  const mine = shared
  shared = null
  if (mine) await mine.close()
}

/** A result's bytes, whole or the slice a `Range` header asked for. Pictures, video, sound and text open in place; the rest is saved. */
export function sendResult(req, res, found, { download = false } = {}) {
  const inline = !download && found.show !== 'file'
  const head = {
    'Content-Type': inline ? found.type : 'application/octet-stream', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes',
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${found.name.replace(/[^\w.-]+/g, '_').slice(0, 120) || 'result'}"`,
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
  let start = 0
  let end = found.size - 1
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])) } else start = Math.max(0, found.size - Number(range[2]))
    if (start > end || start >= found.size) { res.writeHead(416, { 'Content-Range': `bytes */${found.size}` }); return res.end() }
    res.writeHead(206, { ...head, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${found.size}` })
  } else res.writeHead(200, { ...head, 'Content-Length': found.size })
  if (req.method === 'HEAD' || found.size === 0) return res.end()
  return fs.createReadStream(found.file, { start, end }).on('error', () => res.destroy()).pipe(res)
}

/**
 * The Tools page's calls, for the map (`/api/studio/tools...`) and the phone's door (`/v1/tools...`): the same
 * answers through both. `base` is the path's start; who may call is the caller's to have checked already.
 *
 * Gives back true when the call was answered here.
 */
export async function toolsRequest(req, res, url, { base, by, send, readBody, yard = tools() }) {
  const at = url.pathname.slice(base.length)
  const q = (name) => url.searchParams.get(name) || ''
  const get = req.method === 'GET' || req.method === 'HEAD'
  try {
    if (at === '' && get) return send(res, 200, await yard.list()), true
    if (at === '/run' && get) return send(res, 200, yard.runView(q('id'), { from: Number(q('from')) || 0 })), true
    if (at === '/files' && get) return send(res, 200, await yard.files({ dir: q('dir'), accept: q('accept'), folder: q('folder') === '1' })), true
    if (at === '/file' && get) return sendResult(req, res, await yard.resultFile(q('run'), q('n')), { download: q('download') === '1' }), true
    if (at === '' && req.method === 'POST') {
      const body = await readBody(req)
      if (body?.action === 'run') return send(res, 200, await yard.run(String(body.tool || ''), body.inputs, { by })), true
      if (body?.action === 'stop') return send(res, 200, yard.stop(String(body.run || ''))), true
      return send(res, 400, { error: 'Unknown action' }), true
    }
    if (['', '/run', '/files', '/file'].includes(at)) return send(res, 405, { error: 'Use GET or POST' }), true
    return false
  } catch (err) {
    const status = err instanceof ToolError ? err.status : err?.status >= 400 && err.status < 500 ? err.status : 500
    return send(res, status, { error: String(err?.message || err).slice(0, 300) }), true
  }
}
