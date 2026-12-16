/**
 * What every waiting card shows on the map besides its question, the same in a chat, on a job and in the answer
 * tray (the phone draws the same parts in src/ui/CardFacts.tsx):
 *
 *   factsHtml    what the owner agrees to: the steps, the cost, the risk and how to undo it, as the bot said them.
 *                A card only the owner may answer says so when it does not say how to undo.
 *   laterHtml    "Later": set the card aside for an hour, until tomorrow at 9:00 or until Monday at 9:00, and on a
 *                card set aside, when it comes back and "Bring it back".
 *   keyHtml      a key card's hidden field. The key goes to a file only the owner can read, never into a chat or a job.
 */
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export const LATER = [['hour', 'For an hour'], ['tomorrow', 'Tomorrow, 9:00'], ['monday', 'Monday, 9:00']]

/** "Mon 09:00" in the reader's own time. */
export function whenWords(at) {
  const d = new Date(at)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

/** The four parts of a card, or '' when the card says none and need not. */
export function factsHtml(q = {}) {
  const f = q.facts
  if (!f) return ''
  const row = (label, text, warn = false) => `<div class="fact${warn ? ' warn' : ''}"><dt>${label}</dt><dd>${esc(text)}</dd></div>`
  const parts = [
    f.what?.length ? `<div class="fact"><dt>What happens</dt><dd><ol>${f.what.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></dd></div>` : '',
    f.cost ? row('Cost', f.cost) : '',
    f.risk ? row('Risk', f.risk) : '',
    f.undo ? row('How to undo', f.undo) : q.must ? row('How to undo', 'The bot did not say', true) : '',
  ].join('')
  return parts ? `<dl class="card-facts">${parts}</dl>` : ''
}

/** The "Later" control, or when a set-aside card comes back and the button that brings it back now. */
export function laterHtml(q = {}) {
  if (q.snoozedUntil) {
    return `<p class="card-later is-aside"><span>Set aside until ${esc(whenWords(q.snoozedUntil))}</span><button type="button" class="btn ghost small" data-later="back">Bring it back</button></p>`
  }
  return `<details class="card-later"><summary class="btn ghost small">Later</summary><div class="later-pick" role="group" aria-label="Set aside until">${LATER.map(([id, label]) => `<button type="button" class="btn ghost small" data-later="${id}">${label}</button>`).join('')}</div></details>`
}

/** A key card's prompt, its four parts and its field, in the same order as every other card. */
export function keyHtml(q = {}) {
  return `${q.prompt ? `<p class="prompt">${esc(q.prompt)}</p>` : ''}
    ${q.url && /^https?:\/\//i.test(q.url) ? `<p><a href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">Where to get it</a></p>` : ''}
    ${factsHtml(q)}
    <label class="key-field"><span>Paste the key</span><input type="password" name="key" autocomplete="off" spellcheck="false" required minlength="8"></label>
    <p class="hint">Saved to keys/${esc(q.name)}.key on this computer, readable by you alone. It never goes into a chat or a job.</p>`
}
