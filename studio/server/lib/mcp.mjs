/**
 * Botyard as an MCP server: the yard, read and given work from any AI tool that speaks MCP (Claude Code,
 * Codex, a chat app), without opening the map.
 *
 * It is a small client of the engine's own port, calling as the crew script `mcp` (the scripts key): it reads
 * everything a script reads, adds jobs and comments, and nothing more. It cannot answer a card, change a
 * setting or a bot, merge or push: those stay the owner's, and the engine refuses them to any script.
 *
 * `mcpServer({ ask })` gives `handle(message)`: one JSON-RPC message in, its answer out (null for a
 * notification). `ask(method, path, body)` reaches the engine and gives the parsed answer, or throws an
 * error whose message can be shown. `tools/mcp.mjs` runs it over stdin and stdout.
 */
import { LIST_NOTE, listText } from '../engine/prices.mjs'

export const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
export const SERVER = { name: 'botyard', title: 'Botyard' }

const OPEN = ['todo', 'in_progress', 'in_review', 'blocked', 'backlog']
const STATES = [...OPEN, 'done', 'cancelled']
const PRIORITIES = ['critical', 'high', 'medium', 'low']
const MOST_ROWS = 50
const MAX_TITLE = 200
const MAX_TEXT = 8000
const CODE = /^[A-Za-z][A-Za-z0-9]*-\d+$/

const text = (value, most) => String(value ?? '').trim().slice(0, most)
const short = (value, most) => { const s = String(value ?? '').replace(/\s+/g, ' ').trim(); return s.length > most ? `${s.slice(0, most - 1)}…` : s }
const codeOf = (job) => job.displayIdentifier || job.identifier || ''

/** What each tool takes, as MCP lists it. */
export const TOOLS = [
  {
    name: 'yard_status',
    description: 'How the yard stands now: jobs by state, what is running and on which bot, what is blocked, and how many cards wait for the owner. Start here.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_work',
    description: `Jobs, newest activity first, at most ${MOST_ROWS}. Narrow by state (${STATES.join(', ')}; "open" is every state but done and cancelled), by project name, or by words in the title and details.`,
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['open', ...STATES], description: 'Default: open' },
        project: { type: 'string', description: "A project's name, as list_projects gives it" },
        words: { type: 'string', description: 'Words to search titles, details and comments for' },
        limit: { type: 'integer', minimum: 1, maximum: MOST_ROWS },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_job',
    description: 'One job by its code (such as BAL-12): its state, bot, brief, what it waits on, its place in line when a run on it waits to start, its last comments, its last runs with how each ended, and what it cost at list price (the job, the jobs under it and every round; equivalent cost, not money spent).',
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, comments: { type: 'integer', minimum: 0, maximum: 20, description: 'How many of the latest comments to include. Default 5' } }, required: ['code'], additionalProperties: false },
  },
  {
    name: 'list_projects',
    description: 'The projects of this yard, with each one\'s open and finished job counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_bots',
    description: 'The crew: each bot, its role, the AI it runs on, whether it is paused, and what it is running now.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'needs_owner',
    description: 'The cards that wait for the owner\'s answer, oldest first: the question, the job and the choices. Read only: a card is answered by the owner, on the map or the phone.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'add_job',
    description: 'Give the crew a job. It goes to the lead bot, who decides who does it, unless a bot is named. Say what done looks like in the details: the bot has only these words.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `What is to be true when it is done, at most ${MAX_TITLE} letters` },
        details: { type: 'string', description: `The brief, at most ${MAX_TEXT} letters` },
        project: { type: 'string', description: "A project's name" },
        bot: { type: 'string', description: "A bot's name; left out, the lead takes it" },
        priority: { type: 'string', enum: PRIORITIES, description: 'Default: medium' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'comment_on_job',
    description: 'Add a comment to a job. The job\'s bot is woken and reads it, unless wake is false.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, text: { type: 'string' }, wake: { type: 'boolean', description: 'Default: true' } }, required: ['code', 'text'], additionalProperties: false },
  },
]

class Wrong extends Error {}

/** A job as one line of a list. */
const jobRow = (job, bots, projects) => ({
  code: codeOf(job), title: short(job.title, 120), state: job.status, priority: job.priority || 'medium',
  bot: bots.get(job.assigneeAgentId) || '', project: projects.get(job.projectId) || '', lastMoved: job.lastActivityAt || job.updatedAt || '',
})

