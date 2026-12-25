/**
 * The repositories that are there when a run starts, inside a folder it may write (sandbox.mjs holds each of them).
 *
 * Read from folder listings alone, without starting git: a folder with a `.git` in it, or a bare repository. Folders are
 * looked through level by level, links are not followed, and a `.git` is not looked into. A bare repository is: a run can make
 * any folder look like one, with projects in it. Folders that tools fill (HEAVY: installed packages, build output) come last,
 * one by one.
 *
 * What bounds it: MOST_FOLDERS folders and MOST_MS. What was not looked through by then is not left open: it is handed
 * back as `unread`, and the sandbox makes it read-only for the run, so a run that fills a folder with a million others gains
 * nothing by it. A folder that cannot be listed is `unread` too: its owner, which the run is, could open it again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { findGit } from '../lib/repositories.mjs'

export const MOST_FOLDERS = 300_000
export const MOST_MS = 60_000
/** At most this many mounts for what was not looked through; past that it is said by the folders above. */
export const MOST_UNREAD = 100
const HEAVY = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'target', 'build', 'dist', 'Library', 'Pods', '.gradle', '.next'])

const depth = (p) => p.split('/').length

/** The mounts it takes to close these places: each one, and each folder between it and `root`. */
export function cost(places, root) {
  const all = new Set()
  for (const p of places) for (let d = p; d.length > root.length && !all.has(d); d = path.dirname(d)) all.add(d)
  return all.size
}

/**
 * Folders that hold all of `places` and take no more than `most` mounts to close: the deepest are said by the folder above
 * them, level by level. When even the folders directly in `root` are more than that, it is `root`.
 */
export function lift(places, root, most) {
  let out = new Set(places)
  while (cost(out, root) > most) {
    let deepest = 0
    for (const p of out) deepest = Math.max(deepest, depth(p))
    if (deepest <= depth(root) + 1) return [root]
    out = new Set([...out].map((p) => (depth(p) === deepest ? path.dirname(p) : p)))
  }
  // One inside another is said by the outer one.
  return [...out].filter((p) => { for (let d = path.dirname(p); d.length >= root.length && d !== path.dirname(d); d = path.dirname(d)) if (out.has(d)) return false; return true })
}

const realList = (dir) => fs.readdirSync(dir, { withFileTypes: true })

/**
 * A search with one bound for all it is asked. `look(root, enter)` gives `{ repositories, bare, unread }`: folders with a
 * `.git`, bare repositories, and folders not looked through. `skip(dir)` leaves out a folder the run does not see.
 * `enter(dir)` is asked for a folder with a `.git` below the root: false where what is in it is looked through later or not at all.
 */
export function searcher({ skip = () => false, most = MOST_FOLDERS, ms = MOST_MS, list = realList, now = Date.now } = {}) {
  const until = now() + ms
  let looked = 0
  let over = false
  return (root, enter = () => true) => {
    const out = { repositories: [], bare: [], unread: [] }
    const heavy = []
    /** Everything under `top`, level by level. What is left when the bound is reached. */
    const under = (top, last) => {
      let level = [top]
      while (level.length) {
        const next = []
        for (let i = 0; i < level.length; i++) {
          over ||= looked >= most || (looked % 256 === 0 && now() > until)
          if (over) return [...level.slice(i), ...next]
          looked += 1
          const dir = level[i]
          let entries
          try { entries = list(dir) } catch (err) {
            if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') out.unread.push(dir)
            continue
          }
          const named = new Map(entries.map((e) => [e.name, e]))
          if (named.has('.git')) {
            out.repositories.push(dir)
            if (dir !== root && !enter(dir)) continue
          } else if (named.has('HEAD') && named.get('objects')?.isDirectory() && named.get('refs')?.isDirectory()) {
            out.bare.push(dir)
          }
          for (const e of entries) {
            if (e.name === '.git' || !e.isDirectory()) continue
            const p = path.join(dir, e.name)
            if (!skip(p)) (!last && HEAVY.has(e.name) ? heavy : next).push(p)
          }
        }
        level = next
      }
      return []
    }
    const left = under(root, false)
    // A folder that tools fill is said as a whole: read-only packages are less in the way than a read-only project.
    for (const h of heavy) if (over || under(h, true).length) left.push(h)
    out.unread = lift([...out.unread, ...left], root, MOST_UNREAD)
    return out
  }
}

/** Those of these working trees whose git folder git takes for one. */
export const wholeOf = (trees) => trees.filter((tree) => { const g = findGit(tree); return g?.at === tree && g.whole })
const since = (p, at) => { try { return fs.lstatSync(p).ctimeMs >= at } catch { return false } }
/** What an unfinished rebase has left to do, in this git folder. */
export const todoOf = (own) => path.join(own, 'rebase-merge', 'git-rebase-todo')
/** For what is looked at after a run (left-in-git.mjs): of the working trees it could write, those whose index changed since `start`, and those whose rebase did. */
export function changedSince(trees, start) {
  // A file's time comes from a slower clock than `Date.now()`.
  const from = start - 1000
  const at = trees.map((tree) => [tree, findGit(tree)?.own]).filter(([, own]) => own)
  return { changed: at.filter(([, own]) => since(path.join(own, 'index'), from)).map(([tree]) => tree), rebased: at.filter(([, own]) => since(todoOf(own), from)).map(([tree]) => tree) }
}
