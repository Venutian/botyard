/**
 * The Status screen (docs/status.md), top to bottom: whether everything works (a banner naming what needs a fix),
 * the numbers now, when the projects were read, the projects (how many move, the week's work mix, a card each),
 * then the crew's sections (lib/status-crew.mjs) with what the owner's own pages add, drawn by view-blocks.js.
 * Pure HTML from what the server sent, plus the Studio class's methods for it. The styles are in status.css.
 */
import { esc, when } from './studio-crew.js'
import { drawBlocks } from './view-blocks.js'

const WHO = { crew: 'the crew', owner: 'you', ruling: 'a ruling', nobody: 'nobody' }
const MAX_LIST = 6
const list = (v) => (Array.isArray(v) ? v : [])

const PHASE = {
  moving: ['Moving', 'go'], idle: ['Nothing open', 'bad'], blocked: ['Blocked', 'bad'], stalled: ['Stalled', 'bad'],
  parked: ['Parked', ''], finished: ['Finished', 'go'],
}
const shortDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short' })
const ago = (iso, now) => {
  const t = Date.parse(iso || '')
  if (!t) return ''
  const m = Math.max(0, Math.round((now - t) / 60_000))
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
/** A state as a dot beside its words (the words say the state; the dot is seen first). */
const DOT = { good: 'go', warn: 'warn', bad: 'bad' }
const dot = (tone) => `<i class="dot ${DOT[tone] || ''}" aria-hidden="true"></i>`

// ── the top: does everything work, and the numbers now ──────────────────────────────────────────────────

/** The checklist rows that need a fix, found among the crew's own blocks by the one the opening line names. */
function fixesOf(blocks, named) {
  for (const b of blocks) {
    if (b?.kind !== 'rows') continue
    const bad = list(b.items).filter((i) => i?.tone === 'bad')
    if (bad.some((i) => i.title === named)) return bad
  }
  return []
}

/**
 * The page's first line, from the crew's opening block: what needs a fix and what to do about it, with the way
 * to Setup; or, when nothing does, one quiet line on what the crew is doing.
 */
export function healthHtml(hero, blocks = []) {
  if (!hero?.value) return ''
  if (hero.tone !== 'bad') {
    const tone = hero.tone === 'warn' ? 'warn' : 'good'
    return `<div class="banner ${tone} st-health" role="status">${dot(tone)}<p><b>${esc(hero.value)}</b>${hero.note ? ` <span>${esc(hero.note)}</span>` : ''}</p></div>`
  }
  const fixes = fixesOf(blocks, hero.note)
  const one = fixes.length === 1 ? fixes[0] : null
  const what = one
    ? `<b>Needs a fix: ${esc(one.title)}</b><p>${esc([one.detail, one.note].filter(Boolean).join(' '))}</p>`
    : `<b>${esc(hero.value)}</b>${fixes.length
      ? `<ul>${fixes.slice(0, 3).map((f) => `<li><b>${esc(f.title)}</b> ${esc(f.detail || f.note || '')}</li>`).join('')}${fixes.length > 3 ? `<li>and ${fixes.length - 3} more, under Does everything work</li>` : ''}</ul>`
      : hero.note ? `<p>${esc(hero.note)}</p>` : ''}`
  return `<div class="banner bad st-health" role="status">${dot('bad')}<div class="st-what">${what}</div><button class="btn" type="button" data-act="status-go" data-go="setup">Open Setup</button></div>`
}

/** The numbers now, as figures. The cards that wait for the owner are the owner's yellow, and open Needs you. */
export function nowHtml(block) {
  const items = list(block?.items)
  if (!items.length) return ''
  return `<div class="tiles st-now">${items.map((t) => {
    const tone = ['good', 'warn', 'bad'].includes(t.tone) ? t.tone : ''
    const inner = `<span>${esc(t.label)}</span><span class="st-fig"><b${tone ? ` class="${tone}"` : ''}>${esc(t.value)}</b>${t.note ? `<small>${esc(t.note)}</small>` : ''}</span>`
    return /^waiting for you$/i.test(t.label || '') && Number(t.value) > 0
      ? `<button type="button" class="tile yours" data-act="status-go" data-go="needs" title="Open Needs you">${inner}</button>`
      : `<div class="tile">${inner}</div>`
  }).join('')}</div>`
}

/**
 * The projects' heading: when they were read under it, and the way to read them again beside it. While the page
 * reads again the last answer stays, and this line says so.
 */
export function readBar(data, { now = Date.now(), reading = false, failed = '' } = {}) {
  const at = `<time>${esc(when(data.checkedAt || now))}</time>`
  const said = reading ? '<span class="st-reading" role="status">Reading every project…</span>'
    : failed ? `<span class="bad" role="alert">Could not read again: ${esc(failed)}. This is the answer of ${at}.</span>`
      : `<span>Read ${at} from each project's jobs, goal and reader</span>`
  return `<div class="page-bar st-bar-top"><div><h3>Projects</h3>${said}</div><button class="btn${reading ? ' busy' : ''}" type="button" data-act="status-check"${reading ? ' disabled' : ''}>Read again</button></div>`
}

// ── a project ───────────────────────────────────────────────────────────────────────────────────────────

/** "Ships 14 Dec · 6 days left", "2 days late"; nothing for a project with no ship date. */
export function shipHtml(ship) {
  if (!ship) return ''
  const tone = ship.overdue ? 'bad' : ship.daysLeft <= 7 ? 'warn' : ''
  const left = ship.overdue ? `${-ship.daysLeft} ${ship.daysLeft === -1 ? 'day' : 'days'} late` : ship.daysLeft === 0 ? 'ships today' : `${ship.daysLeft} ${ship.daysLeft === 1 ? 'day' : 'days'} left`
  return `<span class="chip ${tone || 'plain'} st-chip">Ships ${esc(shortDay(ship.shipBy))} · ${left}</span>`
}

const phaseHtml = (r) => {
  const [word, tone] = PHASE[r.phase] || ['', '']
  return word ? `<span class="chip ${tone} st-chip">${word}</span>` : ''
}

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
  return `<span class="chip ${r.red ? 'bad' : 'plain'} st-chip care ${cls}${r.red ? ' red' : ''}" title="${esc(CARE_SAYS[r.care])}${r.care === 'watch' && r.every ? `, every ${r.every} days` : ''}">${word}${every}</span>`
}

