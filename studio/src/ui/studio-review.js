/**
 * The look at the whole change before it lands (docs/diff-review.md), on the map: the files the work changed, each
 * hunk with its line numbers and syntax colour, and beside it the brief, the test and check results and the
 * commits. A click on a line opens a comment on it; the comments go back with "Send back" as the builder's next
 * brief. Approve and land, send back, or reject answer the trip's gate, the same answer the card takes.
 */
import { esc } from './studio-crew.js'

const CODE = { k: 'ck', s: 'cs', c: 'cc', n: 'cn' }
const key = (c) => `${c.path}:${c.side}:${c.line}`
/** A comment's key back as its place: the path may hold colons, the side and the number never do. */
export function unkey(k) {
  const parts = String(k).split(':')
  const line = Number(parts.pop())
  const side = parts.pop() === 'old' ? 'old' : 'new'
  return { path: parts.join(':'), side, line }
}
const where = (c) => `${c.path}:${c.line}${c.side === 'old' ? ' (before)' : ''}`
const STATE = { good: 'go', bad: 'bad', warn: 'warn' }

/** One line of a hunk: its numbers, its mark, its coloured words, and its comment when it has one. */
function lineHtml(path, l, comments, open, still = false) {
  const ref = l.n !== null ? { path, line: l.n, side: 'new' } : { path, line: l.o, side: 'old' }
  const k = key(ref)
  const said = comments.get(k)
  const words = l.t.map(([kind, text]) => (CODE[kind] ? `<span class="${CODE[kind]}">${esc(text)}</span>` : esc(text))).join('')
  const row = still ? `<tr class="${l.m === '+' ? 'add' : l.m === '-' ? 'del' : 'ctx'}">` : `<tr class="dl ${l.m === '+' ? 'add' : l.m === '-' ? 'del' : 'ctx'}${said ? ' said' : ''}" data-act="review-line" data-file="${esc(path)}" data-lno="${ref.line}" data-side="${ref.side}" tabindex="0" title="Comment on this line">
    <td class="no">${l.o ?? ''}</td><td class="no">${l.n ?? ''}</td><td class="mk">${esc(l.m)}</td><td class="tx">${words || ' '}</td></tr>`
  const box = open === k
    ? `<tr class="dc"><td colspan="4"><form class="fields review-comment" data-part="review-comment" data-file="${esc(path)}" data-lno="${ref.line}" data-side="${ref.side}">
        <label class="stack">Comment on ${esc(where(ref))}<textarea name="text" rows="2" maxlength="2000" placeholder="What to change on this line">${esc(said || '')}</textarea></label>
        <div class="gate-acts"><button class="btn primary" type="button" data-act="review-keep">Keep the comment</button><button class="btn ghost" type="button" data-act="review-drop">${said ? 'Take it away' : 'Cancel'}</button></div>
      </form></td></tr>`
    : said ? `<tr class="dc"><td colspan="4"><p class="said"><b>Your comment:</b> ${esc(said)}</p></td></tr>` : ''
  return row + box
}

function fileHtml(f, comments, open, index, still = false) {
  const says = f.status === 'added' ? 'New file' : f.status === 'removed' ? 'Removed' : ''
  const head = `<summary><b>${esc(f.path)}</b>${says ? ` <small>${says}</small>` : ''}<span class="nums"><span class="go">+${f.added}</span> <span class="bad">-${f.removed}</span></span></summary>`
  if (f.binary) return `<details class="dfile" id="df-${index}">${head}<p class="hint">A binary file: not shown.</p></details>`
  const body = f.hunks.map((h) => `<tbody><tr class="hh"><td colspan="4">${esc(h.header)}</td></tr>${h.lines.map((l) => lineHtml(f.path, l, comments, open, still)).join('')}</tbody>`).join('')
  return `<details class="dfile" id="df-${index}" open>${head}<div class="dscroll"><table class="diff">${body}</table></div>${f.cut ? '<p class="hint">The rest of this file is too long to draw.</p>' : ''}</details>`
}

