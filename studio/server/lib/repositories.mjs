/**
 * Whose repository is this? Asked before every git call Botyard makes, and answered without starting git.
 *
 * Git runs programs that a repository's own settings name, and a job in a folder that was no repository can make one
 * there. No list of dangerous settings is ever whole, so the question is who made the repository. For each project folder
 * the yard writes down the git folder it uses, or "none": when the folder is added, or when the owner has Botyard run
 * `git init`. Botyard runs git in a project folder only when what is there now is what was written down. Anything else
 * (a new `.git`, one in a folder above) waits for the owner's yes (engine/repositories.mjs).
 *
 * The record is `$BOTYARD_HOME/repositories.json`: a sandboxed run does not see that folder. crew/safe_git.py asks the
 * same question of the same file; change the two together.
 */
import fs from 'node:fs'
import path from 'node:path'
import { places, repoRoot } from './home.mjs'

export const RECORD = 'repositories.json'
export const NONE = 'none'

// As the system opens it, which is what git does. Node's own realpathSync tidies `link/../x` up to `x` as text first, and a
// run can make a link that leads elsewhere. (Windows tidies up as text itself.)
const opened = process.platform === 'win32' ? fs.realpathSync : fs.realpathSync.native
export const real = (p) => { try { return opened(p) } catch { return path.resolve(p) } }
/** The path a file in `dir` names: the folder it leads to as it is on the disk, the last name as written (it may be a link). */
export function ledTo(dir, value) {
  const raw = path.isAbsolute(value) ? value : `${dir}/${value}`
  const cut = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf(path.sep)) + 1
  try { return path.join(opened(raw.slice(0, cut)), raw.slice(cut)) } catch { return path.resolve(dir, value) }
}
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
const there = (p) => { try { fs.lstatSync(p); return true } catch { return false } }
/**
 * A plain file's bytes, or null for anything else: a run can leave a pipe where a settings file should be, and reading one
 * waits for ever. `most` is the largest file read.
 */
export function plainFile(p, most = 64 * 1024) {
  let fd
  try {
    fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0))
    const s = fs.fstatSync(fd)
    return s.isFile() && s.size <= most ? fs.readFileSync(fd) : null
  } catch { return null } finally { if (fd !== undefined) fs.closeSync(fd) }
}
const read = (p) => plainFile(p)?.toString('utf8') ?? null
/** A path as a file gives it, or '' for one that is not text here: git would open other bytes than were looked at. */
const pathIn = (text) => (/[\0\uFFFD]/.test(text) ? '' : text)
const opens = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isDirectory() } catch { return false } }

// ── which git folder git would use ──────────────────────────────────────────────────

/** Does git take this folder for a git folder? The same three things it looks for: HEAD, objects and refs. */
function whole(own, common) {
  const head = path.join(own, 'HEAD')
  let good = false
  try {
    good = fs.lstatSync(head).isSymbolicLink() ? fs.readlinkSync(head).startsWith('refs/') : /^(ref:\s*refs\/|[0-9a-f]{40})/.test(read(head) || '')
  } catch { good = false }
  return good && opens(path.join(common, 'objects')) && opens(path.join(common, 'refs'))
}

/** A git folder with the one it shares its settings with (a linked worktree's `commondir`), as they really are on disk. */
function gitFolder(at, dir) {
  const own = real(dir)
  if (!there(path.join(own, 'commondir'))) return { at, own, common: own, whole: whole(own, own) }
  // Git drops line ends and nothing else: `.. ` with a space is another folder.
  const said = pathIn(read(path.join(own, 'commondir')) || '').replace(/[\r\n]+$/, '')
  if (!said) return { at, own, common: own, whole: false }
  const common = real(path.isAbsolute(said) ? said : `${own}/${said}`)
  return { at, own, common, whole: whole(own, common) }
}

/**
 * The git folder git would use in `cwd`: `{ at, own, common, whole }`, or null when there is none up to the top of the
 * disk. `at` is the folder it was found in. Read from files alone. A `.git` git itself would pass over because it is
 * damaged is an answer here too, with `whole: false`: what git does then is not guessed at.
 */
