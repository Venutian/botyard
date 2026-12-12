/**
 * The Trace view (engine/trace.mjs): one run's timeline, one trip's steps and runs, and where a week went (cost,
 * tokens and time per bot and per step). Given as blocks in the phone's view format (src/ownView.ts), so the map
 * (src/ui/trace-view.js) and the phone app draw the same thing. Everything is read from the engine; nothing writes.
 *
 *   ?run=<id>    a run: what it used and each model call and tool call in time order
 *   ?trip=<id>   a trip: each try of each step, with the runs under it
 *   ?back=<n>    a week: this one (0) or n weeks before
 */
import { call, companyId } from './engine.mjs'
import { dollars } from './tracks.mjs'

const MAX_ROWS = 40
const MAX_FOLDS = 5

/** "4.2 s", "3 min 10 s", "2 h 5 min". */
export function took(ms) {
  const n = Math.max(0, Number(ms) || 0)
  if (n < 1000) return `${Math.round(n)} ms`
  if (n < 60_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} s`
  if (n < 3_600_000) { const m = Math.floor(n / 60_000); const s = Math.round((n % 60_000) / 1000); return s ? `${m} min ${s} s` : `${m} min` }
  const h = Math.floor(n / 3_600_000); const m = Math.round((n % 3_600_000) / 60_000)
  return m ? `${h} h ${m} min` : `${h} h`
}
/** "980", "12.3k", "4.1M". */
export function count(n) {
  const v = Math.max(0, Number(n) || 0)
  if (v < 1000) return String(Math.round(v))
  if (v < 1e6) return `${(v / 1000).toFixed(v < 10_000 ? 1 : 0)}k`
  return `${(v / 1e6).toFixed(1)}M`
}
const tokens = (s) => (s.inputTokens || s.outputTokens ? `${count(s.inputTokens)} in, ${count(s.outputTokens)} out` : '')
const at = (iso) => Date.parse(iso || '') || 0
const toneOf = (status) => (status === 'error' ? 'bad' : '')
const KIND = { bot: 'bot', script: 'script', gate: 'you', track: 'track' }

/** A list of rows cut into folds of forty, the first open. */
function rowsInFolds(title, items) {
  if (items.length <= MAX_ROWS) return [{ kind: 'rows', title, items }]
  const out = [{ kind: 'rows', title: `${title} (1 to ${MAX_ROWS} of ${items.length})`, items: items.slice(0, MAX_ROWS) }]
  for (let from = MAX_ROWS, n = 0; from < items.length && n < MAX_FOLDS; from += MAX_ROWS, n += 1) {
    out.push({ kind: 'fold', title: `${from + 1} to ${Math.min(items.length, from + MAX_ROWS)}`, blocks: [{ kind: 'rows', items: items.slice(from, from + MAX_ROWS) }] })
  }
  return out
}

/** One run's trace as blocks. */
export function runBlocks(trace) {
  const spans = trace.spans || []
  const run = spans.find((s) => s.kind === 'run')
  if (!run) return { title: 'Run trace', note: 'This run has not been traced yet: it is traced once it ends.', blocks: [{ kind: 'text', text: 'Nothing to show yet.', quiet: true }] }
  const models = spans.filter((s) => s.kind === 'model')
  const tools = spans.filter((s) => s.kind === 'tool')
  const start = at(run.startedAt)
  const byTool = new Map()
  for (const t of tools) { const had = byTool.get(t.tool) || { ms: 0, n: 0, errors: 0 }; byTool.set(t.tool, { ms: had.ms + (t.durationMs || 0), n: had.n + 1, errors: had.errors + (t.status === 'error' ? 1 : 0) }) }
  const timeline = [...models, ...tools].sort((a, b) => at(a.startedAt) - at(b.startedAt)).map((s) => ({
    title: s.kind === 'tool' ? s.tool : s.model || 'model call',
    detail: `${s.kind === 'tool' ? 'tool' : 'model'} at +${took(at(s.startedAt) - start)}, ${took(s.durationMs)}`,
    note: s.kind === 'model' ? tokens(s) : '', right: s.kind === 'model' && Number(s.costUsd) ? dollars(s.costUsd) : '', tone: toneOf(s.status),
  }))
  return {
    title: run.name.replace(/^invoke_agent /, ''), note: `${run.attributes?.['botyard.run.status'] || run.status} · ${new Date(start).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    blocks: [
      { kind: 'tiles', items: [
        { label: 'Time', value: took(run.durationMs) }, { label: 'At list price', value: dollars(run.costUsd) },
        { label: 'Tokens', value: count(run.inputTokens + run.outputTokens), note: `${count(run.inputTokens)} in, ${count(run.outputTokens)} out${run.cachedInputTokens ? `, ${count(run.cachedInputTokens)} cached` : ''}` },
        { label: 'Calls', value: `${models.length} model, ${tools.length} tool` },
      ] },
      ...(run.status === 'error' && run.message ? [{ kind: 'text', text: run.message, tone: 'bad' }] : []),
      ...(run.model ? [{ kind: 'text', text: `Model: ${run.model}`, quiet: true }] : []),
      ...(byTool.size ? [{ kind: 'bars', title: 'Time in tools', items: [...byTool].sort((a, b) => b[1].ms - a[1].ms).slice(0, 12).map(([name, t]) => ({ label: name, value: t.ms, shown: took(t.ms), note: `${t.n} call${t.n === 1 ? '' : 's'}${t.errors ? `, ${t.errors} failed` : ''}`, tone: t.errors ? 'warn' : '' })) }] : []),
      ...(timeline.length ? rowsInFolds('Timeline', timeline) : [{ kind: 'text', text: 'The run\'s log names no model or tool calls.', quiet: true }]),
      ...(run.tripId ? [{ kind: 'rows', title: 'Part of a track', items: [{ title: `Step ${run.stepId || ''}`.trim(), detail: 'Open the trip\'s trace', open: { trip: run.tripId, run: '' } }] }] : []),
    ],
  }
}

