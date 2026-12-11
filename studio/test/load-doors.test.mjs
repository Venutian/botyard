/**
 * The real doors book their answers with the service's own meter (server/lib/load.mjs): the map's API through
 * its middleware, the phone's door through its server. `GET /api/studio/load` gives the hour and, with `?mix=1`,
 * the same hour as a mix for tools/replay-mix.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-doors-'))
process.env.BOTYARD_HOME = dir
process.env.BOTYARD_KEYS = path.join(dir, 'keys')
process.env.BOTYARD_DATA = path.join(dir, 'data')
const { apiMiddleware } = await import('../server/api.mjs')
const { doorServer } = await import('../server/phone.mjs')
const { createLoad, useLoad } = await import('../server/lib/load.mjs')
const { plan } = await import('../tools/replay-mix.mjs')

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

test('the map\'s API and the phone\'s door book every answer, and the map gives the hour and its mix', async (t) => {
  useLoad(createLoad())
  const page = http.createServer((req, res) => apiMiddleware(req, res))
  const door = doorServer((req, res) => {
    if (req.url === '/v1/live') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.end('data: {}\n\n') }
    res.writeHead(req.url === '/v1/nothing' ? 404 : 200, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
  const [pagePort, doorPort] = [await listen(page), await listen(door)]
  t.after(() => { useLoad(null); page.close(); door.close(); page.closeAllConnections?.(); door.closeAllConnections?.() })
  const browser = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' }
  const get = async (port, where, headers = {}) => { const res = await fetch(`http://127.0.0.1:${port}${where}`, { headers }); return { status: res.status, body: await res.text() } }

  assert.equal((await get(pagePort, '/api/state', browser)).status, 200)
  assert.equal((await get(pagePort, '/api/state', browser)).status, 200)
  assert.equal((await get(pagePort, '/api/nothing-here')).status, 404)
  for (const where of ['/v1/hello', '/v1/jobs/11111111-2222-4333-8444-555555555555', '/v1/nothing', '/v1/live']) await get(doorPort, where)
  // An answer is booked when its connection has closed: a moment after the asker has read it.
  await new Promise((resolve) => setTimeout(resolve, 50))

  const seen = JSON.parse((await get(pagePort, '/api/studio/load', browser)).body)
  assert.deepEqual(seen.page.map((a) => [a.path, a.asks, a.failed]).sort(), [['/api/nothing-here', 1, 1], ['/api/state', 2, 0]])
  assert.deepEqual(seen.phone.map((a) => [a.path, a.asks, a.failed, Boolean(a.hold)]).sort(), [['/v1/hello', 1, 0, false], ['/v1/jobs/:job', 1, 0, false], ['/v1/live', 1, 0, true], ['/v1/nothing', 1, 1, false]])
  assert.deepEqual(Object.keys(seen.kept).sort(), ['asked', 'kept'])
  assert.deepEqual(Object.keys(seen.shared).sort(), ['held', 'read', 'shared'])

  const mix = JSON.parse((await get(pagePort, '/api/studio/load?mix=1', browser)).body)
  const asks = mix.asks.map((a) => [a.door, a.path, a.who, a.hold ? 'hold' : a.perHour > 0])
  assert.ok(asks.some((a) => a.join() === 'page,/api/state,page,true'), 'the page\'s ask, as the page')
  assert.ok(asks.some((a) => a.join() === 'page,/api/nothing-here,program,true'), 'a program\'s ask, as a program')
  assert.ok(asks.some((a) => a.join() === 'phone,/v1/live,phone,hold'), 'the live line is held, not timed')
  assert.equal(plan(mix).left.length, 0, 'the replay tool takes every ask of it')
})
