/**
 * Standing rules for cards: an answer the owner gave once, for every later card of one kind.
 *
 * The owner answers a card "Always for this kind". That saves a rule: the kind (card-kind.mjs), the bot that
 * asked (or any), the project (or any) and the answer to give. A card made later that matches a live rule is
 * answered at once, on the same path the owner's own answer takes, so the bot is woken and a track's gate goes
 * on exactly as it would. The card keeps one mark, which rule answered it, and for seven days the owner can take
 * the answer back the way a default is taken back (digest.mjs).
 *
 * What a rule can never do: answer a card about money, a store release, deleting work that is not merged, final
 * art or a sign-in, or a card the engine says waits for the owner's own answer. That is refused here, when a rule
 * is made and again each time one is matched, so no page has to hide it.
 *
 * The answer a rule gives is one of:
 *   accept, reject     for a yes-or-no card (a no carries its reason)
 *   recommended        the answer the card itself names as its default
 *   option             the choice with this label, on a card with one question
 */
import { randomUUID } from 'node:crypto'
import { ownerOnly } from './caller.mjs'
import { DECISION_KINDS, OWNER_KINDS, REVERSE_FOR_MS, decisionOf, defaultOf, isCardKind, isOwnerKind, kindId } from './card-kind.mjs'
import { Refused, note, settleCard } from './write.mjs'

/** How far back a draft rule is tried before it is saved. */
export const PREVIEW_DAYS = 30
/** How many of the cards a draft would have answered are named. */
export const PREVIEW_TITLES = 5
const DAY_MS = 24 * 3600 * 1000
const OWNER = { user: 'local-board' }
const ANSWERS = new Set(['accept', 'reject', 'recommended', 'option'])
const NEVER = 'No rule can answer a card about money, a store release, deleting work that is not merged, final art or a sign-in. You answer each of those yourself'

const iso = (now) => new Date(now).toISOString()
const flat = (value, most = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most)
/** A choice's label as two cards are compared by: the same words, with or without "(recommended)". */
const plain = (label) => flat(label).toLowerCase().replace(/\s*\(recommended\)/g, '').trim()
const kindWords = (kind) => DECISION_KINDS.find(([id]) => id === kind)?.[1] || kind
const positionOf = (store, id) => store.row('SELECT position FROM cards WHERE id = ?', id).position

/** Who asked and for which project: what a rule is matched on besides the card's kind. */
export function cardFacts(card, job) {
  return {
    kind: decisionOf(card).decision,
    said: card.ownerKind === 'must' || card.payload?.ownerKind === 'must',
    botId: job?.conversationAgentId || card.createdByAgentId || job?.assigneeAgentId || null,
    projectId: job?.projectId || null,
  }
}

/** The answer a rule holds, checked: `{ type, label?, reason? }`. */
function answerOf(given = {}) {
  const type = flat(given?.type ?? given, 20).toLowerCase()
  if (!ANSWERS.has(type)) throw new Refused(400, 'A rule gives one answer: accept, reject, recommended or option')
  if (type === 'option') {
    const label = plain(given.label)
    if (!label) throw new Refused(400, 'Say which choice the rule gives')
    return { type, label }
  }
  if (type === 'reject') return { type, ...(flat(given.reason, 2000) ? { reason: flat(given.reason, 2000) } : {}) }
  return { type }
}

/** A draft rule, checked: its kind is on the list and is not one of the five that are the owner's. */
export function draftRule(store, companyId, given = {}) {
  const kind = kindId(given.kind)
  if (!isCardKind(kind)) throw new Refused(400, `A rule is for one kind of card: ${DECISION_KINDS.map(([id]) => id).filter((id) => !isOwnerKind(id)).join(', ')}`)
  if (isOwnerKind(kind)) throw new Refused(403, NEVER)
  const botId = given.botId ? String(given.botId) : null
  const projectId = given.projectId ? String(given.projectId) : null
  if (botId && !store.row('SELECT id FROM agents WHERE id = ?', botId)) throw new Refused(404, 'Agent not found')
  if (projectId && !store.row('SELECT id FROM projects WHERE id = ?', projectId)) throw new Refused(404, 'Project not found')
  return { companyId, kind, botId, projectId, answer: answerOf(given.answer) }
}

