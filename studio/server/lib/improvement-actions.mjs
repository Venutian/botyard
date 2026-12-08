/**
 * The owner's buttons on the Improvements page: Accept, Reject, Ask me, and Send to the lead (the crew's
 * lead bot, by its own name on the page).
 *
 * The findings are one plain file, improvements.json in the crew folder, which a crew's own audit script
 * may write too. The server changes it directly with the same fields (status, decidedBy, decidedAt,
 * reason, job), so a yard needs no script of its own to use the page. A finding names its project in
 * `project`; one that names none makes a job with no project. `workspace` names which of the project's folders
 * the job is cut from, when not its first one.
 * Every owner decision is written whole to a temp file and renamed over the original, so a reader
 * never sees half a file, and the one it replaces is pushed onto the finding's `history` so no
 * decision is lost. An owner decision always wins: a second click just changes the status again.
 * A rejection also goes into improvements-rejected.json, which the scout reads to not file it again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { EngineError, addJob, call, companyId, crewOf } from './engine.mjs'
import { crewFolder } from './models.mjs'

export const ACTIONS = ['accept', 'reject', 'ask', 'send']
const STATUS_OF = { accept: 'accepted', reject: 'rejected', ask: 'ask', send: 'accepted' }
const URL = /https?:\/\/[^\s)\]>"']+|github\.com\/[\w.-]+\/[\w.-]+/g
const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim()
const line = (t) => String(t ?? '').replace(/\s+/g, ' ').trim()

function readFile(file, empty) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return empty }
}
function writeFile(file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`)
  fs.renameSync(tmp, file)
}

/** What was said about a finding before this change: kept so the page can tell the whole story. */
function pastOf(item) {
  const history = Array.isArray(item.history) ? [...item.history] : []
  if (item.decidedBy && item.decidedAt && ['accepted', 'rejected', 'ask'].includes(item.status) && !history.some((h) => h.at === item.decidedAt && h.by === item.decidedBy)) {
    history.push({ by: item.decidedBy, status: item.status, at: item.decidedAt, reason: line(item.reason) })
  }
  return history
}

function remember(folder, item) {
  const file = path.join(folder, 'improvements-rejected.json')
  const mem = readFile(file, {})
  const titles = Array.isArray(mem.titles) ? mem.titles : []
  const urls = Array.isArray(mem.urls) ? mem.urls : []
  const t = norm(item.title)
  if (t && !titles.includes(t)) titles.push(t)
  if (!String(item.title || '').startsWith('[')) {
    for (const u of new Set(`${item.title} ${item.path} ${item.evidence} ${item.fix}`.match(URL) || [])) if (!urls.includes(u)) urls.push(u)
  }
  writeFile(file, { ...mem, titles, urls })
}

/**
 * The first step of every job made from a finding. A finding is a snapshot: by the time a bot picks the
 * job up, the code may have moved, another job may have fixed it, or the fix may cost more than it saves.
 * So the job starts by checking the finding against today's main and closes itself when it no longer holds.
 */
export function recheckFirst(item = {}) {
  const added = Number(item.added) > 0 ? new Date(Number(item.added) * 1000).toISOString().slice(0, 10) : ''
  return [
    `RECHECK FIRST. This finding was written${added ? ` on ${added}` : ' earlier'}; the code may have moved since.`,
    'Before changing anything, check on today\'s main that it still holds: the paths exist, the numbers are still about right, and the problem is still there.',
    'If it is already fixed, no longer true, the same as another open job, or not worth its risk (a small cleanup that could break something that works), change nothing: report in one line what you found, with the evidence, and close the job as not needed.',
    'If it still holds, make the smallest change that fixes it: no rewrites, nothing removed that something still uses, and run the tests of the code you touched before you report.',
  ].join(' ')
}

/** The engine's project, found by name. */
async function projectNamed(name, options) {
  const projects = await call(`/companies/${await companyId(options)}/projects`, options)
  const wanted = norm(name)
  return projects.find((p) => norm(p.name) === wanted) || null
}
/** The crew's lead: the bot whose role is to lead it, else the one that answers to nobody. */
export async function leadOf(options) {
  const bots = (await crewOf(await companyId(options), options)).filter((b) => b.status !== 'terminated')
  return bots.find((b) => b.role === 'ceo') || bots.find((b) => !b.reportsTo) || null
}

