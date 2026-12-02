/**
 * The Status screen (docs/status.md): Botyard now, one row per project (what is done and what is left, read by
 * each project's reader script, lib/status.mjs), then the crew's sections (lib/status-crew.mjs): does everything
 * work, the bots, what happened that you did not start, the week and the timers, with what the owner's own pages
 * add. Pure HTML from what the server sent, plus the Studio class's methods for it.
 */
import { esc, when } from './studio-crew.js'
import { drawBlocks } from './view-blocks.js'

const WHO = { crew: 'the crew', owner: 'you', ruling: 'a ruling', nobody: 'nobody' }
const MAX_LIST = 6

/** "88%", or the reason no script measured one. */
const percentHtml = (r) => (r.percent === null
  ? `<span class="st-pct none" title="${esc(r.why || 'not measured')}">not measured</span>`
  : `<span class="st-pct">${r.percent}%</span>`)

const howHtml = (r) => (r.percent === null
  ? `<p class="st-how none">${esc(r.why || 'not measured')}</p>`
  : r.percentHow ? `<p class="st-how">${esc(r.percentHow)}</p>` : '')

const doneHtml = (r) => (r.done.length
  ? `<section class="st-done"><h4>Done</h4><ul>${r.done.slice(0, MAX_LIST).map((d) => `<li>${esc(d)}</li>`).join('')}${r.done.length > MAX_LIST ? `<li class="more">and ${r.done.length - MAX_LIST} more</li>` : ''}</ul></section>`
  : '')

const leftHtml = (r) => (r.left.length
  ? `<section class="st-left"><h4>Left</h4><ul>${r.left.slice(0, MAX_LIST).map((l) => `<li>${esc(l.what)} <b>${esc(String(l.number ?? ''))}</b></li>`).join('')}${r.left.length > MAX_LIST ? `<li class="more">and ${r.left.length - MAX_LIST} more</li>` : ''}</ul></section>`
  : '')

const nextHtml = (r) => (r.nextStep
  ? `<p class="st-next">Next: ${esc(r.nextStep)} <b>${r.waits ? `waits for ${esc(WHO[r.waits] || r.waits)}` : 'waits for nobody in particular'}</b></p>`
  : '<p class="st-next none">Its reader named no next step</p>')

const rowHtml = (r) => `<li class="st-row ${r.percent === null ? 'unread' : ''}">
  <div class="st-top"><b>${esc(r.name)}</b>${percentHtml(r)}</div>
  <div class="st-bar" role="img" aria-label="${r.percent === null ? 'not measured' : `${r.percent} percent done`}"><i style="width:${r.percent === null ? 0 : r.percent}%"></i></div>
  ${howHtml(r)}
  ${r.headline ? `<p class="st-head">${esc(r.headline)}</p>` : ''}
  <div class="st-cols">${doneHtml(r)}${leftHtml(r)}</div>
  ${nextHtml(r)}
  <p class="st-when">${r.updated ? `Measured ${esc(when(r.updated))}` : 'Not measured yet'}</p>
</li>`

/** The project rows with their reader line: the part of the page the Status page has always had. */
export function projectsHtml(data, { now = Date.now() } = {}) {
  const rows = data.rows || []
  const head = `<div class="status-head"><p class="read">Read from each project's reader <b>${esc(when(data.checkedAt || now))}</b>, in <code>${esc(data.readers || '')}</code></p>
    <button class="btn" type="button" data-act="status-check">Read again</button></div>`
  const missing = data.noReader || []
  const note = missing.length
    ? `<p class="st-note">No reader yet: ${missing.map((n) => esc(n)).join(', ')}. A reader is one script per project in the readers folder (docs/status.md).</p>`
    : '<p class="st-note">Every project has a reader.</p>'
  return `${head}${note}<ul class="status-list">${rows.map(rowHtml).join('')}</ul>`
}

/** The whole page: the crew's blocks with the project rows where they mark them. An older server sends no blocks. */
export function statusScreen(data, { now = Date.now() } = {}) {
  const projects = `<h3 class="vb-heading">Projects</h3>${projectsHtml(data, { now })}`
  const blocks = Array.isArray(data.blocks) ? data.blocks : []
  if (!blocks.some((b) => b?.kind === 'projects')) return `${projects}<div class="vb-view">${drawBlocks(blocks)}</div>`
  return `<div class="vb-view">${drawBlocks(blocks, { place: (b) => (b.kind === 'projects' ? projects : null) })}</div>`
}

/** The Studio class's methods for this screen. */
export function statusMethods({ call }) {
  return {
    async openStatus({ force = false } = {}) {
      if (this.screen !== 'status') this._openSheet('status', 'Status', 'What the crew is doing, where every project stands, and whether everything works', { wide: true })
      this._reopen = () => this.openStatus()
      const seq = ++this._sheetSeq
      const was = this._status
      const data = was && !force && Date.now() - was.at < 30_000 ? was.data : await call(`/api/studio/status${force ? '?force=1' : ''}`).catch((err) => { this.actions.toast(err.message, 'err'); return null })
      const col = this._colOf('status')
      if (!col || seq !== col.seq) return
      this._status = { at: Date.now(), data }
      col.el.querySelector('.sheet-body').innerHTML = data ? statusScreen(data) : '<p class="none">The status page could not be read.</p>'
    },

    /** @returns {boolean} whether the click was this screen's own */
    _statusAct(el) {
      if (el.dataset.act === 'status-check') { this.actions.toast('Reading every project…'); this.openStatus({ force: true }); return true }
      return false
    },
  }
}