/**
 * The rule an answer to this card would make: the card's kind, the bot and project (each "this" or "any"), and
 * the answer just given. Refused for a card no rule may answer, and for an answer a rule cannot repeat.
 */
export function ruleFromAnswer(store, card, job, verb, body = {}, always = {}) {
  const facts = cardFacts(card, job)
  if (isOwnerKind(facts.kind)) throw new Refused(403, NEVER)
  if (facts.said) throw new Refused(403, 'This card waits for your own answer each time, so it cannot get a rule')
  let answer
  if (verb === 'accept' || verb === 'reject') {
    if (card.kind !== 'request_confirmation') throw new Refused(400, 'This card is a question: answer it')
    answer = verb === 'accept' ? { type: 'accept' } : { type: 'reject', reason: body.reason }
  } else if (verb === 'respond') {
    const answers = Array.isArray(body.answers) ? body.answers : []
    const picked = (a) => (Array.isArray(a?.optionIds) ? a.optionIds.map(String) : [])
    const usual = defaultOf(card)
    const same = usual?.answers && usual.answers.length === answers.length && usual.answers.every((d) => { const a = answers.find((x) => String(x?.questionId) === String(d.questionId)); return a && !a.otherText && String(picked(a)) === String(d.optionIds.map(String)) })
    const questions = card.payload?.questions || []
    if (same) answer = { type: 'recommended' }
    else if (questions.length === 1 && answers.length === 1 && picked(answers[0]).length === 1 && !answers[0].otherText) {
      const option = (questions[0].options || []).find((o) => String(o.id) === picked(answers[0])[0] && !o.freeText)
      if (!option) throw new Refused(400, 'That is not one of the card\'s choices')
      answer = { type: 'option', label: option.label }
    } else throw new Refused(400, 'A rule gives one answer. This answer has several parts or words of your own, so it cannot be a rule')
  } else throw new Refused(400, 'A rule is made from an answer: respond, accept or reject')
  const any = (side) => String(always?.[side] || 'this') === 'any'
  return draftRule(store, card.companyId || job.companyId, { kind: facts.kind, botId: any('bot') ? null : facts.botId, projectId: any('project') ? null : facts.projectId, answer })
}

/**
 * What a rule answers this card with, or null when it does not answer it: `{ verb, body, label }`, the verb and
 * body the owner's own answer would have.
 */
export function answerFor(rule, card, job) {
  if (!rule || rule.removedAt) return null
  const facts = cardFacts(card, job)
  if (facts.said || isOwnerKind(facts.kind) || facts.kind !== rule.kind) return null
  if (rule.botId && rule.botId !== facts.botId) return null
  if (rule.projectId && rule.projectId !== facts.projectId) return null
  const payload = card.payload || {}
  const confirm = card.kind === 'request_confirmation'
  const { type } = rule.answer || {}
  if (type === 'accept' || type === 'reject') {
    if (!confirm) return null
    return type === 'accept' ? { verb: 'accept', body: {}, label: flat(payload.acceptLabel || 'Yes') } : { verb: 'reject', body: rule.answer.reason ? { reason: rule.answer.reason } : {}, label: flat(payload.rejectLabel || 'No') }
  }
  if (type === 'recommended') {
    const usual = defaultOf(card)
    if (!usual) return null
    if (confirm) return usual.answer === 'accept' ? { verb: 'accept', body: {}, label: usual.label } : { verb: 'reject', body: usual.reason ? { reason: usual.reason } : {}, label: usual.label }
    return { verb: 'respond', body: { answers: usual.answers }, label: usual.label }
  }
  if (type === 'option') {
    const questions = Array.isArray(payload.questions) ? payload.questions : []
    if (card.kind !== 'ask_user_questions' || questions.length !== 1) return null
    const option = (questions[0].options || []).find((o) => o && !o.freeText && plain(o.label) === rule.answer.label)
    return option ? { verb: 'respond', body: { answers: [{ questionId: questions[0].id, optionIds: [option.id] }] }, label: flat(option.label) } : null
  }
  return null
}

