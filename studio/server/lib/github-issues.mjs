/**
 * GitHub issues into jobs, and jobs back out as pull requests (docs/issue-to-pr.md). Free: git, the gh CLI and
 * GitHub's own API through it; the owner's sign-in stays inside gh.
 *
 * Per project, two switches, both off until the owner turns them on:
 *   issues   an open issue with the label (`botyard` unless the owner names another) on the project's GitHub repo
 *            becomes a request on the build-check-land track; the bot's progress is posted on the issue as comments
 *   prs      that work ends as a pull request with GitHub's checks, which closes the issue when merged, instead
 *            of being merged into main on this computer (track-tools/land.mjs)
 *
 * The repo is read from the project's folder (its `origin` remote on github.com). What this keeps, in the settings
 * folder's github-issues.json: the switches, and for each issue taken the request it became and the last progress
 * line posted, so a line is posted once.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { guardFolder } from './guard.mjs'
import { call, companyId } from './engine.mjs'

export const DEFAULT_LABEL = 'botyard'
export const TRACK = 'build-check-land'
const MOST_ISSUES = 20
const LABEL = /^[\w .:/-]{1,50}$/
const REPO = /^[\w.-]+\/[\w.-]+$/
const SIGN = '<!-- botyard -->'

export const issuesFile = (env = process.env) => path.join(guardFolder(env), 'github-issues.json')

/** The switches and what was taken, as kept. Anything odd in the file reads as off. */
export function readIssueState(file = issuesFile()) {
  let data = {}
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { data = {} }
  const map = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
  const projects = {}
  for (const [id, p] of Object.entries(map(data.projects))) {
    projects[id] = { issues: p?.issues === true, prs: p?.prs === true, label: LABEL.test(String(p?.label || '')) ? String(p.label) : DEFAULT_LABEL }
  }
  return { projects, taken: map(data.taken) }
}

function writeIssueState(state, file = issuesFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, file)
}

/** A project's switches: `{ issues, prs, label }`, off when never set. */
export const switchesOf = (projectId, state = readIssueState()) => state.projects[projectId] || { issues: false, prs: false, label: DEFAULT_LABEL }

/** Turn a project's switches on or off; unset fields stay as they are. The project's switches after. */
export function setSwitches(projectId, { issues, prs, label } = {}, file = issuesFile()) {
  if (!/^[\w-]{1,80}$/.test(String(projectId || ''))) throw Object.assign(new Error('Say which project'), { status: 400 })
  if (label !== undefined && !LABEL.test(String(label))) throw Object.assign(new Error('A label is a few plain words'), { status: 400 })
  const state = readIssueState(file)
  const now = switchesOf(projectId, state)
  const next = { issues: typeof issues === 'boolean' ? issues : now.issues, prs: typeof prs === 'boolean' ? prs : now.prs, label: label !== undefined ? String(label).trim() : now.label }
  writeIssueState({ ...state, projects: { ...state.projects, [projectId]: next } }, file)
  return next
}

/** owner/name of a github.com remote address, or '' for any other. */
export function repoFromUrl(url = '') {
  const found = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url).trim())
  return found && REPO.test(found[1]) ? found[1] : ''
}

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 120_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' }, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() }))
})

/** The project's GitHub repo, from its folder's origin remote; '' when it has none. */
export async function repoOfFolder(folder, exec = run) {
  if (!folder || !path.isAbsolute(folder)) return ''
  const got = await exec('git', ['-C', folder, 'remote', 'get-url', 'origin'])
  return got.ok ? repoFromUrl(got.out) : ''
}

/**
 * The one line the issue is told: where the request stands, in plain words. `key` changes only when it moved to a
 * milestone: the build (each round), a wait for the owner, a pull request, the end. Checks and tests between them
 * are not told one by one: null.
 */
