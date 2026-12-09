/**
 * The look at the whole change before it lands (docs/diff-review.md), on the page: on the left the files the work
 * changed, each hunk with its line numbers and syntax colour; on the right the test and check results, the brief,
 * the commits and the owner's answer. A click on a line opens a comment on it; the comments go back with "Send back"
 * as the builder's next brief. Approve and land, send back, or reject answer the trip's gate, the same answer the
 * card takes, and stay in reach however far the change is scrolled.
 */
import { esc } from './studio-crew.js'
import { markdown } from './markdown.js'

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
const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
/** Lines added and taken out, in the green and the red a diff is read in, and in words for a reader that sees no colour. */
const counts = (added, removed) => `<span class="nums"><span class="good" aria-label="${some(added, 'line')} added">+${added}</span> <span class="bad" aria-label="${some(removed, 'line')} removed">−${removed}</span></span>`

/** One line of a hunk: its numbers, its mark, its coloured words, and its comment when it has one. */
function lineHtml(path, l, comments, open, still = false) {
  const ref = l.n !== null ? { path, line: l.n, side: 'new' } : { path, line: l.o, side: 'old' }
  const k = key(ref)
  const said = still ? '' : comments.get(k)
  const kind = l.m === '+' ? 'add' : l.m === '-' ? 'del' : 'ctx'
  const words = l.t.map(([code, text]) => (CODE[code] ? `<span class="${CODE[code]}">${esc(text)}</span>` : esc(text))).join('')
  const cells = `<td class="no">${l.o ?? ''}</td><td class="no">${l.n ?? ''}</td><td class="mk">${esc(l.m === '-' ? '−' : l.m)}</td><td class="tx">${words || ' '}</td>`
  // Read-only (a diff block on another sheet): the same rows, with nothing to click.
  if (still) return `<tr class="${kind}">${cells}</tr>`
  const row = `<tr class="dl ${kind}${said ? ' noted' : ''}" data-act="review-line" data-file="${esc(path)}" data-lno="${ref.line}" data-side="${ref.side}" tabindex="0" title="Comment on this line">${cells}</tr>`
  const box = open === k
    ? `<tr class="dc"><td colspan="4"><form class="fields review-comment" data-part="review-comment" data-file="${esc(path)}" data-lno="${ref.line}" data-side="${ref.side}">
        <label class="stack">Comment on ${esc(where(ref))}<textarea name="text" rows="2" maxlength="2000" placeholder="What to change on this line">${esc(said || '')}</textarea></label>
        <div class="acts"><button class="btn" type="button" data-act="review-keep">Keep the comment</button><button class="btn ghost" type="button" data-act="review-drop">${said ? 'Take it away' : 'Cancel'}</button></div>
      </form></td></tr>`
    : said ? `<tr class="dc"><td colspan="4"><p class="line-said"><b>Your comment:</b> ${esc(said)}</p></td></tr>` : ''
  return row + box
}

function fileHtml(f, comments, open, index, still = false) {
  const says = f.status === 'added' ? 'New file' : f.status === 'removed' ? 'Removed' : ''
  const head = `<summary><code class="path">${esc(f.path)}</code>${says ? `<span class="chip plain">${says}</span>` : ''}${counts(f.added, f.removed)}</summary>`
  if (f.binary) return `<details class="dfile" id="df-${index}">${head}<p class="hint">A binary file: not shown.</p></details>`
  const body = f.hunks.map((h) => `<tbody><tr class="hh"><td colspan="4">${esc(h.header)}</td></tr>${h.lines.map((l) => lineHtml(f.path, l, comments, open, still)).join('')}</tbody>`).join('')
  return `<details class="dfile" id="df-${index}" open>${head}<div class="dscroll"><table class="diff">${body}</table></div>${f.cut ? '<p class="hint">The rest of this file is too long to draw.</p>' : ''}</details>`
}

/** A change drawn read-only, for the phone's diff block on a PC sheet (view-blocks.js). */
export const diffHtml = (files = [], cut = false) => `<div class="vb-diff">${files.map((f, i) => fileHtml(f, new Map(), '', `vb-${i}`, true)).join('')}${cut ? '<p class="hint">Some of this change is too long to draw here.</p>' : ''}</div>`

/** One test or check: how it ended, and what it said, folded. */
function checkHtml(c) {
  const said = c.state === 'failed' ? c.findings : c.summary || c.verdict
  return `<li><span class="check-head"><b>${esc(c.title)}</b><span class="state ${STATE[c.tone] || ''}">${esc(c.stateWords)}</span></span>${said ? `<details class="review-fold"${c.state === 'failed' && said.length <= 600 ? ' open' : ''}><summary>What it said</summary><pre>${esc(said.slice(0, 3000))}</pre></details>` : ''}</li>`
}

