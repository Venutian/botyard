/**
 * Standing rules for cards on the page and the phone: the server's view (lib/card-rules.mjs), the phone door's
 * and the page's endpoints (answer "always", try, list, remove), and what the page draws (card-rules-view.js).
 * The engine is a real store in this process; nothing here reads or writes a real home folder.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// The page's API reads its folders from the home: an empty one in a temp folder, named before anything is loaded.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'card-rules-page-'))
process.env.BOTYARD_HOME = path.join(HOME, 'home')
process.env.HOME = HOME
const { answer } = await import('../server/engine/api.mjs')
const { openStore } = await import('../server/engine/store.mjs')
const { createCard, createJob } = await import('../server/engine/write.mjs')
const { answerAlways, removeRule, rulesView, tryRule, tryWords, usedWords } = await import('../server/lib/card-rules.mjs')
const { digestView, shapeDigest } = await import('../server/lib/digest.mjs')
const { questionView } = await import('../server/lib/engine.mjs')
const { phoneHandler } = await import('../server/phone.mjs')
const { alwaysHtml, rulesHtml, tryHtml } = await import('../src/ui/card-rules-view.js')
const { digestHtml } = await import('../src/ui/digest-view.js')

const OWNER = { user: 'local-board' }
const TOKEN = 'a-test-token-that-is-long-enough-0123456789'
const yesNo = (title, kind) => ({ kind: 'request_confirmation', title, ...(kind ? { decisionKind: kind } : {}), payload: { prompt: title, acceptLabel: 'Yes, merge it', rejectLabel: 'No, wait' } })
const choice = (prompt, kind, options = ['Blue (recommended)', 'Red']) => ({ kind: 'ask_user_questions', title: prompt, ...(kind ? { decisionKind: kind } : {}), payload: { questions: [{ id: 'q', prompt, options: options.map((label, n) => ({ id: `o${n + 1}`, label })) }] } })

/** The page's own calls answered by a real engine store in this process. */
function yard() {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0, status: 'active' })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lighthouse', status: 'active' })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-rules-page-'))
  const asEngine = (method, url, body) => answer(store, { method, url, headers: {}, body: body || {} }, { dataDir, actor: OWNER })
  const fetcher = async (url, init = {}) => {
    const u = new URL(url)
    const out = asEngine(init.method || 'GET', u.pathname + u.search, init.body ? JSON.parse(init.body) : {})
    return new Response(JSON.stringify(out.body), { status: out.status })
  }
  const ask = (title, body, now = Date.now()) => createCard(store, createJob(store, 'co', { title, assigneeAgentId: 'b1', projectId: 'p1' }, { now, actor: OWNER }).id, body, { now, actor: { agent: 'b1' } })
  const cardOf = (id) => store.object('SELECT raw FROM cards WHERE id = ?', id)
  return { store, fetcher, ask, cardOf, dataDir, asEngine }
}

test('the words a screen prints: how often a rule was used, and what a try found', () => {
  assert.equal(usedWords({ uses: 0 }), 'Not used yet')
  assert.equal(usedWords({ uses: 1, lastUsedAt: '2026-11-25T09:00:00Z' }), 'Used once, on 25 Nov')
  assert.equal(usedWords({ uses: 4, lastUsedAt: '2026-11-25T09:00:00Z' }), 'Used 4 times, last on 25 Nov')
  assert.equal(tryWords({ count: 1, days: 30 }), 'It would have answered 1 card in the last 30 days.')
  assert.equal(tryWords({ count: 3, days: 30 }), 'It would have answered 3 cards in the last 30 days.')
  assert.equal(tryWords({ count: 0, days: 30 }), 'It would not have answered any card in the last 30 days.')
  const shaped = shapeDigest({ applied: [{ id: 'c', answer: 'Yes', by: 'rule', rule: { id: 'r', line: 'Merging finished work, from any bot, in any project: Yes' }, canReverse: true, reverseUntil: '2026-11-28T09:00:00Z' }] }, Date.parse('2026-11-25T09:00:00Z'))
  assert.equal(shaped.applied[0].line, 'Answered by your rule (Merging finished work, from any bot, in any project: Yes): Yes. Take back within 3 d.')
})

