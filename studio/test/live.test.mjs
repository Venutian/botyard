/**
 * The phone's live line (lib/live.mjs): what it says, that one reader serves every phone and stops
 * when nobody listens, and the stream through a real door with a token.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { liveHub, liveView, serveLive } from '../server/lib/live.mjs'
import { phoneHandler } from '../server/phone.mjs'

const summary = {
  bots: [{ id: 'a', status: 'running' }, { id: 'b', status: 'idle' }, { id: 'c', status: 'running' }],
  needsYou: [
    { kind: 'approval', id: 'ap1', title: 'Hire a builder' },
    { kind: 'question', id: 'job1', title: 'Two questions', asks: [{ id: 'q1' }, { id: 'q2' }] },
    { kind: 'question', id: 'job2', title: 'Read already', read: true },
    { kind: 'blocked', id: 'job3', title: 'Blocked job' },
    { kind: 'approval', id: 'ap2', title: 'Archived', archived: true },
  ],
}
const questions = new Map([['job1', { questions: [
  { id: 'q1', kind: 'confirm', title: 'Ship it?', accept: 'Ship', reject: 'Hold' },
  { id: 'q2', kind: 'choice', title: 'Which colour?', items: [{ id: 'i1', multiple: false, options: [{ id: 'o1', label: 'Red' }, { id: 'o2', label: 'Blue' }] }] },
] }]])

test('the line counts who works and what waits, and lists each unread decision once by what it is', () => {
  const line = liveView({ summary, questions, pace: 'jog' })
  assert.equal(line.working, 2)
  assert.equal(line.waiting, 3, 'decisions only, as the app counts them: archived cards do not wait; read ones still do')
  assert.equal(line.pace, 'jog')
  assert.deepEqual(line.decisions.map((d) => d.key), ['approval:ap1', 'ask:q1', 'ask:q2'])
  assert.deepEqual(line.decisions[1], { key: 'ask:q1', kind: 'confirm', title: 'Ship it?', job: 'job1', id: 'q1', yes: 'Ship', no: 'Hold' })
  assert.deepEqual(line.decisions[2].options, [{ id: 'o1', label: 'Red' }, { id: 'o2', label: 'Blue' }])
  assert.equal(line.decisions[2].item, 'i1')
})

test('a choice with many options or many picks is opened in the app, and an unread question still buzzes', () => {
  const many = new Map([['job1', { questions: [{ id: 'q3', kind: 'choice', title: 'Pick', items: [{ id: 'i', multiple: true, options: [{ id: 'a', label: 'A' }] }] }] }]])
  const line = liveView({ summary: { needsYou: [summary.needsYou[1], { kind: 'question', id: 'job9', title: 'Not read yet' }] }, questions: many })
  assert.equal(line.decisions[0].options, undefined)
  assert.deepEqual(line.decisions[1], { key: 'question:job9', kind: 'choice', title: 'Not read yet', job: 'job9', id: '' })
})

test('one reader serves every listener, sends a line only when it changed, reads questions once per card, and stops when nobody listens', async () => {
  let reads = 0
  let asked = 0
  let current = summary
  const hub = liveHub({ summary: async () => { reads += 1; return current }, questionsOf: async (id) => { asked += 1; return questions.get(id) }, pace: async () => 'run', every: 60_000 })
  const a = []
  const b = []
  const leaveA = hub.join((line) => a.push(JSON.parse(line)))
  await new Promise((r) => setTimeout(r, 20))
  const leaveB = hub.join((line) => b.push(JSON.parse(line)))
  assert.equal(a.length, 1)
  assert.equal(b.length, 1, 'a late listener gets the current line at once')
  await hub.tick()
  assert.equal(a.length, 1, 'the same line is not sent twice')
  current = { ...summary, bots: [] }
  await hub.tick()
  assert.equal(a.length, 2)
  assert.equal(a[1].working, 0)
  assert.equal(asked, 1, 'the questions of an unchanged card are read once')
  leaveA()
  leaveB()
  assert.equal(hub.listening, 0)
  const before = reads
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(reads, before)
})

test('GET /v1/live streams events to a phone with a key, and refuses one without', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'door-live-'))
  const TOKEN = 'a'.repeat(40)
  const json = (body) => new Response(JSON.stringify(body), { status: 200 })
  const fetcher = async (url) => {
    const at = new URL(url).pathname.replace('/api', '')
    if (at === '/companies') return json([{ id: 'co', status: 'active' }])
    if (at === '/companies/co') return json({ name: 'Yard' })
    if (at === '/companies/co/approvals') return json([{ id: '11111111-2222-4333-8444-555555555555', type: 'hire', payload: { title: 'Hire a builder' } }])
    return json([])
  }
  const handler = phoneHandler({
    token: TOKEN, engine: { fetcher }, sessions: async () => [], devices: path.join(folder, 'devices.json'), guard: folder, away: path.join(folder, 'away.json'),
    edge: path.join(folder, 'edge.json'), crew: path.join(folder, 'crew'), plans: async () => ({}), timers: async () => [], previews: path.join(folder, 'previews'),
    firstRunFile: path.join(folder, 'first-run.json'), throttle: { tool: '' },
  })
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.equal((await fetch(`${base}/v1/live`)).status, 401)
    const res = await fetch(`${base}/v1/live`, { headers: { Authorization: `Bearer ${TOKEN}` } })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^text\/event-stream/)
    const reader = res.body.getReader()
    let text = ''
    while (!/data: /.test(text)) text += new TextDecoder().decode((await reader.read()).value)
    const line = JSON.parse(/data: (.*)\n/.exec(text)[1])
    assert.equal(line.decisions[0].key, 'approval:11111111-2222-4333-8444-555555555555')
    assert.equal(line.decisions[0].title, 'Hire a builder')
    await reader.cancel()
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
})

test('the stream pings between lines so a quiet one is not closed on the way', async () => {
  const hub = liveHub({ summary: async () => ({}), questionsOf: async () => null, pace: async () => '', every: 60_000 })
  const server = http.createServer((req, res) => serveLive(req, res, hub, { ping: 20 }))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`)
    const reader = res.body.getReader()
    let text = ''
    while (!/: ping/.test(text)) text += new TextDecoder().decode((await reader.read()).value)
    assert.match(text, /^retry: 3000/)
    await reader.cancel()
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
})

test('the live line reads the attention feed fresh each round, where the screens keep it for 20 s', async () => {
  const { studioSummary } = await import('../server/lib/engine.mjs')
  let reads = 0
  const json = (body) => new Response(JSON.stringify(body), { status: 200 })
  const fetcher = async (url) => {
    const at = new URL(url).pathname.replace('/api', '')
    if (at === '/companies') return json([{ id: 'co', status: 'active' }])
    if (at === '/companies/co') return json({ name: 'Yard' })
    if (at === '/companies/co/attention') { reads += 1; return json({ items: [] }) }
    return json([])
  }
  await studioSummary({ fetcher })
  await studioSummary({ fetcher })
  assert.equal(reads, 1, 'a screen is answered from the kept feed')
  await studioSummary({ fetcher, fresh: true })
  await studioSummary({ fetcher, fresh: true })
  assert.equal(reads, 3, 'the live line asks every round')
})
