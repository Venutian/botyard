/**
 * "What changed" for a release: plain words from the product's own repository, with no AI at run time.
 *
 * The page (docs/launch.md) shows, beside every release, a short list of what is different from the
 * previous release. The list is built by script from two sources, in order:
 *
 *   1. a CHANGELOG.md in the product repository, when it has a section for that version;
 *   2. else the git log between the previous release's commit and this one.
 *
 * For the log, a conventional prefix says which group a line belongs to: feat and fix are for users,
 * chore, docs, ci, perf, refactor, style, test and build are behind the scenes, and a type that is
 * none of those is behind the scenes too, because only feat and fix say a user's change. A subject
 * with no type at all counts as a change for users: nothing here guesses at what a person meant.
 * Merge commits and job codes are dropped wherever they sit, and a line said twice is said once.
 *
 * The previous release's commit is kept on each release record, so the range is exact and the next
 * release's notes start where this one ended. Only the repository is read, with git's own settings
 * pinned (as in changes.mjs), and only between two commits: the working tree is never looked at.
 */
import fs from 'node:fs'
import path from 'node:path'
import { git } from './changes.mjs'
import { repoRoot } from './home.mjs'

/** The two groups, in the order the page shows them. */
export const GROUPS = [
  { id: 'users', title: 'For users' },
  { id: 'behind', title: 'Behind the scenes' },
]
const GROUP = new Map(GROUPS.map((g) => [g.id, g]))
const BY_PREFIX = {
  feat: 'users', fix: 'users', revert: 'users',
  chore: 'behind', docs: 'behind', ci: 'behind', perf: 'behind', refactor: 'behind', style: 'behind', test: 'behind', build: 'behind',
}
export const MAX_COMMITS = 60
const MAX_VERSIONS = 200
const VERSION_FILES = ['app.json', 'package.json']
const CHANGELOG = 'CHANGELOG.md'
const REFS = ['origin/main', 'main', 'HEAD']
const BULLET = /^(?:[-*+]|\d+[.)])\s+(\S.*)$/
/** A changelog's own words for work a user cannot see. */
const BEHIND_WORDS = /^(internal|technical|dependenc\w*|build|ci|chore\w*|refactor\w*|tests?|testing|docs?|documentation|infrastructure|infra|metadata|tooling|dev|development|misc|other)\b/i

/** A subject that is one word of bookkeeping: it says nothing a user can read. */
const JUNK = new Set(['test', 'wip', 'misc', 'temp', 'tmp', 'cleanup', 'fixes', 'updates', 'changes'])

/** A commit subject as one line: null when it says nothing (a merge, a version bump, an empty line). */
export function plainLine(subject) {
  let words = String(subject || '').trim()
  if (!words || /^Merge\b/i.test(words)) return null
  words = words.replace(/^\(?([A-Z]{2,8}-\d+)\)?!?\s*:?\s*/, '') // a job code the bots put in front
  const prefix = /^([a-z]+)(\([^)]*\))?!?:\s*/i.exec(words)
  let group = 'users'
  if (prefix) {
    group = BY_PREFIX[prefix[1].toLowerCase()] || 'behind' // only feat and fix say a user's change
    words = words.slice(prefix[0].length)
  }
  words = words.replace(/\s*\(#\d+\)\s*$/, '') // a pull-request number
    .replace(/[,:;]?\s*[A-Z]{2,8}-\d+/g, '')  // a job code the bots leave anywhere in the subject
    .replace(/\(\s*\)/g, '')                 // the brackets a code taken out of the middle left behind
    .replace(/\s+([,;:])/g, '$1')            // what a code taken out of the middle left behind
    .replace(/[\s,;:.\-]+$/, '')             // and at the end
    .replace(/\s{2,}/g, ' ').trim()
  if (!words || /^merge\b/i.test(words) || words.length < 3 || /^bump\b/i.test(words) || /^\d+\.\d+\.\d+$/.test(words) || JUNK.has(words.toLowerCase())) return null
  return { group: GROUP.has(group) ? group : 'users', text: words.charAt(0).toUpperCase() + words.slice(1) }
}

/** Commit subjects as the two groups' lines: for users first, no line said twice. */
export function notesFromSubjects(subjects = []) {
  const seen = new Set()
  const groups = GROUPS.map((g) => ({ ...g, lines: [] }))
  for (const subject of subjects) {
    const line = plainLine(subject)
    if (!line) continue
    const key = keyOf(line.text)
    if (seen.has(key)) continue
    seen.add(key)
    groups.find((g) => g.id === line.group).lines.push(line.text)
  }
  return groups
}

/** The same line said twice, in any wording, is said once. */
const keyOf = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '')

const versionOf = (text) => (/"version"\s*:\s*"([^"]+)"/.exec(String(text || '')) || [])[1] || ''
const show = async (repo, ref, file) => { try { return await git(repo, ['show', `${ref}:${file}`]) } catch { return '' } }