export function progressOf(request = {}) {
  const trip = request.trips?.at(-1) || null
  const pr = (trip?.steps || []).map((s) => s.latest?.snapshot?.leaves?.pr).filter(Boolean).at(-1) || ''
  const code = request.jobCode || 'the job'
  const step = trip?.steps?.find((s) => s.id === trip.current)
  const round = step?.tries?.length > 1 ? ` (round ${step.tries.length})` : ''
  if (request.status === 'done') return { key: 'done', text: pr ? `Finished: ${pr} is merged.` : `Finished: the change is in ${trip?.track?.main || 'main'}.` }
  if (request.status === 'stopped') return { key: 'stopped', text: `Stopped: ${String(trip?.reason || 'the request was stopped').slice(0, 500)}` }
  if (request.status === 'not-in-main' || trip?.status === 'not-in-main') return { key: `not-in-main:${pr}`, text: pr ? `Pull request ready: ${pr}. GitHub's checks passed; it is finished when it is merged.` : `The steps are done; it is finished when commit ${String(trip?.commit || '').slice(0, 10)} is in main.` }
  if (trip?.status === 'stuck') return { key: `stuck:${trip.current}`, text: `Stuck at "${step?.title || trip.current}": ${String(trip.reason || '').slice(0, 500)} The owner decides what happens next.` }
  if (trip?.status === 'paused') return { key: 'paused', text: 'Paused by the owner.' }
  if (step?.kind === 'gate' && step.state === 'working') return { key: `gate:${step.id}:${step.tries?.length || 1}`, text: step.landReview ? 'Passed its tests and checks; waits for a look at the change before it lands.' : `Waits for the owner at "${step.title}".` }
  if (!step) return { key: 'start', text: `Picked up as ${code}.` }
  if (step.kind === 'bot' && (step.leaves || []).includes('commit')) return { key: `build:${step.id}:${step.tries?.length || 1}`, text: step.tries?.length > 1 ? `Back to "${step.title}"${round}: a check found something to fix.` : `Working on it: "${step.title}".` }
  return null
}

const say = (code, text) => `**Botyard** · ${code}: ${text}\n\n${SIGN}`

/**
 * One pass: each project with its issues switch on is read for labelled open issues; a new one becomes a request,
 * and every issue taken is told where its request stands when that moved. Returns what it did, for the log.
 * `gh`, `git` and `engine` stand in for the outside world in tests.
 */
