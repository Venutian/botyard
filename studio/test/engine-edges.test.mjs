/**
 * The small paths around the edges: a bot's own questions about its job, made things, settings,
 * and what a Botyard does not have, which is said in plain words.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { issueToken } from '../server/engine/runner.mjs'

test('what a bot asks about its own work by itself is answered: its open jobs, a job\'s surroundings, what it waits on, taking and letting go', async () => {
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-edges-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body, headers = {}) => engine.handle({ method, url, body, headers })
  const ok = async (method, url, body, headers) => { const out = await call(method, url, body, headers); assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`); return out.body }
  const id = (await ok('GET', '/api/companies'))[0].id
  const project = await ok('POST', `/api/companies/${id}/projects`, { name: 'Game', description: 'GOAL: ship it' })
  const builder = await ok('POST', `/api/companies/${id}/agents`, { name: 'Bob', adapterType: 'claude_local' })
  const amy = await ok('POST', `/api/companies/${id}/agents`, { name: 'Amy', adapterType: 'claude_local' })
  const parent = await ok('POST', `/api/companies/${id}/issues`, { title: 'The whole feature', projectId: project.id })
  const first = await ok('POST', `/api/companies/${id}/issues`, { title: 'Part one', projectId: project.id, parentId: parent.id, assigneeAgentId: builder.id, priority: 'low' })
  const second = await ok('POST', `/api/companies/${id}/issues`, { title: 'Part two', projectId: project.id, parentId: parent.id, assigneeAgentId: builder.id, priority: 'high' })
  await ok('PATCH', `/api/issues/${second.id}`, { blockedByIssueIds: [first.id] })
  await ok('POST', `/api/companies/${id}/issues`, { title: 'Closed', assigneeAgentId: builder.id, status: 'done' })
  await ok('POST', `/api/issues/${first.id}/comments`, { body: 'Start with the door.' })
  const pass = (runId, botId, jobId) => { engine.store.put('runs', { id: runId, companyId: id, agentId: botId, issueId: jobId, status: 'running', createdAt: new Date().toISOString() }); return { authorization: `Bearer ${issueToken(engine.store, runId, botId)}` } }
  const asBob = pass('run-builder', builder.id, first.id)
  const asAmy = pass('run-amy', amy.id, parent.id)

  assert.equal((await call('GET', '/api/agents/me/inbox-lite')).status, 401, 'the owner has no "me"')
  const inbox = await ok('GET', '/api/agents/me/inbox-lite', undefined, asBob)
  assert.deepEqual(inbox.map((j) => j.title), ['Part two', 'Part one'], 'open jobs only, the most urgent first')
  assert.equal('ancestors' in inbox[0], false)
  assert.deepEqual(await ok('GET', '/api/agents/me/secrets', undefined, asBob), [])

  const context = await ok('GET', `/api/issues/${first.identifier}/heartbeat-context`, undefined, asBob)
  assert.equal(context.issue.title, 'Part one')
  assert.deepEqual(context.ancestors.map((a) => a.title), ['The whole feature'])
  assert.equal(context.project.description, 'GOAL: ship it')
  assert.equal(context.commentCursor.totalComments, 1)
  assert.deepEqual((await ok('GET', `/api/issues/${second.id}/blockers`, undefined, asBob)).map((b) => [b.identifier, b.status]), [[first.identifier, 'todo']])
  assert.deepEqual(await ok('GET', `/api/issues/${first.id}/recovery-actions`, undefined, asBob), [])

  assert.equal((await ok('POST', `/api/issues/${first.id}/checkout`, { agentId: builder.id }, asBob)).id, first.id, 'the engine took the job for the run already')
  assert.equal((await call('POST', `/api/issues/${first.id}/checkout`, { agentId: amy.id }, asAmy)).status, 409, 'not while another bot is on it')
  assert.equal((await ok('POST', `/api/issues/${first.id}/release`, {}, asBob)).id, first.id)

  // A thing made that is not a file: a pull request, noted on the job.
  const pr = await ok('POST', `/api/issues/${first.id}/work-products`, { type: 'pull_request', provider: 'github', title: 'Door opens', url: 'https://github.com/example/game/pull/7', status: 'open' }, asBob)
  assert.equal(pr.type, 'pull_request')
  assert.equal((await call('POST', `/api/issues/${first.id}/work-products`, { title: 'Bad link', url: 'javascript:alert(1)' }, asBob)).status, 400)
  assert.deepEqual((await ok('GET', `/api/issues/${first.id}/work-products`)).map((p) => p.title), ['Door opens'])
  assert.deepEqual((await ok('GET', `/api/issues/${first.id}`)).workProducts.map((p) => p.url), ['https://github.com/example/game/pull/7'])

  // A sign-in card (copied from the engine before) is answered with "no", once, and the bot is told.
  engine.store.put('cards', { id: 'card-1', companyId: id, issueId: first.id, kind: 'connection_intent', status: 'pending', title: 'Sign in to a service' }, { position: 0 })
  assert.equal((await call('POST', '/api/connection-intents/card-1/decline', { reason: 'Not this one' }, asBob)).status, 403)
  const said = await ok('POST', '/api/connection-intents/card-1/decline', { reason: 'Not this one' })
  assert.equal(said.status, 'rejected')
  assert.equal(said.result.reason, 'Not this one')
  assert.equal((await call('POST', '/api/connection-intents/card-1/decline', {})).status, 409)
  assert.equal((await call('POST', '/api/connection-intents/nope/decline', {})).status, 404)

  // Botyard's own few settings are kept; a bot cannot change them.
  assert.deepEqual(await ok('GET', '/api/instance/settings/experimental'), {})
  assert.deepEqual(await ok('PATCH', '/api/instance/settings/experimental', { enableApps: true }), { enableApps: true })
  assert.deepEqual(await ok('GET', '/api/instance/settings/experimental'), { enableApps: true })
  assert.equal((await call('PATCH', '/api/instance/settings/experimental', { enableApps: false }, asBob)).status, 403)
  assert.equal((await call('PATCH', '/api/instance/settings/experimental', { nested: { a: 1 } })).status, 400)
  assert.equal((await call('GET', '/api/instance/settings/unknown')).status, 404)

  // What a Botyard does not have is said in plain words, not "no such path".
  for (const [method, url, status, words] of [
    ['POST', '/api/approvals/x/approve', 404, /Approval not found/],
    ['POST', `/api/companies/${id}/invites`, 409, /one owner/],
    ['POST', '/api/invites/x/revoke', 404, /Invite not found/],
    ['GET', `/api/companies/${id}/skills/x`, 404, /Skill not found/],
    ['PATCH', `/api/companies/${id}/skills/x/files`, 404, /Skill not found/],
  ]) {
    const out = await call(method, url, {})
    assert.equal(out.status, status, url)
    assert.match(out.body.error, words)
  }
  await engine.stop()
})

test('a job that waited on another goes on when that one is done, and also when it is cancelled, told so', async () => {
  // A landing must not wait for ever on a job a ruling had closed as cancelled (its goal was already in main).
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-waits-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body, headers = {}) => engine.handle({ method, url, body, headers })
  const ok = async (method, url, body) => { const out = await call(method, url, body); assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`); return out.body }
  const id = (await ok('GET', '/api/companies'))[0].id
  const bot = await ok('POST', `/api/companies/${id}/agents`, { name: 'Bob', adapterType: 'claude_local' })
  const make = (title) => ok('POST', `/api/companies/${id}/issues`, { title, assigneeAgentId: bot.id })
  const [first, second, third, fourth] = [await make('One'), await make('Two'), await make('Three'), await make('Four')]
  await ok('PATCH', `/api/issues/${second.id}`, { blockedByIssueIds: [first.id], status: 'blocked' })
  await ok('PATCH', `/api/issues/${fourth.id}`, { blockedByIssueIds: [third.id], status: 'blocked' })

  await ok('PATCH', `/api/issues/${first.id}`, { status: 'done' })
  const afterDone = await ok('GET', `/api/issues/${second.id}`)
  assert.deepEqual([afterDone.status, afterDone.blockedBy.length], ['todo', 0])

  await ok('PATCH', `/api/issues/${third.id}`, { status: 'cancelled' })
  const afterCancel = await ok('GET', `/api/issues/${fourth.id}`)
  assert.deepEqual([afterCancel.status, afterCancel.blockedBy.length], ['todo', 0], 'a cancelled job will never be done: the one that waited goes on')
  const said = (await ok('GET', `/api/issues/${fourth.id}/comments`)).map((c) => c.body).join('\n')
  assert.match(said, /was cancelled: it will not be finished/)
  await engine.stop()
})

test('a job put aside in the backlog, or in review, is released from closed jobs too, and stays where it is with no wake', async () => {
  const { blockerSweeper } = await import('../server/engine/write.mjs')
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-backlog-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body) => engine.handle({ method, url, body, headers: {} })
  const ok = async (method, url, body) => { const out = await call(method, url, body); assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`); return out.body }
  const id = (await ok('GET', '/api/companies'))[0].id
  const bot = await ok('POST', `/api/companies/${id}/agents`, { name: 'Bob', adapterType: 'claude_local' })
  const make = (title, status = 'backlog') => ok('POST', `/api/companies/${id}/issues`, { title, status, assigneeAgentId: bot.id })
  const [done, cancelled, one, two] = [await make('Done later', 'todo'), await make('Cancelled later', 'todo'), await make('Open one', 'todo'), await make('Open two', 'todo')]
  const waits = { done: await make('Waits on done'), cancelled: await make('Waits on cancelled'), mixed: await make('Waits on both'), review: await make('In review', 'in_review') }
  await ok('PATCH', `/api/issues/${waits.done.id}`, { blockedByIssueIds: [done.id] })
  await ok('PATCH', `/api/issues/${waits.cancelled.id}`, { blockedByIssueIds: [cancelled.id] })
  await ok('PATCH', `/api/issues/${waits.mixed.id}`, { blockedByIssueIds: [done.id, one.id] })
  await ok('PATCH', `/api/issues/${waits.review.id}`, { blockedByIssueIds: [done.id] })
  await ok('PATCH', `/api/issues/${one.id}`, { status: 'in_progress' })

  const store = engine.store
  const row = (j) => store.object('SELECT raw FROM jobs WHERE id = ?', j.id)
  const wakes = () => store.objects('SELECT raw FROM wakes').filter((w) => Object.values(waits).some((j) => j.id === w.payload?.issueId)).length
  const comments = async (j) => (await ok('GET', `/api/issues/${j.id}/comments`)).map((c) => c.body).join('\n')
  const listed = async (j) => (await ok('GET', `/api/companies/${id}/issues`)).find((r) => r.id === j.id).blockedBy.map((b) => [b.id, b.status])
  const before = wakes()

  await ok('PATCH', `/api/issues/${done.id}`, { status: 'done' })
  await ok('PATCH', `/api/issues/${cancelled.id}`, { status: 'cancelled' })
  assert.deepEqual([row(waits.done).status, await listed(waits.done)], ['backlog', []])
  assert.deepEqual([row(waits.cancelled).status, await listed(waits.cancelled)], ['backlog', []])
  assert.match(await comments(waits.cancelled), /was cancelled: it will not be finished/)
  assert.deepEqual([row(waits.mixed).status, await listed(waits.mixed)], ['backlog', [[one.id, 'in_progress']]], 'the one that stays says how it stands today')
  assert.deepEqual([row(waits.review).status, await listed(waits.review)], ['in_review', []])
  assert.equal(wakes(), before, 'nobody is woken for a job put aside')

  // Linked before the fix: closed jobs still listed as they stood when the link was made.
  const stale = (j) => ({ id: j.id, identifier: j.identifier, title: j.title, status: 'in_progress' })
  store.put('jobs', { ...row(waits.done), blockedBy: [stale(done)] })
  store.put('jobs', { ...row(waits.cancelled), blockedBy: [stale(cancelled)] })
  store.put('jobs', { ...row(waits.mixed), blockedBy: [stale(done), { ...stale(two), status: 'todo' }] })
  store.put('jobs', { ...row(waits.review), blockedBy: [stale(done)] })
  store.put('jobs', { ...row(two), status: 'blocked' })
  assert.deepEqual(blockerSweeper({ every: 0 })(store).sort(), Object.values(waits).map((j) => j.identifier).sort())
  assert.deepEqual([await listed(waits.done), await listed(waits.cancelled), await listed(waits.review)], [[], [], []])
  assert.deepEqual(await listed(waits.mixed), [[two.id, 'blocked']])
  assert.deepEqual(Object.values(waits).map((j) => row(j).status), ['backlog', 'backlog', 'backlog', 'in_review'])
  assert.equal(wakes(), before, 'the sweep wakes nobody for a job put aside either')
  await engine.stop()
})

test('the sweep releases a job left waiting on a job that is already closed', async () => {
  const { blockerSweeper } = await import('../server/engine/write.mjs')
  const engine = await startEngine({ dataDir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-sweep-')), 'data'), runs: false, log: () => {} })
  const call = (method, url, body) => engine.handle({ method, url, body, headers: {} })
  const ok = async (method, url, body) => { const out = await call(method, url, body); assert.ok(out.status < 300, `${method} ${url} → ${out.status}`); return out.body }
  const id = (await ok('GET', '/api/companies'))[0].id
  const make = (title) => ok('POST', `/api/companies/${id}/issues`, { title })
  const [closedOne, openOne, waits, waitsOnBoth] = [await make('Closed'), await make('Open'), await make('Waits'), await make('Waits on both')]
  const store = engine.store
  const row = (j) => store.object('SELECT raw FROM jobs WHERE id = ?', j.id)
  // As a missed release leaves it: the blocker is closed in the store, the waiting job still lists it as open.
  store.put('jobs', { ...row(closedOne), status: 'cancelled' })
  const stale = (j) => ({ id: j.id, identifier: j.identifier, title: j.title, status: 'in_progress' })
  store.put('jobs', { ...row(waits), status: 'blocked', blockedBy: [stale(closedOne)] })
  store.put('jobs', { ...row(waitsOnBoth), status: 'blocked', blockedBy: [stale(closedOne), stale(openOne)] })
  const sweep = blockerSweeper({ every: 0 })
  assert.deepEqual(sweep(store).sort(), [waits.identifier, waitsOnBoth.identifier].sort())
  assert.deepEqual([row(waits).status, row(waits).blockedBy.length], ['todo', 0])
  assert.deepEqual([row(waitsOnBoth).status, row(waitsOnBoth).blockedBy.map((b) => b.id)], ['blocked', [openOne.id]], 'still waits on the open one')
  assert.deepEqual(sweep(store), [], 'nothing left to release')
  await engine.stop()
})
