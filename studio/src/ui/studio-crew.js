/**
 * The Bots, Runs and Models screens of the Studio sheet, as HTML. Pure functions of what the server
 * sent, so the Studio class only fetches, routes clicks and asks for confirms. Every screen answers
 * one question at the top and keeps the rest to one table.
 */
import { botFace, botStyle, rowPaint } from './crew-colours.js'
import { busyWords, copyTag } from './copies-view.js'
import { jobTail, stageRef } from './bot-words.js'
import { markdown } from './markdown.js'
import { feedFrameHtml } from './run-feed.js'

export const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** 12 400 000 as "12.4M": the crew counts in millions, and a column of them must line up. */
export function tokens(n) {
  const v = Number(n) || 0
  if (v < 1000) return String(v)
  if (v < 1e6) return `${Math.round(v / 1000)}k`
  if (v < 1e9) return `${(v / 1e6).toFixed(v < 1e7 ? 1 : 0)}M`
  return `${(v / 1e9).toFixed(1)}B`
}

const pct = (share) => `${Math.round((Number(share) || 0) * 100)}%`
export const when = (ms) => {
  if (!ms) return ''
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}
export const duration = (s) => (s == null ? '' : s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
export const jobLink = (job) => (job ? `<button class="link" data-act="open-job" data-id="${esc(job.id)}" title="${esc(job.title)}"><b>${esc(job.ref)}</b> ${esc(job.title)}</button>` : '<span class="dim">No job</span>')

/** A quiet dash for a value that does not exist, with the words for a reader. */
const none = (words) => `<span class="dim">–<span class="sr-only"> ${esc(words)}</span></span>`

/** A bot's waste in one cell: share of runs, tokens, and the flag past 30 %. */
function wasteCell(w) {
  if (!w || !w.runs) return none('No runs')
  if (!w.wasted) return `<span class="dim">None of ${w.runs}</span>`
  return `<span class="${w.flagged ? 'bad' : ''}" title="${esc(w.causes.map((c) => `${c.count}× ${c.text}`).join('\n'))}">${w.wasted} of ${w.runs} runs${w.wastedTokens ? `, ${tokens(w.wastedTokens)} tokens` : ''}</span>`
}

const stateClass = (b) => (b.status === 'running' ? 'go' : b.status === 'error' ? 'bad' : b.status === 'paused' ? 'warn' : '')

// ── Bots ────────────────────────────────────────────────────────────────────────

/**
 * The notes at the top of the crew page as one block, worst first: bots past the waste line, bots whose
 * work ended NOT MET more often than MET, then who takes most of the Claude week.
 */
function crewNotes(bots) {
  const wasted = bots.filter((b) => b.waste?.flagged).sort((a, b) => b.waste.share - a.waste.share)
  const missed = bots.filter((b) => b.notMet > b.met).sort((a, b) => b.notMet - b.met - (a.notMet - a.met))
  const lines = [
    ...wasted.map((b) => ({ bad: true, html: `<b>${esc(b.name)}</b> wasted ${pct(b.waste.share)} of its runs in the last day (${b.waste.wasted} of ${b.waste.runs}, ${tokens(b.waste.wastedTokens)} tokens). ${esc(b.waste.causes.map((c) => `${c.text} ${c.count}×`).join('; '))}.` })),
    ...missed.map((b) => ({ bad: true, html: `<b>${esc(b.name)}</b> missed more than it met this week: ${b.notMet} not met, ${b.met} met.` })),
  ]
  if (!lines.length) return ''
  return `<div class="banner bad crew-notes" role="note"><span class="dot bad" aria-hidden="true"></span><div><b>${lines.length} thing${lines.length === 1 ? '' : 's'} to look at</b><ul>${lines.map((l) => `<li>${l.html}</li>`).join('')}</ul></div></div>`
}

/**
 * "Who is on what, and is anyone stuck or wasting runs?" `live` is the map's own view of each bot,
 * which knows the job it is on this minute.
 */
export function botsScreen(list, live, face) {
  if (!list.bots.length) return `<p class="none">This studio has no bots yet. A bot is one AI with a job: it reads its instructions, takes work and reports back.</p>
    <div class="acts"><button class="btn primary" data-act="bot-new">Add a bot</button></div>`
  const rows = list.bots.map((b) => {
    const now = live.get(b.id)
    const many = busyWords(now?.jobs) || (b.running > 1 ? `${b.running} jobs` : '')
    const doing = many ? esc(many) : now?.job ? (stageRef(now.job) === now.job.stage ? esc(now.job.stage) : `${esc(now.job.stage)} <b>${esc(now.job.ref)}</b>`) : esc(b.state)
    return `<tr class="go-row bot-row" style="${botStyle(b.name)}" data-act="open-bot" data-id="${esc(b.id)}" tabindex="0">
      <td class="who">${face(b)}<span><b>${esc(b.name)}${copyTag(b)}</b><small>${esc(b.title)}</small></span></td>
      <td><span class="state ${stateClass(b)}">${doing}</span></td>
      <td><span>${esc(b.engine)}${b.model ? ` · ${esc(b.model)}` : ''}</span><small>${esc(b.why)}</small></td>
      <td class="n">${b.claudeShare === null || b.claudeShare === undefined ? none('Not on Claude') : pct(b.claudeShare)}</td>
      <td>${b.met || b.notMet ? `<span class="${b.notMet > b.met ? 'bad' : ''}">${b.met} met, ${b.notMet} not met</span>` : '<span class="dim">None yet</span>'}${b.firstTry?.merged ? `<small>${b.firstTry.first} of ${b.firstTry.merged} merged without rework</small>` : ''}</td>
      <td class="n">${tokens(b.weekTokensAll ?? b.tokensWeek)}</td>
      <td>${wasteCell(b.waste)}</td>
    </tr>`
  }).join('')
  const working = list.bots.filter((b) => b.status === 'running').length
  const counted = list.wasteStale && list.wasteAt ? 'The count of wasted runs is more than two hours old: the helper that counts them may be off (see Routines).' : list.wasteAt ? `Waste counted ${esc(when(list.wasteAt))}.` : ''
  const top = list.bots.filter((b) => typeof b.claudeShare === 'number').sort((a, b) => b.claudeShare - a.claudeShare)[0]
  const share = top && top.claudeShare > 0 ? `. <b>${esc(top.name)}</b> uses ${pct(top.claudeShare)} of the Claude week${top.met || top.notMet ? ` (${top.met} met, ${top.notMet} not met)` : ''}` : ''
  return `<div class="page-bar"><span>${list.bots.length} bot${list.bots.length === 1 ? '' : 's'}, ${working} working${share}</span>
      <span class="acts"><button class="btn ghost" data-act="crew-map">Open the crew map</button><button class="btn" data-act="bot-new">Add a bot</button></span></div>
    ${crewNotes(list.bots)}
    <div class="grid-wrap"><table class="grid bots">
      <thead><tr><th>Bot</th><th>Now</th><th>Engine, and why</th><th class="n" title="Its share of all the Claude tokens the crew used this week, cached reads included">Claude week</th><th title="This week's results: MET and NOT MET">This week</th><th class="n" title="Tokens in, out and read from cache, 7 days">Tokens, 7 days</th><th title="Runs that failed, timed out or were stopped in the last day, and the tokens they used">Wasted runs, last day</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Tokens count what went in, came out and was read from cache. ${counted}</p>`
}

/** One bot: what it is doing and on what, what it costs, its runs, and what it is told. */
export function botScreen(b, live) {
  const stage = live?.job ? `<small>${esc(live.job.stage)}${jobTail(live.job)}</small>` : ''
  const on = b.job ? `${jobLink(b.job)}${stage}` : live?.job ? `${jobLink({ id: live.job.id, ref: live.job.ref, title: live.job.title })}${stage}` : '<span class="dim">No job now</span>'
  const facts = [
    ['On', on],
    ['Engine', `${esc(b.engine)}${b.model ? ` · ${esc(b.model)}` : ''}<small>${esc(b.why)}</small>`],
    ['Reports to', esc(b.reportsTo || 'Nobody: it leads the crew') + (b.reports.length ? `<small>${esc(b.reports.join(', '))} report${b.reports.length === 1 ? 's' : ''} to it</small>` : '')],
    ['Evals', b.evals ? `${b.evals.worse ? '<span class="state bad">Worse than before</span> ' : ''}${esc(b.evals.text)}${b.evals.worse ? `<small>${esc(b.evals.worse)}</small>` : ''}${!b.evals.worse && b.evals.unsure ? `<small>${esc(b.evals.unsure)}</small>` : ''}${b.evals.others?.length ? `<small>Before: ${esc(b.evals.others.join('; '))}</small>` : ''}` : '<span class="dim">Not replayed yet</span>'],
    // What it was refused this week because it is outside its lane (server/lib/lane.mjs); nothing when nothing was.
    ...(b.lane ? [['Lane', `<span class="state warn">Outside its lane ${b.lane.times === 1 ? 'once' : `${b.lane.times} times`} this week</span><small class="lane-what">${esc(b.lane.tried || b.lane.line)}</small><small>Each was refused: nothing went out. Its instructions say what is its to do.</small>`]] : []),
  ]
  const w = b.waste
  const tiles = `<div class="tiles bot-tiles">
      <div class="tile"><span>Today</span><b>${tokens(b.today.tokens)}</b><small>tokens</small></div>
      <div class="tile"><span>7 days</span><b>${tokens(b.week.tokens)}</b><small>tokens${b.week.cents ? `, $${(b.week.cents / 100).toFixed(2)}` : ''}${b.week.list?.text ? `<span class="list-price" title="What these tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">${esc(b.week.list.text)}</span>` : ''}</small></div>
      <div class="tile" ${w?.causes?.length ? `title="${esc(w.causes.map((c) => `${c.text} ${c.count}×`).join('; '))}"` : ''}><span>Wasted, last day</span><b class="${w?.flagged ? 'bad' : ''}">${w?.runs ? w.wasted : '–'}</b><small>${w?.runs ? `of ${w.runs} runs, ${tokens(w.wastedTokens)} tokens` : 'no runs'}</small></div>
    </div>`
  const ins = b.instructions
  const paused = b.status === 'paused'
  const runs = b.runs.length ? `<div class="grid-wrap"><table class="grid runs">
      <thead><tr><th>When</th><th>Job</th><th>How it ended</th><th class="n">Took</th><th class="n">Tokens</th></tr></thead>
      <tbody>${b.runs.map((r) => runRowHtml(r, false)).join('')}</tbody></table></div>` : '<p class="none">No runs yet.</p>'
  const instructions = !ins && b.pending ? '<p class="hint">Its instructions are still being read.</p>' : ins ? `<details class="instructions"><summary>What it is told (${ins.content.split('\n').length} lines)</summary>
      <div class="said doc" data-part="instr-text">${markdown(ins.content)}</div></details>` : ''
  const revisions = b.revisions.length ? `<details><summary>Settings history (${b.revisions.length})</summary><div class="grid-wrap"><table class="grid slim"><tbody>${b.revisions.map((r, i) => `<tr><td class="t">${esc(when(Date.parse(r.at)))}</td><td>${esc(r.what)}${r.detail ? `<small>${esc(r.detail)}</small>` : ''}<small>${esc(r.by)}</small></td><td class="n">${i ? `<button class="btn ghost" data-act="rollback" data-id="${esc(r.id)}">Roll back to this</button>` : '<span class="dim">Current</span>'}</td></tr>`).join('')}</tbody></table></div></details>` : ''
  return `<section class="bot-head" style="${botStyle(b.name)}">
      <div class="bot-state"><span class="state ${stateClass(b)}">${esc(b.state)}</span>${b.restingWhy ? `<small>${esc(b.restingWhy)}</small>` : ''}</div>
      <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    </section>
    ${tiles}
    <div class="bot-acts">
      <span class="acts"><button class="btn primary" data-act="talk" data-id="${esc(b.id)}">Talk to ${esc(b.name.split(' ')[0])}</button><button class="btn" data-act="pause" data-bot="${esc(b.id)}">${paused ? 'Resume' : 'Pause'}</button></span>
      <span class="acts"><button class="btn" data-act="bot-edit" data-id="${esc(b.id)}">Change its settings</button><button class="btn" data-act="bot-rules" data-id="${esc(b.id)}">${ins?.managed === false ? 'Read' : 'Edit'} its instructions</button></span>
      <span class="acts"><button class="btn ghost" data-act="bot-runs" data-id="${esc(b.id)}">All its runs</button><button class="btn ghost" data-act="bot-evals" data-id="${esc(b.id)}" title="Give it past jobs again and grade them by their tests">Replay past jobs</button><button class="btn ghost" data-act="reset" title="${b.sessions} saved conversation${b.sessions === 1 ? '' : 's'}">Start fresh conversations</button></span>
    </div>
    <h3>${b.runs.length ? `Last ${b.runs.length} run${b.runs.length === 1 ? '' : 's'}` : 'Runs'}</h3>${runs}
    ${instructions}
    ${b.skills.length ? `<p class="hint"><b>Skills:</b> ${esc(b.skills.join(', '))}</p>` : b.skillsPending ? '<p class="hint"><b>Skills:</b> still being read, they show on the next open.</p>' : ''}
    ${revisions}`
}

/** The confirm a change of instructions shows first: what goes and what comes in. */
export function diffHtml(d) {
  return `<div class="diff"><pre>${esc(d.before)}<del>${esc(d.removed)}</del><ins>${esc(d.added)}</ins>${esc(d.after)}</pre></div>`
}

/** A line-level summary of an edit, for the confirm before saving. */
export function editSummary(before, after) {
  const a = before.split('\n'), b = after.split('\n')
  const setA = new Set(a), setB = new Set(b)
  const gone = a.filter((l) => !setB.has(l)).length
  const came = b.filter((l) => !setA.has(l)).length
  return `${came} line${came === 1 ? '' : 's'} added or changed, ${gone} removed`
}

// ── Runs and activity ───────────────────────────────────────────────────────────

export function runRowHtml(r, withBot = true, withJob = true) {
  return `<tr class="go-row bot-row" style="${rowPaint(r.bot)}" data-act="open-run" data-id="${esc(r.id)}" tabindex="0">
    <td class="t">${esc(when(r.at))}</td>
    ${withBot ? `<td class="nowrap run-bot">${botFace(r.bot)}${esc(r.bot)}</td>` : ''}
    ${withJob ? `<td class="job">${r.job ? `<b>${esc(r.job.ref)}</b> ${esc(r.job.title)}` : '<span class="dim">No job</span>'}</td>` : ''}
    <td><span class="state ${r.failed ? 'bad' : r.status === 'running' ? 'go' : ''}">${esc(r.state)}</span>${r.why ? `<small>${esc(r.why)}</small>` : ''}</td>
    <td class="n took">${esc(duration(r.seconds))}</td>
    <td class="n toks">${r.tokens ? tokens(r.tokens) : ''}${r.list?.short ? `<small class="list-price" title="${esc(r.list.text)}; not money spent">${esc(r.list.short)}</small>` : ''}</td>
  </tr>`
}

const STATUS_FILTERS = [['', 'All'], ['failed', 'Failed or stopped'], ['running', 'Running'], ['succeeded', 'Done']]

/** "What ran, and what went wrong?" Filters, one table of runs or the timeline, and a pager. */
export function runsScreen({ view, filter, data }) {
  const bots = data.bots || []
  const head = `<div class="filters runs-filters">
    <div class="seg" role="tablist" aria-label="What to show">${[['runs', 'Runs'], ['activity', 'Activity']].map(([id, name]) => `<button type="button" role="tab" aria-selected="${view === id}" class="${view === id ? 'on' : ''}" data-act="runs-view" data-view="${id}">${name}</button>`).join('')}</div>
    <label>Bot <select data-filter="bot"><option value="">Everyone</option>${bots.map((b) => `<option value="${esc(b.id)}" ${filter.bot === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
    ${view === 'runs' ? `<label>Ended <select data-filter="status">${STATUS_FILTERS.map(([id, name]) => `<option value="${id}" ${filter.status === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>` : ''}
    <button type="button" class="btn ghost" data-act="open-trace">Where the week went</button>
  </div>`
  const pager = data.pages > 1 ? `<div class="pager"><button type="button" class="btn ghost" data-act="page" data-by="-1" ${data.page === 0 ? 'disabled' : ''}>Newer</button><span>Page ${data.page + 1} of ${data.pages}</span><button type="button" class="btn ghost" data-act="page" data-by="1" ${data.page >= data.pages - 1 ? 'disabled' : ''}>Older</button></div>` : ''
  if (view === 'activity') {
    const items = data.items || []
    return head + (items.length ? `<ol class="timeline activity">${items.map((i) => `<li class="bot-row" style="${rowPaint(i.who)}">
      <span class="at">${esc(when(i.at))}</span>
      <span class="what">${botFace(i.who)}<span><b>${esc(i.who)}</b> ${esc(i.what)} ${i.job ? `<button type="button" class="link" data-act="open-job" data-id="${esc(i.job.id)}">${esc(i.job.ref)}</button> <span class="dim">${esc(i.job.title)}</span>` : ''}${i.to ? ` for ${esc(i.to)}` : ''}${i.times > 1 ? ` <span class="dim">(${i.times} times)</span>` : ''}${i.run ? ` <button type="button" class="link" data-act="open-run" data-id="${esc(i.run)}">See the run</button>` : ''}</span></span>
    </li>`).join('')}</ol>` : '<p class="none">Nothing happened in the last week.</p>') + pager
  }
  const runs = data.runs || []
  return head + (runs.length ? `<div class="grid-wrap"><table class="grid runs">
    <thead><tr><th>When</th><th>Bot</th><th>Job</th><th>How it ended</th><th class="n">Took</th><th class="n">Tokens</th></tr></thead>
    <tbody>${runs.map((r) => runRowHtml(r)).join('')}</tbody></table></div>` : (filter.bot || filter.status ? '<p class="none">No runs match. Clear a filter to see more.</p>' : '<p class="none">No runs yet.</p>')) + pager
}

// ── Improvements ───────────────────────────────────────────────────────────────

export const IMPROVEMENT_FILTERS = [['open', 'To decide'], ['', 'All'], ['new', 'New'], ['ask', 'Ask me'], ['accepted', 'Accepted'], ['done', 'Done'], ['rejected', 'Rejected'], ['stale', 'Stale']]
export const IMPROVEMENT_NAMES = { new: 'New', ask: 'Ask me', accepted: 'Accepted', done: 'Done', rejected: 'Rejected', stale: 'Stale' }
const OPEN_STATES = ['new', 'ask']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "16 Nov" from a time in seconds. */
export const shortDate = (seconds) => {
  if (!seconds) return ''
  const d = new Date(seconds * 1000)
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** Who a decision was by, in words: 'you' for the owner, else the lead bot by its name. */
const whoDecided = (by, lead) => (by === 'owner' ? 'you' : lead || 'the lead')

/** "Decided by Lead, 16 Nov" or "Decided by you, 17 Nov"; '' when nobody has decided. */
export const decidedLine = (i, lead = '') => (i.decidedBy ? `Decided by ${whoDecided(i.decidedBy, lead)}${i.decidedAt ? `, ${shortDate(i.decidedAt)}` : ''}` : '')

/** The story in one line: "Lead rejected 16 Nov; you accepted 17 Nov". '' when there is only one decision or none. */
export const historyLine = (i, lead = '') => {
  const steps = [...(i.history || [])]
  if (i.decidedBy && !steps.some((h) => h.at === i.decidedAt && h.by === i.decidedBy)) steps.push({ by: i.decidedBy, status: i.status, at: i.decidedAt })
  if (steps.length < 2) return ''
  const verb = { accepted: 'accepted', rejected: 'rejected', ask: 'asked about', new: 'reopened' }
  return steps.map((h) => `${whoDecided(h.by, lead)} ${verb[h.status] || h.status}${h.at ? ` ${shortDate(h.at)}` : ''}`).join('; ').replace(/^./, (c) => c.toUpperCase())
}

/**
 * Gives each cell of the sheet's tables its column's name (data-label), so a narrow sheet can show a row
 * as a small card with a label over each value instead of a table that scrolls sideways (studio.css).
 * Safe to run again: a cell that has its label keeps it.
 */
export function labelTables(root) {
  for (const table of root.querySelectorAll?.('table.grid') || []) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim())
    if (!heads.length) continue
    for (const row of table.querySelectorAll('tbody tr')) {
      ;[...row.children].forEach((cell, n) => { if (heads[n] && !cell.dataset.label) cell.dataset.label = heads[n] })
    }
  }
}

/**
 * Open or close one record's details in place: its Details button says which, and so does its row.
 * A click anywhere else on a closed record opens it too (see recordClick).
 */
export function toggleRecord(button) {
  const row = button.closest('.rec')
  const panel = row?.querySelector('.rec-detail')
  if (!panel) return
  const open = panel.hidden
  panel.hidden = !open
  row.classList.toggle('open', open)
  button.setAttribute('aria-expanded', String(open))
  button.firstChild.textContent = open ? 'Hide details' : 'Details'
  const chev = button.querySelector('.chev')
  if (chev) chev.innerHTML = open ? '&#9652;' : '&#9662;'
}

/** A click on a closed record, not on one of its buttons, links, fields or its open details: opens it. @returns {boolean} */
export function recordClick(target) {
  const row = target.closest?.('.rec')
  if (!row || row.classList.contains('open') || target.closest('a, button, input, label, .rec-detail, .rec-acts')) return false
  if (String(globalThis.getSelection?.() || '')) return false
  const button = row.querySelector('.rec-toggle')
  if (button) toggleRecord(button)
  return Boolean(button)
}

/**
 * "What did the audits find worth improving, and what is waiting for me?" One record per finding: its state
 * and title first, the smallest fix in a line, then who found it, who decided and the job, each labelled.
 * A finding waiting for the owner carries the four decision buttons on its face; one already decided keeps
 * them behind Details with the evidence, the file, the reason and the history, so a long list stays short.
 * `data` is what /api/studio/improvements sent; `filter` is a state, '' for all, or 'open' for what still
 * waits for a decision (new and Ask me). The phone's screen shows the same fields and buttons.
 */
export function improvementsScreen(data, filter = 'open') {
  const lead = data.lead || ''
  const match = (i) => (filter === 'open' ? OPEN_STATES.includes(i.status) : !filter || i.status === filter)
  const items = (data.items || []).filter(match)
  const head = `<div class="pills" role="group" aria-label="Filter findings by status">${IMPROVEMENT_FILTERS.map(([id, name]) => {
    const n = id === 'open' ? OPEN_STATES.reduce((t, k) => t + (data.counts?.[k] || 0), 0) : id ? data.counts?.[id] || 0 : (data.items || []).length
    return `<button type="button" class="pill" aria-pressed="${filter === id}" data-act="improve-filter" data-status="${id}">${name} <b>${n}</b></button>`
  }).join('')}</div>`
  const button = (act, name, i, cls = '') => `<button type="button" class="btn imp-btn ${cls}" data-act="${act}" data-id="${esc(i.id)}" aria-label="${name} finding ${esc(i.id)}: ${esc(i.title)}">${name}</button>`
  const decide = (i) => `<div class="acts imp-acts" role="group" aria-label="Your decision on ${esc(i.id)}">
        ${button('improve-accept', 'Accept', i, OPEN_STATES.includes(i.status) ? 'primary' : '')}${button('improve-reject-open', 'Reject', i)}${button('improve-ask', 'Ask me', i)}${button('improve-send', `Send to ${lead || 'the lead'}`, i, 'ghost')}
      </div>
      <div class="imp-reject" hidden>
        <label for="why-${esc(i.id)}">Why reject it? One line</label>
        <input id="why-${esc(i.id)}" type="text" maxlength="400" autocomplete="off">
        ${button('improve-reject-go', 'Reject it', i, 'danger')}
      </div>`
  const fact = (label, value) => `<div class="rec-fact"><dt>${label}</dt><dd>${value}</dd></div>`
  const card = (i) => {
    const waiting = OPEN_STATES.includes(i.status)
    const decided = decidedLine(i, lead)
    const history = historyLine(i, lead)
    const notes = [
      i.evidence ? ['Evidence', esc(i.evidence)] : null,
      i.path ? ['Where', `<code>${esc(i.path)}</code>`] : null,
      history ? ['History', esc(history)] : null,
    ].filter(Boolean)
    return `<li class="rec card finding imp-${esc(i.status)}" data-finding="${esc(i.id)}">
      <div class="rec-top">
        <div class="rec-head">
          <div class="rec-name" role="heading" aria-level="3">${esc(i.title)}</div>
          ${i.fix ? `<p class="rec-line"><span>Smallest fix:</span> ${esc(i.fix)}</p>` : ''}
        </div>
        <div class="rec-decide"><span class="chip imp-${esc(i.status)}">${esc(IMPROVEMENT_NAMES[i.status] || i.status)}</span><small class="rec-id">${esc(i.id)}</small></div>
      </div>
      <div class="rec-mid">
        <dl class="rec-facts">
          ${fact('Found by', i.who ? esc(i.who) : '<span class="dim">Not said</span>')}
          ${fact('Decision', decided ? `<b>${esc(decided)}.</b>` : '<span class="rec-wait">Waiting for you</span>')}
          ${decided ? fact('Why', i.reason ? esc(i.reason) : '<span class="dim">No reason written.</span>') : ''}
          ${fact('Job', i.job ? `<button type="button" class="link" data-act="open-job" data-id="${esc(i.job)}">${esc(i.job)}</button>` : '<span class="dim">No job yet</span>')}
        </dl>
        <button type="button" class="rec-toggle" data-act="rec-toggle" aria-expanded="false" aria-controls="imp-more-${esc(i.id)}">Details<span class="chev" aria-hidden="true">&#9662;</span><span class="sr-only"> on ${esc(i.id)}</span></button>
      </div>
      <div class="rec-acts">${waiting ? '' : '<p class="rec-change">Change your decision</p>'}${decide(i)}</div>
      <div class="rec-detail" id="imp-more-${esc(i.id)}" hidden>
        ${notes.length ? `<dl class="rec-notes">${notes.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
      </div>
    </li>`
  }
  const open = OPEN_STATES.reduce((t, k) => t + (data.counts?.[k] || 0), 0)
  const answer = (data.items || []).length
    ? open ? `<b>${open} waiting for you.</b>` : `<b>Nothing waits for you.</b> Every finding is decided; open one to change it.`
    : ''
  return `<div class="rec-intro">${answer ? `<p class="rec-answer">${answer}</p>` : ''}<p class="hint">What the industry offers and what works best now, to adopt or adjust in our setup. Small fixes are decided and built the moment they arrive and sit here as accepted with their reason. Your decision always wins over ${esc(lead || 'the lead')}'s, and you can change it again.</p></div>
    ${head}
    ${items.length ? `<ol class="recs findings">${items.map(card).join('')}</ol>` : `<p class="none">${(data.items || []).length ? 'Nothing in this state.' : 'No improvements listed yet. The crew\'s audits add them here.'}</p>`}`
}

/** One run: how it ended and why, what it used, its job, and the end of its log. */
export function runScreen(r) {
  const facts = [
    [r.status === 'running' ? 'Now' : 'Ended', `<span class="state ${r.failed ? 'bad' : r.status === 'running' ? 'go' : ''}">${esc(r.state)}</span>${r.why ? `<small>${esc(r.why)}</small>` : ''}`],
    ['Job', r.job ? jobLink(r.job) : '<span class="dim">No job</span>'],
    ['Bot', `<span class="who-line" style="${rowPaint(r.bot)}">${botFace(r.bot)}<button type="button" class="link" data-act="open-bot" data-id="${esc(r.botId)}">${esc(r.bot)}</button></span>`],
    ['Started', `${esc(when(r.at))}${r.started ? `, ${esc(r.started.toLowerCase())}` : ''}${r.seconds != null ? `; took ${esc(duration(r.seconds))}` : ''}`],
    ['Used', `${tokens(r.tokens)} tokens${r.cached ? `, ${tokens(r.cached)} read from cache` : ''}${r.list?.text ? `; ${esc(r.list.text)}<small>What these tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.</small>` : r.usd ? `; $${r.usd.toFixed(2)} at list price` : ''}`],
    ...(r.model ? [['Model', esc(r.model)]] : []),
    ...(r.sandbox ? [['Held', `<span class="${/^Not sandboxed/.test(r.sandbox) ? 'warn' : ''}">${esc(r.sandbox)}</span>`]] : []),
  ]
  return `<dl class="facts run-facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <h3>${r.live ? 'What it is doing' : 'What it did'}</h3>
    ${feedFrameHtml({ trimmed: r.feedTrimmed })}`
}

// ── Models, limits and money ────────────────────────────────────────────────────

const level = (share) => (share >= 0.9 ? 'bad' : share >= 0.75 ? 'warn' : 'good')

/** A bar filled to a share of a whole: the system's one meter, wherever a part of a whole is shown. */
export const cellsHtml = (share, kind = '') => {
  const s = Math.min(1, Math.max(0, Number(share) || 0))
  return `<span class="bar-track" role="img" aria-label="${Math.round(s * 100)}%"><span class="bar-fill ${kind}" style="width:${(s * 100).toFixed(1)}%"></span></span>`
}

/** Names and token counts, each with a bar against the biggest and its number beside it. */
function shareList(title, rows, limit = 8) {
  if (!rows.length) return ''
  const top = rows[0].tokens || 1
  return `<div class="share"><h4>${title}</h4><ul class="bars">${rows.slice(0, limit).map((r) => `<li><span class="b-name">${esc(r.name)}</span>${cellsHtml(r.tokens / top)}<b class="b-n">${tokens(r.tokens)}</b>${r.list?.text ? `<small class="list-price b-list">${esc(r.list.text)}</small>` : ''}</li>`).join('')}</ul></div>`
}

/** "How close is the crew to its limits, and what is using them?" */
export function moneyScreen(m, plans) {
  const limit = (name, share, says) => `<li class="limit ${level(share)}"><span class="b-name">${esc(name)}</span>${cellsHtml(share, level(share))}<span class="b-says">${esc(says)}</span></li>`
  const plan = (name, p) => (p ? limit(name, Math.min(1, Math.max(0, p.week || 0)), `${pct(p.week)} of the week`) : '')
  const quotas = m.quotas.map((q) => q.windows.map((w) => limit(`${q.name} ${w.label}`, w.used / 100, `${Math.round(w.used)}%`)).join('')).join('')
  const limits = `${plans ? plan('Claude', plans.claude) + plan('Codex', plans.codex) : ''}${quotas}`
  const p = m.pace
  const pace = p ? (() => {
    const fast = p.perHourAllowed && p.perHourNow > p.perHourAllowed
    return `<div class="banner ${fast ? 'warn' : 'good'}"><span class="dot ${fast ? 'warn' : 'good'}" aria-hidden="true"></span><div><b>Claude pace:</b> ${(p.perHourNow * 100).toFixed(1)}% of the week an hour now, ${(p.perHourAllowed * 100).toFixed(1)}% allowed to last until the reset${p.resets ? ` (${esc(when(p.resets))})` : ''}.${fast ? ' The token guard is slowing the crew.' : ''}</div></div>`
  })() : ''
  const windows = m.windows.rows.length ? `<h3>Tokens in each provider window</h3><div class="grid-wrap"><table class="grid"><thead><tr><th>Provider</th><th class="n">5 hours</th><th class="n">24 hours</th><th class="n">7 days</th></tr></thead><tbody>${m.windows.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td class="n">${tokens(r['5h'])}</td><td class="n">${tokens(r['24h'])}</td><td class="n">${tokens(r['7d'])}</td></tr>`).join('')}</tbody></table></div>` : ''
  const shares = [shareList('By model', m.models), shareList('By provider', m.providers), shareList('By project', m.projects)].join('')
  return `${limits ? `<h3>Limits</h3><ul class="limits">${limits}</ul>` : ''}
    ${pace}
    <h3>Each bot, last 7 days</h3>
    <div class="grid-wrap"><table class="grid">
      <thead><tr><th>Bot</th><th>Engine now</th><th class="n">Today</th><th class="n">7 days</th><th class="n" title="What these tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">At list price</th><th class="n">Runs</th><th class="n" title="Tokens of runs that failed, timed out or were stopped">Wasted tokens, last day</th></tr></thead>
      <tbody>${m.bots.map((b) => `<tr class="go-row" data-act="open-bot" data-id="${esc(b.id)}" tabindex="0"><td><b>${esc(b.name)}</b></td><td>${esc(b.engine)}${b.model ? ` · ${esc(b.model)}` : ''}</td><td class="n">${tokens(b.today)}</td><td class="n">${tokens(b.tokens)}</td><td class="n">${esc(b.list?.short || '')}</td><td class="n">${b.runs}</td><td class="n ${b.waste ? 'warn' : 'dim'}">${b.waste ? tokens(b.waste) : '0'}</td></tr>`).join('')}</tbody>
    </table></div>
    ${shares ? `<h3>Where the tokens went</h3><div class="shares">${shares}</div>` : ''}
    ${windows}
    <p class="hint">The crew runs on subscriptions and free models, so it is counted in new tokens (in and out), not money${m.priced ? '; dollars show where a run was billed' : ''}.${m.list?.text ? ` The last 7 days: ${esc(m.list.text)}. That is what the tokens would cost at the vendors' list prices, not money spent.` : ''}</p>
    <h3>Models</h3>
    <div data-part="settings-models"><p class="none">Reading…</p></div>`
}
