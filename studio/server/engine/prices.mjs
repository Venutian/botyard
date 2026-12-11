/**
 * What a run's tokens would cost at list price (docs/prices.md).
 *
 * The crew runs on subscriptions and free models, so no money is billed per run and `costCents` on a
 * usage row stays what was billed: nothing. Beside it, each usage row carries what its tokens would
 * cost at the vendor's list price, so a run, a job, a bot and a project can be compared in money:
 *
 *   listStatus   'priced' | 'free' | 'unpriced'
 *   listCents    US cents as decimal text ('66.0615'); '0' for a free model; null when not priced
 *   listBasis    'tool' (the tool printed the run's cost at list price itself: Claude Code does)
 *                or 'table' (the tokens times the price table)
 *   listChecked  the date the table's price was checked (table basis only)
 *
 * The price table is data: `prices.json` here is shipped with Botyard, and the owner's own rows in
 * `config/prices.json` in Botyard's home folder win over it. A model no row matches is not priced:
 * it is shown by name, never as 0.
 *
 * Everything here is equivalent cost. Nothing in this file is money spent.
 */
import fs from 'node:fs'
import path from 'node:path'

const SHIPPED = new URL('./prices.json', import.meta.url)
const KINDS = ['input', 'cachedInput', 'output']

/** The owner's own price rows. */
export const ownPricesFile = (dataDir) => path.join(dataDir, 'config', 'prices.json')

/** What the pages say under a list-price figure. */
export const LIST_NOTE = 'What these tokens would cost at the vendors\' list prices. The crew runs on subscriptions and free models: this is not money spent.'

const amount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const day = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)

/** One row of a price file as the table keeps it, or the reason it is left out. */
function rowOf(raw, where) {
  const name = String(raw?.name || '').trim() || '(no name)'
  const match = Array.isArray(raw?.match) ? raw.match.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim().toLowerCase()) : []
  if (!match.length) return { problem: `${where}: "${name}" names no model in match` }
  const row = { name, vendor: String(raw.vendor || ''), match, free: raw.free === true, checked: day(raw.checked) ? raw.checked.slice(0, 10) : '', source: String(raw.source || ''), note: String(raw.note || '') }
  if (row.free) return { row: { ...row, periods: [{ from: '', input: 0, cachedInput: 0, output: 0 }] } }
  const period = (p, from) => (KINDS.every((k) => amount(p?.[k])) ? { from, input: p.input, cachedInput: p.cachedInput, output: p.output } : null)
  const first = period(raw, '')
  if (!first) return { problem: `${where}: "${name}" needs input, cachedInput and output as numbers, or free: true` }
  const periods = [first]
  for (const later of Array.isArray(raw.then) ? raw.then : []) {
    const p = day(later?.from) ? period(later, later.from.slice(0, 10)) : null
    if (!p) return { problem: `${where}: "${name}" has a price change without a date or a price` }
    periods.push(p)
  }
  periods.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
  return { row: { ...row, periods } }
}

function fileRows(text, where, own) {
  const out = { rows: [], problems: [], checked: '' }
  let got
  try { got = JSON.parse(text) } catch (err) { out.problems.push(`${where}: not JSON (${err.message})`); return out }
  out.checked = day(got?.checked) ? got.checked.slice(0, 10) : ''
  for (const raw of Array.isArray(got?.models) ? got.models : []) {
    const { row, problem } = rowOf(raw, where)
    if (row) out.rows.push({ ...row, checked: row.checked || out.checked, own })
    else out.problems.push(problem)
  }
  return out
}

/**
 * The price table: the owner's rows first, then the ones shipped. A row that cannot be read is left
 * out and named in `problems`; a missing owner's file is no problem.
 */
