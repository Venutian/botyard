/**
 * What a held run left in a repository that no mount can close (sandbox.mjs), for the owner to know before they run git there.
 *
 * A run must be able to write the index and what a rebase keeps, or it cannot commit. So it can leave
 * - a repository of its own making in an index, added as a submodule would be: `git status` there enters it, and runs what
 *   its settings name;
 * - an unfinished rebase with `exec` lines: `git rebase --continue` runs them;
 * - a repository without its `HEAD`: git does not take it for one any more, and uses the next above it, which the run can make;
 * - the job folder it was given in a second repository (second-worktree.mjs), led to another repository by its `.git` file.
 *
 * This is a warning, not a guard: it comes after the run, and a run can do the same in a way that is not looked for. The keeper
 * (run-one.mjs) says which repositories changed while the run worked, from the time on their files, and which ones were
 * there before (the person may have worked there meanwhile too, so no words say who did it); the engine looks into those as it books the run. Files are read as files, and git is asked through
 * lib/safe-git.mjs alone, so a repository that is in no project is not looked into for the first of the four.
 *
 * It is said in a comment on the run's job, and on a card in "Needs you" for as long as it is there.
 */
import fs from 'node:fs'
import path from 'node:path'
import { todoOf, wholeOf } from './find-repositories.mjs'
import { homeShort } from '../lib/home.mjs'
import { findGit, plainFile } from '../lib/repositories.mjs'
import { gitExecFile } from '../lib/safe-git.mjs'
import { GIT_WORKTREES, OPEN_MARK, YARD_FOLDER } from './names.mjs'
import { addComment, note } from './write.mjs'