/** What the watch script last found: its checks passing or failing, with when; '' for a project not at watch. */
export function watchLine(r, now = Date.now()) {
  const w = r.watch
  if (r.care !== 'watch' || !w) return ''
  if (w.none) return `<p class="st-watch">${dot('warn')}No check set: nothing checks it (watch-checks.json)</p>`
  if (w.ok === null) return `<p class="st-watch">${dot('')}Not checked yet</p>`
  const at = w.at ? ` · ${esc(ago(new Date(w.at).toISOString(), now))}` : ''
  return w.ok
    ? `<p class="st-watch">${dot('good')}${w.checks.length === 1 ? 'Its check passes' : `All ${w.checks.length} checks pass`}${at}</p>`
    : `<p class="st-watch red">${dot('bad')}Check red: ${esc(w.red.join(', '))} ${w.red.length === 1 ? 'fails' : 'fail'}${at}</p>`
}

/** Whether a row sits in the quiet fold: from the server's standing, or for an older server, parked and finished. */
export const isQuiet = (r) => (typeof r.quiet === 'boolean' ? r.quiet : !ACTIVE.has(r.phase || ''))
const ACTIVE = new Set(['moving', 'idle', 'blocked', 'stalled', ''])

/** Whether a project needs a look: 'bad' for a red check, nothing moving it or a ship date passed, 'warn' for a blocked job, else ''. */
export const needsLook = (r) => (r.red || ['idle', 'blocked', 'stalled'].includes(r.phase) || r.ship?.overdue || r.pace?.tone === 'bad' ? 'bad' : r.jobs?.blocked ? 'warn' : '')

/** The goal's own measure: a bar with the reader's percent, or plainly that nothing measures the goal yet. */
const goalMeasure = (r) => (r.percent === null || r.percent === undefined
  ? `<p class="st-how unset">Goal not measured: ${esc(r.why || 'no reader')}</p>`
  : `<div class="st-measure"><div class="bar-track st-bar" role="img" aria-label="${r.percent} percent of the goal"><i class="bar-fill${r.percent >= 100 ? ' good' : ''}" style="width:${r.percent}%"></i></div><b class="st-pct">${r.percent}%</b></div>
     ${r.percentHow ? `<p class="st-how">${esc(r.percentHow)}</p>` : ''}`)

