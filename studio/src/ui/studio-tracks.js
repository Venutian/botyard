/**
 * Tracks on the page (docs/tracks.md): the requests on a track with what they cost, each saved track as a card
 * (its steps as a flow, where a fail goes in words), and one trip step by step, where the owner answers a gate,
 * sends work back with a note, or runs a step again. Pure HTML of what the server sent, plus the few methods the
 * Studio class mixes in to fetch and act. A track is read-only here: tracks are edited through the API for now.
 */
import { esc, when } from './studio-crew.js'
import { mountTrace, took } from './trace-view.js'

const KIND = { bot: 'Bot', script: 'Script', gate: 'You', track: 'Track' }
/** A step's state in a trip: its word, its chip's kind. */
const STEP_STATE = { passed: ['Passed', 'go'], failed: ['Failed', 'bad'], working: ['Working', 'go'], waiting: ['Next', ''], 'not-started': ['Not yet', ''] }
const TRIP_CLASS = { running: 'go', paused: 'warn', 'not-in-main': 'warn', done: 'go', stuck: 'bad', stopped: '' }
const at = (iso) => (iso ? when(Date.parse(iso) || 0) : '')
const cap = (word) => String(word || '').replace(/^./, (c) => c.toUpperCase())
const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Who does a step, in a word: the seat a bot fills ("$builder" is the builder), a script, another track, or the owner. */
const whoOf = (s) => (s.kind === 'bot' && s.bot ? cap(String(s.bot).replace(/^\$/, '')) : KIND[s.kind] || cap(s.kind))

/**
 * The steps a request takes when every step passes, in order (the main line), and the steps reached only when one
 * fails or asks (the side steps).
 */
export function mainLine(steps = [], lines = []) {
  if (!lines.length) return { main: [...steps], side: [] }
  const byId = new Map(steps.map((s) => [s.id, s]))
  const on = new Set()
  const main = []
  for (let s = steps[0]; s && !on.has(s.id);) {
    on.add(s.id)
    main.push(s)
    const next = lines.find((l) => l.from === s.id && (l.on === 'pass' || l.on === 'always') && byId.has(l.to))
    s = next ? byId.get(next.to) : null
  }
  return { main, side: steps.filter((s) => !on.has(s.id)) }
}

/**
 * Every way off the main line, in words: where a failed step goes, how many rounds it gets and who rules after them,
 * and how a side step is reached and left. Steps that go the same way share one line.
 */
export function routeWords(steps = [], lines = []) {
  const { main } = mainLine(steps, lines)
  const order = new Map(steps.map((s, i) => [s.id, i]))
  const step = (id) => steps.find((s) => s.id === id)
  const title = (id) => step(id)?.title || id
  const straight = (l) => (l.on === 'pass' || l.on === 'always') && main.some((s, i) => s.id === l.from && main[i + 1]?.id === l.to)
  const groups = new Map()
  for (const l of lines) {
    if (straight(l) || !order.has(l.from) || !order.has(l.to)) continue
    const again = l.from === l.to
    const key = [l.on, again ? '' : l.to, l.rounds || 0, l.then || '', again, l.on === 'fail' ? '' : l.from].join('|')
    groups.set(key, { ...l, again, from: [...(groups.get(key)?.from || []), l.from] })
  }
  const all = (ids) => { const names = ids.map((id) => `<b>${esc(title(id))}</b>`); return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0] }
  return [...groups.values()].map((g) => {
    const first = step(g.from[0])
    const says = g.on === 'fail' ? `${all(g.from)} fails` : g.on === 'ask' ? `${all(g.from)} asks you` : first?.kind === 'gate' ? `You approve at ${all(g.from)}` : g.on === 'always' ? `After ${all(g.from)}` : `${all(g.from)} passes`
    // "Back to" is a step of the main line that already ran; a side step is named alone, a later step is "on to".
    const onMain = main.some((s) => s.id === g.to)
    const to = g.again ? 'Runs again' : `${!onMain ? '' : order.get(g.to) < order.get(g.from[0]) ? 'Back to ' : 'On to '}<b>${esc(title(g.to))}</b>`
    const rounds = g.rounds ? `, up to ${some(g.rounds, 'round')}${g.then ? `, then <b>${esc(title(g.then))}</b>` : ''}` : ''
    return { on: g.on, when: says, goes: `${to}${rounds}` }
  })
}