test('a card says whether it can get a rule: its kind for an ordinary card, nothing for one of the five or one kept for the owner', () => {
  assert.deepEqual(questionView({ id: 'c', ...yesNo('Merge the lamp branch?', 'merge') }).rule, { kind: 'merge', words: 'Merging finished work' })
  assert.deepEqual(questionView({ id: 'c', ...choice('Which colour for the lamp?') }).rule, { kind: 'other', words: 'Anything else' })
  assert.equal(questionView({ id: 'c', ...yesNo('Go on with the font?', 'money') }).rule, undefined)
  assert.equal(questionView({ id: 'c', ...yesNo('Buy the font licence for 49 EUR?', 'merge') }).rule, undefined, 'its words are about money')
  assert.equal(questionView({ id: 'c', ...yesNo('Send the note?', 'send'), ownerKind: 'must' }).rule, undefined)
})

test('through the engine: a rule is tried, saved with the answer, listed with its use, said in the digest, and removed', async () => {
  const { fetcher, ask, cardOf } = yard()
  const first = ask('Lamp', yesNo('Merge the lamp branch?', 'merge'))
  const from = { jobId: first.issueId, cardId: first.id, verb: 'accept', always: { bot: 'any', project: 'this' } }
  const tried = await tryRule(from, { fetcher })
  assert.deepEqual([tried.count, tried.line, tried.rule.line, tried.cards.map((c) => c.title)], [1, 'It would have answered 1 card in the last 30 days.', 'Merging finished work, from any bot, in Lighthouse: Yes', ['Merge the lamp branch?']])
  assert.deepEqual((await rulesView({ fetcher })).rules, [], 'a try saves nothing')
  assert.equal(cardOf(first.id).status, 'pending', 'and answers nothing')
  const done = await answerAlways(from, { fetcher })
  assert.deepEqual([done.ok, done.rule.kind, done.rule.used], [true, 'merge', 'Not used yet'])
  assert.equal(cardOf(first.id).status, 'accepted')
  const next = ask('Pier', yesNo('Merge the pier branch?', 'merge'))
  assert.equal(next.status, 'accepted')
  const listed = await rulesView({ fetcher })
  assert.deepEqual(listed.rules.map((r) => [r.line, r.uses, /^Used once, on \d+ \w+$/.test(r.used)]), [['Merging finished work, from any bot, in Lighthouse: Yes', 1, true]])
  assert.ok(listed.kinds.some((k) => k.id === 'money' && k.rule === false))
  const digest = await digestView({ fetcher })
  assert.deepEqual(digest.applied.map((a) => [a.id, a.by, a.canReverse]), [[next.id, 'rule', true]])
  assert.match(digest.applied[0].line, /^Answered by your rule \(Merging finished work, from any bot, in Lighthouse: Yes\): Yes, merge it\. Take back within 7 d\.$/)
  const after = await removeRule(listed.rules[0].id, { fetcher })
  assert.deepEqual(after.rules, [])
  assert.equal(ask('Buoy', yesNo('Merge the buoy branch?', 'merge')).status, 'pending')
  assert.equal(cardOf(next.id).status, 'accepted', 'what the rule answered stays answered')
  // What is asked is checked before the engine is.
  await assert.rejects(tryRule({ jobId: 'x', cardId: first.id, verb: 'accept' }, { fetcher }), /Say which card/)
  await assert.rejects(tryRule({ ...from, verb: 'maybe' }, { fetcher }), /Answer the card first/)
  await assert.rejects(answerAlways({ ...from, verb: 'respond', answers: [] }, { fetcher }), /Answer the question first/)
  await assert.rejects(removeRule('nope', { fetcher }), /Say which rule/)
})

