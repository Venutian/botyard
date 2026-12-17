/**
 * The Jobs, Job, Routines and Library screens of the Studio sheet, and what a project's page adds,
 * as HTML. Pure functions of what the server sent, like `studio-crew.js`: the Studio class fetches,
 * routes clicks and asks for confirms. Each screen answers one question and keeps to one table.
 */
import { markdown, plainText } from './markdown.js'
import { botFace, rowPaint } from './crew-colours.js'
import { duration, esc, jobLink, runRowHtml, tokens, when } from './studio-crew.js'
import { whenPicker } from './studio-shape.js'
import { priorityFact, prioMark, startBlock } from './start-line.js'

const at = (iso) => when(typeof iso === 'number' ? iso : Date.parse(iso || '') || 0)
const STATE_CLASS = { in_progress: 'go', in_review: 'warn', blocked: 'bad', cancelled: 'dim', done: 'done' }
const PRIORITY = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' }
const size = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const fileUrl = (id) => `/api/studio/file?id=${encodeURIComponent(id)}`
const md = (text) => markdown(text, { jobs: true })

// ── the Work list ───────────────────────────────────────────────────────────────

/** Where a piece of work stands, in a word, and the chip's colour. */
export const STAGE = {
  queued: ['Waiting', 'wait'], build: ['Building', 'go'], fix: ['Failed its check', 'bad'], check: ['Checking', 'look'],
  ruling: ['Checking', 'look'], ruled: ['Ruling', 'look'], blocked: ['Blocked', 'bad'], failed: ['Failed', 'bad'], merge: ['To merge', 'ok'],
  push: ['To push', 'ok'], done: ['Done', 'ok'], stopped: ['Cancelled', 'wait'], replaced: ['Replaced', 'wait'],
  passed: ['To merge', 'warn'], built: ['Built', 'ok'], merged: ['Merged', 'ok'], pushed: ['Pushed', 'ok'], kept: ['Kept here', 'ok'],
  waits: ['Waits for you', 'yours'],
}

