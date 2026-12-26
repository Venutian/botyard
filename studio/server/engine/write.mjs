/**
 * What the engine changes: jobs, comments, cards, documents, bots' pause, and the wake queue.
 *
 * Each function takes the store and the body of its path, and gives back the object the path
 * answers with, in the shape the crew's scripts and the bots' own calls read. `actor` says who is
 * asking: the owner or a script (`{ user: 'local-board' }`), or a bot in a run (`{ agent, run }`).
 */
import { randomUUID } from 'node:crypto'
import { ownerOnly } from './caller.mjs'
import { DECISION_KINDS, askText, isCardKind, kindId, ownerOf } from './card-kind.mjs'
import { answerByRule, ruleFromAnswer, ruleView, saveRule } from './card-rules.mjs'
import { guardCare, guardJob, guardMix } from './guard.mjs'
import { rootOfJob, workspaceOfJob } from './projects.mjs'

export class Refused extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const STATUSES = new Set(['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'])
const PRIORITIES = new Set(['critical', 'high', 'medium', 'low'])
const CARD_KINDS = new Set(['ask_user_questions', 'request_confirmation', 'request_secret'])
/** A key a card asks for is saved as `keys/<name>.key` in the home folder: a plain name, so it can never be a path. */
export const SECRET_NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const SAY_SECRET = 'A key card names the key, in lower case with dashes, and says what it is for: '
  + '{"kind": "request_secret", "title": "Paste the Lighthouse deploy key", "payload": {"name": "lighthouse-deploy", "prompt": "Where to find it and what it may do", "cost": "...", "risk": "...", "undo": "..."}}. '
  + 'The owner pastes it on the card; it is saved to keys/<name>.key, readable by them alone, and never passes through the job, a chat or a run.'
/** The longest a snooze lasts: a card is never set aside past next week. */
export const MOST_SNOOZE_MS = 8 * 24 * 3600 * 1000
/** After a snooze ends, a card's default answer waits at least this long, so the owner sees it back before it applies. */
export const AFTER_SNOOZE_MS = 4 * 3600 * 1000
const MOST_STEPS = 12

/**
 * What a card says the owner is agreeing to, in four parts every page shows the same way: `what` (the steps, in
 * order), `cost`, `risk` and `undo`. Taken from `body.facts`, `payload.facts`, or the four keys written straight into
 * the payload; each part is optional, and {} when none is said. Nothing here judges the words.
 */
export function factsOf(body = {}, payload = {}) {
  const given = [body.facts, payload.facts, payload].find((f) => f && typeof f === 'object' && ['what', 'cost', 'risk', 'undo'].some((k) => f[k] != null)) || {}
  const steps = (Array.isArray(given.what) ? given.what : typeof given.what === 'string' ? given.what.split(/\n+/) : [])
    .map((line) => text(typeof line === 'string' ? line : '', 300).replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim()).filter(Boolean).slice(0, MOST_STEPS)
  const one = (value) => text(typeof value === 'string' ? value : '', 600).trim()
  const out = {}
  if (steps.length) out.what = steps
  for (const key of ['cost', 'risk', 'undo']) if (one(given[key])) out[key] = one(given[key])
  return out
}
const MOST_QUESTIONS = 10
const MOST_OPTIONS = 12
const SAY_QUESTIONS = 'A question card needs its questions, each with a prompt and at least one option to choose: '
  + '{"payload": {"questions": [{"id": "choice", "prompt": "Which way?", "selectionMode": "single", "options": [{"id": "a", "label": "This way (recommended)", "description": "What it costs."}, {"id": "b", "label": "That way"}]}]}}. '
  + 'To ask something with no choices, write it as a comment on the job instead.'

/**
 * A question card's questions in the one shape the owner's pages and the answers read: `payload.questions`,
 * each `{ id, prompt, selectionMode: 'single' | 'multi', required, options: [{ id, label, description }] }`.
 * It reads the shapes bots have sent too: the questions under `payload.questionSet`, and `answerMode`
 * ('single_select', 'multi_select') for `selectionMode`. Null when there is no question that can be answered.
 */
export function questionsOf(payload) {
  const given = Array.isArray(payload?.questions) ? payload.questions : Array.isArray(payload?.questionSet?.questions) ? payload.questionSet.questions : []
  const out = []
  for (const [n, q] of given.slice(0, MOST_QUESTIONS).entries()) {
    if (!q || typeof q !== 'object') return null
    const prompt = text(q.prompt ?? q.question ?? q.text, 2000).trim()
    const options = (Array.isArray(q.options) ? q.options : []).slice(0, MOST_OPTIONS).map((o, i) => (typeof o === 'string' ? { label: o } : o || {}))
      .map((o, i) => ({ ...o, id: text(String(o.id ?? ''), 80).trim() || `option-${i + 1}`, label: text(o.label ?? o.title ?? '', 300).trim(), description: text(o.description ?? o.hint ?? '', 1000).trim() || null }))
      .filter((o) => o.label || o.freeText)
    if (!prompt || !options.some((o) => !o.freeText)) return null
    const mode = String(q.selectionMode ?? q.answerMode ?? '').toLowerCase()
    out.push({ ...q, id: text(String(q.id ?? ''), 80).trim() || `question-${n + 1}`, prompt, selectionMode: mode.startsWith('multi') ? 'multi' : 'single', required: q.required !== false, options })
  }
  return out.length ? out : null
}