const byNewest = (a, b) => String(b.lastActivityAt || b.updatedAt || '').localeCompare(String(a.lastActivityAt || a.updatedAt || ''))
const named = (list, name, what) => {
  const wanted = String(name).trim().toLowerCase()
  const found = list.find((x) => String(x.name).toLowerCase() === wanted) || list.filter((x) => String(x.name).toLowerCase().includes(wanted))
  const one = Array.isArray(found) ? (found.length === 1 ? found[0] : null) : found
  if (!one) throw new Wrong(`No ${what} is named "${name}". There ${list.length === 1 ? 'is' : 'are'}: ${list.map((x) => x.name).join(', ') || 'none'}`)
  return one
}

export function mcpServer({ ask, version = '' } = {}) {
  if (typeof ask !== 'function') throw new Error('mcpServer needs a way to ask the engine')
  let studio = ''
  const yard = async () => {
    if (studio) return studio
    const all = await ask('GET', '/companies')
    const one = (all || []).find((c) => c.status === 'active') || (all || [])[0]
    if (!one) throw new Wrong('This Botyard has no yard yet: open the map once and name it')
    return (studio = one.id)
  }
  const crew = async () => ask('GET', `/companies/${await yard()}/agents`)
  const projectList = async () => ask('GET', `/companies/${await yard()}/projects`)
  const names = async () => {
    const [bots, projects] = await Promise.all([crew(), projectList()])
    return { bots, projects, botName: new Map(bots.map((b) => [b.id, b.name])), projectName: new Map(projects.map((p) => [p.id, p.name])) }
  }
  const jobByCode = async (code) => {
    const asked = text(code, 40)
    if (!CODE.test(asked)) throw new Wrong(`"${asked}" is not a job's code. A code is letters, a dash and a number, such as BAL-12`)
    return ask('GET', `/issues/${asked.toUpperCase()}`)
  }
  // Open jobs are few and asked for by state; the finished thousands are only read when asked for.
  const openJobs = async () => ask('GET', `/companies/${await yard()}/issues?status=${OPEN.join(',')}&limit=100000`)

  const tools = {
    async yard_status() {
      const id = await yard()
      const since = new Date(Date.now() - 24 * 3600_000).toISOString()
      const [{ botName, projectName }, open, live, settled] = await Promise.all([
        names(), openJobs(), ask('GET', `/companies/${id}/live-runs`), ask('GET', `/companies/${id}/issues?settledSince=${encodeURIComponent(since)}&limit=100000`),
      ])
      const counts = Object.fromEntries(OPEN.map((s) => [s, open.filter((j) => j.status === s).length]))
      const asking = await askingJobs()
      return {
        open: counts,
        last24h: { done: settled.filter((j) => j.status === 'done').length, cancelled: settled.filter((j) => j.status === 'cancelled').length },
        running: live.map((run) => { const job = open.find((j) => j.id === run.issueId); return { bot: botName.get(run.agentId) || '', job: job ? codeOf(job) : '', title: job ? short(job.title, 100) : 'a chat with the owner, or a job that has since closed', since: run.startedAt || '' } }),
        blocked: open.filter((j) => j.status === 'blocked').sort(byNewest).slice(0, 20).map((j) => jobRow(j, botName, projectName)),
        jobsWaitingForOwner: asking.length,
      }
    },
    async list_work({ state = 'open', project, words, limit } = {}) {
      if (state !== 'open' && !STATES.includes(state)) throw new Wrong(`state is one of: open, ${STATES.join(', ')}`)
      const { projects, botName, projectName } = await names()
      const most = Math.min(MOST_ROWS, Math.max(1, Number(limit) || 20))
      const query = new URLSearchParams({ status: state === 'open' ? OPEN.join(',') : state })
      if (project) query.set('projectId', named(projects, project, 'project').id)
      if (words) query.set('q', text(words, 200))
      // A search comes back best match first; a plain list is cut to the newest here, so every open job counts.
      query.set('limit', words ? String(most) : state === 'open' ? '100000' : '1000')
      const found = await ask('GET', `/companies/${await yard()}/issues?${query}`)
      const rows = (words ? found : [...found].sort(byNewest)).slice(0, most)
      return { shown: rows.length, of: words ? undefined : found.length, jobs: rows.map((j) => jobRow(j, botName, projectName)) }
    },
    async get_job({ code, comments = 5 } = {}) {
      const job = await jobByCode(code)
      const { botName, projectName } = await names()
      const want = Math.min(20, Math.max(0, Number(comments) || 0))
      const [said, runs, cards, used, line] = await Promise.all([
        want ? ask('GET', `/issues/${job.id}/comments?limit=${want}`) : [],
        job.assigneeAgentId ? ask('GET', `/companies/${await yard()}/heartbeat-runs?agentId=${job.assigneeAgentId}&limit=60&summary=true`).catch(() => []) : [],
        ask('GET', `/issues/${job.id}/interactions`).catch(() => []),
        ask('GET', `/issues/${job.id}/cost-summary`).catch(() => null),
        // Its place in the line of waiting runs, in the engine's own words (engine/start-line.mjs). An older engine has none.
        ask('GET', `/companies/${await yard()}/start-line`).catch(() => null),
      ])
      const place = (line?.waiting || []).find((w) => w.jobId === job.id && !w.chat)
      return {
        ...jobRow(job, botName, projectName),
        title: job.title,
        brief: short(job.description, 4000),
        ...(place ? { startOrder: { place: place.head, why: place.why, aheadOfIt: (place.ahead || []).map((a) => `${a.ref}: ${a.why}`), priorityNow: place.rankNote || '' } } : {}),
        waitsOn: (job.blockedBy || []).map((b) => ({ code: codeOf(b), title: short(b.title, 100), state: b.status })),
        cardsWaiting: (cards || []).filter((c) => c.status === 'pending').map(cardRow),
        lastRuns: (Array.isArray(runs) ? runs : []).filter((r) => r.issueId === job.id).slice(0, 5)
          .map((r) => ({ bot: botName.get(r.agentId) || '', ended: r.status, why: short(r.error, 200), started: r.startedAt || '', finished: r.finishedAt || '', ...(r.list ? { atListPrice: listText(r.list) } : {}) })),
        // The job, the jobs under it and every round. A model with no price is named in notPriced, never counted as 0.
        cost: used ? {
          runs: used.runCount || 0,
          tokens: (used.inputTokens || 0) + (used.outputTokens || 0),
          tokensReadFromCache: used.cachedInputTokens || 0,
          atListPrice: listText(used.list) || 'nothing used',
          listPriceUsd: Math.round((used.list?.cents || 0) * 100) / 10_000,
          notPriced: (used.list?.unpriced || []).map((m) => ({ model: m.model, runs: m.runs })),
          runsNotPricedYet: used.list?.waiting || 0,
          moneyBilledUsd: (Number(used.costCents) || 0) / 100,
          note: LIST_NOTE,
        } : null,
        lastComments: (Array.isArray(said) ? said : []).slice(-want).map((c) => ({ by: botName.get(c.authorAgentId) || (c.authorAgentId ? 'a bot' : c.authorUserId || 'owner'), at: c.createdAt || '', text: short(c.body, 1500) })),
      }
    },
    async list_projects() {
      const [{ projects }, open] = await Promise.all([names(), openJobs()])
      return projects.filter((p) => !p.archivedAt).map((p) => ({ name: p.name, code: p.code || '', care: p.care || 'build', openJobs: open.filter((j) => j.projectId === p.id).length }))
    },
    async list_bots() {
      const [bots, live] = await Promise.all([crew(), ask('GET', `/companies/${await yard()}/live-runs`)])
      const going = new Map(live.map((run) => [run.agentId, run]))
      return bots.map((b) => ({ name: b.name, title: b.title || '', runsOn: b.adapterType || '', model: b.adapterConfig?.model || '', state: going.has(b.id) ? 'running' : b.status || '', paused: b.status === 'paused' }))
    },
    async needs_owner() {
      return waiting(await openJobs())
    },
    async add_job({ title, details = '', project, bot, priority = 'medium' } = {}) {
      const name = text(title, MAX_TITLE + 1)
      if (!name) throw new Wrong('A job needs a title')
      if (name.length > MAX_TITLE) throw new Wrong(`A title is at most ${MAX_TITLE} letters`)
      if (String(details).length > MAX_TEXT) throw new Wrong(`The details are at most ${MAX_TEXT} letters`)
      if (!PRIORITIES.includes(priority)) throw new Wrong(`priority is one of: ${PRIORITIES.join(', ')}`)
      const { bots, projects } = await names()
      const owner = bot ? named(bots, bot, 'bot') : bots.find((b) => b.role === 'ceo')
      if (!owner) throw new Wrong('No bot leads the crew yet: name the bot that should do it')
      const where = project ? named(projects, project, 'project') : null
      const made = await ask('POST', `/companies/${await yard()}/issues`, { title: name, description: String(details).trim(), status: 'todo', priority, assigneeAgentId: owner.id, ...(where ? { projectId: where.id } : {}) })
      return { code: codeOf(made), givenTo: owner.name, project: where?.name || '', state: made.status }
    },
    async comment_on_job({ code, text: words, wake = true } = {}) {
      const body = text(words, MAX_TEXT + 1)
      if (!body) throw new Wrong('Write the comment first')
      if (body.length > MAX_TEXT) throw new Wrong(`A comment is at most ${MAX_TEXT} letters`)
      const job = await jobByCode(code)
      await ask('POST', `/issues/${job.id}/comments`, { body, ...(wake === false ? { wake: false } : {}) })
      return { code: codeOf(job), said: true, bot: wake === false ? 'not woken' : 'woken' }
    },
  }

  const cardRow = (card) => {
    const first = card.payload?.questions?.[0] || {}
    return {
      kind: card.kind || '', asked: card.createdAt || '',
      title: short(card.title || '', 200),
      question: short(first.prompt || card.summary || card.payload?.prompt || '', 600),
      choices: (first.options || card.payload?.options || []).slice(0, 6).map((o) => short(typeof o === 'string' ? o : o.label || o.title || o.value || '', 100)),
    }
  }
  /** The jobs with a card that waits for the owner, as the engine's own list of what needs the owner names them. */
  async function askingJobs() {
    const got = await ask('GET', `/companies/${await yard()}/attention`)
    return [...new Set((got?.items || []).filter((i) => i.sourceKind === 'issue_thread_interaction').map((i) => i.subject?.metadata?.issueId).filter(Boolean))]
  }
  /** The pending cards, oldest first. */
  async function waiting(open) {
    const jobs = new Map(open.map((j) => [j.id, j]))
    const out = []
    await Promise.all((await askingJobs()).slice(0, 60).map(async (jobId) => {
      const cards = await ask('GET', `/issues/${jobId}/interactions`).catch(() => [])
      const job = jobs.get(jobId) || await ask('GET', `/issues/${jobId}`).catch(() => null) || {}
      for (const card of cards || []) if (card.status === 'pending') out.push({ job: codeOf(job), jobTitle: short(job.title, 100), ...cardRow(card) })
    }))
    return out.sort((a, b) => String(a.asked).localeCompare(String(b.asked)))
  }

  const answer = (id, result) => ({ jsonrpc: '2.0', id, result })
  const refuse = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })

  /** One JSON-RPC message in, its answer out; null when it was a notification. */
  return async function handle(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return refuse(message?.id ?? null, -32600, 'Not a JSON-RPC 2.0 request')
    }
    const { id, method, params = {} } = message
    if (id === undefined || id === null) return null   // a notification: nothing is answered
    if (method === 'initialize') {
      const asked = String(params.protocolVersion || '')
      return answer(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { ...SERVER, version: version || '0' },
        instructions: 'Botyard runs a crew of AI bots on this computer. Read the yard with yard_status, list_work and get_job; give the crew work with add_job; talk to a job\'s bot with comment_on_job. Cards are answered by the owner only.',
      })
    }
    if (method === 'ping') return answer(id, {})
    if (method === 'tools/list') return answer(id, { tools: TOOLS })
    if (method === 'tools/call') {
      const tool = Object.hasOwn(tools, params.name) ? tools[params.name] : null
      if (!tool) return refuse(id, -32602, `No tool is named "${params.name}"`)
      try {
        const out = await tool(params.arguments && typeof params.arguments === 'object' ? params.arguments : {})
        // Which tool was used, for the count on the Setup page (engine/script-calls.mjs). An engine that has no such count says no, and that is fine.
        await ask('POST', '/script-calls', { used: params.name }).catch(() => {})
        return answer(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] })
      } catch (err) {
        // What the caller got wrong, or what the engine refused, is the tool's answer: the model reads it and tries again.
        return answer(id, { content: [{ type: 'text', text: String(err?.message || err).slice(0, 600) }], isError: true })
      }
    }
    return refuse(id, -32601, `"${method}" is not something this server does`)
  }
}

/** A way to ask the engine over its own port, as the crew script `mcp`. */
export function engineAsk({ base, key, fetcher = fetch, timeoutMs = 30_000 }) {
  return async (method, path, body) => {
    let res
    try {
      res = await fetcher(`${base}/api${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Botyard-Key': key, 'X-Botyard-Script': 'mcp' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new Error(err?.name === 'TimeoutError' ? `Botyard took longer than ${timeoutMs / 1000} seconds to answer. Try again` : `Botyard is not running on this computer (nothing answers at ${base})`)
    }
    const raw = await res.text()
    let json = null
    try { json = raw ? JSON.parse(raw) : null } catch { /* not JSON: said below */ }
    if (!res.ok) throw new Error(json?.error || `Botyard answered ${res.status}`)
    return json
  }
}