export function readPrices({ dataDir = '', shipped = SHIPPED, read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  let base
  try { base = fileRows(read(shipped), 'prices.json', false) } catch (err) { base = { rows: [], problems: [`prices.json: cannot be read (${err.message})`], checked: '' } }
  let own = { rows: [], problems: [], checked: '' }
  if (dataDir) {
    const file = ownPricesFile(dataDir)
    let text = null
    try { text = read(file) } catch { /* the owner has none */ }
    if (text !== null) own = fileRows(text, 'config/prices.json', true)
  }
  return { checked: base.checked, rows: [...own.rows, ...base.rows], problems: [...own.problems, ...base.problems] }
}

const patterns = new Map()
/** `*` in a pattern stands for any run of letters; everything else is itself. */
function fits(pattern, id) {
  if (!pattern.includes('*')) return pattern === id
  let re = patterns.get(pattern)
  if (!re) { re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); patterns.set(pattern, re) }
  return re.test(id)
}
const fixedLetters = (pattern) => pattern.replace(/\*/g, '').length

/**
 * The price of a model on a day: `{ name, vendor, free, input, cachedInput, output, checked, source, own }`
 * in dollars per million tokens, or null when no row names it. The owner's rows win; among rows of one
 * file, the pattern with the most fixed letters.
 */
export function priceOf(table, model, at = '') {
  const id = String(model || '').trim().toLowerCase()
  if (!id) return null
  for (const own of [true, false]) {
    let best = null
    let bestLetters = -1
    for (const row of table.rows) {
      if (row.own !== own) continue
      for (const pattern of row.match) {
        if (fixedLetters(pattern) > bestLetters && fits(pattern, id)) { best = row; bestLetters = fixedLetters(pattern) }
      }
    }
    if (!best) continue
    const on = String(at || '').slice(0, 10)
    const period = best.periods.filter((p) => !p.from || (on && p.from <= on)).at(-1) || best.periods[0]
    return { name: best.name, vendor: best.vendor, free: best.free, input: period.input, cachedInput: period.cachedInput, output: period.output, checked: best.checked, source: best.source, own: best.own }
  }
  return null
}

const count = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))) : 0)
/** Millionths of a dollar as cents, to four decimals. */
const centsText = (micro) => (Math.round(micro) / 10_000).toFixed(4).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')

/**
 * What a run's usage would cost at list price: `{ listStatus, listCents, listBasis, listChecked }`.
 * `usage` is the run's own share: its model, its tokens (input without the cached part), and
 * `costUsd` when the tool printed the run's cost itself. `at` is when the run ended.
 */
export function listCost(usage, table, at = '') {
  const tool = Number(usage?.costUsd)
  if (Number.isFinite(tool) && tool > 0) return { listStatus: 'priced', listCents: centsText(tool * 1e6), listBasis: 'tool', listChecked: null }
  const tokens = { input: count(usage?.inputTokens), cachedInput: count(usage?.cachedInputTokens), output: count(usage?.outputTokens) }
  const price = priceOf(table, usage?.model, at)
  if (!price) {
    // A row that used nothing costs nothing, whatever its model is called.
    if (!tokens.input && !tokens.cachedInput && !tokens.output) return { listStatus: 'priced', listCents: '0', listBasis: 'table', listChecked: null }
    return { listStatus: 'unpriced', listCents: null, listBasis: null, listChecked: null }
  }
  if (price.free) return { listStatus: 'free', listCents: '0', listBasis: 'table', listChecked: price.checked || null }
  const micro = KINDS.reduce((sum, k) => sum + Math.round(tokens[k] * price[k]), 0)
  return { listStatus: 'priced', listCents: centsText(micro), listBasis: 'table', listChecked: price.checked || null }
}

// ── adding up ─────────────────────────────────────────────────────────────────────────

/** The list-price fields of usage rows, for a SELECT. */
export const LIST_COLUMNS = "json_extract(raw, '$.listStatus') AS list_status, json_extract(raw, '$.listCents') AS list_cents"

const NONE = () => ({ cents: 0, priced: 0, free: 0, unpriced: [], waiting: 0 })

/** Adds two sums. */
export function addList(a, b) {
  const x = a || NONE()
  const y = b || NONE()
  const models = new Map()
  for (const m of [...(x.unpriced || []), ...(y.unpriced || [])]) models.set(m.model, (models.get(m.model) || 0) + (Number(m.runs) || 0))
  return {
    cents: Math.round(((Number(x.cents) || 0) + (Number(y.cents) || 0)) * 10_000) / 10_000,
    priced: (x.priced || 0) + (y.priced || 0),
    free: (x.free || 0) + (y.free || 0),
    unpriced: [...models].map(([model, runs]) => ({ model, runs })).sort((p, q) => q.runs - p.runs || (p.model < q.model ? -1 : 1)),
    waiting: (x.waiting || 0) + (y.waiting || 0),
  }
}