/** A project's job counts, as small figures side by side. */
const countsOf = (j) => `<span><b>${j.working}</b> working</span><span><b>${j.waiting}</b> waiting</span><span><b>${j.review}</b> to review</span><span${j.blocked ? ' class="bad"' : ''}><b>${j.blocked}</b> blocked</span><span><b>${j.doneWeek}</b> finished this week</span>`

const jobRow = (j) => `<li><button type="button" class="st-job" data-act="open-job" data-id="${esc(j.id || j.ref)}" title="${esc(j.title)}"><b>${esc(j.ref)}</b><span>${esc(j.title)}</span>${j.bot ? `<small>${esc(j.bot)}</small>` : ''}</button></li>`

const jobsList = (title, jobs, empty, kind = '') => `<section class="st-jobs${kind ? ` ${kind}` : ''}"><h5>${title}</h5>${jobs?.length
  ? `<ul>${jobs.map(jobRow).join('')}</ul>`
  : `<p class="st-empty">${empty}</p>`}</section>`

/** The four lists of a project's jobs: what runs, what is blocked, what is next and what was finished lately. */
const listsHtml = (j) => (j && (j.now?.length || j.stuck?.length || j.next?.length || j.lately?.length)
  ? `<div class="st-lists">${jobsList('Working now', j.now, 'Nothing')}${j.stuck?.length ? jobsList('Blocked', j.stuck, '', 'stuck') : ''}${jobsList('Next', j.next, 'Nothing queued')}${jobsList('Finished lately', j.lately, 'Nothing this week')}</div>`
  : '')

/**
 * A project's jobs: the counts in one line, and that line opens the four lists under it. Open on the card that
 * needs a look. A project with no job at all says so in its pace line, and gets no row of noughts.
 */
const jobsHtml = (r, look) => {
  const j = r.jobs
  if (!j) return '<p class="st-how unset">The jobs could not be read.</p>'
  const lists = listsHtml(j)
  if (!lists) return j.working || j.waiting || j.review || j.blocked || j.doneWeek ? `<p class="meta st-counts">${countsOf(j)}</p>` : ''
  return `<details class="st-more" data-fold="jobs:${esc(r.name)}"${look ? ' open' : ''}><summary class="meta st-counts"><span class="sr-only">Jobs: </span>${countsOf(j)}</summary>${lists}</details>`
}

const capped = (items, draw) => `${items.slice(0, MAX_LIST).map(draw).join('')}${items.length > MAX_LIST ? `<li class="more">and ${items.length - MAX_LIST} more</li>` : ''}`

const waitsChip = (r) => `<span class="chip ${r.waits === 'owner' ? 'yours' : 'plain'}">${r.waits ? `Waits for ${esc(WHO[r.waits] || r.waits)}` : 'Waits for nobody in particular'}</span>`

/** What the project's reader said: its headline, what is done, what is left and by how much. */
const readerHtml = (r) => {
  const done = list(r.done)
  const left = list(r.left)
  if (!r.headline && !done.length && !left.length) return ''
  return `<div class="st-reader">${r.headline ? `<p class="st-head">${esc(r.headline)}</p>` : ''}<div class="st-lists">${done.length
    ? `<section class="st-done"><h5>Done</h5><ul>${capped(done, (d) => `<li>${esc(d)}</li>`)}</ul></section>` : ''}${left.length
    ? `<section class="st-left"><h5>Left</h5><ul>${capped(left, (l) => `<li>${esc(l.what)} <b>${esc(String(l.number ?? ''))}</b></li>`)}</ul></section>` : ''}</div></div>`
}

const planHtml = (plan) => {
  if (!plan) return ''
  const share = plan.jobs ? Math.round((plan.done / plan.jobs) * 100) : 0
  return `<dt>Plan</dt><dd class="st-plan"><span>${esc(plan.ref)}: <b>${plan.done} of ${plan.jobs}</b> jobs done</span>${plan.jobs ? ` <i class="bar-track st-mini" role="img" aria-label="${share} percent"><i class="bar-fill" style="width:${share}%"></i></i>` : ''}</dd>`
}

