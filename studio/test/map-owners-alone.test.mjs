/**
 * The map calls the engine with the owner's key, so on the map's own port a change to a bot's
 * settings or to the projects would be made as the owner whoever asked. A bot's own process is
 * therefore refused there: asked for real here, by a child process that carries a run's mark the
 * way a bot's tool does, over real HTTP. (Which process holds a socket is read from /proc: Linux.)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { botRunOf } from '../server/engine/caller.mjs'
import { RUN_VARS } from '../server/engine/names.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-owners-alone-'))
process.env.BOTYARD_KEYS = path.join(dir, 'keys')
process.env.BOTYARD_DATA = path.join(dir, 'data')
// No engine is behind this map: a call that gets past the refusal fails on the engine, which is the proof it got past.
process.env.BOTYARD_API_URL = 'http://127.0.0.1:9'
const { apiMiddleware } = await import('../server/api.mjs')

/** One POST from a process of its own, with or without a run's mark in its variables; gives `[status, body]`. */
function postFrom(port, where, body, { asBot }) {
  const env = { PATH: process.env.PATH, HOME: dir, NODE_NO_WARNINGS: '1', ...(asBot ? { [RUN_VARS.runId]: 'run-of-a-bot' } : {}) }
  const script = `const res = await fetch('http://127.0.0.1:${port}${where}', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:${port}' }, body: ${JSON.stringify(JSON.stringify(body))} }); console.log(JSON.stringify([res.status, await res.json().catch(() => null)]))`
  return new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script], { env, timeout: 20000 }, (err, out) => (err ? reject(err) : resolve(JSON.parse(out)))))
}

test('a bot\'s own process cannot change bots or projects through the map\'s port', { skip: process.platform !== 'linux' && 'which process made a call is read from /proc' }, async (t) => {
  const server = http.createServer((req, res) => apiMiddleware(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); server.closeAllConnections?.() })
  const port = server.address().port
  const BOT = '22222222-2222-4222-8222-222222222222'
  const calls = [
    ['/api/studio/bot', { action: 'save', bot: BOT, changes: { shapesProjects: true } }],
    ['/api/studio/bot', { action: 'add', fields: { name: 'Helper', ai: 'free' } }],
    ['/api/studio/bot', { action: 'remove', bot: BOT }],
    ['/api/studio/project', { action: 'add', name: 'Tide Tables', folder: dir }],
    ['/api/studio/project', { action: 'move', id: BOT, folder: dir }],
    ['/api/studio/project', { action: 'archive', id: BOT }],
    ['/api/studio/find-projects', { action: 'add', keys: ['x'] }],
  ]
  for (const [where, body] of calls) {
    const [status, answer] = await postFrom(port, where, body, { asBot: true })
    assert.equal(status, 403, `${where} ${body.action}`)
    assert.equal(answer.error, 'This is the owner\'s to change on the map, not a bot\'s. Ask your lead, or ask the owner on a card')
  }
  // The same call from a process that is nobody's run goes on to the engine. (When a bot's run is what
  // runs this test, every process it starts is that bot's, and there is no such caller to try.)
  if (!botRunOf(process.pid)) {
    for (const [where, body] of calls.slice(0, 1).concat(calls.slice(3, 4))) {
      const [status, answer] = await postFrom(port, where, body, { asBot: false })
      assert.notEqual(status, 403, `${where}: ${JSON.stringify(answer)}`)
    }
  }
  // A test's own server in a temp yard may switch the refusal off, as the crew's bots run the tests; the demo,
  // a made-up yard a bot starts to look at the page, is never refused.
  for (const [name, value] of [['BOTYARD_REFUSE_BOTS', 'off'], ['BOTYARD_DEMO', '1']]) {
    process.env[name] = value
    try {
      const [status] = await postFrom(port, '/api/studio/project', { action: 'archive', id: BOT }, { asBot: true })
      assert.notEqual(status, 403, name)
    } finally { delete process.env[name] }
  }
})
