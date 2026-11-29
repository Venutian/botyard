/**
 * Standing rules for cards as the page and the phone use them: the list, a draft tried on the last 30 days, a
 * rule removed, and a card answered "Always for this kind". The engine decides all of it and refuses what a rule
 * may never do (server/engine/card-rules.mjs); this checks what is asked and adds the short words a screen prints.
 */
import { EngineError, call, companyId } from './engine.mjs'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VERBS = new Set(['respond', 'accept', 'reject'])
const MAX_ANSWERS = 20
const MAX_TEXT = 4000

/** How often a rule was used and when last: "Not used yet", "Used once, on 25 Nov", "Used 4 times, last on 25 Nov". */
export function usedWords(rule = {}) {
  const uses = Number(rule.uses) || 0
  if (!uses) return 'Not used yet'
  const at = Date.parse(rule.lastUsedAt || '')
  const day = Number.isFinite(at) ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''
  return uses === 1 ? `Used once${day ? `, on ${day}` : ''}` : `Used ${uses} times${day ? `, last on ${day}` : ''}`
}

/** What a try found, in one line: "It would have answered 3 cards in the last 30 days." */
export const tryWords = (out = {}) => (out.count ? `It would have answered ${out.count} card${out.count === 1 ? '' : 's'} in the last ${out.days} days.` : `It would not have answered any card in the last ${out.days} days.`)

const scope = (always) => ({ bot: always?.bot === 'any' ? 'any' : 'this', project: always?.project === 'any' ? 'any' : 'this' })
const answerView = (answer) => ({ questionId: String(answer?.questionId || ''), optionIds: Array.isArray(answer?.optionIds) ? answer.optionIds.map(String) : [], ...(typeof answer?.otherText === 'string' && answer.otherText.trim() ? { otherText: answer.otherText.slice(0, MAX_TEXT) } : {}) })

/** An answer to a card as the engine takes it, checked: which card, the verb, and what was answered. */
function answerBody({ jobId, cardId, verb, answers, reason, always } = {}) {
  if (!ID.test(String(jobId || '')) || !ID.test(String(cardId || ''))) throw new EngineError(400, 'Say which card the rule starts from')
  if (!VERBS.has(verb)) throw new EngineError(400, 'Answer the card first: a rule repeats that answer')
  if (verb === 'respond' && !(Array.isArray(answers) && answers.length && answers.length <= MAX_ANSWERS)) throw new EngineError(400, 'Answer the question first')
  const note = typeof reason === 'string' ? reason.trim().slice(0, MAX_TEXT) : ''
  return { ...(verb === 'respond' ? { answers: answers.map(answerView) } : {}), ...(verb === 'reject' && note ? { reason: note } : {}), always: scope(always) }
}

/** The live rules, each with how often it was used, and the kinds a card may state. */
export async function rulesView(options) {
  const out = await call(`/companies/${await companyId(options)}/card-rules`, options)
  return { rules: (out.rules || []).map((r) => ({ ...r, used: usedWords(r) })), kinds: out.kinds || [] }
}

/**
 * Try the rule an answer would make, before it is saved: the cards of the last 30 days it would have answered
 * (how many, and the newest few). Nothing is written.
 */
export async function tryRule(asked = {}, options) {
  const body = answerBody(asked)
  const out = await call(`/companies/${await companyId(options)}/card-rules/preview`, { ...options, method: 'POST', body: { jobId: asked.jobId, cardId: asked.cardId, verb: asked.verb, ...body } })
  return { ...out, line: tryWords(out) }
}

/** Answer a card and save the answer as a rule for its kind. The rule that was made comes back. */
export async function answerAlways(asked = {}, options) {
  const body = answerBody(asked)
  const out = await call(`/issues/${asked.jobId}/interactions/${asked.cardId}/${asked.verb}`, { ...options, method: 'POST', body })
  return { ok: true, rule: out?.madeRule ? { ...out.madeRule, used: usedWords(out.madeRule) } : null }
}

/** Remove a rule: it answers nothing from now on. The list as it is after. */
export async function removeRule(id, options) {
  if (!ID.test(String(id || ''))) throw new EngineError(400, 'Say which rule to remove')
  await call(`/card-rules/${id}`, { ...options, method: 'DELETE' })
  return rulesView(options)
}
