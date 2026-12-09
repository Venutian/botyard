/**
 * The phone's view blocks (src/ownView.ts in the app) drawn as HTML for a sheet on the PC: the Status page's
 * crew sections and what the owner's own pages add to it. Read-only blocks only: a choice, a search, a button
 * or a form is the phone's, and draws nothing here. Every block is drawn as sent; nothing is worked out but a
 * chart's scale. Each kind stands on a part of the design system (docs/design.md): figures are tiles, a box is
 * a card, a toned line is a banner, a table has the table's look. The styles are in status.css.
 */
import { esc } from './studio-crew.js'
import { diffHtml } from './studio-review.js'

const TONES = new Set(['good', 'bad', 'warn'])
const tone = (t) => (TONES.has(t) ? ` vb-${t}` : '')
const list = (v) => (Array.isArray(v) ? v : [])
/** A tone as the system's dot names it, and in a word for a reader that sees no colour. */
const DOT = { good: 'go', warn: 'warn', bad: 'bad' }
const SAYS = { good: 'Good', warn: 'Needs a look', bad: 'Problem' }
const dot = (t) => (TONES.has(t) ? `<i class="dot vb-dot ${DOT[t]}" aria-hidden="true"></i><span class="vb-hide">${SAYS[t]}: </span>` : '')
/** Blocks that read best across the whole width; the rest sit two to a row on a wide sheet. */
const WIDE = new Set(['heading', 'hero', 'tiles', 'table', 'text', 'diff'])

const num = (v) => Math.max(0, Number(v) || 0)
/** A class attribute, or nothing when there is no class to name. */
const cls = (names) => (names.trim() ? ` class="${names.trim()}"` : '')
/** A box with nothing in it says so, in place of standing empty. */
const NONE = '<p class="vb-none">Nothing here.</p>'

/** A number in few characters, for a chart's scale: 1500 is 1.5k. */
export function short(n) {
  const a = Math.abs(n)
  const cut = (v, unit) => `${Number(v.toFixed(v < 10 ? 1 : 0))}${unit}`
  if (a >= 1e9) return cut(n / 1e9, 'B')
  if (a >= 1e6) return cut(n / 1e6, 'M')
  if (a >= 1e3) return cut(n / 1e3, 'k')
  return String(Number(n.toFixed(a < 10 ? 2 : 0)))
}

/** The top of a chart's scale: the first round number at or over the largest value whose half is round too. */
export function scaleTop(max, whole = false) {
  if (!(max > 0)) return whole ? 2 : 1
  const pow = 10 ** Math.floor(Math.log10(max))
  for (const m of [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10]) {
    const top = Number((m * pow).toPrecision(12))
    if (top >= max && (!whole || Number.isInteger(top / 2))) return top
  }
  return 10 * pow
}

/**
 * What the page's own numbers carry beside the digits ("$3.20", "53%"), so the scale can carry it too. A scale
 * is numbered only when every shown value is its value: a chart of minutes shown as "3 h" gets lines, not numbers.
 * @returns {{ pre: string, suf: string } | null}
 */
function unitOf(items) {
  let unit = { pre: '', suf: '' }
  for (const x of items) {
    if (x.shown == null || String(x.shown) === String(x.value)) continue
    // "1,284" is 1284: a comma or a space between digits is only how the number was written.
    const m = /^(\D*?)(-?\d+(?:\.\d+)?)\s?([^\d\s]{0,3})$/.exec(String(x.shown).trim().replace(/(\d)[,\u00a0 ](?=\d{3}(\D|$))/g, '$1'))
    if (!m) return null
    const [, pre, digits, suf] = m
    const scale = { k: 1e3, K: 1e3, M: 1e6, B: 1e9 }[suf] || 1
    const said = Number(digits) * scale
    if (Math.abs(said - num(x.value)) > Math.max(0.5, said * 0.06)) return null
    if (num(x.value) > 0) unit = { pre, suf: scale === 1 ? suf : '' }
  }
  return unit
}

/** Which bars carry their name under them: all of a few, every so-manyth of many, always the last. */
const named = (n, i) => { const step = Math.ceil(n / 8); return (n - 1 - i) % step === 0 }