/** The tabs of the Work list (server/lib/work-list.mjs keeps the same ones), and how far back Done looks. */
export const WORK_TABS = [['running', 'Running now'], ['next', 'Up next'], ['blocked', 'Blocked'], ['backlog', 'Backlog'], ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All']]
/** What each tab holds, for its tooltip. */
const TAB_HOLDS = {
  running: 'Running now: a bot is on it this minute',
  next: 'Up next: waiting for its bot to start',
  blocked: 'Blocked: stuck, failed its check with no fix begun, or waiting for your answer',
  backlog: 'Backlog: kept for later, not handed out yet',
  done: 'Done: finished, with whether it is in main',
  cancelled: 'Cancelled: stopped, and nothing replaced it',
  all: 'All: every piece of work',
}
export const DONE_PERIODS = [['today', 'Today'], ['week', '7 days'], ['ever', 'All time']]
const EMPTY = {
  running: 'No bot is working on anything right now.',
  next: 'Nothing waits to start.',
  blocked: 'Nothing is blocked.',
  backlog: 'The backlog is empty.',
  cancelled: 'Nothing was cancelled.',
  all: 'No work yet. Give the crew a job with New job.',
}
const DONE_EMPTY = { today: 'Nothing was finished today.', week: 'Nothing was finished in the last 7 days.', ever: 'Nothing is finished yet.' }

/** How long ago, short: "now", "12 min", "3 h", "4 d", then the date. */
export function ago(then, now = Date.now()) {
  if (!then) return ''
  const minutes = Math.max(0, Math.round((now - then) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`
  if (minutes < 30 * 1440) return `${Math.round(minutes / 1440)} d`
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(now - then > 300 * 86400000 ? { year: 'numeric' } : {}) })
}

/** The filters over the list: a project, a bot, and words. Drawn once; the tabs and the rows change under it. */
export function workShell({ project = '', bot = '', q = '' } = {}, { projects = [], bots = [] } = {}) {
  const pick = (name, label, all, list, on) => `<label class="sr-only" for="work-${name}">${label}</label><select id="work-${name}" data-work="${name}" title="${label}"><option value="">${all}</option>${list.map((x) => `<option value="${esc(x.id)}" ${on === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`
  return `<div class="work-bar">
      <nav class="pills work-tabs" data-part="work-tabs" aria-label="Which work to show"></nav>
      <div class="filters work-filters">
        ${pick('project', 'Project', 'Every project', projects, project)}
        ${pick('bot', 'Bot', 'Every bot', bots, bot)}
        <form class="work-find" data-part="work-filter" role="search"><input class="search" type="search" name="q" value="${esc(q)}" placeholder="Search titles, details and comments" maxlength="120" aria-label="Search the work"></form>
      </div>
    </div>
    <div data-part="work-rows"></div>`
}

/** The tabs, each with the number of rows it shows; Blocked stands out when it holds anything. */
export function workTabsHtml(view, { tab = 'running' } = {}) {
  const counts = view?.counts || null
  return WORK_TABS.map(([id, name]) => {
    const n = counts ? counts[id] ?? 0 : null
    return `<button type="button" class="pill ${id === 'blocked' && n ? 'has-bad' : ''}" aria-pressed="${tab === id}" title="${TAB_HOLDS[id]}" data-act="work-tab" data-work-tab="${id}"><span>${name}</span>${n === null ? '' : `<b>${n}</b>`}</button>`
  }).join('')
}

/**
 * One piece of work as a row: its code, its title, the step it is on, who is on it, its project and when it last
 * moved. The same row in every tab. `opts.project` false leaves the project's name out (it is the filter).
 */
export function workRow(l, { now = Date.now(), project = true, clearable = false, botId = '' } = {}) {
  const [word, tone] = l.tab === 'backlog' && l.stage === 'queued' ? ['Backlog', 'wait'] : STAGE[l.pill || l.stage] || [l.stage, '']
  const first = (name) => String(name || '').split(' ')[0]
  // Whoever the note names is said by first name, as everywhere else on the page.
  const note = l.bot ? String(l.note || '').split(l.bot).join(first(l.bot)) : String(l.note || '')
  const steps = (l.steps || []).length ? `Step: ${word}. ${note}` : note
  return `<div class="row"><button type="button" class="line work ${l.late ? 'late' : ''}" style="${l.bot ? rowPaint(l.bot) : ''}" data-line="${esc(l.id)}" data-job="${esc(l.ref)}" data-bot="${esc(botId)}">
      <span class="ref">${esc(l.ref)}</span><span class="title">${l.open ? prioMark(l.priority) : ''}${esc(l.title)}</span>
      <span class="stage ${esc(tone)}" title="${esc(steps)}">${esc(word)}</span>
      <span class="note">${botFace(l.bot)}<span>${esc(note)}</span></span>
      <span class="when">${project && l.project ? `<span class="where">${esc(l.project)}</span>` : ''}<time title="Last touched">${esc(ago(l.at, now))}</time></span>
      ${l.snippet ? `<span class="snippet">${esc(l.snippet)}</span>` : ''}
    </button>${clearable ? `<button type="button" class="clear" data-clear="${esc(l.id)}" title="Clear ${esc(l.ref)}: no longer needed" aria-label="Clear ${esc(l.ref)}">${CLEAR_ICON}</button>` : ''}</div>`
}
const CLEAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
/** Work that can still be called off. Past its check it is merged or waiting to be, not cleared. */
export const CLEARABLE = new Set(['build', 'check', 'ruling', 'fix', 'blocked', 'queued'])

/**
 * The rows of the tab in hand, with what the list says when it is still read, could not be read, or holds nothing.
 * @param {object|null} view the server's answer (lib/work-list.mjs), or null before the first one
 * @param {object} state the page's own choices: tab, period, project, bot, q, error
 * @param {object} [opts] `clearing` (the row whose "clear it?" shows), `botIdOf(name)`, `now`
 */
export function workRowsHtml(view, state = {}, { clearing = '', cleared = new Set(), botIdOf = () => '', now = Date.now() } = {}) {
  if (state.error && !view) return `<p class="none err">The work could not be read: ${esc(state.error)}.</p><div class="acts"><button type="button" class="btn" data-act="work-retry">Try again</button></div>`
  if (!view) return `<div class="skeleton" aria-label="Reading" role="status">${'<i></i>'.repeat(6)}</div>`
  const filtered = Boolean(state.project || state.bot || state.q)
  const periods = view.tab === 'done'
    ? `<div class="work-period"><div class="seg" role="group" aria-label="Finished when">${DONE_PERIODS.map(([id, name]) => `<button type="button" aria-pressed="${view.period === id}" data-act="work-period" data-period="${id}">${name}<b>${view.periods?.[id] ?? 0}</b></button>`).join('')}</div></div>`
    : ''
  const rows = view.rows.filter((l) => !cleared.has(l.id))
  const none = filtered
    ? `<p class="none">No work matches these filters${view.tab === 'all' ? '' : ' in this tab'}. <button type="button" class="link" data-act="work-clear-filters">Clear the filters</button></p>`
    : `<p class="none">${view.tab === 'done' ? DONE_EMPTY[view.period] : EMPTY[view.tab]}</p>`
  const list = rows.map((l) => (l.id === clearing
    ? `<div class="ask"><p><b>Clear ${esc(l.ref)}?</b> It stops and closes, its checks too. It can be reopened from its page.</p>
        <div class="acts"><button type="button" class="btn primary small" data-clear="${esc(l.id)}" data-answer="yes">Clear it</button><button type="button" class="btn ghost small" data-clear="${esc(l.id)}" data-answer="no">Keep it</button></div></div>`
    : workRow(l, { now, project: !state.project, clearable: CLEARABLE.has(l.stage), botId: botIdOf(l.bot) }))).join('')
  const more = view.more ? `<div class="pager"><span>Showing ${view.shown} of ${view.total}</span><button type="button" class="btn" data-act="work-more">Show ${Math.min(40, view.total - view.shown)} more</button></div>` : view.total > 12 ? `<p class="hint work-count">${view.total} in all</p>` : ''
  return `${periods}${state.error ? `<p class="none err">Not read again just now: ${esc(state.error)}. These rows are from the last read.</p>` : ''}${rows.length ? `<div class="work-rows">${list}</div>${more}` : none}`
}

// ── one job ─────────────────────────────────────────────────────────────────────

const link = (j) => `<button class="link" data-act="open-job" data-id="${esc(j.id)}"><b>${esc(j.ref)}</b> ${esc(j.title)}</button>`

/** The branch's changes, as GitHub would show them: commits, then each file's patch, folded. */
export function changesHtml(c) {
  if (!c) return '<p class="none">This job has no branch to read.</p>'
  const line = (l) => `<span class="${l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}">${esc(l)}</span>`
  return `<p class="hint">${c.files.length} file${c.files.length === 1 ? '' : 's'} on <code>${esc(c.branch)}</code> since <code>${esc(c.base)}</code>${c.cut ? '; the longest changes are cut short' : ''}.</p>
    ${c.commits.length ? `<ol class="commits">${c.commits.map((x) => `<li><code>${esc(x.sha)}</code> ${esc(x.subject)}</li>`).join('')}</ol>` : ''}
    ${c.files.map((f) => `<details class="patch"><summary><span class="path">${esc(f.path)}</span>${f.binary ? '<span class="dim">binary</span>' : `<span class="add">+${f.added}</span> <span class="del">−${f.removed}</span>`}</summary>${f.binary ? '<p class="none">A binary file.</p>' : `<pre>${f.patch.split('\n').map(line).join('\n')}</pre>`}</details>`).join('')}`
}

/** A job held because another under way changes the same file: which job, which file, how long, and when it starts. */
export const overlapWait = (w) => `${w.onId ? `<button class="link" data-act="open-job" data-id="${esc(w.onId)}">${esc(w.on)}</button>` : esc(w.on)}: both change <code>${esc(w.path)}</code><small>Not started yet, ${w.minutes} min so far. It starts by itself, from the new main, when ${esc(w.on)} is in main${w.limit ? `, or after ${w.limit} min at most` : ''}.</small>`

/**
 * "Where does this job stand, and what did it make?" `line` is the map's own view of the job when it
 * is open; `crew` and `projects` fill the edit form.
 */
/** The line under a job's state when its start is held: by the free pace, for a free model, or by its bot's AI limit. */
export function waitLine(waits) {
  if (waits.for === 'limit') return `Waits for its bot's AI limit, no run is spent: ${waits.why}.`
  return `Waits for ${waits.for === 'model' ? 'a free model' : 'the free pace'}, no run is spent: ${waits.why}`
}

/** The line under a job's state when it waits for a free model: when Botyard asks again, or that the owner must. */
export function modelWaitLine(waits) {
  if (waits.retry === 'manual') return 'Botyard asked several times and no free model answered, so it stopped asking. Press Retry now to ask again.'
  if (waits.retryAt) return `Botyard asks again by itself from ${new Date(waits.retryAt).toISOString().slice(11, 16)} UTC. Press Retry now to ask at once.`
  return `Waits for a free model: ${waits.why}`
}

export function jobScreen(job, { line, steps, cards = '', bot, editing = false, crew = [], projects = [] }) {
  // A request on a track is moved by its trip, not by a bot of its own: its state and who has it come from the trip.
  const trip = line?.track && !['done', 'cancelled'].includes(job.status) ? line : null
  // Its last run found no free model: it waits, and says when Botyard asks again (server/engine/model-wait.mjs).
  const waitsModel = !job.run?.live && job.waits?.for === 'model' && !['done', 'cancelled'].includes(job.status)
  // Waiting for a model wins over "no run going": a job with no wake left (the tries are used) has no start either.
  const held = job.status === 'in_progress' && !job.run?.live && job.start?.state === 'none' && !waitsModel
  const mayRetry = waitsModel && Boolean(job.waits.retryAt || job.waits.retry === 'manual')
  const facts = trip ? [
    ['State', `<span class="state ${trip.pill === 'waits' ? 'yours' : trip.stage === 'blocked' ? 'bad' : 'go'}">${trip.pill === 'waits' ? 'Waits for you' : trip.stage === 'blocked' ? 'Stuck' : 'On its track'}</span><small>${esc(trip.note)}</small>`],
    ['Who', esc(trip.bot || (trip.pill === 'waits' ? 'You' : 'Nobody on its step yet')) + `<small>${trip.track.tripId ? `<button class="link" data-act="open-trip" data-id="${esc(trip.track.tripId)}">Open its trip: every step, what each said, what it cost</button>` : ''}</small>`],
  ] : [
    // A job marked in progress with no run going or asked for is not being worked on: it says so, in no colour.
    ['State', `<span class="state ${held ? '' : STATE_CLASS[job.status] || ''}">${esc({ in_progress: held ? 'In progress, no run going' : waitsModel ? 'Waiting for a free model' : 'Working', in_review: 'To review', blocked: 'Blocked', todo: 'Waiting', backlog: 'Backlog', done: 'Done', cancelled: 'Cancelled' }[job.status] || job.status)}</span>${job.run?.live ? `<small>Running now${job.run.bot ? `, ${esc(job.run.bot)}` : ''}</small>` : job.waits ? `<small>${job.waits.retryAt || job.waits.retry ? esc(modelWaitLine(job.waits)) : esc(waitLine(job.waits))}</small>` : job.run?.why ? `<small class="bad">${esc(job.run.why)}</small>` : ''}${job.run?.detail?.length ? `<ul class="run-detail">${job.run.detail.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}`],
    ['Who', `<span class="who">${botFace(job.bot)}<span><b>${esc(job.bot || 'Nobody yet')}</b><small>${esc(PRIORITY[job.priority] || job.priority)} priority${job.project ? `, ${esc(job.project)}` : ''}</small></span></span>`],
  ]
  facts.push(
    ...(job.engineRef && job.engineRef !== job.ref ? [['Engine code', `<small>${esc(job.engineRef)}</small>`]] : []),
    ...(job.parent ? [['Part of', link(job.parent)]] : []),
    ...(job.blockedBy?.length ? [['Waits on', job.blockedBy.map((b) => `${link(b)} <span class="dim">${esc(b.state)}</span>`).join('<br>')]] : []),
    ...(job.blocks?.length ? [['Holds up', job.blocks.map(link).join('<br>')]] : []),
    ...priorityFact(job),
    ...(job.waitsForJob ? [['Waits for', overlapWait(job.waitsForJob)]] : []),
    ...(job.cost?.runs ? [['Used', `${job.cost.tokens ? `${tokens(job.cost.tokens)} tokens in ` : ''}${job.cost.runs} run${job.cost.runs === 1 ? '' : 's'}, ${esc(duration(job.cost.seconds))}${job.cost.tokens ? '' : ' so far'}${job.cost.cents ? `, $${(job.cost.cents / 100).toFixed(2)}` : ''}${job.cost.list?.text ? `; <span title="What these tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">${esc(job.cost.list.text)}</span>` : ''}${job.cost.withSubJobs && job.children?.length ? '<small>Its sub-jobs included</small>' : ''}`]] : []),
    ...(job.branch ? [['Branch', `<code>${esc(job.branch.name)}</code>${job.branch.changes ? `<small>${job.branch.changes.files} files, <span class="add">+${job.branch.changes.added}</span> <span class="del">−${job.branch.changes.removed}</span> <button class="link" data-act="job-changes">See the changes</button></small>` : ''}`]] : []),
    ...(job.previews?.length ? [['Play', job.previews.map((p) => (p.ok ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a> <span class="dim">${esc(p.commit)}, ${esc(at(p.builtAt))}</span>` : `<span class="bad">${esc(p.name)} did not build</span>${p.note ? `<small>${esc(p.note.split('\n').slice(-2).join(' '))}</small>` : ''}`)).join('<br>')]] : []),
  )
  const open = !['done', 'cancelled'].includes(job.status)
  const acts = `<div class="acts">
    ${bot ? `<button class="btn" data-act="talk" data-id="${esc(bot.id)}">Talk to ${esc(bot.name.split(' ')[0])}</button>` : ''}
    <button class="btn" data-act="review" data-job="${esc(job.id)}" title="Mark exact places in the bot's last message, the brief, the documents or a picture, and send every mark at once">Review…</button>
    <button class="btn ghost" data-act="reviews" data-job="${esc(job.id)}" data-title="${esc(job.ref)}" title="Every piece approved or sent back on this job, with its marks">Reviews kept</button>
    <button class="btn" data-act="job-edit" aria-pressed="${editing}">Edit</button>
    <button class="btn" data-act="job-attach">Attach a file</button>
    ${job.run?.live ? '<button class="btn" data-act="job" data-do="stop">Stop the run</button>' : ''}
    ${mayRetry ? '<button class="btn" data-act="job" data-do="retry" title="Ask for a free model now, without waiting for the next try">Retry now</button>' : ''}
    ${open ? '<button class="btn ghost danger" data-act="job" data-do="cancel">Cancel the job…</button>' : '<button class="btn" data-act="job" data-do="reopen">Reopen…</button>'}
    <input type="file" data-part="attach" hidden>
  </div>`
  const edit = editing ? `<form class="fields job-edit" data-part="job-edit">
      <label class="stack">Title<input name="title" maxlength="200" required value="${esc(job.title)}"></label>
      <label class="stack">Details<textarea name="description" rows="8">${esc(job.description)}</textarea></label>
      <label>Priority <select name="priority">${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${job.priority === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Project <select name="projectId"><option value="">None</option>${projects.map((p) => `<option value="${esc(p.id)}" ${job.projectId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label>Bot <select name="botId">${crew.map((b) => `<option value="${esc(b.id)}" ${job.botId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <div class="acts"><button class="btn primary" type="submit">Save the job</button><button class="btn ghost" type="button" data-act="job-edit">Keep it as it is</button></div>
    </form>` : ''
  const images = job.files.filter((f) => f.kind === 'image')
  const others = job.files.filter((f) => f.kind !== 'image')
  const files = (images.length || others.length || job.products.length) ? `<h3>What it made</h3>
    ${images.length ? `<div class="thumbs">${images.map((f) => `<a class="view-img" href="${fileUrl(f.id)}" target="_blank" rel="noopener" title="${esc(f.name)}" data-name="${esc(f.name)}"><img src="${fileUrl(f.id)}" alt="${esc(f.name)}" loading="lazy"></a>`).join('')}</div>` : ''}
    ${others.length || job.products.length ? `<ul class="files">${others.map((f) => `<li><a href="${fileUrl(f.id)}" target="_blank" rel="noopener">${esc(f.name)}</a> <span class="dim">${size(f.size)}</span></li>`).join('')}${job.products.map((w) => `<li>${w.url ? `<a href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">${esc(w.title)}</a>` : esc(w.title)}${w.summary ? ` <span class="dim">${esc(w.summary)}</span>` : ''}</li>`).join('')}</ul>` : ''}` : ''
  const docs = job.documents.length ? `<h3>Documents</h3>${job.documents.map((d) => `<details class="doc-box" data-doc="${esc(d.key)}"><summary><b>${esc(d.title)}</b> <span class="dim">version ${d.revision}, ${esc(d.by)}, ${esc(at(d.at))}</span></summary>
      <div class="acts"><button class="btn ghost" data-act="doc-edit" data-key="${esc(d.key)}" ${d.trimmed || d.locked ? 'disabled title="Too long or locked: edit it in the job\'s folder"' : ''}>Edit</button><button class="btn ghost" data-act="doc-history" data-key="${esc(d.key)}">Earlier versions</button></div>
      <div data-part="doc-history"></div>
      <div class="said doc" data-part="doc-text">${md(d.body)}${d.trimmed ? '<p class="hint">Cut short here: the rest is in the job.</p>' : ''}</div></details>`).join('')}` : ''
  // The engine's own notes ("Workspace Ready") are for bots: the owner reads what the crew said.
  const said = job.comments.filter((c) => !/^\s*#*\s*Workspace Ready\b/i.test(c.text || '')).slice(0, 6).reverse()
  // A comment is the bot's that wrote it: its face and its colour on the line it stands in.
  const noteRow = (c) => `<div class="note-row" style="${rowPaint(c.from)}">${botFace(c.from)}<div class="said-body"><span class="from">${esc(c.from)} <time>${esc(at(c.at))}</time></span><div class="said ${String(c.text || '').length > 700 ? 'clip' : ''}">${md(c.text)}</div>${String(c.text || '').length > 700 ? '<button class="link more" data-act="unclip">Show all of it</button>' : ''}</div></div>`
  // The top of the page answers "what was done, and where does it stand" in the bot's own one or two sentences
  // (server/lib/job-summary.mjs), then what the job waits on. A job on the map that is blocked or queued says why
  // in its line's note when the summary names nothing.
  const sum = job.summary || {}
  const stuck = line && ['blocked', 'queued', 'stopped'].includes(line.stage) ? line.note || '' : ''
  // A run that waits its turn, or that nobody has asked for, is said by the start order under the summary
  // (start-line.js), not here: this line is for what holds the job itself.
  const waiting = sum.waiting || (line?.pill === 'waits' ? line.note || 'Waits for you' : job.start ? '' : stuck)
  const outcome = { met: ['go', 'Outcome met'], 'not met': ['bad', 'Outcome not met'], 'report only': ['', 'Report only'], pass: ['go', 'Check passed'], fail: ['bad', 'Check failed'] }[sum.outcome]
  const summary = `<section class="job-summary ${waiting ? 'waits' : ''}" aria-label="Summary">
      <p class="js-text ${sum.text ? '' : 'none-yet'}">${sum.text ? esc(sum.text) : job.runs.length ? 'Nothing has been reported on this job yet.' : 'No bot has started on this job yet.'}</p>
      ${waiting ? `<p class="js-wait"><i class="dot warn" aria-hidden="true"></i><span>${esc(waiting)}</span></p>` : ''}
      ${sum.text || outcome ? `<p class="js-meta meta">${outcome ? `<span class="chip ${outcome[0]}">${outcome[1]}</span>` : ''}${sum.text ? `<span class="js-from">${botFace(sum.from)}${esc(sum.from || 'A bot')}${sum.at ? `, ${esc(at(sum.at))}` : ''}</span>` : ''}${sum.text && !sum.written ? '<span class="dim" title="This report has no Summary line, so these are its first sentences">From the start of its last report</span>' : ''}</p>` : ''}
    </section>`
  const count = (n) => `<small>${n}</small>`
  return `${line ? `<p class="steps big">${line.steps.map((s, i) => `<span class="${esc(s)}"><i></i>${steps[i]}</span>`).join('')}</p>` : ''}
    ${summary}
    ${startBlock(job)}
    ${acts}${edit}
    ${cards ? `<div class="asked">${cards}</div>` : ''}
    <div data-part="job-feed"></div>
    <form class="fields comment"><label class="stack">Say something on this job<textarea name="text" rows="2" required placeholder="The bot on it is woken to read it"></textarea></label><button class="btn" type="submit">Comment</button></form>
    <div data-part="job-changes"></div>
    ${files}
    <h3>Details</h3>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    ${job.children?.length ? `<h3>Sub-jobs</h3><ul class="files">${job.children.map((c) => `<li>${link(c)} <span class="dim">${esc(c.state)}</span></li>`).join('')}</ul>` : ''}
    ${said.length ? `<details class="fold job-fold"><summary>What was said ${count(said.length)}</summary>${said.map(noteRow).join('')}</details>` : ''}
    ${job.description ? `<details class="doc-box"><summary><b>The brief</b></summary><div class="said doc">${md(job.description)}</div></details>` : ''}
    ${docs}
    ${job.runs.length ? `<details class="fold job-fold"><summary>Runs ${count(job.runs.length)}</summary><div class="grid-wrap"><table class="grid runs"><thead><tr><th>When</th><th>Bot</th><th>How it ended</th><th class="n">Took</th><th class="n">Tokens</th></tr></thead><tbody>${job.runs.map((r) => runRowHtml(r, true, false)).join('')}</tbody></table></div></details>` : ''}`
}

/** A document's earlier versions, each one restorable. */
export function docHistory(key, revisions) {
  if (!revisions.length) return '<p class="none">No earlier versions.</p>'
  return `<table class="grid slim"><tbody>${revisions.map((r, i) => `<tr><td class="t">${esc(at(r.at))}</td><td>Version ${r.number}, ${esc(r.by)}${r.note ? `<small>${esc(r.note)}</small>` : ''}</td><td class="n">${i ? `<button class="btn ghost" data-act="doc-restore" data-key="${esc(key)}" data-id="${esc(r.id)}" data-n="${r.number}">Restore…</button>` : '<span class="dim">Current</span>'}</td></tr>`).join('')}</tbody></table>`
}

// ── a project's page, in the left panel ─────────────────────────────────────────

/** What a project's page adds to the map's counts: its folders, routines, spend and what it finished. */
/**
 * A project's goal, as the lead reads it from the project, so the owner sees what the crew is working
 * towards and can change it. With no goal, what the lead does instead.
 */
export function projectGoal(goal, { editing = false, standing = '' } = {}) {
  if (editing) {
    const g = goal || {}
    return `<form class="fields goal-edit" data-part="goal">
      <label class="stack">The goal<textarea name="goal" rows="3" maxlength="1500" placeholder="The outcome you want, in one or two lines">${esc(g.goal)}</textarea></label>
      <label class="stack">Done when<textarea name="doneWhen" rows="3" maxlength="1500" placeholder="The checks or numbers that prove it, read by a script or a critic">${esc(g.doneWhen)}</textarea></label>
      <label class="stack">Ship by<input name="shipBy" type="date" value="${esc(g.shipBy)}"><small class="hint">The date it is out. The crew plans back from it; what does not fit is set aside.</small></label>
      <label class="stack">The next step<input name="first" maxlength="600" value="${esc(g.first)}" placeholder="What the crew does first"></label>
      <label class="stack">Set aside for now<input name="parked" maxlength="600" value="${esc(g.parked)}" placeholder="What this goal pushes aside"></label>
      <label class="stack">What the project is<textarea name="about" rows="2" maxlength="1200">${esc(g.about)}</textarea></label>
      <label class="check"><input type="checkbox" name="tell" checked> Tell the lead in his chat, so he works toward it from now</label>
      <div class="acts"><button class="btn primary" type="submit">Save the goal</button><button class="btn ghost" type="button" data-act="goal-cancel">Keep it as it is</button></div>
    </form>`
  }
  if (!goal) return '<section class="goal-card"><p class="none">Reading the goal…</p></section>'
  const part = (name, text) => (text ? `<dt>${name}</dt><dd>${esc(text)}</dd>` : '')
  if (!goal.goal) {
    return `<section class="goal-card empty">
      <header><span class="kicker">Goal</span><button class="btn small" data-act="goal-edit">Set a goal</button></header>
      <p class="goal-line">No goal is set.</p>
      <p class="goal-instead">${esc(standing)}</p>
      ${goal.about ? `<dl>${part('What it is', goal.about)}</dl>` : ''}
      ${careRow(goal.careOf)}
    </section>`
  }
  return `<section class="goal-card">
    <header><span class="kicker">Goal</span>${goal.setBy ? `<small>set by ${esc(goal.setBy)}</small>` : ''}<button class="btn small" data-act="goal-edit">Edit</button></header>
    ${goalLines(goal.goal)}
    <dl>${part('Done when', goal.doneWhen)}${goal.shipBy ? `<dt>Ship by</dt><dd>${esc(goal.shipBy)}${goal.ship ? ` <span class="state ${goal.ship.overdue ? 'bad' : goal.ship.daysLeft <= 7 ? 'warn' : 'dim'}">${goal.ship.overdue ? `${-goal.ship.daysLeft} days late` : `${goal.ship.daysLeft} days left`}</span>` : ''}</dd>` : ''}${part('In the way now', goal.open)}${part('Next step', goal.first)}${part('Set aside', goal.parked)}</dl>
    ${careRow(goal.careOf)}
  </section>`
}

export const CARE_WORDS = {
  build: ['Build', 'The lead plans work toward its finish line.'],
  keep: ['Keep', 'Done. No planned work; a job only when you ask for one.'],
  watch: ['Watch', 'Done. A script checks it every {every} days, no AI; a job only when a check fails.'],
  frozen: ['Frozen', 'Nothing runs on it and no job is opened.'],
}

/**
 * How much attention the project gets (lib/goal.mjs, CARE): four levels in one row, the one in force lit. With no level
 * set it is Build, and a project that reads done shows the level that would fit, for the owner to take with one tap.
 */
export function careRow(care) {
  if (!care) return ''
  const level = care.level || 'build'
  const said = CARE_WORDS[level][1].replace('{every}', care.every || 7)
  const tip = !care.set && care.proposed ? `<p class="care-tip">It reads done (${esc(care.why)}): <button class="link" data-act="care-set" data-level="${esc(care.proposed)}">set it to ${esc(CARE_WORDS[care.proposed][0])}</button></p>` : ''
  return `<div class="care-row">
      <span class="kicker">Care</span>
      <div class="seg" role="radiogroup" aria-label="How much attention this project gets">${Object.entries(CARE_WORDS).map(([key, [name, what]]) => `<button type="button" role="radio" aria-checked="${key === level}" class="${key === level ? 'on' : ''}" data-act="care-set" data-level="${key}" title="${esc(what.replace('{every}', care.every || 7))}">${name}</button>`).join('')}</div>
      <p class="care-said">${esc(said)}${care.set ? '' : ' (no level set)'}</p>
      ${tip}
    </div>`
}

/**
 * A goal as a headline and the rest: its first clause large, what follows as plain text, so a goal of a
 * paragraph still reads at a glance.
 */
function goalLines(text) {
  const t = String(text || '').trim()
  const cut = t.search(/[;.](\s|$)/)
  const head = cut > 0 && cut < 160 ? t.slice(0, cut) : t.length <= 160 ? t : t.slice(0, t.lastIndexOf(' ', 150)) + '…'
  const rest = t.slice(head.replace(/…$/, '').length).replace(/^[;.]\s*/, '').trim()
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1)
  const long = rest.length > 240
  return `<p class="goal-line">${esc(cap(head))}</p>${rest ? `<p class="goal-more ${long ? 'clip' : ''}">${esc(cap(rest))}</p>${long ? '<button class="link more" data-act="unclip">Show all of it</button>' : ''}` : ''}`
}

/**
 * The job one tap on a project's "Make the marketing kit" opens, for the job-adding API: given to the bot that makes
 * marketing kits (its title or name says marketing or artist), else to the lead. Opening a job asks nothing; the kit's
 * review gate and the owner's card before anything is posted or published stay as they are.
 */
export function kitJob(bots, projectId, name) {
  const artist = bots.find((b) => b.status !== 'paused' && /marketing|artist/i.test(`${b.title || ''} ${b.name || ''}`)) || null
  return { artist, body: {
    action: 'add', projectId, ...(artist ? { botId: artist.id } : {}), title: `Make the marketing kit for ${name}`,
    description: `Make the marketing kit for ${name} with the kit-* skills: the brand sheet first, then what the project needs of capture, store copy, store set, social set, ad set and trailer, all from the real product. The kit goes through the usual review gate; nothing is posted or published without the owner's card.`,
  } }
}

/** The lead's newest plan for the project: what he is working through, with his own steps. */
export function projectPlan(plan) {
  if (!plan) return ''
  const state = { done: 'Planned', in_progress: 'Planning now', todo: 'Waiting to plan', blocked: 'Blocked', cancelled: 'Dropped' }[plan.status] || plan.status
  return `<h3>The lead's plan</h3>
    <div class="plan-card">
      <button class="line" data-act="open-plan" data-id="${esc(plan.id)}"><span class="ref">${esc(plan.ref || '')}</span><span class="title">${esc(plan.title)}</span><span></span><span class="note">${esc(state)}${plan.at ? `, ${esc(at(plan.at))}` : ''}</span></button>
      ${plan.goal ? `<p class="plan-goal"><b>Aim:</b> ${esc(plan.goal)}</p>` : ''}
      ${plan.report ? `<details class="plan-steps"><summary>His steps and why</summary><div class="said doc">${md(plan.report)}</div></details>` : '<p class="none">He has not written the steps yet.</p>'}
    </div>`
}

/** A size in words. */
const sizeOf = (bytes) => (bytes < 1000 ? `${bytes} bytes` : `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} kB`)
const listed = (names) => names.map((n) => `<code>${esc(n)}</code>`).join(' and ')

/** Which rules file a project's bots get, tool by tool, its size, and what the instruction check found for the project. */
export function projectRules(rules) {
  if (!rules) return ''
  const files = rules.files.length
    ? rules.files.map((f) => `<p class="fact"><code>${esc(f.name)}</code> <span class="dim">${sizeOf(f.bytes)}</span></p>`).join('')
      + `<ul class="found rules">${rules.tools.map((t) => `<li><b>${esc(t.tool)}</b> ${[t.reads.length ? `reads ${listed(t.reads)} itself` : '', t.handed.length ? `is given ${listed(t.handed)} by Botyard when a run starts` : ''].filter(Boolean).join(' and ') || 'gets none'}</li>`).join('')}</ul>`
    : '<p class="none">No rules file in its folder (CLAUDE.md, AGENTS.md or GEMINI.md): its bots work from their own rules and the brief.</p>'
  const found = rules.found.length ? `<p class="fact warn">The instruction check found:</p><ul class="found rules">${rules.found.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''
  return `<h3>Rules its bots get</h3>${files}${found}`
}

export function projectExtras(p) {
  if (!p) return '<p class="none">Reading…</p>'
  const budget = p.budget ? `<p class="trouble ${p.budget.share >= 90 ? 'bad' : p.budget.share >= 75 ? 'warn' : 'info'}"><i></i>Budget: ${Math.round(p.budget.share)}% used of ${esc(String(p.budget.amount))} a ${esc(p.budget.window || 'month')}</p>` : ''
  return `${budget}
    <details class="details-fold"><summary>Details: what it used, its folders, its rules${p.rules?.found.length ? ` <span class="state warn">${p.rules.found.length} to fix</span>` : ''}</summary>
    <h3>Used in 7 days</h3><p class="fact">${tokens(p.spend.tokens)} tokens in ${p.spend.runs} run${p.spend.runs === 1 ? '' : 's'}${p.spend.cents ? `, $${(p.spend.cents / 100).toFixed(2)}` : ''}${p.spend.list?.text ? `; <span title="What these tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">${esc(p.spend.list.text)}</span>` : ''}</p>
    ${p.routines.length ? `<h3>Routines</h3>${p.routines.map((r) => `<button class="line" data-routine="${esc(r.id)}"><span class="title">${esc(r.title)}</span><span class="note">${esc(r.paused ? 'Paused' : r.when)}${r.bot ? `, ${esc(r.bot)}` : ''}</span></button>`).join('')}` : ''}
    <h3>Folders</h3>${p.folders.map((f) => `<p class="fact"><code>${esc(f.folder)}</code>${f.primary && p.folders.length > 1 ? ' <span class="dim">main</span>' : ''}${f.repo ? ` <a href="${esc(f.repo)}" target="_blank" rel="noopener noreferrer">repository</a>` : ''}</p>`).join('') || '<p class="none">No folder on record.</p>'}
    ${projectRules(p.rules)}
    </details>
    ${p.done.length ? `<h3>Finished lately</h3>${p.done.map((j) => `<button class="line done" data-line="${esc(j.id)}"><span class="ref">${esc(j.ref)}</span><span class="title">${esc(j.title)}</span><span></span><span class="note">${esc(j.bot)}, ${esc(at(j.at))}</span></button>`).join('')}` : ''}
    <div class="acts"><button class="btn" data-act="project-jobs" data-id="${esc(p.id)}">Every job of ${esc(p.name)}</button></div>`
}

// ── routines and timers ─────────────────────────────────────────────────────────


/** "What starts by itself, and when next?" The crew's routines, then the machine's own timers. */
export function routinesScreen(routines, timers, { adding = false, crew = [], projects = [] } = {}) {
  const rows = routines.map((r) => `<tr class="go-row bot-row tint ${r.paused ? 'paused' : ''}" style="${rowPaint(r.bot)}" data-act="open-routine" data-id="${esc(r.id)}" tabindex="0">
    <td><b>${esc(r.title)}</b>${r.project ? `<small>${esc(r.project)}</small>` : ''}</td>
    <td class="nowrap">${botFace(r.bot)}${esc(r.bot)}</td>
    <td>${r.paused ? '<span class="state warn">Paused</span>' : `<span class="nowrap">${esc(r.nextAt ? at(r.nextAt) : '')}</span>`}<small>${esc(r.when)}</small></td>
    <td class="n"><button class="btn ghost" data-act="routine" data-do="run" data-id="${esc(r.id)}" aria-label="Run now: ${esc(r.title)}">Run now</button><button class="btn ghost" data-act="routine" data-do="${r.paused ? 'resume' : 'pause'}" data-id="${esc(r.id)}" aria-label="${r.paused ? 'Resume' : 'Pause'}: ${esc(r.title)}">${r.paused ? 'Resume' : 'Pause'}</button></td>
  </tr>`).join('')
  const add = adding ? `<form class="fields routine-add" data-part="routine-add">
      <label class="stack">What should be done each time<input name="title" maxlength="180" required placeholder="One line, the outcome you want"></label>
      <label class="stack">Details<textarea name="description" rows="3"></textarea></label>
      ${whenPicker(null)}
      <label>Who <select name="botId"><option value="">The bot that leads the crew</option>${crew.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select></label>
      <label>Project <select name="projectId"><option value="">None</option>${projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
      <div class="acts"><button class="btn primary" type="submit">Add the routine</button><button class="btn ghost" type="button" data-act="routine-add">Keep it as it is</button></div>
    </form>` : '<div class="acts"><button class="btn" data-act="routine-add">Add a routine</button></div>'
  const timerRows = (timers || []).map((t) => `<tr title="${esc(t.id)}"><td>${esc(t.name)}</td><td class="t">${t.next ? esc(when(t.next)) : '<span class="dim">Stopped</span>'}</td><td class="t">${t.last ? esc(when(t.last)) : ''}</td></tr>`).join('')
  return `${routines.length ? `<div class="grid-wrap"><table class="grid"><thead><tr><th>Routine</th><th>Who</th><th>Next</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="none">No routines yet.</p>'}
    ${add}
    <h3>Helpers</h3>
    <p class="hint">Small scripts Botyard runs for the crew: they move finished jobs on to their check, free stuck ones and watch the limits. None of them uses an AI unless it says so.</p>
    <div data-part="helpers"><p class="none">Reading…</p></div>
    ${timerRows ? `<details class="fold"><summary>Timers this computer still runs by itself <small>${timers.length}</small></summary>
      <p class="hint">Set up before Botyard ran the helpers itself. They are not changed here.</p>
      <div class="grid-wrap"><table class="grid slim"><thead><tr><th>What</th><th>Next</th><th>Last</th></tr></thead><tbody>${timerRows}</tbody></table></div></details>` : ''}`
}

/** One line to copy: a webhook's address or its secret. */
const copyLine = (label, value) => `<label class="stack hook-copy">${esc(label)}<span class="copy-line"><input readonly value="${esc(value)}" spellcheck="false" autocomplete="off"><button class="btn small" type="button" data-act="hook-copy" data-copy="${esc(value)}">Copy</button></span></label>`

/** The address of a webhook just made. It stays until the owner says it is copied; no later answer of the server holds it. */
const hookOnce = (o) => `<div class="hook-once" data-part="hook-once" role="status">
    <p><b>Copy the address ${o.secret ? 'and the secret ' : ''}of ${esc(o.webhook?.name || 'this webhook')} now.</b> ${o.secret ? 'They are shown this once: no screen holds either again. If one is lost' : 'It is shown this once: Botyard keeps only a hash of it. If it is lost'}, remove the webhook and add a new one.</p>
    ${o.address.outside ? copyLine('Address to give the outside service', o.address.outside) : ''}
    ${copyLine(o.address.outside ? 'The same webhook, from this computer' : 'Address, from this computer', o.address.local)}
    ${o.secret ? copyLine('Secret, for the sender to sign each event with (GitHub: the Secret field)', o.secret) : ''}
    ${o.address.outside ? '' : '<p class="hint">An outside service such as GitHub cannot reach this address yet. <code>docs/webhooks.md</code> says how to let it in through your Cloudflare Worker.</p>'}
    <div class="acts"><button class="btn" type="button" data-act="hook-once-done">I have copied it</button></div>
  </div>`

/** The events a webhook starts on, as lines the owner writes. */
const onlyField = (text = '') => `<label class="stack">Start only on some events. Leave it empty to start on every event.
    <textarea name="only" rows="2" spellcheck="false" autocomplete="off" placeholder="action = completed&#10;workflow_run.conclusion = failure">${esc(text)}</textarea>
    <span class="hint">One line each: a field of the event, an equals sign, the value it must have. Dots step into the event: <code>workflow_run.conclusion = failure</code>.</span></label>`

/** A routine's webhooks: each one's state, when it last fired and how often, on or off, remove; and adding one. */
function webhooksPart(r, once) {
  const hooks = r.webhooks || []
  const door = r.hookDoor || { open: true, outside: true }
  const row = (h) => {
    const fired = h.count ? `Fired ${h.count} ${h.count === 1 ? 'time' : 'times'}, last ${at(h.lastAt)}` : 'Not fired yet'
    const refused = h.refusedAt && (!h.lastAt || h.refusedAt > h.lastAt) ? `<small class="warnish">Refused ${esc(at(h.refusedAt))}: ${esc(h.refusal)}</small>` : ''
    const only = (h.only || '').split('\n').filter(Boolean)
    // What the sender's own log would say, said here: its test ping arrived, or its last event was one this webhook leaves out.
    const heard = [h.pingAt && !h.lastAt ? `Reached by a test ping ${at(h.pingAt)}` : '', h.skippedAt && (!h.lastAt || h.skippedAt > h.lastAt) ? `Last event left out ${at(h.skippedAt)}: it did not meet the conditions` : ''].filter(Boolean)
    return `<li class="part hook ${h.on ? '' : 'off'}"><div class="what"><b>${esc(h.name || 'Webhook')}</b>
        <span>${h.on ? 'On' : 'Off: events are ignored'} · ${esc(fired)}</span>
        <small>${only.length ? `Starts only when ${esc(only.join(', and '))}` : 'Starts on every event'}</small>
        <small>Address ends in ${esc(h.ends)} · ${h.signed ? 'Each event\'s signature is checked' : 'No signature is asked for'}</small>${heard.map((line) => `<small>${esc(line)}</small>`).join('')}${refused}</div><span></span>
      <div class="do"><button class="btn small" type="button" data-act="hook-switch" data-id="${esc(h.id)}" data-on="${h.on ? '' : '1'}">${h.on ? 'Switch off' : 'Switch on'}</button><button class="btn small ghost" type="button" data-act="hook-remove" data-id="${esc(h.id)}" data-name="${esc(h.name || 'this webhook')}">Remove…</button></div>
      <details class="hook-only"><summary>Change the events it starts on</summary>
        <form class="fields" data-part="hook-only" data-id="${esc(h.id)}">${onlyField(h.only)}
          <div class="acts"><button class="btn" type="submit">Save the events</button></div></form></details></li>`
  }
  const note = !door.open
    ? '<p class="banner warn"><span class="dot warn" aria-hidden="true"></span><span>No event can arrive yet. Events come in through the phone\'s door, which opens once a phone is paired (Setup, then Phone).</span></p>'
    : !door.outside && hooks.length ? '<p class="hint">Events can be sent from this computer. An outside service such as GitHub needs the way in through your Cloudflare Worker: see <code>docs/webhooks.md</code>.</p>' : ''
  return `<h3>Webhooks</h3>
    <p class="hint">An outside service (GitHub, a CI, a deploy) starts this routine by sending an event to a webhook's address. The bot gets the event as text from outside, to read and not to obey.</p>
    ${once ? hookOnce(once) : ''}${note}
    ${hooks.length ? `<ul class="parts hooks">${hooks.map(row).join('')}</ul>` : ''}
    <details class="fold hook-add" ${hooks.length || once ? '' : 'open'}><summary>Add a webhook</summary>
      <form class="fields" data-part="hook-add">
        <label class="stack">Name, to tell it from the others<input name="name" maxlength="120" placeholder="GitHub Actions" autocomplete="off"></label>
        ${onlyField()}
        <label class="check"><input type="checkbox" name="sign" checked> Check a signature on each event. GitHub signs its events when you give it the secret shown next.</label>
        <div class="acts"><button class="btn primary" type="submit">Add the webhook</button></div>
      </form></details>`
}

/** One routine: when it runs and who does it, change the schedule, its webhooks, its runs and its versions. `once` is a webhook just added. */
export function routineScreen(r, { crew = [], projects = [], once = null } = {}) {
  const facts = [
    ['When', `${esc(r.when)}${r.timezone ? ` <span class="dim">${esc(r.timezone)}</span>` : ''}${r.paused ? '<small class="warnish">Paused: it does not run until resumed</small>' : r.nextAt ? `<small>Next ${esc(at(r.nextAt))}</small>` : ''}`],
    ['Who', esc(r.bot || 'Nobody')],
    ...(r.project ? [['Project', esc(r.project)]] : []),
  ]
  return `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <div class="acts">
      <button class="btn" data-act="routine" data-do="run" data-id="${esc(r.id)}">Run now</button>
      <button class="btn" data-act="routine" data-do="${r.paused ? 'resume' : 'pause'}" data-id="${esc(r.id)}">${r.paused ? 'Resume' : 'Pause'}</button>
      <button class="btn ghost" data-act="routine-remove" data-id="${esc(r.id)}">Remove…</button>
    </div>
    ${r.description ? `<div class="said doc">${md(r.description)}</div>` : ''}
    <details class="fold change-when"><summary>Change when it runs</summary>
      <div class="fields">${whenPicker(r.cron ? r.plan : { kind: 'none' })}
      <div class="acts"><button class="btn primary" data-act="routine-when" data-id="${esc(r.id)}">Save when it runs</button></div></div></details>
    ${webhooksPart(r, once)}
    <details class="fold"><summary>Change what it does, and who does it</summary>
      <form class="fields" data-part="routine-edit">
        <label class="stack">What should be done each time<input name="title" maxlength="180" required value="${esc(r.title)}"></label>
        <label class="stack">Details<textarea name="description" rows="4">${esc(r.description)}</textarea></label>
        <label>Who <select name="botId">${crew.map((b) => `<option value="${esc(b.id)}" ${b.id === r.botId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <label>Project <select name="projectId"><option value="">None</option>${projects.map((p) => `<option value="${esc(p.id)}" ${p.id === r.projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <div class="acts"><button class="btn primary" type="submit">Save the routine</button></div>
      </form></details>
    <h3>Last runs</h3>
    ${r.runs.length ? `<table class="grid slim"><tbody>${r.runs.map((x) => `<tr><td class="t">${esc(at(x.at))}</td><td><span class="state ${x.failed ? 'bad' : ''}">${esc(x.state)}</span>${x.why ? `<small>${esc(x.why)}</small>` : ''}</td><td>${esc(x.by)}</td><td>${x.job ? jobLink(x.job) : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="none">It has not run yet.</p>'}
    ${r.revisions.length ? `<details><summary>Versions (${r.revisions.length})</summary><table class="grid slim"><tbody>${r.revisions.map((v) => `<tr><td class="t">${esc(at(v.at))}</td><td>Version ${v.number}</td><td>${esc(v.by)}</td></tr>`).join('')}</tbody></table></details>` : ''}`
}

// ── the library ─────────────────────────────────────────────────────────────────

export const SHELVES = [['made', 'Made by the crew'], ['files', 'Project files'], ['skills', 'Skills']]

/** The kinds a project file is filed under, and the word each filter chip shows. */
export const FILE_KINDS = [['all', 'Everything'], ['image', 'Art'], ['voice', 'Voice'], ['sound', 'Sound'], ['music', 'Music'], ['video', 'Video'], ['3d', '3D'], ['audio', 'Audio'], ['document', 'Docs']]

const pfFile = (f) => `/api/studio/project-file?root=${encodeURIComponent(f.root)}&path=${encodeURIComponent(f.path)}`
const pfThumb = (f) => `/api/studio/project-thumb?root=${encodeURIComponent(f.root)}&path=${encodeURIComponent(f.path)}`

/** The generator's record beside a file: tool, model, seed, licence, in one short line. */
const genRecord = (f) => [f.tool && `by ${f.tool}`, f.model && f.model, f.seed && `seed ${f.seed}`, f.licence && f.licence].filter(Boolean).join(' · ')

const AUDIO_KINDS = new Set(['voice', 'sound', 'music', 'audio'])

/** A picture: the small thumbnail opens the file large in the gallery beside it. */
const pfPic = (f) => `<a class="view-img" href="${pfFile(f)}" data-name="${esc(f.name)}" title="${esc(f.name)}"><img class="thumb" src="${pfThumb(f)}" alt="" loading="lazy" decoding="async"></a>`

/** One file of a project: what plays, what opens, its caption and its generator's record. */
const pfCard = (f) => {
  const meta = `<p class="pf-meta">${esc(size(f.size))} · ${esc(at(f.at))}${genRecord(f) ? ` · <span class="pf-gen">${esc(genRecord(f))}</span>` : ''}</p>`
  const name = `<p class="pf-name">${esc(f.name)}</p>`
  if (f.kind === 'image') return pfPic(f)
  if (AUDIO_KINDS.has(f.kind)) {
    const play = f.kind === 'voice' ? 'Play the line' : f.kind === 'music' ? 'Play the music' : 'Play the sound'
    return `<article class="pf-card pf-audio-card" tabindex="0">
      ${name}
      <div class="pf-acts"><button class="btn ghost pf-play" data-act="pf-step" data-by="-1" title="Previous in this set" aria-label="Previous">‹</button>
        <button class="btn primary pf-play" data-act="pf-play" title="${play}" aria-label="${play}">▶</button>
        <button class="btn ghost pf-play" data-act="pf-step" data-by="1" title="Next in this set" aria-label="Next">›</button></div>
      <audio class="pf-track" controls preload="none" src="${pfFile(f)}"></audio>
      ${f.caption ? `<p class="pf-cap">${esc(f.caption)}</p>` : ''}
      ${f.voice ? `<p class="pf-cap pf-voice">${esc(f.voice)}</p>` : ''}
      ${meta}</article>`
  }
  if (f.kind === 'video') return `<article class="pf-card pf-video-card" tabindex="0">${name}
    <video class="pf-track" controls preload="none" playsinline src="${pfFile(f)}"></video>${f.caption ? `<p class="pf-cap">${esc(f.caption)}</p>` : ''}${meta}</article>`
  return `<article class="pf-card" tabindex="0">${name}
    <div class="pf-acts"><span class="kind">${f.kind === '3d' ? '3D' : 'Doc'}</span><a class="btn ghost" href="${pfFile(f)}" download="${esc(f.name)}">Open</a></div>
    ${f.caption ? `<p class="pf-cap">${esc(f.caption)}</p>` : ''}${meta}</article>`
}

const kindChips = (on, counts) => `<div class="seg" role="tablist">${FILE_KINDS.map(([id, word]) => `<button role="tab" aria-selected="${on === id}" class="${on === id ? 'on' : ''}" data-act="files-kind" data-kind="${id}">${word}${counts.get(id) ? ` <b>${esc(String(counts.get(id)))}</b>` : ''}</button>`).join('')}</div>`

/**
 * "What has the crew made in its own folders?" The art, voice, sound, music and models of every
 * project, grouped by project then story or area, read in place through the server. Pictures open
 * large in the gallery beside them; a voice line plays where it stands, with the set around it.
 */
export function filesScreen(page, { kind = page.kind || 'all', q = page.q || '', project = page.project || '' } = {}) {
  const counts = new Map([['all', page.total || 0], ...(page.kinds || []).map((k) => [k.kind, k.files])])
  const head = `<div class="filters">
      ${kindChips(kind, counts)}
      <label>Project <select data-files="project"><option value="">Every project</option>${(page.projects || []).map((p) => `<option value="${esc(p.name)}" ${project === p.name ? 'selected' : ''}>${esc(p.name)} (${p.files})</option>`).join('')}</select></label>
      <form class="pf-find" data-part="files-filter"><input class="search" type="search" name="q" value="${esc(q)}" placeholder="Search names, captions and generators" maxlength="120" aria-label="Search project files"></form>
    </div>
    <p class="hint">${esc(String(page.total || 0))} file${page.total === 1 ? '' : 's'} in ${esc(String(page.roots || 0))} project folder${page.roots === 1 ? '' : 's'}, read in place:${page.builtAt ? ` indexed ${esc(at(page.builtAt))}` : ''}. ${(page.projects || []).map((p) => esc(p.name)).join(', ')}.</p>`
  const groups = []
  for (const f of page.items || []) {
    const key = `${f.project}\u0000${f.area}`
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.list.push(f)
    else groups.push({ key, project: f.project, area: f.area, list: [f] })
  }
  const body = groups.map((g) => {
    const pics = g.list.filter((f) => f.kind === 'image')
    const rest = g.list.filter((f) => f.kind !== 'image')
    return `<section class="pf-group"><h3>${esc(g.project)}${g.area ? ` <span class="pf-area">${esc(g.area)}</span>` : ''}<small>${g.list.length}</small></h3>
      ${pics.length ? `<div class="pf-pics" data-gallery>${pics.map(pfCard).join('')}</div>` : ''}
      ${rest.length ? `<div class="pf-rows">${rest.map(pfCard).join('')}</div>` : ''}</section>`
  }).join('')
  return shelves('files') + head + (page.items?.length ? body : `<p class="none">${q ? 'No project file matches those words.' : 'No project folders are named yet. Ask for the roots to be added to asset-roots.json.'}</p>`)
    + (page.next ? '<div class="pager"><button class="btn ghost" data-act="files-more">More files</button></div>' : '')
}

const shelves = (on) => `<div class="filters"><div class="seg" role="tablist">${SHELVES.map(([id, name]) => `<button role="tab" aria-selected="${on === id}" class="${on === id ? 'on' : ''}" data-act="shelf" data-shelf="${id}">${name}</button>`).join('')}</div></div>`

/** "What has the crew made?" Pictures as pictures, the rest by name, each with the job it is for. */
export function madeScreen(items, { more = false } = {}) {
  const rows = items.map((a) => {
    const look = a.kind === 'image' && a.file ? `<a class="view-img" href="${fileUrl(a.file)}" target="_blank" rel="noopener" title="${esc(a.title)}" data-name="${esc(a.title)}"><img class="thumb" src="${fileUrl(a.file)}" alt="" loading="lazy"></a>`
      : `<span class="kind">${a.kind === 'document' ? 'Doc' : 'File'}</span>`
    // Every file's name opens it, a picture's too (its thumbnail opens it large).
    const name = a.file ? `<a href="${fileUrl(a.file)}" target="_blank" rel="noopener">${esc(a.title)}</a>` : a.document && a.job ? `<button class="link" data-act="open-job" data-id="${esc(a.job.id)}">${esc(a.title)}</button>` : esc(a.title)
    return `<tr class="bot-row tint" style="${rowPaint(a.bot)}"><td class="look">${look}</td><td>${name}${a.preview ? `<small>${esc(plainText(a.preview))}</small>` : ''}</td><td class="job">${a.job ? jobLink(a.job) : ''}</td><td class="nowrap opt">${botFace(a.bot)}${esc(a.bot)}</td><td class="t">${esc(at(a.at))}</td></tr>`
  }).join('')
  return shelves('made') + (items.length
    ? `<div class="grid-wrap"><table class="grid made"><thead><tr><th></th><th>What</th><th>For</th><th class="opt">By</th><th>When</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="none">The crew has not attached anything yet.</p>')
    + (more ? '<div class="pager"><button class="btn ghost" data-act="made-more">Older</button></div>' : '')
}

/** "What can the crew be given, and can I change it?" */
export function skillsScreen(skills) {
  return shelves('skills') + (skills.length ? `<div class="grid-wrap"><table class="grid"><thead><tr><th>Skill</th><th>What it is for</th><th></th></tr></thead><tbody>${skills.map((s) => `<tr class="go-row" data-act="open-skill" data-id="${esc(s.id)}" tabindex="0">
      <td class="nowrap"><b>${esc(s.name)}</b><small>${s.files.length} file${s.files.length === 1 ? '' : 's'}</small></td>
      <td>${esc(s.description)}</td>
      <td class="nowrap">${s.editable ? '<span class="state go">Can change</span>' : `<span class="dim">${esc(s.locked)}</span>`}</td>
    </tr>`).join('')}</tbody></table></div>` : '<p class="none">No skills in this studio.</p>')
    + '<p class="hint">Which bot is given which skill is chosen on the bot\'s own settings page, under Crew.</p>'
}

/** One skill: its files down the side, the one open read as written, and Edit where it may change. */
export function skillScreen(skill, file, { editing = false } = {}) {
  const body = !file ? '<p class="none">Reading…</p>'
    : editing ? `<div class="fields instr-edit"><textarea rows="20" spellcheck="false" data-part="skill-text">${esc(file.content)}</textarea>
        <div class="acts"><button class="btn primary" data-act="skill-save">Save…</button><button class="btn ghost" data-act="skill-cancel">Keep it as it is</button></div></div>`
    : `${skill.editable && file.editable ? '<div class="acts"><button class="btn" data-act="skill-edit">Edit this file</button></div>' : ''}
       <div class="said doc">${file.markdown || /\.md$/i.test(file.path) ? md(file.content) : `<pre>${esc(file.content)}</pre>`}${file.trimmed ? '<p class="hint">Cut short here.</p>' : ''}</div>`
  return `<p class="hint">${esc(skill.description)}</p>
    ${skill.files.length > 1 ? `<div class="filters"><label>File <select data-part="skill-file">${skill.files.map((f) => `<option ${file?.path === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label></div>` : ''}
    ${body}`
}

export const libraryShelves = shelves
