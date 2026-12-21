/**
 * What a run would cost at list price (server/engine/prices.mjs, docs/prices.md): the price table, the
 * pricing of a run, the sums, a model the table does not have, the booking of a run, the pass over a
 * store's old rows, and the engine's answers. Equivalent cost throughout: the billed amount stays 0.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { finishRun } from '../server/engine/runner.mjs'
import { runLogsDir } from '../server/engine/names.mjs'
import { costs } from '../server/engine/read.mjs'
import { costSummary } from '../server/engine/read-more.mjs'
import { costOfJobs } from '../server/engine/tracks.mjs'
import { costOf } from '../server/lib/tracks.mjs'
import { LIST_NOTE, addList, listByRun, listCost, listDollars, listOfJobs, listOfRuns, listShort, listText, listView, ownPricesFile, priceOf, priceStore, readPrices, sumList } from '../server/engine/prices.mjs'

const CO = 'co-1'
const TABLE = readPrices()

/** A price table from rows written here, with the owner's rows first when given. */
const tableOf = (models, own = null) => readPrices({
  dataDir: own ? '/home' : '', shipped: 'shipped',
  read: (file) => {
    if (file === 'shipped') return JSON.stringify({ checked: '2026-12-01', models })
    if (own && file === ownPricesFile('/home')) return typeof own === 'string' ? own : JSON.stringify({ models: own })
    throw new Error('no such file')
  },
})

// ── the table ─────────────────────────────────────────────────────────────────────────

