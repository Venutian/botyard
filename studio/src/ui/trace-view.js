/**
 * The Trace view on the map (server/lib/trace-view.mjs): a run's timeline under the run, a trip's steps and runs
 * under the trip, and where the week went in a sheet of its own. The view comes as the phone's blocks and is drawn
 * with view-blocks.js; the week's choice and a row that opens a run or a trip are drawn here as buttons, and a click
 * reads the view again in the same place.
 */
import { esc } from './studio-crew.js'
import { drawBlocks } from './view-blocks.js'

const list = (v) => (Array.isArray(v) ? v : [])
const tone = (t) => (t === 'good' || t === 'bad' || t === 'warn' ? ` vb-${t}` : '')

/** The blocks the plain drawing leaves out or cannot click: the week's choice, rows that open something. */
function place(b) {
  if (b.kind === 'choose') {
    return `<div class="seg trace-seg" role="tablist">${list(b.options).map((o) => `<button role="tab" aria-selected="${String(o.id) === String(b.value)}" class="${String(o.id) === String(b.value) ? 'on' : ''}" data-trace-open="${esc(JSON.stringify({ [b.param]: o.id }))}">${esc(o.name)}</button>`).join('')}</div>`
  }
  if (b.kind === 'rows' && list(b.items).some((r) => r.open)) {
    return `<section class="vb-box">${b.title ? `<h4>${esc(b.title)}</h4>` : ''}${list(b.items).map((r) => {
      const inner = `<div><b>${esc(r.title)}</b>${r.detail ? `<small class="${tone(r.tone)}">${esc(r.detail)}</small>` : ''}${r.note ? `<small class="vb-quiet">${esc(r.note)}</small>` : ''}</div>${r.right ? `<b class="vb-right${tone(r.tone)}">${esc(r.right)}</b>` : ''}`
      return r.open ? `<button type="button" class="vb-line trace-open" data-trace-open="${esc(JSON.stringify(r.open))}">${inner}</button>` : `<div class="vb-line">${inner}</div>`
    }).join('')}</section>`
  }
  return null
}

/** A view as HTML: its title (unless `head` is false) and note, then its blocks. */
export function traceHtml(view, { head = true } = {}) {
  // In a sheet of its own the sheet's head says the title: only the note (the week's dates) is kept.
  const top = `${head ? `<h3 class="vb-heading">${esc(view.title || 'Trace')}</h3>` : ''}${view.note ? `<p class="vb-text vb-quiet">${esc(view.note)}</p>` : ''}`
  return `<div class="vb-view trace-view">${top}${drawBlocks(view.blocks, { place })}</div>`
}

/**
 * Draw the Trace view for `choices` into `el`, and keep it there: a click on a choice or a row reads the view again
 * with what it opens (an empty value takes a choice away), and Back goes to the view before.
 */
export function mountTrace(el, choices, { call, head = true } = {}) {
  if (!el) return
  const seen = []
  let now = { ...choices }
  const load = async () => {
    const q = new URLSearchParams(Object.entries(now).filter(([, v]) => v !== '' && v != null)).toString()
    el.innerHTML = '<p class="none">Reading the trace…</p>'
    try {
      const view = await call(`/api/studio/trace${q ? `?${q}` : ''}`)
      if (!el.isConnected) return
      el.innerHTML = `${seen.length ? '<button type="button" class="btn ghost trace-back" data-trace-back="1">Back</button>' : ''}${traceHtml(view, { head: head || seen.length > 0 })}`
    } catch (err) {
      el.innerHTML = `<p class="none">The trace could not be read: ${esc(err.message || 'no answer')}</p>`
    }
  }
  el.addEventListener('click', (ev) => {
    const back = ev.target.closest('[data-trace-back]')
    const open = ev.target.closest('[data-trace-open]')
    if (!back && !open) return
    ev.stopPropagation()
    if (back) { now = seen.pop() || choices; return void load() }
    let asked = {}
    try { asked = JSON.parse(open.dataset.traceOpen) } catch { return }
    // A week's choice is a tab of the same view, not a step forward.
    if (!('back' in asked && Object.keys(asked).length === 1)) seen.push(now)
    now = { ...now, ...asked }
    load()
  })
  load()
}

/** The Studio class's method for the week's sheet. */
export function traceMethods({ call }) {
  return {
    openTrace(choices = {}) {
      this._openSheet('trace', 'Where the week went', 'Cost, tokens and time per bot and per step, and each run\'s timeline', { wide: true })
      this._reopen = () => this.openTrace(choices)
      const col = this._colOf('trace')
      if (col) mountTrace(col.el.querySelector('.sheet-body'), choices, { call, head: false })
    },
  }
}