/** The review sheet: the change on the left; the checks, the brief, the commits and the owner's answer on the right. */
export function reviewScreen(r, { comments = new Map(), open = '', note = '' } = {}) {
  const list = [...comments.entries()]
  // A line is something to click only while the change can still be sent back with comments.
  const files = r.files.length
    ? r.files.map((f, i) => fileHtml(f, comments, open, i, !r.can.back)).join('')
    : `<p class="none${r.unreadable ? ' err' : ''}">${r.unreadable ? 'The change could not be read from the project\'s folder. Check that the folder is still there, then open this again.' : r.commit ? 'This commit changes nothing against main.' : 'Nothing has been built yet.'}</p>`
  const meta = `<div class="meta review-meta">
      ${r.gate ? '<span class="state yours">Waits for you</span>' : ''}
      <span>${r.commit ? `<code>${esc(r.commit.slice(0, 10))}</code> into ${esc(r.main)}` : 'No commit yet'}</span>
      <span>${counts(r.totals.added, r.totals.removed)} in ${some(r.totals.files, 'file')}</span>
    </div>`
  const index = r.files.length > 1 ? `<details class="review-files" open><summary>Files <span class="count">${r.files.length}</span></summary>
      <nav aria-label="Files in this change">${r.files.map((f, i) => `<a href="#df-${i}"><code class="path">${esc(f.path)}</code>${counts(f.added, f.removed)}</a>`).join('')}</nav></details>` : ''
  const checks = r.checks.length ? `<h3>Tests and checks</h3><ul class="review-checks">${r.checks.map(checkHtml).join('')}</ul>` : ''
  // A long brief stays folded, so the answer under it is not pushed out of sight.
  const brief = r.brief ? `<details class="review-fold review-brief"${r.brief.length <= 700 ? ' open' : ''}><summary>The brief</summary><div class="said">${markdown(r.brief)}</div></details>` : ''
  const commits = r.commits.length ? `<h3>Commits</h3><ul class="review-commits">${r.commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.subject)}</li>`).join('')}</ul>` : ''
  const answer = r.can.approve ? `<section class="review-answer" data-part="review-answer" aria-label="Your answer">
      <h3>Your answer</h3>
      ${list.length ? `<ul class="review-said">${list.map(([k, text]) => `<li><button class="link" data-act="review-goto" data-key="${esc(k)}">${esc(where(unkey(k)))}</button> ${esc(text)}</li>`).join('')}</ul>` : '<p class="hint">Click a line in the change to comment on it.</p>'}
      <label class="stack">Note for the builder <textarea name="note" rows="3" maxlength="4000" placeholder="What to change, in your words (optional with comments)">${esc(note)}</textarea></label>
      <p class="hint">Approve merges it into ${esc(r.main)} now; nothing is pushed. Send back gives your note and comments to the builder as its next brief. Reject stops the request; nothing is merged.</p>
    </section>` : '<p class="hint review-answer">Nothing waits for an answer on this change now.</p>'
  // The three answers stand apart from what scrolls, so they are in reach wherever the reading has got to.
  const acts = r.can.approve ? `<div class="review-acts" role="group" aria-label="Your answer">
      <button class="btn primary" type="button" data-act="review-do" data-do="approve" title="Merges it into ${esc(r.main)} now; nothing is pushed">Approve and land</button>
      <button class="btn" type="button" data-act="review-do" data-do="back" title="Gives your note and comments to the builder as its next brief">${list.length ? `Send back with ${some(list.length, 'comment')}` : 'Send back with the note'}</button>
      <button class="btn ghost danger" type="button" data-act="review-do" data-do="stop" title="Stops the request; nothing is merged">Reject</button>
    </div>` : ''
  // In reading order: what it is, what the checks said and what was asked, the change itself, then the answer.
  return `<div class="review">
    ${meta}
    <aside class="review-context" aria-label="Checks, brief and commits">
      ${checks || brief || commits ? `${checks}${brief}${commits}` : '<p class="hint">No check ran on this change, and it has no brief.</p>'}
    </aside>
    <div class="review-main">
      ${index}
      ${files}
      ${r.cut ? '<p class="hint">Some of this change is too long to draw here.</p>' : ''}
    </div>
    ${answer}
    ${acts}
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
      let failed = null
      const data = await call(`/api/studio/review?trip=${encodeURIComponent(tripId)}`).catch((err) => { failed = err; return null })
      const col = this._colOf('review')
      if (!col || seq !== col.seq) return
      if (!data) { col.el.querySelector('.sheet-body').innerHTML = `<p class="none err">This change could not be read${failed?.message ? `: ${esc(failed.message)}` : '.'}</p><div class="acts"><button class="btn" data-act="retry">Try again</button></div>`; return }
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
      // The sheet scrolls as one in a narrow column, and as two panes side by side in a wide one: keep each where it was.
      const panes = ['.review-main', '.review-context']
      const at = [body.scrollTop, ...panes.map((p) => body.querySelector(p)?.scrollTop || 0)]
      body.innerHTML = reviewScreen(r.data, r)
      body.scrollTop = at[0]
      panes.forEach((p, i) => { const pane = body.querySelector(p); if (pane) pane.scrollTop = at[i + 1] })
      body.querySelector('[data-part="review-comment"] textarea')?.focus()
    },

    async _reviewDo(action, sure = false) {
      const r = this._review
      if (!r?.data) return
      const box = this._colOf('review')?.el.querySelector('[data-part="review-answer"] textarea[name="note"]')
      const note = String(box?.value || '')
      const comments = [...r.comments.entries()].map(([k, text]) => ({ ...unkey(k), text }))
      if (action === 'back' && !note.trim() && !comments.length) {
        this.actions.toast('Write a note or comment on a line first: it goes with the work', 'err')
        box?.focus()
        return
      }
      // A reject cannot be taken back: the sheet's own bar asks first.
      if (action === 'stop' && !sure) return this._confirmAsk('<b>Reject this work?</b> The request stops and nothing is merged.', 'Reject', () => this._reviewDo('stop', true))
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