test('the shipped table reads whole: every row has a model to match, a price or free, the date it was checked and where', () => {
  assert.deepEqual(TABLE.problems, [])
  assert.match(TABLE.checked, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(TABLE.rows.length >= 20)
  for (const row of TABLE.rows) {
    assert.ok(row.match.length, row.name)
    assert.match(row.checked, /^\d{4}-\d{2}-\d{2}$/, `${row.name} says when its price was checked`)
    assert.match(row.source, /^https:\/\//, `${row.name} says where its price was read`)
    for (const p of row.periods) for (const k of ['input', 'cachedInput', 'output']) assert.ok(Number.isFinite(p[k]) && p[k] >= 0, `${row.name} ${k}`)
    if (!row.free) assert.ok(row.periods[0].input > 0 && row.periods[0].output > 0, `${row.name} is priced or marked free`)
  }
  const raw = JSON.parse(fs.readFileSync(new URL('../server/engine/prices.json', import.meta.url), 'utf8'))
  assert.equal(raw.currency, 'USD')
  assert.equal(raw.models.length, TABLE.rows.length, 'no row of the shipped file is left out')
})

test('a model is found by its id as the usage rows name it, and the most exact row wins', () => {
  const price = (model, at) => { const p = priceOf(TABLE, model, at); return p && (p.free ? 'free' : [p.input, p.cachedInput, p.output]) }
  assert.deepEqual(price('claude-opus-5-6'), [4, 0.2, 20])
  assert.deepEqual(price('claude-sonnet-5-6'), [2, 0.1, 10])
  assert.deepEqual(price('claude-opus-5-5'), [4, 0.2, 20])
  assert.deepEqual(price('claude-opus-5'), [5, 0.5, 25], 'Opus 5 is not Opus 5.5')
  assert.deepEqual(price('claude-sonnet-5-5'), [2, 0.1, 10])
  assert.deepEqual(price('claude-haiku-5-5'), [0.1, 0.01, 0.5])
  assert.deepEqual(price('claude-fable-5-2'), [8, 0.2, 40])
  assert.deepEqual(price('claude-fable-5'), [10, 1, 50])
  assert.deepEqual(price('claude-opus-4-6-thinking'), [5, 0.5, 25], 'a tool\'s suffix on the id')
  assert.deepEqual(price('GPT-6-Luna'), [0.1, 0.01, 0.5], 'whatever the letters\' case')
  assert.deepEqual(price('gpt-6.1-sol'), [2, 0.1, 10])
  assert.deepEqual(price('gemini-3.8-flash-high'), [0.75, 0.075, 3.75])
  assert.deepEqual(price('cloudflare-workers-ai/@cf/qwen/qwen3.8-27b'), [0.45, 0.45, 3.2])
  for (const free of ['openrouter/baidu/ernie-5.5-flash-preview:free', 'kilo/nvidia/nemotron-3.5-super-vl:free', 'opencode/deepseek-v4.1-flash-free', 'opencode/big-pickle', 'nvidia/stepfun-ai/step-5-preview']) assert.equal(price(free), 'free', free)
  for (const none of ['hyperbolic/deepseek-v4.1-flash', 'auto', 'unknown', '', null, 'opencode/glm-5.3-flash']) assert.equal(price(none), null, String(none))
  assert.equal(priceOf(TABLE, 'claude-opus-5-5').checked, TABLE.rows.find((r) => r.name === 'Claude Opus 5.5').checked)
})

test('a price change the vendor announced holds from its date on', () => {
  assert.deepEqual([priceOf(TABLE, 'gemini-3.8-flash', '2026-12-31T23:00:00.000Z').input, priceOf(TABLE, 'gemini-3.8-flash', '2027-01-01T00:00:00.000Z').input], [0.75, 1.5])
  const table = tableOf([{ name: 'M', match: ['m'], input: 1, cachedInput: 0.1, output: 2, then: [{ from: '2027-03-01', input: 3, cachedInput: 0.3, output: 6 }, { from: '2027-02-01', input: 2, cachedInput: 0.2, output: 4 }] }])
  assert.deepEqual(['2027-01-31', '2027-02-01', '2027-02-28', '2027-03-01', ''].map((at) => priceOf(table, 'm', at).output), [2, 4, 4, 6, 2])
})

test('the owner\'s rows win over the shipped ones, and add models the shipped table does not have', () => {
  const shipped = [{ name: 'Shipped', match: ['big-model*'], input: 4, cachedInput: 0.4, output: 20 }]
  const table = tableOf(shipped, [{ name: 'Mine', match: ['big-*'], input: 1, cachedInput: 0.1, output: 5, checked: '2026-12-09' }, { name: 'Local', match: ['ollama/*'], free: true }])
  assert.deepEqual([priceOf(table, 'big-model-2').name, priceOf(table, 'big-model-2').output, priceOf(table, 'big-model-2').checked, priceOf(table, 'big-model-2').own], ['Mine', 5, '2026-12-09', true], 'the owner\'s row wins even when the shipped one fits more exactly')
  assert.equal(priceOf(table, 'ollama/qwen').free, true)
  assert.equal(priceOf(tableOf(shipped), 'big-model-2').name, 'Shipped')
  assert.equal(priceOf(tableOf(shipped, []), 'big-model-2').name, 'Shipped', 'an owner\'s file with no rows changes nothing')
})

test('a row that cannot be read is left out and named; the rest of the table still prices', () => {
  const table = tableOf([
    { name: 'Good', match: ['good'], input: 1, cachedInput: 0.1, output: 2 },
    { name: 'No model', input: 1, cachedInput: 0.1, output: 2 },
    { name: 'No price', match: ['half'], input: 1 },
    { name: 'Text price', match: ['text'], input: '1', cachedInput: 0.1, output: 2 },
    { name: 'Minus', match: ['minus'], input: -1, cachedInput: 0.1, output: 2 },
    { name: 'Bad change', match: ['change'], input: 1, cachedInput: 0.1, output: 2, then: [{ from: 'soon', input: 2, cachedInput: 0.2, output: 4 }] },
  ], 'not json')
  assert.equal(table.rows.length, 1)
  assert.equal(table.problems.length, 6)
  assert.match(table.problems[0], /config\/prices\.json: not JSON/)
  assert.match(table.problems.join('\n'), /"No model" names no model/)
  assert.match(table.problems.join('\n'), /"No price" needs input, cachedInput and output/)
  assert.equal(priceOf(table, 'good').output, 2)
  for (const left of ['half', 'text', 'minus', 'change']) assert.equal(priceOf(table, left), null, `${left} is not priced by a broken row`)
  // A shipped file that is gone is a problem said in words, not a crash where a run is booked.
  assert.match(readPrices({ shipped: 'gone', read: () => { throw new Error('ENOENT') } }).problems[0], /cannot be read/)
})

// ── pricing a run ─────────────────────────────────────────────────────────────────────

test('the table prices a run: each kind of token at its price per million, to a hundredth of a cent', () => {
  // 50,288 × $0.10 + 3,022,848 × $0.01 + 20,171 × $0.50 per million = $0.04534278.
  assert.deepEqual(listCost({ model: 'gpt-6-luna', inputTokens: 50_288, cachedInputTokens: 3_022_848, outputTokens: 20_171, costUsd: null }, TABLE, '2026-12-11T17:31:45.577Z'),
    { listStatus: 'priced', listCents: '4.5343', listBasis: 'table', listChecked: priceOf(TABLE, 'gpt-6-luna').checked })
  assert.equal(listCost({ model: 'claude-opus-5-5', inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000 }, TABLE).listCents, '2420')
  assert.equal(listCost({ model: 'claude-opus-5-5', inputTokens: 1 }, TABLE).listCents, '0.0004')
  assert.equal(listCost({ model: 'claude-sonnet-5-5', inputTokens: 1_500_000, outputTokens: 10 }, TABLE).listCents, '300.01')
  // The same tokens cost more once the announced price holds.
  const flash = { model: 'gemini-3.8-flash', inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1_000_000 }
  assert.deepEqual([listCost(flash, TABLE, '2026-12-11T00:00:00Z').listCents, listCost(flash, TABLE, '2027-01-02T00:00:00Z').listCents], ['450', '900'])
})

test('where the tool printed the run\'s cost at list price itself, that figure is the run\'s', () => {
  // A live Claude Code run of 11 Dec 2026: 40 input, 41,931 written to the one-hour cache, 805,736 read from cache, 8,193 out.
  // The tool said $0.6606152; the same four counts at Anthropic's list prices ($4, $8, $0.20, $20) come to exactly that.
  assert.equal((40 * 4 + 41_931 * 8 + 805_736 * 0.2 + 8_193 * 20) / 1e6, 0.6606152)
  const run = { model: 'claude-opus-5-5', inputTokens: 41_971, cachedInputTokens: 805_736, outputTokens: 8_193, costUsd: 0.6606152 }
  assert.deepEqual(listCost(run, TABLE), { listStatus: 'priced', listCents: '66.0615', listBasis: 'tool', listChecked: null })
  // Without it (a run cut before its closing line) the table prices the tokens it has: cache writes at the input price, a floor.
  assert.deepEqual([listCost({ ...run, costUsd: null }, TABLE).listBasis, listCost({ ...run, costUsd: null }, TABLE).listCents], ['table', '49.2891'])
  // The tool's figure holds even for a model the table does not have.
  assert.equal(listCost({ model: 'claude-next', inputTokens: 5, costUsd: 0.02 }, TABLE).listCents, '2')
  for (const none of [0, null, undefined, NaN, -1, '']) assert.equal(listCost({ model: 'gpt-6-luna', inputTokens: 1_000_000, costUsd: none }, TABLE).listBasis, 'table', String(none))
})

test('a free model costs nothing and says free; a model with no price is not priced, never 0', () => {
  assert.deepEqual(listCost({ model: 'opencode/big-pickle', inputTokens: 9_000_000, outputTokens: 400_000 }, TABLE), { listStatus: 'free', listCents: '0', listBasis: 'table', listChecked: priceOf(TABLE, 'opencode/big-pickle').checked })
  assert.deepEqual(listCost({ model: 'hyperbolic/deepseek-v4.1-flash', inputTokens: 700_000, outputTokens: 59_000 }, TABLE), { listStatus: 'unpriced', listCents: null, listBasis: null, listChecked: null })
  assert.equal(listCost({ model: '', inputTokens: 5 }, TABLE).listStatus, 'unpriced')
  // A row that used nothing costs nothing, whatever its model is called.
  assert.deepEqual([listCost({ model: 'unknown' }, TABLE).listStatus, listCost({ model: 'unknown' }, TABLE).listCents], ['priced', '0'])
})

// ── the sums ──────────────────────────────────────────────────────────────────────────

const ROWS = [
  { list_status: 'priced', list_cents: '66.0615', model: 'claude-opus-5-5' },
  { list_status: 'priced', list_cents: '4.5343', model: 'gpt-6-luna' },
  { list_status: 'free', list_cents: '0', model: 'opencode/big-pickle' },
  { list_status: 'unpriced', list_cents: null, model: 'auto' },
  { list_status: 'unpriced', list_cents: null, model: 'auto' },
  { list_status: 'unpriced', list_cents: null, model: 'hyperbolic/deepseek-v4.1-flash' },
  { list_status: null, list_cents: null, model: 'claude-sonnet-5-5' },
]

test('rows add up exactly; an unpriced model is named with its runs; a row from before prices waits', () => {
  const sum = sumList(ROWS)
  assert.deepEqual(sum, { cents: 70.5958, priced: 2, free: 1, unpriced: [{ model: 'auto', runs: 2 }, { model: 'hyperbolic/deepseek-v4.1-flash', runs: 1 }], waiting: 1 })
  assert.equal(listText(sum), '$0.71 at list price; not priced: auto (2 runs), hyperbolic/deepseek-v4.1-flash; 1 run not priced yet')
  assert.equal(listShort(sum), '$0.71, not priced: auto, hyperbolic/deepseek-v4.1-flash')
  // Ten thousand rows of a tenth of a cent are ten dollars, to the last digit.
  assert.equal(sumList(Array.from({ length: 10_000 }, () => ({ list_status: 'priced', list_cents: '0.1' }))).cents, 1000)
  assert.deepEqual(sumList([]), { cents: 0, priced: 0, free: 0, unpriced: [], waiting: 0 })
})

test('two sums add into one, and nothing added to nothing is nothing', () => {
  const both = addList(sumList(ROWS.slice(0, 4)), sumList(ROWS.slice(4)))
  assert.deepEqual(both, sumList(ROWS))
  assert.deepEqual(addList(null, sumList(ROWS)), sumList(ROWS))
  assert.deepEqual(addList(null, null), sumList([]))
  assert.deepEqual(addList(undefined, { cents: 1.5, priced: 1 }), { cents: 1.5, priced: 1, free: 0, unpriced: [], waiting: 0 })
})

test('the words say list price, name what is not priced, and never show an unpriced model as $0', () => {
  assert.equal(listText(sumList([ROWS[0]])), '$0.66 at list price')
  assert.equal(listText(sumList([ROWS[2]])), 'free models, $0 at list price')
  assert.equal(listText(sumList([ROWS[3]])), 'not priced: auto')
  assert.equal(listShort(sumList([ROWS[3]])), 'not priced: auto')
  assert.doesNotMatch(listText(sumList(ROWS.slice(3, 6))), /\$/, 'no dollar figure when nothing was priced')
  assert.equal(listText(sumList([{ list_status: 'priced', list_cents: '0.0004' }])), 'under $0.01 at list price')
  assert.equal(listText(sumList([{ list_status: 'priced', list_cents: '0' }])), '$0 at list price')
  assert.equal(listText(sumList([])), '')
  assert.equal(listText(null), '')
  assert.deepEqual([listDollars(123_456.7), listDollars(0.4), listDollars(0)], ['$1,234.57', 'under $0.01', '$0'])
  assert.deepEqual([listView(null).text, listView(null).short, listView(sumList([ROWS[0]])).short], ['', '', '$0.66'])
  assert.match(LIST_NOTE, /not money spent/)
})

// ── booked, and added up from the store ───────────────────────────────────────────────

const usageRow = (id, runId, jobId, model, tokens, extra = {}) => ({ id, companyId: CO, heartbeatRunId: runId, agentId: extra.agentId || 'bot-1', issueId: jobId, projectId: extra.projectId ?? null, provider: extra.provider || 'openai', biller: 'x', billingType: 'subscription_included', model, costStatus: 'unpriced', inputTokens: tokens[0], cachedInputTokens: tokens[1], outputTokens: tokens[2], costCents: 0, occurredAt: extra.at || '2026-12-10T10:00:00.000Z', ...(extra.list || {}) })
const runRow = (id, jobId, usageJson, startedAt = '2026-12-10T09:00:00.000Z') => ({ id, companyId: CO, agentId: 'bot-1', issueId: jobId, status: 'succeeded', createdAt: startedAt, startedAt, finishedAt: startedAt, updatedAt: startedAt, usageJson })

test('a finished run is booked with its list price beside a billed amount of nothing', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-prices-'))
  const store = openStore(':memory:')
  fs.mkdirSync(runLogsDir(dataDir), { recursive: true })
  const book = (id, agent, lines) => {
    store.put('agents', { id: agent.id, companyId: CO, name: agent.id, adapterType: agent.adapterType, createdAt: '2026-12-10T00:00:00.000Z' })
    fs.writeFileSync(path.join(runLogsDir(dataDir), `${id}.ndjson`), `${JSON.stringify({ stream: 'stdout', chunk: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n` })}\n`)
    const made = { id, companyId: CO, agentId: agent.id, issueId: 'job-1', status: 'running', createdAt: '2026-12-10T09:00:00.000Z', updatedAt: '2026-12-10T09:00:00.000Z', sessionIdBefore: null, logRef: `${id}.ndjson`, contextSnapshot: {} }
    store.put('runs', made)
    finishRun(store, made, { exitCode: 0 }, { dataDir, now: Date.parse('2026-12-10T09:30:00.000Z') })
    return store.object('SELECT raw FROM usage WHERE run_id = ?', id)
  }
  const claude = book('r-claude', { id: 'claude-bot', adapterType: 'claude_local' }, [
    { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5' },
    { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 's1', usage: { input_tokens: 40, cache_creation_input_tokens: 41_931, cache_read_input_tokens: 805_736, output_tokens: 8_193 }, total_cost_usd: 0.6606152 },
  ])
  assert.deepEqual([claude.listStatus, claude.listCents, claude.listBasis], ['priced', '66.0615', 'tool'])
  assert.deepEqual([claude.costCents, claude.costStatus, claude.billingType], [0, 'unpriced', 'subscription_included'], 'nothing was billed, and the row still says so')

  const codex = book('r-codex', { id: 'codex-bot', adapterType: 'codex_local' }, [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'turn.completed', model: 'gpt-6-luna', usage: { input_tokens: 3_073_136, cached_input_tokens: 3_022_848, output_tokens: 20_171 } },
  ])
  assert.deepEqual([codex.model, codex.inputTokens, codex.listStatus, codex.listCents, codex.listBasis, codex.costCents], ['gpt-6-luna', 50_288, 'priced', '4.5343', 'table', 0])
  assert.equal(codex.listChecked, priceOf(TABLE, 'gpt-6-luna').checked)

  const free = book('r-free', { id: 'free-bot', adapterType: 'opencode_local' }, [
    { type: 'model', model: 'opencode/big-pickle' },
    { type: 'step_finish', part: { tokens: { input: 5000, output: 300, cache: { read: 90_000 } }, reason: 'stop' } },
  ])
  assert.deepEqual([free.listStatus, free.listCents], ['free', '0'])

  const unknown = book('r-unknown', { id: 'other-bot', adapterType: 'opencode_local' }, [
    { type: 'model', model: 'hyperbolic/deepseek-v4.1-flash' },
    { type: 'step_finish', part: { tokens: { input: 5000, output: 300 }, reason: 'stop' } },
  ])
  assert.deepEqual([unknown.listStatus, unknown.listCents], ['unpriced', null])

  // The owner's own row prices the model the shipped table does not have, from the next run on.
  fs.mkdirSync(path.dirname(ownPricesFile(dataDir)), { recursive: true })
  fs.writeFileSync(ownPricesFile(dataDir), JSON.stringify({ models: [{ name: 'DeepSeek on Hyperbolic', match: ['hyperbolic/deepseek-v4.1-flash'], input: 1, cachedInput: 1, output: 2, checked: '2026-12-10' }] }))
  const mine = book('r-mine', { id: 'other-bot', adapterType: 'opencode_local' }, [
    { type: 'model', model: 'hyperbolic/deepseek-v4.1-flash' },
    { type: 'step_finish', part: { tokens: { input: 5000, output: 300 }, reason: 'stop' } },
  ])
  assert.deepEqual([mine.listStatus, mine.listCents, mine.listChecked], ['priced', '0.56', '2026-12-10'])

  // One run, as its page gets it; several, as one sum; the job they are on.
  assert.deepEqual(listByRun(store, ['r-claude', 'r-unknown', 'nothing']).get('r-unknown'), { cents: 0, priced: 0, free: 0, unpriced: [{ model: 'hyperbolic/deepseek-v4.1-flash', runs: 1 }], waiting: 0 })
  assert.equal(listByRun(store, ['r-claude', 'nothing']).has('nothing'), false)
  assert.equal(listText(listOfRuns(store, ['r-claude', 'r-codex', 'r-free', 'r-unknown'])), '$0.71 at list price; not priced: hyperbolic/deepseek-v4.1-flash')
  assert.equal(listOfJobs(store, ['job-1']).cents, 71.1558)
  fs.rmSync(dataDir, { recursive: true, force: true })
})

/** A store with a job, its check under it, and usage rows already priced. */
function pricedStore() {
  const store = openStore(':memory:')
  const put = (table, row) => store.put(table, row)
  put('company', { id: CO, name: 'Yard', issuePrefix: 'LH', updatedAt: '2026-12-01T00:00:00.000Z' })
  put('agents', { id: 'bot-1', companyId: CO, name: 'Builder', createdAt: '2026-12-01T00:00:00.000Z' })
  put('agents', { id: 'bot-2', companyId: CO, name: 'Checker', createdAt: '2026-12-01T00:00:00.000Z' })
  put('projects', { id: 'p-1', companyId: CO, name: 'Lighthouse', createdAt: '2026-12-01T00:00:00.000Z' })
  put('jobs', { id: 'job-1', companyId: CO, identifier: 'LH-1', title: 'Build', projectId: 'p-1', status: 'done', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z' })
  put('jobs', { id: 'job-2', companyId: CO, identifier: 'LH-2', title: 'Check', parentId: 'job-1', projectId: 'p-1', status: 'done', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z' })
  put('runs', runRow('r1', 'job-1', { model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 5, costUsd: 1.5 }, '2026-12-10T09:00:00.000Z'))
  put('runs', runRow('r2', 'job-1', { model: 'gpt-6-luna', inputTokens: 10, outputTokens: 5 }, '2026-12-10T11:00:00.000Z'))
  put('runs', runRow('r3', 'job-2', { model: 'auto', inputTokens: 10, outputTokens: 5 }, '2026-12-10T10:00:00.000Z'))
  put('usage', usageRow('u1', 'r1', 'job-1', 'claude-opus-5-5', [10, 0, 5], { projectId: 'p-1', provider: 'anthropic', list: { listStatus: 'priced', listCents: '150', listBasis: 'tool' } }))
  put('usage', usageRow('u2', 'r2', 'job-1', 'gpt-6-luna', [10, 0, 5], { projectId: 'p-1', list: { listStatus: 'priced', listCents: '0.25', listBasis: 'table' } }))
  put('usage', usageRow('u3', 'r3', 'job-2', 'auto', [10, 0, 5], { projectId: 'p-1', agentId: 'bot-2', provider: 'opencode', list: { listStatus: 'unpriced', listCents: null } }))
  return store
}

test('a job adds up its runs, the jobs under it and every round; a round is the runs in its window', () => {
  const store = pricedStore()
  const whole = costSummary(store, 'LH-1')
  assert.deepEqual(whole.list, { cents: 150.25, priced: 2, free: 0, unpriced: [{ model: 'auto', runs: 1 }], waiting: 0 })
  assert.equal(whole.costCents, 0, 'money billed stays apart, and is nothing')
  assert.equal(listText(costSummary(store, 'LH-2').list), 'not priced: auto')
  // A trip step's cost: all of a job's runs, or the runs of one round on a job that was sent back.
  assert.equal(costOfJobs(store, ['job-1']).list.cents, 150.25)
  assert.equal(costOfJobs(store, ['job-1'], { from: '2026-12-10T10:30:00.000Z' }).list.cents, 0.25)
  assert.equal(costOfJobs(store, ['job-1'], { to: '2026-12-10T10:30:00.000Z' }).list.cents, 150)
  assert.deepEqual(costOf(costOfJobs(store, ['job-1', 'job-2'])), { costUsd: 1.5025, cost: '$1.50, not priced: auto' })
  assert.deepEqual(costOf(costOfJobs(store, ['job-2'])), { costUsd: 0, cost: 'not priced: auto' }, 'named, not shown as $0')
  // Before anything is priced, a trip shows what the tools said themselves, as it did.
  assert.deepEqual(costOf({ usd: 0.42 }), { costUsd: 0.42, cost: '$0.42' })
  assert.deepEqual(costOf({ usd: 0.42, list: { cents: 0, priced: 0, free: 0, unpriced: [], waiting: 3 } }), { costUsd: 0.42, cost: '$0.42' })
})

test('the week by bot and by project carries the list price, dearest first, beside billed cents of 0', () => {
  const store = pricedStore()
  const query = { from: '2026-12-08T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' }
  const bots = costs(store, CO, 'by-agent', query)
  assert.deepEqual(bots.map((b) => [b.agentName, b.costCents, b.list.cents, listText(b.list)]), [['Builder', 0, 150.25, '$1.50 at list price'], ['Checker', 0, 0, 'not priced: auto']])
  const projects = costs(store, CO, 'by-project', query)
  assert.deepEqual(projects.map((p) => [p.projectName, p.costCents, listText(p.list)]), [['Lighthouse', 0, '$1.50 at list price; not priced: auto']])
  const models = costs(store, CO, 'by-provider', query)
  assert.deepEqual(models.map((m) => [m.model, listShort(m.list)]), [['claude-opus-5-5', '$1.50'], ['gpt-6-luna', 'under $0.01'], ['auto', 'not priced: auto']])
})

// ── the rows already in a store ───────────────────────────────────────────────────────

test('the pass over a store prices every row with none; a dry run changes nothing', () => {
  const store = openStore(':memory:')
  store.put('runs', runRow('r1', 'job-1', { model: 'claude-opus-5-5', inputTokens: 41_971, cachedInputTokens: 805_736, outputTokens: 8_193, costUsd: 0.6606152, perRun: true }))
  store.put('runs', runRow('r2', 'job-1', { model: 'gpt-6-luna', inputTokens: 50_288, cachedInputTokens: 3_022_848, outputTokens: 20_171, costUsd: null }))
  // An old run that two models shared: two rows with the run's whole tokens each, and one figure from the tool.
  store.put('runs', runRow('r3', 'job-2', { model: 'mixed', costUsd: 10.5 }))
  store.put('usage', usageRow('u1', 'r1', 'job-1', 'claude-opus-5-5', [41_971, 805_736, 8_193], { provider: 'anthropic' }))
  store.put('usage', usageRow('u2', 'r2', 'job-1', 'gpt-6-luna', [50_288, 3_022_848, 20_171]))
  store.put('usage', usageRow('u3a', 'r3', 'job-2', 'claude-opus-5-5', [600_000, 17_000_000, 200_000], { provider: 'anthropic', at: '2026-11-03T05:08:56.000Z' }))
  store.put('usage', usageRow('u3b', 'r3', 'job-2', 'claude-sonnet-5-5', [600_000, 17_000_000, 200_000], { provider: 'anthropic', at: '2026-11-03T05:08:56.000Z' }))
  store.put('usage', usageRow('u4', 'r4', 'job-2', 'opencode/big-pickle', [9000, 0, 100], { provider: 'opencode' }))
  store.put('usage', usageRow('u5', 'r5', 'job-2', 'auto', [9000, 0, 100], { provider: 'opencode' }))
  const before = store.rows('SELECT id, raw FROM usage ORDER BY id')

  const seen = []
  const dry = priceStore(store, TABLE, { each: (row, cost) => seen.push([row.id, row.job_id, cost.listStatus]) })
  assert.deepEqual([dry.rows, dry.changed, dry.priced, dry.free, dry.unpriced, dry.byBasis.tool], [6, 6, 4, 1, 1, 3])
  assert.equal(dry.cents, 66.0615 + 4.5343 + 1050)
  assert.deepEqual(store.rows('SELECT id, raw FROM usage ORDER BY id'), before, 'a dry run writes nothing')
  assert.equal(seen.length, 6)
  assert.deepEqual(dry.models.map((m) => [m.model, m.status, m.basis, m.rows, m.cents]).slice(0, 3), [['claude-opus-5-5', 'priced', 'tool', 2, 1116.0615], ['gpt-6-luna', 'priced', 'table', 1, 4.5343], ['claude-sonnet-5-5', 'priced', 'tool', 1, 0]])

  const wrote = priceStore(store, TABLE, { write: true })
  assert.equal(wrote.changed, 6)
  const raw = (id) => store.object('SELECT raw FROM usage WHERE id = ?', id)
  assert.deepEqual([raw('u1').listCents, raw('u1').listBasis, raw('u2').listCents, raw('u2').listBasis], ['66.0615', 'tool', '4.5343', 'table'])
  assert.deepEqual([raw('u3a').listCents, raw('u3b').listCents, raw('u3b').listBasis], ['1050', '0', 'tool'], 'the run\'s one figure is not counted on both its rows')
  assert.deepEqual([raw('u4').listStatus, raw('u5').listStatus, raw('u5').listCents], ['free', 'unpriced', null])
  // Only the list price was added: the tokens, the billed amount and the columns are as they were.
  assert.deepEqual([raw('u1').inputTokens, raw('u1').costCents, raw('u1').costStatus, raw('u1').billingType], [41_971, 0, 'unpriced', 'subscription_included'])
  assert.deepEqual(store.rows('SELECT id, input_tokens, cost_cents, cost_status FROM usage ORDER BY id').map((r) => ({ ...r })), before.map((r) => ({ id: r.id, input_tokens: JSON.parse(r.raw).inputTokens, cost_cents: '0', cost_status: 'unpriced' })))
  assert.equal(listOfJobs(store, ['job-1', 'job-2']).cents, 1120.5958)

  // A second pass finds nothing to do; `all` prices every row again after a price was corrected.
  assert.equal(priceStore(store, TABLE, { write: true }).changed, 0)
  assert.equal(priceStore(store, TABLE, { write: true, all: true }).changed, 0)
  const dearer = tableOf([{ name: 'Luna', match: ['gpt-6-luna'], input: 1, cachedInput: 0.1, output: 5 }, { name: 'Auto', match: ['auto'], input: 1, cachedInput: 1, output: 1 }])
  assert.equal(priceStore(store, dearer, { write: true }).changed, 0, 'a row that has a price keeps it')
  const again = priceStore(store, dearer, { write: true, all: true })
  assert.deepEqual([raw('u2').listCents, raw('u5').listStatus, raw('u5').listCents, raw('u1').listCents, raw('u3b').listCents], ['45.3428', 'priced', '0.91', '66.0615', '0'])
  assert.equal(again.changed, 3, 'the two repriced, and the free model this smaller table no longer names; the tool\'s own figures stay')
  assert.equal(raw('u4').listStatus, 'unpriced')
})