const live = (store, companyId) => store.objects('SELECT raw FROM card_rules WHERE company_id = ? AND removed_at IS NULL ORDER BY created_at DESC', companyId)
/** How narrow a rule is: one for this bot in this project is asked before one for any. */
const narrow = (rule) => (rule.botId ? 2 : 0) + (rule.projectId ? 1 : 0)

/** The live rule that answers this card and its answer, the narrowest first, or null. */
export function ruleFor(store, card, job) {
  for (const rule of live(store, card.companyId || job.companyId).sort((a, b) => narrow(b) - narrow(a))) {
    const answer = answerFor(rule, card, job)
    if (answer) return { rule, answer }
  }
  return null
}

/** The answer a rule holds, in the words a page prints. */
export function answerWords(answer = {}) {
  if (answer.type === 'accept') return 'Yes'
  if (answer.type === 'reject') return answer.reason ? `No: ${answer.reason}` : 'No'
  if (answer.type === 'recommended') return 'The answer the bot recommends'
  return `The choice "${answer.label}"`
}

/** A rule as the pages read it: with the names of its bot and project, and one line that says all of it. */
export function ruleView(store, rule) {
  const bot = rule.botId ? store.row('SELECT name FROM agents WHERE id = ?', rule.botId)?.name || 'a bot that was removed' : ''
  const project = rule.projectId ? store.row('SELECT name FROM projects WHERE id = ?', rule.projectId)?.name || 'a project that was removed' : ''
  const gives = answerWords(rule.answer)
  return {
    id: rule.id || '', kind: rule.kind, kindWords: kindWords(rule.kind), botId: rule.botId, bot, projectId: rule.projectId, project, answer: rule.answer, answerWords: gives,
    line: `${kindWords(rule.kind)}, from ${bot || 'any bot'}, in ${project || 'any project'}: ${gives}`,
    uses: rule.uses || 0, lastUsedAt: rule.lastUsedAt || null, createdAt: rule.createdAt || null,
  }
}

/** Save a rule. One with the same kind, bot and project is the rule already there, given the new answer. */
export function saveRule(store, draft, { now = Date.now(), actor, fromCardId = null } = {}) {
  ownerOnly(actor, 'makes a standing rule')
  const checked = draftRule(store, draft.companyId, draft)
  const before = live(store, checked.companyId).find((r) => r.kind === checked.kind && r.botId === checked.botId && r.projectId === checked.projectId)
  const rule = before
    ? { ...before, answer: checked.answer, updatedAt: iso(now) }
    : { id: randomUUID(), ...checked, uses: 0, lastUsedAt: null, fromCardId, createdAt: iso(now), updatedAt: iso(now), removedAt: null }
  store.put('card_rules', rule)
  note(store, 'card_rule.saved', { type: 'card_rule', id: rule.id }, actor, { kind: rule.kind, botId: rule.botId, projectId: rule.projectId, answer: rule.answer.type }, now)
  return rule
}

/**
 * A card just made is answered by the rule that matches it, if one does. The answer goes the way the owner's
 * own goes (settleCard), then the card is marked with the rule, and the rule with its use. Returns the card as
 * it is after, or null when no rule answers it.
 */
export function answerByRule(store, card, job, { now = Date.now() } = {}) {
  if (card.status !== 'pending') return null
  const found = ruleFor(store, card, job)
  if (!found) return null
  const { rule, answer } = found
  const settled = settleCard(store, job.id, card.id, answer.verb, answer.body, { now, actor: OWNER })
  const mark = { id: rule.id, kind: rule.kind, line: ruleView(store, rule).line }
  const marked = {
    ...settled, resolvedBy: 'rule', answeredByRule: mark,
    owner: { ...settled.owner, default: { label: answer.label }, rule: mark, appliedAt: iso(now), reverseUntil: iso(now + REVERSE_FOR_MS) },
  }
  store.put('cards', marked, { position: positionOf(store, card.id) })
  store.put('card_rules', { ...rule, uses: (rule.uses || 0) + 1, lastUsedAt: iso(now) })
  note(store, 'issue.interaction_answered_by_rule', { type: 'issue', id: job.id }, { user: 'engine:rule' }, { kind: card.kind, cardId: card.id, ruleId: rule.id, answer: answer.label }, now)
  return marked
}

