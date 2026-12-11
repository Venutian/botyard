/**
 * The clicks of the start order and of Setup's MCP part, and their styles: a priority is set in one click, a
 * Copy button copies the text of its box, and a small set of tabs shows one of its panels. They are answered
 * here, on the document, so the page's big click handler (studio.js) has nothing to learn. Brought in once by
 * studio.js; the HTML is made in start-line.js and mcp-section.js.
 */
import './start-line.css'
import './mcp-section.css'
import { PRIORITY_WORD } from './start-line.js'

const studio = () => window.botyard?.studio
const toast = (text, kind) => studio()?.actions?.toast?.(text, kind)

async function setPriority(button) {
  const { setPriority: priority, jobId: id, jobRef: ref } = button.dataset
  if (button.getAttribute('aria-pressed') === 'true') return
  const seg = button.closest('.seg')
  const all = [...seg.querySelectorAll('button')]
  const was = all.find((b) => b.getAttribute('aria-pressed') === 'true')
  for (const b of all) { b.setAttribute('aria-pressed', String(b === button)); b.disabled = true }
  try {
    const res = await fetch('/api/studio/job', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'edit', id, changes: { priority } }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`)
    toast(`${ref || 'The job'} is now ${PRIORITY_WORD[priority].toLowerCase()} priority`)
    const s = studio()
    s?.actions?.refresh?.()
    // The place in line changes with it: the job's page is read again.
    if (s?._job?.id === id) s.openJob(id)
    else for (const b of all) b.disabled = false
  } catch (err) {
    for (const b of all) { b.setAttribute('aria-pressed', String(b === was)); b.disabled = false }
    toast(err.message || 'The priority was not changed', 'err')
  }
}

/** Copy the text of the box a Copy button stands in; where the browser will not, the text is selected to copy by hand. */
async function copyFrom(button) {
  const source = button.closest('[data-copy-box]')?.querySelector('[data-copy-text]')
  if (!source) return
  const text = source.textContent
  let done = false
  try { await navigator.clipboard.writeText(text); done = true } catch { /* not a secure page, or not allowed */ }
  if (!done) {
    const range = document.createRange()
    range.selectNodeContents(source)
    const picked = window.getSelection()
    picked.removeAllRanges()
    picked.addRange(range)
    try { done = document.execCommand('copy') } catch { done = false }
  }
  const word = button.textContent
  button.textContent = done ? 'Copied' : 'Selected: copy it'
  button.classList.toggle('done', done)
  setTimeout(() => { button.textContent = word; button.classList.remove('done') }, 1800)
}

if (!window.__botyardStartLine) {
  window.__botyardStartLine = true
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-set-priority],[data-copy],[data-pick]')
    if (!el) return
    if (el.dataset.setPriority) return void setPriority(el)
    if (el.hasAttribute('data-copy')) return void copyFrom(el)
    // A small set of tabs that shows one of its panels: the buttons and panels stand in one [data-picks].
    const group = el.closest('[data-picks]')
    if (!group) return
    for (const b of group.querySelectorAll('[data-pick]')) b.setAttribute('aria-pressed', String(b === el))
    for (const p of group.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== el.dataset.pick
  })
}
