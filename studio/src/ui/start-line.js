/**
 * The start order on the page: a job's place in the line of waiting runs with what is ahead of it and why, its
 * priority as one control, and the priority mark on a row of a list.
 *
 * The order and every word about it are the engine's (server/engine/start-line.mjs, sent on by
 * server/lib/line.mjs). Nothing here works a place out: it draws what it is sent. The clicks on the priority
 * control are answered in start-line-acts.js, which also brings the styles; this file only makes HTML, so a test
 * can read it.
 */
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
export const PRIORITY_WORD = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' }
const ORDER = ['critical', 'high', 'medium', 'low']

/** A row's priority, said only when it is not the usual one. Stands before the title, so a cut title keeps it. */
export const prioMark = (priority) => (priority && priority !== 'medium' && PRIORITY_WORD[priority]
  ? `<i class="prio ${priority}" title="${PRIORITY_WORD[priority]} priority: it starts ${priority === 'low' ? 'after' : 'before'} medium work">${PRIORITY_WORD[priority]}</i> ` : '')

/** The four priorities as one control: a click sets it. `note` stands under it. */
export function prioritySeg(job, note = '') {
  const at = ORDER.includes(job.priority) ? job.priority : 'medium'
  return `<div class="sl-prio"><span class="sl-label" id="sl-prio-${esc(job.id)}">Priority</span>
      <div class="seg" role="group" aria-labelledby="sl-prio-${esc(job.id)}">${ORDER.map((p) => `<button type="button" aria-pressed="${p === at}" data-set-priority="${p}" data-job-id="${esc(job.id)}" data-job-ref="${esc(job.ref || '')}">${PRIORITY_WORD[p]}</button>`).join('')}</div>
      ${note ? `<small>${esc(note)}</small>` : ''}</div>`
}

const jobLink = (j) => `<button type="button" class="link" data-act="open-job" data-id="${esc(j.jobId)}"><b>${esc(j.ref)}</b> ${esc(j.title)}</button>`

/**
 * A waiting job's place in line, under its summary: where it stands, why, what is ahead of it and why each is,
 * and its priority. `job.start` is the engine's entry (or the "not in line" words); nothing for a job without one.
 */
export function startBlock(job) {
  const s = job?.start
  if (!s) return ''
  const first = (name) => String(name || '').split(' ')[0]
  const busy = (s.busy || []).map((b) => `<li>${jobLink(b)}<small>${esc(first(s.bot) || 'Its bot')} is on it now</small></li>`)
  const ahead = (s.ahead || []).map((a) => `<li>${jobLink(a)}<small>${esc(a.why)}</small></li>`)
  const more = s.moreAhead ? `<li class="sl-more">and ${s.moreAhead} more</li>` : ''
  const list = busy.length || ahead.length ? `<div class="sl-ahead"><span class="sl-label">Ahead of it</span><ol>${busy.join('')}${ahead.join('')}${more}</ol></div>` : ''
  const tone = s.state === 'next' ? 'go' : s.state === 'none' ? '' : 'warn'
  const lifts = s.liftsEveryMs ? ` Every ${Math.round(s.liftsEveryMs / 60_000)} min a job waits counts as one step higher.` : ''
  const note = s.state === 'none' ? 'Decides which job starts first when runs wait.' : `${s.rankNote || ''}${s.nextLiftInMs != null || s.lifted ? lifts : ''}`.trim()
  return `<section class="start-line" aria-label="Start order">
      <p class="sl-head"><span class="chip ${tone}">${esc(s.head)}</span><span>${esc(s.why)}</span></p>
      ${list}
      ${prioritySeg(job, note)}
    </section>`
}

/** The Details row of an open job that is not waiting (it runs, or waits for you): its priority, still one click. */
export const priorityFact = (job) => (job && !job.start && !['done', 'cancelled'].includes(job.status)
  ? [['Priority', prioritySeg(job, 'Decides which job starts first when runs wait.')]] : [])
