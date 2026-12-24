/**
 * Which repositories are the owner's: the yard's record of the git folder each project folder uses (lib/repositories.mjs
 * asks it before every git call), and the owner's yes to one that was not there before.
 *
 * It is written when a folder is put on a project, when the owner has Botyard run `git init`, once for the folders a yard
 * had before there was a record, and when the owner accepts. An entry is never dropped with its project: a folder taken
 * off and put back is still the folder a job may have worked in.
 *
 * What is not written down as the owner's: a repository in a folder a job has worked in directly (it may have made it),
 * and one in a folder a bot or a crew script puts on a project (a bot can call as a script, and only the owner accepts).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readAll } from '../lib/heavy.mjs'
import { NONE, brokenWords, findGit, ledTo, plainFile, readRecord, real, recordFile, recordedFor, sameRepository, waitingWords } from '../lib/repositories.mjs'
import { gitSpawnSync } from '../lib/safe-git.mjs'
import { GIT_WORKTREES, RUN_VARS } from './names.mjs'
import { Refused, note } from './write.mjs'

const iso = (now) => new Date(now).toISOString()
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)

/** The folder a store's record is in: beside the store. '' for a store in memory, which is nobody's yard. */
const yardOf = (store) => (!store.file || store.file === ':memory:' ? '' : path.dirname(path.resolve(store.file)))

function folders(dir) {
  const got = readRecord(dir)
  if (got.state === 'broken') throw new Refused(409, brokenWords(dir))
  return got.folders
}

