/**
 * What bots tried outside their lane, as the page shows it.
 *
 * The engine writes each refusal down (engine/refusals.mjs): a call that is the owner's to make, a `git push` or
 * `git commit` by a bot kept from it, a change on GitHub through `gh`. This asks for the last week by bot and
 * says it in one line a bot; the bot's page shows its own line, Status shows the bots that have one.
 */
import { call, companyId, orElse } from './engine.mjs'

const once = (n) => (n === 1 ? 'once' : `${n} times`)

/** What it tried, most often first: "git push (2); gh pr create". */
const tried = (bot, most = 4) => `${(bot.what || []).slice(0, most).map((w) => (w.times > 1 ? `${w.what} (${w.times})` : w.what)).join('; ')}${(bot.what || []).length > most ? ` and ${bot.what.length - most} more` : ''}`

/** One bot's refusals in a sentence: "Tried something outside its lane 3 times this week: git push (2); gh pr create". */
export function laneLine(bot, days = 7) {
  const what = (bot.what || []).slice(0, 3).map((w) => (w.times > 1 ? `${w.what} (${w.times})` : w.what)).join('; ')
  const more = (bot.what || []).length > 3 ? ` and ${bot.what.length - 3} more` : ''
  return `Tried something outside its lane ${once(bot.times)} ${days === 7 ? 'this week' : `in ${days} days`}${what ? `: ${what}${more}` : ''}`
}

/**
 * @returns {null | { days, total, bots: Array<{ botId, bot, times, runs, last, what: Array<{ what, times }>, line }> }}
 *   null from an engine that does not write refusals down.
 */
export async function laneView({ days = 7, ...options } = {}) {
  const got = await orElse(companyId(options).then((id) => call(`/companies/${id}/refusals?days=${days}`, options)), null)
  if (!got || !Array.isArray(got.bots)) return null
  return { days, total: got.total || 0, bots: got.bots.map((b) => ({ ...b, line: laneLine(b, days), tried: tried(b) })) }
}

/** One bot's part, for its page: null when it was refused nothing. */
export const laneOf = (view, botId) => view?.bots.find((b) => b.botId === botId) || null

/** The Status page's box: the bots that were refused something, most first. Nothing when none was. */
export function laneBlocks(view, { most = 6 } = {}) {
  if (!view || !view.total) return []
  return [{
    kind: 'rows', wide: true,
    title: `Refused outside their lane ${view.days === 7 ? 'this week' : `in ${view.days} days`}: ${view.total}`,
    items: view.bots.slice(0, most).map((b) => ({
      title: b.bot,
      detail: b.tried || tried(b),
      note: `Each was refused; nothing went out. ${b.runs ? `In ${b.runs} run${b.runs === 1 ? '' : 's'}.` : ''}`.trim(),
      right: once(b.times),
      tone: 'warn',
    })),
  }]
}