/** The version a repository is at on one commit: the first version file it has there. */
export async function versionAt(repo, commit, files = VERSION_FILES) {
  for (const file of files) {
    const version = versionOf(await show(repo, commit, file))
    if (version) return version
  }
  return ''
}

/**
 * A CHANGELOG.md's section for one version, as the two groups' lines. Null when it has none.
 *
 * A subsection's own words say the group: "Added" and "Fixed" are for users; "Dependencies",
 * "Internal", "Build" and the like are behind the scenes. A product's changelog is written for its
 * users, so a line with no subsection at all is for users. Its words are kept as they were written.
 */
export function changelogOf(text, version) {
  if (!version) return null
  const lines = String(text || '').split('\n')
  const start = lines.findIndex((l) => new RegExp(`^#{1,3}\\s*\\[?v?${version.replaceAll('.', '\\.')}\\](?:\\s|$)`).test(l.trim()))
  if (start < 0) return null
  const level = (/^(#+)/.exec(lines[start].trim()) || ['', '##'])[1].length
  let end = lines.length
  for (let n = start + 1; n < lines.length; n++) {
    const marks = /^(#+)/.exec(lines[n].trim())
    if (marks && marks[1].length <= level) { end = n; break }
  }
  const groups = GROUPS.map((g) => ({ ...g, lines: [] }))
  const seen = new Set()
  let heading = ''
  for (const line of lines.slice(start + 1, end)) {
    const said = line.trim()
    if (!said) continue
    const marks = /^(#{1,6})\s+(.*)$/.exec(said)
    if (marks) { heading = marks[2]; continue }
    const item = BULLET.exec(line)
    if (!item) continue
    const words = item[1].trim().replace(/\s*\(#\d+\)\s*$/, '')
    const key = keyOf(words)
    if (key.length < 3 || seen.has(key)) continue
    seen.add(key)
    const behind = BEHIND_WORDS.test(heading) || (!heading && BEHIND_WORDS.test(words))
    groups.find((g) => g.id === (behind ? 'behind' : 'users')).lines.push(words)
  }
  return groups.some((g) => g.lines.length) ? groups : null
}

/** Where a product's repository is on this computer: beside Botyard's own, or a folder that is named. */
export function productRepo(repo, { env = process.env, beside = path.join(repoRoot(), '..') } = {}) {
  const named = String(repo || '').trim()
  if (!named) return ''
  const hasGit = (folder) => { try { return Boolean(folder) && fs.existsSync(path.join(folder, '.git')) } catch { return false } }
  if (path.isAbsolute(named)) return hasGit(named) ? named : ''
  const root = (env.BOTYARD_PRODUCT_REPOS || beside).trim()
  const want = path.basename(named)
  const folder = path.join(root, want)
  if (hasGit(folder)) return folder
  // The plan's name may not match the folder's case (a plan says Venutian/Fasten, the folder is fasten).
  try {
    const found = fs.readdirSync(root).find((one) => one.toLowerCase() === want.toLowerCase())
    const other = found ? path.join(root, found) : ''
    return hasGit(other) ? other : ''
  } catch { return '' }
}

/**
 * One release: its version, the commit it was made on, the previous release's commit, and what changed.
 * The range is `previous..commit`, or everything up to the commit on a product's first release.
 */
export async function releaseNotes(repo, { ref = REFS, files = VERSION_FILES, max = MAX_COMMITS, now = Date.now() } = {}) {
  let commit = ''
  for (const name of ref) {
    try { commit = (await git(repo, ['rev-parse', '--verify', '--end-of-options', name])).trim(); if (commit) break } catch { /* the next name */ }
  }
  if (!commit) return null
  const version = await versionAt(repo, commit, files)
  if (!version) return null
  // The previous release's commit: the newest commit before this one at another version.
  const history = (await git(repo, ['log', '--format=%H', `-n${MAX_VERSIONS}`, '--end-of-options', commit, '--', ...files])).split('\n').filter(Boolean)
  let previous = ''
  for (const one of history) {
    if (await versionAt(repo, one, files) !== version) { previous = one; break }
  }
  const fromChangelog = changelogOf(await show(repo, commit, CHANGELOG), version)
  const source = fromChangelog ? 'changelog' : 'log'
  // The newest change first: the work done last before a release is the change a user feels most.
  const subjects = (await git(repo, ['log', '--format=%s', `-n${max}`, '--end-of-options', previous ? `${previous}..${commit}` : commit, '--'])).split('\n').filter(Boolean)
  const groups = fromChangelog || notesFromSubjects(subjects)
  const at = Date.parse((await git(repo, ['show', '-s', '--format=%cI', '--end-of-options', commit])).trim()) || now
  return { version, at, commit, previous, source, groups, made: now }
}