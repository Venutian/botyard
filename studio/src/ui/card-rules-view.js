/**
 * Standing rules for cards on the page (server/lib/card-rules.mjs): the "Always for this kind" part of a card,
 * what a rule would have answered in the last 30 days (shown before it is saved), and the list of rules under
 * Needs you, each with Remove. A card about money, a store release, deleting work that is not merged, final art
 * or a sign-in has no such part: the server gives it no rule to offer, and refuses one if asked.
 */
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/**
 * The "Always for this kind" part of a waiting card, or '' when the card may not get a rule. A yes-or-no card
 * tries the rule with its yes or its no; a question tries it with the choice picked in the card.
 */
export function alwaysHtml(card) {
  const q = card?.question
  if (!q?.rule) return ''
  const tries = card.kind === 'confirm'
    ? `<button type="button" class="btn small" data-always="try" data-as="accept">Always “${esc(q.accept)}”</button><button type="button" class="btn ghost small" data-always="try" data-as="reject">Always “${esc(q.reject)}”</button>`
    : '<button type="button" class="btn small" data-always="try" data-as="respond">Always this answer</button>'
  return `<details class="always">
      <summary>Always for this kind</summary>
      <p class="hint">Kind: ${esc(q.rule.words)}. Your answer is saved as a rule and given to every later card of this kind. First you see which cards of the last 30 days it would have answered.</p>
      <div class="row"><label>From <select name="always-bot"><option value="this">this bot</option><option value="any">any bot</option></select></label>
        <label>In <select name="always-project"><option value="this">this project</option><option value="any">any project</option></select></label></div>
      <div class="row">${tries}</div>
      <div data-part="always-out" aria-live="polite"></div>
    </details>`
}

/** Whose cards the rule is for, as picked in the card: `{ bot, project }`, each "this" or "any". */
export function scopeFrom(cardEl) {
  const pick = (name) => (cardEl?.querySelector(`select[name="${name}"]`)?.value === 'any' ? 'any' : 'this')
  return { bot: pick('always-bot'), project: pick('always-project') }
}

/** What a try found, with the button that saves the rule and sends the answer. */
export function tryHtml(out) {
  if (!out?.rule) return ''
  const cards = (out.cards || []).map((c) => `<li>${c.job ? `${esc(c.job)} · ` : ''}${esc(c.title)} <small>answered: ${esc(c.answer)}</small></li>`).join('')
  const more = out.count > (out.cards || []).length ? `<li><small>and ${out.count - out.cards.length} more</small></li>` : ''
  return `<div class="always-try">
      <p><b>The rule:</b> ${esc(out.rule.line)}</p>
      <p>${esc(out.line)}</p>
      ${cards ? `<ul>${cards}${more}</ul>` : ''}
      <div class="row"><button type="button" class="btn primary small" data-always="save">Save rule and answer</button><button type="button" class="btn ghost small" data-always="cancel">Cancel</button></div>
    </div>`
}

/** The rules under Needs you: one line each, how often it was used, and Remove. '' when there is none. */
export function rulesHtml(view) {
  const rules = view?.rules || []
  if (!rules.length) return ''
  const rows = rules.map((r) => `<div class="ask digest-card read rule">
      <span class="kind"><span class="state info">Rule</span> ${esc(r.kindWords)}</span>
      <b>${esc(r.answerWords)}</b>
      <small>From ${esc(r.bot || 'any bot')}, in ${esc(r.project || 'any project')}. ${esc(r.used)}.</small>
      <span class="sort"><button type="button" class="btn ghost small" data-act="rule-remove" data-rule="${esc(r.id)}" title="The rule stops now. Cards it already answered stay answered">Remove</button></span>
    </div>`).join('')
  return `<details class="rules"><summary>Standing rules (${rules.length})</summary>
      <p class="hint">Answers you gave with “Always for this kind”. A card that matches one is answered at once and listed under Decided for you, where you can take it back.</p>${rows}</details>`
}