function save(dir, next) {
  const file = recordFile(dir)
  const tmp = `${file}.${process.pid}.tmp`
  const about = 'The git folder each project folder uses, or "none". Botyard runs git only where this says so. Written by Botyard; accept a new repository on the project\'s page.'
  fs.writeFileSync(tmp, `${JSON.stringify({ about, folders: next }, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

/** The folders runs work in directly, not in a job's folder of their own: as a job's workspace, or as the bot's own folder. */
function workedIn(store) {
  const spaces = store.objects('SELECT raw FROM workspaces').filter((w) => w.mode === 'shared_workspace' && w.cwd).map((w) => real(w.cwd))
  // A job in no project, and a chat, run in the folder its bot is given. The home folder itself is not given to write.
  const bots = store.objects('SELECT raw FROM agents WHERE id IN (SELECT agent_id FROM runs)').map((a) => a.adapterConfig?.cwd)
    .filter((cwd) => typeof cwd === 'string' && path.isAbsolute(cwd)).map(real).filter((cwd) => !inside(real(os.homedir()), cwd))
  return [...new Set([...spaces, ...bots])]
}

/** What to write down for a folder that has no entry yet. */
function entryFor(store, folder, { trusted = true, now }) {
  // Not on the disk now (a drive that is not in): what is there later was not seen.
  if (!fs.existsSync(folder)) return { git: NONE, why: 'away', at: iso(now) }
  const found = findGit(folder)
  if (!found) return { git: NONE, at: iso(now) }
  if (!trusted) return { git: NONE, why: 'added', at: iso(now) }
  // A run writes under the folder it works in: a repository there, or a folder under it, may be its own making.
  if (workedIn(store).some((w) => inside(folder, w) || inside(found.common, w))) return { git: NONE, why: 'jobs', at: iso(now) }
  return { git: found.whole ? found.common : NONE, at: iso(now) }
}

/**
 * Write down the repository of a folder that is being put on a project. A folder that was written down before keeps what
 * was written, or a bot could have its own repository taken for the owner's by adding the folder again. `started`: the
 * owner has just had Botyard run `git init` in it.
 */
export function writeDown(store, cwd, { actor, started = false, now = Date.now() } = {}) {
  const dir = yardOf(store)
  if (!dir) return
  const all = folders(dir)
  const folder = real(cwd)
  const owner = isOwner(actor)
  if (started && owner && !whoWorks(store, folder)) {
    const found = findGit(folder)
    if (found?.whole && found.common === path.join(folder, '.git')) return save(dir, { ...all, [folder]: { git: found.common, how: 'started', at: iso(now) } })
  }
  if (Object.hasOwn(all, folder)) return
  // A folder inside one that is written down, using the same repository: nothing new to see.
  const near = recordedFor(folder, all)
  const found = findGit(folder)
  save(dir, { ...all, [folder]: near && sameRepository(found, near.git) ? { git: found.common, at: iso(now) } : entryFor(store, folder, { trusted: owner, now }) })
}

/** Every project's folder the store knows, archived ones too. */
export function projectFolders(store) {
  const out = new Set()
  const add = (cwd) => { if (cwd && typeof cwd === 'string' && path.isAbsolute(cwd)) out.add(real(cwd)) }
  for (const p of store.objects('SELECT raw FROM projects')) for (const w of [p?.primaryWorkspace, ...(p?.workspaces || [])]) add(w?.cwd)
  for (const r of store.rows('SELECT cwd FROM project_workspaces')) add(r.cwd)
  return [...out]
}

/**
 * At the engine's start: each project folder with no entry yet gets one, as it is now. For a yard from before the record
 * that is all of them, once. A repository in a folder that is not on the disk now waits for the owner when it is back.
 * @returns {{ first: boolean, written: number, waiting: string[] }}
 */
export function writeAllDown(store, { now = Date.now() } = {}) {
  const dir = yardOf(store)
  if (!dir) return { first: false, written: 0, waiting: [] }
  const first = readRecord(dir).state !== 'written'
  const all = folders(dir)
  const missing = projectFolders(store).filter((f) => !Object.hasOwn(all, f))
  const made = Object.fromEntries(missing.map((f) => [f, entryFor(store, f, { now })]))
  if (first || missing.length) save(dir, { ...all, ...made })
  return { first, written: missing.length, waiting: missing.filter((f) => made[f].why && made[f].why !== 'away') }
}

/**
 * A job is about to work in a project folder directly. When the repository written down for it is not there (you moved it,
 * say), it is not expected back: one that appears from now on may be the run's.
 */
export function workingIn(store, cwd, { now = Date.now() } = {}) {
  const dir = yardOf(store)
  if (!dir || !cwd) return
  const all = folders(dir)
  const near = recordedFor(cwd, all)
  if (near && near.git !== NONE && !sameRepository(findGit(cwd), near.git)) save(dir, { ...all, [near.folder]: { git: NONE, why: 'gone', at: iso(now) } })
}

// ── who works there ─────────────────────────────────────────────────────────────────

// Folders a run is being started in, from before its row says "running".
const starting = new Map()
/** A run is being started in this folder; call what it returns once its row is written. */
export function enter(cwd) {
  const at = real(cwd)
  starting.set(at, (starting.get(at) || 0) + 1)
  return () => { const n = starting.get(at) - 1; if (n > 0) starting.set(at, n); else starting.delete(at) }
}

/** The programs of runs on this computer, with the folder each is in (Linux; elsewhere only the store is asked). */
function runPrograms() {
  if (process.platform !== 'linux') return []
  const out = []
  for (const p of readAll().values()) {
    if (!p.env?.[RUN_VARS.runId] || p.pid === process.pid) continue
    try { out.push(fs.readlinkSync(`/proc/${p.pid}/cwd`)) } catch { /* gone, or not ours to read */ }
  }
  return out
}

/** Who may be writing in this folder now, in words, or ''. A job left to outlive its run counts too. */
export function whoWorks(store, folder, { programs = runPrograms } = {}) {
  const at = real(folder)
  // A run started in the home folder itself (a chat) is not given it to write.
  const near = (cwd) => Boolean(cwd) && (inside(real(cwd), at) || inside(at, real(cwd)) && !inside(real(os.homedir()), real(cwd)))
  for (const run of store.objects("SELECT raw FROM runs WHERE status IN ('running', 'queued')")) {
    if (!near(run.contextSnapshot?.cwd)) continue
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId || '')
    return job?.identifier ? `a run on ${job.identifier}` : 'a run'
  }
  if ([...starting.keys()].some(near)) return 'a run that is starting'
  return programs().some((cwd) => inside(cwd, at)) ? 'a program a run left working' : ''
}

// ── what the owner sees before the yes ──────────────────────────────────────────────

// Past any of these the page would not be the whole of it, so it says so and the yes is refused.
const MOST_FILES = 1000
const MOST_FOLDERS = 5000
const MOST_BYTES = 256 * 1024
const MOST_ROWS = 2000
const MOST_TEXT = 1024 * 1024
const NESTED = 20

/** What each of these settings runs, in words. For the page only: nothing is let through for not being here. */
const PROGRAMS = [
  [/^filter\..*\.(clean|smudge|process)$/, 'on files as git reads or writes them'],
  [/^core\.fsmonitor$/, 'whenever git looks for changed files'],
  [/^(core\.sshcommand|core\.gitproxy|remote\..*\.(uploadpack|receivepack|vcs|proxy))$/, 'on fetch and push'],
  [/^(core\.askpass|credential\.(.*\.)?helper)$/, 'when git needs a sign-in'],
  [/^core\.hookspath$/, 'hooks in this folder, on commit, merge and push'],
  [/^hook\..*\.command$/, 'as a hook, on commit, merge and push'],
  [/^merge\..*\.driver$/, 'on a merge'],
  [/^(diff\.external|diff\..*\.(command|textconv)|interactive\.difffilter)$/, 'when git shows a change'],
  [/^gpg\.(.*\.)?(program|defaultkeycommand)$/, 'when git signs or checks a signature'],
  [/^(core\.(editor|pager|alternaterefscommand)|sequence\.editor|pager\..*|uploadpack\.packobjectshook|trailer\..*\.(cmd|command)|(merge|diff)tool\..*\.(cmd|path))$/, 'in some git commands'],
  [/^include(if\..*)?\.path$/, 'nothing itself: it brings in more settings from this file'],
]
/** Settings every repository has, or that hold a name, an address or a yes or no: counted, not listed. */
const PLAIN = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|quotepath)|user\.(name|email)|remote\..*\.fetch|branch\..*\.(merge|rebase)|submodule\..*\.active|submodule\.active)$/
/** A branch's remote is the name of one, or an address of its own: an address is shown. */
const plain = (key, value) => PLAIN.test(key) || (/^branch\..*\.remote$/.test(key) && /^[\w.-]*$/.test(value))
const runs = (key, value) => {
  const k = key.toLowerCase()
  if (/^core\.fsmonitor$/.test(k) && /^(true|false|yes|no|on|off|0|1)?$/i.test(value)) return ''
  if (/^(alias\.|submodule\..*\.update$)/.test(k) && value.startsWith('!')) return 'when that command is used'
  if (/^(remote\..*\.(url|pushurl)|remote\.pushdefault|branch\..*\.(remote|pushremote)|submodule\..*\.url|url\..*\.(insteadof|pushinsteadof))$/.test(k) && /::/.test(`${k} ${value}`)) return 'on fetch and push'
  return value ? PROGRAMS.find(([pattern]) => pattern.test(k))?.[1] || '' : ''
}

/**
 * A sign-in kept in a setting is not shown: the part before an address's @, and a header, token or password. Only what
 * can be nothing but a name and a password is hidden before an @: a shell would run `;` or `$(...)` there.
 */
const PRIVATE = /(extraheader|token|password|passwd|secret|cookie)/i
const noSignIn = (text) => text.replace(/(:\/\/)[\w.~%:+-]+@/g, '$1(hidden)@')
/** Nothing in a text can push the rest out of sight: a long gap, a line end or a mark that turns the text round is named. */
const visible = (text) => text.replace(/[\p{Zs}\t\u2800\u3164\u115f\u1160\uffa0]{4,}/gu, (gap) => ` (${gap.length} spaces) `)
  .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => ({ '\n': '\\n', '\t': '\\t' }[c] || `\\u{${c.codePointAt(0).toString(16)}}`))
const shown = (text) => visible(noSignIn(text))

const names = (dir) => { try { return fs.readdirSync(dir).sort() } catch { return [] } }
const isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

/** The git folders in a git folder: itself, its submodules', and its worktrees' own. `cut` counts the ones not looked in. */
function gitFolders(common) {
  const out = [common]
  let looked = 0
  let cut = 0
  const modules = (dir, depth) => {
    for (const name of names(dir)) {
      const at = path.join(dir, name)
      if (!isDir(at)) continue
      if (depth >= NESTED || ++looked > MOST_FOLDERS) { cut += 1; return }
      if (fs.existsSync(path.join(at, 'HEAD'))) { out.push(at); modules(path.join(at, 'modules'), depth + 1) } else modules(at, depth + 1)
    }
  }
  modules(path.join(common, 'modules'), 0)
  for (const name of names(path.join(common, GIT_WORKTREES))) {
    if (++looked > MOST_FOLDERS) { cut += 1; break }
    const at = path.join(common, GIT_WORKTREES, name)
    if (plainFile(path.join(at, 'config.worktree'))?.length !== 0) out.push(at) // an empty one says nothing
    modules(path.join(at, 'modules'), 0)
  }
  return { folders: out, cut }
}

/** The entries of a settings file's bytes, `[key, value]`. Git is handed the bytes that were summed, away from the repository. */
function entriesOf(bytes) {
  const got = gitSpawnSync(['config', '--file', '-', '--no-includes', '-z', '--list'], { cwd: path.parse(process.cwd()).root, input: bytes, encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * MOST_BYTES })
  if (got.status !== 0) return null
  return String(got.stdout).split('\0').filter(Boolean).map((entry) => { const cut = entry.indexOf('\n'); return cut < 0 ? [entry, ''] : [entry.slice(0, cut), entry.slice(cut + 1)] })
}

/** The file an include names, or '' for a way of writing it that only git knows (`%(prefix)/`, `~name/`) or that is no text. */
function included(value, file) {
  if (/^(%|:|~(?!\/))|\uFFFD/.test(value)) return ''
  return ledTo(path.dirname(file), value.replace(/^~(?=\/)/, () => os.homedir()))
}

/**
 * What a repository's settings name, read as files: `{ programs, others, plain, hooks, origin, unread, more, seen }`.
 * `programs` are the settings that name something to run; every other one that is not plain is in `others`, so nothing
 * is left out for being unknown, and nothing is cut short. `unread` and `more` are what the page cannot show: with
 * either there is no yes. `seen` changes whenever a file that was read does, or one that was not there is.
 */
export function lookAt(common) {
  const out = { programs: [], others: [], plain: 0, hooks: [], origin: '', unread: [], more: 0 }
  const sum = createHash('sha256')
  const took = new Set()
  let text = 0
  const take = (file) => {
    if (took.has(file)) return null
    if (!fs.existsSync(file)) { sum.update(`${file}\0missing\0`); return null }
    if (took.size >= MOST_FILES) { out.more += 1; return null }
    took.add(file)
    const bytes = plainFile(file, MOST_BYTES)
    sum.update(`${file}\0${bytes ? bytes.length : 'unread'}\0`).update(bytes || '')
    if (!bytes) out.unread.push(visible(file))
    return bytes
  }
  const add = (list, row) => {
    text += row.name.length + (row.value || '').length + row.file.length
    if (list.length < MOST_ROWS && text <= MOST_TEXT) list.push(row); else out.more += 1
  }
  const settings = (file) => {
    const bytes = take(file)
    if (!bytes) return
    const entries = entriesOf(bytes)
    if (!entries) { out.unread.push(visible(file)); return }
    for (const [key, value] of entries) {
      const when = runs(key, value)
      const row = { name: shown(key), value: !when && PRIVATE.test(key) ? '(hidden)' : shown(value), file: visible(file), ...(when ? { when } : {}) }
      const origin = key === 'remote.origin.url' && !out.origin
      if (origin) out.origin = shown(value).replace('(hidden)@', '')
      if (when) add(out.programs, row)
      else if (origin || plain(key.toLowerCase(), value)) out.plain += 1
      else add(out.others, row)
      if (/^include(if\..*)?\.path$/i.test(key) && value) {
        const target = included(value, file)
        if (target) settings(target); else out.unread.push(visible(value))
      }
    }
  }
  const { folders: all, cut } = gitFolders(common)
  out.more += cut
  for (const g of all) {
    for (const name of ['config', 'config.worktree']) settings(path.join(g, name))
    for (const name of names(path.join(g, 'hooks'))) {
      const file = path.join(g, 'hooks', name)
      if (name.endsWith('.sample') || isDir(file)) continue
      take(file)
      add(out.hooks, { name: visible(name), file: visible(file) })
    }
  }
  return { ...out, seen: sum.digest('hex') }
}

// ── the owner's yes ─────────────────────────────────────────────────────────────────

/** The owner in person: no bot, no script, and no call that did not say who it was. */
const isOwner = (actor) => Boolean(actor) && !actor.agent && !actor.script && !actor.unkeyed && !actor.probe

function folderOf(store, projectId, folderId) {
  const project = store.object('SELECT raw FROM projects WHERE id = ?', projectId)
  if (!project) throw new Refused(404, 'Project not found')
  const list = store.objects('SELECT raw FROM project_workspaces WHERE project_id = ?', projectId)
  const folder = (list.length ? list : [project.primaryWorkspace, ...(project.workspaces || [])]).find((f) => f && f.id === folderId)
  if (!folder?.cwd) throw new Refused(404, 'That folder is not on this project')
  return real(folder.cwd)
}

/**
 * How a folder's repository stands: `{ folder, state, found, git, words }`. `known`: git runs there; `none`: there is none
 * and none is expected; `waiting`: for the owner's yes; `damaged`, `gone`: the one written down is broken or not there.
 */
function standing(dir, folder) {
  const near = recordedFor(folder, folders(dir)) || { folder, git: NONE, why: '' }
  const found = findGit(folder)
  if (sameRepository(found, near.git)) return { folder, state: 'known', found, git: near.git, words: '' }
  const state = found ? (sameRepository({ ...found, whole: true }, near.git) || !found.whole ? 'damaged' : 'waiting') : near.git === NONE ? 'none' : 'gone'
  return { folder, state, found, git: near.git, words: state === 'none' ? '' : waitingWords({ ...near, folder }, found) }
}

/** The project folders Botyard runs no git in though it should: `[{ projectId, project, folderId, folder, state, git, words }]`. */
export function waitingRepositories(store) {
  const dir = yardOf(store)
  if (!dir) return []
  const out = []
  const broken = readRecord(dir).state === 'broken' && brokenWords(dir)
  for (const project of store.objects('SELECT raw FROM projects')) {
    if (project.archivedAt) continue
    const list = store.objects('SELECT raw FROM project_workspaces WHERE project_id = ? ORDER BY is_primary DESC', project.id)
    for (const f of list.length ? list : [project.primaryWorkspace].filter(Boolean)) {
      if (!f?.cwd || !fs.existsSync(f.cwd)) continue
      const now = broken ? { folder: real(f.cwd), state: 'unreadable', git: '', found: findGit(f.cwd), words: broken } : standing(dir, real(f.cwd))
      if (!['known', 'none'].includes(now.state)) out.push({ projectId: project.id, project: project.name, folderId: f.id, folder: now.folder, state: now.state, git: now.found?.common || now.git, words: now.words })
    }
  }
  return out
}

/** GET /projects/:id/workspaces/:wid/repository: how it stands, and for one that waits what its settings name. The owner's alone. */
export function repositoryPage(store, projectId, folderId, { actor } = {}) {
  if (!isOwner(actor)) throw new Refused(403, 'Only the owner looks through a repository that waits for a yes')
  const folder = folderOf(store, projectId, folderId)
  const dir = yardOf(store)
  if (!dir) return { folder, state: 'none' }
  const now = standing(dir, folder)
  if (now.state !== 'waiting') return { folder, state: now.state, words: now.words, ...(now.state === 'none' ? {} : { git: now.found?.common || now.git }) }
  return { folder, state: 'waiting', git: now.found.common, above: !inside(now.found.at, folder), words: now.words, works: whoWorks(store, folder), ...lookAt(now.found.common) }
}

/**
 * POST the same place `{ accept: true, seen }`: the owner's yes. `seen` is what the page showed; when a file changed since,
 * the owner looks again. Nothing else gives this yes: no card carries it, so no standing rule or default answer can.
 */
export function acceptRepository(store, projectId, folderId, body = {}, { actor, now = Date.now() } = {}) {
  if (!isOwner(actor)) throw new Refused(403, 'Only the owner accepts a repository a run may have made')
  const folder = folderOf(store, projectId, folderId)
  const dir = yardOf(store)
  const at = dir ? standing(dir, folder) : null
  if (body.accept !== true) throw new Refused(400, 'Say accept: true')
  if (at?.state !== 'waiting') throw new Refused(409, at?.words || 'No repository waits for you in that folder')
  const works = whoWorks(store, folder)
  if (works) throw new Refused(409, `Not while ${works} is in that folder: it could still change the repository. Accept it when that is over`)
  const look = lookAt(at.found.common)
  if (look.more) throw new Refused(409, 'Its settings hold more than the page can show, so it cannot be accepted like this. Tidy them up on the computer, then look again')
  if (look.unread.length) throw new Refused(409, `Not every settings file could be read: ${look.unread.slice(0, 3).join(', ')}`)
  if (!body.seen || body.seen !== look.seen) throw new Refused(409, 'The repository changed since you looked. Look again, then accept it')
  save(dir, { ...folders(dir), [folder]: { git: at.found.common, how: 'accepted', at: iso(now) } })
  note(store, 'project.repository_accepted', { type: 'project', id: projectId }, actor, { workspaceId: folderId, git: at.found.common }, now)
  return { ok: true, folder, git: at.found.common }
}

const one = '([^/]+)'
const PAGE = new RegExp(`^/projects/${one}/workspaces/${one}/repository$`)
const WAITING = new RegExp(`^/companies/${one}/waiting-repositories$`)

/** Is this the address of that page? Read the way the engine reads it (api.mjs). */
export const isRepositoryPage = (url) => PAGE.test(new URL(String(url), 'http://engine').pathname.replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, ''))

/** The reads of this file, `{ status, body }`, or null for a path that is not one of them. */
export function readRepositories(store, where, { actor } = {}) {
  const page = PAGE.exec(where)
  if (page) return { status: 200, body: repositoryPage(store, page[1], page[2], { actor }) }
  return WAITING.test(where) ? { status: 200, body: waitingRepositories(store) } : null
}

export const REPOSITORY_WRITES = [
  ['POST', PAGE, (store, parts, body, ctx) => [200, acceptRepository(store, parts[0], parts[1], body, ctx)]],
]
