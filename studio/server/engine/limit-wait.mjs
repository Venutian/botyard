/**
 * A bot on a paid AI that is out of its limit and has no backup with room, or whose AI resets within half an hour,
 * waits instead of starting a run that would be refused. The crew's fallback.py (crew/limit_ahead.py decides) writes
 * that on the bot as `metadata.limitWait: { until, why, ai, kind }`, kind 'out' or 'wait', and clears it when the AI
 * has room again. The engine holds the bot's wakes until then (runner.mjs), and the job says why, the same way a free
 * bot's job says it waits for a free model (model-wait.mjs). The owner's chats are not held, like every other limit.
 */

/** The bot's limit wait now: `{ until, why, ai, kind }`, or null when it has none or it is over. */
export function limitWaitOf(agent, now = Date.now()) {
  const wait = agent?.metadata?.limitWait
  if (!wait || typeof wait !== 'object') return null
  const until = Date.parse(wait.until || '')
  if (Number.isFinite(until) && until <= now) return null
  return { until: Number.isFinite(until) ? new Date(until).toISOString() : null, why: String(wait.why || 'Its AI is out of its limit').slice(0, 300), ai: String(wait.ai || ''), kind: wait.kind === 'wait' ? 'wait' : 'out' }
}