/** The live rules, the newest first, and the kinds a card may state (which of them can have a rule). */
export function listRules(store, companyId) {
  if (!store.row('SELECT id FROM company WHERE id = ?', companyId)) throw new Refused(404, 'Company not found')
  return { rules: live(store, companyId).map((r) => ruleView(store, r)), kinds: DECISION_KINDS.map(([id, words]) => ({ id, words, rule: !OWNER_KINDS.includes(id) })) }
}

/**
 * Remove a rule. It answers nothing from now on; the cards it answered stay answered. The row is kept, marked
 * removed, so those cards can still say which rule it was.
 */
export function removeRule(store, id, { now = Date.now(), actor } = {}) {
  ownerOnly(actor, 'removes a standing rule')
  const rule = store.object('SELECT raw FROM card_rules WHERE id = ?', id)
  if (!rule || rule.removedAt) throw new Refused(404, 'Rule not found')
  store.put('card_rules', { ...rule, removedAt: iso(now), updatedAt: iso(now) })
  note(store, 'card_rule.removed', { type: 'card_rule', id }, actor, { kind: rule.kind }, now)
  return { ok: true, id }
}

/**
 * Try a draft rule on the cards of the last 30 days: how many it would have answered, and the newest few.
 * The draft is given whole (`kind`, `botId`, `projectId`, `answer`), or as the answer to a card (`jobId`,
 * `cardId`, `verb`, `answers` or `reason`, `always`). Nothing is written.
 */
export function previewRule(store, companyId, body = {}, { now = Date.now(), actor } = {}) {
  ownerOnly(actor, 'tries a standing rule')
  if (!store.row('SELECT id FROM company WHERE id = ?', companyId)) throw new Refused(404, 'Company not found')
  let draft
  if (body.cardId) {
    const job = store.object('SELECT raw FROM jobs WHERE id = ? OR identifier = ?', body.jobId, body.jobId)
    const card = job && store.object('SELECT raw FROM cards WHERE id = ? AND job_id = ?', body.cardId, job.id)
    if (!card) throw new Refused(404, 'Interaction not found')
    draft = ruleFromAnswer(store, card, job, String(body.verb || ''), body, body.always)
  } else draft = draftRule(store, companyId, body)
  const matched = []
  for (const card of store.objects('SELECT raw FROM cards WHERE created_at >= ? ORDER BY created_at DESC', iso(now - PREVIEW_DAYS * DAY_MS))) {
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', card.issueId)
    const answer = job && answerFor(draft, card, job)
    if (answer) matched.push({ id: card.id, jobId: job.id, job: job.conversationAgentId ? '' : job.identifier || '', title: flat(card.title) || 'A card', askedAt: card.createdAt, answer: answer.label })
  }
  return { rule: ruleView(store, draft), days: PREVIEW_DAYS, count: matched.length, cards: matched.slice(0, PREVIEW_TITLES) }
}

const one = '([^/]+)'
/** The paths that change a rule or try one: (store, parts, body, ctx) → [status, answer]. */
export const RULE_WRITES = [
  ['POST', new RegExp(`^/companies/${one}/card-rules/preview$`), (s, p, b, c) => [200, previewRule(s, p[0], b, c)]],
  ['DELETE', new RegExp(`^/card-rules/${one}$`), (s, p, b, c) => [200, removeRule(s, p[0], c)]],
]

/** The answer for the rules' list, or null when it is another path. */
export function readRules(store, where) {
  const match = new RegExp(`^/companies/${one}/card-rules$`).exec(where)
  return match ? { status: 200, body: listRules(store, decodeURIComponent(match[1])) } : null
}
