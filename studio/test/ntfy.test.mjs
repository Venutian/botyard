/**
 * Pushes through ntfy (lib/ntfy.mjs): the settings and their checks, what goes out for each kind of
 * news, that no button and no address carries a secret, the watcher on the live line, and the door's
 * settings endpoint.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { liveView } from '../server/lib/live.mjs'
import { answerLink, newsOf, newTopic, ntfyView, ntfyWatch, publish, pushesOf, pushOf, readNtfy, subscribeLinks, writeNtfy } from '../server/lib/ntfy.mjs'
import { phoneHandler } from '../server/phone.mjs'

const temp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ntfy-')), 'ntfy.json')
const TOKEN = 'x'.repeat(40)

test('a new topic is long and random, and switching on makes one', () => {
  const a = newTopic()
  assert.match(a, /^botyard-[a-z2-7]{32}$/)
  assert.notEqual(a, newTopic())
  const file = temp()
  assert.equal(readNtfy(file).on, false, 'off until the owner turns it on')
  const view = writeNtfy(file, { on: true })
  assert.equal(view.on, true)
  assert.match(view.topic, /^botyard-/)
  assert.equal(view.server, 'https://ntfy.sh')
  assert.equal(view.details, false, 'on the public server titles stay out of pushes')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('the settings refuse a guessable public topic, a password in the address, and never show the token', () => {
  const file = temp()
  assert.throws(() => writeNtfy(file, { topic: 'short' }), /24 letters/)
  assert.throws(() => writeNtfy(file, { server: 'https://me:pw@ntfy.example.org' }), /no name or password/) // release-check: allow
  assert.throws(() => writeNtfy(file, { server: 'ftp://x' }), /address like/)
  const view = writeNtfy(file, { server: 'https://push.example.org/', topic: 'crew-pushes-01', token: 'tk_abc123', on: true })
  assert.equal(view.server, 'https://push.example.org')
  assert.equal(view.topic, 'crew-pushes-01', 'a server of the owner\'s own takes a shorter topic')
  assert.equal(view.details, true, 'and says what each push is about by default')
  assert.equal(view.hasToken, true)
  assert.equal(JSON.stringify(view).includes('tk_abc123'), false)
  assert.equal(readNtfy(file).token, 'tk_abc123')
  assert.equal(writeNtfy(file, { token: '' }).hasToken, false)
  const moved = writeNtfy(file, { server: 'https://ntfy.sh' })
  assert.notEqual(moved.topic, 'crew-pushes-01', 'a new server gets a fresh topic')
  assert.equal(moved.details, false)
})

test('the subscribe link opens the ntfy app on the right server and topic', () => {
  assert.deepEqual(subscribeLinks({ server: 'https://ntfy.sh', topic: 'botyard-abc' }), { app: 'ntfy://ntfy.sh/botyard-abc', web: 'https://ntfy.sh/botyard-abc' })
  assert.equal(subscribeLinks({ server: 'http://192.168.1.5:8080', topic: 'crew-pushes-01' }).app, 'ntfy://192.168.1.5:8080/crew-pushes-01?secure=false')
  assert.equal(subscribeLinks({ server: 'https://ntfy.sh', topic: '' }), null)
})

const summary = (over = {}) => ({
  bots: [{ status: 'running' }],
  running: [{ id: 'j1' }, { id: 'j2' }],
  needsYou: [
    { kind: 'approval', id: 'ap1', title: 'Spend 40 on ads' },
    { kind: 'failed', id: 'run9', title: 'Builder failed: out of tokens' },
  ],
  report: { finished: [{ id: 'd1', ref: 'BY-12', title: 'Ship the widget' }] },
  ...over,
})

test('the live line carries the widget\'s numbers and the news ntfy pushes', () => {
  const line = liveView({ summary: summary(), pace: 'run', spend: { cents: 123, tokens: 4500 } })
  assert.equal(line.jobs, 2)
  assert.deepEqual(line.spend, { cents: 123, tokens: 4500 })
  assert.deepEqual(line.faults, [{ key: 'failed:run9', title: 'Builder failed: out of tokens' }])
  assert.deepEqual(line.done, [{ key: 'done:d1', id: 'd1', title: 'BY-12 Ship the widget' }])
})

test('the first line only learns; after it each new card, fault and finished job is news once', () => {
  const first = liveView({ summary: summary() })
  assert.deepEqual(newsOf(null, first), [])
  assert.deepEqual(newsOf(first, first), [])
  const next = liveView({ summary: summary({
    needsYou: [...summary().needsYou, { kind: 'approval', id: 'ap2', title: 'Hire a tester' }, { kind: 'blocked', id: 'j7', title: 'BY-7 Stuck on login' }],
    report: { finished: [{ id: 'd2', title: 'Fix the map' }, ...summary().report.finished] },
  }) })
  assert.deepEqual(newsOf(first, next).map((n) => `${n.type}:${n.key}`), ['card:approval:ap2', 'fault:blocked:j7', 'done:done:d2'])
  assert.deepEqual(newsOf(first, next, { cards: true, done: false, faults: false }).map((n) => n.key), ['approval:ap2'])
})

test('a card push answers through the app with no secret in it, and says nothing of the card without details', () => {
  const [card] = liveView({ summary: summary() }).decisions
  const push = pushOf({ type: 'card', ...card }, { topic: 't', details: false })
  assert.equal(push.message, 'A card waits on you in Botyard.')
  assert.deepEqual(push.actions.map((a) => a.label), ['Approve', 'Reject', 'Open'])
  assert.equal(push.actions[0].url, 'botyard-answer://card?key=approval%3Aap1&verb=yes')
  assert.equal(push.actions[1].url, answerLink('approval:ap1', 'no'))
  assert.ok(push.actions.every((a) => a.action === 'view' && !/token|key=[0-9a-f]{32}|Bearer/i.test(JSON.stringify(a))))
  assert.equal(JSON.stringify(push).includes('Spend 40'), false)
  assert.equal(pushOf({ type: 'card', ...card }, { topic: 't', details: true }).message, 'Spend 40 on ads')
  const choice = { type: 'card', key: 'ask:q2', kind: 'choice', title: 'Colour?', options: [{ id: 'o1', label: 'Red' }, { id: 'o2', label: 'Blue' }] }
  assert.deepEqual(pushOf(choice, { topic: 't', details: true }).actions.map((a) => a.url), [answerLink('ask:q2', 'pick', 'o1'), answerLink('ask:q2', 'pick', 'o2')])
  assert.deepEqual(pushOf(choice, { topic: 't', details: false }).actions.map((a) => a.label), ['Open'], 'an option\'s words would say what the card is about')
})

test('a burst becomes a few pushes and one that counts the rest', () => {
  const items = Array.from({ length: 7 }, (_, n) => ({ type: 'done', key: `done:${n}`, title: `Job ${n}` }))
  const out = pushesOf(items, { topic: 't', details: true })
  assert.equal(out.length, 5)
  assert.match(out[4].message, /^3 more things/)
})

test('publishing sends the token as a header, never in the address, and says a refusal plainly', async () => {
  const seen = []
  const fetcher = async (url, init) => { seen.push({ url, init }); return new Response('{}', { status: 200 }) }
  await publish({ server: 'https://push.example.org', token: 'tk_1', topic: 't' }, { topic: 't', message: 'hi' }, { fetcher })
  assert.equal(seen[0].url, 'https://push.example.org/')
  assert.equal(seen[0].init.headers.Authorization, 'Bearer tk_1')
  assert.equal(JSON.parse(seen[0].init.body).topic, 't')
  const no = async () => new Response('{"error":"forbidden"}', { status: 403 })
  await assert.rejects(publish({ server: 'https://ntfy.sh', token: '', topic: 't' }, {}, { fetcher: no }), /access token/)
})

test('the watcher joins the live line while pushes are on, pushes only news, and leaves when turned off', async () => {
  const file = temp()
  writeNtfy(file, { on: true, details: true })
  let send = null
  let left = 0
  const join = (fn) => { send = fn; return () => { send = null; left += 1 } }
  const sent = []
  const fetcher = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}') }
  const watch = ntfyWatch({ file, join, fetcher, checkEvery: 60_000 })
  try {
    assert.equal(watch.on, true)
    send(JSON.stringify(liveView({ summary: summary() })))
    send(JSON.stringify(liveView({ summary: summary({ needsYou: [...summary().needsYou, { kind: 'approval', id: 'ap3', title: 'Buy a domain' }] }) })))
    await watch.flushed()
    assert.deepEqual(sent.map((p) => p.message), ['Buy a domain'])
    writeNtfy(file, { on: false })
    watch.check()
    assert.equal(watch.on, false)
    assert.equal(left, 1)
  } finally { watch.stop() }
})

test('the door keeps the ntfy settings for the owner and never gives the token back', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'door-ntfy-'))
  const sent = []
  const fetcher = async (url, init) => {
    if (String(url).startsWith('https://push.example.org')) { sent.push(JSON.parse(init.body)); return new Response('{}') }
    const at = new URL(url).pathname.replace(/^\/api/, '')
    const json = (v) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } })
    if (at === '/companies') return json([{ id: 'co', status: 'active' }])
    if (at === '/companies/co') return json({ name: 'Yard' })
    return json([])
  }
  const handler = phoneHandler({
    token: TOKEN, engine: { fetcher }, fetcher, sessions: async () => [], devices: path.join(folder, 'devices.json'), guard: folder, away: path.join(folder, 'away.json'),
    edge: path.join(folder, 'edge.json'), crew: path.join(folder, 'crew'), plans: async () => ({}), timers: async () => [], previews: path.join(folder, 'previews'),
    firstRunFile: path.join(folder, 'first-run.json'), throttle: { tool: '' }, ntfy: path.join(folder, 'ntfy.json'), tailnet: () => ({ address: '100.101.102.103:5288' }),
  })
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
  const saved = process.env.BOTYARD_REFUSE_BOTS
  process.env.BOTYARD_REFUSE_BOTS = 'off'
  try {
    assert.equal((await fetch(`${base}/v1/ntfy`)).status, 401)
    assert.equal((await (await fetch(`${base}/v1/ntfy`, { headers: auth })).json()).on, false)
    const res = await fetch(`${base}/v1/ntfy`, { method: 'POST', headers: auth, body: JSON.stringify({ on: true, server: 'https://push.example.org', topic: 'crew-pushes-01', token: 'tk_secret' }) })
    const view = await res.json()
    assert.equal(res.status, 200)
    assert.equal(view.subscribe.app, 'ntfy://push.example.org/crew-pushes-01')
    assert.equal(JSON.stringify(view).includes('tk_secret'), false)
    assert.equal((await fetch(`${base}/v1/ntfy`, { method: 'POST', headers: auth, body: JSON.stringify({ topic: 'a b' }) })).status, 400)
    assert.equal((await fetch(`${base}/v1/ntfy/test`, { method: 'POST', headers: auth, body: '{}' })).status, 200)
    assert.equal(sent[0].topic, 'crew-pushes-01')
    const hello = await (await fetch(`${base}/v1/hello`, { headers: auth })).json()
    assert.equal(hello.tailnet, '100.101.102.103:5288')
    assert.ok(hello.features.includes('ntfy'))
  } finally {
    if (saved === undefined) delete process.env.BOTYARD_REFUSE_BOTS
    else process.env.BOTYARD_REFUSE_BOTS = saved
    handler.stop()
    server.closeAllConnections?.()
    server.close()
  }
})

test('ntfyView of a file never written is off, on the public server, with nothing to subscribe to', () => {
  const v = ntfyView(temp())
  assert.equal(v.on, false)
  assert.equal(v.public, true)
  assert.equal(v.subscribe, null)
})
