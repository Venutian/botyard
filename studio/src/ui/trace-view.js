/**
 * The Trace view on the page (server/lib/trace-view.mjs): a run's timeline under the run, a trip's tries and runs
 * under the trip, and where the week went in a sheet of its own. The view comes as the phone's blocks; each kind is
 * drawn here on the page's own parts (figures, tables with bars, a timeline of slim bars), and a kind this view does
 * not know falls back to view-blocks.js. The week's choice and a row that opens a run or a trip are buttons, and a
 * click reads the view again in the same place.
 */
import { esc } from './studio-crew.js'
import { botFace, isBot } from './crew-colours.js'
import { drawBlock } from './view-blocks.js'

const list = (v) => (Array.isArray(v) ? v : [])
const tone = (t) => (t === 'good' || t === 'bad' || t === 'warn' ? t : '')
const cap = (word) => String(word || '').replace(/^./, (c) => c.toUpperCase())
const SKELETON = '<div class="skeleton" role="status" aria-label="Reading the trace"><b></b><i></i><i></i><i></i></div>'
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>'

/** "4.2 s", "3 min 10 s", "2 h 5 min": the words the server uses for a length of time (lib/trace-view.mjs). */
export function took(ms) {
  const n = Math.max(0, Number(ms) || 0)
  if (n < 1000) return `${Math.round(n)} ms`
  if (n < 60_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} s`
  if (n < 3_600_000) { const m = Math.floor(n / 60_000); const s = Math.round((n % 60_000) / 1000); return s ? `${m} min ${s} s` : `${m} min` }
  const h = Math.floor(n / 3_600_000); const m = Math.round((n % 3_600_000) / 60_000)
  return m ? `${h} h ${m} min` : `${h} h`
}

const UNIT = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 }
/** Those words back as milliseconds, so a bar can be drawn from them; NaN when the words are not a time. */
export function msOf(text) {
  let rest = String(text ?? '').trim()
  let total = 0
  let parts = 0
  for (let m; (m = /^(\d+(?:\.\d+)?)\s*(ms|min|s|h)\b\s*/.exec(rest)); parts += 1) {
    total += Number(m[1]) * UNIT[m[2]]
    rest = rest.slice(m[0].length)
  }
  return parts && !rest ? total : NaN
}

/** "$1.24" and "<$0.01" back as dollars; NaN when the words are not money. */
export function usdOf(text) {
  const m = /^(<)?\$(\d+(?:\.\d+)?)$/.exec(String(text ?? '').trim())
  return m ? Number(m[2]) / (m[1] ? 2 : 1) : NaN
}

const bar = (share, cls = '') => `<span class="bar-track"><span class="bar-fill ${cls}" style="width:${(Math.min(1, Math.max(0, share)) * 100).toFixed(1)}%"></span></span>`
const named = (label) => (isBot(label) ? `<span class="trace-who">${botFace(label)}<span>${esc(label)}</span></span>` : esc(label))
/** "count (script)" as a step's id in the mono face and its kind beside it; any other label as it is. */
function stepLabel(label) {
  const m = /^(\s*)(.+) \((bot|script|you|track|step)\)$/.exec(String(label ?? ''))
  return m ? `<code class="trace-id">${esc(m[2])}</code> <span class="dim">${esc(m[3])}</span>` : named(String(label ?? '').trim())
}

/** The week's choice: tabs that read the view again for another week. */
const chooseHtml = (b) => `<div class="seg trace-seg" role="group" aria-label="Which week">${list(b.options).map((o) => `<button type="button" aria-pressed="${String(o.id) === String(b.value)}" data-trace-open="${esc(JSON.stringify({ [b.param]: o.id }))}">${esc(o.name)}</button>`).join('')}</div>`

/** Figures in a row. A figure's tone colours its note, or the number when it has no note. */
const tilesHtml = (b) => `${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<div class="tiles">${list(b.items).map((t) => `<div class="tile"><span>${esc(t.label)}</span><b>${t.note || !tone(t.tone) ? esc(t.value) : `<span class="${tone(t.tone)}">${esc(t.value)}</span>`}</b>${t.note ? `<small class="${tone(t.tone)}">${esc(t.note)}</small>` : ''}</div>`).join('')}</div>`

/** What a bars block measures and what it is split by: "Cost by bot" is cost per bot, "Time in tools" is time per tool. */
function barsNames(title) {
  const by = /^(.+) by (.+)$/i.exec(title || '')
  if (by) return { measure: by[1], per: by[2] }
  const within = /^(.+) in (.+?)s?$/i.exec(title || '')
  return within ? { measure: within[1], per: within[2] } : { measure: title || 'Share', per: 'name' }
}

/**
 * One or more bars blocks about the same things (cost by bot, time by bot) as one table: a row a thing, a column a
 * measure with its bar, and what each block noted about it in the last column.
 */
function barsHtml(group) {
  const names = group.map((b) => barsNames(b.title))
  const labels = [...new Set(group.flatMap((b) => list(b.items).map((x) => x.label)))]
  const tops = group.map((b) => Math.max(0, ...list(b.items).map((x) => Math.max(Number(x.value) || 0, Number(x.mark) || 0))))
  const notes = group.flatMap((b) => list(b.items).map((x) => x.note).filter(Boolean))
  // The last column is named by what its notes count ("3 runs, 327k tokens" is a column of runs).
  const unit = /^\d[\d.,]*\s+(run|call)s?\b/i.exec(notes[0] || '')?.[1]
  const rows = labels.map((label) => {
    const found = group.map((b) => list(b.items).find((x) => x.label === label))
    const cells = found.map((x, i) => (x
      ? `<td class="n meter">${x.shown != null ? esc(x.shown) : esc(x.value)}${tops[i] > 0 ? bar((Number(x.value) || 0) / tops[i]) : ''}</td>`
      : '<td class="n meter"><span class="dim">None</span></td>')).join('')
    const said = found.filter((x) => x?.note).map((x) => `<span class="${tone(x.tone)}">${esc(x.note)}</span>`).join(', ')
    return `<tr><td>${named(label)}</td>${cells}${notes.length ? `<td class="t wide">${said}</td>` : ''}</tr>`
  }).join('')
  const title = group.length > 1 ? `By ${names[0].per}` : group[0].title
  return `${title ? `<h3>${esc(title)}</h3>` : ''}<div class="grid-wrap"><table class="grid trace-table"><thead><tr><th>${esc(cap(names[0].per))}</th>${names.map((n) => `<th class="n">${esc(cap(n.measure))}</th>`).join('')}${notes.length ? `<th>${unit ? `${esc(cap(unit))}s` : 'Note'}</th>` : ''}</tr></thead><tbody>${rows}</tbody></table></div>`
}

const KIND_CLASS = { bot: 'k-bot', model: 'k-bot', script: 'k-script', tool: 'k-script', you: 'k-you', track: 'k-track' }
const swatch = (label) => KIND_CLASS[String(label).toLowerCase()] || 'k-other'

/** A whole split into its parts: one slim bar, and under it what each part is and how much. */
function splitHtml(b) {
  const items = list(b.items)
  const total = items.reduce((sum, x) => sum + Math.max(0, Number(x.value) || 0), 0)
  const words = items.map((x) => `${x.label} ${x.shown ?? x.value}`).join(', ')
  return `${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<div class="card trace-split">
    ${total > 0 ? `<div class="split-bar" role="img" aria-label="${esc(words)}">${items.filter((x) => Number(x.value) > 0).map((x) => `<span class="${swatch(x.label)}" style="flex-grow:${Number(x.value)}" title="${esc(`${cap(x.label)}: ${x.shown ?? x.value}`)}"></span>`).join('')}</div>` : ''}
    <ul class="legend">${items.map((x) => `<li><i class="swatch ${swatch(x.label)}" aria-hidden="true"></i>${esc(cap(x.label))} <b>${esc(x.shown ?? x.value)}</b></li>`).join('')}</ul>
  </div>`
}

/** A table of numbers: the first column says what the row is; a column of times or money gets a bar under each number. */
function tableHtml(b) {
  const rows = list(b.rows)
  const columns = list(b.columns)
  const first = /^By (.+)$/i.exec(b.title || '')?.[1] || 'name'
  const tops = columns.map((_, i) => {
    const values = rows.map((r) => { const cell = list(r.cells)[i]; const ms = msOf(cell); return Number.isNaN(ms) ? usdOf(cell) : ms })
    return values.length && values.every((v) => !Number.isNaN(v)) ? { values, top: Math.max(...values) } : null
  })
  return `${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<div class="grid-wrap"><table class="grid trace-table"><thead><tr><th>${esc(cap(first))}</th>${columns.map((c) => `<th class="n">${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r, n) => `<tr><td>${stepLabel(r.label)}</td>${list(r.cells).map((c, i) => `<td class="n${tops[i]?.top > 0 ? ' meter' : ''}">${toned(c || '–', r.tones?.[i])}${tops[i]?.top > 0 ? bar(tops[i].values[n] / tops[i].top) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

/** A number the engine coloured is said in words too: the colour alone would not say why. */
const TONE_WORDS = { warn: 'Some of these failed', bad: 'Failed', good: 'Went well' }
const toned = (text, t) => (tone(t) ? `<span class="${tone(t)}" title="${TONE_WORDS[tone(t)]}">${esc(text)}<span class="sr-only">, ${TONE_WORDS[tone(t)].toLowerCase()}</span></span>` : esc(text))

/** A call on a run's timeline ("tool at +4.2 s, 1.3 s") or a try on a trip's ("passed, at +1 min, 5.0 s"), read back into numbers. */
function placed(item) {
  const call = /^(tool|model) at \+(.+?), (.+)$/.exec(item?.detail || '')
  if (call) return { kind: call[1], word: '', from: msOf(call[2]), ms: msOf(call[3]), open: false }
  const step = /^(.*?),? ?at \+(.+?), (.+)$/.exec(item?.detail || '')
  if (step) return { kind: /\((bot|script|you|track)\)$/.exec(item.title || '')?.[1] || 'bot', step: true, word: step[1], from: msOf(step[2]), ms: step[3] === 'still going' ? 0 : msOf(step[3]), open: step[3] === 'still going', lasted: step[3] }
  return null
}
const isTimeline = (b) => { const at = list(b.items).map(placed).filter(Boolean); return at.length > 0 && at.every((p) => !Number.isNaN(p.from) && !Number.isNaN(p.ms)) }
const STEP_CHIP = { passed: 'go', working: 'go', failed: 'bad', stopped: '', skipped: '' }

/** One row that is not on the timeline: what, a line about it, and a number on the right. A row that opens something is a button. */
function rowHtml(r, cls = '') {
  const what = String(r.title ?? '').trim()
  const inner = `${isBot(what) ? botFace(what) : ''}<span class="row-what"><b>${esc(what)}</b>${r.detail ? `<small class="${tone(r.tone)}">${esc(r.detail)}</small>` : ''}${r.note ? `<small>${esc(r.note)}</small>` : ''}</span>${r.right ? `<span class="row-right ${tone(r.tone)}">${esc(r.right)}</span>` : ''}`
  return r.open ? `<button type="button" class="trace-row ${cls}" data-trace-open="${esc(JSON.stringify(r.open))}">${inner}</button>` : `<div class="trace-row ${cls}">${inner}</div>`
}

/**
 * A timeline: each call or try is a slim bar from when it began to when it ended, on one scale for the whole view.
 * A try still going runs to the end of the scale; a run under a try is a row that opens the run.
 */
function timelineHtml(b, scale) {
  const items = list(b.items)
  const kinds = new Set(items.map((i) => placed(i)?.kind).filter(Boolean))
  const failed = items.some((i) => placed(i) && i.tone === 'bad')
  const key = (kind, word) => (kinds.has(kind) ? `<li><i class="swatch ${KIND_CLASS[kind]}" aria-hidden="true"></i>${word}</li>` : '')
  const legend = [key('model', 'Model call'), key('tool', 'Tool call'), key('bot', 'A bot\'s step'), key('script', 'A script'), key('you', 'Your step'), key('track', 'Another track'),
    failed ? '<li><i class="swatch bad" aria-hidden="true"></i>Failed</li>' : ''].join('')
  const lanes = items.map((i) => {
    const p = placed(i)
    if (!p) return rowHtml(i, 'under')
    const left = scale > 0 ? Math.min(100, (p.from / scale) * 100) : 0
    const width = p.open ? 100 - left : scale > 0 ? Math.min(100 - left, (p.ms / scale) * 100) : 0
    const cls = i.tone === 'bad' ? 'bad' : KIND_CLASS[p.kind] || 'k-bot'
    const name = p.step ? stepLabel(i.title) : esc(i.title)
    const chip = p.word ? `<span class="state ${STEP_CHIP[p.word] ?? ''}">${esc(cap(p.word))}</span>` : ''
    return `<div class="lane${i.tone === 'bad' ? ' failed' : ''}">
      <span class="lane-name">${name}${chip}</span>
      <span class="lane-track" aria-hidden="true"><span class="lane-bar ${cls}${p.open ? ' open' : ''}" style="left:min(${left.toFixed(2)}%, calc(100% - 3px));width:${width.toFixed(2)}%"></span></span>
      <span class="lane-took">${esc(p.open ? 'Still going' : p.lasted ?? took(p.ms))}</span>
      <span class="lane-cost">${esc(i.right || '')}</span>
      <small class="lane-note">At +${esc(took(p.from))}${i.tone === 'bad' && !p.word ? ', failed' : ''}${i.note ? `, ${esc(i.note)}` : ''}</small>
    </div>`
  }).join('')
  return `${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<div class="card trace-lanes">${legend ? `<ul class="legend">${legend}</ul>` : ''}${lanes}</div>`
}

/** Rows that are not a timeline: the costliest runs, the trip a run is part of. */
const rowsHtml = (b) => `${b.title ? `<h3>${esc(b.title)}</h3>` : ''}${list(b.items).length ? `<div class="trace-rows">${list(b.items).map((r) => rowHtml(r)).join('')}</div>` : '<p class="none">Nothing here.</p>'}`

/** Every block in order; bars blocks about the same things side by side become one table. */
function blocksHtml(blocks, ctx) {
  const out = []
  const all = list(blocks)
  for (let i = 0; i < all.length; i += 1) {
    const b = all[i]
    if (!b || typeof b !== 'object') continue
    if (b.kind === 'choose') out.push(chooseHtml(b))
    else if (b.kind === 'tiles') out.push(tilesHtml(b))
    else if (b.kind === 'bars') {
      const group = [b]
      const per = barsNames(b.title).per
      const same = (x) => x?.kind === 'bars' && /^.+ by .+$/i.test(x.title || '') && barsNames(x.title).per === per
      while (same(b) && same(all[i + 1])) group.push(all[i += 1])
      out.push(barsHtml(group))
    } else if (b.kind === 'split') out.push(splitHtml(b))
    else if (b.kind === 'table') out.push(tableHtml(b))
    else if (b.kind === 'rows') out.push(isTimeline(b) ? timelineHtml(b, ctx.scale) : rowsHtml(b))
    else if (b.kind === 'fold') out.push(`<details class="trace-fold"><summary>${esc(b.title)}</summary>${blocksHtml(list(b.blocks).filter((x) => x?.kind !== 'fold'), ctx)}</details>`)
    else if (b.kind === 'text') out.push(tone(b.tone) === 'bad' ? `<div class="banner bad"><p>${esc(b.text)}</p></div>` : ctx.empty && b.quiet ? `<p class="none">${esc(b.text)}</p>` : `<p class="${b.quiet ? 'hint' : 'sub'} ${tone(b.tone)}">${esc(b.text)}</p>`)
    else out.push(drawBlock(b))
  }
  return out.join('')
}

/**
 * A view as HTML: its title and its note (unless `head` is false: the page it stands in says both already), the
 * week's choice with the week's dates beside it, then its blocks. `title` stands in for the view's own title: a
 * run's view is titled by its bot, which the run's own page has already named.
 */
export function traceHtml(view, { head = true, title = '' } = {}) {
  const blocks = list(view.blocks)
  const flat = blocks.flatMap((b) => (b?.kind === 'fold' ? [b, ...list(b.blocks)] : [b]))
  // One scale for every timeline of the view: the end of the last call or try.
  const scale = Math.max(0, ...flat.filter((b) => b?.kind === 'rows').flatMap((b) => list(b.items).map(placed).filter(Boolean).map((p) => p.from + p.ms)).filter((n) => !Number.isNaN(n)))
  const empty = !flat.some((b) => ['tiles', 'bars', 'table', 'rows', 'split'].includes(b?.kind))
  const choose = blocks.find((b) => b?.kind === 'choose')
  // The week's sheet says the title in its own head and keeps the note (the week's dates) beside the choice of week;
  // under a trip, the trip's page has said how the trip stands, so the note (the same, in the engine's word) is left out.
  const note = head || choose ? view.note || '' : ''
  const top = `${head ? `<h3>${esc(title || view.title || 'Trace')}</h3>` : ''}${choose || note ? `<div class="page-bar trace-bar"><span>${esc(note)}</span>${choose ? chooseHtml(choose) : ''}</div>` : ''}`
  return `<div class="trace-view">${top}${blocksHtml(blocks.filter((b) => b !== choose), { scale, empty })}</div>`
}

const mounted = new WeakMap()

/**
 * Draw the Trace view for `choices` into `el`, and keep it there: a click on a choice or a row reads the view again
 * with what it opens (an empty value takes a choice away), and Back goes to the view before. Mounting again in the
 * same place takes the place of the view before it.
 */
export function mountTrace(el, choices, { call, head = true } = {}) {
  if (!el) return
  const seen = []
  let now = { ...choices }
  let turn = 0
  const load = async () => {
    const mine = turn += 1
    const here = () => el.isConnected && mounted.get(el) === onClick && mine === turn
    const q = new URLSearchParams(Object.entries(now).filter(([, v]) => v !== '' && v != null)).toString()
    el.innerHTML = SKELETON
    try {
      const view = await call(`/api/studio/trace${q ? `?${q}` : ''}`)
      if (!here()) return
      el.innerHTML = `${seen.length ? `<button type="button" class="btn ghost small trace-back" data-trace-back="1">${BACK}Back</button>` : ''}${traceHtml(view, { head: head || seen.length > 0, title: !seen.length && now.run ? 'Where its time went' : '' })}`
    } catch (err) {
      if (!here()) return
      el.innerHTML = `<p class="none err">The trace could not be read: ${esc(err.message || 'no answer')}</p><div class="acts"><button type="button" class="btn" data-trace-retry="1">Try again</button>${seen.length ? '<button type="button" class="btn ghost" data-trace-back="1">Back</button>' : ''}</div>`
    }
  }
  const onClick = (ev) => {
    const back = ev.target.closest('[data-trace-back]')
    const open = ev.target.closest('[data-trace-open]')
    const retry = ev.target.closest('[data-trace-retry]')
    if (!back && !open && !retry) return
    ev.stopPropagation()
    if (retry) return void load()
    if (back) { now = seen.pop() || choices; return void load() }
    let asked = {}
    try { asked = JSON.parse(open.dataset.traceOpen) } catch { return }
    // A week's choice is a tab of the same view, not a step forward.
    if (!('back' in asked && Object.keys(asked).length === 1)) seen.push(now)
    now = { ...now, ...asked }
    load()
  }
  // A sheet's body is used again for the next page: the view before this one must stop answering its clicks.
  if (mounted.has(el)) el.removeEventListener('click', mounted.get(el))
  mounted.set(el, onClick)
  el.addEventListener('click', onClick)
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