/** When a step runs only sometimes: for public work, or for one setting of the track. */
function onlyWords(s) {
  const [name, value] = String(s.onlyIf || '').split('=')
  return [s.onlyFor === 'public' ? 'Public work only' : '', name ? `Only if <code>${esc(name)}</code>${value ? ` is <code>${esc(value)}</code>` : ' is set'}` : ''].filter(Boolean).join('. ')
}

const flowStep = (s) => `<li class="flow-step k-${esc(s.kind)}" data-step="${esc(s.id)}"><span class="flow-box"><span class="who">${esc(whoOf(s))}${s.ruling ? ', ruling' : ''}</span><b>${esc(s.title || s.id)}</b>${onlyWords(s) ? `<small>${onlyWords(s)}</small>` : ''}</span></li>`

/**
 * A track as a flow: one small box a step, left to right along the main line with an arrow between, wrapping to more
 * rows in a narrow column; under it the side steps, reached only on a fail or an ask. The owner's own steps wear
 * the owner's yellow.
 */
export function trackFlow(steps = [], lines = [], { title = 'Track' } = {}) {
  const { main, side } = mainLine(steps, lines)
  if (!main.length) return '<p class="none">This track has no steps.</p>'
  return `<ol class="flow" aria-label="${esc(title)}: ${main.map((s) => esc(s.title || s.id)).join(', then ')}">${main.map(flowStep).join('')}</ol>
    ${side.length ? `<div class="flow-side"><span class="flow-label" id="side-${esc(steps[0].id)}">Only on a fail or an ask</span><ul class="flow off" aria-label="Side steps: ${side.map((s) => esc(s.title || s.id)).join(', ')}">${side.map(flowStep).join('')}</ul></div>` : ''}`
}

/** One saved track as a card: its name, what it delivers, its steps as a flow, and every way off the main line in words. */
function trackCard(t) {
  const routes = routeWords(t.steps, t.lines)
  const fails = routes.filter((r) => r.on === 'fail').length
  return `<article class="card track-card" data-track="${esc(t.key)}">
    <header class="track-head">
      <h4>${esc(t.title)}</h4>
      <span class="chip plain">${t.delivers === 'nothing' ? 'Delivers no change' : 'Finished when in main'}</span>
      <span class="track-id"><code>${esc(t.key)}</code><span>Version ${esc(t.version)}</span>${t.builtIn ? '<span>Built in</span>' : ''}</span>
    </header>
    ${t.description ? `<p class="sub">${esc(t.description)}</p>` : ''}
    ${trackFlow(t.steps, t.lines, { title: t.title })}
    ${routes.length ? `<details class="track-routes"${routes.length <= 3 ? ' open' : ''}><summary>${fails ? `Where a fail goes${routes.length > fails ? ', and the side steps' : ''}` : 'The side steps'} <span class="dim">${some(routes.length, 'route')}</span></summary>
      <dl class="facts">${routes.map((r) => `<dt>${r.when}</dt><dd>${r.goes}</dd>`).join('')}</dl></details>` : ''}
  </article>`
}