/** The backlog job a finding becomes, the same for the owner's Accept, Send and the automatic path for small fixes. */
async function makeJob(item, action, engine, add) {
  const projectName = line(item.project)
  const project = projectName ? await projectNamed(projectName, engine) : null
  const plan = `${recheckFirst(item)}\n\nFinding ${item.id}: ${item.title}\n\nWhere: ${item.path || 'not named'}\nEvidence: ${item.evidence || 'none given'}\nSmallest fix: ${item.fix || 'none given'}`
  const lead = action === 'send' ? await leadOf(engine) : null
  if (action === 'send' && !lead) throw new EngineError(409, 'This yard has no lead bot to send it to')
  const made = await add({
    title: `Improve: ${line(item.title).slice(0, 150)}`,
    description: action === 'send' ? `${plan}\n\nPlan this and start it.` : `${plan}\n\nBrief outline: ${item.fix || item.title}`,
    ...(project ? { projectId: project.id } : {}),
    ...(project && line(item.workspace) ? { workspace: line(item.workspace) } : {}),
    ...(lead ? { botId: lead.id } : {}),
    priority: 'medium',
  }, engine)
  return { ref: made.ref, lead }
}

/**
 * A small fix is a finding about one named place in a repo: "[project] ..." (or "Improve: [project] ...") with a
 * path. It is decided and built on arrival and never waits for the owner (8 Dec 2026). A finding about a tool,
 * protocol, model or practice from outside has no repo tag and stays on the page for the owner.
 */
export const isSmallFix = (item = {}) => /^\s*(improve:\s*)?\[[^\]]+\]/i.test(String(item.title || '')) && Boolean(line(item.path))

export const SMALL_FIX_REASON = 'Small fix with a named place in the repo: decided and built on arrival, no owner step.'

/**
 * Runs every small fix still New or Ask me through the owner's Accept path once: a job is made, the finding
 * becomes accepted by the lead ('tony') with a one-line reason. A finding the owner decided is left alone.
 * Returns the ids it accepted. A job that cannot be made (the engine is down) leaves the finding as it was.
 */
export async function acceptSmallFixes({ folder = crewFolder(), now = Math.floor(Date.now() / 1000), engine, add = addJob } = {}) {
  const file = path.join(folder, 'improvements.json')
  const first = readFile(file, null)
  if (!Array.isArray(first)) return []
  const todo = first.filter((i) => i && ['new', 'ask'].includes(i.status) && i.decidedBy !== 'owner' && !i.job && isSmallFix(i)).map((i) => i.id)
  const done = []
  for (const id of todo) {
    try {
      const items = readFile(file, null)
      const item = Array.isArray(items) ? items.find((i) => i && i.id === id) : null
      if (!item || !['new', 'ask'].includes(item.status) || item.decidedBy === 'owner' || item.job) continue
      const made = await makeJob(item, 'accept', engine, add)
      item.history = pastOf(item)
      item.job = made.ref
      item.status = 'accepted'
      item.decidedBy = 'tony'
      item.decidedAt = now
      item.reason = SMALL_FIX_REASON
      writeFile(file, items)
      done.push(id)
    } catch { /* the engine is not there yet: the next read tries again */ }
  }
  return done
}

/**
 * Applies one owner decision. `engine` is the engine's options (a fake fetcher in tests); `now` is seconds.
 * Returns the finding as it now stands, plus the job made (`jobRef`), when one was.
 */
export async function decideImprovement(id, { action, reason = '' } = {}, { folder = crewFolder(), now = Math.floor(Date.now() / 1000), engine, add = addJob } = {}) {
  if (!ACTIONS.includes(action)) throw new EngineError(400, 'Choose accept, reject, ask or send')
  const why = line(reason).slice(0, 400)
  if (action === 'reject' && !why) throw new EngineError(400, 'Say in one line why you reject it')
  const file = path.join(folder, 'improvements.json')
  const items = readFile(file, null)
  const item = Array.isArray(items) ? items.find((i) => i && i.id === id) : null
  if (!item) throw new EngineError(404, 'No such finding')

  let jobRef = ''
  let lead = null
  if (action === 'accept' || action === 'send') {
    const made = await makeJob(item, action, engine, add)
    lead = made.lead
    jobRef = made.ref
    item.job = made.ref
  }
  const history = pastOf(item)
  if (action === 'reject') remember(folder, item)
  item.history = history
  item.status = STATUS_OF[action]
  item.decidedBy = 'owner'
  item.decidedAt = now
  item.reason = why || (action === 'send' ? `Sent to ${lead.name}.` : '')
  writeFile(file, items)
  return { ok: true, item: { id: item.id, status: item.status, decidedBy: item.decidedBy, decidedAt: item.decidedAt, reason: item.reason, job: item.job || '' }, jobRef }
}