/** A stored question card as the pages read it: an older shape is given in the one shape, nothing is rewritten. */
export function cardAsRead(card) {
  if (card?.kind !== 'ask_user_questions' || Array.isArray(card.payload?.questions)) return card
  const questions = questionsOf(card.payload)
  if (!questions) return card
  const { questionSet, ...rest } = card.payload
  return { ...card, payload: { ...rest, questions } }
}
const MAX_TEXT = 200_000
const iso = (now) => new Date(now).toISOString()
const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, max) : '')

const jobOf = (store, id) => store.object('SELECT raw FROM jobs WHERE id = ? OR identifier = ?', id, id)
const agentOf = (store, id) => store.object('SELECT raw FROM agents WHERE id = ?', id)
const companyOf = (store) => store.object('SELECT raw FROM company LIMIT 1')
/** Whether a job can be given to this bot: it exists and was not removed. */
const canHave = (store, id) => { const bot = agentOf(store, id); return Boolean(bot) && bot.status !== 'terminated' }

/** The job, or the refusal when there is none. */
function jobOr404(store, id) {
  const job = jobOf(store, id)
  if (!job) throw new Refused(404, 'Issue not found')
  return job
}

export function note(store, action, entity, actor, details, now) {
  store.put('activity', {
    id: randomUUID(), action, entityType: entity.type, entityId: entity.id,
    actorType: actor?.agent ? 'agent' : 'user', actorId: actor?.agent || actor?.user || 'local-board',
    agentId: actor?.agent || null, runId: actor?.run || null, details: details || {}, createdAt: iso(now),
  })
}

// ── the wake queue ──────────────────────────────────────────────────────────────────

/**
 * Ask for a bot to be run on a job. A second ask for the same bot and job while the first still
 * waits is folded into it, so ten comments wake a bot once.
 */
export function wake(store, agentId, { issueId = null, source = 'on_demand', reason = 'on_demand', forceFreshSession = false, payload = {} } = {}, { now = Date.now(), actor } = {}) {
  const agent = agentOf(store, agentId)
  if (!agent) throw new Refused(404, 'Agent not found')
  if (agent.status === 'terminated') throw new Refused(409, 'This bot was removed')
  const waiting = store.objects("SELECT raw FROM wakes WHERE agent_id = ? AND status = 'queued'", agentId).find((w) => (w.payload?.issueId || null) === issueId)
  if (waiting) {
    const merged = { ...waiting, coalescedCount: (waiting.coalescedCount || 0) + 1, payload: { ...waiting.payload, forceFreshSession: waiting.payload?.forceFreshSession || forceFreshSession }, updatedAt: iso(now) }
    store.put('wakes', merged)
    return merged
  }
  const request = {
    id: randomUUID(), companyId: agent.companyId, agentId, source, reason, status: 'queued', coalescedCount: 0,
    payload: { ...payload, issueId, forceFreshSession: Boolean(forceFreshSession) },
    requestedByActorType: actor?.agent ? 'agent' : 'user', requestedByActorId: actor?.agent || actor?.user || 'local-board',
    runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
  }
  store.put('wakes', request)
  return request
}

// ── jobs ────────────────────────────────────────────────────────────────────────────

/** The next job code: the studio's letters and the next number, stepping over any code already taken. */
function nextCode(store, company) {
  const letters = company.issuePrefix || 'STU'
  let n = (Number(company.issueCounter) || 0) + 1
  while (store.row('SELECT id FROM jobs WHERE identifier = ?', `${letters}-${n}`)) n += 1
  store.put('company', { ...company, issueCounter: n })
  return { issueNumber: n, identifier: `${letters}-${n}` }
}