/** A change drawn read-only, for the phone's diff block on a PC sheet (view-blocks.js). */
export const diffHtml = (files = [], cut = false) => `<div class="vb-diff">${files.map((f, i) => fileHtml(f, new Map(), '', `vb-${i}`, true)).join('')}${cut ? '<p class="hint">Some of this change is too long to draw here.</p>' : ''}</div>`

/** The review sheet: the diff on the left, the brief, checks, comments and answers on the right. */
export function reviewScreen(r, { comments = new Map(), open = '', note = '' } = {}) {
  const head = r.commit ? `<code>${esc(r.commit.slice(0, 10))}</code> into ${esc(r.main)}` : 'No commit yet'
  const files = r.files.length
    ? r.files.map((f, i) => fileHtml(f, comments, open, i)).join('')
    : `<p class="none">${r.unreadable ? 'The change could not be read from the project\'s folder.' : r.commit ? 'This commit changes nothing against main.' : 'Nothing has been built yet.'}</p>`
  const list = [...comments.entries()]
  const answer = r.can.approve ? `<section class="gate-card" data-part="review-answer">
      <h3>Your answer</h3>
      ${list.length ? `<ul class="review-said">${list.map(([k, text]) => `<li><button class="link" data-act="review-goto" data-key="${esc(k)}">${esc(where(unkey(k)))}</button> ${esc(text)}</li>`).join('')}</ul>` : '<p class="hint">Click a line in the change to comment on it.</p>'}
      <label class="stack">Note for the builder <textarea name="note" rows="3" maxlength="4000" placeholder="What to change, in your words (optional with comments)">${esc(note)}</textarea></label>
      <div class="gate-acts">
        <button class="btn primary" type="button" data-act="review-do" data-do="approve">Approve and land</button>
        <button class="btn" type="button" data-act="review-do" data-do="back">${list.length ? `Send back with ${list.length} comment${list.length === 1 ? '' : 's'}` : 'Send back with the note'}</button>
        <button class="btn ghost danger" type="button" data-act="review-do" data-do="stop">Reject</button>
      </div>
      <p class="hint">Approve merges it into ${esc(r.main)} now; nothing is pushed. Send back gives your note and comments to the builder as its next brief. Reject stops the request; nothing is merged.</p>
    </section>` : '<p class="hint">Nothing waits for an answer on this change now.</p>'
  const checks = r.checks.length ? `<h4>Tests and checks</h4><ul class="review-checks">${r.checks.map((c) => `<li><span class="state ${STATE[c.tone] || 'dim'}">${esc(c.stateWords)}</span> <b>${esc(c.title)}</b>${(c.state === 'failed' ? c.findings : c.summary || c.verdict) ? `<details><summary>What it said</summary><pre>${esc((c.state === 'failed' ? c.findings : c.summary || c.verdict).slice(0, 3000))}</pre></details>` : ''}</li>`).join('')}</ul>` : ''
  return `<div class="review">
    <div class="review-main">
      <div class="trip-head"><span>${esc(r.job)}</span><span>${head}</span><span><span class="go">+${r.totals.added}</span> <span class="bad">-${r.totals.removed}</span> in ${r.totals.files} file${r.totals.files === 1 ? '' : 's'}</span>${r.gate ? '<span class="state warn">Waits for you</span>' : ''}</div>
      ${r.files.length > 1 ? `<nav class="review-files">${r.files.map((f, i) => `<a href="#df-${i}">${esc(f.path)} <span class="go">+${f.added}</span> <span class="bad">-${f.removed}</span></a>`).join('')}</nav>` : ''}
      ${files}
      ${r.cut ? '<p class="hint">Some of this change is too long to draw here.</p>' : ''}
    </div>
    <aside class="review-side">
      ${answer}
      ${checks}
      ${r.brief ? `<h4>The brief</h4><div class="review-brief">${esc(r.brief)}</div>` : ''}
      ${r.commits.length ? `<h4>Commits</h4><ul class="review-commits">${r.commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.subject)}</li>`).join('')}</ul>` : ''}
    </aside>
  </div>`
}

/** The Studio class's own methods for the review sheet. */
export function reviewMethods({ call }) {
  return {
    async openReview(tripId) {
      this._openSheet('review', 'The change', 'Read it before it lands: the diff, the checks and the brief', { wide: true })
      this._reopen = () => this.openReview(tripId)
      if (this._review?.tripId !== tripId) this._review = { tripId, comments: new Map(), open: '', note: '', data: null }
      const seq = ++this._sheetSeq
      const data = await call(`/api/studio/review?trip=${encodeURIComponent(tripId)}`).catch((err) => { this.actions.toast(err.message, 'err'); return null })
      const col = this._colOf('review')
      if (!col || seq !== col.seq) return
      if (!data) { col.el.querySelector('.sheet-body').innerHTML = '<p class="none">This change could not be read.</p>'; return }
      this._review.data = data
      col.el.querySelector('.col-head strong').textContent = `${data.job ? `${data.job} ` : ''}${data.title}`
      this._drawReview()
    },

    _drawReview() {
      const col = this._colOf('review')
      const r = this._review
      if (!col || !r?.data) return
      const body = col.el.querySelector('.sheet-body')
      const said = body.querySelector('[data-part="review-answer"] textarea[name="note"]')
      if (said) r.note = said.value
      const top = body.scrollTop
      body.innerHTML = reviewScreen(r.data, r)
      body.scrollTop = top
      body.querySelector('[data-part="review-comment"] textarea')?.focus()
    },

    async _reviewDo(action) {
      const r = this._review
      if (!r?.data) return
      const note = String(this._colOf('review')?.el.querySelector('[data-part="review-answer"] textarea[name="note"]')?.value || '')
      const comments = [...r.comments.entries()].map(([k, text]) => ({ ...unkey(k), text }))
      if (action === 'back' && !note.trim() && !comments.length) { this.actions.toast('Write a note or comment on a line first: it goes with the work', 'err'); return }
      if (action === 'stop' && !window.confirm('Reject this work? The request stops and nothing is merged.')) return
      try {
        await call('/api/studio/review', { trip: r.tripId, action, note, comments: action === 'back' ? comments : [] })
        this._review = { tripId: r.tripId, comments: new Map(), open: '', note: '', data: null }
        this.actions.toast({ approve: 'Approved: it lands now', back: `Sent back${comments.length ? ` with ${comments.length} comment${comments.length === 1 ? '' : 's'}` : ' with your note'}`, stop: 'Rejected: the request stops' }[action])
        // The trip shows where the work went: on to land, back to the builder, or stopped.
        this.openTrip(r.tripId)
        // The next step starts on the engine's next turn: look once more, so the trip shows the move.
        clearTimeout(this._tripLook)
        this._tripLook = setTimeout(() => { if (this._trip?.id === r.tripId && this._colOf('trip')) this.openTrip(r.tripId) }, 6000)
      } catch (err) {
        this.actions.toast(err.message, 'err')
      }
    },

    /** @returns {boolean} whether the click was the review sheet's own */
    _reviewAct(el) {
      const { act } = el.dataset
      const r = this._review
      if (act === 'open-review') { if (el.dataset.id) this._go(() => this.openReview(el.dataset.id)); return true }
      if (!r) return false
      if (act === 'review-line') {
        if (!r.data?.can?.back) return true
        r.open = `${el.dataset.file}:${el.dataset.side}:${el.dataset.lno}`
        this._drawReview()
        return true
      }
      if (act === 'review-keep' || act === 'review-drop') {
        const form = el.closest('form')
        const k = `${form.dataset.file}:${form.dataset.side}:${form.dataset.lno}`
        const text = String(form.querySelector('textarea')?.value || '').trim()
        if (act === 'review-keep' && text) r.comments.set(k, text)
        else if (act === 'review-keep' || el.textContent.includes('Take')) r.comments.delete(k)
        r.open = ''
        this._drawReview()
        return true
      }
      if (act === 'review-goto') { r.open = el.dataset.key; this._drawReview(); return true }
      if (act === 'review-do') { this._reviewDo(el.dataset.do); return true }
      return false
    },
  }
}
