#!/usr/bin/env node
/**
 * A track's landing step, no AI: put the step's commit into the project's main branch, or say why not.
 * Usage in a script step: node "$BOTYARD_TRACK_TOOLS/land.mjs"
 *
 * It reads the commit (BOTYARD_IN_COMMIT), the project's folder (BOTYARD_IN_REPO, else
 * BOTYARD_PROJECT_FOLDER), the main branch (BOTYARD_MAIN) and, when the request names one, the test
 * command (BOTYARD_IN_TEST_COMMAND). In order:
 *   - a commit already in main is left as it is (a pass);
 *   - the folder must be on its main branch, with no changed tracked file the merge would touch;
 *   - the merge must be clean (git merge-tree), else the conflicts go back as findings; when git cannot make the
 *     trial merge at all, it says so and does not call it a conflict;
 *   - a test file the work deletes must be named in its commit messages (land-tests.mjs), else it goes back: a suite
 *     with a test file gone still passes;
 *   - the merged tree is checked out apart, and there the repo's own release check (tools/release-check.mjs,
 *     when the repo has one), its test floor (tools/test-floor.mjs, when it has one: every suite run, none failing,
 *     none fewer than the floor) and the test command must pass. The floor runs even when the request names no test
 *     command, as one made from a GitHub issue does;
 *   - then `git merge --no-ff` into main. Nothing is pushed.
 *
 * Only what the work did goes back to its builder (land-cause.mjs, docs/landing.md). When the checks fail on the merged
 * tree, the same check is run on main as it stands: a check main fails the same way by itself does not stop the
 * landing (the result says so; with the request's input `red_main: hold` the landing waits instead), and of a longer
 * list only the tests the work added are findings. When the project's folder is in the way (another branch, a changed
 * or untracked file the merge touches), the result carries `wait`: the engine tries the step again later.
 *
 * Delivered as a pull request instead (docs/issue-to-pr.md: BOTYARD_IN_DELIVER=pr, BOTYARD_IN_PR_REPO=owner/name, and
 * BOTYARD_IN_ISSUE when it came from an issue): the project's folder is not touched. After the same merge and checks
 * on a trial tree, the commit is pushed to the bot's own branch (botyard/issue-<n>), a pull request is opened (or the
 * open one reused) that closes the issue, and the step waits for GitHub's checks on it. A failed check is a finding.
 * Nothing is merged: the request is finished when the owner merges the pull request.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { causeWords, checkOnMain, installDependencies, whoseFailure } from './land-cause.mjs'
import { loweredWords, removedTests, removedWords } from './land-tests.mjs'
import { testLimitMs, testLimitWords } from './test-limit.mjs'
import { whyNoGit } from '../../lib/repositories.mjs'
import { gitEnv, gitExecSync, gitSpawnSync } from '../../lib/safe-git.mjs'

const env = process.env
// The commit id, from a value that may say more around it (`1f7431e on its-branch`).
const commit = /\b[0-9a-f]{7,40}\b/i.exec(String(env.BOTYARD_IN_COMMIT || ''))?.[0] || String(env.BOTYARD_IN_COMMIT || '').trim()
const repo = env.BOTYARD_IN_REPO || env.BOTYARD_PROJECT_FOLDER || ''
const main = env.BOTYARD_MAIN || 'main'
const title = String(env.BOTYARD_REQUEST_TITLE || 'a request').replace(/\s+/g, ' ').slice(0, 120)
const testCommand = String(env.BOTYARD_IN_TEST_COMMAND || '').trim()
const asPr = String(env.BOTYARD_IN_DELIVER || '').trim().toLowerCase() === 'pr'
const prRepo = String(env.BOTYARD_IN_PR_REPO || '').trim()
const holdOnRedMain = String(env.BOTYARD_IN_RED_MAIN || '').trim().toLowerCase() === 'hold'
const issue = /^\d{1,9}$/.test(String(env.BOTYARD_IN_ISSUE || '').trim()) ? String(env.BOTYARD_IN_ISSUE).trim() : ''
const jobCode = String(env.BOTYARD_REQUEST_JOB || '').replace(/[^\w-]/g, '').slice(0, 40)
const prBranch = String(env.BOTYARD_IN_PR_BRANCH || '').trim() || `botyard/${issue ? `issue-${issue}` : (jobCode || 'work').toLowerCase()}`
const GH = env.BOTYARD_GH || 'gh'
const waitSec = Math.max(0, Number(env.BOTYARD_PR_CHECKS_WAIT_SEC ?? 1800))
const everySec = Math.max(1, Number(env.BOTYARD_PR_CHECKS_EVERY_SEC ?? 30))
const noChecksSec = Math.max(0, Number(env.BOTYARD_PR_NO_CHECKS_SEC ?? 120))

function done(out) {
  if (env.BOTYARD_STEP_OUT) fs.writeFileSync(env.BOTYARD_STEP_OUT, JSON.stringify(out))
  console.log(out.verdict === 'pass' ? out.summary : out.findings)
  process.exit(0)
}
const refuse = (findings) => done({ verdict: 'fail', findings })
/** Not the work's to fix (the folder is in the way, main fails by itself): the step is tried again later, not sent back. */
const hold = (why, findings, more = {}) => done({ verdict: 'fail', findings, wait: { why, ...more } })
const git = (...args) => gitExecSync(['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ok = (...args) => gitSpawnSync(['-C', repo, ...args], { stdio: 'ignore' }).status === 0

if (!/^[0-9a-f]{7,40}$/i.test(commit)) refuse(`No commit to land: "${commit.slice(0, 60)}" is not one.`)
if (!repo || !fs.existsSync(repo)) refuse('The project has no folder to land in.')
// Whose repository it is comes first: one a run may have made waits for the owner, and nothing is the builder's to fix.
const waits = whyNoGit(repo)
if (waits) hold('repository', `${waits} Nothing was merged.`)
if (!ok('cat-file', '-e', `${commit}^{commit}`)) refuse(`Commit ${commit.slice(0, 12)} is not in the project's repository.`)
if (ok('merge-base', '--is-ancestor', commit, main)) done({ verdict: 'pass', leaves: { commit: git('rev-parse', commit) }, summary: `${commit.slice(0, 12)} is already in ${main}.` })

if (asPr) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(prRepo)) refuse('Delivered as a pull request, but no repository is named (owner/name).')
  if (!/^(?!-)(?!.*\.\.)[\w./-]+$/.test(prBranch)) refuse(`"${prBranch.slice(0, 60)}" cannot be a branch name.`)
} else {
  let branch = ''
  try { branch = git('symbolic-ref', '--short', 'HEAD') } catch { branch = '' }
  if (branch !== main) hold('folder', `The project's folder is on ${branch || 'no branch'}, not ${main}: nothing was merged.`)
  const changed = git('diff', '--name-only', 'HEAD').split('\n').filter(Boolean)
  const touched = new Set(git('diff', '--name-only', `${main}...${commit}`).split('\n').filter(Boolean))
  const clash = changed.filter((f) => touched.has(f))
  if (clash.length) hold('folder', `The project's folder has changes to files this merge touches: ${clash.slice(0, 10).join(', ')}. Nothing was merged.`, { files: clash.slice(0, 20) })
  // A file the work adds that lies untracked in the folder: git would refuse the merge after every check had run.
  const lying = git('diff', '--name-only', '--diff-filter=A', `${main}...${commit}`).split('\n').filter((f) => f && fs.existsSync(path.join(repo, f)) && !ok('ls-files', '--error-unmatch', '--', f))
  if (lying.length) hold('folder', `The project's folder holds untracked files this merge adds: ${lying.slice(0, 10).join(', ')}. Nothing was merged.`, { files: lying.slice(0, 20) })
}

