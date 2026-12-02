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
 * Closed, the page shows only the few lines that matter most (`top` on each group, at most SHOW). For
 * the log they are picked by a fixed score, never by AI: a feat, fix or perf counts more than chore or
 * docs; a scope a person sees (android, ios, widgets, store, brand) counts more and a tooling scope (eas,
 * ci, deps) less; words for what a user notices, in the scope or the line (screenshots, icon, widget,
 * privacy, shrinking, app size, faster, crash, battery, accessibility) count most; and bookkeeping words (README, gitignore, config,
 * credentials, file names, line endings) push a line down. So "perf(android): enable R8 shrinking" and
 * "docs(store): new screenshot set" come before "chore(store): README layout". A changelog is written in
 * its own order by people, so its first lines are its top ones.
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
/** At most this many lines show while the notes are closed. */
export const SHOW = 5
/** The shape of a notes record: a record kept in an older shape is read again, even at the same commit. */
export const NOTES_FORM = 2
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
  // A word written with its own capitals inside (iPhone, iOS, eSIM) keeps them as they are.
  const text = /^[a-z]+[A-Z]/.test(words) ? words : words.charAt(0).toUpperCase() + words.slice(1)
  return { group: GROUP.has(group) ? group : 'users', text }
}

const TYPE_WEIGHT = { feat: 2, fix: 2, perf: 2, revert: 1, build: 0, chore: 0, docs: 0, refactor: 0, style: -1, test: -1, ci: -1 }
const SEEN_SCOPE = /^(android|ios|ipados|macos|windows|linux|web|watch|wear|widgets?|store|brand|app)$/i
const TOOL_SCOPE = /^(eas|ci|deps?|dev|release|lint|tests?|tooling|config|scripts?|repo)$/i
const FELT = /\b(screenshots?|icons?|widgets?|privacy|smaller app|app size|download size|shrink\w*|faster|speed\w*|crash\w*|battery|accessib\w*|a11y)\b/i
const BOOKKEEPING = /\b(readme|gitignore|ignored?|lockfile|lf|file ?names?|credentials?|typos?|lint\w*|config)\b/i

/** How much a commit subject matters to someone reading the release: a fixed score, see the top. */
export function weightOf(subject) {
  const words = String(subject || '').trim().replace(/^\(?([A-Z]{2,8}-\d+)\)?!?\s*:?\s*/, '')
  const prefix = /^([a-z]+)(?:\(([^)]*)\))?!?:\s*/i.exec(words)
  let weight = 2 // a subject with no type is grouped as a change for users, so it weighs as a feat does
  if (prefix) {
    const type = prefix[1].toLowerCase()
    weight = type in TYPE_WEIGHT ? TYPE_WEIGHT[type] : 0
    const scope = (prefix[2] || '').trim()
    if (SEEN_SCOPE.test(scope)) weight += 1
    else if (TOOL_SCOPE.test(scope)) weight -= 2
  }
  const said = prefix ? words.slice(prefix[0].length) : words
  if (FELT.test(said) || FELT.test(prefix?.[2] || '')) weight += 3
  if (BOOKKEEPING.test(said)) weight -= 4
  return weight
}

/**
 * The lines the closed notes show: the best-scored ones across both groups, at most SHOW, and each
 * group's best line when it scores 2 or more (a change a person would notice). Lines that score
 * nothing are left for "show all", unless fewer than three would show. Ties go to the newer change. Each group's `top` is in score order.
 */
export function pickTop(groups, weights, show = SHOW) {
  const all = []
  groups.forEach((g, gi) => g.lines.forEach((text, i) => all.push({ gi, i, text, w: weights[gi]?.[i] ?? 0 })))
  all.sort((a, b) => b.w - a.w || a.i - b.i || a.gi - b.gi)
  const chosen = new Set()
  for (const g of groups.keys()) {
    const best = all.find((one) => one.gi === g)
    if (best && best.w >= 2) chosen.add(best)
  }
  for (const one of all) {
    if (chosen.size >= show) break
    if (one.w > 0 || chosen.size < 3) chosen.add(one)
  }
  return groups.map((g, gi) => ({ ...g, top: all.filter((one) => one.gi === gi && chosen.has(one)).map((one) => one.text) }))
}

/** Commit subjects as the two groups' lines: for users first, no line said twice, the top lines picked. */
export function notesFromSubjects(subjects = [], { show = SHOW } = {}) {
  const seen = new Set()
  const groups = GROUPS.map((g) => ({ ...g, lines: [] }))
  const weights = GROUPS.map(() => [])
  for (const subject of subjects) {
    const line = plainLine(subject)
    if (!line) continue
    const key = keyOf(line.text)
    if (seen.has(key)) continue
    seen.add(key)
    const at = groups.findIndex((g) => g.id === line.group)
    groups[at].lines.push(line.text)
    weights[at].push(weightOf(subject))
  }
  return pickTop(groups, weights, show)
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
  if (!groups.some((g) => g.lines.length)) return null
  // People wrote it in their own order: the first lines of each group are its top ones, users first.
  return groups.map((g) => ({ ...g, top: g.lines.slice(0, g.id === 'users' ? 3 : 2) }))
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
  // The plan's name may not match the folder's case (a plan says acme/exampleapp, the folder is exampleapp).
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
  return { form: NOTES_FORM, version, at, commit, previous, source, groups, made: now }
}