/** The small print of a project: its next step, when it is done, what comes first, its plan, and when it last moved. */
const factsHtml = (r, now, yours) => `<dl class="facts st-facts">
  ${r.nextStep && !yours ? `<dt>Next</dt><dd class="st-next">${esc(r.nextStep)} ${waitsChip(r)}</dd>` : ''}
  <dt>Done when</dt><dd${r.doneWhen ? '' : ' class="warn"'}>${r.doneWhen ? esc(r.doneWhen) : 'Not set: the goal says nothing it can be checked by'}</dd>
  ${r.first ? `<dt>First</dt><dd>${esc(r.first)}</dd>` : ''}
  ${planHtml(r.jobs?.plan)}
  <dt>Last moved</dt><dd>${r.jobs?.lastMoved ? esc(ago(r.jobs.lastMoved, now)) : 'No job has moved'}</dd>
  ${r.updated ? `<dt>Goal measured</dt><dd>${esc(when(r.updated))}</dd>` : ''}
</dl>`

/**
 * One project's card: its name and where it stands, where it is heading, how far and how fast. Its jobs fold
 * away under their counts (open on the card that needs a look), and the rest of its goal under them.
 */
const rowHtml = (r, now) => {
  const look = needsLook(r)
  const yours = r.nextStep && r.waits === 'owner'
  return `<li class="st-row card ${r.phase || ''}${r.red ? ' red' : ''}"${look ? ` data-look="${look}"` : ''}>
  <div class="st-top"><h4 title="${esc(r.name)}">${esc(r.name)}</h4><span class="st-chips">${careHtml(r)}${phaseHtml(r)}${shipHtml(r.ship)}</span></div>
  ${watchLine(r, now)}
  <p class="st-goal${r.goal ? '' : ' unset'}">${r.goal ? `<span>Heading to</span> ${esc(r.goal)}` : 'No goal set'}</p>
  ${goalMeasure(r)}
  ${r.openNow ? `<p class="st-open"><span>In the way</span> ${esc(r.openNow)}</p>` : ''}
  ${yours ? `<p class="st-next"><span>Next</span> ${esc(r.nextStep)} ${waitsChip(r)}</p>` : ''}
  ${r.pace ? `<p class="st-pace ${r.pace.tone === 'bad' ? 'bad' : ''}">${dot(r.pace.tone)}${esc(r.pace.text)}</p>` : ''}
  <div class="st-folds">${jobsHtml(r, look)}
  <details class="st-more" data-fold="goal:${esc(r.name)}"><summary>What is done and left, and when it is done</summary>
    ${readerHtml(r)}
    ${factsHtml(r, now, yours)}
  </details></div>
</li>`
}

const quietRow = (r, now) => `<li class="st-quiet card"><div class="st-top"><h4 title="${esc(r.name)}">${esc(r.name)}</h4><span class="st-chips">${r.care === 'build' ? '' : careHtml(r)}${r.state ? `<span class="chip plain st-chip">${STATE_WORD[r.state]}</span>` : r.care === 'build' || !r.care ? phaseHtml(r) : ''}${shipHtml(r.ship)}</span></div>${watchLine(r, now)}${r.goal ? `<small>${esc(r.goal)}</small>` : ''}</li>`

// ── the projects together ───────────────────────────────────────────────────────────────────────────────

/** The line over the cards: how many move, how many need the crew's attention, and the nearest ship date. */
export function summaryHtml(rows) {
  const live = rows.filter((r) => !isQuiet(r))
  const count = (p) => live.filter((r) => r.phase === p && !r.red).length
  const red = live.filter((r) => r.red).length
  const late = live.filter((r) => r.ship?.overdue).length
  const soon = live.filter((r) => r.ship && !r.ship.overdue).sort((a, b) => a.ship.daysLeft - b.ship.daysLeft)[0]
  const figures = [
    [count('moving'), 'moving', 'good'], [count('idle'), 'nothing open', 'bad'],
    [count('blocked'), 'blocked', 'bad'], [count('stalled'), 'stalled', 'bad'],
    [late, 'past their ship date', 'bad'],
    ...(red ? [[red, red === 1 ? 'watch check red' : 'watch checks red', 'bad']] : []),
  ]
  return `<p class="st-sum">${figures.map(([n, w, t]) => `<span class="${n ? t : 'zero'}"><b>${n}</b> ${w}</span>`).join('')}${soon ? `<span class="st-soon">Next to ship: <b>${esc(soon.name)}</b>, ${esc(shortDay(soon.ship.shipBy))}</span>` : ''}</p>`
}