// The merge, made apart first: conflicts are findings for the builder, and the checks run on what main will be.
const tree = gitSpawnSync(['-C', repo, 'merge-tree', '--write-tree', '--name-only', main, commit], { encoding: 'utf8' })
// Only git's own "it conflicts" (exit 1, with the files) is a conflict. Any other failure means git could not make
// the merge at all (a repository it may not write to, a broken object): that is not the builder's to fix, and saying
// "it conflicts" sends work back for a merge that is clean. (In 30 days to 11 Dec 2026, 67 of 126 commits a check
// called conflicting merged cleanly when the merge was made again.)
const conflicting = tree.status === 1 ? tree.stdout.split('\n').slice(1).map((l) => l.trim()).filter((l) => l && !/^(Auto-merging|CONFLICT)\b/.test(l)) : []
if (tree.status === 1 && conflicting.length) refuse(`The commit does not merge cleanly into ${main}. Bring it up to date with ${main} and settle these:\n${[...new Set(conflicting)].slice(0, 30).join('\n')}`)
if (tree.status !== 0) hold('other', `git could not make the trial merge of ${commit.slice(0, 12)} into ${main} (it ended with ${tree.status ?? tree.signal}): ${`${tree.stderr || ''}`.trim().slice(-600) || 'it said nothing'}\nThis is not a conflict, and there is nothing in the work to settle: nothing was merged. The landing step must be able to write to the project's repository.`)
// A test file the work deletes and does not name: the suites would pass without it, so no check below could see it.
const gone = removedTests({ repo, base: main, commit })
if (gone.unnamed?.length) refuse(removedWords(gone.unnamed, main))
if (gone.lowered?.length) refuse(loweredWords(gone.lowered, main))
const treeId = tree.stdout.split('\n')[0].trim()
// The trial commit is thrown away, so it needs no one's identity: a machine with no git name set still lands.
const trial = git('-c', 'user.name=Botyard', '-c', 'user.email=botyard@localhost', 'commit-tree', treeId, '-p', main, '-p', commit, '-m', 'trial merge')
const place = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-land-'))
let failed = ''
let broke = null
try {
  git('worktree', 'add', '--detach', place, trial)
  const run = (command, args, what) => {
    const r = spawnSync(command, args, { cwd: place, encoding: 'utf8', timeout: testLimitMs(env) })
    const stopped = r.error?.code === 'ETIMEDOUT' ? ` (stopped: ${testLimitWords(env)})` : ''
    if (r.status !== 0) failed = `${what} failed on the merged tree${stopped}:\n${`${r.stdout || ''}\n${r.stderr || ''}`.trim().slice(-3000)}`
    // A run that was stopped says nothing about its tests: main is not asked.
    if (r.status !== 0 && !stopped) broke = { what, command, args, output: `${r.stdout || ''}\n${r.stderr || ''}`.slice(-200_000) }
  }
  installDependencies(place)
  if (fs.existsSync(path.join(place, 'tools', 'release-check.mjs'))) run(process.execPath, ['tools/release-check.mjs'], 'The release check')
  if (!failed && fs.existsSync(path.join(place, 'tools', 'test-floor.mjs'))) run(process.execPath, ['tools/test-floor.mjs'], 'The test floor (tools/test-floor.mjs)')
  if (!failed && testCommand) run('/bin/sh', ['-c', testCommand], `The tests (${testCommand})`)
} finally {
  gitSpawnSync(['-C', repo, 'worktree', 'remove', '--force', place], { stdio: 'ignore' })
  fs.rmSync(place, { recursive: true, force: true })
}
// Whose failure: the same check on main as it stands. What main fails by itself is not the builder's to fix.
let mainFails = null
if (failed && !broke) refuse(failed)
if (failed) {
  const onMain = checkOnMain({ repo, main, what: [broke.what, ...broke.args].join('\n'), prepare: installDependencies, run: (dir) => spawnSync(broke.command, broke.args, { cwd: dir, encoding: 'utf8', timeout: testLimitMs(env) }) })
  const cause = whoseFailure(onMain, broke, { strip: [place] })
  const words = causeWords(cause, broke.what, main)
  if (cause.whose !== 'main') refuse([failed, words].filter(Boolean).join('\n\n'))
  if (holdOnRedMain) hold('main', `${words}\nNothing was merged: the landing waits until ${main} passes this check.`, { tests: cause.already.slice(0, 20) })
  mainFails = { what: broke.what, tests: cause.already, words }
}
if (asPr) await openPr()

