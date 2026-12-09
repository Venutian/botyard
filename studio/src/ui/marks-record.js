/**
 * The kept record: every piece the owner approved or sent back, with its marks, read-only. Opened
 * for one job (from its sheet) or one project (from its page), newest first; each review is a card
 * that shows, opened, the words the bot was sent and the cut copies that went with them.
 */
import { CLOSE_ICON, WAIT, esc, keepFocus, sentence } from './marks-core.js'

const VERDICT = { back: 'Sent back', context: 'Sent back to run again', approve: 'Approved', note: 'Noted' }
/** A verdict's chip: approved is done well, sent back needs more work, a note is neither. */
const TONE = { back: 'warn', context: 'warn', approve: 'go' }
let sheet = null
let opener = null

async function call(url) {
  const res = await fetch(url)
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.error || `The service answered ${res.status}`)
  return out
}

const when = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }

/** One kept review as a card, folded: what, how it went, how many marks and when; open, the cut copies and the words as sent. */
export function reviewHtml(r) {
  const n = r.marks?.length || 0
  const verdict = `${VERDICT[r.verdict] || r.verdict}${r.gate ? ' at a gate' : ''}`
  return `<details class="rec"><summary><b>${esc(r.jobRef ? `${r.jobRef} ` : '')}${esc(r.piece?.title || '')}</b><span class="chip ${TONE[r.verdict] || ''} rec-verdict">${esc(verdict)}</span><small>${n} mark${n === 1 ? '' : 's'}, ${esc(when(r.createdAt))}</small></summary>
    ${r.cuts?.length ? `<div class="rec-cuts" data-gallery>${r.cuts.map((id) => `<a class="view-img" href="/api/studio/file?id=${esc(id)}" target="_blank" rel="noopener" data-name="cut copy"><img src="/api/studio/file?id=${esc(id)}" alt="A marked place, cut out" loading="lazy"></a>`).join('')}</div>` : ''}
    <pre class="rec-text">${esc(r.text)}</pre></details>`
}

function closeRecord() {
  if (!sheet || sheet.hidden) return
  sheet.hidden = true
  opener?.focus?.({ preventScroll: true })
}

async function openRecord({ job = '', project = '', title = '' }) {
  if (!sheet) {
    sheet = document.createElement('div')
    sheet.className = 'mk-sheet tray-sheet rec-sheet'
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-modal', 'true')
    sheet.setAttribute('aria-labelledby', 'rec-title')
    sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-rec="close"]')) closeRecord() })
    sheet.addEventListener('keydown', (e) => {
      // The page under the dialog has keys of its own: none of them fires while it is open.
      e.stopPropagation()
      if (e.key === 'Escape') return closeRecord()
      keepFocus(sheet, e)
    })
  }
  opener = document.activeElement
  ;(document.querySelector('.hud.studio') || document.body).append(sheet)
  sheet.hidden = false
  sheet.innerHTML = `<div class="tray-frame"><header class="mk-head"><div>${title ? `<span class="mk-kicker">${esc(title)}</span>` : ''}<h2 id="rec-title">Reviews kept</h2><p class="mk-sub">Every piece approved or sent back, with its marks, as the bot was sent it. Read only.</p></div>
    <button type="button" class="btn icon ghost" data-rec="close" title="Close (Esc)" aria-label="Close">${CLOSE_ICON}</button></header><div class="tray-body">${WAIT}</div></div>`
  sheet.querySelector('[data-rec="close"]').focus()
  const body = sheet.querySelector('.tray-body')
  try {
    const { reviews } = await call(`/api/studio/marks?${job ? `job=${encodeURIComponent(job)}` : `project=${encodeURIComponent(project)}`}`)
    if (!body.isConnected) return
    body.innerHTML = reviews.length ? reviews.map(reviewHtml).join('') : '<p class="none">Nothing kept yet. A review you send or approve from the review sheet is kept here.</p>'
  } catch (err) {
    if (body.isConnected) body.innerHTML = `<p class="none err">The kept reviews could not be read: ${esc(sentence(err.message))} Close this and open it again.</p>`
  }
}

if (typeof document !== 'undefined') document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-act="reviews"]')
  if (!el) return
  e.preventDefault()
  e.stopPropagation()
  openRecord({ job: el.dataset.job || '', project: el.dataset.project || '', title: el.dataset.title || '' })
}, true)