export function createJob(store, companyId, body = {}, { now = Date.now(), actor } = {}) {
  const company = companyOf(store)
  if (!company || company.id !== companyId) throw new Refused(404, 'Company not found')
  const title = text(body.title, 500).trim()
  if (!title) throw new Refused(400, 'A job needs a title')
  if (body.projectId && !store.row('SELECT id FROM projects WHERE id = ?', body.projectId)) throw new Refused(400, 'That project is not in this studio')
  if (body.projectId && store.row('SELECT archived_at FROM projects WHERE id = ?', body.projectId).archived_at) throw new Refused(400, 'That project was put away. Bring it back first')
  if (body.assigneeAgentId && !canHave(store, body.assigneeAgentId)) throw new Refused(400, 'That bot is not in this studio')
  if (body.parentId && !jobOf(store, body.parentId)) throw new Refused(400, 'The parent job does not exist')
  const status = STATUSES.has(body.status) ? body.status : 'todo'
  // The commit or branch the job's own branch is cut from, when it is not the project's main line.
  const asked = body.baseRef ?? body.executionWorkspaceSettings?.workspaceStrategy?.baseRef ?? null
  if (asked !== null && (typeof asked !== 'string' || !/^[\w][\w./-]{0,199}$/.test(asked))) throw new Refused(400, 'The commit or branch to start from is written as git names it')
  const startFrom = asked || null
  // Which of the project's folders the job is cut from: the one it names, its parent's, else the primary one.
  const projectWorkspaceId = workspaceOfJob(store, body.projectId || null, body, body.parentId ? jobOf(store, body.parentId) : null)
  guardCare(store, body, actor)
  guardJob(store, companyId, body, actor, now)
  guardMix(store, body, actor, now)
  const job = store.tx(() => {
    const code = nextCode(store, company)
    const made = {
      id: randomUUID(), companyId, projectId: body.projectId || null, parentId: body.parentId ? jobOf(store, body.parentId).id : null,
      title, description: text(body.description), status, priority: PRIORITIES.has(body.priority) ? body.priority : 'medium',
      assigneeAgentId: body.assigneeAgentId || null, assigneeUserId: null,
      createdByAgentId: actor?.agent || null, createdByUserId: actor?.agent ? null : actor?.user || 'local-board',
      ...code, originKind: actor?.agent ? 'agent' : 'manual', originRunId: actor?.run || null,
      assigneeAdapterOverrides: body.assigneeAdapterOverrides || null, executionWorkspaceId: null, startFrom, projectWorkspaceId,
      conversationAgentId: null, conversationUserId: null, conversationState: null, hiddenAt: null,
      blockedBy: [], blocks: [], labels: [], labelIds: [],
      startedAt: null, completedAt: status === 'done' ? iso(now) : null, cancelledAt: status === 'cancelled' ? iso(now) : null,
      createdAt: iso(now), updatedAt: iso(now),
    }
    store.put('jobs', made)
    note(store, 'issue.created', { type: 'issue', id: made.id }, actor, { identifier: made.identifier }, now)
    return made
  })
  // Giving a job to a bot is what starts it.
  if (job.assigneeAgentId && ['todo', 'in_progress'].includes(job.status)) wake(store, job.assigneeAgentId, { issueId: job.id, source: 'assignment', reason: 'issue_assigned' }, { now, actor })
  return job
}