const merged = gitSpawnSync(['-C', repo, 'merge', '--no-ff', '--no-edit', '-m', `Merge: ${title}`, commit], { encoding: 'utf8', ownerHooks: true })
if (merged.status !== 0) {
  gitSpawnSync(['-C', repo, 'merge', '--abort'], { stdio: 'ignore' })
  const said = `git merge failed: ${`${merged.stdout}\n${merged.stderr}`.trim().slice(-1500)}`
  if (/would be overwritten by merge/.test(said)) hold('folder', said)
  refuse(said)
}
done({
  verdict: 'pass', leaves: { commit: git('rev-parse', commit) }, numbers: { merged: 1, ...(mainFails ? { mainFails: Math.max(1, mainFails.tests.length) } : {}) },
  summary: `Merged ${commit.slice(0, 12)} into ${main} as ${git('rev-parse', '--short', 'HEAD')}. Not pushed.${mainFails ? ` ${mainFails.words} The work adds no failure, so it landed: ${main} needs its own fix.` : ''}`,
  ...(mainFails ? { mainFails: { what: mainFails.what, tests: mainFails.tests.slice(0, 20) } } : {}),
})

/** gh, with the owner's sign-in kept inside it. */
function gh(...args) {
  const r = spawnSync(GH, args, { encoding: 'utf8', timeout: 120_000, cwd: repo || undefined, env: { ...env, GH_PROMPT_DISABLED: '1', ...gitEnv(repo || process.cwd(), env) } })
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || r.error?.message || '').trim() }
}
const sleep = (sec) => new Promise((resolve) => setTimeout(resolve, sec * 1000))

