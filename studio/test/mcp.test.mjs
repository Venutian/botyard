/**
 * Botyard's MCP server (server/lib/mcp.mjs, tools/mcp.mjs) against a real engine on a port of this computer:
 * what a tool that speaks MCP can read and do, and what the engine refuses it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startEngine } from '../server/engine/main.mjs'
import { SCRIPTS_KEY_FILE } from '../server/engine/caller.mjs'
import { PROTOCOLS, TOOLS, engineAsk, mcpServer } from '../server/lib/mcp.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

async function yard() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-mcp-'))
  const dataDir = path.join(dir, 'data')
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: () => {}, keyMode: 'enforce' })
  const base = `http://127.0.0.1:${engine.server.address().port}`
  const key = fs.readFileSync(path.join(dataDir, 'keys', SCRIPTS_KEY_FILE), 'utf8').trim()
  const owner = async (method, url, body) => { const out = await engine.handle({ method, url, body }); assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`); return out.body }
  try {
    const id = (await owner('GET', '/api/companies'))[0].id
    const lead = await owner('POST', `/api/companies/${id}/agents`, { name: 'Lena The Lead', role: 'ceo' })
    const builder = await owner('POST', `/api/companies/${id}/agents`, { name: 'Bo The Builder', role: 'engineer' })
    const project = await owner('POST', `/api/companies/${id}/projects`, { name: 'Lamp Game' })
    return { dir, dataDir, engine, base, key, owner, id, lead, builder, project }
  } catch (err) {
    await engine.stop()   // a yard that could not be set up must not keep the test's process open
    throw err
  }
}

/** Call one tool and give what it answered: the parsed JSON, or the refusal's words. */
const use = (handle) => async (name, args = {}) => {
  const out = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  assert.equal(out.error, undefined, JSON.stringify(out.error))
  const said = out.result.content[0].text
  return out.result.isError ? { refused: said } : JSON.parse(said)
}

test('the server says who it is, lists its tools, answers a ping and stays quiet on a notification', async () => {
  const handle = mcpServer({ ask: async () => { throw new Error('not asked') }, version: '9.9.9' })
  const hello = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOLS[1], capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  assert.equal(hello.result.protocolVersion, PROTOCOLS[1], 'a version it knows is agreed to')
  assert.deepEqual(hello.result.serverInfo, { name: 'botyard', title: 'Botyard', version: '9.9.9' })
  assert.deepEqual(hello.result.capabilities, { tools: {} })
  assert.equal((await handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion, PROTOCOLS[0], 'an unknown version gets the newest it speaks')
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.deepEqual((await handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).result, {})
  const listed = (await handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' })).result.tools
  assert.deepEqual(listed, TOOLS)
  for (const tool of listed) {
    assert.match(tool.name, /^[a-z_]+$/)
    assert.equal(tool.inputSchema.type, 'object')
    assert.ok(tool.description.length > 20, tool.name)
  }
  assert.equal((await handle({ jsonrpc: '2.0', id: 5, method: 'resources/list' })).error.code, -32601)
  assert.equal((await handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'constructor' } })).error.code, -32602, 'only its own tools are tools')
  assert.equal((await handle({ id: 7, method: 'ping' })).error.code, -32600)
})