/**
 * How much of what the crew opened was project work, against its own upkeep (lib/work-mix.mjs): one bar cut in
 * its shares, the yard's limit on upkeep marked on it, and each share named with its number under it.
 */
export function mixHtml(mix) {
  if (!mix?.total) return ''
  const pct = (n) => Math.round((n / mix.total) * 100)
  const limit = mix.limit < 1 ? Math.round(mix.limit * 100) : null
  const jobs = (n) => `${n} ${n === 1 ? 'job' : 'jobs'}`
  const parts = [
    ['work', 'Project work', mix.work, jobs(mix.work)],
    ...(mix.hunt ? [['hunt', 'Money hunting', mix.hunt, jobs(mix.hunt)]] : []),
    [mix.over ? 'upkeep over' : 'upkeep', 'Crew upkeep', mix.upkeep, `${jobs(mix.upkeep)}${limit === null ? '' : mix.over ? `, over its ${limit}% limit` : `, limit ${limit}%`}`],
  ]
  const says = parts.map(([, name, n]) => `${pct(n)}% ${name.toLowerCase()}`).join(', ')
  const top = mix.over && mix.top?.length ? `<p class="st-mix-top">Most of the upkeep: ${mix.top.slice(0, 3).map((t) => `${esc(t.what)} (${t.n})`).join(', ')}</p>` : ''
  return `<div class="st-mix"><p class="st-mix-head"><b>Work mix</b><span>Last ${mix.days} days, ${mix.total} ${mix.total === 1 ? 'job' : 'jobs'} opened</span></p>
    <div class="st-stack" role="img" aria-label="${esc(says)}">${parts.map(([cls, , n]) => (n ? `<i class="${cls}" style="flex-grow:${n}"></i>` : '')).join('')}${limit === null ? '' : `<u style="right:${limit}%" title="Upkeep limit: ${limit}%"></u>`}</div>
    <ul class="st-key">${parts.map(([cls, name, n, note]) => `<li class="${cls}"><i></i><span>${name}</span><b>${pct(n)}%</b><small>${note}</small></li>`).join('')}</ul>${top}</div>`
}

/** The projects: how they stand together, then a card each for the ones being worked, and the quiet ones folded. */
export function projectsHtml(data, { now = Date.now(), reading = false } = {}) {
  const rows = data.rows || []
  // While the first answer is still being read there are no rows yet, which is not "no project".
  if (!rows.length) return reading ? '' : '<p class="none">No project yet. Add one under Projects, and it shows here with its goal and its jobs.</p>'
  // A watch project whose check fails comes first, flagged; the quiet ones fold away under the worked ones.
  const live = [...rows.filter((r) => !isQuiet(r) && r.red), ...rows.filter((r) => !isQuiet(r) && !r.red)]
  const order = (r) => (r.red ? 0 : r.watch?.none ? 1 : 2)
  const rest = rows.filter(isQuiet).sort((a, b) => order(a) - order(b))
  const missing = (data.noReader || []).filter((n) => live.some((r) => r.name === n))
  const note = missing.length
    ? `<p class="hint st-note">No goal reader yet: ${missing.map((n) => esc(n)).join(', ')}. A reader is one script per project that measures its goal (docs/status.md).</p>`
    : ''
  return `<div class="card st-over">${summaryHtml(rows)}${mixHtml(data.mix)}</div>${note}<ul class="status-list">${live.map((r) => rowHtml(r, now)).join('')}</ul>${rest.length
    ? `<details class="st-rest" data-fold="quiet"><summary>Quiet: ${rest.length} <small>kept, watched, frozen, parked or finished</small></summary><ul>${rest.map((r) => quietRow(r, now)).join('')}</ul></details>` : ''}`
}

