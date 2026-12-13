/**
 * The script tally (server/engine/script-calls.mjs): which scripts call the engine, how often and when last, and
 * what the MCP server says its calls were for. Against a real engine on a port of this computer.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { SCRIPTS_KEY_FILE, ownerKeyHeaders } from '../server/engine/caller.mjs'
import { CALLS_FILE, inLastDays, scriptCalls } from '../server/engine/script-calls.mjs'
import { issueToken } from '../server/engine/runner.mjs'
import { engineAsk, mcpServer } from '../server/lib/mcp.mjs'

test('a script\'s calls are counted with when it last called; the MCP server says which tool was used', async () => {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'script-calls-')), 'data')
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: () => {}, keyMode: 'enforce' })
  try {
    const base = `http://127.0.0.1:${engine.server.address().port}`
    const key = (file) => fs.readFileSync(path.join(dataDir, 'keys', file), 'utf8').trim()
    const as = (headers) => async (method, where, body) => {
      const res = await fetch(`${base}/api${where}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    // The owner's key is kept in the service's memory, not in a file a run could read (caller.mjs).
    const owner = as(ownerKeyHeaders(path.join(dataDir, 'keys')))
    const pruner = as({ 'X-Botyard-Key': key(SCRIPTS_KEY_FILE), 'X-Botyard-Script': 'prune.py' })
    const id = (await owner('GET', '/companies')).body[0].id
    await owner('POST', `/companies/${id}/agents`, { name: 'Lena The Lead', role: 'ceo' })
    assert.deepEqual((await owner('GET', '/script-calls')).body.scripts, {}, 'the owner\'s own calls are not a script\'s')

    await pruner('GET', `/companies/${id}/agents`)
    await pruner('POST', `/companies/${id}/issues`, { title: 'Prune the old folders' })
    // The MCP server, as a tool connected to it would use it.
    const handle = mcpServer({ ask: engineAsk({ base, key: key(SCRIPTS_KEY_FILE) }) })
    const use = (name, args = {}) => handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    await use('list_bots')
    await use('list_bots')
    await use('add_job', { title: 'Fix the login page' })
    assert.equal((await use('add_job', {})).result.isError, true)

    const tally = (await owner('GET', '/script-calls')).body
    assert.deepEqual(Object.keys(tally.scripts).sort(), ['mcp', 'prune'])
    assert.deepEqual([tally.scripts.prune.calls, tally.scripts.prune.writes], [2, 1])
    const mcp = tally.scripts.mcp
    assert.deepEqual(Object.fromEntries(Object.entries(mcp.uses).map(([name, u]) => [name, u.n])), { list_bots: 2, add_job: 1 }, 'a tool call that was refused for its own arguments is not a use')
    assert.ok(mcp.calls > 3 && mcp.writes >= 4, 'every call to the engine is counted too')
    assert.ok(Date.now() - Date.parse(mcp.last) < 60_000)
    assert.equal(inLastDays(mcp.uses.list_bots.days, 7), 2)
    // A script reads the tally; a bot's pass does not, and nobody but a script adds a use.
    assert.equal((await pruner('GET', '/script-calls')).status, 200)
    assert.equal((await owner('POST', '/script-calls', { used: 'x' })).status, 400)
    assert.equal((await pruner('POST', '/script-calls', { used: 'Not A Name!' })).status, 400)
    engine.store.put('runs', { id: 'run-1', companyId: id, agentId: 'bot-1', status: 'running', createdAt: new Date().toISOString() })
    const bot = as({ Authorization: `Bearer ${issueToken(engine.store, 'run-1', 'bot-1')}` })
    assert.equal((await bot('GET', '/script-calls')).status, 403)
  } finally { await engine.stop() }
  // Stopping wrote the tally down; the next engine on the same folder carries it on.
  const kept = JSON.parse(fs.readFileSync(path.join(dataDir, CALLS_FILE), 'utf8'))
  assert.equal(kept.scripts.mcp.uses.list_bots.n, 2)
  const again = scriptCalls(path.join(dataDir, CALLS_FILE), { everyMs: 0 })
  again.used('mcp', 'list_bots')
  assert.equal(again.view().scripts.mcp.uses.list_bots.n, 3)
})

test('the tally keeps thirty days, refuses odd names, and never fails for want of its file', () => {
  let at = Date.parse('2026-11-01T10:00:00Z')
  const tally = scriptCalls('', { now: () => at })
  tally.note('free-pace')
  at += 40 * 86_400_000
  tally.note('free-pace', { write: true })
  const row = tally.view().scripts['free-pace']
  assert.deepEqual([row.calls, row.writes, Object.keys(row.days)], [2, 1, ['2026-12-11']], 'days older than thirty are dropped; the total stays')
  tally.note('../../etc/passwd')
  assert.equal(tally.used('free-pace', '<script>'), false)
  assert.deepEqual(Object.keys(tally.view().scripts), ['free-pace'])
  assert.equal(tally.flush(), false, 'nothing to write to')
  assert.equal(inLastDays({ '2026-12-11': 2, '2026-12-01': 5 }, 7, at), 2)
  // A folder that cannot be made on any system: its parent is a file. (Not a path under /proc: Node 24.22 never
  // returns from making a folder there, and Windows makes one.)
  const taken = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'script-calls-')), 'a-file')
  fs.writeFileSync(taken, '')
  const nowhere = scriptCalls(path.join(taken, 'no', 'such', 'folder', 'calls.json'), { everyMs: 0 })
  nowhere.note('x')
  assert.equal(nowhere.flush(), false)
})