/** One trip's trace as blocks: each try of each step in order, and the runs under it. */
export function tripBlocks(trace) {
  const spans = trace.spans || []
  const top = spans.find((s) => s.kind === 'trip' && s.tripId === trace.tripId) || spans.find((s) => s.kind === 'trip')
  const steps = spans.filter((s) => s.kind === 'step')
  if (!top) return { title: 'Trip trace', note: '', blocks: [{ kind: 'text', text: 'This trip has no trace yet: its steps are traced as they move.', quiet: true }] }
  const runs = spans.filter((s) => s.kind === 'run')
  const start = at(top.startedAt)
  const end = Math.max(at(top.endedAt), ...spans.map((s) => at(s.endedAt)))
  const cost = steps.reduce((sum, s) => sum + (Number(s.costUsd) || 0), 0)
  const items = []
  for (const s of steps.sort((a, b) => at(a.startedAt) - at(b.startedAt))) {
    const a = s.attributes || {}
    items.push({
      title: `${s.stepId} (${KIND[s.stepKind] || s.stepKind || 'step'})`, detail: `${a['botyard.step.status'] || ''}, at +${took(at(s.startedAt) - start)}${s.endedAt ? `, ${took(s.durationMs)}` : ', still going'}`,
      note: [a['botyard.step.try'] > 1 ? `round ${a['botyard.step.try']}` : '', a['botyard.step.attempt'] > 1 ? `attempt ${a['botyard.step.attempt']}` : '', tokens(s), s.message].filter(Boolean).join(' · '),
      right: Number(s.costUsd) ? dollars(s.costUsd) : '', tone: toneOf(s.status),
    })
    for (const r of runs.filter((x) => x.parentId === s.id)) {
      items.push({ title: `  ${r.name.replace(/^invoke_agent /, '')}'s run`, detail: `${took(r.durationMs)}${r.model ? `, ${r.model}` : ''}`, note: tokens(r), right: Number(r.costUsd) ? dollars(r.costUsd) : '', tone: toneOf(r.status), open: { run: r.runId, trip: '' } })
    }
  }
  return {
    title: top.name.replace(/^trip /, 'Trip: '), note: top.attributes?.['botyard.trip.status'] || '',
    blocks: [
      { kind: 'tiles', items: [{ label: 'Time', value: took((end || start) - start) }, { label: 'At list price', value: dollars(cost) }, { label: 'Tries', value: String(steps.length) }, { label: 'Runs', value: String(runs.length) }] },
      ...rowsInFolds('Steps and runs', items),
    ],
  }
}

const WEEKS = [{ id: '0', name: 'This week' }, { id: '1', name: 'Last week' }, { id: '2', name: '2 weeks ago' }, { id: '3', name: '3 weeks ago' }]