/**
 * Usage rows (`list_status`, `list_cents`, `model`) as one sum:
 * `{ cents, priced, free, unpriced: [{ model, runs }], waiting }`. `priced` and `free` count rows;
 * `unpriced` names each model with no price; `waiting` counts rows booked before prices that the
 * pricing script has not been run over.
 */
export function sumList(rows) {
  const out = NONE()
  const models = new Map()
  let micro = 0
  for (const row of rows || []) {
    const status = row.list_status ?? row.listStatus
    if (status === 'priced') { out.priced += 1; micro += Math.round((Number(row.list_cents ?? row.listCents) || 0) * 10_000) }
    else if (status === 'free') out.free += 1
    else if (status === 'unpriced') models.set(row.model || 'unknown', (models.get(row.model || 'unknown') || 0) + 1)
    else out.waiting += 1
  }
  out.cents = micro / 10_000
  out.unpriced = [...models].map(([model, runs]) => ({ model, runs })).sort((p, q) => q.runs - p.runs || (p.model < q.model ? -1 : 1))
  return out
}

/** Cents as dollars: to the cent, and "under $0.01" for less. */
export function listDollars(cents) {
  const usd = (Number(cents) || 0) / 100
  if (usd <= 0) return '$0'
  if (usd < 0.01) return 'under $0.01'
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * A sum in words: "$12.34 at list price", "free models", "not priced: some-model (2 runs)", or '' when
 * there is nothing to say. An unpriced model is always named.
 */
export function listText(sum) {
  if (!sum) return ''
  const parts = []
  if (sum.priced || sum.cents > 0) parts.push(`${listDollars(sum.cents)} at list price`)
  else if (sum.free) parts.push('free models, $0 at list price')
  if (sum.unpriced?.length) parts.push(`not priced: ${sum.unpriced.map((m) => `${m.model}${m.runs > 1 ? ` (${m.runs} runs)` : ''}`).join(', ')}`)
  if (sum.waiting) parts.push(`${sum.waiting} run${sum.waiting === 1 ? '' : 's'} not priced yet`)
  return parts.join('; ')
}

/** A sum for a narrow place: "$12.34", "free", "not priced: some-model", or '' when there is nothing to say. */
export function listShort(sum) {
  if (!sum) return ''
  const parts = []
  if (sum.priced || sum.cents > 0) parts.push(listDollars(sum.cents))
  else if (sum.free) parts.push('free')
  if (sum.unpriced?.length) parts.push(`not priced: ${sum.unpriced.map((m) => m.model).join(', ')}`)
  return parts.join(', ')
}

/** A sum as the pages get it: the sum, its words, and its words for a narrow place. */
export const listView = (sum) => ({ ...(sum || NONE()), text: listText(sum), short: listShort(sum) })

// ── from the store ────────────────────────────────────────────────────────────────────

const marks = (n) => Array.from({ length: n }, () => '?').join(',')

/** The list-price sum of the given runs' usage rows. */
export function listOfRuns(store, runIds) {
  const ids = [...new Set((runIds || []).filter(Boolean))]
  const rows = []
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400)
    rows.push(...store.rows(`SELECT model, ${LIST_COLUMNS} FROM usage WHERE run_id IN (${marks(part.length)})`, ...part))
  }
  return sumList(rows)
}

/** The list-price sum of everything booked on the given jobs. */
export function listOfJobs(store, jobIds) {
  const ids = [...new Set((jobIds || []).filter(Boolean))]
  const rows = []
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400)
    rows.push(...store.rows(`SELECT model, ${LIST_COLUMNS} FROM usage WHERE job_id IN (${marks(part.length)})`, ...part))
  }
  return sumList(rows)
}