test('one of the five is refused by the server, not only hidden on the page: the card is not answered and no rule is saved', async () => {
  const { fetcher, ask, cardOf } = yard()
  const spend = ask('Font', yesNo('Go on with the font?', 'money'))
  const from = { jobId: spend.issueId, cardId: spend.id, verb: 'accept', always: { bot: 'any', project: 'any' } }
  await assert.rejects(tryRule(from, { fetcher }), (err) => err.status === 403 && /No rule can answer a card about money/.test(err.message))
  await assert.rejects(answerAlways(from, { fetcher }), (err) => err.status === 403)
  assert.equal(cardOf(spend.id).status, 'pending')
  assert.deepEqual((await rulesView({ fetcher })).rules, [])
})

const serve = async (handler) => {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() }) }
}

test('the phone door: an answer with "always", a try, the list and a removal, each behind the phone\'s token', async () => {
  const { fetcher, ask, cardOf, dataDir } = yard()
  const first = ask('Lamp', choice('Which colour for the lamp?', 'choice'))
  const handler = phoneHandler({ token: TOKEN, engine: { fetcher }, sessions: async () => [], devices: path.join(dataDir, 'devices.json'), guard: dataDir, away: path.join(dataDir, 'away.json'), edge: path.join(dataDir, 'edge.json'), crew: path.join(dataDir, 'crew'), plans: async () => ({}), timers: async () => [], previews: path.join(dataDir, 'previews'), firstRunFile: path.join(dataDir, 'first-run.json') })
  const door = await serve(handler)
  const call = async (method, where, body, token = TOKEN) => {
    const res = await fetch(`${door.base}${where}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json() }
  }
  const saved = process.env.BOTYARD_REFUSE_BOTS
  process.env.BOTYARD_REFUSE_BOTS = 'off'
  try {
    assert.equal((await call('GET', '/v1/card-rules', null, '')).status, 401)
    assert.equal((await call('POST', '/v1/card-rules', { action: 'try' }, '')).status, 401)
    assert.deepEqual((await call('GET', '/v1/card-rules')).body.rules, [])
    const answers = [{ questionId: 'q', optionIds: ['o1'] }]
    const tried = await call('POST', '/v1/card-rules', { action: 'try', jobId: first.issueId, cardId: first.id, verb: 'respond', answers, always: { bot: 'this', project: 'any' } })
    assert.deepEqual([tried.status, tried.body.count, tried.body.days, tried.body.line, tried.body.rule.answerWords, tried.body.cards[0].answer], [200, 1, 30, 'It would have answered 1 card in the last 30 days.', 'The answer the bot recommends', 'Blue (recommended)'])
    assert.equal(cardOf(first.id).status, 'pending')
    const done = await call('POST', `/v1/jobs/${first.issueId}/questions/${first.id}/respond`, { answers, always: { bot: 'this', project: 'any' } })
    assert.deepEqual([done.status, done.body.ok, done.body.rule.kind, done.body.rule.bot, done.body.rule.project], [200, true, 'choice', 'Builder', ''])
    assert.equal(cardOf(first.id).status, 'answered')
    const next = ask('Pier', choice('Which wood for the pier?', 'choice', ['Oak', 'Pine (recommended)']))
    assert.deepEqual([next.status, next.result], ['answered', { answers: [{ questionId: 'q', optionIds: ['o2'] }] }])
    const listed = (await call('GET', '/v1/card-rules')).body
    assert.deepEqual(listed.rules.map((r) => [r.kind, r.uses]), [['choice', 1]])
    // The digest the phone shows says a rule answered it.
    assert.deepEqual((await call('GET', '/v1/digest')).body.applied.map((a) => [a.id, a.by, a.rule.id]), [[next.id, 'rule', listed.rules[0].id]])
    // One of the five: refused, and the card still waits.
    const spend = ask('Font', choice('Which font licence do we pay for?', 'money'))
    const refused = await call('POST', `/v1/jobs/${spend.issueId}/questions/${spend.id}/respond`, { answers, always: true })
    assert.deepEqual([refused.status, cardOf(spend.id).status], [403, 'pending'])
    assert.equal((await call('POST', '/v1/card-rules', { action: 'try', jobId: spend.issueId, cardId: spend.id, verb: 'respond', answers })).status, 403)
    // An answer without "always" goes the way it always did and saves no rule.
    assert.equal((await call('POST', `/v1/jobs/${spend.issueId}/questions/${spend.id}/respond`, { answers })).status, 200)
    assert.equal((await call('GET', '/v1/card-rules')).body.rules.length, 1)
    const gone = await call('POST', '/v1/card-rules', { action: 'remove', id: listed.rules[0].id })
    assert.deepEqual([gone.status, gone.body.rules], [200, []])
    assert.equal((await call('POST', '/v1/card-rules', { action: 'remove', id: listed.rules[0].id })).status, 404)
    assert.equal((await call('POST', '/v1/card-rules', { action: 'sing' })).status, 400)
    assert.equal(ask('Buoy', choice('Which rope for the buoy?', 'choice')).status, 'pending')
  } finally {
    if (saved === undefined) delete process.env.BOTYARD_REFUSE_BOTS; else process.env.BOTYARD_REFUSE_BOTS = saved
    await door.close()
  }
})

test('the page\'s API has the same four on /api/studio: answer with "always", try, list, remove', async () => {
  const { ask, cardOf, asEngine } = yard()
  // The engine the page's API talks to: the same store, answered over HTTP on this computer.
  const engine = await serve(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const out = asEngine(req.method, req.url, raw ? JSON.parse(raw) : {})
    res.writeHead(out.status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out.body))
  })
  const savedUrl = process.env.BOTYARD_API_URL
  const savedId = process.env.BOTYARD_ID
  process.env.BOTYARD_API_URL = engine.base
  process.env.BOTYARD_ID = 'co'
  const { apiMiddleware } = await import(`../server/api.mjs?card-rules-${Date.now()}`)
  const page = await serve((req, res) => apiMiddleware(req, res, null))
  const mine = { Origin: page.base.replace('127.0.0.1', 'localhost'), 'Content-Type': 'application/json' }
  const call = async (method, where, body, headers = mine) => {
    const res = await fetch(`${page.base}${where}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json() }
  }
  try {
    const first = ask('Lamp', yesNo('Merge the lamp branch?', 'merge'))
    assert.deepEqual((await call('GET', '/api/studio/card-rules')).body.rules, [])
    assert.equal((await call('POST', '/api/studio/card-rules', { action: 'try' }, { Origin: 'https://elsewhere.example', 'Content-Type': 'application/json' })).status, 403, 'only the page on this computer')
    const from = { jobId: first.issueId, cardId: first.id, verb: 'accept', always: { bot: 'any', project: 'any' } }
    const tried = await call('POST', '/api/studio/card-rules', { action: 'try', ...from })
    assert.deepEqual([tried.status, tried.body.count, tried.body.rule.line], [200, 1, 'Merging finished work, from any bot, in any project: Yes'])
    assert.equal(cardOf(first.id).status, 'pending')
    const done = await call('POST', '/api/studio/card', { chat: first.issueId, card: first.id, verb: 'accept', always: from.always })
    assert.deepEqual([done.status, done.body.ok, done.body.rule.kind], [200, true, 'merge'])
    assert.equal(ask('Pier', yesNo('Merge the pier branch?', 'merge')).status, 'accepted')
    const listed = (await call('GET', '/api/studio/card-rules')).body
    assert.deepEqual(listed.rules.map((r) => [r.kind, r.uses, r.used.startsWith('Used once')]), [['merge', 1, true]])
    const spend = ask('Font', yesNo('Go on with the font?', 'money'))
    const refused = await call('POST', '/api/studio/card', { chat: spend.issueId, card: spend.id, verb: 'accept', always: { bot: 'any', project: 'any' } })
    assert.deepEqual([refused.status, cardOf(spend.id).status], [403, 'pending'])
    const gone = await call('POST', '/api/studio/card-rules', { action: 'remove', id: listed.rules[0].id })
    assert.deepEqual([gone.status, gone.body.rules], [200, []])
    assert.equal((await call('POST', '/api/studio/card-rules', { action: 'sing' })).status, 400)
    assert.equal(ask('Buoy', yesNo('Merge the buoy branch?', 'merge')).status, 'pending')
  } finally {
    if (savedUrl === undefined) delete process.env.BOTYARD_API_URL; else process.env.BOTYARD_API_URL = savedUrl
    if (savedId === undefined) delete process.env.BOTYARD_ID; else process.env.BOTYARD_ID = savedId
    await page.close()
    await engine.close()
  }
})