export const LEFT = 'run.left_in_git'
/** At most this many repositories are looked into after one run, and this many things said. */
const MOST_LOOKED = 40
const MOST_SAID = 10
/** For how long after its run a thing is looked for again, and how often. */
const KEPT_MS = 30 * 24 * 3600_000
const AGAIN_MS = 30_000

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
const there = (p) => { try { fs.lstatSync(p); return true } catch { return false } }
/** Text a run wrote, for one line of a comment: no line ends, no marks that would end the code it is shown in. */
const plain = (text, most = 300) => { const s = String(text).replace(/[\p{C}`]+/gu, ' ').trim(); return s.length > most ? `${s.slice(0, most)}…` : s }

/** The repositories an index names, as `git ls-files` lists them: `[path]`, or null where git did not say. */
const nested = (tree) => new Promise((done) => {
  try {
    gitExecFile(['-C', tree, 'ls-files', '-s', '-z'], { timeout: 20_000, maxBuffer: 128 * 1024 * 1024 }, (err, out) =>
      done(err ? null : String(out).split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1))))
  } catch { done(null) }
})

/** The commands an unfinished rebase in this working tree runs when it goes on: [] for none, null when that cannot be read. */
export function execLines(tree) {
  const own = findGit(tree)?.own
  if (!own || !there(todoOf(own))) return []
  // Through a link, a line of any file on the computer would be shown as a command.
  let real = ''
  try { real = fs.realpathSync(todoOf(own)) } catch { /* it leads nowhere */ }
  const todo = real === todoOf(own) ? plainFile(real, 1024 * 1024) : null
  return todo && todo.toString('utf8').split('\n').map((l) => /^\s*(?:exec|x)\s+(\S.*)$/.exec(l)?.[1]).filter(Boolean)
}

/** Does the `.git` of this job folder, made for a run in another repository, lead anywhere but to its own? */
export function ledAway(tree) {
  if (!there(tree)) return false
  const repo = path.dirname(path.dirname(path.dirname(tree)))
  if (tree !== path.join(repo, YARD_FOLDER, 'worktrees', path.basename(tree))) return false
  const [git, name, own] = [findGit(repo)?.common || '', path.basename(tree), findGit(tree)?.own]
  // Its place, or the open one a job outside the run still works with (second-worktree.mjs).
  return own !== path.join(git, GIT_WORKTREES, name) && own !== path.join(git, `${OPEN_MARK}${name}`)
}

/**
 * What is there now, of what the keeper named: `[{ what: 'repository' | 'rebase' | 'damaged' | 'led', tree, at?, runs? }]`.
 * @param left { changed, rebased, damaged, before, made }: the working trees whose index changed, those whose rebase did, those git took
 * for a repository before the run and not after, the repositories there when the run started, and the
 * job folders made for it in a second repository
 */
export async function lookInto({ changed = [], rebased = [], damaged = [], before = [], made = [] } = {}) {
  const out = []
  const led = made.filter(ledAway)
  for (const tree of led) out.push({ what: 'led', tree })
  for (const tree of damaged) if (!wholeOf([tree]).length) out.push({ what: 'damaged', tree })
  const own = made.filter((t) => !led.includes(t))
  for (const tree of [...rebased, ...own].slice(0, MOST_LOOKED)) {
    const runs = execLines(tree)
    if (!runs || runs.length) out.push({ what: 'rebase', tree, runs: runs ? plain(runs[0]) : '', more: runs ? runs.length - 1 : 0 })
  }
  for (const tree of [...changed, ...own].slice(0, MOST_LOOKED)) {
    for (const name of await nested(tree) || []) {
      const at = path.join(tree, name)
      if (there(path.join(at, '.git')) && !before.some((b) => inside(at, b) && b !== tree && inside(b, tree))) out.push({ what: 'repository', tree, at })
    }
  }
  return out.slice(0, MOST_SAID)
}

/** Is it still there? */
async function still({ what, tree, at }) {
  if (what === 'rebase') return execLines(tree)?.length !== 0
  if (what === 'led') return ledAway(tree)
  if (what === 'damaged') return there(tree) && !wholeOf([tree]).length
  if (!there(path.join(at, '.git'))) return false
  // Git that did not answer has not said that it is gone.
  const names = await nested(tree)
  return !names || names.some((name) => path.join(tree, name) === at)
}

const quoted = (p) => `\`${plain(homeShort(p), 400)}\``
/** One thing in words: `title` for a card, `words` for the job, with what to do. */
export function leftWords({ what, tree, at, runs, more }) {
  const where = plain(path.basename(tree), 80)
  if (what === 'rebase') return { title: `An unfinished rebase in ${where} runs commands when it goes on`,
    words: `An unfinished rebase in ${quoted(tree)}. ${runs ? `\`git rebase --continue\` there would run \`${runs}\`${more ? ` and ${more} more` : ''}` : 'Botyard could not read what `git rebase --continue` there would run'}. If you did not start it, end it with \`git rebase --abort\`.` }
  if (what === 'damaged') return { title: `The repository ${where} is damaged`,
    words: `Git does not take ${quoted(tree)} for a repository any more, which it was before: its \`HEAD\`, \`objects\` or \`refs\` is gone. Git there uses the next repository above it, and runs what that one names. Look for a \`.git\` in the folders above that is not yours, then put \`HEAD\` back: \`ref: refs/heads/main\`, with your own branch.` }
  if (what === 'led') return { title: `The job folder ${where} leads to another repository`,
    words: `The \`.git\` file of ${quoted(tree)} leads to another repository than the one it was made in. Run no git there. Delete the folder, and make it again if it is needed.` }
  return { title: `A new repository is in the index of ${where}`,
    words: `A git repository at ${quoted(at)}, which was not there before, is in the index of ${quoted(tree)}. \`git status\` there would run what its settings name. If you do not want it, delete that folder first, then take it out of the index with \`git rm --cached\`.` }
}

/**
 * After a run is booked: looks, writes down what it finds and says it on the job, quietly, so nobody is woken by it.
 * Never throws. @returns what was found
 */
export async function noteLeft(store, run, result, now = Date.now()) {
  try {
    const left = result?.repositories
    if (!left) return []
    const found = await lookInto(left)
    if (!found.length) return []
    const job = run.issueId ? store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId) : null
    const actor = { user: 'engine:runs' }
    const kept = listOf(store, now)
    const details = { found, issueId: job?.id || null, runId: run.id }
    note(store, LEFT, { type: job ? 'issue' : 'heartbeat_run', id: job?.id || run.id }, actor, details, now)
    const fresh = rowsOf({ details, createdAt: new Date(now).toISOString() })
    kept.list = [...fresh, ...kept.list.filter((one) => !fresh.some((f) => f.key === one.key))]
    kept.now = kept.list
    if (job) addComment(store, job.id, { body: `While this run worked, something was left that git would run outside the sandbox. Look before you run git there.\n\n${found.map((f) => `- ${leftWords(f).words}`).join('\n')}` }, { now, actor, quiet: true })
    return found
  } catch { return [] }
}

/** Per store: what was found and may still be there, read from the record once, and when it was last looked at. */
const seen = new WeakMap()
function listOf(store, now) {
  let kept = seen.get(store)
  if (!kept) seen.set(store, kept = { at: 0, busy: false, list: store.objects('SELECT raw FROM activity WHERE action = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 200', LEFT, new Date(now - KEPT_MS).toISOString()).flatMap(rowsOf), now: [] })
  return kept
}
const rowsOf = (row) => (row.details?.found || []).map((found) => ({ found, key: `${found.what}:${found.at || found.tree}`, issueId: row.details.issueId || '', at: row.createdAt }))

/** Looks again at what runs left, every half minute: what is gone is not said any more. Called on the engine's turns. */
export async function lookAgain(store, { now = Date.now(), again = AGAIN_MS } = {}) {
  const kept = listOf(store, now)
  if (kept.busy || now - kept.at < again) return
  kept.busy = true
  try {
    const looked = kept.list
    const stays = []
    for (const one of looked) if (!stays.some((s) => s.key === one.key) && Date.parse(one.at) >= now - KEPT_MS && await still(one.found)) stays.push(one)
    kept.list = [...kept.list.filter((one) => !looked.includes(one)), ...stays]
    kept.now = kept.list
    kept.at = now
  } catch { /* looked at again on a later turn */ } finally { kept.busy = false }
}

/** What runs left in the last month and that was there when it was last looked at: `[{ issueId, project, key, title, words }]`. */
export function leftNow(store) {
  return (seen.get(store)?.now || []).map(({ found, key, issueId }) => {
    const job = issueId ? store.object('SELECT raw FROM jobs WHERE id = ?', issueId) : null
    const project = job?.projectId ? store.object('SELECT raw FROM projects WHERE id = ?', job.projectId) : null
    return { issueId: job?.id || '', project: project?.name || '', key, ...leftWords(found) }
  })
}