/** The list-price fields of each of the given runs, by run id: `{ listStatus, listCents, model }` (a run with no usage row is left out). */
export function listByRun(store, runIds) {
  const ids = [...new Set((runIds || []).filter(Boolean))]
  const out = new Map()
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400)
    for (const row of store.rows(`SELECT run_id, model, ${LIST_COLUMNS} FROM usage WHERE run_id IN (${marks(part.length)})`, ...part)) {
      out.set(row.run_id, addList(out.get(row.run_id), sumList([row])))
    }
  }
  return out
}

// ── pricing what is already booked ────────────────────────────────────────────────────

/**
 * Price every usage row of a store that has no list price yet (or every row, with `all`). With
 * `write` false nothing is changed: the answer says what would be. Only a usage row's own `raw` is
 * touched, and only its four list-price fields.
 *
 * `each(row, cost)` is told every row with its list price (`row` has agent_id, job_id, project_id, model, at).
 *
 * Returns `{ rows, changed, priced, free, unpriced, cents, byBasis, models: [{ model, provider, status, basis, rows, cents }] }`.
 */
export function priceStore(store, table, { write = false, all = false, each = null } = {}) {
  const report = { rows: 0, changed: 0, priced: 0, free: 0, unpriced: 0, cents: 0, byBasis: { tool: 0, table: 0 }, models: [] }
  const models = new Map()
  const updates = []
  let micro = 0
  const rows = store.rows(`SELECT u.id AS id, u.run_id AS run_id, u.raw AS raw, u.model AS model, u.provider AS provider, u.agent_id AS agent_id, u.job_id AS job_id, u.project_id AS project_id, u.input_tokens AS i, u.cached_input_tokens AS c, u.output_tokens AS o, u.occurred_at AS at, r.usage_json AS run_usage
    FROM usage u LEFT JOIN runs r ON r.id = u.run_id ORDER BY u.occurred_at`)
  // The tool's own figure is the whole run's: a run with several usage rows carries it on the first, and the others add nothing.
  const toolRuns = new Set()
  for (const row of rows) {
    report.rows += 1
    let raw
    try { raw = JSON.parse(row.raw) } catch { continue }
    const runId = row.run_id || ''
    if (!all && raw.listStatus) {
      if (raw.listBasis === 'tool' && runId) toolRuns.add(runId)
      if (each) each(row, { listStatus: raw.listStatus, listCents: raw.listCents ?? null, listBasis: raw.listBasis ?? null })
      continue
    }
    let costUsd = null
    if (row.run_usage) {
      try { costUsd = JSON.parse(row.run_usage)?.costUsd ?? null } catch { /* none kept */ }
    }
    const cost = runId && toolRuns.has(runId)
      ? { listStatus: 'priced', listCents: '0', listBasis: 'tool', listChecked: null }
      : listCost({ model: row.model, inputTokens: row.i, cachedInputTokens: row.c, outputTokens: row.o, costUsd }, table, row.at)
    if (cost.listBasis === 'tool' && runId) toolRuns.add(runId)
    const same = raw.listStatus === cost.listStatus && raw.listCents === cost.listCents && raw.listBasis === cost.listBasis && (raw.listChecked ?? null) === cost.listChecked
    if (!same) { report.changed += 1; updates.push([JSON.stringify({ ...raw, ...cost }), row.id]) }
    report[cost.listStatus] += 1
    if (each) each(row, cost)
    const cents = Number(cost.listCents) || 0
    micro += Math.round(cents * 10_000)
    if (cost.listBasis) report.byBasis[cost.listBasis] += 1
    const key = `${row.provider}\u0000${row.model}\u0000${cost.listStatus}\u0000${cost.listBasis || ''}`
    const m = models.get(key) || { model: row.model || '', provider: row.provider || '', status: cost.listStatus, basis: cost.listBasis || '', rows: 0, micro: 0 }
    m.rows += 1
    m.micro += Math.round(cents * 10_000)
    models.set(key, m)
  }
  report.cents = micro / 10_000
  report.models = [...models.values()].map(({ micro: mm, ...m }) => ({ ...m, cents: mm / 10_000 })).sort((a, b) => b.cents - a.cents || b.rows - a.rows)
  if (write && updates.length) {
    const set = store.db.prepare('UPDATE usage SET raw = ? WHERE id = ?')
    store.tx(() => { for (const [raw, id] of updates) set.run(raw, id) })
  }
  return report
}
