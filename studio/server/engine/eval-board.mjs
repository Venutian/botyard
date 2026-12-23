/**
 * The evals scoreboard: each bot on each model (and instructions) with its pass rate, cost and time on the
 * replayed jobs, its history, and a "worse than before" warning when a change of model or instructions made
 * a bot pass fewer of the same cases. Read from results.jsonl only (evals.mjs writes it), so the map, the
 * phone and the bot panel can read it without the engine.
 */
import fs from 'node:fs'
import path from 'node:path'

/** results.jsonl of an evals folder, oldest first. A missing or broken line is left out. */
export function readResultsAt(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter((r) => r && r.caseId && r.botId)
}
export const resultsIn = (evalsFolder) => readResultsAt(path.join(evalsFolder, 'results.jsonl'))

const at = (r) => Date.parse(r.gradedAt || '') || 0
const setupOf = (r) => `${r.botId}\u0000${r.model || ''}\u0000${r.instructions || ''}`

/**
 * The board.
 * @returns {{ setups, batches, warnings }} setups: one row per bot × model × instructions, its newest result per
 *   case counted; batches: each asked-for set, newest first; warnings: one per bot whose newest set is worse.
 */
export function evalBoard(results = []) {
  // One result a replay (the newest), and a replay whose run could not start is left out of every count.
  const once = new Map()
  for (const r of [...results].sort((a, b) => at(a) - at(b))) once.set(r.id || `${r.batch}\u0000${r.caseId}\u0000${at(r)}`, r)
  const all = [...once.values()].sort((a, b) => at(a) - at(b))
  const sorted = all.filter((r) => r.counted !== false)
  const unrun = all.length - sorted.length
  const setups = new Map()
  for (const r of sorted) {
    const key = setupOf(r)
    const s = setups.get(key) || { key, botId: r.botId, bot: r.bot, model: r.model || '', instructions: r.instructions || '', free: Boolean(r.free), cases: new Map(), last: 0 }
    s.cases.set(r.caseId, r)
    s.last = Math.max(s.last, at(r))
    s.bot = r.bot || s.bot
    setups.set(key, s)
  }
  const rows = [...setups.values()].map((s) => {
    const list = [...s.cases.values()]
    const passed = list.filter((r) => r.passed).length
    return {
      botId: s.botId, bot: s.bot, model: s.model, instructions: s.instructions, free: s.free,
      passed, total: list.length, rate: list.length ? passed / list.length : 0,
      cents: list.reduce((n, r) => n + (Number(r.cents) || 0), 0), seconds: list.reduce((n, r) => n + (Number(r.seconds) || 0), 0),
      // The middle one of what its replays held at their first call, 0 when none was measured.
      start: list.map((r) => Number(r.startTokens) || 0).filter(Boolean).sort((a, b) => a - b).at(Math.floor(list.filter((r) => Number(r.startTokens)).length / 2)) || 0,
      last: s.last, results: list,
    }
  }).sort((a, b) => a.bot.localeCompare(b.bot) || b.last - a.last)

  const batches = new Map()
  for (const r of sorted) {
    const b = batches.get(r.batch) || { batch: r.batch, botId: r.botId, bot: r.bot, model: r.model || '', instructions: r.instructions || '', reason: r.reason || '', results: [], size: Number(r.size) || 0, first: at(r), last: 0 }
    b.results.push(r)
    b.last = Math.max(b.last, at(r))
    batches.set(r.batch, b)
  }
  const ended = new Map()
  for (const r of all) ended.set(r.batch, (ended.get(r.batch) || 0) + 1)
  const sets = [...batches.values()].map((b) => ({
    ...b, passed: b.results.filter((r) => r.passed).length, total: b.results.length,
    complete: !b.size || (ended.get(b.batch) || 0) >= b.size,
    cents: b.results.reduce((n, r) => n + (Number(r.cents) || 0), 0), seconds: b.results.reduce((n, r) => n + (Number(r.seconds) || 0), 0),
  })).sort((a, b) => b.last - a.last)

  return { setups: rows, batches: sets, warnings: worse(sets), unrun }
}

/**
 * For each bot: its newest finished set against the newest earlier set on another model or other instructions,
 * on the cases both ran. Fewer passed is "worse than before".
 */