test('what the page draws: "Always for this kind" on a card that may get a rule, the try before the save, and the list with Remove', () => {
  const confirm = { id: 'c1', kind: 'confirm', question: { accept: 'Yes, merge it', reject: 'No <wait>', rule: { kind: 'merge', words: 'Merging finished work' } } }
  const html = alwaysHtml(confirm)
  assert.match(html, /<summary>Always for this kind<\/summary>/)
  assert.match(html, /Kind: Merging finished work\./)
  assert.match(html, /data-always="try" data-as="accept">Always “Yes, merge it”/)
  assert.match(html, /data-as="reject">Always “No &lt;wait&gt;”/)
  assert.match(html, /name="always-bot"[\s\S]*name="always-project"/)
  assert.match(alwaysHtml({ id: 'c2', kind: 'choice', question: { items: [], rule: { kind: 'choice', words: 'A choice between ways to do the work' } } }), /data-as="respond">Always this answer/)
  // A card with no rule to offer (one of the five) has no such part.
  assert.equal(alwaysHtml({ id: 'c3', kind: 'confirm', question: { accept: 'Yes', reject: 'No' } }), '')
  assert.equal(alwaysHtml(null), '')
  // The try: the rule in words, the count, the newest titles, and only then the button that saves.
  const tried = tryHtml({ rule: { line: 'Merging finished work, from Builder, in any project: Yes' }, line: 'It would have answered 7 cards in the last 30 days.', count: 7, cards: [{ job: 'LH-7', title: 'Merge <seven>?', answer: 'Yes, merge it' }, { job: '', title: 'Merge six?', answer: 'Yes, merge it' }] })
  assert.match(tried, /The rule:<\/b> Merging finished work, from Builder, in any project: Yes/)
  assert.match(tried, /It would have answered 7 cards in the last 30 days\./)
  assert.match(tried, /LH-7 · Merge &lt;seven&gt;\? <small>answered: Yes, merge it<\/small>/)
  assert.match(tried, /and 5 more/)
  assert.ok(tried.indexOf('It would have answered') < tried.indexOf('data-always="save"'))
  assert.equal(tryHtml(null), '')
  // The list under Needs you.
  assert.equal(rulesHtml({ rules: [] }), '')
  assert.equal(rulesHtml(null), '')
  const list = rulesHtml({ rules: [{ id: 'r1', kindWords: 'Merging finished work', answerWords: 'Yes', bot: 'Builder', project: '', used: 'Used 4 times, last on 25 Nov' }] })
  assert.match(list, /<summary>Standing rules \(1\)<\/summary>/)
  assert.match(list, /From Builder, in any project\. Used 4 times, last on 25 Nov\./)
  assert.match(list, /data-act="rule-remove" data-rule="r1"/)
  // Decided for you says which answers a rule gave.
  const digest = digestHtml({ cards: [], applied: [{ id: 'c4', jobId: 'j4', job: 'LH-4', title: 'Merge the pier branch?', by: 'rule', line: 'Answered by your rule (…): Yes. Take back within 6 d.', canReverse: true }, { id: 'c5', jobId: 'j5', job: 'LH-5', title: 'Which size?', by: 'default', line: 'Applied by default: Small.', canReverse: true }] })
  assert.match(digest, /<span class="state ok">Answered by your rule<\/span> · LH-4/)
  assert.match(digest, /<span class="state ok">Applied by default<\/span> · LH-5/)
  assert.equal(digest.match(/data-act="digest-take-back"/g).length, 2)
})
