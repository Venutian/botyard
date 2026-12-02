/**
 * The phone's view blocks (src/ownView.ts in the app) drawn as HTML for a sheet on the PC: the Status page's
 * crew sections and what the owner's own pages add to it. Read-only blocks only: a choice, a search, a button
 * or a form is the phone's, and draws nothing here. Every block is drawn as sent; nothing is worked out.
 */
import { esc } from './studio-crew.js'
import { diffHtml } from './studio-review.js'

const tone = (t) => (t === 'good' || t === 'bad' || t === 'warn' ? ` vb-${t}` : '')
const list = (v) => (Array.isArray(v) ? v : [])
/** Blocks that read best across the whole width; the rest sit two to a row on a wide sheet. */
const WIDE = new Set(['heading', 'hero', 'tiles', 'table', 'text', 'diff'])

export function drawBlock(b) {
  if (!b || typeof b !== 'object') return ''
  const title = b.title ? `<h4>${esc(b.title)}</h4>` : ''
  switch (b.kind) {
    case 'heading': return `<h3 class="vb-heading">${esc(b.text)}</h3>`
    case 'text': return `<p class="vb-text${tone(b.tone)}${b.quiet ? ' vb-quiet' : ''}">${esc(b.text)}</p>`
    case 'hero': return `<div class="vb-hero"><span class="vb-label">${esc(b.label)}</span><b class="vb-big${tone(b.tone)}">${esc(b.value)}</b>${b.note ? `<small>${esc(b.note)}</small>` : ''}</div>`
    case 'alerts': return `<section class="vb-box">${title}${list(b.items).map((a) => (a.text
      ? `<details class="vb-alert"><summary><i class="vb-dot${tone(a.tone)}"></i>${esc(a.title)}</summary><p>${esc(a.text)}</p></details>`
      : `<div class="vb-alert"><i class="vb-dot${tone(a.tone)}"></i>${esc(a.title)}</div>`)).join('')}</section>`
    case 'tiles': return `${b.title ? `<h4 class="vb-over">${esc(b.title)}</h4>` : ''}<div class="vb-tiles">${list(b.items).map((t) => `<div class="vb-tile"><span class="vb-label">${esc(t.label)}</span><b class="vb-value${tone(t.tone)}">${esc(t.value)}</b>${t.note ? `<small>${esc(t.note)}</small>` : ''}</div>`).join('')}</div>`
    case 'chart': {
      const items = list(b.items)
      const top = Math.max(1, Number(b.mark) || 0, ...items.map((x) => Math.max(0, Number(x.value) || 0)))
      const picked = items.find((x) => x.on)
      return `<figure class="vb-chart">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ''}<div class="vb-cols" role="img" aria-label="${esc(`${b.title || ''}: ${items.map((x) => `${x.label} ${x.shown ?? x.value}`).join(', ')}`)}">
        ${items.map((x) => `<div class="vb-col${x.on ? ' vb-on' : ''}${tone(x.tone)}" title="${esc(`${x.label}: ${x.shown ?? x.value}`)}"><em>${esc(x.shown ?? x.value)}</em><span class="vb-bar" style="height:${Math.max(2, (Math.max(0, Number(x.value) || 0) / top) * 100).toFixed(1)}%"></span><small>${esc(x.label)}</small></div>`).join('')}
      </div>${picked || b.note ? `<p class="vb-note">${picked ? `<b>${esc(picked.label)}: ${esc(picked.shown ?? picked.value)}</b>` : ''}${b.note ? `<span>${esc(b.note)}</span>` : ''}</p>` : ''}</figure>`
    }
    case 'bars': {
      const items = list(b.items)
      const top = Math.max(1, ...items.map((x) => Math.max(Number(x.value) || 0, Number(x.mark) || 0)))
      return `<section class="vb-box">${title}${items.map((x) => `<div class="vb-hbar">
        <div class="vb-row"><span>${esc(x.label)}</span><b class="${tone(x.tone)}">${esc(x.shown)}</b></div>
        <div class="vb-track"><span class="vb-fill${tone(x.tone)}" style="width:${(((Number(x.value) || 0) / top) * 100).toFixed(1)}%"></span></div>
        ${x.note ? `<small>${esc(x.note)}</small>` : ''}</div>`).join('')}</section>`
    }
    case 'rows': return `<section class="vb-box">${title}${list(b.items).map((r) => `<div class="vb-line"><div><b>${esc(r.title)}</b>${r.detail ? `<small class="${tone(r.tone)}">${esc(r.detail)}</small>` : ''}${r.note ? `<small class="vb-quiet">${esc(r.note)}</small>` : ''}</div>${r.right ? `<b class="vb-right${tone(r.tone)}">${esc(r.right)}</b>` : ''}</div>`).join('')}</section>`
    case 'table': return `<section class="vb-box">${title}<div class="vb-scroll"><table class="vb-table"><thead><tr><th scope="col"><span class="vb-hide">Name</span></th>${list(b.columns).map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>
      ${list(b.rows).map((r) => `<tr><th scope="row" class="${tone(r.tone)}">${esc(r.label)}</th>${list(r.cells).map((c, i) => `<td class="${tone(r.tones?.[i])}">${esc(c || '–')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`
    case 'list': return `<section class="vb-box">${title}<ul class="vb-list">${list(b.items).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>`
    case 'diff': return `${b.title ? `<h4 class="vb-over">${esc(b.title)}</h4>` : ''}${diffHtml(list(b.files).map((f) => ({ ...f, hunks: list(f.hunks).map((h) => ({ ...h, lines: list(h.lines).map((l) => ({ ...l, t: list(l.t) })) })) })), b.cut)}`
    case 'fold': return `<details class="vb-fold"><summary>${esc(b.title)}</summary>${list(b.blocks).filter((x) => x?.kind !== 'fold').map(drawBlock).join('')}</details>`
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
