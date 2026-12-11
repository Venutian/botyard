/**
 * What a bot tried that is outside its lane, written down so the owner can see it.
 *
 * Two kinds of refusal, both invisible until now:
 * - a call to the engine that is the owner's to make (pause a bot, make or change a routine, drop sessions, change
 *   the studio: `notABot` in api.mjs, `ownerOnly` in caller.mjs). The engine answers 403; the refusal is noted there.
 * - a `git push` or `git commit` by a bot kept from it, or anything `gh` would change on GitHub (the guard on the
 *   run's PATH and the no-push settings inside git, runner.mjs). The engine does not see those happen; the refusal's
 *   own words are in the run's log, which is read once when the run ends, so they are counted then.
 *
 * Each is one `bot.refused` row in the record (the `activity` rows): who, on which job and run, and what. Nothing
 * is stopped or changed by this; the refusal already happened.
 */
import { randomUUID } from 'node:crypto'

export const REFUSED = 'bot.refused'
const iso = (ms) => new Date(ms).toISOString()

/** The words each guard prints when it refuses (runner.mjs gitGuard and noPushEnv), and what was tried. */
const SIGNS = [
  [/Botyard: this bot may not run git (push|commit)\b/g, (m) => `git ${m[1]}`],
  [/Botyard: this bot may not change anything on GitHub \(gh ([a-z-]+(?: [a-z-]+)?)\)/g, (m) => `gh ${m[1]}`],
  // Git's own words when a push is sent to the address no git can reach, by its full path or behind an alias.
  [/remote(?:-| helper for ')botyard-may-not-push/g, () => 'git push'],
]

/** What a run's output shows was refused: `[{ what, times }]`, each thing once. */
export function refusedIn(lines = []) {
  const found = new Map()
  for (const line of lines) {
    if (typeof line !== 'string' || !line.includes('otyard')) continue
    for (const [sign, what] of SIGNS) {
      sign.lastIndex = 0
      for (const m of line.matchAll(sign)) found.set(what(m), (found.get(what(m)) || 0) + 1)
    }
  }
  return [...found].map(([what, times]) => ({ what, times }))
}

function put(store, { agentId, runId = null, jobId = null, kind, what, times = 1, call = '' }, now) {
  store.put('activity', {
    id: randomUUID(), action: REFUSED, entityType: jobId ? 'issue' : 'agent', entityId: jobId || agentId,
    actorType: 'agent', actorId: agentId, agentId, runId,
    details: { kind, what: String(what).slice(0, 200), times, ...(call ? { call } : {}), ...(jobId ? { issueId: jobId } : {}) }, createdAt: iso(now),
  })
}

/** A call to the engine that was refused to a bot because it is the owner's. Never throws. */
export function noteRefusedCall(store, actor, { method, path, why }, now = Date.now()) {
  try {
    if (!actor?.agent) return
    const run = actor.run ? store.object('SELECT raw FROM runs WHERE id = ?', actor.run) : null
    // In the owner's words ("only the owner pauses a bot"); the call itself is kept beside it, without its ids.
    const shape = String(path || '').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id')
    const said = String(why || 'Only the owner does this')
    put(store, { agentId: actor.agent, runId: actor.run || null, jobId: run?.issueId || null, kind: 'call', what: `${said.charAt(0).toLowerCase()}${said.slice(1)}`, call: `${String(method).toUpperCase()} ${shape}`.slice(0, 200) }, now)
  } catch { /* the refusal stands whether or not it was written down */ }
}

/** What an ended run's own output shows it was refused (a push, a commit, a change on GitHub). Never throws. */
export function noteRefusedInRun(store, run, lines, now = Date.now()) {
  try {
    for (const { what, times } of refusedIn(lines)) put(store, { agentId: run.agentId, runId: run.id, jobId: run.issueId || null, kind: 'git', what, times }, now)
  } catch { /* as above */ }
}

/**
 * The refusals of the last `days` days, by bot.
 * @returns {{ since: string, total: number, bots: Array<{ botId, bot, times, runs, last, what: Array<{ what, times }> }> }}
 */
export function refusals(store, { days = 7, now = Date.now() } = {}) {
  const since = iso(now - Math.min(90, Math.max(1, Number(days) || 7)) * 86_400_000)
  const names = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
  const by = new Map()
  for (const row of store.rows('SELECT agent_id, run_id, created_at, raw FROM activity WHERE action = ? AND created_at >= ? ORDER BY created_at DESC', REFUSED, since)) {
    let details = {}
    try { details = JSON.parse(row.raw || '{}').details || {} } catch { details = {} }
    const bot = by.get(row.agent_id) || { botId: row.agent_id, bot: names.get(row.agent_id) || 'A bot that was removed', times: 0, runs: new Set(), last: row.created_at, what: new Map() }
    const times = Math.max(1, Number(details.times) || 1)
    bot.times += times
    if (row.run_id) bot.runs.add(row.run_id)
    bot.what.set(details.what || 'something', (bot.what.get(details.what || 'something') || 0) + times)
    by.set(row.agent_id, bot)
  }
  const bots = [...by.values()].map((b) => ({ ...b, runs: b.runs.size, what: [...b.what].map(([what, times]) => ({ what, times })).sort((x, y) => y.times - x.times) })).sort((x, y) => y.times - x.times)
  return { since, total: bots.reduce((n, b) => n + b.times, 0), bots }
}
