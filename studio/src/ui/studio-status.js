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

const doneHtml = (r) => (r.done.length
  ? `<section class="st-done"><h4>Done</h4><ul>${r.done.slice(0, MAX_LIST).map((d) => `<li>${esc(d)}</li>`).join('')}${r.done.length > MAX_LIST ? `<li class="more">and ${r.done.length - MAX_LIST} more</li>` : ''}</ul></section>`
  : '')

const leftHtml = (r) => (r.left.length
  ? `<section class="st-left"><h4>Left</h4><ul>${r.left.slice(0, MAX_LIST).map((l) => `<li>${esc(l.what)} <b>${esc(String(l.number ?? ''))}</b></li>`).join('')}${r.left.length > MAX_LIST ? `<li class="more">and ${r.left.length - MAX_LIST} more</li>` : ''}</ul></section>`
  : '')

const nextHtml = (r) => (r.nextStep
  ? `<p class="st-next">Next: ${esc(r.nextStep)} <b>${r.waits ? `waits for ${esc(WHO[r.waits] || r.waits)}` : 'waits for nobody in particular'}</b></p>`
  : '<p class="st-next none">Its reader named no next step</p>')

const PHASE = {
  moving: ['Moving', 'good'], idle: ['Nothing open', 'bad'], blocked: ['Blocked', 'bad'], stalled: ['Stalled', 'bad'],
  parked: ['Parked', ''], finished: ['Finished', 'good'],
}
const shortDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short' })
const ago = (iso, now) => {
  const t = Date.parse(iso || '')
  if (!t) return ''
  const m = Math.max(0, Math.round((now - t) / 60_000))
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

/** "Ships 14 Dec · 6 days left", "2 days late", or that it has no ship date. */
export function shipHtml(ship) {
  if (!ship) return '<span class="st-chip">No ship date</span>'
  const tone = ship.overdue ? 'bad' : ship.daysLeft <= 7 ? 'warn' : ''
  const left = ship.overdue ? `${-ship.daysLeft} ${ship.daysLeft === -1 ? 'day' : 'days'} late` : ship.daysLeft === 0 ? 'ships today' : `${ship.daysLeft} ${ship.daysLeft === 1 ? 'day' : 'days'} left`
  return `<span class="st-chip ${tone}">Ships ${esc(shortDay(ship.shipBy))} · ${left}</span>`
}

const phaseHtml = (r) => {
  const [word, tone] = PHASE[r.phase] || ['', '']
  return word ? `<span class="st-chip ${tone}">${word}</span>` : ''
}

/** The goal's own measure: the reader's percent, or plainly that nothing measures the goal yet. */
const goalMeasure = (r) => (r.percent === null
  ? `<p class="st-how none">Goal not measured: ${esc(r.why || 'no reader')}</p>`
  : `<div class="st-measure"><div class="st-bar" role="img" aria-label="${r.percent} percent of the goal"><i style="width:${r.percent}%"></i></div><b class="st-pct">${r.percent}%</b></div>
     ${r.percentHow ? `<p class="st-how">${esc(r.percentHow)}</p>` : ''}`)

const planHtml = (plan) => {
  if (!plan) return ''
  const share = plan.jobs ? Math.round((plan.done / plan.jobs) * 100) : 0
  return `<p class="st-plan">Plan ${esc(plan.ref)}: <b>${plan.done} of ${plan.jobs}</b> jobs done ${plan.jobs ? `<i class="st-mini" role="img" aria-label="${share} percent"><u style="width:${share}%"></u></i>` : ''}</p>`
}

const jobsList = (title, list, empty, kind = '') => `<section class="st-jobs ${kind}"><h4>${title}</h4>${list?.length
  ? `<ul>${list.map((j) => `<li><button class="link" data-act="open-job" data-id="${esc(j.id || j.ref)}" title="${esc(j.title)}"><b>${esc(j.ref)}</b> ${esc(j.title)}</button>${j.bot ? ` <small>${esc(j.bot)}</small>` : ''}</li>`).join('')}</ul>`
  : `<p class="none">${empty}</p>`}</section>`

const jobsHtml = (j) => (j
  ? `<p class="st-counts"><b>${j.working}</b> working · <b>${j.waiting}</b> waiting · <b>${j.review}</b> to review · <b class="${j.blocked ? 'bad' : ''}">${j.blocked}</b> blocked · <b>${j.doneWeek}</b> finished this week</p>
     <div class="st-cols">${jobsList('Working now', j.now, 'Nothing')}${j.stuck.length ? jobsList('Blocked', j.stuck, '', 'bad') : ''}${jobsList('Next', j.next, 'Nothing queued')}${jobsList('Finished lately', j.lately, 'Nothing this week')}</div>`
  : '<p class="st-how none">The jobs could not be read.</p>')

const readerHtml = (r) => (r.headline || r.done.length || r.left.length || r.nextStep
  ? `<div class="st-reader">${r.headline ? `<p class="st-head">${esc(r.headline)}</p>` : ''}<div class="st-cols">${doneHtml(r)}${leftHtml(r)}</div>${r.nextStep ? nextHtml(r) : ''}</div>`
  : '')

const goalFold = (r) => (r.doneWhen || r.first
  ? `<details class="st-fold"><summary>Done when, and what comes first</summary>${r.doneWhen ? `<p><b>Done when</b> ${esc(r.doneWhen)}</p>` : ''}${r.first ? `<p><b>First</b> ${esc(r.first)}</p>` : ''}</details>`
  : '<p class="st-how none">No DONE WHEN yet: the goal says nothing it can be checked by.</p>')

const CARE = { build: ['Build', 'c-build'], keep: ['Keep', 'c-keep'], watch: ['Watch', 'c-watch'], frozen: ['Frozen', 'c-frozen'] }
const CARE_SAYS = {
  build: 'Build: the lead plans work toward its DONE WHEN',
  keep: 'Keep: done, fixed only when you ask',
  watch: 'Watch: a script checks it every few days, with no AI',
  frozen: 'Frozen: nothing runs on it',
}
const STATE_WORD = { shelved: 'On the shelf', parked: 'Parked', finished: 'Finished' }

/** The care level as a chip (docs/care.md); a watch project's chip says how often it is checked. */
export function careHtml(r) {
  const [word, cls] = CARE[r.care] || ['', '']
  if (!word) return ''
  const every = r.care === 'watch' && r.every ? ` · ${r.every} d` : ''
  return `<span class="st-chip care ${cls}${r.red ? ' red' : ''}" title="${esc(CARE_SAYS[r.care])}${r.care === 'watch' && r.every ? `, every ${r.every} days` : ''}">${word}${every}</span>`
}

/** What the watch script last found: its checks passing or failing, with when; '' for a project not at watch. */
export function watchLine(r, now = Date.now()) {
  const w = r.watch
  if (r.care !== 'watch' || !w) return ''
  if (w.none) return '<p class="st-watch warn">No check set: nothing checks it (watch-checks.json)</p>'
  if (w.ok === null) return '<p class="st-watch">Not checked yet</p>'
  const at = w.at ? ` · ${esc(ago(new Date(w.at).toISOString(), now))}` : ''
  return w.ok
    ? `<p class="st-watch good">${w.checks.length === 1 ? 'Its check passes' : `All ${w.checks.length} checks pass`}${at}</p>`
    : `<p class="st-watch bad">Check red: ${esc(w.red.join(', '))} ${w.red.length === 1 ? 'fails' : 'fail'}${at}</p>`
}

/** Whether a row sits in the quiet fold: from the server's standing, or for an older server, parked and finished. */
export const isQuiet = (r) => (typeof r.quiet === 'boolean' ? r.quiet : !ACTIVE.has(r.phase || ''))

const rowHtml = (r, now) => `<li class="st-row ${r.phase || ''}${r.red ? ' red' : ''}">
  <div class="st-top"><b title="${esc(r.name)}">${esc(r.name)}</b><span class="st-chips">${careHtml(r)}${phaseHtml(r)}${shipHtml(r.ship)}</span></div>
  ${watchLine(r, now)}
  <p class="st-goal">${r.goal ? `<span>Heading to</span> ${esc(r.goal)}` : '<span>No goal set</span>'}</p>
  ${goalMeasure(r)}
  ${r.pace ? `<p class="st-pace ${r.pace.tone || ''}">${esc(r.pace.text)}</p>` : ''}
  ${planHtml(r.jobs?.plan)}
  ${r.openNow ? `<p class="st-open"><span>In the way</span> ${esc(r.openNow)}</p>` : ''}
  ${jobsHtml(r.jobs)}
  ${readerHtml(r)}
  ${goalFold(r)}
  <p class="st-when">${r.jobs?.lastMoved ? `Last moved ${esc(ago(r.jobs.lastMoved, now))}` : 'No job has moved'}${r.updated ? ` · goal measured ${esc(when(r.updated))}` : ''}</p>
</li>`

const quietRow = (r, now) => `<li class="st-quiet"><div class="st-quiet-top"><b title="${esc(r.name)}">${esc(r.name)}</b><span class="st-chips">${r.care === 'build' ? '' : careHtml(r)}${r.state ? `<span class="st-chip">${STATE_WORD[r.state]}</span>` : r.care === 'build' || !r.care ? phaseHtml(r) : ''}${r.ship ? shipHtml(r.ship) : ''}</span></div>${watchLine(r, now)}${r.goal ? `<small>${esc(r.goal)}</small>` : ''}</li>`

const ACTIVE = new Set(['moving', 'idle', 'blocked', 'stalled', ''])

/** The line over the cards: how many move, how many need the crew's attention, and the nearest ship date. */
export function summaryHtml(rows) {
  const live = rows.filter((r) => !isQuiet(r))
  const count = (p) => live.filter((r) => r.phase === p && !r.red).length
  const red = live.filter((r) => r.red).length
  const late = live.filter((r) => r.ship?.overdue).length
  const soon = live.filter((r) => r.ship && !r.ship.overdue).sort((a, b) => a.ship.daysLeft - b.ship.daysLeft)[0]
  const tiles = [
    [count('moving'), 'moving', 'good'], [count('idle'), 'nothing open', count('idle') ? 'bad' : ''],
    [count('blocked'), 'blocked', count('blocked') ? 'bad' : ''], [count('stalled'), 'stalled', count('stalled') ? 'bad' : ''],
    [late, 'past their ship date', late ? 'bad' : ''],
    ...(red ? [[red, red === 1 ? 'watch check red' : 'watch checks red', 'bad']] : []),
  ]
  return `<div class="st-sum">${tiles.map(([n, w, t]) => `<span class="${t}"><b>${n}</b> ${w}</span>`).join('')}${soon ? `<span>Next to ship: <b>${esc(soon.name)}</b>, ${esc(shortDay(soon.ship.shipBy))}</span>` : ''}</div>`
}

/** How much of what the crew opened was project work, against the yard's limit on its own upkeep (lib/work-mix.mjs). */
export function mixHtml(mix) {
  if (!mix?.total) return ''
  const pct = (n) => Math.round((n / mix.total) * 100)
  const limit = mix.limit < 1 ? `, limit ${Math.round(mix.limit * 100)}%` : ''
  const top = mix.over && mix.top?.length ? `<small>Most of it: ${mix.top.slice(0, 3).map((t) => `${esc(t.what)} (${t.n})`).join(', ')}</small>` : ''
  return `<div class="st-sum st-mix"><span>Last ${mix.days} days</span><span class="good"><b>${pct(mix.work)}%</b> project work (${mix.work})</span>`
    + `<span class="${mix.over ? 'bad' : ''}"><b>${pct(mix.upkeep)}%</b> crew upkeep (${mix.upkeep}${limit})</span>`
    + `${mix.hunt ? `<span><b>${pct(mix.hunt)}%</b> money hunting (${mix.hunt})</span>` : ''}${top}</div>`
}

/** The project rows: a line over them, a card each for the ones being worked, and the parked and finished folded. */
export function projectsHtml(data, { now = Date.now() } = {}) {
  const rows = data.rows || []
  const head = `<div class="status-head"><p class="read">Read <b>${esc(when(data.checkedAt || now))}</b> from the jobs, each project's goal and its reader</p>
    <button class="btn" type="button" data-act="status-check">Read again</button></div>`
  // A watch project whose check fails comes first, flagged; the quiet ones fold away under the worked ones.
  const live = [...rows.filter((r) => !isQuiet(r) && r.red), ...rows.filter((r) => !isQuiet(r) && !r.red)]
  const rest = rows.filter(isQuiet)
  const missing = (data.noReader || []).filter((n) => live.some((r) => r.name === n))
  const note = missing.length
    ? `<p class="st-note">No goal reader yet: ${missing.map((n) => esc(n)).join(', ')}. A reader is one script per project that measures its goal (docs/status.md).</p>`
    : ''
  return `${head}${summaryHtml(rows)}${mixHtml(data.mix)}${note}<ul class="status-list">${live.map((r) => rowHtml(r, now)).join('')}</ul>${rest.length
    ? `<details class="st-rest"><summary>Quiet: ${rest.length} <small>kept, watched, frozen, parked or finished</small></summary><ul>${rest.map((r) => quietRow(r, now)).join('')}</ul></details>` : ''}`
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