test('a job is added, found, read and commented on through the tools, and shows as the script\'s', async () => {
  const y = await yard()
  const tool = use(mcpServer({ ask: engineAsk({ base: y.base, key: y.key }) }))
  try {
    const empty = await tool('yard_status')
    assert.deepEqual(empty.open, { todo: 0, in_progress: 0, in_review: 0, blocked: 0, backlog: 0 })
    assert.equal(empty.jobsWaitingForOwner, 0)

    const made = await tool('add_job', { title: 'The lamp turns at dusk', details: 'Done when the lamp test passes.', project: 'lamp', priority: 'high' })
    assert.match(made.code, /^[A-Z]+-\d+$/)
    assert.equal(made.givenTo, 'Lena The Lead', 'no bot named: the lead takes it')
    assert.equal(made.project, 'Lamp Game', 'a project is found by part of its name when only one fits')
    const second = await tool('add_job', { title: 'Paint the door', bot: 'Bo The Builder' })
    assert.equal(second.givenTo, 'Bo The Builder')

    const status = await tool('yard_status')
    assert.equal(status.open.todo, 2)
    const list = await tool('list_work', { project: 'Lamp Game' })
    assert.deepEqual(list.jobs.map((j) => [j.title, j.state, j.priority, j.bot, j.project]), [['The lamp turns at dusk', 'todo', 'high', 'Lena The Lead', 'Lamp Game']])
    assert.equal((await tool('list_work')).jobs.length, 2)
    assert.equal((await tool('list_work', { state: 'done' })).jobs.length, 0)
    assert.deepEqual((await tool('list_work', { words: 'door' })).jobs.map((j) => j.title), ['Paint the door'])

    assert.deepEqual(await tool('comment_on_job', { code: made.code.toLowerCase(), text: 'Use the brass fitting.', wake: false }), { code: made.code, said: true, bot: 'not woken' })
    const job = await tool('get_job', { code: made.code })
    assert.equal(job.title, 'The lamp turns at dusk')
    assert.equal(job.brief, 'Done when the lamp test passes.')
    assert.deepEqual(job.lastComments.map((c) => c.text), ['Use the brass fitting.'])
    assert.deepEqual([job.cost.runs, job.cost.atListPrice, job.cost.listPriceUsd, job.cost.notPriced, job.cost.moneyBilledUsd], [0, 'nothing used', 0, [], 0])
    // Two runs on the job: one priced, one on a model the price table does not have. The cost is what the
    // tokens would cost at list price, the unpriced model is named and not counted as 0, and nothing was billed.
    const jobId = (await y.owner('GET', `/api/issues/${made.code}`)).id
    const usage = (id, model, list) => {
      const at = new Date().toISOString()
      y.engine.store.put('runs', { id: `run-${id}`, companyId: y.id, agentId: y.lead.id, issueId: jobId, status: 'succeeded', createdAt: at, startedAt: at, finishedAt: at, updatedAt: at, usageJson: { model, inputTokens: 1000, cachedInputTokens: 200, outputTokens: 50 } })
      y.engine.store.put('usage', { id, companyId: y.id, heartbeatRunId: `run-${id}`, agentId: y.lead.id, issueId: jobId, projectId: y.project.id, provider: 'x', biller: 'x', billingType: 'subscription_included', model, costStatus: 'unpriced', inputTokens: 1000, cachedInputTokens: 200, outputTokens: 50, costCents: 0, occurredAt: at, ...list })
    }
    usage('u1', 'claude-opus-5-5', { listStatus: 'priced', listCents: '66.0615', listBasis: 'tool' })
    usage('u2', 'some-new-model', { listStatus: 'unpriced', listCents: null })
    const cost = (await tool('get_job', { code: made.code })).cost
    assert.deepEqual({ ...cost, note: '' }, { runs: 2, tokens: 2100, tokensReadFromCache: 400, atListPrice: '$0.66 at list price; not priced: some-new-model', listPriceUsd: 0.6606, notPriced: [{ model: 'some-new-model', runs: 1 }], runsNotPricedYet: 0, moneyBilledUsd: 0, note: '' })
    assert.match(cost.note, /list prices.*not money spent/)
    // In the store the job and the comment are the script's, not the owner's and not a bot's.
    const kept = y.engine.store.object('SELECT raw FROM jobs WHERE identifier = ?', (await y.owner('GET', `/api/issues/${made.code}`)).identifier)
    assert.equal(kept.createdByAgentId ?? null, null)
    assert.match(String(kept.createdByUserId), /mcp/)

    assert.deepEqual((await tool('list_projects')).map((p) => [p.name, p.openJobs]), [['Lamp Game', 1]])
    assert.deepEqual((await tool('list_bots')).map((b) => b.name).sort(), ['Bo The Builder', 'Lena The Lead'])
  } finally { await y.engine.stop() }
})

