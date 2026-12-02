/**
 * The week's scoreboard: what the crew got done in the last seven days, counted from the store and never
 * typed. One `tiles` block for the Status page (lib/status-crew.mjs), so the PC and the phone show the same.
 *
 * - finished: jobs marked done in the week
 * - started by the crew (a bot, a script, a timer or the engine) against started by the owner
 * - decided alone (rulings the crew finished, cards answered by a standing rule or by their default)
 *   against cards that reached the owner
 * - runs, Claude's runs, tokens and cost (the usage rows), and the share of runs on free models
 *
 * Money earned is not in the store, so it is not on the board.
 */
const DAY = 24 * 3600e3

/** The numbers, from a store query `q(sql, ...args)` (status-crew's openStore). */
export function scoreboard(q, now = Date.now()) {
  const since = new Date(now - 7 * DAY).toISOString()
  const one = (sql, ...args) => Number(q(sql, ...args)[0]?.n) || 0
  const crewMade = "(created_by_agent_id is not null or created_by_user_id like 'script:%' or created_by_user_id like 'engine:%' or created_by_user_id like 'helper:%')"
  const alone = "('issue.interaction_answered_by_rule', 'issue.interaction_applied_by_default')"
  const use = q(`select
      count(distinct run_id) runs,
      count(distinct case when provider = 'anthropic' then run_id end) claude,
      sum(case when provider = 'anthropic' then coalesce(input_tokens, 0) + coalesce(output_tokens, 0) else 0 end) tokens,
      sum(case when provider = 'anthropic' then cast(cost_cents as real) else 0 end) cents,
      count(distinct case when provider = 'opencode' then run_id end) free
    from usage where occurred_at >= ?`, since)[0] || {}
  const counted = Number(use.runs) || 0
  return {
    since,
    finished: one("select count(*) n from jobs where status = 'done' and completed_at >= ?", since),
    byCrew: one(`select count(*) n from jobs where created_at >= ? and ${crewMade}`, since),
    byOwner: one(`select count(*) n from jobs where created_at >= ? and not ${crewMade}`, since),
    decidedAlone: one("select count(*) n from jobs where status = 'done' and completed_at >= ? and title like 'Ruling:%'", since)
      + one(`select count(*) n from activity where created_at >= ? and action in ${alone}`, since),
    cardsToOwner: one(`select count(*) n from cards where created_at >= ? and id not in
      (select json_extract(raw, '$.details.cardId') from activity where created_at >= ? and action in ${alone} and json_extract(raw, '$.details.cardId') is not null)`, since, since),
    runs: one('select count(*) n from runs where created_at >= ?', since),
    claudeRuns: Number(use.claude) || 0,
    claudeTokens: Number(use.tokens) || 0,
    claudeCents: Number(use.cents) || 0,
    freeShare: counted ? Math.round((100 * (Number(use.free) || 0)) / counted) : null,
  }
}

const big = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))

/** The scoreboard as the Status page's tiles. */
export function scoreboardBlock(s) {
  return { kind: 'tiles', items: [
    { label: 'Jobs finished', value: String(s.finished), tone: s.finished ? 'good' : '' },
    { label: 'Started by the crew', value: String(s.byCrew), note: `${s.byOwner} by you` },
    { label: 'Decided without asking', value: String(s.decidedAlone), note: `${s.cardsToOwner} card${s.cardsToOwner === 1 ? '' : 's'} reached you` },
    { label: 'Runs', value: String(s.runs), note: `${s.claudeRuns} on Claude, ${big(s.claudeTokens)} tokens${s.claudeCents ? `, $${(s.claudeCents / 100).toFixed(2)}` : ''}` },
    { label: 'On free models', value: s.freeShare === null ? 'none' : `${s.freeShare}%`, note: 'of runs with usage' },
  ] }
}
