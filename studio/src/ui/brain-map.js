import { DESCRIBE } from './describe.js'
import { markdown } from './markdown.js'
import { BrainField, DAY_INKS, INKS } from './brain-field.js'

/**
 * Engram: the owner's notes vault as a page. The notes are read two ways: as a brain (each note a neuron in
 * its area's colour, each area a lobe, each `[[link]]` a fibre, a superseded note grey with a dashed fibre to
 * what replaced it) and as a list, which says the same in words for the keyboard and a screen reader. The
 * search and the timeline narrow both; a note opens beside the view to be read and edited.
 *
 * The owner can edit a note or start a new one (in inbox/) from here; bots never can, and nothing is deleted.
 * An edit that is not saved is never dropped without asking. While the brain is open and nothing is being read
 * it turns and its signals run; after five minutes with no hand on it, it goes to sleep and the page returns
 * to the yard (the owner's rule, 18 Nov 2026).
 */
const IDLE_MS = 5 * 60 * 1000

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const DAY_MS = 86400000
const dayOf = (iso) => Date.parse(`${iso}T12:00:00Z`)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const said = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` }
const short = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` }
const KIND_WORD = { decision: 'Decision', preference: 'Preference', fact: 'Fact', inbox: 'Inbox note', note: 'Note' }
const STATUS_WORD = { accepted: 'Accepted', superseded: 'Superseded', unsorted: 'Unsorted' }
const cap = (word) => String(word || '').replace(/^./, (c) => c.toUpperCase())