/** Status, title, text, priority, project, who has it, what it waits on, a model for this job; a comment may ride along. */
export function patchJob(store, id, body = {}, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, id)
  const next = { ...job }
  if (body.title !== undefined) { const title = text(body.title, 500).trim(); if (!title) throw new Refused(400, 'A job needs a title'); next.title = title }
  if (body.description !== undefined) next.description = text(body.description)
  if (body.priority !== undefined) { if (!PRIORITIES.has(body.priority)) throw new Refused(400, 'Unknown priority'); next.priority = body.priority }
  if (body.projectId !== undefined) { if (body.projectId && !store.row('SELECT id FROM projects WHERE id = ?', body.projectId)) throw new Refused(400, 'That project is not in this studio'); next.projectId = body.projectId || null }
  // A job moved to another project leaves its old worktree behind: its execution workspace is
  // cleared, so the next run cuts a fresh worktree in the new project's repo, from the job's
  // startFrom. Not while a run is going on it.
  // A job may name another of its project's folders (or its new project's); moving it without one puts it on the primary.
  if (body.projectId !== undefined || body.projectWorkspaceId !== undefined || body.workspace !== undefined) {
    const named = body.projectWorkspaceId !== undefined || body.workspace !== undefined
    next.projectWorkspaceId = named || next.projectId !== job.projectId ? workspaceOfJob(store, next.projectId, named ? body : {}) : job.projectWorkspaceId || null
  }
  // A job whose folder changes (a move to another project, or to another of its folders) leaves its old worktree
  // behind; one that lands on the same folder (two projects merged) keeps it. Not while a run is going on it.
  if (rootOfJob(store, next) !== rootOfJob(store, job)) {
    const active = store.objects("SELECT raw FROM runs WHERE job_id = ? AND status IN ('running', 'queued')", job.id)
    if (!active.length) next.executionWorkspaceId = null
  }
  if (body.assigneeAdapterOverrides !== undefined) next.assigneeAdapterOverrides = body.assigneeAdapterOverrides || null
  if (body.blockedByIssueIds !== undefined) {
    const ids = Array.isArray(body.blockedByIssueIds) ? body.blockedByIssueIds.map(String) : []
    if (ids.includes(job.id)) throw new Refused(400, 'A job cannot wait on itself')
    next.blockedBy = ids.map((other) => jobOf(store, other)).filter(Boolean).map((j) => ({ id: j.id, identifier: j.identifier, title: j.title, status: j.status }))
  }
  const given = body.assigneeAgentId !== undefined && body.assigneeAgentId !== job.assigneeAgentId
  if (given) { if (body.assigneeAgentId && !canHave(store, body.assigneeAgentId)) throw new Refused(400, 'That bot is not in this studio'); next.assigneeAgentId = body.assigneeAgentId || null }
  // A chat with a bot is never closed: a bot that ends its run by closing its job would leave the owner
  // writing to a bot that is never woken again. A chat asked to close stays in progress.
  if (job.conversationAgentId && ['done', 'cancelled'].includes(body.status)) body = { ...body, status: 'in_progress' }
  // A run on a job that was cancelled while it went on may not open it again (a free build the lead
  // cancelled as replaced by plan steps was closed by its still-going run, sent back by the proof gate, and run four more
  // times into a second version that clashed with the plan's). A person, or a bot in a run on another job, still may.
  if (job.status === 'cancelled' && body.status !== undefined && body.status !== 'cancelled' && actor?.run) {
    const run = store.object('SELECT raw FROM runs WHERE id = ?', actor.run)
    if (run?.issueId === job.id && Date.parse(run.startedAt || '') <= Date.parse(job.cancelledAt || '')) {
      throw new Refused(409, `${job.identifier || 'This job'} was cancelled at ${job.cancelledAt} while this run went on, so its work is not wanted: end the run without changing its status. A person or another bot can open it again.`)
    }
  }
  if (body.status !== undefined && body.status !== job.status) {
    if (!STATUSES.has(body.status)) throw new Refused(400, 'Unknown status')
    next.status = body.status
    if (body.status === 'in_progress' && !next.startedAt) next.startedAt = iso(now)
    next.completedAt = body.status === 'done' ? iso(now) : null
    next.cancelledAt = body.status === 'cancelled' ? iso(now) : null
  }
  next.updatedAt = iso(now)
  store.tx(() => {
    store.put('jobs', next)
    note(store, 'issue.updated', { type: 'issue', id: job.id }, actor, { status: next.status !== job.status ? next.status : undefined }, now)
  })
  if (typeof body.comment === 'string' && body.comment.trim()) addComment(store, job.id, { body: body.comment }, { now, actor, quiet: true })
  // A job handed to another bot, or reopened, starts for whoever has it now.
  const reopened = ['todo'].includes(next.status) && ['done', 'cancelled', 'blocked', 'backlog'].includes(job.status)
  if (next.assigneeAgentId && (given || reopened) && ['todo', 'in_progress'].includes(next.status)) wake(store, next.assigneeAgentId, { issueId: job.id, source: 'assignment', reason: 'issue_assigned' }, { now, actor })
  // A job that was waiting on this one may go on. A cancelled job will never be done, so whoever waited on it goes on
  // too, told that it was cancelled: left as it was, the waiting job waited for ever (a landing could wait
  // on a job a ruling had closed as already in main).
  const closed = (status) => status === 'done' || status === 'cancelled'
  if (closed(next.status) && !closed(job.status)) {
    for (const waiting of store.objects(OPEN_JOBS)) {
      if (!(waiting.blockedBy || []).some((b) => b.id === job.id)) continue
      const left = waiting.blockedBy.filter((b) => b.id !== job.id).map((b) => ({ ...b, status: statusOf(store, b.id) ?? b.status }))
      store.put('jobs', { ...waiting, blockedBy: left, status: waiting.status === 'blocked' && !left.length ? 'todo' : waiting.status, updatedAt: iso(now) })
      if (next.status === 'cancelled') addComment(store, waiting.id, { body: `${job.identifier} (${job.title}), which this job waited on, was cancelled: it will not be finished. Go on without it, or say what this job needs instead.` }, { now, actor: { user: 'engine:jobs' }, quiet: true })
      if (!left.length && waiting.assigneeAgentId && WOKEN.has(waiting.status)) wake(store, waiting.assigneeAgentId, { issueId: waiting.id, source: 'automation', reason: 'issue_assigned' }, { now, actor })
    }
  }
  return next
}

// ── comments ────────────────────────────────────────────────────────────────────────

// Every open job lets go of a closed blocker, so no list shows it waiting on finished work. Only these are woken: a job
// put aside (backlog, in review) keeps its status, and whoever starts it does so in their own time.
const OPEN_JOBS = "SELECT raw FROM jobs WHERE status IN ('backlog', 'todo', 'in_progress', 'in_review', 'blocked')"
const WOKEN = new Set(['blocked', 'todo', 'in_progress'])
const statusOf = (store, id) => store.object('SELECT raw FROM jobs WHERE id = ?', id)?.status

/**
 * Jobs that wait on a job already closed go on. patchJob releases them when the blocker closes; this finds the ones
 * that were missed (a blocker closed by another path, or before the engine released on cancel). At most every
 * `every` ms. Returns the codes of the jobs released.
 */
export function blockerSweeper({ every = 5 * 60_000 } = {}) {
  let last = 0
  return (store, { now = Date.now() } = {}) => {
    if (now - last < every) return []
    last = now
    const out = []
    for (const waiting of store.objects(OPEN_JOBS)) {
      const list = waiting.blockedBy || []
      if (!list.length) continue
      const state = (b) => statusOf(store, b.id)
      const gone = list.filter((b) => ['done', 'cancelled', undefined].includes(state(b)))
      if (!gone.length) continue
      const left = list.filter((b) => !gone.includes(b)).map((b) => ({ ...b, status: state(b) }))
      store.put('jobs', { ...waiting, blockedBy: left, status: waiting.status === 'blocked' && !left.length ? 'todo' : waiting.status, updatedAt: iso(now) })
      addComment(store, waiting.id, { body: `No longer waits on ${gone.map((b) => b.identifier || b.id).join(', ')}: ${gone.length === 1 ? 'that job is' : 'those jobs are'} closed.${left.length ? '' : ' Go on.'}` }, { now, actor: { user: 'engine:jobs' }, quiet: true })
      if (!left.length && waiting.assigneeAgentId && WOKEN.has(waiting.status)) wake(store, waiting.assigneeAgentId, { issueId: waiting.id, source: 'automation', reason: 'issue_assigned' }, { now, actor: { user: 'engine:jobs' } })
      out.push(waiting.identifier)
    }
    return out
  }
}

