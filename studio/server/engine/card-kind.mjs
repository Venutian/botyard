/**
 * What kind of decision an owner card is (docs/digest.md), worked out from the card alone.
 *
 *   must     only the owner may answer: money, deleting work that is not merged, a store release, final art,
 *            a sign-in; a card whose answer the engine could not take back; a card with no default answer
 *   default  everything else. It carries the answer the bot would choose, and the engine applies that answer
 *            by itself when the card has waited a day (digest.mjs)
 *
 * What a card is about is its stated kind (`decisionKind`, one of DECISION_KINDS), said by whoever opens the card.
 * Five of them are always the owner's: money, release, delete, art and signin. The card's words are still read,
 * but only as a safety net: they can raise a card to one of the five, and never lower a card that states one.
 *
 * Nothing here reads the store, so the code that writes cards and the code that reads them share it.
 */

export const DAY_MS = 24 * 3600 * 1000
/** How long a default card waits for the owner before its default is applied. */
export const DEFAULT_AFTER_MS = DAY_MS
/** How long an answer applied by default can be taken back. */
export const REVERSE_FOR_MS = 7 * DAY_MS

// Spending, not selling: "which colour for the buy button" and "how does a buyer pay" are design; "buy the font
// licence" and "do we pay for it" are a spend. An amount of money is always the owner's.
const MONEY = /\b(spend|spending|(?:pay|paying) for|(?:we|you|i) (?:pay|buy)|(?:buy|buying|purchase|purchasing) (?:a|an|the|this|that|it|more|another|\d)|paid plan|subscribe to|subscription|invoice|budget|billing|refund|credit card)\b|[$€£]\s?\d|\b\d+(?:[.,]\d+)?\s?(?:eur|usd|gbp|sek|dollars?|euros?)\b/
const DELETE = /\b(delete|deleting|remove|removing|discard|discarding|throw away|wipe|force[- ]push)\b[^.?!\n]*\b(branch|branches|worktrees?|commits?|unmerged|not merged|work)\b|\b(unmerged|not (?:yet )?merged)\b[^.?!\n]*\b(delete|remove|discard|drop)\b/
const RELEASE = /\b(app store|play store|google play|testflight|steam|itch\.io|the stores?)\b[^.?!\n]*\b(release|submit|submission|publish|go live|sent? for review)\b|\b(release|submit|publish|send)\b[^.?!\n]*\b(app store|play store|google play|testflight|steam|itch\.io|the stores?|store review)\b/
const ART = /\bfinal (art|artwork|logo|icon|cover|capsule|key art|illustration)\b/
const SIGN_IN = /\b(sign[- ]?in|sign[- ]?up|log[- ]?in|password|passkey|2fa|two[- ]factor|api key|access token|credentials|oauth|verification code)\b/

/** The five things only the owner decides, each with the words a card shows for it. */
export const MUST_TOPICS = [
  ['money', MONEY, 'It spends money'],
  ['delete', DELETE, 'It deletes work that is not merged'],
  ['release', RELEASE, 'It is a store release'],
  ['art', ART, 'It is final art'],
  ['sign-in', SIGN_IN, 'It needs your sign-in'],
]

/** The five kinds only the owner answers: no default is applied to them and no standing rule can be made for them. */
export const OWNER_KINDS = ['money', 'release', 'delete', 'art', 'signin']

/**
 * The kinds no standing rule can be made for: the owner's five, and sending or publishing, which goes out under the
 * owner's name and cannot be taken back. (A sending card still gets its day's default where it has one.)
 */
export const NO_RULE_KINDS = [...OWNER_KINDS, 'send']
export const mayHaveRule = (value) => !NO_RULE_KINDS.includes(value)

/**
 * Every kind a card may state, each with the words a page shows for it. The ordinary ones are what cards are
 * used for: a yes to merge finished work, a call or a post held for the owner's yes, a tool, folder or command
 * a bot was refused, a choice between ways to do the work, and a track's gate. `other` is everything else.
 */
export const DECISION_KINDS = [
  ['money', 'Spending money'],
  ['release', 'A store release'],
  ['delete', 'Deleting work that is not merged'],
  ['art', 'Final art'],
  ['signin', 'A sign-in'],
  ['merge', 'Merging finished work'],
  ['send', 'Sending or publishing'],
  ['access', 'A tool, folder or command a bot may use'],
  ['choice', 'A choice between ways to do the work'],
  ['gate', 'A step of a track that waits for a yes'],
  ['other', 'Anything else'],
]
const KIND_IDS = new Set(DECISION_KINDS.map(([id]) => id))
/** A word-guessed topic as the kind it raises a card to. */
const KIND_OF_TOPIC = { 'sign-in': 'signin' }
const TOPIC_OF_KIND = { signin: 'sign-in' }

const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

/** A kind as it is written down: lower case, "sign-in" and "sign in" read as signin. '' when nothing was said. */
export const kindId = (value) => flat(value).toLowerCase().replace(/[\s_-]+/g, '')
/** Whether a kind is one of the list. */
export const isCardKind = (value) => KIND_IDS.has(value)
export const isOwnerKind = (value) => OWNER_KINDS.includes(value)

/** The kind the card states, or '' when it states none (or one that is not on the list). */
export function statedKind(card = {}) {
  const said = kindId(card.decisionKind ?? card.payload?.decisionKind)
  return KIND_IDS.has(said) ? said : ''
}

/** Everything a card asks, as one line of text: its title, its question and what can be chosen. */
export function cardText(card = {}) {
  const payload = card.payload || {}
  const parts = [card.title, payload.prompt || card.summary]
  for (const q of Array.isArray(payload.questions) ? payload.questions : []) {
    parts.push(q?.prompt)
    for (const o of Array.isArray(q?.options) ? q.options : []) parts.push(o?.label, o?.description)
  }
  return flat(parts.filter(Boolean).join(' . '))
}

