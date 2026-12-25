/**
 * A job folder in a second repository, for a run that is held (sandbox.mjs).
 *
 * `git worktree add` makes a folder for the new one under the repository's `.git/worktrees`, and a run cannot write there:
 * what is in it leads git to settings and hooks. Mounts are fixed when a run starts, so nothing can be opened for it later
 * either. So the run asks its keeper (run-one.mjs), which is outside the sandbox: crew/repo-worktree.py writes a request in the
 * run's own temp folder, and the keeper answers beside it.
 *
 * The keeper starts no git. In a folder the run can write it does three things: it answers beside the request, moves the new
 * folder into place by one rename, and clears what is left of one when the run is over. It makes the new folder under
 * `.git/worktrees`, with what git puts there first, moves it to `.git/botyard-open-<name>`, which the run can write (the top of
 * that `.git` is its to write), and leaves a link in its place. The files, the branch and the checkout are made by the run
 * itself, inside its sandbox. So whatever a request says, the run can do nothing with it that it could not do before.
 *
 * What is checked: the repository is one that was there when the run started and that the run writes (`lend` of the plan);
 * the name and the branch are plain names; nothing is in the way. And only the run's own temp folder is read.
 *
 * When the run and the jobs it left are over, a new folder takes the place of the link (putBack): what git keeps is copied, and
 * the files that lead git elsewhere are written by the keeper. One that a killed keeper left, or that a job outside its run used, is put back by the engine's next
 * turn (putBackLeft) or the next run there. Until then it is the run's to write, and Botyard runs no git in it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { plainFile } from '../lib/repositories.mjs'
import { GIT_WORKTREES, JOB_MARK, OPEN_MARK as OPEN, YARD_FOLDER } from './names.mjs'
import { claimHeld, freeHeld, holdersOf } from './sandbox.mjs'

/** At most this many requests are answered with a folder per run. */
const MOST_PER_RUN = 20
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/
const plain = (name) => typeof name === 'string' && PLAIN.test(name) && !name.includes('..') && !/(\.lock|\.)$/i.test(name)

const kind = (p) => { try { const s = fs.lstatSync(p); return s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : 'other' } catch { return '' } }
const names = (dir) => { try { return fs.readdirSync(dir) } catch { return [] } }
const read = (p) => plainFile(p, 4096)?.toString('utf8').trim() || ''
/** The job folder a name stands for in the repository of this git folder. */
const treeOf = (git, name) => path.join(path.dirname(git), YARD_FOLDER, 'worktrees', name)
const inPlace = (git, name) => path.join(git, GIT_WORKTREES, name)
const opened = (git, name) => path.join(git, `${OPEN}${name}`)
/** Is there one that is open for a run under this name: the link the keeper left? */
const isOpen = (git, name) => { try { return fs.readlinkSync(inPlace(git, name)) === `../${OPEN}${name}` } catch { return false } }

/** The names of the job folders that are open for a run in this git folder. */
export const openIn = (git) => names(path.join(git, GIT_WORKTREES)).filter((name) => isOpen(git, name))

/** A short file a run may have written, not through a link. */
const written = (p) => (kind(p) === 'other' ? read(p) : '')
/** A file that is the keeper's, whatever the run left under its name: a link is taken away, never written through. */
const anew = (file, text) => { fs.rmSync(file, { recursive: true, force: true }); fs.writeFileSync(file, text, { flag: 'wx' }) }

// What leads git elsewhere, which the keeper writes itself, and what another program was in the middle of.
const NOT_TAKEN = new Set(['commondir', 'gitdir', 'config', 'config.worktree', 'hooks', 'modules', JOB_MARK])
/** What is copied first: with these the folder works. */
const FIRST = ['HEAD', 'index', 'ORIG_HEAD', 'MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE']
const NEXT = '.botyard-new'
const { O_RDONLY, O_NOFOLLOW = 0, O_DIRECTORY = 0, O_NONBLOCK = 0 } = fs.constants
/** At most this much of one folder: an index and what a rebase keeps, far below it. */
const MOST_FILES = 50_000
const MOST_BYTES = 4 * 1024 ** 3