/** Most files one comment may carry. */
export const MOST_FILES_PER_COMMENT = 6

/**
 * The files a comment names to carry: each one already uploaded to this same job and not yet tied to
 * other words. Anything else is refused, so a comment cannot take another job's file.
 */
function filesFor(store, job, ids) {
  if (ids === undefined || ids === null) return []
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new Refused(400, 'attachmentIds is a list of file ids')
  const wanted = [...new Set(ids)]
  if (wanted.length > MOST_FILES_PER_COMMENT) throw new Refused(400, `A message carries at most ${MOST_FILES_PER_COMMENT} files`)
  return wanted.map((id) => {
    const raw = store.object('SELECT raw FROM attachments WHERE id = ? AND job_id = ?', id, job.id)
    const position = store.row('SELECT position FROM attachments WHERE id = ?', id)?.position ?? 0
    if (!raw) throw new Refused(400, 'That file is not on this job. Upload it to the job first')
    if (raw.issueCommentId) throw new Refused(409, 'That file already belongs to another message')
    return { raw, position }
  })
}

export function addComment(store, jobId, body = {}, { now = Date.now(), actor, quiet = false, origin = 'comment' } = {}) {
  const job = jobOr404(store, jobId)
  const said = text(body.body).trim()
  if (body.clientRequestId) {
    const before = store.objects('SELECT raw FROM comments WHERE job_id = ?', job.id).find((c) => c.clientRequestId === body.clientRequestId)
    if (before) return before
  }
  const files = filesFor(store, job, body.attachmentIds)
  if (!said && !files.length) throw new Refused(400, 'Write something first')
  const position = store.row('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM comments WHERE job_id = ?', job.id).n
  const comment = {
    id: randomUUID(), companyId: job.companyId, issueId: job.id, body: said,
    authorAgentId: actor?.agent || null, authorUserId: actor?.agent ? null : actor?.user || 'local-board', authorType: actor?.agent ? 'agent' : 'user',
    createdByRunId: actor?.run || null, clientRequestId: body.clientRequestId || null, origin, metadata: {}, deletedAt: null,
    createdAt: iso(now), updatedAt: iso(now),
  }
  // A chat closed before chats could not be closed is opened again by the next word in it.
  const chat = Boolean(job.conversationAgentId)
  const reopen = chat && ['done', 'cancelled'].includes(job.status)
  store.tx(() => {
    store.put('comments', comment, { position })
    // Each file is tied to the words it came with, so the bot is shown it beside them.
    for (const file of files) store.put('attachments', { ...file.raw, issueCommentId: comment.id, updatedAt: iso(now) }, { position: file.position })
    store.put('jobs', { ...job, ...(reopen ? { status: 'in_progress', completedAt: null, cancelledAt: null } : {}), updatedAt: iso(now), lastActivityAt: iso(now) })
  })
  // Words from anyone but the bot that has the job wake that bot, unless the job is closed. A chat is never closed.
  const closed = !chat && ['done', 'cancelled'].includes(job.status)
  if (!quiet && job.assigneeAgentId && job.assigneeAgentId !== actor?.agent && !closed) wake(store, job.assigneeAgentId, { issueId: job.id, source: 'automation', reason: 'issue_commented', payload: { commentId: comment.id } }, { now, actor })
  return comment
}

// ── cards ───────────────────────────────────────────────────────────────────────────

