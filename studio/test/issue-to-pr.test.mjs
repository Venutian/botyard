/** GitHub issues into jobs and the work back as pull requests (docs/issue-to-pr.md): off until switched on per project. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_LABEL, progressOf, readIssueState, repoFromUrl, setSwitches, switchesOf, syncIssues } from '../server/lib/github-issues.mjs'
import { BUILD_TRACK, TRACK_TOOLS, saveTrack, startRequest, tickTracks, tripView } from '../server/engine/tracks.mjs'
import { openStore } from '../server/engine/store.mjs'

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name))

test('every project starts with both switches off, and a switch keeps the other as it was', () => {
  const file = path.join(tmp('gh-issues-'), 'github-issues.json')
  assert.deepEqual(switchesOf('p1', readIssueState(file)), { issues: false, prs: false, label: DEFAULT_LABEL })
  assert.deepEqual(setSwitches('p1', { issues: true }, file), { issues: true, prs: false, label: 'botyard' })
  assert.deepEqual(setSwitches('p1', { prs: true, label: 'agent' }, file), { issues: true, prs: true, label: 'agent' })
  assert.deepEqual(switchesOf('p2', readIssueState(file)), { issues: false, prs: false, label: 'botyard' })
  assert.throws(() => setSwitches('p1', { label: 'a;rm -rf' }, file), /plain words/)
  // A hand-edited file that says "yes" is not a yes.
  fs.writeFileSync(file, JSON.stringify({ projects: { p3: { issues: 'yes', prs: 1 } } }))
  assert.deepEqual(switchesOf('p3', readIssueState(file)), { issues: false, prs: false, label: 'botyard' })
})

test('a project\'s repo is read from its github.com remote, and nothing else', () => {
  assert.equal(repoFromUrl('https://github.com/lighthouse/lamp.git'), 'lighthouse/lamp')
  assert.equal(repoFromUrl('git@github.com:lighthouse/lamp.git'), 'lighthouse/lamp')
  assert.equal(repoFromUrl('https://x-access-token@github.com/lighthouse/lamp'), 'lighthouse/lamp') // release-check: allow
  assert.equal(repoFromUrl('https://gitlab.com/lighthouse/lamp.git'), '')
  assert.equal(repoFromUrl('https://github.com/lighthouse/lamp/extra'), '')
})

/** The outside world for a sync: one project with a GitHub remote, issues on it, and an engine that makes requests. */
function world({ issues = [{ number: 7, title: 'Amber lamp', body: 'Make the lamp amber.', url: 'https://github.com/lh/lamp/issues/7' }], refuse = '' } = {}) {
  const file = path.join(tmp('gh-sync-'), 'github-issues.json')
  const ran = []
  const requests = new Map()
  const gh = async (args) => {
    ran.push(args)
    if (args[0] === 'issue' && args[1] === 'list') return { ok: true, out: JSON.stringify(issues), err: '' }
    return { ok: true, out: '', err: '' }
  }
  const git = async () => ({ ok: true, out: 'git@github.com:lh/lamp.git', err: '' })
  const engine = async (where, opts = {}) => {
    if (where === '/companies') return [{ id: 'co' }]
    if (where.endsWith('/projects')) return [{ id: 'p1', primaryWorkspace: { cwd: '/home/x/lamp' } }]
    if (where.endsWith('/requests') && opts.method === 'POST') {
      if (refuse) throw new Error(refuse)
      const r = { id: `r${requests.size + 1}`, jobCode: `LH-${requests.size + 1}`, body: opts.body, status: 'working', trips: [{ status: 'running', current: 'brief', steps: [{ id: 'brief', kind: 'script', title: 'Brief check', tries: [{}], leaves: ['brief'] }] }] }
      requests.set(r.id, r)
      return r
    }
    const got = /^\/requests\/(.+)$/.exec(where)
    if (got) return requests.get(got[1])
    throw new Error(`no fake for ${where}`)
  }
  const options = { fetcher: async () => ({ ok: true, text: async () => JSON.stringify([{ id: 'co' }]) }) }
  return { file, ran, requests, sync: () => syncIssues({ file, gh, git, engine, options }) }
}
const comments = (ran) => ran.filter((a) => a[0] === 'issue' && a[1] === 'comment').map((a) => a[a.indexOf('--body') + 1])