/**
 * The commit as a pull request: pushed to the bot's own branch (moved on with a lease, never anyone else's), the
 * pull request opened or reused, then GitHub's checks waited for. Ends the step either way.
 */
async function openPr() {
  const remote = String(env.BOTYARD_IN_PR_REMOTE || 'origin').trim()
  const had = gitSpawnSync(['-C', repo, 'ls-remote', remote, `refs/heads/${prBranch}`], { encoding: 'utf8', timeout: 120_000 })
  if (had.status !== 0) refuse(`The remote "${remote}" could not be read: ${String(had.stderr || '').trim().slice(-600)}`)
  const was = String(had.stdout || '').split(/\s/)[0] || ''
  const push = gitSpawnSync(['-C', repo, 'push', ...(was ? [`--force-with-lease=refs/heads/${prBranch}:${was}`] : []), remote, `${commit}:refs/heads/${prBranch}`], { encoding: 'utf8', timeout: 600_000, ownerHooks: true })
  if (push.status !== 0) refuse(`The push to ${prBranch} failed: ${`${push.stdout}\n${push.stderr}`.trim().slice(-1500)}`)
  let url = gh('pr', 'list', '--repo', prRepo, '--head', prBranch, '--state', 'open', '--json', 'url', '--jq', '.[0].url // ""').out
  if (!url) {
    const body = [
      issue ? `Closes #${issue}` : '',
      `Made by Botyard for ${jobCode || 'a request'}: ${title}.`,
      'Its tests and checks passed in Botyard before this was opened. Botyard does not merge it: merge it here when it is good.',
      '<!-- botyard -->',
    ].filter(Boolean).join('\n\n')
    const made = gh('pr', 'create', '--repo', prRepo, '--head', prBranch, '--base', main, '--title', title, '--body', body)
    if (!made.ok) refuse(`The pull request could not be opened: ${made.err.slice(-1500)}`)
    url = made.out.split('\n').filter((l) => /^https:\/\//.test(l)).pop() || ''
  }
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) refuse(`gh gave no pull request address: "${url.slice(0, 200)}"`)
  // GitHub's checks on it: all passed, one failed, or none set up (then the passes here are what was checked).
  const started = Date.now()
  for (;;) {
    const read = gh('pr', 'checks', url, '--json', 'name,bucket,link')
    let checks = []
    try { checks = read.out ? JSON.parse(read.out) : [] } catch { checks = [] }
    const failing = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel')
    if (failing.length) refuse(`GitHub's checks failed on ${url}:\n${failing.map((c) => `- ${c.name}${c.link ? ` (${c.link})` : ''}`).join('\n')}`)
    const waited = (Date.now() - started) / 1000
    const pending = checks.filter((c) => c.bucket === 'pending')
    if (checks.length && !pending.length) done({ verdict: 'pass', leaves: { commit: git('rev-parse', commit), pr: url }, numbers: { checks: checks.length }, summary: `Opened ${url} from ${prBranch}; GitHub's ${checks.length} check${checks.length === 1 ? '' : 's'} passed. Not merged: it is finished when the pull request is merged.` })
    if (!checks.length && waited >= noChecksSec) done({ verdict: 'pass', leaves: { commit: git('rev-parse', commit), pr: url }, numbers: { checks: 0 }, summary: `Opened ${url} from ${prBranch}; the repository runs no checks on it. Not merged: it is finished when the pull request is merged.` })
    if (waited >= waitSec) refuse(`GitHub's checks on ${url} did not finish in ${Math.round(waitSec / 60)} minutes: ${pending.map((c) => c.name).join(', ') || 'none started'}.`)
    await sleep(everySec)
  }
}
