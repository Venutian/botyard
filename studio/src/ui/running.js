/**
 * What runs on this computer now (server/lib/heavy.mjs): a chip in the top bar with what the crew takes of the PC,
 * and a list under it of the crew's work by bot and job, each with its heaviest programs, then the other heavy
 * programs. Pure HTML from the answer, so it is tested in Node.
 */

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** 7300 MB → "7.1 GB", 300 → "300 MB". */
export const mem = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`)
/** 392% of one core → "3.9 cores", 40 → "40% of a core". */
export const cpu = (pct) => (pct >= 100 ? `${(pct / 100).toFixed(1)} cores` : `${Math.round(pct)}% of a core`)
/** Seconds → "4 min", "2 h 10 min". */
export function age(s) {
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** The chip's words: how much of the PC the crew takes now. Empty until read. */
export function chipText(data) {
  if (!data?.readable) return ''
  const c = data.crew || {}
  if (!c.count) return 'PC: quiet'
  return `PC: ${Math.round((c.cpu / Math.max(1, data.cores)) )}% · ${mem(c.memMB)}`
}

/** How heavy the crew is on this PC now: 'calm', 'busy' or 'hot', for the chip's colour. */
export function chipLevel(data) {
  if (!data?.readable) return ''
  const share = (data.crew?.cpu || 0) / Math.max(1, data.cores)
  const memShare = (data.crew?.memMB || 0) / Math.max(1, data.totalMB)
  return share >= 60 || memShare >= 0.6 ? 'hot' : share >= 25 || memShare >= 0.3 ? 'busy' : 'calm'
}

const placeholder = '<span class="dim">Job not named</span>'

/** One piece of work under its bot: what it is for, how long, how heavy, and its heaviest programs. */
function itemHtml(w, first, asking = '') {
  const named = w.job ? `<span class="r-job">${esc(w.job.ref)}</span> ${esc(w.job.title)}` : w.kind === 'helper' ? esc(w.helper) : w.top[0] ? esc(w.top[0].what) : ''
  const title = named || (first ? placeholder : '<span class="dim">Another run</span>')
  const spare = !w.job && w.kind !== 'helper' && w.top[0] ? 1 : 0
  const top = w.top.slice(spare).map((t) => `<li><span class="r-what">${esc(t.what)}${t.count > 1 ? ` <b>×${t.count}</b>` : ''}</span><small>${esc(cpu(t.cpu))} · ${esc(mem(t.memMB))}</small></li>`).join('')
  const open = w.runId && /^[0-9a-f-]{36}$/.test(w.runId) ? ` data-act="running-run" data-run="${esc(w.runId)}"` : ''
  const tag = afterTag(w) || (w.heavy ? '<span class="chip bad plain">Heavy</span>' : '')
  // A heavy job whose run has ended is the owner's to stop: asked twice, the second click within a few seconds.
  const stop = w.heavyJob && open ? ` <button type="button" class="link${asking === w.runId ? ' is-sure' : ''}" data-act="running-stop" data-run="${esc(w.runId)}">${asking === w.runId ? 'Stop it now?' : 'Stop it'}</button>` : ''
  return `<li class="r-item${w.heavy ? ' is-heavy' : ''}">
    <p class="r-for"><span>${title}</span><small>${esc(age(w.ageS))}</small></p>
    <p class="r-sum">${esc(cpu(w.cpu))} · ${esc(mem(w.memMB))} · ${w.count} program${w.count === 1 ? '' : 's'}${tag ? ` ${tag}` : ''}${open ? ` <button type="button" class="link"${open}>Open the run</button>` : ''}${stop}</p>
    ${top ? `<ul class="r-top">${top}</ul>` : ''}
  </li>`
}

/**
 * The chip for what a run that has ended still has running (server/lib/heavy.mjs afterRun). A job the run left to
 * finish is not a leftover and is not stopped after a minute: saying "Left over" for it made six hours of work look
 * like ten minutes of clean-up.
 */
function afterTag(w) {
  if (w.leftOver) return '<span class="chip warn plain" title="Its run has ended and left these running. Botyard stops them within two minutes of the run&#39;s end">Left over</span>'
  if (w.shared) return '<span class="chip plain" title="Every run that uses the test phone shares this; it is left running on purpose">Shared</span>'
  if (!w.heavyJob) return ''
  const left = `Botyard stops it in ${esc(age(w.heavyJob.leftS))} at the latest`
  return w.heavyJob.waiting
    ? `<span class="chip plain" title="Its run ended and left this job to finish. It is waiting for its turn, and waiting does not count towards its time: it has ${esc(age(w.heavyJob.leftS))} of running left">Heavy job, waiting</span>`
    : `<span class="chip warn plain" title="Its run ended and left this job to finish; its bot is woken when it does. ${left}">Heavy job</span>`
}

/** The crew's work grouped under the bot (or the timetable helpers) it belongs to, in the order it came. */
function groupsHtml(work, asking = '') {
  const groups = new Map()
  for (const w of work) {
    const key = w.kind === 'helper' ? '#helpers' : w.bot || '#unnamed'
    if (!groups.has(key)) groups.set(key, { name: w.kind === 'helper' ? 'Timetable helpers' : w.bot || 'A bot', items: [] })
    groups.get(key).items.push(w)
  }
  return [...groups.values()].map((g) => {
    const sum = g.items.reduce((t, w) => ({ cpu: t.cpu + w.cpu, mem: t.mem + w.memMB }), { cpu: 0, mem: 0 })
    let n = 0
    const items = g.items.map((w) => itemHtml(w, n++ === 0, asking)).join('')
    return `<section class="u-row r-row"><header><b>${esc(g.name)}</b><small>${esc(cpu(sum.cpu))} · ${esc(mem(sum.mem))}</small></header><ul class="r-items">${items}</ul></section>`
  }).join('')
}

/** The list under the chip. `asking`: the run whose Stop button was clicked once and waits for the second click. */
export function runningHtml(data, now = Date.now(), { asking = '' } = {}) {
  if (!data) return '<p class="u-empty">Reading what runs now…</p>'
  if (!data.readable) return `<p class="u-empty">${esc(data.why || 'What runs could not be read.')}</p>`
  const c = data.crew || {}
  const head = `<div class="u-head"><strong>Running now</strong><small>${c.count ? `The crew takes ${esc(cpu(c.cpu))} of ${data.cores} and ${esc(mem(c.memMB))} of ${esc(mem(data.totalMB))}. ${c.heavy} heavy.` : 'The crew is running nothing on this PC.'} Read at ${esc(new Date(data.at || now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))}.</small></div>`
  const work = groupsHtml(data.work || [], asking)
  const others = (data.others || []).filter((o) => !o.self)
  const rest = others.length
    ? `<section class="u-row r-others"><header><b>Other programs</b><small>not the crew's</small></header><ul class="r-top">${others.map((o) => `<li><span class="r-what">${esc(o.what)}</span><small>${esc(cpu(o.cpu))} · ${esc(mem(o.memMB))}</small></li>`).join('')}</ul></section>`
    : ''
  return head + work + rest
}