/**
 * The whole page. The crew's blocks before the projects' mark are the page's top (the state in one line as a
 * banner, the numbers now as figures); the blocks after it are drawn as sent. An older server sends no blocks.
 */
export function statusScreen(data, { now = Date.now(), reading = false, failed = '' } = {}) {
  const blocks = list(data.blocks)
  const at = blocks.findIndex((b) => b?.kind === 'projects')
  const lead = at < 0 ? [] : blocks.slice(0, at)
  const hero = lead.find((b) => b?.kind === 'hero')
  const tiles = lead.find((b) => b?.kind === 'tiles')
  const top = `${healthHtml(hero, blocks)}${nowHtml(tiles)}${drawBlocks(lead.filter((b) => b !== hero && b !== tiles))}`
  const projects = `${readBar(data, { now, reading, failed })}${projectsHtml(data, { now, reading })}`
  return `<div class="vb-view st-page">${top}${projects}${drawBlocks(at < 0 ? blocks : blocks.slice(at + 1))}</div>`
}

/** Put a page in a sheet's body in place of the one there, keeping where it was scrolled and the folds left open. */
export function swapIn(body, html) {
  const top = body.scrollTop
  const folds = new Map([...body.querySelectorAll('details[data-fold]')].map((d) => [d.dataset.fold, d.open]))
  body.innerHTML = html
  for (const d of body.querySelectorAll('details[data-fold]')) if (folds.has(d.dataset.fold)) d.open = folds.get(d.dataset.fold)
  body.scrollTop = top
}

/** How long an answer is shown without asking again. */
const FRESH_MS = 30_000

/** The Studio class's methods for this screen. */
export function statusMethods({ call }) {
  return {
    async openStatus({ force = false } = {}) {
      const fresh = this.screen !== 'status'
      if (fresh) this._openSheet('status', 'Status', 'Whether everything works, and where every project stands', { wide: true })
      this._reopen = () => this.openStatus()
      const seq = ++this._sheetSeq
      const was = this._status
      const here = () => { const col = this._colOf('status'); return col && seq === col.seq ? col.el.querySelector('.sheet-body') : null }
      const first = here()
      if (!first) return
      if (was?.data && !force && Date.now() - was.at < FRESH_MS) return void swapIn(first, statusScreen(was.data))
      // The last answer stays on the page while it is read again (the readers take a few seconds on a real yard).
      if (was?.data) swapIn(first, statusScreen(was.data, { reading: true }))
      else {
        if (!fresh) first.innerHTML = '<p class="none" role="status">Reading every project…</p>'
        // The first open: whether everything works and what waits come at once; the projects follow when their
        // readers have answered. An older server answers this ask in full, which is then the answer.
        const quick = await call('/api/studio/status?quick=1').catch(() => null)
        const body = here()
        if (!body) return
        if (quick && !quick.reading) { this._status = { at: Date.now(), data: quick }; return void swapIn(body, statusScreen(quick)) }
        if (quick) swapIn(body, statusScreen(quick, { reading: true }))
      }
      let failed = ''
      const data = await call(`/api/studio/status${force ? '?force=1' : ''}`).catch((err) => { failed = err?.message || 'no answer'; return null })
      const body = here()
      if (!body) return
      if (data) { this._status = { at: Date.now(), data }; return void swapIn(body, statusScreen(data)) }
      if (was?.data) return void swapIn(body, statusScreen(was.data, { failed }))
      body.innerHTML = `<p class="none err">Status could not be read: ${esc(failed)}. Check that Botyard is running, then <button class="link" type="button" data-act="status-check">read it again</button>.</p>`
    },

    /** @returns {boolean} whether the click was this screen's own */
    _statusAct(el) {
      const { act, go } = el.dataset
      if (act === 'status-check') { this.openStatus({ force: true }); return true }
      // The banner's and a figure's own way on: what needs a fix is fixed in Setup, what waits for you is in Needs you.
      if (act === 'status-go') { if (go === 'needs') this.show('attention'); else this._go(() => this._screen(go)); return true }
      return false
    },
  }
}