/** One request's row: what, its track, where it stands, what it cost. */
function requestRowHtml(r, titles) {
  const stands = r.waitsForOwner ? '<span class="state yours">Waits for you</span>' : `<span class="state ${TRIP_CLASS[r.tripStatus] || ''}">${esc(r.state)}</span>`
  // The chip says it waits for the owner: the step's name does not say it a second time.
  const where = r.at && r.status === 'working' ? String(r.at).replace(/ \(waits for you\)$/, '') : ''
  // Why it is stuck, and why it was stopped (a reject at the gate, a ruling, the spin breaker): the engine keeps
  // both, and a row that only said "Stopped" sent the owner into the trip to find out.
  const why = r.reason && ['stuck', 'stopped'].includes(r.tripStatus) ? r.reason : r.refused && r.status === 'working' ? r.refused : ''
  return `<tr class="go-row" data-act="open-trip" data-id="${esc(r.tripId)}" tabindex="0">
    <td class="ref">${esc(r.job)}</td>
    <td class="job">${esc(r.title)}<small>${esc(titles.get(r.track) || r.track)}</small></td>
    <td>${stands}${where ? `<small>${esc(where)}</small>` : ''}${why ? `<small class="${r.tripStatus === 'stuck' ? 'bad' : ''}">${esc(why)}</small>` : ''}</td>
    <td class="n">${esc(r.cost)}</td>
  </tr>`
}