export function createCard(store, jobId, body = {}, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, jobId)
  if (!CARD_KINDS.has(body.kind)) throw new Refused(400, 'A card is ask_user_questions or request_confirmation')
  const sent = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {}
  let payload = sent
  // What the card is about, said by whoever opens it (card-kind.mjs). A kind that is not on the list is refused,
  // so a slip of the pen is seen by the bot that made it and not read as "other".
  const stated = kindId(body.decisionKind ?? sent.decisionKind)
  if (stated && !isCardKind(stated)) throw new Refused(400, `A card's kind is one of: ${DECISION_KINDS.map(([id]) => id).join(', ')}`)
  if (body.kind === 'request_secret') {
    const name = typeof sent.name === 'string' ? sent.name.trim() : ''
    if (!SECRET_NAME.test(name)) throw new Refused(400, SAY_SECRET)
    payload = { name, prompt: text(sent.prompt, 2000).trim(), url: /^https:\/\/[^\s]{1,500}$/.test(String(sent.url || '')) ? sent.url : '' }
  }
  if (body.kind === 'ask_user_questions') {
    // The owner answers what is on the card: a card with nothing to choose from is refused before it reaches them.
    const questions = questionsOf(sent)
    if (!questions) throw new Refused(400, SAY_QUESTIONS)
    const { questionSet, ...rest } = sent
    payload = { version: 1, ...rest, questions }
  }
  // The four parts are kept in one place, in one shape, whatever shape the bot sent them in.
  const facts = factsOf(body, sent)
  const { facts: _f, what: _w, cost: _c, risk: _r, undo: _u, ...plain } = payload
  payload = Object.keys(facts).length ? { ...plain, facts } : plain
  if (body.idempotencyKey) {
    const before = store.objects('SELECT raw FROM cards WHERE job_id = ?', job.id).find((c) => c.idempotencyKey === body.idempotencyKey)
    if (before) return before
  }
  // A key is one key, whichever job asks for it: while a card for the same key name waits on any job, a second job's
  // ask is that card, counted, and the second job is woken too when the owner answers it (four cards for one payment
  // key reached an owner on the same day).
  if (body.kind === 'request_secret') {
    const waiting = store.objects("SELECT raw FROM cards WHERE status = 'pending' AND kind = 'request_secret'")
      .find((c) => c.companyId === job.companyId && c.issueId !== job.id && c.payload?.name === payload.name)
    if (waiting) {
      const alsoFor = [...new Set([...(waiting.alsoFor || []), job.id])]
      const again = { ...waiting, alsoFor, asked: (waiting.asked || 1) + 1, lastAskedAt: iso(now), updatedAt: iso(now) }
      store.put('cards', again, { position: store.row('SELECT position FROM cards WHERE id = ?', waiting.id).position })
      return again
    }
  }
  // The same question asked again on a job while it still waits is the card already there, counted, not a second one.
  const asking = askText({ kind: body.kind, title: text(body.title, 500), summary: text(body.summary, 4000), payload })
  const open = asking ? store.objects("SELECT raw FROM cards WHERE job_id = ? AND status = 'pending'", job.id).find((c) => c.kind === body.kind && askText(c) === asking) : null
  if (open) {
    const again = { ...open, asked: (open.asked || 1) + 1, lastAskedAt: iso(now), updatedAt: iso(now) }
    store.put('cards', again, { position: store.row('SELECT position FROM cards WHERE id = ?', open.id).position })
    return again
  }
  const position = store.row('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM cards WHERE job_id = ?', job.id).n
  const card = {
    id: randomUUID(), companyId: job.companyId, issueId: job.id, kind: body.kind, status: 'pending',
    continuationPolicy: body.continuationPolicy || 'wake_assignee', requestedResolverPolicy: body.resolverPolicy || 'human_only', resolverPolicy: body.resolverPolicy || 'human_only',
    idempotencyKey: body.idempotencyKey || null, title: text(body.title, 500) || null, summary: text(body.summary, 4000) || null,
    createdByAgentId: actor?.agent || null, createdByUserId: actor?.agent ? null : actor?.user || 'local-board', sourceRunId: actor?.run || null,
    addresseeUserId: 'local-board', payload, result: null,
    resolvedByUserId: null, resolvedByAgentId: null, resolvedAt: null, createdAt: iso(now), updatedAt: iso(now),
    asked: 1, ...(stated ? { decisionKind: stated } : {}), ...(body.ownerKind === 'must' ? { ownerKind: 'must', mustWhy: text(body.mustWhy, 200) } : {}),
  }
  // Must or default, what it is about, the default answer and when that applies: card-kind.mjs.
  card.owner = ownerOf(card, now)
  store.put('cards', card, { position })
  note(store, 'issue.interaction_created', { type: 'issue', id: job.id }, actor, { kind: card.kind }, now)
  // A standing rule of the owner's that matches answers it at once (card-rules.mjs).
  return answerByRule(store, card, job, { now }) || card
}

const SETTLED = { accept: 'accepted', reject: 'rejected', respond: 'answered', stored: 'answered', withdraw: 'cancelled', cancel: 'cancelled' }

/**
 * The owner answers a card, or the bot that asked takes it back. An answer wakes the bot that has the job.
 * With `always` (`{ bot: 'this' | 'any', project: 'this' | 'any' }`, or true for this bot in this project) the
 * answer is also saved as a standing rule for the card's kind, and the answer comes back with `madeRule`.
 */