export function worse(sets) {
  const out = []
  const byBot = new Map()
  for (const s of sets.filter((x) => x.complete)) byBot.set(s.botId, [...(byBot.get(s.botId) || []), s])
  for (const list of byBot.values()) {
    const [now, ...older] = list
    const before = older.find((s) => s.model !== now.model || s.instructions !== now.instructions)
    if (!before) continue
    const had = new Map(before.results.map((r) => [r.caseId, r]))
    const both = now.results.filter((r) => had.has(r.caseId))
    if (!both.length) continue
    const nowPassed = both.filter((r) => r.passed).length
    const thenPassed = both.filter((r) => had.get(r.caseId).passed).length
    if (nowPassed >= thenPassed) continue
    const changed = [now.model !== before.model ? `model ${before.model || 'unset'} → ${now.model || 'unset'}` : '', now.instructions !== before.instructions ? 'new instructions' : ''].filter(Boolean).join(', ')
    out.push({
      botId: now.botId, bot: now.bot, changed, now: nowPassed, then: thenPassed, of: both.length, model: now.model, before: before.model,
      text: `${now.bot} is worse than before: ${nowPassed} of ${both.length} passed, ${thenPassed} before (${changed}).`,
      lost: both.filter((r) => !r.passed && had.get(r.caseId).passed).map((r) => r.caseId),
    })
  }
  return out
}

const pct = (p, n) => (n ? `${Math.round((100 * p) / n)}%` : '–')
const money = (cents) => (cents ? `$${(cents / 100).toFixed(2)}` : 'free')
const mins = (s) => (s >= 3600 ? `${(s / 3600).toFixed(1)} h` : `${Math.max(1, Math.round(s / 60))} min`)
const short = (model) => String(model || 'its own model').split('/').pop().slice(0, 40)
const ago = (ms, now) => {
  const m = Math.max(0, Math.round((now - ms) / 60000))
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

/** The board as Status page blocks (src/ownView.ts format), for the PC and the phone alike. */
export function evalBlocks(board, { now = Date.now(), cases = null } = {}) {
  const out = [{ kind: 'heading', text: 'Bot evals' }]
  if (board.warnings.length) {
    out.push({ kind: 'alerts', title: 'Worse than before', items: board.warnings.slice(0, 8).map((w) => ({ title: `${w.bot}: ${w.now} of ${w.of}, was ${w.then}`, text: `${w.text}${w.lost.length ? ` Now failing: ${w.lost.join(', ')}.` : ''}`, tone: 'bad' })) })
  }
  if (board.unrun) out.push({ kind: 'text', text: `${board.unrun} replay${board.unrun === 1 ? '' : 's'} could not start (the run failed before the bot did anything) and ${board.unrun === 1 ? 'is' : 'are'} not counted.`, quiet: true })
  if (!board.setups.length) {
    out.push({ kind: 'text', text: cases ? `${cases} replay case${cases === 1 ? '' : 's'}, not run yet. Run them from a bot's page, or with studio/tools/evals.mjs run.` : 'No replay cases yet. Add one from a finished job with studio/tools/evals.mjs add.', quiet: true })
    return out
  }
  const warned = new Set(board.warnings.map((w) => `${w.botId}\u0000${w.model}`))
  out.push({ kind: 'table', title: 'Past jobs replayed and graded by their tests', columns: ['Model', 'Passed', 'Rate', 'Cost', 'Time', 'Last'], rows: board.setups.slice(0, 30).map((s) => ({
    label: String(s.bot || '').slice(0, 30),
    cells: [short(s.model), `${s.passed} of ${s.total}`, pct(s.passed, s.total), money(s.cents), mins(s.seconds), ago(s.last, now)],
    tones: ['', '', s.rate >= 0.8 ? 'good' : s.rate < 0.4 ? 'bad' : 'warn', '', '', ''],
    tone: warned.has(`${s.botId}\u0000${s.model}`) ? 'bad' : '',
  })) })
  const history = board.batches.slice(0, 12)
  if (history.length) {
    out.push({ kind: 'fold', title: `History: ${board.batches.length} set${board.batches.length === 1 ? '' : 's'} replayed`, blocks: [{ kind: 'rows', items: history.map((b) => ({
      title: `${b.bot}, ${short(b.model)}`,
      detail: `${b.passed} of ${b.total} passed${b.complete ? '' : ', still running'}${b.reason && b.reason !== 'asked' ? `, after a ${b.reason.replace('_', ' ')}` : ''}; ${money(b.cents)}, ${mins(b.seconds)}`,
      right: ago(b.last, now),
      tone: b.total && b.passed === b.total ? 'good' : b.passed === 0 ? 'bad' : '',
    })) }] })
  }
  return out
}

/** One bot's line for its panel: its newest setup and any warning. */
export function botEvals(board, botId, now = Date.now()) {
  const mine = board.setups.filter((s) => s.botId === botId).sort((a, b) => b.last - a.last)
  const warning = board.warnings.find((w) => w.botId === botId)
  if (!mine.length) return null
  const top = mine[0]
  return {
    text: `${top.passed} of ${top.total} passed on ${short(top.model)}, ${money(top.cents)}, ${mins(top.seconds)}, ${ago(top.last, now)}`,
    others: mine.slice(1, 4).map((s) => `${s.passed} of ${s.total} on ${short(s.model)}`),
    worse: warning?.text || '',
  }
}