const icon = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
const ICON = {
  close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
  back: icon('<path d="m14 6-6 6 6 6"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  search: icon('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'),
  edit: icon('<path d="M4.5 19.5h3.2L18.6 8.6a2 2 0 0 0 0-2.8l-.4-.4a2 2 0 0 0-2.8 0L4.5 16.3z"/><path d="m14 6.8 3.2 3.2"/>'),
  latest: icon('<path d="M6 6l6 6-6 6M17.5 6v12"/>'),
}
const SKELETON = `<div class="skeleton" aria-label="Reading" role="status">${'<i></i>'.repeat(3)}<b></b>${'<i></i>'.repeat(4)}</div>`

/** What a note says, as far as the map knows it: changed when a note's text is edited in its file. */
const proofOf = (brain) => JSON.stringify(brain.notes.map((n) => [n.id, n.words, n.excerpt]))
/** What the picture is drawn from. */
const keyOf = (brain) => JSON.stringify([brain.folder, brain.notes.map((n) => [n.id, n.date, n.status, n.kind, n.area, n.links, n.supersededBy, n.pinned, n.imported, n.title]), brain.areas])

export function noteSentence(n, areaName) {
  const bits = [`${KIND_WORD[n.kind] || 'Note'}: ${n.title}.`, `${areaName}, ${said(dayOf(n.date))}.`]
  if (n.status === 'superseded') bits.push('Superseded.')
  if (n.pinned) bits.push('In the index.')
  if (n.imported) bits.push('Imported, waiting for review.')
  if (n.links.length) bits.push(`Links to ${plural(n.links.length, 'note')}.`)
  return bits.join(' ')
}

/** Notes that match the search: every word in the title, the area, the tags or the first line. */
export function matches(notes, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return null
  return new Set(notes.filter((n) => { const hay = `${n.title} ${n.area} ${n.tags.join(' ')} ${n.excerpt} ${n.id}`.toLowerCase(); return words.every((w) => hay.includes(w)) }).map((n) => n.id))
}

// ── a note's text as the editor's fields, and back ─────────────────────────────────────

/** The same frontmatter the server reads: simple `key: value` lines between two `---` lines at the top. */
const FRONT = /^---\n([\s\S]*?)\n---\n?/
/** The frontmatter lines the editor has a field for; every other line is kept as it is written. */
const FIELD_KEYS = ['type', 'status', 'date', 'updated', 'area', 'tags', 'supersedes', 'superseded_by', 'source', 'private']
const keyAt = (line) => /^([A-Za-z_][\w-]*):/.exec(line)?.[1].toLowerCase() || ''
const lineOf = (head, key) => head.findIndex((line) => keyAt(line) === key)
const valueOf = (head, key) => { const at = lineOf(head, key); return at < 0 ? null : head[at].slice(head[at].indexOf(':') + 1).trim().replace(/^["']|["']$/g, '') }
/** `[a, b]`, `[[a]], [[b]]` or `a` as plain names with commas between. */
const names = (value) => String(value ?? '').split(',').map((s) => s.replace(/[[\]"']/g, '').split('|')[0].trim()).filter(Boolean)

/**
 * A note's whole text as the parts the editor shows: the frontmatter lines it has fields for, the lines it has
 * none for (`other`), the title (its first heading, when the text starts with one) and the text under it.
 * `null` for a field means the note has no such line.
 */
export function noteParts(raw) {
  const src = String(raw ?? '').replace(/\r\n?/g, '\n')
  const m = FRONT.exec(src)
  const head = m ? m[1].split('\n') : []
  const body = m ? src.slice(m[0].length) : src
  const top = /^(\n*)#[ \t]+([^\n]*)(\n*)/.exec(body)
  const rest = top ? body.slice(top[0].length) : body
  const list = (key) => { const v = valueOf(head, key); return v === null ? null : names(v).join(', ') }
  return {
    head,
    front: m ? m[0] : '',
    body,
    lead: top ? top[1] : '',
    title: top ? top[2].trim() : null,
    gap: top ? top[3] : '',
    text: rest.replace(/\s+$/, ''),
    fields: {
      type: valueOf(head, 'type')?.toLowerCase() ?? null,
      status: valueOf(head, 'status')?.toLowerCase() ?? null,
      date: valueOf(head, 'date') ?? valueOf(head, 'updated'),
      area: valueOf(head, 'area'),
      tags: list('tags'),
      supersedes: list('supersedes'),
      supersededBy: list('superseded_by'),
      source: valueOf(head, 'source'),
      private: valueOf(head, 'private') === null ? null : valueOf(head, 'private').toLowerCase() === 'true',
      other: head.filter((line) => !FIELD_KEYS.includes(keyAt(line))).join('\n'),
    },
  }
}

/**
 * A note's whole text with some fields changed. Only what `changes` names is rewritten: a frontmatter line is
 * replaced where it stands (or added at the end, or left with no value when the field was emptied), the title's
 * heading and the text under it are put back with the gap they had. Everything else is returned as it was read,
 * line endings included, so saving a note never reshuffles it.
 */
export function noteText(raw, changes = {}) {
  const src = String(raw ?? '')
  if (!Object.keys(changes).length) return src
  const p = noteParts(src)
  let head = [...p.head]
  let touched = false
  const put = (key, value) => {
    const at = lineOf(head, key)
    if (at < 0 && value === '') return
    if (at >= 0) head[at] = `${head[at].slice(0, head[at].indexOf(':'))}:${value === '' ? '' : ` ${value}`}`
    else head.push(`${key}: ${value}`)
    touched = true
  }
  const links = (value) => names(value).map((id) => `[[${id}]]`).join(', ')
  if ('type' in changes) put('type', String(changes.type).trim())
  if ('status' in changes) put('status', String(changes.status).trim())
  if ('date' in changes) put(lineOf(head, 'date') < 0 && lineOf(head, 'updated') >= 0 ? 'updated' : 'date', String(changes.date).trim())
  if ('area' in changes) put('area', String(changes.area).trim())
  if ('tags' in changes) { const tags = names(changes.tags); put('tags', tags.length || lineOf(head, 'tags') >= 0 ? `[${tags.join(', ')}]` : '') }
  if ('supersedes' in changes) put('supersedes', links(changes.supersedes))
  if ('supersededBy' in changes) put('superseded_by', links(changes.supersededBy))
  if ('source' in changes) put('source', String(changes.source).trim())
  if ('private' in changes) put('private', changes.private ? 'true' : lineOf(head, 'private') >= 0 ? 'false' : '')
  if ('other' in changes) {
    head = [...head.filter((line) => FIELD_KEYS.includes(keyAt(line))), ...String(changes.other).split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)]
    touched = true
  }
  let body = p.body
  if ('title' in changes || 'text' in changes) {
    const title = String('title' in changes ? changes.title : p.title ?? '').trim()
    const text = 'text' in changes ? String(changes.text).replace(/\r\n?/g, '\n').replace(/\s+$/, '') : p.text
    if (p.title !== null) body = `${p.lead}# ${title}${text ? `${p.gap || '\n\n'}${text}` : ''}\n`
    else if ('title' in changes && title) body = /^#[ \t]+.*$/m.test(text) ? `${text.replace(/^#[ \t]+.*$/m, `# ${title}`)}\n` : `# ${title}\n\n${text}\n`
    else body = `${text}\n`
  }
  const front = touched ? (head.length ? `---\n${head.join('\n')}\n---\n` : '') : p.front
  const out = front + body
  return src.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out
}

/** The fields that differ between what the editor opened with and what it holds now. */
export function fieldChanges(was, now) {
  const out = {}
  for (const key of Object.keys(now)) if (now[key] !== was[key]) out[key] = now[key]
  return out
}

export class BrainMap {
  /**
   * @param {HTMLElement} host where the view sits
   * @param {{ sleep?: () => void }} [acts] `sleep`: Engram has been left alone long enough; the page goes back to the yard
   */
  constructor(host, acts = {}) {
    this.acts = acts
    this.el = document.createElement('section')
    this.el.className = 'brainmap'
    this.el.hidden = true
    this.el.setAttribute('role', 'main')
    this.el.setAttribute('aria-label', 'Engram')
    this.el.innerHTML = `<header class="bm-bar">
        <div class="bm-head">
          <h1 class="bm-title">Engram</h1>
          <p class="bm-sub"></p>
        </div>
        <div class="bm-tools">
          <label class="bm-find"><span class="sr-only">Search the notes</span>${ICON.search}<input type="search" placeholder="Search the notes" autocomplete="off" spellcheck="false"></label>
          <div class="seg bm-seg" role="group" aria-label="Show as"><button type="button" data-mode="field" title="${DESCRIBE.brain.field}" aria-pressed="true">Brain</button><button type="button" data-mode="list" title="${DESCRIBE.brain.list}" aria-pressed="false">List</button></div>
          <button type="button" class="btn primary bm-new" data-act="new-note">${ICON.plus}<span>New note</span></button>
        </div>
      </header>
      <div class="bm-main">
        <section class="bm-view studio-sheet" aria-label="The notes">
          <div class="bm-filter" hidden><p class="bm-said" role="status" aria-live="polite"></p><button type="button" class="btn small ghost" data-act="show-all">Show all</button></div>
          <div class="bm-stage">
            <div class="bm-tip" hidden></div>
            <p class="bm-nohit none" hidden></p>
            <div class="bm-foot"><div class="bm-legend" aria-label="What the marks mean"></div><p class="bm-hint">Drag to turn, scroll to come closer, click a neuron to read it.</p></div>
          </div>
          <div class="bm-list sheet-body" hidden></div>
          <div class="bm-wait sheet-body" hidden>${SKELETON}</div>
          <div class="bm-time">
            <div class="bm-when"><b></b><span></span></div>
            <div class="bm-track">
              <div class="bm-hist" aria-hidden="true"></div>
              <input class="bm-scrub" type="range" min="0" max="1" step="1" value="1" aria-label="Show the notes as they stood on">
              <div class="bm-ticks" aria-hidden="true"></div>
            </div>
            <button type="button" class="btn icon ghost bm-latest" data-act="latest" title="Back to the latest notes" aria-label="Back to the latest notes" hidden>${ICON.latest}</button>
          </div>
        </section>
        <aside class="bm-note panel studio-sheet" hidden aria-label="Note"></aside>
      </div>
      <div class="bm-empty" hidden></div>`
    host.prepend(this.el)
    const part = (sel) => this.el.querySelector(sel)
    this.view = part('.bm-view')
    this.stage = part('.bm-stage')
    this.list = part('.bm-list')
    this.wait = part('.bm-wait')
    this.tip = part('.bm-tip')
    this.nohit = part('.bm-nohit')
    this.legend = part('.bm-legend')
    this.note = part('.bm-note')
    this.filter = part('.bm-filter')
    this.said = part('.bm-said')
    this.sub = part('.bm-sub')
    this.find = part('.bm-find input')
    this.time = part('.bm-time')
    this.scrub = part('.bm-scrub')
    this.when = part('.bm-when')
    this.empty = part('.bm-empty')
    this.brain = null
    this.key = ''
    this.chosen = ''
    this.focusArea = ''
    this.only = ''
    this.query = ''
    this.asOf = Infinity
    this.mode = 'field'
    this.on = false
    this.field = null
    /** What the note panel holds: '' closed, 'read', 'edit' or 'new'. */
    this.editing = ''
    this.find.addEventListener('input', () => { this.query = this.find.value; this._draw() })
    this.find.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && this.mode === 'list') { e.preventDefault(); this.list.querySelector('[data-note]')?.focus(); return }
      if (e.key !== 'Enter') return
      const hit = [...(matches(this._visible(), this.query) || [])].at(-1)
      if (hit) this.open(hit)
    })
    this.scrub.addEventListener('input', () => { this.asOf = Number(this.scrub.value) >= Number(this.scrub.max) ? Infinity : this._from + Number(this.scrub.value) * DAY_MS; this._draw() })
    this.el.addEventListener('click', (e) => this._click(e))
    this.el.addEventListener('keydown', (e) => this._key(e))
    this.note.addEventListener('input', () => this._changed())
    this.note.addEventListener('change', () => this._changed())
    this.note.addEventListener('submit', (e) => { e.preventDefault(); this._save() })
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input']) this.el.addEventListener(type, () => this._awake(), { passive: true })
    // The ticks under the timeline are laid out for its width: again when the note opens beside it or the window changes.
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (this.brain) this._ticks() }).observe(part('.bm-track'))
    // An edit that is not saved is not lost to a closed tab without a word.
    window.addEventListener('beforeunload', (e) => { if (this.on && this._dirty()) { e.preventDefault(); e.returnValue = '' } })
    // Day or night follows the page's plates, now and whenever they are switched.
    const page = this.el.closest('[data-plates]') || document.querySelector('.hud.studio')
    if (page && typeof MutationObserver === 'function') new MutationObserver(() => this._themed()).observe(page, { attributes: true, attributeFilter: ['data-plates'] })
  }

  /** The plates were switched: the brain, the list's dots and the note that is read take the other inks. */
  _themed() {
    this.field?.setTheme(this._night())
    if (!this.brain || !this.on) return
    this._draw()
    if (this.editing !== 'read' || !this._open) return
    const top = this.note.querySelector('.sheet-body')?.scrollTop || 0
    this._read(this._open)
    this.note.querySelector('.sheet-body').scrollTop = top
  }

  /** The field is made the first time it is shown: a page that never opens Engram makes no WebGL. */
  _field() {
    if (this.field) return this.field
    try {
      this.field = new BrainField(this.stage, {
        pick: (id) => this.open(id),
        hover: (id, x, y) => this._hover(id, x, y),
      })
      this.field.setTheme(this._night())
    } catch {
      this.field = null
      this.mode = 'list'
      this._syncMode()
    }
    return this.field
  }

  /** Any hand on Engram keeps it awake for five more minutes. An edit that is not saved keeps it awake too. */
  _awake() {
    clearTimeout(this._idle)
    if (this.on) this._idle = setTimeout(() => (this._dirty() ? this._awake() : this.acts.sleep?.()), IDLE_MS)
  }

  _night() {
    return (this.el.closest('[data-plates]') || document.querySelector('.hud.studio'))?.dataset.plates === 'night'
  }

  /** The area inks for the page around the field: deep by day, light by night. */
  _inks() {
    return this._night() ? INKS : DAY_INKS
  }

  _inkOf(area) {
    const inks = this._inks()
    return inks[Math.max(0, this.brain?.areas.findIndex((a) => a.id === area) ?? 0) % inks.length]
  }

  show(on) {
    this.on = on
    this.el.hidden = !on
    this._awake()
    if (on) {
      this._field()?.show(this.mode === 'field')
      if (!this.brain && this.empty.hidden) this._waiting(true)
      this.refresh()
    } else this.field?.show(false)
  }

  /** Still reading: the page's shape in grey, shown only when the answer takes a moment. */
  _waiting(on) {
    clearTimeout(this._waitTimer)
    if (!on) { this.wait.hidden = true; return }
    this._waitTimer = setTimeout(() => { if (!this.brain && this.empty.hidden) this.wait.hidden = false }, 250)
  }

  /** Ask for the notes again; drawn only if something in them changed. */
  async refresh() {
    if (!this.on) return
    if (this._asking) return this._asking
    this._asking = (async () => {
      try {
        const res = await fetch('/api/studio/brain', { headers: { accept: 'application/json' } })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || `The notes answered ${res.status}`)
        this.setBrain(body)
      } catch (err) {
        if (!this.brain) this._empty({ title: 'The notes could not be read', why: err.message, retry: true })
      } finally {
        this._asking = null
      }
    })()
    return this._asking
  }

  /** Read the notes now, even if an earlier ask is still out: after a save, the answer must be the new one. */
  async _reload() {
    await this._asking
    this.key = ''
    await this.refresh()
  }

  setBrain(brain) {
    this._waiting(false)
    if (!brain?.on) { this.brain = null; this.key = ''; return this._empty({ title: 'No notes folder yet', why: brain?.why || 'No notes folder is set.', canSet: true }) }
    const key = keyOf(brain)
    const proof = proofOf(brain)
    const rewritten = proof !== this.proof
    this.proof = proof
    this.brain = brain
    this.empty.hidden = true
    this.el.classList.remove('bare')
    // The picture is the same, but a note's text was changed in its file: the search and the open note follow.
    if (key === this.key) { if (rewritten) { this._draw(); this._reread() } return }
    this.key = key
    this.el.classList.toggle('none-yet', !brain.notes.length)
    if (!brain.notes.length) { this._syncMode(); this._head(); return this._list([]) }
    this._syncMode()
    this._from = dayOf(brain.from)
    const days = Math.max(1, Math.round((dayOf(brain.to) - this._from) / DAY_MS))
    const atEnd = Number(this.scrub.value) >= Number(this.scrub.max)
    this.scrub.max = String(days)
    if (atEnd) this.scrub.value = String(days)
    this._timeline()
    this._field()?.setBrain(brain)
    this._draw()
    if (this.chosen && !brain.notes.some((n) => n.id === this.chosen) && !this._dirty()) this.close()
    else this._reread()
  }

  /** The note that is open was changed in its file: show it as it now stands, where the reader was. */
  async _reread() {
    const id = this.chosen
    const was = this._open
    if (!id || !was || this.editing !== 'read') return
    try {
      const res = await fetch(`/api/studio/brain/note?id=${encodeURIComponent(id)}`, { headers: { accept: 'application/json' } })
      const n = await res.json()
      if (!res.ok || this.chosen !== id || this.editing !== 'read' || this._open !== was || n.version === was.version) return
      const top = this.note.querySelector('.sheet-body')?.scrollTop || 0
      this._read(n)
      this.note.querySelector('.sheet-body').scrollTop = top
    } catch { /* the next look at the notes tries again */ }
  }

  /** The one muted line under the title: how many notes, from when to when, and what waits for a look. */
  _head() {
    const b = this.brain
    if (!b) { this.sub.textContent = ''; return }
    if (!b.notes.length) { this.sub.innerHTML = '<span>No notes yet</span>'; return }
    const from = dayOf(b.from)
    const to = dayOf(b.to)
    const sameYear = new Date(from).getUTCFullYear() === new Date(to).getUTCFullYear()
    const old = b.notes.filter((n) => n.status === 'superseded').length
    const review = b.notes.filter((n) => n.imported).length
    this.sub.innerHTML = `<span>${plural(b.notes.length, 'note')}</span><span>${sameYear ? short(from) : said(from)} to ${said(to)}</span>${old ? `<span>${old} superseded</span>` : ''}${review ? `<button type="button" class="link" data-act="only-review" aria-pressed="${this.only === 'review'}" title="${esc(DESCRIBE.engram['To review'])}">${review} to review</button>` : ''}`
  }

  /**
   * In place of the notes: no folder is set (with the form that sets one), or the notes could not be read
   * (with a way to try again).
   */
  _empty({ title, why, canSet = false, retry = false }) {
    this._waiting(false)
    // Asked again every few seconds with the same answer: what is typed in the form stays.
    const same = JSON.stringify([title, why, canSet, retry])
    if (!this.empty.hidden && same === this._emptyWas) return
    this._emptyWas = same
    this.empty.hidden = false
    this.el.classList.add('bare')
    this._head()
    // The title already says that no folder is set; a reason that says more (the folder is gone) is shown.
    const more = canSet && !/^No notes folder is set\.?$/.test(why)
    this.empty.innerHTML = `<div class="card bm-empty-card"><h2>${esc(title)}</h2>
      ${canSet ? `${more ? `<p class="bm-empty-why">${esc(why)}</p>` : ''}<p class="sub">Engram reads a folder of markdown notes, such as an Obsidian vault. You read and edit the notes here; nothing is ever deleted.</p>
        <form class="bm-set"><label class="stack">Notes folder<input name="folder" placeholder="~/Documents/notes" required autocomplete="off" spellcheck="false"></label><button type="submit" class="btn primary">Read this folder</button></form><p class="bm-set-said hint" role="status"></p>`
      : `<p class="none err">${esc(why)}</p>${retry ? '<div class="acts"><button type="button" class="btn" data-act="retry">Try again</button></div>' : ''}`}</div>`
    this.empty.querySelector('form')?.addEventListener('submit', async (e) => {
      e.preventDefault()
      const out = this.empty.querySelector('.bm-set-said')
      out.classList.remove('bad')
      out.textContent = 'Reading the notes.'
      const res = await fetch('/api/studio/brain/folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder: e.target.folder.value }) }).catch(() => null)
      const body = await res?.json().catch(() => ({})) || {}
      if (!res?.ok) { out.classList.add('bad'); out.textContent = body.error || 'That folder could not be used.'; return }
      this.refresh()
    })
  }

  /** The notes as they stood on the chosen day. */
  _visible() {
    if (!this.brain) return []
    return this.asOf === Infinity ? this.brain.notes : this.brain.notes.filter((n) => dayOf(n.date) <= this.asOf)
  }

  /** The bars over the timeline: how many notes were written when. One bar per day, or per few days in a long vault. */
  _timeline() {
    const days = Number(this.scrub.max)
    const per = Math.max(1, Math.ceil((days + 1) / 120))
    const count = new Map()
    for (const n of this.brain.notes) {
      const day = Math.max(0, Math.min(days, Math.round((dayOf(n.date) - this._from) / DAY_MS)))
      const bin = Math.min(days, Math.floor(day / per) * per + Math.floor((per - 1) / 2))
      count.set(bin, (count.get(bin) || 0) + 1)
    }
    const most = Math.max(1, ...count.values())
    this.el.querySelector('.bm-hist').innerHTML = [...count].map(([day, c]) => `<i data-day="${day}" style="left:${(day / days) * 100}%;height:${22 + (c / most) * 78}%"></i>`).join('')
    this._ticks()
  }

  /** Dates under the timeline: as many as there is room for, the first and the last always, none cut off. */
  _ticks() {
    const days = Number(this.scrub.max)
    const width = this.el.querySelector('.bm-track').clientWidth || 600
    const longSpan = days > 320
    const word = (d) => { const at = this._from + d * DAY_MS; return longSpan ? `${MONTHS[new Date(at).getUTCMonth()]} ${new Date(at).getUTCFullYear()}` : short(at) }
    const gap = longSpan ? 84 : 62
    const room = Math.max(1, Math.floor(width / gap))
    const step = [1, 2, 3, 7, 14, 30, 61, 91, 182, 365, 730].find((s) => days / s <= room) || 1461
    let ticks = `<span class="first" style="left:0">${word(0)}</span>`
    for (let d = step; d < days; d += step) {
      const x = (d / days) * width
      if (x < gap || x > width - gap) continue
      ticks += `<span style="left:${(d / days) * 100}%">${word(d)}</span>`
    }
    ticks += `<span class="last" style="left:100%">${word(days)}</span>`
    this.el.querySelector('.bm-ticks').innerHTML = ticks
  }

  _syncMode() {
    for (const b of this.el.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === this.mode))
    this.view.dataset.view = this.mode
    // A vault with no notes yet has no brain to draw: the list says so in both views.
    const none = Boolean(this.brain) && !this.brain.notes.length
    this.stage.hidden = this.mode !== 'field' || none
    this.list.hidden = this.mode !== 'list' && !none
    this.field?.show(this.on && this.mode === 'field' && !none)
  }

  /** Paint the field and the list from the search, the day, the area and the chosen note. */
  _draw() {
    if (!this.brain || !this.on) return
    this._head()
    const notes = this.brain.notes
    const total = notes.length
    const visible = this._visible()
    const shown = new Set(visible.map((n) => n.id))
    const hits = matches(visible, this.query)
    const byId = new Map(notes.map((n) => [n.id, n]))
    const dim = (id) => !shown.has(id) || (hits && !hits.has(id)) || (this.focusArea && byId.get(id)?.area !== this.focusArea) || (this.only === 'review' && !byId.get(id)?.imported)
    const lit = notes.filter((n) => !dim(n.id))
    const c = this.chosen && byId.get(this.chosen)
    const near = c ? new Set([c.id, ...c.links, ...c.supersededBy, ...c.supersedes, ...notes.filter((n) => n.links.includes(c.id)).map((n) => n.id)]) : null
    this.field?.paint({ dim, chosen: this.chosen, near, area: this.focusArea })
    if (!this.list.hidden) this._list(lit)
    // What narrows the view, in words, with one way back to everything. The timeline says its own day beside itself.
    const why = []
    if (hits) why.push(`matching “${this.query.trim()}”`)
    if (this.focusArea) why.push(`in ${this.brain.areas.find((a) => a.id === this.focusArea)?.name || this.focusArea}`)
    if (this.only === 'review') why.push('to review')
    if (why.length && this.asOf !== Infinity) why.push(`as of ${said(this.asOf)}`)
    this.filter.hidden = !why.length || !lit.length
    this.said.textContent = why.length ? `${lit.length} of ${plural(total, 'note')} ${why.join(', ')}` : ''
    this.nohit.hidden = Boolean(lit.length) || !total
    if (!lit.length && total) this.nohit.innerHTML = `${this._noneWords()} <button type="button" class="link" data-act="show-all">Show all notes</button>`
    if (total) {
      const at = this.asOf === Infinity ? dayOf(this.brain.to) : this.asOf
      this.when.innerHTML = `<b>${said(at)}</b><span>${this.asOf === Infinity ? `all ${plural(total, 'note')}` : `${visible.length} of ${plural(total, 'note')}`}</span>`
      this.scrub.setAttribute('aria-valuetext', said(at))
      const days = Number(this.scrub.max)
      const value = Number(this.scrub.value)
      this.scrub.style.setProperty('--at', `${(value / Math.max(1, days)) * 100}%`)
      for (const bar of this.el.querySelectorAll('.bm-hist i')) bar.classList.toggle('later', Number(bar.dataset.day) > value)
      this.el.querySelector('.bm-latest').hidden = this.asOf === Infinity
    }
    this._legend(lit)
  }

  /** Why nothing is shown, in a line. */
  _noneWords() {
    if (this.query.trim()) return `No note matches “${esc(this.query.trim())}”.`
    if (this.only === 'review') return 'No note waits for review here.'
    return 'No note here.'
  }

  /** The key to the marks: only the ones the brain shows now. */
  _legend(lit) {
    const ids = new Set(lit.map((n) => n.id))
    const newest = dayOf(this.brain.to) - 3 * DAY_MS
    const has = {
      decision: lit.some((n) => n.kind === 'decision'),
      preference: lit.some((n) => n.kind === 'preference'),
      other: lit.some((n) => n.kind !== 'decision' && n.kind !== 'preference'),
      fresh: lit.some((n) => n.kind === 'decision' && n.status !== 'superseded' && dayOf(n.date) >= newest),
      old: lit.some((n) => n.status === 'superseded'),
      review: lit.some((n) => n.imported),
      link: lit.some((n) => n.links.some((t) => ids.has(t))),
    }
    const item = (cls, word, title = '') => `<span${title ? ` title="${esc(title)}"` : ''}><i class="lg ${cls}"></i>${word}</span>`
    this.legend.innerHTML = [
      has.decision && item('dec', 'Decision'),
      has.preference && item('pref', 'Preference'),
      has.other && item('fact', 'Note'),
      has.fresh && item('hot', 'New', 'Decided in the last 3 days'),
      has.old && item('ash', 'Superseded', DESCRIBE.engram.Replaced),
      has.review && item('ring', 'To review', DESCRIBE.engram['To review']),
      has.link && item('fib', 'Link'),
    ].filter(Boolean).join('')
  }

  /** One note as a row: its title, what kind it is, its day, and where it stands. */
  _row(n) {
    const marks = `${n.status === 'superseded' ? `<span class="chip" title="${esc(DESCRIBE.engram.Replaced)}">Superseded</span>` : ''}${n.imported ? `<span class="chip warn" title="${esc(DESCRIBE.engram['To review'])}">To review</span>` : ''}`
    return `<button type="button" class="bm-row${n.status === 'superseded' ? ' old' : ''}${n.id === this.chosen ? ' picked' : ''}" data-note="${esc(n.id)}"${n.id === this.chosen ? ' aria-current="true"' : ''}>
      <span class="title">${esc(n.title)}</span><span class="kind">${esc(KIND_WORD[n.kind] || 'Note')}</span><time class="date" datetime="${esc(n.date)}">${said(dayOf(n.date))}</time><span class="marks">${marks}</span></button>`
  }

  _list(notes) {
    if (!this.brain.notes.length) { this.list.innerHTML = '<p class="none">No notes yet. Start one with New note; it is filed in inbox/.</p>'; return }
    const byArea = new Map(this.brain.areas.map((a) => [a.id, []]))
    for (const n of [...notes].reverse()) byArea.get(n.area)?.push(n)
    const keep = document.activeElement?.closest?.('.bm-row')?.dataset.note
    this.list.innerHTML = [...byArea].filter(([, ns]) => ns.length).map(([area, ns]) => {
      const a = this.brain.areas.find((x) => x.id === area)
      return `<section class="bm-area" style="--ink:${this._inkOf(area)}"><h3><i class="bm-dot"></i>${esc(a.name)}<span class="count">${ns.length}</span>${a.private ? '<span class="chip plain" title="Kept from free models">Private</span>' : ''}</h3><ul class="bm-rows">${ns.map((n) => `<li>${this._row(n)}</li>`).join('')}</ul></section>`
    }).join('') || `<p class="none">${this._noneWords()} <button type="button" class="link" data-act="show-all">Show all notes</button></p>`
    // The list is drawn again as the search is typed: the row the keyboard stood on keeps the focus.
    if (keep) [...this.list.querySelectorAll('.bm-row')].find((b) => b.dataset.note === keep)?.focus()
  }

  /** The note's name beside the pointer, on hover only. */
  _hover(id, x, y) {
    const n = id && this.brain?.notes.find((m) => m.id === id)
    if (!n) { this.tip.hidden = true; return }
    this.tip.hidden = false
    this.tip.style.setProperty('--ink', this._inkOf(n.area))
    this.tip.innerHTML = `<b>${esc(n.title)}</b><span>${esc(KIND_WORD[n.kind] || 'Note')}, ${said(dayOf(n.date))}${n.status === 'superseded' ? ', superseded' : ''}${n.imported ? ', to review' : ''}</span>`
    const w = this.tip.offsetWidth
    const h = this.tip.offsetHeight
    const left = Math.max(8, Math.min(x + 14, this.stage.clientWidth - w - 8))
    const top = y - h - 12 < 8 ? y + 18 : y - h - 12
    this.tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }

  _click(e) {
    const mode = e.target.closest('[data-mode]')?.dataset.mode
    if (mode) { this.mode = mode; this._syncMode(); return this._draw() }
    const area = e.target.closest('[data-area]')?.dataset.area
    if (area) { this.focusArea = this.focusArea === area ? '' : area; return this._draw() }
    const id = e.target.closest('[data-note]')?.dataset.note
    if (id) return this.open(id)
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'close-note') return this.close()
    if (act === 'edit-note') return this._edit()
    // Back to the note as it is in its file now, read again: it may have changed while the editor was open.
    if (act === 'cancel-edit') return this._leave(() => (this._open ? this._openNow(this._open.id) : this._shut()))
    if (act === 'save-note') return this._save()
    if (act === 'new-note') return this._new()
    if (act === 'leave') return this._answer(true)
    if (act === 'stay') return this._answer(false)
    if (act === 'only-review') { this.only = this.only === 'review' ? '' : 'review'; return this._draw() }
    if (act === 'show-all') return this._showAll()
    if (act === 'latest') { this.scrub.value = this.scrub.max; this.asOf = Infinity; return this._draw() }
    if (act === 'retry') { this.empty.hidden = true; this.el.classList.remove('bare'); this._waiting(true); return this.refresh() }
  }

  /** Every note again: the search, the area, the review filter and the day are all let go. */
  _showAll() {
    this.query = ''
    this.find.value = ''
    this.focusArea = ''
    this.only = ''
    this.asOf = Infinity
    this.scrub.value = this.scrub.max
    this._draw()
  }

  _key(e) {
    if (e.key === 'Escape' && !this.note.hidden) {
      e.stopPropagation()
      if (this._ask) return this._answer(false)
      return this.close()
    }
    // Up and down walk the list's rows; Home and End go to its ends.
    const row = e.target.closest?.('.bm-list .bm-row')
    if (row && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const rows = [...this.list.querySelectorAll('.bm-row')]
      const at = rows.indexOf(row)
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : at + (e.key === 'ArrowDown' ? 1 : -1)
      if (to < 0) this.find.focus()
      else rows[Math.min(to, rows.length - 1)]?.focus()
      e.preventDefault()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && (this.editing === 'edit' || this.editing === 'new')) { e.preventDefault(); return this._save() }
    // Enter in a one-line field does not save the note by surprise: in the title it goes on to the text.
    if (e.key === 'Enter' && e.target.matches?.('.bm-editor input')) {
      e.preventDefault()
      if (e.target.name === 'title' && this.editing === 'new') this.note.querySelector('[name="text"]')?.focus()
    }
  }

  // ── the note beside the view ───────────────────────────────────────────────────────

  /** Show the panel beside the view; the brain holds still while something is read in it. */
  _panel(kind) {
    this.editing = kind
    this._ask = null
    this.note.hidden = false
    this.note.dataset.kind = kind
    this.el.classList.add('reading')
    this.el.classList.toggle('writing', kind === 'edit' || kind === 'new')
    this.field?.rest(true)
  }

  /** The panel's head: a way back (where the note covers the view), the title and a line under it, and a way out. */
  _noteHead(title, line, extra = '') {
    return `<header class="col-head bm-note-head">
        <button type="button" class="btn icon ghost back" data-act="close-note" title="Back to the notes" aria-label="Back to the notes">${ICON.back}</button>
        <div><h2>${title}</h2><p>${line}</p></div>
        ${extra}<button type="button" class="btn icon ghost bm-close" data-act="close-note" title="Close (Esc)" aria-label="Close the note">${ICON.close}</button>
      </header>`
  }

  /** Open a note's text on the side, and turn the brain to it. */
  open(id) {
    if (this._dirty()) return this._leave(() => this.open(id))
    return this._openNow(id)
  }

  async _openNow(id) {
    const moved = this.chosen !== id
    this.chosen = id
    this._open = null
    this._panel('read')
    this.note.innerHTML = `${this._noteHead('&nbsp;', '')}<div class="sheet-body">${SKELETON}</div>`
    this._draw()
    if (moved) this.field?.focus(id)
    // Where the note covers the view, the keyboard goes with it.
    if (getComputedStyle(this.view).display === 'none') this.note.querySelector('.back')?.focus()
    try {
      const res = await fetch(`/api/studio/brain/note?id=${encodeURIComponent(id)}`, { headers: { accept: 'application/json' } })
      const n = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(n.error || `The note answered ${res.status}`)
      if (this.chosen !== id || this.editing !== 'read') return
      this._read(n)
    } catch (err) {
      if (this.chosen !== id) return
      this.note.innerHTML = `${this._noteHead('This note could not be read', '')}<div class="sheet-body"><p class="none err">${esc(err.message)}</p><div class="acts"><button type="button" class="btn" data-note="${esc(id)}">Try again</button></div></div>`
    }
  }

  /** The note as it is read: what it is, where it stands, its text, and the notes it is tied to. */
  _read(n) {
    this._open = n
    this._panel('read')
    const brain = this.brain
    const byId = new Map(brain.notes.map((x) => [x.id, x]))
    const title = (x) => byId.get(x)?.title || x
    const area = brain.areas.find((a) => a.id === n.area)
    // [[links]] in the text become buttons to the note they name.
    const body = markdown(n.text.replace(/^#\s+.*\n?/, '').replace(/\[\[([^\]|#]+)(?:[#|]([^\]]*))?\]\]/g, (_, t, label) => `⟦${t.trim()}⟧${label ? `⟪${label}⟫` : ''}`))
      .replace(/⟦([^⟧]+)⟧(?:⟪([^⟫]*)⟫)?/g, (_, t, label) => {
        const to = byId.get(t) || brain.notes.find((x) => x.id.toLowerCase() === t.toLowerCase())
        return to ? `<button type="button" class="link bm-wl" data-note="${esc(to.id)}">${esc(label || to.title)}</button>` : `<span class="bm-wl missing" title="No note by this name">${esc(label || t)}</span>`
      })
    const backs = brain.notes.filter((x) => x.links.includes(n.id)).map((x) => x.id)
    const group = (word, ids) => { const rows = ids.map((x) => byId.get(x)).filter(Boolean); return rows.length ? `<h4>${word}</h4><ul class="bm-rows">${rows.map((x) => `<li>${this._row(x)}</li>`).join('')}</ul>` : '' }
    // Each tied note is listed once, under the tie that says most; what replaced this note is said above its text.
    const once = new Set([n.id, ...n.supersededBy])
    const fresh = (ids) => ids.filter((x) => !once.has(x) && once.add(x))
    const ties = group('Replaces', fresh(n.supersedes)) + group('Links to', fresh(n.links)) + group('Named by', fresh(backs))
    const status = n.status === 'superseded' ? `<span class="chip" title="${esc(DESCRIBE.engram.Replaced)}">Superseded</span>` : n.status && n.status !== 'accepted' ? `<span class="chip">${esc(STATUS_WORD[n.status] || cap(n.status))}</span>` : ''
    const chips = `${this._saved === n.id ? '<span class="chip go bm-saved">Saved</span>' : ''}${status}${n.imported ? `<span class="chip warn" title="${esc(DESCRIBE.engram['To review'])}">To review</span>` : ''}${n.private ? '<span class="chip plain" title="Kept from free models">Private</span>' : ''}${n.pinned ? '<span class="chip plain" title="Named in the index">In the index</span>' : ''}`
    this._saved = ''
    const line = `<span class="bm-in" style="--ink:${this._inkOf(n.area)}"><i class="bm-dot"></i>${esc(area?.name || n.area)}</span><span>${esc(KIND_WORD[n.kind] || 'Note')}</span><time datetime="${esc(n.date)}">${said(dayOf(n.date))}</time>`
    this.note.innerHTML = `${this._noteHead(esc(n.title), line, `<button type="button" class="btn bm-edit-btn" data-act="edit-note">${ICON.edit}<span>Edit</span></button>`)}
      <div class="sheet-body bm-read">
        ${chips ? `<p class="bm-chips">${chips}</p>` : ''}
        ${n.supersededBy.length ? `<p class="banner bm-replaced"><span>A newer note replaced this one: ${n.supersededBy.map((x) => `<button type="button" class="link" data-note="${esc(x)}">${esc(title(x))}</button>`).join(', ')}</span></p>` : ''}
        <div class="said bm-text">${body || '<p class="dim">This note has no text yet.</p>'}</div>
        ${ties ? `<section class="bm-ties"><h3>Linked notes</h3>${ties}</section>` : ''}
        <p class="meta bm-file"><code>${esc(n.path)}</code><span>${plural(n.words ?? 0, 'word')}</span></p>
      </div>`
    this.note.querySelector('.sheet-body').scrollTop = 0
    if (getComputedStyle(this.view).display === 'none') this.note.querySelector('.back')?.focus()
  }

  /** The bar at the foot of an editor: where the edit stands, a way out, and Save. */
  _editFoot() {
    return `<footer class="bm-edit-foot">
        <p class="bm-edit-said" role="status" aria-live="polite"></p>
        <span class="hint bm-keys"><kbd>Ctrl</kbd> <kbd>S</kbd> saves</span>
        <button type="button" class="btn" data-act="cancel-edit">Cancel</button>
        <button type="submit" class="btn primary" data-act="save-note" form="bm-form" disabled>Save note</button>
      </footer>
      <footer class="sheet-confirm" hidden role="alertdialog" aria-live="assertive">
        <p><b>Leave without saving?</b> What you changed in this note is lost.</p>
        <button type="button" class="btn ghost" data-act="stay">Keep editing</button>
        <button type="button" class="btn primary" data-act="leave">Leave without saving</button>
      </footer>`
  }

  /** The note in an editor: its title and frontmatter as fields, its text as markdown. */
  _edit() {
    const n = this._open
    if (!n) return
    const p = noteParts(n.raw)
    const f = p.fields
    const byFolder = n.private && f.private !== true
    this._was = {
      title: p.title ?? n.title, type: n.kind, status: n.status, date: n.date,
      area: f.area ?? '', tags: f.tags ?? '', supersededBy: f.supersededBy ?? '', supersedes: f.supersedes ?? '',
      source: f.source ?? '', private: f.private === true, other: f.other, text: p.text,
    }
    const w = this._was
    const option = (value, word, now) => `<option value="${esc(value)}"${value === now ? ' selected' : ''}>${esc(word)}</option>`
    const statuses = [...new Set(['accepted', 'superseded', 'unsorted', w.status].filter(Boolean))]
    const area = this.brain.areas.find((a) => a.id === n.area)
    // What the fold holds, said on its own line while it is shut: the fields that are filled, or what is in there.
    const filled = [w.supersededBy && 'replaced by', w.supersedes && 'replaces', w.source && `source ${w.source}`, (w.private || byFolder) && 'private', w.other && 'other lines'].filter(Boolean)
    const inFold = filled.length ? `Filled in: ${filled.join(', ')}` : 'Replaced by, replaces, source, private'
    this._panel('edit')
    this.note.innerHTML = `${this._noteHead(esc(w.title), `<span>Editing</span><code>${esc(n.path)}</code>`)}
      <form class="sheet-body bm-editor" id="bm-form" novalidate>
        <p class="banner bad bm-failed" role="alert" hidden></p>
        <label class="stack">Title<input name="title" required maxlength="160" autocomplete="off" value="${esc(w.title)}"></label>
        <div class="bm-fields three">
          <label class="stack">Kind<select name="type">${Object.entries(KIND_WORD).map(([k, word]) => option(k, word, w.type)).join('')}</select></label>
          <label class="stack">Status<select name="status">${statuses.map((s) => option(s, STATUS_WORD[s] || cap(s), w.status)).join('')}</select></label>
          <label class="stack">Date<input name="date" type="date" required value="${esc(w.date)}"></label>
        </div>
        <div class="bm-fields two">
          <label class="stack">Area word<input name="area" autocomplete="off" spellcheck="false" placeholder="writing" value="${esc(w.area)}"></label>
          <label class="stack">Tags<input name="tags" autocomplete="off" spellcheck="false" placeholder="shop, releases" value="${esc(w.tags)}"></label>
          <p class="hint">The area word and the tags (commas between them) decide where the note is filed. It is in ${esc(area?.name || n.area)} now.</p>
        </div>
        <details class="bm-more">
          <summary>More fields<small>${esc(inFold)}</small></summary>
          <div class="bm-fields two">
            <label class="stack">Replaced by<input name="supersededBy" list="bm-ids" autocomplete="off" spellcheck="false" placeholder="The newer note's file name" value="${esc(w.supersededBy)}"></label>
            <label class="stack">Replaces<input name="supersedes" list="bm-ids" autocomplete="off" spellcheck="false" placeholder="The older note's file name" value="${esc(w.supersedes)}"></label>
          </div>
          <div class="bm-fields two">
            <label class="stack">Source<input name="source" autocomplete="off" spellcheck="false" value="${esc(w.source)}"><span class="hint">A note whose source is “imported” waits for review.</span></label>
            <div class="field bm-private"><span id="bm-private-name">Private</span><label><input class="toggle" type="checkbox" name="private" aria-labelledby="bm-private-name"${w.private || byFolder ? ' checked' : ''}${byFolder ? ' disabled' : ''}><span class="hint">${byFolder ? `Always: it is in ${esc(n.folder)}/.` : 'Kept from free models.'}</span></label></div>
          </div>
          <label class="stack">Other frontmatter<textarea name="other" class="bm-raw" rows="2" spellcheck="false" placeholder="key: value">${esc(w.other)}</textarea><span class="hint">One <code>key: value</code> line each. Kept as written.</span></label>
          <datalist id="bm-ids">${[...this.brain.notes].reverse().filter((x) => x.id !== n.id).map((x) => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('')}</datalist>
        </details>
        <label class="stack bm-body">Text<textarea name="text" class="bm-md" spellcheck="true" placeholder="Markdown. [[a-note]] links to another note.">${esc(w.text)}</textarea></label>
      </form>
      ${this._editFoot()}`
    // What the fields hold as they open is what "changed" is measured from: a field that shows a value its own
    // way (a text box drops a first empty line) is not an edit.
    this._was = this._now()
    this._changed()
    const text = this.note.querySelector('[name="text"]')
    text.focus({ preventScroll: true })
    text.setSelectionRange(0, 0)
    this.note.querySelector('.sheet-body').scrollTop = 0
  }

  /** A new note: a title and its text, filed in inbox/ until it is sorted. */
  _new() {
    if (this._dirty()) return this._leave(() => this._new())
    this.chosen = ''
    this._open = null
    this._was = { title: '', text: '' }
    this._panel('new')
    this.note.innerHTML = `${this._noteHead('New note', '<span>Filed in <code>inbox/</code> until you sort it</span>')}
      <form class="sheet-body bm-editor" id="bm-form" novalidate>
        <p class="banner bad bm-failed" role="alert" hidden></p>
        <label class="stack">Title<input name="title" required maxlength="120" autocomplete="off" placeholder="What was decided"></label>
        <label class="stack bm-body">Text<textarea name="text" class="bm-md" spellcheck="true" placeholder="The decision or the preference, and why."></textarea></label>
      </form>
      ${this._editFoot()}`
    this._changed()
    this._draw()
    this.note.querySelector('[name="title"]').focus()
  }

  /** What the editor's fields hold now, in the same shape as what it opened with. */
  _now() {
    const form = this.note.querySelector('.bm-editor')
    if (!form || !this._was) return null
    const now = {}
    for (const key of Object.keys(this._was)) {
      const el = form.elements[key]
      if (!el) { now[key] = this._was[key]; continue }
      now[key] = el.type === 'checkbox' ? (el.disabled ? this._was[key] : el.checked) : key === 'text' || key === 'other' ? el.value.replace(/\r\n?/g, '\n').replace(/\s+$/, '') : el.value.trim()
    }
    return now
  }

  /** Does the page hold an edit that is not saved? For the frame, should it want to ask before leaving Engram. */
  get dirty() {
    return this._dirty()
  }

  /** Does the editor hold something that is not saved? */
  _dirty() {
    if (this.editing !== 'edit' && this.editing !== 'new') return false
    const now = this._now()
    return Boolean(now) && Object.keys(fieldChanges(this._was, now)).length > 0
  }

  /** Something was typed: the foot says the edit is not saved, the head follows the title, the text grows. */
  _changed() {
    if (this.editing !== 'edit' && this.editing !== 'new') return
    const dirty = this._dirty()
    const saidEl = this.note.querySelector('.bm-edit-said')
    const save = this.note.querySelector('[data-act="save-note"]')
    if (save && !this._saving) save.disabled = !dirty
    if (saidEl && !this._saving) saidEl.innerHTML = dirty ? '<span class="chip warn">Not saved</span>' : this.editing === 'edit' ? '<span class="dim">No changes</span>' : ''
    const title = this.note.querySelector('[name="title"]')?.value.trim()
    const head = this.note.querySelector('.bm-note-head h2')
    if (head && this.editing === 'edit') head.textContent = title || this._was.title
    this._grow()
  }

  /** The text field is as tall as its text, so the panel scrolls as one page and nothing scrolls inside it. */
  _grow() {
    for (const area of this.note.querySelectorAll('textarea')) {
      const body = area.closest('.sheet-body')
      const top = body?.scrollTop
      area.style.minHeight = ''
      area.style.minHeight = `${area.scrollHeight + 2}px`
      if (body) body.scrollTop = top
    }
  }

  _fail(message) {
    const failed = this.note.querySelector('.bm-failed')
    if (!failed) return
    failed.hidden = !message
    failed.textContent = message || ''
    if (message) this.note.querySelector('.sheet-body').scrollTop = 0
  }

  async _save() {
    if (this._saving || (this.editing !== 'edit' && this.editing !== 'new')) return
    const form = this.note.querySelector('.bm-editor')
    const now = this._now()
    if (!form || !now) return
    const changes = fieldChanges(this._was, now)
    if (!Object.keys(changes).length) return
    if (!now.title) { this._fail('Give the note a title.'); form.elements.title.focus(); return }
    if (this.editing === 'edit' && !/^\d{4}-\d{2}-\d{2}$/.test(now.date)) { this._fail('Give the note a date.'); form.elements.date.focus(); return }
    const n = this._open
    const fresh = this.editing === 'new'
    const saidEl = this.note.querySelector('.bm-edit-said')
    const save = this.note.querySelector('[data-act="save-note"]')
    this._saving = true
    this._fail('')
    save.disabled = true
    save.classList.add('busy')
    saidEl.innerHTML = '<span class="dim">Saving</span>'
    try {
      const res = await fetch(fresh ? '/api/studio/brain/new' : '/api/studio/brain/note', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(fresh ? { title: now.title, text: now.text } : { id: n.id, text: noteText(n.raw, changes), version: n.version }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'The note could not be saved.')
      // Saved: the editor has nothing left to lose, the notes are read again, and the note is shown as it now stands.
      this._was = now
      this.editing = 'read'
      this._open = null
      this._saved = body.id || n?.id
      await this._reload()
      this._saving = false
      this._openNow(this._saved)
    } catch (err) {
      this._saving = false
      save.classList.remove('busy')
      this._fail(err.message === 'Failed to fetch' ? 'The note could not be saved: the page cannot reach Botyard. Your text is still here; try again.' : err.message)
      this._changed()
    }
  }

  /** Do `next` at once, or ask first when it would throw away an edit. */
  _leave(next) {
    if (!this._dirty()) return next()
    this._ask = next
    const bar = this.note.querySelector('.sheet-confirm')
    this.note.classList.add('asking')
    bar.hidden = false
    bar.querySelector('[data-act="stay"]').focus()
  }

  _answer(leave) {
    const next = this._ask
    this._ask = null
    this.note.classList.remove('asking')
    const bar = this.note.querySelector('.sheet-confirm')
    if (bar) bar.hidden = true
    if (!leave) { this.note.querySelector('.bm-editor [name="text"]')?.focus({ preventScroll: true }); return }
    this.editing = 'read'
    next?.()
  }

  close() {
    if (this._dirty()) return this._leave(() => this._shut())
    this._shut()
  }

  _shut() {
    const was = this.chosen
    this.chosen = ''
    this._open = null
    this._was = null
    this._ask = null
    this.editing = ''
    this.note.hidden = true
    this.note.innerHTML = ''
    this.el.classList.remove('reading', 'writing')
    this.field?.rest(false)
    this._draw()
    // The keyboard goes back to the row it came from.
    if (was && this.mode === 'list') [...this.list.querySelectorAll('.bm-row')].find((b) => b.dataset.note === was)?.focus()
  }
}