const O_PATH = 0o10000000 // Linux: a handle on a folder nobody may read
const linux = process.platform === 'linux'

/**
 * Copies the plain files of a folder a run writes, and the folders in it, into a new one. Each is opened by its handle and
 * never through a link, so a run that still writes there cannot have a file read from anywhere else. What cannot be read is
 * left out, and past the limits the rest is: whatever a run puts there, the folder is put back.
 */
function take(from, to, { names: only, skip = new Set(), left }) {
  let dir
  try { dir = fs.openSync(from, O_RDONLY | O_DIRECTORY | O_NOFOLLOW) } catch { return }
  try {
    const at = linux ? `/proc/self/fd/${dir}` : from
    for (const name of only || fs.readdirSync(at)) {
      if (skip.has(name) || name.endsWith('.lock')) continue
      const what = kind(path.join(at, name))
      if (!['folder', 'other'].includes(what)) continue
      if ((left.files -= 1) < 0) return
      if (what === 'folder') { fs.mkdirSync(path.join(to, name)); take(path.join(at, name), path.join(to, name), { left }); continue }
      let file
      try { file = fs.openSync(path.join(at, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK) } catch { continue }
      try {
        const s = fs.fstatSync(file)
        if (!s.isFile() || s.size > left.bytes) continue
        const out = fs.openSync(path.join(to, name), 'wx', 0o644)
        try {
          const piece = Buffer.allocUnsafe(1024 * 1024)
          for (let n; left.bytes > 0 && (n = fs.readSync(file, piece)) > 0; left.bytes -= n) fs.writeSync(out, piece, 0, n)
        } finally { fs.closeSync(out) }
      } finally { fs.closeSync(file) }
    }
  } finally { fs.closeSync(dir) }
}

/** Takes away a folder a run wrote, with folders in it that nobody may read. Links in it are taken away, not followed. */
function clear(dir) {
  const open = (p) => {
    const fd = fs.openSync(p, O_PATH | O_DIRECTORY | O_NOFOLLOW)
    try {
      const at = `/proc/self/fd/${fd}`
      fs.chmodSync(at, 0o700)
      for (const e of fs.readdirSync(at, { withFileTypes: true })) if (e.isDirectory()) open(path.join(at, e.name))
    } finally { fs.closeSync(fd) }
  }
  if (linux) { try { open(dir) } catch { /* what is left of it says so below */ } }
  fs.rmSync(dir, { recursive: true, force: true })
}

/** Where the engine finds a folder that was left open: beside the names of the processes that use it, out of a run's reach. */
const NOTE = 'open'
const remember = (link) => { try { fs.mkdirSync(holdersOf(link), { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(holdersOf(link), NOTE), `${link}\n`) } catch { /* then the next run there puts it back */ } }
const forget = (link) => fs.rmSync(path.join(holdersOf(link), NOTE), { force: true })

/** The folder that takes the place of an open one: what leads git anywhere first, then what the next command needs, then the rest. */
function anewFrom(open, next, tree, name) {
  clear(next)
  fs.mkdirSync(next)
  for (const [file, body] of [['gitdir', `${tree}/.git\n`], ['commondir', '../..\n'], [JOB_MARK, `${written(path.join(open, JOB_MARK))}\n`]]) fs.writeFileSync(path.join(next, file), body)
  const left = { files: MOST_FILES, bytes: MOST_BYTES }
  take(open, next, { names: FIRST, left })
  if (!kind(path.join(next, 'HEAD'))) fs.writeFileSync(path.join(next, 'HEAD'), `ref: refs/heads/${name}\n`)
  take(open, next, { skip: new Set([...NOT_TAKEN, ...FIRST]), left })
  const aside = path.join(next, `botyard-aside-${Date.now()}`)
  if (kind(path.join(open, 'modules')) === 'folder') { try { fs.renameSync(path.join(open, 'modules'), aside); if (kind(aside) !== 'folder') fs.rmSync(aside, { force: true }) } catch { /* it stays out */ } }
}

/**
 * Puts the open job folders of this repository back as git makes them, but those a program that lives still uses. Each is
 * made anew and what git keeps there is copied: another run can be in the old one, and what it had open stays its to write
 * wherever that folder is moved. What could lead git elsewhere is written by the keeper; a submodule's git folder the run made
 * there is set aside, under a name git does not use. Without its working tree the entry goes, as with `git worktree prune`.
 * @returns the names put back
 */
export function putBack(git) {
  const done = []
  const place = path.join(git, GIT_WORKTREES)
  // A keeper stopped between its last two steps: the new folder is whole.
  for (const file of names(place)) {
    const link = file.endsWith(NEXT) ? path.join(place, file.slice(0, -NEXT.length)) : ''
    if (link && !kind(link) && freeHeld(link)) { try { fs.renameSync(path.join(place, file), link) } catch { /* another did it */ } }
  }
  for (const name of openIn(git)) {
    const [link, open, tree] = [inPlace(git, name), opened(git, name), treeOf(git, name)]
    if (!freeHeld(link)) continue
    // Until it is done: whatever stops it, the engine tries again.
    remember(link)
    try {
      if (kind(open) === 'folder' && kind(path.join(tree, '.git'))) {
        anewFrom(open, link + NEXT, tree, name)
        fs.unlinkSync(link)
        fs.renameSync(link + NEXT, link)
        done.push(name)
      } else fs.unlinkSync(link)
      forget(link)
    } catch { /* no room, or the repository went away */ }
  }
  // The old folders, and what `git worktree remove` outside leaves of one that was open.
  for (const file of names(git)) {
    const name = file.startsWith(OPEN) ? file.slice(OPEN.length) : ''
    if (name && !isOpen(git, name) && freeHeld(inPlace(git, name))) { try { clear(path.join(git, file)) } catch { /* another time */ } }
  }
  return done
}

/** Puts back every folder that was left open and that nothing uses any more. @returns the working trees */
export function putBackLeft() {
  const all = path.dirname(holdersOf('/'))
  const done = []
  for (const one of names(all)) {
    const link = read(path.join(all, one, NOTE))
    if (!link) continue
    const git = path.dirname(path.dirname(link))
    for (const name of putBack(git)) done.push(treeOf(git, name))
    if (kind(git) && isOpen(git, path.basename(link))) continue
    forget(link)
    freeHeld(link)
  }
  return done
}

/**
 * The keeper's side. `poll()` answers every request in `dir`: `<name>.json` ({ repo, name, branch }) gets `<name>.made`
 * ({ path, gitdir }) or `<name>.refused` ({ why }). `also(pid)` says a job the run left also uses what is open.
 * @param git the git folders of `plan.lend`; @param job the job's id, kept with the folder so that its next run may write it
 */
export function makeLender({ dir, git = [], job = '' }) {
  // The folder as it is before the run starts: outside, `git worktree prune` takes an empty one away, and one the run
  // makes in its place could be a link.
  const known = new Map(git.map((g) => [path.dirname(g), { git: g, at: stamp(path.join(g, GIT_WORKTREES)) }]))
  const links = []
  const pids = [process.pid]
  let count = 0
  // The run could put a link in place of its request folder. This is the folder itself, whatever its name leads to later.
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0) | (fs.constants.O_NOFOLLOW || 0))
  const here = process.platform === 'linux' ? `/proc/self/fd/${fd}` : dir

  const make = (text) => {
    let asked
    try { asked = JSON.parse(text) } catch { return { why: 'the request is not JSON' } }
    const { repo, name, branch } = asked && typeof asked === 'object' ? asked : {}
    if (!plain(name)) return { why: 'the name is not a plain folder name' }
    if (!plain(branch)) return { why: 'the branch is not a plain branch name' }
    if (typeof repo !== 'string' || !path.isAbsolute(repo) || repo.includes('\0')) return { why: 'the repository is not a full path' }
    let real = ''
    try { real = fs.realpathSync(repo) } catch { /* not there */ }
    const at = known.get(real)
    if (!at) return { why: `Botyard makes no job folder in ${repo} for this run: it was no repository when the run started, or the run may not write all of it. To let a bot work in a second repository, open that repository's own folder for it, not only its .git` }
    if (count >= MOST_PER_RUN) return { why: `this run has already been given ${MOST_PER_RUN} job folders` }
    const [link, open, tree] = [inPlace(at.git, name), opened(at.git, name), treeOf(at.git, name)]
    if (!at.at || stamp(path.join(at.git, GIT_WORKTREES)) !== at.at) return { why: `${path.join(at.git, GIT_WORKTREES)} was replaced while the run worked` }
    // One this run was given and did not finish.
    if (isOpen(at.git, name) && !kind(open) && links.includes(link)) { fs.unlinkSync(link); links.splice(links.indexOf(link), 1) }
    if (kind(link) || kind(open)) return { why: `${name} is already the name of a job folder there. If that folder is gone, "git worktree prune" outside a run frees the name` }
    if (kind(tree)) return { why: `${tree} is already there` }
    const heads = [[path.dirname(at.git), at.git], ...names(path.join(at.git, GIT_WORKTREES)).map((n) => [read(path.join(inPlace(at.git, n), 'gitdir')).replace(/\/\.git$/, ''), inPlace(at.git, n)])]
    const taken = heads.find(([, g]) => read(path.join(g, 'HEAD')) === `ref: refs/heads/${branch}`)
    if (taken) return { why: `the branch ${branch} is already checked out in ${taken[0]}` }
    // Said first: a keeper that ends meanwhile, or the engine, puts back what nobody holds.
    for (const pid of pids) claimHeld([link], pid)
    remember(link)
    try { fs.mkdirSync(link) } catch (err) { freeHeld(link); throw err }
    try {
      for (const [file, body] of [['gitdir', `${tree}/.git\n`], ['commondir', '..\n'], ['HEAD', `ref: refs/heads/${branch}\n`], [JOB_MARK, `${job}\n`]]) fs.writeFileSync(path.join(link, file), body, { flag: 'wx' })
      fs.renameSync(link, open)
      fs.symlinkSync(`../${OPEN}${name}`, link)
    } catch (err) { freeHeld(link); if (kind(link) === 'folder') fs.rmSync(link, { recursive: true, force: true }); throw err }
    count += 1
    links.push(link)
    return { path: tree, gitdir: link }
  }

  const poll = () => {
    const did = []
    const have = new Set(names(here))
    for (const file of [...have].filter((f) => f.endsWith('.json')).sort()) {
      const base = file.slice(0, -'.json'.length)
      if (have.has(`${base}.made`) || have.has(`${base}.refused`)) continue
      let got
      try { got = kind(path.join(here, file)) === 'other' ? make(plainFile(path.join(here, file))?.toString('utf8') ?? '') : { why: 'the request is not a file' } } catch (err) { got = { why: `it could not be made: ${err.message}` } }
      const to = path.join(here, `${base}.${got.why ? 'refused' : 'made'}`)
      try { anew(`${to}.tmp`, JSON.stringify(got)); fs.renameSync(`${to}.tmp`, to) } catch { /* the folder went away */ }
      did.push(got)
    }
    return did
  }
  return {
    poll,
    /** The working trees of what this run was given. */
    trees: () => links.map((link) => treeOf(path.dirname(path.dirname(link)), path.basename(link))),
    also: (pid) => { pids.push(pid); claimHeld(links, pid) },
    end: () => { try { fs.closeSync(fd) } catch { /* closed */ } for (const { git: g } of known.values()) putBack(g) },
  }
}

/** What tells a folder from another put at the same path; '' for a link or none. */
function stamp(dir) {
  try { const s = fs.lstatSync(dir); return s.isDirectory() ? `${s.dev}:${s.ino}` : '' } catch { return '' }
}