/** Where a week went, as blocks. */
export function weekBlocks(week) {
  const t = week.total
  const choose = { kind: 'choose', param: 'back', value: String(week.back || 0), options: WEEKS }
  const range = `${week.from.slice(0, 10)} to ${new Date(Date.parse(week.to) - 1).toISOString().slice(0, 10)}`
  if (!t.count) return { title: 'Where the week went', note: range, blocks: [choose, { kind: 'text', text: 'No bot run was traced in this week.', quiet: true }] }
  const runsOff = week.offTrack.count
  const stepRows = week.steps.map((s) => ({ label: `${s.step} (${KIND[s.kind] || s.kind})`, cells: [dollars(s.usd), count(s.inputTokens + s.outputTokens), took(s.ms), String(s.count)], tones: ['', '', '', s.errors ? 'warn' : ''] }))
  if (runsOff) stepRows.push({ label: 'Not on a track', cells: [dollars(week.offTrack.usd), count(week.offTrack.inputTokens + week.offTrack.outputTokens), took(week.offTrack.ms), `${runsOff} runs`], tones: [] })
  return {
    title: 'Where the week went', note: range,
    blocks: [
      choose,
      { kind: 'tiles', items: [
        { label: 'At list price', value: dollars(t.usd) }, { label: 'Bot time', value: took(t.ms) },
        { label: 'Tokens', value: count(t.inputTokens + t.outputTokens), note: `${count(t.inputTokens)} in, ${count(t.outputTokens)} out` },
        { label: 'Runs', value: String(t.count), note: t.errors ? `${t.errors} failed` : '', tone: t.errors ? 'warn' : '' },
      ] },
      { kind: 'bars', title: 'List price by bot', items: week.bots.slice(0, 12).map((b) => ({ label: b.name, value: b.usd, shown: dollars(b.usd), note: `${b.count} run${b.count === 1 ? '' : 's'}, ${count(b.inputTokens + b.outputTokens)} tokens` })) },
      { kind: 'bars', title: 'Time by bot', items: [...week.bots].sort((a, b) => b.ms - a.ms).slice(0, 12).map((b) => ({ label: b.name, value: b.ms, shown: took(b.ms), tone: b.errors ? 'warn' : '', note: b.errors ? `${b.errors} failed` : '' })) },
      ...(week.kinds.length ? [{ kind: 'split', title: 'Step time by kind', items: week.kinds.map((k) => ({ label: KIND[k.kind] || k.kind || 'step', value: k.ms, shown: took(k.ms) })) }] : []),
      ...(stepRows.length ? [{ kind: 'table', title: 'By step', columns: ['At list price', 'Tokens', 'Time', 'Tries'], rows: stepRows.slice(0, MAX_ROWS) }] : []),
      ...(week.models.length ? [{ kind: 'bars', title: 'List price by model', items: week.models.map((m) => ({ label: m.model, value: m.usd, shown: dollars(m.usd), note: `${m.count} calls, ${count(m.inputTokens + m.outputTokens)} tokens` })) }] : []),
      ...(week.tools.length ? [{ kind: 'bars', title: 'Time in tools', items: week.tools.map((x) => ({ label: x.tool, value: x.ms, shown: took(x.ms), note: `${x.count} calls${x.errors ? `, ${x.errors} failed` : ''}` })) }] : []),
      { kind: 'rows', title: 'Dearest runs, at list price', items: week.costliest.map((r) => ({ title: r.bot || 'A bot', detail: `${took(r.ms)}${r.stepId ? `, step ${r.stepId}` : ''}, ${r.at.slice(0, 16).replace('T', ' ')}`, note: `${count(r.tokens)} tokens`, right: dollars(r.usd), tone: toneOf(r.status), open: { run: r.runId } })) },
    ],
  }
}

const ID = /^[\w-]{1,80}$/

/** The view for the choices given: a run, a trip, or a week. */
export async function traceView(choices = {}, options) {
  const run = String(choices.run || '')
  const trip = String(choices.trip || '')
  if (run && ID.test(run)) return runBlocks(await call(`/runs/${encodeURIComponent(run)}/trace`, options))
  if (trip && ID.test(trip)) return tripBlocks(await call(`/trips/${encodeURIComponent(trip)}/trace`, options))
  const co = await companyId(options)
  const back = Math.max(0, Math.min(52, Math.trunc(Number(choices.back) || 0)))
  return weekBlocks(await call(`/companies/${co}/trace/week?back=${back}`, options))
}