test('with the switch off nothing is read from GitHub', async () => {
  const w = world()
  assert.deepEqual(await w.sync(), { taken: [], told: [], skipped: [] })
  assert.equal(w.ran.length, 0)
})

test('a labelled issue becomes one request on the crew\'s track, and is told it was picked up', async () => {
  const w = world()
  setSwitches('p1', { issues: true }, w.file)
  const did = await w.sync()
  assert.deepEqual(did.taken, [{ key: 'lh/lamp#7', job: 'LH-1' }])
  assert.deepEqual(w.ran[0], ['issue', 'list', '--repo', 'lh/lamp', '--label', 'botyard', '--state', 'open', '--limit', '20', '--json', 'number,title,body,url'])
  const asked = w.requests.get('r1').body
  assert.equal(asked.track, 'build-check-land')
  assert.equal(asked.title, '#7 Amber lamp')
  assert.match(asked.words, /Make the lamp amber\.\n\nFrom GitHub issue https:\/\/github.com\/lh\/lamp\/issues\/7/)
  assert.deepEqual(asked.inputs, { issue: '7', issue_url: 'https://github.com/lh/lamp/issues/7' }, 'no pull request unless that switch is on')
  assert.match(comments(w.ran)[0], /^\*\*Botyard\*\* · LH-1: Picked up as LH-1\. It ends merged into main by Botyard\./)
  // Read again: the same issue is not taken twice, and nothing new is said.
  await w.sync()
  assert.equal(w.requests.size, 1)
  assert.equal(comments(w.ran).length, 1)
})

test('with pull requests on, the request is told to deliver one on the project\'s repo', async () => {
  const w = world()
  setSwitches('p1', { issues: true, prs: true }, w.file)
  await w.sync()
  assert.deepEqual(w.requests.get('r1').body.inputs, { issue: '7', issue_url: 'https://github.com/lh/lamp/issues/7', deliver: 'pr', pr_repo: 'lh/lamp' })
  assert.match(comments(w.ran)[0], /It ends as a pull request that closes this issue/)
})

test('progress is posted once per milestone: each build round, a wait for a look, the pull request, the end', async () => {
  const w = world()
  setSwitches('p1', { issues: true, prs: true }, w.file)
  await w.sync()
  const r = w.requests.get('r1')
  const move = async (trip, status = 'working') => { r.status = status; r.trips = [trip]; await w.sync() }
  const build = (tries) => ({ status: 'running', current: 'build', steps: [{ id: 'build', kind: 'bot', title: 'Build', leaves: ['commit'], tries: Array(tries).fill({}) }] })
  await move(build(1))
  await move({ status: 'running', current: 'tests', steps: [{ id: 'tests', kind: 'script', title: 'Tests', leaves: [], tries: [{}] }] })
  await move(build(2))
  await move({ status: 'running', current: 'look', steps: [{ id: 'look', kind: 'gate', title: 'Look at the change', landReview: true, state: 'working', leaves: [], tries: [{}] }] })
  await move({ status: 'not-in-main', current: 'land', steps: [{ id: 'land', kind: 'script', title: 'Land', leaves: ['commit'], tries: [{}], latest: { snapshot: { leaves: { pr: 'https://github.com/lh/lamp/pull/9' } } } }] }, 'not-in-main')
  await move({ status: 'done', current: 'land', steps: [{ id: 'land', kind: 'script', leaves: [], tries: [{}], latest: { snapshot: { leaves: { pr: 'https://github.com/lh/lamp/pull/9' } } } }] }, 'done')
  await move({ status: 'done', current: 'land', steps: [] }, 'done')
  const said = comments(w.ran).map((c) => c.split('\n')[0].replace(/^\*\*Botyard\*\* · LH-1: /, ''))
  assert.deepEqual(said.slice(1), [
    'Working on it: "Build".',
    'Back to "Build" (round 2): a check found something to fix.',
    'Passed its tests and checks; waits for a look at the change before it lands.',
    "Pull request ready: https://github.com/lh/lamp/pull/9. GitHub's checks passed; it is finished when it is merged.",
    'Finished: https://github.com/lh/lamp/pull/9 is merged.',
  ])
  assert.ok(comments(w.ran).every((c) => c.endsWith('<!-- botyard -->')))
})

