/**
 * A job folder in a second repository, for a run that is held (sandbox.mjs).
 *
 * `git worktree add` makes a folder for the new one under the repository's `.git/worktrees`, and a run cannot write there:
 * what is in it leads git to settings and hooks. Mounts are fixed when a run starts, so nothing can be opened for it later
 * either. So the run asks its keeper (run-one.mjs), which is outside the sandbox: crew/repo-worktree.py writes a request in the
 * run's own temp folder, and the keeper answers beside it.
 *
 * The keeper starts no git, and writes in no folder the run can write but for one rename. It makes the new folder under
 * `.git/worktrees`, with what git puts there first, moves it to `.git/botyard-open-<name>`, which the run can write (the top of
 * that `.git` is its to write), and leaves a link in its place. The files, the branch and the checkout are made by the run
 * itself, inside its sandbox. So whatever a request says, the run can do nothing with it that it could not do before.
 *
 * What is checked: the repository is one that was there when the run started and that the run writes (`lend` of the plan);
 * the name and the branch are plain names; nothing is in the way. And only the run's own temp folder is read.
 *
 * When the run and the jobs it left are over, the folder goes back in place of its link (putBack), with the files that lead git
 * elsewhere written anew. One that a killed keeper left, or that a job outside its run used, is put back by the engine's next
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

/** A file that is the keeper's, whatever the run left under its name: a link is taken away, never written through. */
const anew = (file, text) => { fs.rmSync(file, { recursive: true, force: true }); fs.writeFileSync(file, text, { flag: 'wx' }) }

/**
 * Puts the open job folders of this repository back as git makes them, but those a program that lives still uses. What the
 * run could have led git elsewhere with is written anew; a submodule's git folder it made there is set aside, under a
 * name git does not use. Without its working tree the entry goes, as with `git worktree prune`.
 * @returns the names put back
 */
export function putBack(git) {
  const done = []
  for (const name of openIn(git)) {
    const [link, open, tree] = [inPlace(git, name), opened(git, name), treeOf(git, name)]
    if (!freeHeld(link)) continue
    try {
      fs.unlinkSync(link)
      if (kind(open) !== 'folder') continue
      fs.renameSync(open, link)
      if (kind(link) !== 'folder') { fs.unlinkSync(link); continue }
      if (!kind(path.join(tree, '.git'))) { fs.rmSync(link, { recursive: true, force: true }); continue }
      anew(path.join(link, 'commondir'), '../..\n')
      anew(path.join(link, 'gitdir'), `${tree}/.git\n`)
      const mark = read(path.join(link, JOB_MARK))
      anew(path.join(link, JOB_MARK), `${mark}\n`)
      fs.rmSync(path.join(link, 'config.worktree'), { recursive: true, force: true })
      if (kind(path.join(link, 'modules'))) fs.renameSync(path.join(link, 'modules'), path.join(link, `botyard-aside-${Date.now()}`))
      done.push(name)
    } catch { /* the repository went away */ }
  }
  // What `git worktree remove` outside leaves of one that was open: its emptied folder.
  for (const name of names(git)) if (name.startsWith(OPEN) && !isOpen(git, name.slice(OPEN.length))) { try { fs.rmdirSync(path.join(git, name)) } catch { /* not empty: not ours */ } }
  return done
}

/** Where the engine finds a folder that was left open: beside the names of the processes that use it, out of a run's reach. */
const NOTE = 'open'

/** Puts back every folder that was left open and that nothing uses any more. @returns the working trees */
export function putBackLeft() {
  const all = path.dirname(holdersOf('/'))
  const done = []
  for (const one of names(all)) {
    const link = read(path.join(all, one, NOTE))
    if (!link) continue
    const git = path.dirname(path.dirname(link))
    for (const name of putBack(git)) done.push(treeOf(git, name))
    if (!isOpen(git, path.basename(link))) freeHeld(link)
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
    if (kind(link) || kind(open)) return { why: `${name} is already the name of a job folder there` }
    if (kind(tree)) return { why: `${tree} is already there` }
    const heads = [[path.dirname(at.git), at.git], ...names(path.join(at.git, GIT_WORKTREES)).map((n) => [read(path.join(inPlace(at.git, n), 'gitdir')).replace(/\/\.git$/, ''), inPlace(at.git, n)])]
    const taken = heads.find(([, g]) => read(path.join(g, 'HEAD')) === `ref: refs/heads/${branch}`)
    if (taken) return { why: `the branch ${branch} is already checked out in ${taken[0]}` }
    // Said first: a keeper that ends meanwhile, or the engine, puts back what nobody holds.
    for (const pid of pids) claimHeld([link], pid)
    try { fs.writeFileSync(path.join(holdersOf(link), NOTE), `${link}\n`) } catch { /* then the next run there puts it back */ }
    try {
      fs.mkdirSync(link)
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
    also: (pid) => { pids.push(pid); claimHeld(links, pid) },
    end: () => { try { fs.closeSync(fd) } catch { /* closed */ } for (const { git: g } of known.values()) putBack(g) },
  }
}

/** What tells a folder from another put at the same path; '' for a link or none. */
function stamp(dir) {
  try { const s = fs.lstatSync(dir); return s.isDirectory() ? `${s.dev}:${s.ino}` : '' } catch { return '' }
}
