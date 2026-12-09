/**
 * Pictures open on the page, not in a new window: a click on any link marked `view-img` shows that picture
 * large in a dialog, with its name, a close button, back and next through the other pictures beside it (the
 * same list or job), the arrow keys and Esc, and a link to open the full file on its own.
 */
import './lightbox.css'
import { CLOSE_ICON, keepFocus } from './marks-core.js'

const STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const ICON = {
  close: CLOSE_ICON,
  prev: `<svg viewBox="0 0 24 24" aria-hidden="true" ${STROKE}><path d="M15 5l-7 7 7 7"/></svg>`,
  next: `<svg viewBox="0 0 24 24" aria-hidden="true" ${STROKE}><path d="M9 5l7 7-7 7"/></svg>`,
}

let box = null
let list = []
let at = 0
let before = null

/** Where the dialog stands: in the page's own layer, so it wears the day's or the night's colours with everything else. */
const home = () => document.querySelector('.hud.studio') || document.querySelector('.hud') || document.body

function build() {
  box = document.createElement('div')
  box.className = 'lightbox'
  box.hidden = true
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('aria-labelledby', 'lb-name')
  box.innerHTML = `<div class="lb-frame">
      <header class="lb-head">
        <div><strong class="lb-name" id="lb-name"></strong><span class="lb-count"></span></div>
        <a class="btn ghost small lb-open" target="_blank" rel="noopener">Open the file</a>
        <button type="button" class="btn icon ghost lb-close" data-lb="close" title="Close (Esc)" aria-label="Close">${ICON.close}</button>
      </header>
      <figure class="lb-stage">
        <img alt="">
        <p class="none err lb-failed" hidden>This picture could not be shown. Open the file to see it on its own.</p>
        <button type="button" class="btn icon lb-prev" data-lb="prev" title="Previous (←)" aria-label="Previous picture">${ICON.prev}</button>
        <button type="button" class="btn icon lb-next" data-lb="next" title="Next (→)" aria-label="Next picture">${ICON.next}</button>
      </figure>
    </div>`
  box.addEventListener('click', (e) => {
    const act = e.target.closest('[data-lb]')?.dataset.lb
    if (act === 'close') return close()
    if (act === 'prev') return show(at - 1)
    if (act === 'next') return show(at + 1)
    if (e.target === box) close()  // a click on the shade around the dialog
  })
  const img = box.querySelector('img')
  img.addEventListener('error', () => { if (img.getAttribute('src')) { img.hidden = true; box.querySelector('.lb-failed').hidden = false } })
  img.addEventListener('load', () => box.classList.remove('loading'))
}

function show(i) {
  if (!list.length) return
  at = (i + list.length) % list.length
  const { src, name } = list[at]
  const img = box.querySelector('img')
  img.hidden = false
  box.querySelector('.lb-failed').hidden = true
  box.classList.add('loading')
  img.src = src
  img.alt = name
  box.querySelector('.lb-name').textContent = name || 'Picture'
  box.querySelector('.lb-count').textContent = list.length > 1 ? `${at + 1} of ${list.length}` : ''
  box.querySelector('.lb-open').href = src
  box.classList.toggle('single', list.length < 2)
  if (img.complete && img.naturalWidth) box.classList.remove('loading')
  // the next one is read ahead, so stepping through feels instant
  if (list.length > 1) new Image().src = list[(at + 1) % list.length].src
}

function close() {
  if (!box || box.hidden) return
  box.hidden = true
  box.querySelector('img').removeAttribute('src')
  before?.focus?.()
}

/** Open the viewer on this link, with every picture link in the same gallery (or the same screen). */
export function openPicture(link) {
  if (!box) build()
  if (box.parentElement !== home()) home().append(box)
  const root = link.closest('[data-gallery]') || link.closest('.studio-sheet, .studio-panel, .studio-chat') || document
  const links = [...root.querySelectorAll('a.view-img')]
  list = links.map((a) => ({ src: a.getAttribute('href'), name: a.dataset.name || a.title || a.querySelector('img')?.alt || '' }))
  before = document.activeElement
  box.hidden = false
  show(Math.max(0, links.indexOf(link)))
  box.querySelector('.lb-close').focus()
}

export const pictureOpen = () => !!box && !box.hidden

document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a.view-img')
  if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
  e.preventDefault()
  openPicture(link)
})

// Capture first, so Esc closes the picture and not the sheet under it, and no key reaches the page behind the dialog.
window.addEventListener('keydown', (e) => {
  if (!pictureOpen()) return
  e.stopImmediatePropagation()
  if (e.key === 'Escape') close()
  else if (e.key === 'ArrowLeft') show(at - 1)
  else if (e.key === 'ArrowRight') show(at + 1)
  else if (e.key === 'Tab') return void keepFocus(box, e)
  else return
  e.preventDefault()
}, true)