export function settleCard(store, jobId, cardId, verb, body = {}, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, jobId)
  const card = store.object('SELECT raw FROM cards WHERE id = ? AND job_id = ?', cardId, job.id)
  if (!card) throw new Refused(404, 'Interaction not found')
  if (!SETTLED[verb]) throw new Refused(404, 'API route not found')
  if (card.status !== 'pending') throw new Refused(409, 'This card was already settled')
  const takenBack = verb === 'withdraw' || verb === 'cancel'
  if (!takenBack) ownerOnly(actor, 'answers a card')
  if (verb === 'respond' && !(Array.isArray(body.answers) && body.answers.length)) throw new Refused(400, 'Answer the question first')
  if (verb === 'accept' && card.kind !== 'request_confirmation') throw new Refused(400, 'This card is a question: answer it')
  // A key card is settled only by the map, after it wrote the key to its file: the key itself never comes here.
  if (card.kind === 'request_secret' && !['stored', 'reject', 'withdraw', 'cancel'].includes(verb)) throw new Refused(400, 'This card asks for a key: paste it on the card in Botyard')
  if (verb === 'stored' && card.kind !== 'request_secret') throw new Refused(400, 'Only a key card is answered with a stored key')
  if (verb === 'stored' && body.key != null) throw new Refused(400, 'A key is never sent to the engine: Botyard writes it to its file and says only that it did')
  // "Always for this kind": the rule is checked before anything is written, so a refused rule leaves the card waiting.
  const always = !takenBack && body.always ? ruleFromAnswer(store, card, job, verb, body, body.always === true ? {} : body.always) : null
  const position = store.row('SELECT position FROM cards WHERE id = ?', card.id).position
  const result = verb === 'stored' ? { outcome: 'stored', file: `keys/${card.payload?.name}.key`, replaced: body.replaced === true } : verb === 'respond' ? { answers: body.answers } : verb === 'reject' ? { outcome: 'rejected', reason: text(body.reason, 4000) || null } : verb === 'accept' ? { outcome: 'accepted' } : { outcome: 'withdrawn' }
  const { snoozedUntil, ...unsnoozed } = card
  const settled = { ...unsnoozed, status: SETTLED[verb], result, resolvedAt: iso(now), updatedAt: iso(now), resolvedByUserId: actor?.agent ? null : actor?.user || 'local-board', resolvedByAgentId: actor?.agent || null }
  store.put('cards', settled, { position })
  note(store, `issue.interaction_${SETTLED[verb]}`, { type: 'issue', id: job.id }, actor, { kind: card.kind }, now)
  if (!takenBack && card.continuationPolicy !== 'none' && job.assigneeAgentId && !['done', 'cancelled'].includes(job.status)) {
    wake(store, job.assigneeAgentId, { issueId: job.id, source: 'automation', reason: 'card_answered', payload: { interactionId: card.id } }, { now, actor })
  }
  // The other jobs that asked for the same key (createCard's alsoFor) hear the answer as well.
  for (const otherId of takenBack ? [] : card.alsoFor || []) {
    const other = store.object('SELECT raw FROM jobs WHERE id = ?', otherId)
    if (other?.assigneeAgentId && !['done', 'cancelled'].includes(other.status)) {
      wake(store, other.assigneeAgentId, { issueId: other.id, source: 'automation', reason: 'card_answered', payload: { interactionId: card.id } }, { now, actor })
    }
  }
  if (always) return { ...settled, madeRule: ruleView(store, saveRule(store, always, { now, actor, fromCardId: card.id })) }
  return settled
}

/**
 * The owner sets a waiting card aside until `until` (an ISO time, at most MOST_SNOOZE_MS ahead), or brings it back
 * (`until: null`). A set-aside card leaves Needs you, the count and the digest until then, and its default answer
 * waits until AFTER_SNOOZE_MS after it comes back, so it is never applied while the owner said "later".
 */
export function snoozeCard(store, jobId, cardId, body = {}, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, jobId)
  const card = store.object('SELECT raw FROM cards WHERE id = ? AND job_id = ?', cardId, job.id)
  if (!card) throw new Refused(404, 'Interaction not found')
  ownerOnly(actor, 'sets a card aside')
  if (card.status !== 'pending') throw new Refused(409, 'This card was already settled')
  const position = store.row('SELECT position FROM cards WHERE id = ?', card.id).position
  if (body.until == null) {
    const { snoozedUntil, ...back } = card
    const next = { ...back, updatedAt: iso(now) }
    store.put('cards', next, { position })
    note(store, 'issue.interaction_unsnoozed', { type: 'issue', id: job.id }, actor, { kind: card.kind, cardId: card.id }, now)
    return next
  }
  const until = Date.parse(String(body.until))
  if (!Number.isFinite(until) || until <= now) throw new Refused(400, 'Say when the card comes back: a time still to come')
  if (until - now > MOST_SNOOZE_MS) throw new Refused(400, 'A card can be set aside for a week at most')
  const owner = card.owner?.kind === 'default' && card.owner.applyAt && Date.parse(card.owner.applyAt) < until + AFTER_SNOOZE_MS
    ? { ...card.owner, applyAt: iso(until + AFTER_SNOOZE_MS), heldBySnooze: true }
    : card.owner
  const next = { ...card, ...(owner ? { owner } : {}), snoozedUntil: iso(until), updatedAt: iso(now) }
  store.put('cards', next, { position })
  note(store, 'issue.interaction_snoozed', { type: 'issue', id: job.id }, actor, { kind: card.kind, cardId: card.id, until: iso(until) }, now)
  return next
}

/** Whether a card is set aside right now. */
export const isSnoozed = (card, now = Date.now()) => Boolean(card?.snoozedUntil) && Date.parse(card.snoozedUntil) > now

// ── documents ───────────────────────────────────────────────────────────────────────