/**
 * The question a card asks, in the form two cards are compared by: the same words asked again are the same
 * question, whatever the round, the count in the title or the spacing.
 */
export function askText(card = {}) {
  const payload = card.payload || {}
  const asked = Array.isArray(payload.questions) && payload.questions.length ? payload.questions.map((q) => `${q?.prompt}${String(q?.selectionMode ?? q?.answerMode ?? '').toLowerCase().startsWith('multi') ? ' [pick several]' : ''}`).join(' | ') : payload.prompt || card.summary || card.title
  return flat(asked).toLowerCase().replace(/\s*\((?:asked \d+ times|round \d+)\)/g, '').slice(0, 2000)
}

const RECOMMENDED = /\(recommended\)|\brecommended\b/i

/**
 * The answer the bot would choose, or null when the card names none. A yes-or-no card says it as
 * `payload.default` ("accept" or "reject", with `defaultReason` for a no). A question card says it per question:
 * `default` (an option's id) on the question, `recommended: true` on an option, or "(recommended)" in its label.
 * Every question that must be answered needs one, or the card has no default.
 */
export function defaultOf(card = {}) {
  const payload = card.payload || {}
  if (card.kind === 'request_confirmation') {
    const said = flat(typeof payload.default === 'object' ? payload.default?.answer : payload.default).toLowerCase()
    const answer = ['accept', 'yes'].includes(said) ? 'accept' : ['reject', 'no'].includes(said) ? 'reject' : ''
    if (!answer) return null
    return { answer, label: flat(answer === 'accept' ? payload.acceptLabel || 'Yes' : payload.rejectLabel || 'No').slice(0, 200), ...(answer === 'reject' && payload.defaultReason ? { reason: flat(payload.defaultReason).slice(0, 2000) } : {}) }
  }
  if (card.kind !== 'ask_user_questions' || !Array.isArray(payload.questions) || !payload.questions.length) return null
  const answers = []
  const labels = []
  for (const q of payload.questions) {
    const options = (Array.isArray(q?.options) ? q.options : []).filter((o) => o && !o.freeText)
    const named = q?.default ?? q?.defaultOptionId ?? payload.defaults?.[q?.id]
    const pick = options.find((o) => named !== undefined && named !== null && String(o.id) === String(named)) || options.find((o) => o.recommended === true) || options.find((o) => RECOMMENDED.test(String(o.label || '')))
    if (!pick) {
      if (q?.required === false) continue
      return null
    }
    answers.push({ questionId: q.id, optionIds: [pick.id] })
    labels.push(flat(pick.label))
  }
  return answers.length ? { answers, label: labels.join(', ').slice(0, 200) } : null
}

/**
 * What a card is about: the kind it states, unless that is an ordinary one and its words name one of the five
 * things only the owner decides. Then the words win (`raised`), so a card can be raised and never lowered.
 */
export function decisionOf(card = {}) {
  const stated = statedKind(card)
  if (isOwnerKind(stated)) return { decision: stated, stated, raised: false }
  const text = cardText(card).toLowerCase()
  for (const [topic, pattern] of MUST_TOPICS) if (pattern.test(text)) return { decision: KIND_OF_TOPIC[topic] || topic, stated, raised: true }
  return { decision: stated || 'other', stated, raised: false }
}

/**
 * The kind a standing rule for this card would be for, or '' when no rule may answer it: it is about one of the
 * five, or the card (or the engine) says it waits for the owner's own answer.
 */
export function ruleKindOf(card = {}) {
  if (card.ownerKind === 'must' || card.payload?.ownerKind === 'must') return ''
  const { decision } = decisionOf(card)
  return isOwnerKind(decision) ? '' : decision
}

/** The words a page shows for a kind. */
export const kindWords = (kind) => DECISION_KINDS.find(([id]) => id === kind)?.[1] || String(kind || '')

/**
 * A card's kind and why. `must` wins every doubt: the card (or the engine, for a gate) says so, it states or its
 * words name one of the five things, or there is no default to apply.
 */
export function kindOf(card = {}) {
  const payload = card.payload || {}
  if (card.ownerKind === 'must' || payload.ownerKind === 'must') return { kind: 'must', topic: 'said', why: flat(payload.mustWhy || card.mustWhy).slice(0, 200) || 'It waits for your own answer' }
  const { decision } = decisionOf(card)
  if (isOwnerKind(decision)) {
    const topic = TOPIC_OF_KIND[decision] || decision
    return { kind: 'must', topic, why: MUST_TOPICS.find(([id]) => id === topic)[2] }
  }
  const choice = defaultOf(card)
  if (!choice) return { kind: 'must', topic: 'no-default', why: 'It names no default answer' }
  return { kind: 'default', topic: '', why: '', default: choice }
}

/**
 * What the engine keeps on a card about the owner's decision: must or default, why, what it is about
 * (`decision`, one of DECISION_KINDS), the default and when it applies.
 * The clock starts at `now`: when the card is made, when its question changes, or when a card made before this
 * existed is first seen.
 */
export function ownerOf(card, now) {
  const found = kindOf(card)
  const { decision } = decisionOf(card)
  if (found.kind === 'must') return { kind: 'must', topic: found.topic, why: found.why, decision, default: null, applyAt: null, since: new Date(now).toISOString() }
  return { kind: 'default', topic: '', why: '', decision, default: found.default, applyAt: new Date(now + DEFAULT_AFTER_MS).toISOString(), since: new Date(now).toISOString() }
}