function chartHtml(b) {
  const items = list(b.items)
  if (!items.length) return `<figure class="card vb-chart">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ''}${NONE}</figure>`
  const mark = Number(b.mark) > 0 ? Number(b.mark) : 0
  const whole = items.every((x) => Number.isInteger(num(x.value)))
  const top = scaleTop(Math.max(mark, ...items.map((x) => num(x.value))), whole)
  const unit = unitOf(items)
  const tick = (v) => (unit ? `${unit.pre}${short(v)}${unit.suf}` : '')
  const picked = items.find((x) => x.on)
  const few = items.length <= 12
  const says = `${b.title || 'Chart'}: ${items.map((x) => `${x.label} ${x.shown ?? x.value}`).join(', ')}`
  const cols = items.map((x) => `<div class="vb-col${x.on ? ' vb-on' : ''}${tone(x.tone)}" style="--v:${(num(x.value) / top).toFixed(4)}" title="${esc(`${x.label}: ${x.shown ?? x.value}`)}">`
    + `${few ? `<em>${esc(x.shown ?? x.value)}</em>` : ''}<span class="vb-bar"></span></div>`).join('')
  const names = items.map((x, i) => `<span class="${x.on ? 'vb-on' : ''}">${named(items.length, i) ? esc(x.label) : ''}</span>`).join('')
  return `<figure class="card vb-chart">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ''}
    <div class="vb-plot" role="img" aria-label="${esc(says)}">
      <div class="vb-axis" aria-hidden="true"><span>${tick(top)}</span><span>${tick(top / 2)}</span><span>${tick(0)}</span></div>
      <div class="vb-cols">${cols}${mark ? `<i class="vb-mark" style="--v:${(mark / top).toFixed(4)}" title="${esc(`Line at ${tick(mark) || mark}`)}"></i>` : ''}</div>
      <div class="vb-x" aria-hidden="true">${names}</div>
    </div>${(picked && !few) || b.note ? `<p class="vb-note">${picked && !few ? `<b>${esc(picked.label)}: ${esc(picked.shown ?? picked.value)}</b>` : ''}${b.note ? `<span>${esc(b.note)}</span>` : ''}</p>` : ''}</figure>`
}

/** Whether every cell of a column is a number, so the column lines up on the right. */
const NUMBER = /^[-+]?[$€£]?\d[\d.,\s]*(%|[kMB]|\s?(ms|s|min|h|d))?$/
const numeric = (rows, i) => rows.some((r) => r.cells?.[i]) && rows.every((r) => !r.cells?.[i] || NUMBER.test(String(r.cells[i]).trim()))