export function findGit(cwd) {
  let at = real(cwd)
  for (;;) {
    const dot = path.join(at, '.git')
    if (there(dot)) {
      let isFile = false
      try { isFile = fs.statSync(dot).isFile() } catch { /* a dangling link */ }
      if (!isFile) return gitFolder(at, dot)
      const named = pathIn(/^gitdir: ([^\r\n]+)[\r\n]*$/.exec(read(dot) || '')?.[1] || '')
      return named ? gitFolder(at, path.isAbsolute(named) ? named : `${at}/${named}`) : { at, own: dot, common: dot, whole: false }
    }
    // A bare repository, or a folder made to look like one.
    if (there(path.join(at, 'HEAD')) && (there(path.join(at, 'objects')) || there(path.join(at, 'commondir'))) && (there(path.join(at, 'refs')) || there(path.join(at, 'commondir')))) return gitFolder(at, at)
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

// What git keeps in a git folder as data, which a run may write: a folder in there is no submodule's.
const DATA = new Set(['objects', 'refs', 'logs', 'info', 'lfs', 'rr-cache', 'reftable'])
/** Is `dir` the git folder of a submodule of the repository at `git`, or of one of its worktrees? */
function submoduleOf(dir, git) {
  if (!inside(dir, git)) return false
  const steps = path.relative(git, dir).split(path.sep)
  if (steps[0] === 'worktrees') steps.splice(0, 2)
  return steps.length > 1 && steps[0] === 'modules' && !steps.some((step) => DATA.has(step))
}

/** Is what was found the repository at `git`: itself, one of its linked worktrees, or a submodule of it? */
export function sameRepository(found, git) {
  if (!found?.whole || !git || git === NONE) return false
  const { own, common } = found
  if (common !== git && !submoduleOf(common, git)) return false
  return own === common || path.dirname(own) === path.join(common, 'worktrees')
}

// ── the record ──────────────────────────────────────────────────────────────────────

const served = new Map()
/** The engine says whose yard this process serves; a program started beside it reads the yard's folder from its variables. */
export const serveYard = (dir) => { const at = path.resolve(dir); served.set(at, (served.get(at) || 0) + 1) }
/** The engine on that yard has stopped (a test's): its record is no longer asked. */
export const leaveYard = (dir) => { const at = path.resolve(dir); const n = (served.get(at) || 0) - 1; if (n > 0) served.set(at, n); else served.delete(at) }
// A test that names no yard has none: it never asks the record of the yard on the computer it runs on.
const yards = () => (served.size ? [...served.keys()] : process.env.NODE_TEST_CONTEXT && !process.env.BOTYARD_HOME ? [] : [places().home])

export const recordFile = (dir) => path.join(dir, RECORD)

/**
 * A yard's record: `{ state, folders }`. `state` is 'written', 'broken' (a file nobody can read as one), 'unwritten' (a
 * yard whose service has not written it yet), or 'no yard' (no store either, so there are no runs whose work to doubt).
 */
export function readRecord(dir) {
  let text
  try { text = fs.readFileSync(recordFile(dir), 'utf8') } catch (err) {
    if (err.code !== 'ENOENT') return { state: 'broken', folders: {} }
    return { state: fs.existsSync(path.join(dir, 'studio.db')) ? 'unwritten' : 'no yard', folders: {} }
  }
  try {
    const folders = JSON.parse(text).folders
    if (!folders || typeof folders !== 'object' || Array.isArray(folders)) throw new Error('no folders')
    return { state: 'written', folders }
  } catch { return { state: 'broken', folders: {} } }
}

/** The recorded folder `dir` is in: the nearest one, as `{ folder, git, why }`, or null. */
export function recordedFor(dir, folders) {
  const at = real(dir)
  const near = Object.keys(folders).filter((f) => inside(at, f)).sort((a, b) => b.length - a.length)[0]
  return near ? { folder: near, git: String(folders[near]?.git || NONE), why: String(folders[near]?.why || '') } : null
}

// ── the answer ──────────────────────────────────────────────────────────────────────

/** What is thrown for a git call that waits. `waits` tells it from a git that failed. */
export class GitWaits extends Error {
  constructor(message) { super(message); this.name = 'GitWaits'; this.waits = true }
}

/** Why a repository that is there was not written down as the folder's own: the `why` of its record. */
const DOUBTS = {
  jobs: 'is in a folder that jobs have worked in directly, so a run may have made it',
  gone: 'was missing or damaged when a job worked in the folder, so a run may have made it',
  away: 'was not there when Botyard wrote its folder down, so you have not seen it yet',
  added: 'is in a folder a bot or a script put on the project, so you have not seen it yet',
}

/** The words for a record nobody can read. No git runs until it is put right. */
export const brokenWords = (dir) => `Botyard runs no git: ${recordFile(dir)}, where it writes down which repositories are yours, cannot be read. Put it back from a backup, or move it away and restart Botyard to have it written again.`

/** The words for a repository deeper in a project folder, which is not the one that folder uses: no yes on that project's page is for it. */
const deeperWords = (folder, found) => `Botyard runs no git in ${found.at}: the repository there is not the one of the project folder it is in (${folder}), so a run may have made it. If it is yours, add ${found.at} as a project of its own.`

/** The words for a project folder whose repository is not the one written down. */
export function waitingWords({ folder, git, why = '' }, found) {
  if (!found) return git === NONE ? `${folder} is not a git repository.` : `${folder} has no git repository any more: ${git} is gone.`
  if (sameRepository({ ...found, whole: true }, git)) return `Botyard runs no git in ${folder}: its repository (${git}) is damaged. Repair it, and git goes on; once a job has worked in the folder meanwhile, it waits for your yes.`
  const was = git !== NONE ? `is not the one Botyard has written down (${git}), so a run may have made it` : DOUBTS[why] || 'was not there when Botyard last looked, so a run may have made it'
  return `Botyard runs no git in ${folder} yet: the repository at ${found.common} ${was}. Making job folders, landing, fetch and push wait until you accept it on the project's page, on the PC or the phone. Jobs go on in the folder itself.`
}

/**
 * Why Botyard runs no git in `cwd`, or '' when it may. `outside`: the caller only looks at a folder that is in no project
 * (one the owner names to add); inside a project it changes nothing.
 */
export function whyNoGit(cwd, { outside = false } = {}) {
  const records = yards().map((dir) => ({ dir, ...readRecord(dir) })).filter((r) => r.state !== 'no yard')
  if (!records.length) return ''
  const broken = records.find((r) => r.state === 'broken')
  if (broken) return brokenWords(broken.dir)
  const found = findGit(cwd)
  const near = records.map((r) => recordedFor(cwd, r.folders)).filter(Boolean).sort((a, b) => b.folder.length - a.folder.length)[0]
  if (near) {
    if (sameRepository(found, near.git)) return ''
    return found && findGit(near.folder)?.at !== found.at ? deeperWords(near.folder, found) : waitingWords(near, found)
  }
  // In no project: a worktree of a project's repository somewhere else on the disk, or nothing git could read.
  if (!found || records.some((r) => Object.values(r.folders).some((f) => sameRepository(found, f?.git)))) return ''
  // The checkout this very code runs from, when it is no project: no run is given it, and git there is no more than this is.
  if (sameRepository(found, findGit(repoRoot())?.common)) return ''
  if (records.some((r) => r.state === 'unwritten')) return 'Botyard runs no git yet: which repositories are yours is written down when it starts. Restart Botyard once.'
  return outside ? '' : `Botyard runs no git in ${real(cwd)}: it is in no project folder. Add the folder to a project first.`
}

/** Why a bot woken to work in `cwd` itself is told that git waits, or ''. A folder with no repository has nothing to wait on. */
export const whyBotWaits = (cwd) => (findGit(cwd) ? whyNoGit(cwd) : '')

/** Is this folder the top of a whole repository? Then the owner may put it on a project: where git waits, that project's page asks for the yes. */
export const topOfOne = (cwd) => { const found = findGit(cwd); return Boolean(found?.whole) && found.at === real(cwd) }

/** Throws GitWaits when Botyard may not run git in `cwd`. */
export function mustBeKnown(cwd, options) {
  const why = whyNoGit(cwd, options)
  if (why) throw new GitWaits(why)
}