/** A job's document by its key, saved as a new version. */
export function putDocument(store, jobId, key, body = {}, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, jobId)
  const name = text(key, 120).trim()
  if (!/^[a-z0-9][a-z0-9-_.]*$/i.test(name)) throw new Refused(400, 'A document key is letters, numbers and dashes')
  const link = store.row('SELECT document_id AS id FROM job_documents WHERE job_id = ? AND key = ?', job.id, name)
  const before = link ? store.object('SELECT raw FROM documents WHERE id = ?', link.id) : null
  if (body.baseRevisionId !== undefined && body.baseRevisionId !== null && body.baseRevisionId !== (before?.latestRevisionId || null)) throw new Refused(409, 'This document was changed since you opened it. Open it again and make your change there')
  if (typeof body.body !== 'string') throw new Refused(400, 'A document needs its text')
  const number = (before?.latestRevisionNumber || 0) + 1
  const revisionId = randomUUID()
  const doc = {
    ...(before || { id: randomUUID(), companyId: job.companyId, createdAt: iso(now) }),
    key: name, issueId: job.id, title: text(body.title, 300) || before?.title || name, format: body.format || before?.format || 'markdown',
    body: text(body.body), latestBody: text(body.body), latestRevisionId: revisionId, latestRevisionNumber: number, updatedAt: iso(now),
  }
  store.tx(() => {
    store.put('documents', doc)
    if (!link) store.put('job_documents', {}, { job_id: job.id, key: name, document_id: doc.id, position: store.row('SELECT COUNT(*) AS n FROM job_documents WHERE job_id = ?', job.id).n })
    store.put('document_versions', { id: revisionId, documentId: doc.id, issueId: job.id, key: name, revisionNumber: number, title: doc.title, format: doc.format, body: doc.body, changeSummary: text(body.changeSummary, 500) || null, createdByAgentId: actor?.agent || null, createdByUserId: actor?.agent ? null : actor?.user || 'local-board', createdAt: iso(now) }, { position: number })
  })
  return doc
}

/** Make an older version of a job's document the current one, as a new version: nothing is lost. */
export function restoreDocument(store, jobId, key, revisionId, { now = Date.now(), actor } = {}) {
  const job = jobOr404(store, jobId)
  const link = store.row('SELECT document_id AS id FROM job_documents WHERE job_id = ? AND key = ?', job.id, String(key).trim().toLowerCase())
  if (!link) throw new Refused(404, 'Document not found')
  const old = store.object('SELECT raw FROM document_versions WHERE id = ? AND document_id = ?', revisionId, link.id)
  if (!old) throw new Refused(404, 'Version not found')
  return putDocument(store, job.id, String(key).trim().toLowerCase(), { title: old.title, format: old.format, body: old.body || '', changeSummary: `Restored version ${old.revisionNumber}` }, { now, actor })
}

// ── bots ────────────────────────────────────────────────────────────────────────────

/** Pause or resume a bot. A paused bot's wakes wait in the queue; nothing is thrown away. */
export function setPaused(store, agentId, paused, { now = Date.now(), actor } = {}) {
  const agent = agentOf(store, agentId)
  if (!agent) throw new Refused(404, 'Agent not found')
  if (agent.status === 'terminated') throw new Refused(409, 'This bot was removed')
  const next = { ...agent, status: paused ? 'paused' : 'idle', pauseReason: paused ? 'manual' : null, pausedAt: paused ? iso(now) : null, updatedAt: iso(now) }
  store.put('agents', next)
  note(store, paused ? 'agent.paused' : 'agent.resumed', { type: 'agent', id: agentId }, actor, {}, now)
  return next
}

export { putAgent } from './bots.mjs'

/**
 * The owner's conversation with a bot: found, or made the first time. A conversation is a job with the
 * bot on the other end, so a message in it wakes the bot like any comment.
 */
export function openChat(store, companyId, agentId, { now = Date.now(), actor } = {}) {
  const agent = agentOf(store, agentId)
  if (!agent || agent.companyId !== companyId) throw new Refused(404, 'Agent not found')
  const found = store.objects('SELECT raw FROM jobs WHERE conversation_agent_id = ?', agentId)[0]
  if (found) return found
  const company = companyOf(store)
  return store.tx(() => {
    const made = {
      id: randomUUID(), companyId, projectId: null, parentId: null, title: `Chat with ${agent.name}`, description: '', status: 'in_progress', priority: 'medium',
      assigneeAgentId: agentId, assigneeUserId: null, createdByAgentId: null, createdByUserId: actor?.user || 'local-board', ...nextCode(store, company),
      originKind: 'conversation', conversationAgentId: agentId, conversationUserId: 'local-board', conversationState: 'open', hiddenAt: null, blockedBy: [], blocks: [], labels: [], labelIds: [],
      startedAt: iso(now), completedAt: null, cancelledAt: null, createdAt: iso(now), updatedAt: iso(now),
    }
    store.put('jobs', made)
    return made
  })
}

export { patchProject } from './projects.mjs'

/** Forget where a bot left off, so its next run on every job starts a fresh session. */
export function resetSessions(store, agentId, { now = Date.now(), actor } = {}) {
  if (!agentOf(store, agentId)) throw new Refused(404, 'Agent not found')
  const dropped = store.rows('SELECT id FROM sessions WHERE agent_id = ?', agentId).length
  store.remove('sessions', 'agent_id', agentId)
  note(store, 'agent.session_reset', { type: 'agent', id: agentId }, actor, { dropped }, now)
  return { ok: true, sessionsCleared: dropped }
}