function tableHtml(b) {
  const rows = list(b.rows)
  const columns = list(b.columns)
  const n = columns.map((_, i) => (numeric(rows, i) ? ' n' : ''))
  return `<section class="vb-wide">${b.title ? `<h4 class="vb-over">${esc(b.title)}</h4>` : ''}<div class="vb-scroll"><table class="vb-table"><thead><tr><th scope="col"><span class="vb-hide">Name</span></th>${columns.map((c, i) => `<th scope="col"${cls(n[i])}>${esc(c)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => `<tr><th scope="row"${cls(tone(r.tone))}>${esc(r.label)}</th>${list(r.cells).map((c, i) => `<td${cls(`${n[i] || ''}${tone(r.tones?.[i])}`)} data-label="${esc(columns[i] ?? '')}">${esc(c || '–')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`
}

export function drawBlock(b) {
  if (!b || typeof b !== 'object') return ''
  const title = b.title ? `<h4>${esc(b.title)}</h4>` : ''
  switch (b.kind) {
    case 'heading': return `<h3 class="vb-heading">${esc(b.text)}</h3>`
    case 'text': return TONES.has(b.tone)
      ? `<p class="banner ${b.tone} vb-text">${dot(b.tone)}<span>${esc(b.text)}</span></p>`
      : `<p class="vb-text${b.quiet ? ' vb-quiet' : ''}">${esc(b.text)}</p>`
    case 'hero': return `<div class="vb-hero"><span class="vb-label">${esc(b.label)}</span><b class="vb-big${tone(b.tone)}">${esc(b.value)}</b>${b.note ? `<small>${esc(b.note)}</small>` : ''}</div>`
    case 'alerts': return `<section class="vb-alerts">${title}${list(b.items).map((a) => `<div class="banner${TONES.has(a.tone) ? ` ${a.tone}` : ''} vb-alert">${dot(a.tone)}${a.text
      ? `<details><summary>${esc(a.title)}</summary><p>${esc(a.text)}</p></details>`
      : `<div>${esc(a.title)}</div>`}</div>`).join('')}</section>`
    case 'tiles': return `${b.title ? `<h4 class="vb-over">${esc(b.title)}</h4>` : ''}<div class="vb-tiles">${list(b.items).map((t) => `<div class="vb-tile"><span class="vb-label">${esc(t.label)}</span><b class="vb-value${tone(t.tone)}">${esc(t.value)}</b>${t.note ? `<small>${esc(t.note)}</small>` : ''}</div>`).join('')}</div>`
    case 'chart': return chartHtml(b)
    case 'bars': {
      const items = list(b.items)
      const top = Math.max(1, ...items.map((x) => Math.max(num(x.value), num(x.mark))))
      return `<section class="card vb-box">${title}${items.map((x) => {
        const at = num(x.mark) / top
        return `<div class="vb-hbar">
        <div class="vb-row"><span>${esc(x.label)}</span><b${cls(tone(x.tone))}>${esc(x.shown)}</b></div>
        <div class="vb-track"><span class="vb-fill${tone(x.tone)}" style="width:${((num(x.value) / top) * 100).toFixed(1)}%"></span>${at > 0 && at < 1 ? `<i class="vb-at" style="left:${(at * 100).toFixed(1)}%"></i>` : ''}</div>
        ${x.note ? `<small>${esc(x.note)}</small>` : ''}</div>`
      }).join('') || NONE}</section>`
    }
    case 'rows': return `<section class="card vb-box">${title}${list(b.items).map((r) => `<div class="vb-line">${dot(r.tone)}<div><b>${esc(r.title)}</b>${r.detail ? `<small${cls(tone(r.tone))}>${esc(r.detail)}</small>` : ''}${r.note ? `<small class="vb-quiet">${esc(r.note)}</small>` : ''}</div>${r.right ? `<b class="vb-right${tone(r.tone)}">${esc(r.right)}</b>` : ''}</div>`).join('') || NONE}</section>`
    case 'table': return tableHtml(b)
    case 'list': return `<section class="card vb-box">${title}${list(b.items).length ? `<ul class="vb-list">${list(b.items).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : NONE}</section>`
    case 'diff': return `${b.title ? `<h4 class="vb-over">${esc(b.title)}</h4>` : ''}${diffHtml(list(b.files).map((f) => ({ ...f, hunks: list(f.hunks).map((h) => ({ ...h, lines: list(h.lines).map((l) => ({ ...l, t: list(l.t) })) })) })), b.cut)}`
    case 'fold': return `<details class="vb-fold" data-fold="${esc(b.title)}"><summary>${esc(b.title)}</summary><div class="vb-folded">${list(b.blocks).filter((x) => x?.kind !== 'fold').map(drawBlock).join('')}</div></details>`
    default: return ''
  }
}

/**
 * Blocks in page order: wide ones across, the rest two to a row on a wide sheet. `place(b)` draws a block the
 * caller keeps for itself (the Status page's project list), or answers null to have it drawn here.
 */
export function drawBlocks(blocks, { place = () => null } = {}) {
  const out = []
  let pair = []
  const flush = () => { if (pair.length) out.push(`<div class="vb-grid">${pair.join('')}</div>`); pair = [] }
  for (const b of list(blocks)) {
    const own = place(b)
    if (own != null) { flush(); out.push(own); continue }
    const html = drawBlock(b)
    if (!html) continue
    if (WIDE.has(b.kind) || b.wide) { flush(); out.push(html) } else pair.push(`<div class="vb-cell">${html}</div>`)
  }
  flush()
  return out.join('')
}
