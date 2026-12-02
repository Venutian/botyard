/**
 * The store's tables for crash-proof steps and run tracing (journal.mjs, trace.mjs):
 *
 *   step_journal  one line for each change of a track step's try: started, ended, retried, resumed, replayed,
 *                 with what went in and what came out
 *   effects       a side effect a step already had (a job made, a card asked, a script started, a merge, a
 *                 store upload), under its idempotency key, so it is never had twice
 *   spans         what a run and a trip did, as timed spans in the shape of the OpenTelemetry GenAI
 *                 conventions: the run, its model calls, its tool calls, the track's steps
 *
 * Kept apart so the store, the track runner and the tracer read them without importing each other. Each row
 * keeps its whole object in `raw`; the columns only find, sort and add up rows.
 */
const stamp = (value) => {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}
const text = (value) => (value === null || value === undefined ? null : String(value))
const whole = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.trunc(Number(value)) : null)
const col = (name, as = text) => (raw) => as(raw[name])

export const DURABLE_TABLES = {
  step_journal: {
    key: ['id'],
    cols: {
      id: col('id'), trip_id: col('tripId'), row_id: col('rowId'), step_id: col('stepId'), event: col('event'),
      try_number: col('try', whole), attempt: col('attempt', whole), at: col('at', stamp),
    },
    indexes: [['trip_id', 'at'], ['row_id']],
  },
  effects: {
    key: ['key'],
    cols: { key: col('key'), trip_id: col('tripId'), row_id: col('rowId'), kind: col('kind'), at: col('at', stamp) },
    indexes: [['trip_id'], ['row_id']],
  },
  spans: {
    key: ['id'],
    cols: {
      id: col('id'), trace_id: col('traceId'), parent_id: col('parentId'), kind: col('kind'), name: col('name'),
      run_id: col('runId'), trip_id: col('tripId'), row_id: col('rowId'), job_id: col('jobId'), agent_id: col('agentId'), company_id: col('companyId'),
      step_id: col('stepId'), step_kind: col('stepKind'), model: col('model'), tool: col('tool'), status: col('status'),
      started_at: col('startedAt', stamp), ended_at: col('endedAt', stamp), duration_ms: col('durationMs', whole),
      input_tokens: col('inputTokens', whole), cached_input_tokens: col('cachedInputTokens', whole), output_tokens: col('outputTokens', whole),
      cost_usd: col('costUsd'), exported: col('exported', whole),
    },
    // The week's rollup reads one company's spans of one kind in a time window, adding up the columns after it.
    indexes: [['trace_id', 'started_at'], ['run_id'], ['trip_id'], ['row_id'], ['company_id', 'kind', 'started_at', 'agent_id', 'duration_ms', 'cost_usd'], ['exported']],
  },
}

/** Whole-number columns of these tables. */
export const DURABLE_WHOLE_NUMBERS = ['attempt', 'duration_ms', 'exported']