test('an issue the engine refuses is told why once, and not asked again', async () => {
  const w = world({ refuse: 'This track needs builder from the request' })
  setSwitches('p1', { issues: true }, w.file)
  const did = await w.sync()
  assert.equal(did.taken.length, 0)
  assert.match(comments(w.ran)[0], /could not start this: This track needs builder/)
  await w.sync()
  assert.equal(comments(w.ran).length, 1)
})

test('progress words for the other ends', () => {
  assert.match(progressOf({ status: 'stopped', trips: [{ reason: 'Rejected at the look' }] }).text, /^Stopped: Rejected at the look/)
  assert.match(progressOf({ status: 'working', trips: [{ status: 'stuck', current: 'build', reason: 'tried 5 times.', steps: [{ id: 'build', title: 'Build' }] }] }).text, /Stuck at "Build": tried 5 times\. The owner decides/)
  assert.equal(progressOf({ status: 'working', trips: [{ status: 'running', current: 'check', steps: [{ id: 'check', kind: 'bot', title: 'Check', leaves: ['verdict'] }] }] }), null, 'checks between milestones are not told')
  assert.match(progressOf({ status: 'done', trips: [{ track: { main: 'main' }, steps: [] }] }).text, /in main/)
})

/** A repo with main and a work commit, a bare remote it pushes to, and a fake gh that answers from a script. */
function prWorld(checks) {
  const root = tmp('land-pr-')
  const repo = path.join(root, 'repo')
  const remote = path.join(root, 'remote.git')
  const g = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim()
  fs.mkdirSync(repo)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  g(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'lamp.js'), "const colour = 'red'\n")
  g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'first')
  g(repo, 'remote', 'add', 'origin', remote); g(repo, 'push', '-q', 'origin', 'main')
  g(repo, 'checkout', '-qb', 'work')
  fs.writeFileSync(path.join(repo, 'lamp.js'), "const colour = 'amber'\n")
  g(repo, 'commit', '-qam', 'Amber lamp')
  const commit = g(repo, 'rev-parse', 'HEAD')
  // The folder is left on another branch with a change: a pull request never touches it.
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'mine\n')
  const log = path.join(root, 'gh.log')
  const fakeGh = path.join(root, 'gh')
  fs.writeFileSync(fakeGh, `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "pr list") echo "" ;;
  "pr create") echo "https://github.com/lh/lamp/pull/9" ;;
  "pr checks") cat <<'JSON'
${JSON.stringify(checks)}
JSON
;;
esac
`)
  fs.chmodSync(fakeGh, 0o755)
  const land = (extra = {}) => {
    const out = path.join(root, `out-${Math.random()}.json`)
    const r = spawnSync(process.execPath, [path.join(TRACK_TOOLS, 'land.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, BOTYARD_IN_COMMIT: commit, BOTYARD_IN_REPO: repo, BOTYARD_MAIN: 'main', BOTYARD_REQUEST_TITLE: '#7 Amber lamp', BOTYARD_REQUEST_JOB: 'LH-1', BOTYARD_STEP_OUT: out, BOTYARD_IN_DELIVER: 'pr', BOTYARD_IN_PR_REPO: 'lh/lamp', BOTYARD_IN_ISSUE: '7', BOTYARD_GH: fakeGh, BOTYARD_PR_CHECKS_EVERY_SEC: '1', BOTYARD_PR_NO_CHECKS_SEC: '0', BOTYARD_PR_CHECKS_WAIT_SEC: '5', ...extra },
    })
    if (!fs.existsSync(out)) throw new Error(`land.mjs wrote nothing: ${r.stderr}`)
    return { ...JSON.parse(fs.readFileSync(out, 'utf8')), stderr: r.stderr }
  }
  return { repo, remote, commit, log, land, g }
}