test('what is asked wrongly is said in words the caller can act on', async () => {
  const y = await yard()
  const tool = use(mcpServer({ ask: engineAsk({ base: y.base, key: y.key }) }))
  try {
    assert.match((await tool('add_job', {})).refused, /needs a title/)
    assert.match((await tool('add_job', { title: 'x'.repeat(201) })).refused, /at most 200/)
    assert.match((await tool('add_job', { title: 'A', priority: 'urgent' })).refused, /critical, high, medium, low/)
    assert.match((await tool('add_job', { title: 'A', project: 'Harbour' })).refused, /No project is named "Harbour". There is: Lamp Game/)
    assert.match((await tool('add_job', { title: 'A', bot: 'The' })).refused, /No bot is named "The"/, 'a name two bots share part of picks neither')
    assert.match((await tool('get_job', { code: 'not a code' })).refused, /not a job's code/)
    assert.ok((await tool('get_job', { code: 'ZZ-999' })).refused)
    assert.match((await tool('comment_on_job', { code: 'ZZ-1', text: ' ' })).refused, /Write the comment first/)
    assert.match((await tool('list_work', { state: 'sleeping' })).refused, /state is one of/)
    assert.equal(y.engine.store.rows('SELECT id FROM jobs WHERE conversation_agent_id IS NULL').length, 0, 'nothing was made by a refused call')
  } finally { await y.engine.stop() }
})

test('a card that waits for the owner is listed, and the key this server holds cannot answer it', async () => {
  const y = await yard()
  const ask = engineAsk({ base: y.base, key: y.key })
  const tool = use(mcpServer({ ask }))
  try {
    const made = await tool('add_job', { title: 'Send the newsletter' })
    const job = await y.owner('GET', `/api/issues/${made.code}`)
    const card = await y.owner('POST', `/api/issues/${job.id}/interactions`, { kind: 'ask_user_questions', title: 'Send it?', payload: { version: 1, questions: [{ id: 'choice', prompt: 'May the newsletter go to 32 readers?', options: [{ id: 'a', label: 'Send' }, { id: 'b', label: 'Wait' }] }] } })
    const waiting = await tool('needs_owner')
    assert.equal(waiting.length, 1)
    assert.deepEqual([waiting[0].job, waiting[0].title, waiting[0].question, waiting[0].choices], [made.code, 'Send it?', 'May the newsletter go to 32 readers?', ['Send', 'Wait']])
    assert.equal((await tool('yard_status')).jobsWaitingForOwner, 1)
    assert.equal((await tool('get_job', { code: made.code })).cardsWaiting.length, 1)
    // No tool answers a card; and asking the engine directly with this server's key is refused there.
    await assert.rejects(() => ask('POST', `/issues/${job.id}/interactions/${card.id}/respond`, { answers: [{ questionId: 'choice', optionIds: ['a'] }] }), /Only the owner answers a card/)
    await assert.rejects(() => ask('PATCH', '/instance/settings/general', { x: 1 }), /Only the owner/)
    assert.equal(y.engine.store.object('SELECT raw FROM cards WHERE id = ?', card.id).status, 'pending')
    // A wrong key is no key.
    await assert.rejects(() => engineAsk({ base: y.base, key: 'not-the-key' })('GET', '/companies'), /not one of this engine's keys/)
  } finally { await y.engine.stop() }
})

test('the program itself speaks MCP over its pipes, one line a message', async () => {
  const y = await yard()
  try {
    const child = spawn(process.execPath, [path.join(here, '..', 'tools', 'mcp.mjs')], { env: { ...process.env, BOTYARD_HOME: y.dataDir, BOTYARD_DATA: y.dataDir, BOTYARD_API_URL: y.base }, stdio: ['pipe', 'pipe', 'pipe'] })
    let err = ''
    let held = ''
    const answers = []
    const waiters = []
    child.stdout.on('data', (chunk) => {
      held += chunk
      const lines = held.split('\n')
      held = lines.pop()
      for (const line of lines.filter(Boolean)) { answers.push(JSON.parse(line)); waiters.splice(0).forEach((go) => go()) }
    })
    child.stderr.on('data', (chunk) => { err += chunk })
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
    /** Calls may be answered in any order, so each is waited for by its id before the next is sent. */
    const answerTo = async (id) => {
      for (;;) {
        const found = answers.find((a) => a.id === id)
        if (found) return found
        await new Promise((resolve) => waiters.push(resolve))
      }
    }
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOLS[0], capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    assert.equal((await answerTo(1)).result.serverInfo.name, 'botyard')
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    child.stdin.write('this is not json\n')
    assert.equal((await answerTo(null)).error.code, -32700)
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_job', arguments: { title: 'Through the pipe' } } })
    assert.match(JSON.parse((await answerTo(2)).result.content[0].text).code, /^[A-Z]+-\d+$/)
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'yard_status', arguments: {} } })
    assert.equal(JSON.parse((await answerTo(3)).result.content[0].text).open.todo, 1)
    child.stdin.end()
    const code = await new Promise((resolve) => child.on('close', resolve))
    assert.equal(code, 0, err)
    assert.equal(answers.length, 4, 'three answers and one refusal of the bad line; nothing for the notification')
    assert.equal(err, '', 'nothing but answers is written, and no fault')
  } finally { await y.engine.stop() }
})