/** The Tracks screen: the requests first (what waits for you, then what is moving), then each saved track as a card. */
export function tracksScreen({ tracks = [], requests = [] } = {}) {
  const waiting = requests.filter((r) => r.waitsForOwner).length
  const titles = new Map(tracks.map((t) => [t.key, t.title]))
  const rows = [...requests].sort((a, b) => Number(Boolean(b.waitsForOwner)) - Number(Boolean(a.waitsForOwner)))
  const list = requests.length
    ? `<div class="grid-wrap"><table class="grid requests"><thead><tr><th>Job</th><th>What</th><th>Where it stands</th><th class="n" title="What the tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">At list price</th></tr></thead><tbody>${rows.map((r) => requestRowHtml(r, titles)).join('')}</tbody></table></div>`
    : '<p class="none">No request is on a track yet. One shows here as soon as it is started.</p>'
  return `<h3>Requests${requests.length ? ` <small>${requests.length} on a track${waiting ? `, ${waiting} wait${waiting === 1 ? 's' : ''} for you` : ''}</small>` : ''}</h3>${list}
    <h3>Tracks${tracks.length ? ` <small>${tracks.length} saved</small>` : ''}</h3>
    ${tracks.length ? `<p class="hint">Read-only for now. A track is saved through the engine's API.</p><div class="track-list">${tracks.map(trackCard).join('')}</div>` : '<p class="none">No tracks are saved. A track is saved through the engine\'s API.</p>'}`
}

const HIDDEN_LEAVES = ['workdir', 'branch', 'verdict']
/** What a step left and counted: a commit by its short id, a short value in full, a long one folded. */
function leftHtml(s) {
  const names = (s.leftNames || []).filter((k) => !HIDDEN_LEAVES.includes(k))
  const numbers = Object.entries(s.numbers || {})
  if (!names.length && !numbers.length) return ''
  const one = (k) => {
    const value = String(s.left?.[k] ?? '')
    if (k === 'commit') return `<code>${esc(value.slice(0, 10))}</code>`
    return value.length <= 240 ? esc(value) : `<details class="tl-fold"><summary>${esc(value.slice(0, 120))}…</summary><pre>${esc(value)}</pre></details>`
  }
  return `<dl class="facts tl-left">${names.map((k) => `<dt><code>${esc(k)}</code></dt><dd>${one(k)}</dd>`).join('')}${numbers.map(([k, v]) => `<dt><code>${esc(k)}</code></dt><dd>${esc(v)}</dd>`).join('')}</dl>`
}

/** Text a step said, folded: open when it is short enough to read at a glance. */
const fold = (title, text, { open = false, printed = false } = {}) => `<details class="tl-fold${printed ? ' printed' : ''}"${open && String(text).length <= 1200 ? ' open' : ''}><summary>${title}</summary><pre>${esc(text)}</pre></details>`

/** One step of a trip on the timeline: how it stands, who did it, when, how long, what it cost and what it said. */
function stepHtml(s) {
  const waits = s.state === 'working' && s.kind === 'gate'
  const [word, chip] = waits ? ['Waits for you', 'yours'] : STEP_STATE[s.state] || [s.state, '']
  const mark = waits ? 'yours' : s.state === 'not-started' ? 'todo' : s.state
  const ms = s.startedAt && s.finishedAt ? Date.parse(s.finishedAt) - Date.parse(s.startedAt) : NaN
  const meta = [
    `<span>${esc(whoOf(s))}${s.ruling ? ', ruling' : ''}</span>`,
    s.job ? `<button class="link" data-act="open-job" data-id="${esc(s.jobId)}"><b>${esc(s.job)}</b></button>` : '',
    s.state === 'not-started' ? '' : s.finishedAt ? `<span>Ended ${esc(at(s.finishedAt))}</span>` : s.startedAt ? `<span>Started ${esc(at(s.startedAt))}</span>` : '',
    ms >= 0 && s.state !== 'not-started' ? `<span>Took ${esc(took(ms))}</span>` : '',
    s.tries > 1 ? `<span>round ${s.tries}</span>` : '',
  ].join('')
  const said = s.state === 'not-started' ? '' : [
    s.findings && s.state === 'failed' ? fold('Findings', s.findings, { open: true }) : '',
    s.handedFindings ? fold('Handed the last check\'s findings', s.handedFindings) : '',
    s.note ? `<p class="owner-note"><b>Your note:</b> ${esc(s.note)}</p>` : '',
    s.summary && s.kind === 'script' ? fold('What it printed', s.summary, { printed: true }) : '',
    leftHtml(s),
  ].join('')
  return `<li class="tl-step ${esc(mark)}${s.current ? ' now' : ''}" data-step="${esc(s.id)}">
    <div class="tl-head"><b>${esc(s.title)}</b><span class="state ${chip}">${esc(word)}</span>${s.cost && s.cost !== '$0' ? `<span class="tl-cost" title="At list price; not money spent">${esc(s.cost)}</span>` : ''}</div>
    <div class="meta">${meta}</div>
    ${said}
  </li>`
}

/** The gate's three answers: approve, send back to a step with a note, or add context and run the step before again. */
function gateHtml(gate, workJob = '') {
  if (!gate) return ''
  const before = gate.backTo.at(-1)
  return `<section class="gate-card" data-part="gate" aria-labelledby="gate-title">
    <div class="gate-head"><span class="state yours">Waits for you</span><h3 id="gate-title">${esc(gate.title)}</h3></div>
    ${gate.ask?.prompt ? `<p class="gate-ask">${esc(gate.ask.prompt)}</p>` : ''}
    <div class="acts">
      <button class="btn primary" data-act="trip-gate" data-do="approve">${esc(gate.ask?.accept || 'Approve')}</button>
      ${gate.tripId ? `<button class="btn" data-act="open-review" data-id="${esc(gate.tripId)}" title="The diff, the test results and the brief, with comments on lines">Look at the change</button>` : ''}
      ${workJob ? `<button class="btn" data-act="review" data-job="${esc(workJob)}" title="Mark exact places in the work; your marks go back as the note">Mark exact places…</button>` : ''}
    </div>
    ${gate.backTo.length ? `<form class="fields gate-back" data-part="gate-note">
      <label class="stack">Note for the work <textarea name="note" rows="3" maxlength="4000" placeholder="What to change, or what the step should know"></textarea></label>
      <div class="acts">
        <label class="pick">Send back to <select name="to">${gate.backTo.map((s) => `<option value="${esc(s.id)}" ${s.id === before?.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label>
        <button class="btn" type="button" data-act="trip-gate" data-do="back">Send back</button>
        ${before ? `<button class="btn" type="button" data-act="trip-gate" data-do="context">Add this and run “${esc(before.title)}” again</button>` : ''}
      </div>
    </form>` : ''}
  </section>`
}

/** A trip: what it is and where it stands, the owner's step when it waits for them, every step on a timeline, then the ways to change its course. */
export function tripScreen(t) {
  const r = t.request
  const { side } = mainLine(t.steps, t.lines || [])
  const now = t.steps.find((s) => s.current)
  // The marks are made on the work itself: the newest job of a step before the gate, or the request's own job.
  const workJob = t.gate ? [...t.steps.slice(0, t.steps.findIndex((s) => s.id === t.gate.step))].reverse().find((s) => s.jobId)?.jobId || r.jobId || '' : ''
  const hasWork = Boolean(t.commit || t.steps.some((s) => (s.leftNames || []).includes('commit')))
  const over = ['done', 'stopped', 'not-in-main'].includes(t.status)
  const state = t.gate ? '<span class="state yours">Waits for you</span>' : `<span class="state ${TRIP_CLASS[t.status] || ''}">${esc(t.state)}</span>`
  const facts = [
    // Where it is, unless the owner's own card just under says so already.
    ['State', `${state}${now && !t.gate && !over ? `<small>At ${esc(now.title)}</small>` : ''}${t.reason && t.status !== 'stuck' ? `<small>${esc(t.reason)}</small>` : ''}`],
    ['Job', r.jobId ? `<button class="link" data-act="open-job" data-id="${esc(r.jobId)}"><b>${esc(r.job)}</b></button>` : `<b>${esc(r.job)}</b>`],
    ['Track', `${esc(t.track.title || t.track.key)} <code class="track-id">${esc(t.track.key)} v${esc(t.track.version)}</code>`],
    ['At list price', `<span title="Every step, round and rerun of this request. What the tokens would cost at the vendors&#39; list prices. The crew runs on subscriptions and free models: this is not money spent.">${esc(r.cost)} for the request</span>`],
    ...(t.commit ? [['Commit', `<code>${esc(String(t.commit).slice(0, 10))}</code> ${t.status === 'done' ? 'in' : 'for'} ${esc(t.track.main)}`]] : []),
  ]
  const says = `${t.reason && t.status === 'stuck' ? `<div class="banner bad"><p>${esc(t.reason)}</p></div>` : ''}
    ${t.refusal && t.refusal.reason !== t.reason ? `<div class="banner bad"><p>${esc(t.refusal.reason)}</p></div>` : ''}
    ${(t.waivers || []).map((w) => `<div class="banner warn"><p>Landed on a waiver${w.by ? ` by ${esc(w.by)}` : ''}: ${esc(w.reason)}</p></div>`).join('')}
    ${t.status === 'not-in-main' ? `<div class="banner warn"><p>The steps are done. It is finished when commit <code>${esc(String(t.commit).slice(0, 10))}</code> is in ${esc(t.track.main)}; the engine looks again every minute.</p></div>` : ''}`
  // A side step that was never needed is not a step to come: it is named in one line under the timeline.
  const idle = side.filter((s) => s.state === 'not-started')
  const shown = t.steps.filter((s) => !idle.includes(s))
  const course = `<form class="fields trip-controls" data-part="trip-rerun">
    ${t.can.pause || t.can.resume || t.can.stop ? `<div class="acts">
      ${t.can.pause ? '<button class="btn" type="button" data-act="trip" data-do="pause">Pause</button>' : ''}
      ${t.can.resume ? '<button class="btn primary" type="button" data-act="trip" data-do="resume">Resume</button>' : ''}
      ${t.can.stop ? '<button class="btn ghost danger" type="button" data-act="trip" data-do="stop">Stop</button>' : ''}
    </div>` : ''}
    <details class="trip-again"><summary>Run it again from a step</summary>
      <div class="fields">
        <label class="stack">Run again from <select name="step">${t.steps.map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join('')}</select></label>
        <label class="stack">Context for that step (optional) <textarea name="note" rows="2" maxlength="4000"></textarea></label>
        <p class="hint">What the steps before it left is kept, so they are not paid for again.</p>
        <div class="acts"><button class="btn" type="button" data-act="trip" data-do="rerun">Run again from there</button></div>
      </div>
    </details>
  </form>`
  return `<dl class="facts trip-facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    ${says}
    ${gateHtml(t.gate && hasWork ? { ...t.gate, tripId: t.id } : t.gate, workJob)}
    ${hasWork && !t.gate ? `<div class="acts"><button class="btn" data-act="open-review" data-id="${esc(t.id)}">Look at the change</button></div>` : ''}
    <h3>Steps</h3>
    <ol class="timeline">${shown.map(stepHtml).join('')}</ol>
    ${idle.length ? `<p class="hint">Not needed${over ? '' : ' so far'}: ${idle.map((s) => esc(s.title)).join(', ')}.</p>` : ''}
    <h3>Change its course</h3>${course}
    <h3>Each try and its runs</h3><section class="trace-spot" data-part="trip-trace"></section>`
}

const unread = (what, err) => `<p class="none err">${what} could not be read${err?.message ? `: ${esc(err.message)}` : '.'}</p><div class="acts"><button class="btn" data-act="retry">Try again</button></div>`

/** The Studio class's own methods for these screens. */
export function trackMethods({ call }) {
  return {
    async openTracks() {
      if (this.screen !== 'tracks') this._openSheet('tracks', 'Tracks', 'The way each request moves: who builds, what checks, where a fail goes, when it is finished', { wide: true })
      this._reopen = () => this.openTracks()
      const seq = ++this._sheetSeq
      let failed = null
      const data = await call('/api/studio/tracks').catch((err) => { failed = err; return null })
      const col = this._colOf('tracks')
      if (!col || seq !== col.seq) return
      col.el.querySelector('.sheet-body').innerHTML = data ? tracksScreen(data) : unread('The tracks', failed)
    },

    async openTrip(id) {
      this._openSheet('trip', 'Trip', 'One request on its track, step by step', { wide: true })
      this._reopen = () => this.openTrip(id)
      this._trip = { id }
      const seq = ++this._sheetSeq
      let failed = null
      const trip = await call(`/api/studio/trip?id=${encodeURIComponent(id)}`).catch((err) => { failed = err; return null })
      const col = this._colOf('trip')
      if (!col || seq !== col.seq) return
      if (!trip) { col.el.querySelector('.sheet-body').innerHTML = unread('This trip', failed); return }
      this._trip = trip
      col.el.querySelector('.col-head strong').textContent = trip.request.title
      this._drawTrip(col, trip)
    },

    /** The trip on its sheet, with its trace under it: each try of each step and the runs under it (trace-view.js). */
    _drawTrip(col, trip) {
      const body = col.el.querySelector('.sheet-body')
      body.innerHTML = tripScreen(trip)
      mountTrace(body.querySelector('[data-part="trip-trace"]'), { trip: trip.id }, { call, head: false })
    },

    async _tripAct(action, form) {
      const id = this._trip?.id
      if (!id) return
      const data = form ? Object.fromEntries(new FormData(form)) : {}
      if ((action === 'back' || action === 'context') && !String(data.note || '').trim()) {
        this.actions.toast('Write a note first: it goes with the work', 'err')
        form?.querySelector('textarea')?.focus()
        return
      }
      try {
        const trip = await call('/api/studio/trip', { id, action, step: data.step || '', to: data.to || '', note: data.note || '' })
        this._trip = trip
        const col = this._colOf('trip')
        if (col) this._drawTrip(col, trip)
        // The next step starts on the engine's next turn: look once more, so the view shows the move.
        clearTimeout(this._tripLook)
        this._tripLook = setTimeout(() => { if (this._trip?.id === id && this._colOf('trip')) this.openTrip(id) }, 6000)
        this.actions.toast({ approve: 'Approved: the trip goes on', back: 'Sent back with your note', context: 'Running it again with your note', rerun: 'Running again from that step', pause: 'Paused', resume: 'Going on', stop: 'Stopped' }[action] || 'Done')
      } catch (err) {
        this.actions.toast(err.message, 'err')
      }
    },

    /** @returns {boolean} whether the click was one of these screens' own */
    _tracksAct(el) {
      const { act } = el.dataset
      if (act === 'open-trip') { if (el.dataset.id) this._go(() => this.openTrip(el.dataset.id)); return true }
      if (act === 'trip-gate') { this._tripAct(el.dataset.do, el.dataset.do === 'approve' ? null : el.closest('section')?.querySelector('[data-part="gate-note"]')); return true }
      if (act === 'trip') { this._tripAct(el.dataset.do, el.dataset.do === 'rerun' ? el.closest('form') : null); return true }
      return false
    },
  }
}