export async function syncIssues({ file = issuesFile(), gh = (args) => run('gh', args), git = run, engine = call, options } = {}) {
  const state = readIssueState(file)
  const on = Object.entries(state.projects).filter(([, p]) => p.issues)
  const did = { taken: [], told: [], skipped: [] }
  if (!on.length) return did
  const co = await companyId(options)
  const projects = await engine(`/companies/${co}/projects`, options)
  for (const [projectId, sw] of on) {
    const project = projects.find((p) => p.id === projectId)
    const folder = (project?.primaryWorkspace || project?.workspaces?.[0])?.cwd || ''
    const repo = await repoOfFolder(folder, git)
    if (!repo) { did.skipped.push({ projectId, why: 'its folder has no github.com origin' }); continue }
    const listed = await gh(['issue', 'list', '--repo', repo, '--label', sw.label, '--state', 'open', '--limit', String(MOST_ISSUES), '--json', 'number,title,body,url'])
    if (!listed.ok) { did.skipped.push({ projectId, why: `gh could not list ${repo}'s issues: ${listed.err.slice(0, 200)}` }); continue }
    let issues = []
    try { issues = JSON.parse(listed.out || '[]') } catch { issues = [] }
    for (const issue of issues) {
      const key = `${repo}#${issue.number}`
      if (state.taken[key] || !Number.isInteger(issue.number)) continue
      const title = `#${issue.number} ${String(issue.title || '').trim()}`.slice(0, 300)
      const words = `${String(issue.body || '').slice(0, 30_000)}\n\nFrom GitHub issue ${issue.url}. The work ends ${sw.prs ? 'as a pull request that closes it' : 'merged into main on this computer'}.`
      const inputs = { issue: String(issue.number), issue_url: String(issue.url || ''), ...(sw.prs ? { deliver: 'pr', pr_repo: repo } : {}) }
      try {
        const request = await engine(`/companies/${co}/requests`, { ...options, method: 'POST', body: { track: TRACK, title, words, projectId, inputs } })
        state.taken[key] = { requestId: request.id, jobCode: request.jobCode || '', projectId, said: '', at: new Date().toISOString() }
        writeIssueState(state, file)
        did.taken.push({ key, job: request.jobCode })
      } catch (err) {
        // Asked once and refused (a track with no builder named, say): it is said on the issue once, and kept.
        state.taken[key] = { requestId: '', jobCode: '', projectId, said: 'refused', refused: String(err.message || err).slice(0, 300), at: new Date().toISOString() }
        writeIssueState(state, file)
        await gh(['issue', 'comment', String(issue.number), '--repo', repo, '--body', say('not taken', `Botyard could not start this: ${String(err.message || err).slice(0, 300)}`)])
        did.skipped.push({ projectId, why: `${key}: ${err.message}` })
      }
    }
  }
  // Progress: one comment each time a request moved.
  for (const [key, taken] of Object.entries(state.taken)) {
    if (!taken.requestId || ['done', 'stopped'].includes(taken.said)) continue
    if (!state.projects[taken.projectId]?.issues) continue
    let request
    try { request = await engine(`/requests/${encodeURIComponent(taken.requestId)}`, options) } catch { continue }
    const line = progressOf(request) || (taken.said ? null : { key: 'start', text: 'Picked up.' })
    if (!line || line.key === taken.said) continue
    const [repo, number] = [key.slice(0, key.lastIndexOf('#')), key.slice(key.lastIndexOf('#') + 1)]
    const code = request.jobCode || taken.jobCode
    // The first word on an issue says it was picked up, and how it will end.
    const text = taken.said ? line.text : `Picked up as ${code}. ${state.projects[taken.projectId]?.prs ? 'It ends as a pull request that closes this issue.' : 'It ends merged into main by Botyard.'} ${line.key === 'start' ? '' : `Now: ${line.text}`}`.trim()
    const told = await gh(['issue', 'comment', number, '--repo', repo, '--body', say(code, text)])
    if (!told.ok) { did.skipped.push({ projectId: taken.projectId, why: `${key}: the comment failed: ${told.err.slice(0, 200)}` }); continue }
    state.taken[key] = { ...taken, said: line.key }
    writeIssueState(state, file)
    did.told.push({ key, said: line.text })
  }
  return did
}

/** What the project page shows: the switches, the repo they act on, and the issues taken. */
export async function issuesView(projectId, { file = issuesFile(), folder = '', git = run } = {}) {
  const state = readIssueState(file)
  const taken = Object.entries(state.taken).filter(([, t]) => t.projectId === projectId).map(([key, t]) => ({ issue: key, job: t.jobCode, refused: t.refused || '', said: t.said }))
  return { ...switchesOf(projectId, state), repo: await repoOfFolder(folder, git), taken }
}

/** A project's GitHub switches with its repo, read through the engine's record of its folder. */
export async function projectIssues(projectId, options, file = issuesFile()) {
  if (!/^[\w-]{1,80}$/.test(String(projectId || ''))) throw Object.assign(new Error('Say which project'), { status: 400 })
  const project = await call(`/projects/${encodeURIComponent(projectId)}`, options)
  return issuesView(projectId, { file, folder: (project?.primaryWorkspace || project?.workspaces?.[0])?.cwd || '' })
}

/** Switch a project's issues or pull requests on or off, then the view as it is after. */
export async function switchIssues(projectId, body = {}, options, file = issuesFile()) {
  setSwitches(projectId, { ...(typeof body.issues === 'boolean' ? { issues: body.issues } : {}), ...(typeof body.prs === 'boolean' ? { prs: body.prs } : {}), ...(body.label !== undefined ? { label: String(body.label) } : {}) }, file)
  return projectIssues(projectId, options, file)
}