test('delivered as a pull request: pushed to the bot\'s branch, opened to close the issue, and passed on GitHub\'s checks', () => {
  const w = prWorld([{ name: 'test', bucket: 'pass', link: '' }, { name: 'lint', bucket: 'skipping' }])
  const out = w.land()
  assert.equal(out.verdict, 'pass', JSON.stringify(out))
  assert.deepEqual(out.leaves, { commit: w.commit, pr: 'https://github.com/lh/lamp/pull/9' })
  assert.match(out.summary, /GitHub's 2 checks passed\. Not merged/)
  assert.equal(w.g(w.remote, 'rev-parse', 'refs/heads/botyard/issue-7'), w.commit)
  const asked = fs.readFileSync(w.log, 'utf8')
  assert.match(asked, /pr create --repo lh\/lamp --head botyard\/issue-7 --base main --title #7 Amber lamp --body Closes #7/)
  // The project's folder was not touched: still on its branch, main not moved, the loose file still there.
  assert.equal(w.g(w.repo, 'symbolic-ref', '--short', 'HEAD'), 'work')
  assert.notEqual(w.g(w.repo, 'rev-parse', 'main'), w.commit)
  assert.ok(fs.existsSync(path.join(w.repo, 'notes.txt')))
})

test('a failed check on the pull request is a finding; a repo with no checks passes on what Botyard checked', () => {
  const failed = prWorld([{ name: 'test', bucket: 'fail', link: 'https://github.com/lh/lamp/actions/runs/1' }]).land()
  assert.equal(failed.verdict, 'fail')
  assert.match(failed.findings, /GitHub's checks failed on https:\/\/github.com\/lh\/lamp\/pull\/9:\n- test \(https:\/\/github.com\/lh\/lamp\/actions\/runs\/1\)/)
  const none = prWorld([]).land()
  assert.equal(none.verdict, 'pass')
  assert.match(none.summary, /runs no checks on it/)
  const slow = prWorld([{ name: 'test', bucket: 'pending' }]).land({ BOTYARD_PR_CHECKS_WAIT_SEC: '0' })
  assert.equal(slow.verdict, 'fail')
  assert.match(slow.findings, /did not finish in 0 minutes: test/)
  const nameless = prWorld([]).land({ BOTYARD_IN_PR_REPO: '' })
  assert.match(nameless.findings, /no repository is named/)
})

test('a request delivered as a pull request is finished when the pull request is merged, asked of GitHub every few minutes', async () => {
  const dataDir = tmp('pr-done-')
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Harbour', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: dataDir, isPrimary: true })
  const OWNER = { user: 'local-board' }
  saveTrack(store, 'co', { key: 'pr', steps: [{ id: 'land', kind: 'script', command: 'open it', leaves: BUILD_TRACK.steps.find((s) => s.id === 'land').leaves }, { id: 'decide', kind: 'gate' }], lines: [{ from: 'land', to: 'decide', on: 'fail' }] }, { actor: OWNER })
  let merged = false
  const asked = []
  const io = {
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      fs.writeFileSync(spec.env.BOTYARD_STEP_OUT, JSON.stringify({ leaves: { commit: 'abc1234', pr: 'https://github.com/lh/lamp/pull/9' } }))
      fs.writeFileSync(spec.logFile, '')
      fs.writeFileSync(spec.resultFile, JSON.stringify({ exitCode: 0, timedOut: false }))
      return 1
    },
    alive: () => false,
    inMain: async () => false,
    prMerged: async (url) => { asked.push(url); return merged },
  }
  const T0 = Date.parse('2026-12-01T12:00:00Z')
  startRequest(store, 'co', { track: 'pr', title: '#7 Amber lamp', projectId: 'p1' }, { now: T0, actor: OWNER })
  const tripId = store.row('SELECT id FROM trips').id
  await tickTracks(store, { dataDir, io, now: T0 })
  await tickTracks(store, { dataDir, io, now: T0 + 1000 })
  assert.equal(tripView(store, tripId).status, 'not-in-main')
  assert.deepEqual(asked, ['https://github.com/lh/lamp/pull/9'])
  // Not asked again within five minutes.
  await tickTracks(store, { dataDir, io, now: T0 + 60_000 })
  assert.equal(asked.length, 1)
  merged = true
  await tickTracks(store, { dataDir, io, now: T0 + 6 * 60_000 })
  assert.equal(tripView(store, tripId).status, 'done')
  assert.equal(store.object('SELECT raw FROM requests').status, 'done')
})
