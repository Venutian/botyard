/**
 * The Tools screen (docs/tools.md): the yard's tools as cards by kind, and one tool's page with its form, its Run
 * button, the output as it comes, the results (pictures, video and sound in place, files to open or save) and
 * its earlier runs. Everything shown is what the server sent (server/lib/tools.mjs); the server checks every
 * input again, so nothing here decides what may run. The styles are in pages/tools.css.
 */
import { esc, when } from './studio-crew.js'
import { swapIn } from './studio-status.js'

const API = '/api/studio/tools'
const POLL_MS = 1000
const STATE = { running: ['Running', 'look'], done: ['Done', 'go'], failed: ['Failed', 'bad'], stopped: ['Stopped', 'warn'], over: ['Over its time limit', 'bad'] }
const weight = (n) => (n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.max(n ? 1 : 0, Math.round(n / 1024))} KB`)
const stateChip = (state) => { const [word, tone] = STATE[state] || [state, '']; return `<span class="chip ${tone}">${esc(word)}</span>` }
/** How long a run took, or has taken so far. */
const took = (run, now = Date.now()) => { const s = Math.max(0, Math.round(((run.endedAt || now) - run.at) / 1000)); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h` }

/** The chips that say what kind of tool it is, the same on a card and on its page. */
function chipsOf(tool) {
  const out = []
  if (tool.running?.length) out.push('<span class="chip look">Running</span>')
  if (tool.blocked === 'outside') out.push('<span class="chip warn">Not run from here</span>')
  else if (tool.blocked === 'missing') out.push('<span class="chip">Not on this computer</span>')
  if (tool.reads) out.push('<span class="chip plain">Only reads</span>')
  if (tool.heavy) out.push(`<span class="chip plain" title="${tool.queued ? 'It waits its turn in the heavy-job queue, so the computer stays usable' : 'It takes a lot of the computer while it runs'}">Heavy</span>`)
  return out.join('')
}

/** What a card says about its last run, in one line. */
function lastLine(tool) {
  const run = tool.last
  if (!run) return 'Not run yet'
  const [word] = STATE[run.state] || [run.state]
  return `${word} ${when(run.endedAt || run.at)}${run.results ? `, ${run.results} ${run.results === 1 ? 'file' : 'files'}` : ''}`
}

const cardHtml = (tool) => `<li><button class="card tool-card${tool.runnable ? '' : ' off'}" type="button" data-act="tool-open" data-id="${esc(tool.id)}" data-words="${esc(`${tool.name} ${tool.does} ${tool.kind}`.toLowerCase())}">
  <span class="tool-top"><strong>${esc(tool.name)}</strong><span class="tool-chips">${chipsOf(tool)}</span></span>
  <span class="tool-does">${esc(tool.does)}</span>
  <small>${esc(lastLine(tool))}</small>
</button></li>`

/** The runs table: when, which tool, who started it, how it ended. */
function runsHtml(runs, { tool = false } = {}) {
  if (!runs.length) return `<p class="none">${tool ? 'This tool has not been run yet.' : 'No tool has been run yet. Pick one above.'}</p>`
  return `<div class="grid-wrap"><table class="grid tool-runs"><thead><tr><th>When</th>${tool ? '' : '<th>Tool</th>'}<th>Started by</th><th>How it ended</th><th class="n">Files</th></tr></thead><tbody>${runs.map((run) => `<tr class="go-row" tabindex="0" data-act="tool-show-run" data-id="${esc(run.tool)}" data-run="${esc(run.id)}">
    <td class="t">${esc(when(run.at))}</td>${tool ? '' : `<td>${esc(run.name)}</td>`}<td>${esc(run.by)}</td><td>${stateChip(run.state)}${run.says ? ` <small>${esc(run.says)}</small>` : ''}</td><td class="n">${run.results || ''}</td></tr>`).join('')}</tbody></table></div>`
}

/** The whole Tools screen: a search box, the cards by kind, the last runs. */
export function toolsScreen(data) {
  const count = data.tools.length
  const bar = `<div class="page-bar"><label class="tool-search"><span class="sr-only">Find a tool</span><input type="search" data-tools-search placeholder="Find a tool" autocomplete="off" spellcheck="false"></label><span>${count} ${count === 1 ? 'tool' : 'tools'}${data.heavy ? '. Heavy ones wait their turn in the heavy-job queue' : ''}</span></div>`
  const problems = data.problems?.length ? `<div class="banner warn"><div><strong>${data.problems.length === 1 ? 'One tool file' : `${data.problems.length} tool files`} could not be read</strong><ul class="tool-problems">${data.problems.map((p) => `<li><code>${esc(p.id)}</code>: ${esc(p.why)}</li>`).join('')}</ul></div></div>` : ''
  if (!count) return `${bar}${problems}<p class="none">This yard has no tools. Add one as a folder with a tool.json in <code>${esc(data.home || '')}</code>.</p>`
  const groups = data.kinds.map((kind) => {
    const cards = data.tools.filter((tool) => tool.kind === kind.id)
    return `<section class="tool-group" data-kind="${esc(kind.id)}"><h3>${esc(kind.name)} <small>${cards.length}</small></h3><ul class="tool-cards">${cards.map(cardHtml).join('')}</ul></section>`
  }).join('')
  return `${bar}${problems}${groups}<p class="none tool-nomatch" hidden>No tool matches. Try a shorter word.</p><h3>Last runs</h3>${runsHtml(data.runs || [])}`
}

/** A picked path as the form shows it: the name first, the folder it sits in after, so a long path never hides the name. */
export function pickedHtml(value, what = 'file') {
  if (!value) return `<span class="tool-unpicked">No ${what} picked</span>`
  const parts = String(value).split(/[\\/]/).filter(Boolean)
  const name = parts.pop() || String(value)
  return `<strong>${esc(name)}</strong>${parts.length ? ` <small>in ${esc(parts.slice(-2).join('/'))}</small>` : ''}`
}

/** One input of a tool's form, with what was typed before when the page is drawn again. */
export function inputHtml(input, kept) {
  const has = kept && Object.prototype.hasOwnProperty.call(kept, input.name)
  const value = has ? kept[input.name] : input.default
  const hint = input.hint ? `<span class="hint">${esc(input.hint)}</span>` : ''
  const name = `name="${esc(input.name)}"`
  const need = input.required ? ' <span class="tool-need">(needed)</span>' : ''
  if (input.type === 'toggle') return `<label class="row tool-toggle"><span class="label">${esc(input.label)}${hint}</span><input class="toggle" type="checkbox" ${name}${value ? ' checked' : ''}></label>`
  if (input.type === 'choice') return `<label class="stack">${esc(input.label)}${need}<select ${name}>${input.required || input.default !== undefined ? '' : '<option value="">Not set</option>'}${input.options.map((o) => `<option value="${esc(o.value)}"${String(value ?? '') === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>${hint}</label>`
  if (input.type === 'number') return `<label class="stack">${esc(input.label)}${need}<input type="number" inputmode="decimal" ${name} value="${esc(value ?? '')}"${input.min !== undefined ? ` min="${input.min}"` : ''}${input.max !== undefined ? ` max="${input.max}"` : ''} step="${input.step ?? (input.whole ? 1 : 'any')}">${hint}</label>`
  if (input.type === 'file') {
    const what = input.folder ? 'folder' : 'file'
    return `<div class="field tool-file" data-input="${esc(input.name)}" data-what="${what}"><span>${esc(input.label)}${need}</span>
      <div class="tool-file-row"><input type="hidden" ${name} value="${esc(value ?? '')}"><span class="tool-picked" title="${esc(value ?? '')}">${pickedHtml(value, what)}</span><button class="btn small" type="button" data-act="tool-pick" data-input="${esc(input.name)}">Pick a ${what}</button></div>
      ${hint}<div class="tool-picker" hidden></div></div>`
  }
  if (input.lines) return `<label class="stack">${esc(input.label)}${need}<textarea ${name} rows="4" maxlength="${input.max}">${esc(value ?? '')}</textarea>${hint}</label>`
  return `<label class="stack">${esc(input.label)}${need}<input type="text" ${name} value="${esc(value ?? '')}" maxlength="${input.max}" autocomplete="off">${hint}</label>`
}

/** The picker under a file input: the yard's folders, or what is in one. */
export function pickerHtml(listing, input) {
  const rows = listing.entries.map((e) => `<li><button class="link" type="button" data-act="${e.folder ? 'tool-pick-go' : 'tool-pick-take'}" data-input="${esc(input.name)}" data-path="${esc(e.path)}">${e.folder ? '<span class="tool-dir" aria-hidden="true">▸</span>' : ''}${esc(e.name)}${e.folder ? '/' : ''}</button>${e.folder ? '' : `<small>${weight(e.size)}</small>`}</li>`).join('')
  const head = listing.at
    ? `<div class="tool-picker-head"><button class="btn small ghost" type="button" data-act="tool-pick-go" data-input="${esc(input.name)}" data-path="${esc(listing.up || '')}">Up</button><code title="${esc(listing.at)}">${esc(listing.name || listing.at)}</code>${input.folder ? `<button class="btn small" type="button" data-act="tool-pick-take" data-input="${esc(input.name)}" data-path="${esc(listing.at)}">Use this folder</button>` : ''}</div>`
    : '<div class="tool-picker-head"><span>The yard\'s folders</span></div>'
  const none = listing.at ? `Nothing here to pick${input.accept?.length ? ` (it takes ${input.accept.map((x) => `.${x}`).join(', ')})` : ''}.` : 'This yard has no folders to pick from yet. Add a project, or list a folder in config/tools.json.'
  return `${head}${rows ? `<ul class="tool-picker-list">${rows}</ul>` : `<p class="none bare">${none}</p>`}${listing.cut ? '<p class="hint">Only the first 400 are listed.</p>' : ''}`
}

/** One tool's page: what it is, its form, Run, where the run shows, and its earlier runs. */
export function toolScreen(tool, { kept = {}, runs = [] } = {}) {
  const facts = [tool.own ? 'One of this yard\'s own tools' : 'Comes with Botyard', `Stops after ${tool.limit}`, tool.many ? '' : 'One run at a time'].filter(Boolean).join(' · ')
  const why = tool.runnable ? '' : `<div class="banner ${tool.blocked === 'outside' ? 'warn' : ''}"><div>${esc(tool.why)}</div></div>`
  const form = tool.inputs.length ? `<form class="fields tool-form" data-tool-form novalidate>${tool.inputs.map((input) => inputHtml(input, kept)).join('')}</form>` : '<p class="hint">This tool takes no inputs.</p>'
  return `<div class="tool" data-tool="${esc(tool.id)}">
    <p class="meta">${chipsOf(tool) ? `<span class="tool-chips">${chipsOf(tool)}</span>` : ''}<span>${esc(facts)}</span></p>
    ${tool.note ? `<p class="hint">${esc(tool.note)}</p>` : ''}${why}${form}
    <div class="tool-go"><button class="btn primary" type="button" data-act="tool-run"${tool.runnable ? '' : ' disabled'}>Run</button><button class="btn" type="button" data-act="tool-stop" hidden>Stop</button><span class="tool-state" role="status"></span></div>
    <p class="none err tool-error" hidden></p>
    <section class="tool-run" hidden>
      <h3>${tool.answer ? 'Result' : 'Output'}</h3><pre class="tool-out" tabindex="0" aria-label="What the tool printed"></pre>
      <div class="tool-results"></div>
    </section>
    <h3>Earlier runs</h3><div class="tool-earlier">${runsHtml(runs, { tool: true })}</div>
  </div>`
}

/** A run's results: pictures, video and sound in place; text to open; anything else to save. */
export function resultsHtml(run, { answer = false, api = API } = {}) {
  const list = run.results || []
  if (!list.length) return run.state === 'running' || answer ? '' : '<p class="none">It made no files.</p>'
  const url = (r, download) => `${api}/file?run=${encodeURIComponent(run.id)}&n=${r.n}${download ? '&download=1' : ''}`
  const one = (r) => {
    const cap = `<figcaption><span title="${esc(r.path)}">${esc(r.name)}</span><small>${weight(r.size)}</small><a href="${url(r, true)}" download="${esc(r.name)}">Save</a></figcaption>`
    if (r.show === 'picture') return `<figure class="tool-result pic"><a href="${url(r)}" target="_blank" rel="noopener"><img src="${url(r)}" alt="${esc(r.name)}" loading="lazy"></a>${cap}</figure>`
    if (r.show === 'video') return `<figure class="tool-result vid"><video src="${url(r)}" controls preload="metadata" playsinline></video>${cap}</figure>`
    if (r.show === 'sound') return `<figure class="tool-result snd"><audio src="${url(r)}" controls preload="none"></audio>${cap}</figure>`
    return `<figure class="tool-result doc">${r.show === 'text' ? `<a class="btn small" href="${url(r)}" target="_blank" rel="noopener">Open</a>` : ''}${cap}</figure>`
  }
  return `<h3>Files <small>${list.length}</small></h3><div class="tool-result-list">${list.map(one).join('')}</div>${run.folderShown ? `<p class="hint">Kept in <code>${esc(run.folderShown)}</code></p>` : ''}`
}

/** What a form holds, by input: only what the manifest lists, typed as the server expects it. */
export function formValues(form, inputs) {
  const values = {}
  for (const input of inputs) {
    const el = form?.elements?.[input.name]
    if (!el) continue
    if (input.type === 'toggle') values[input.name] = Boolean(el.checked)
    else if (input.type === 'number') { if (String(el.value).trim() !== '') values[input.name] = Number(el.value) } else if (String(el.value) !== '') values[input.name] = el.value
  }
  return values
}

/** The Studio class's methods for this screen. */
export function toolsMethods({ call }) {
  return {
    async openTools() {
      const fresh = this.screen !== 'tools'
      if (fresh) this._openSheet('tools', 'Tools', 'The yard\'s tools, for you to run: pick one, fill in its form, press Run', { wide: true })
      this._reopen = () => this.openTools()
      this._toolWatch = null
      const seq = ++this._sheetSeq
      const here = () => { const col = this._colOf('tools'); return col && seq === col.seq ? col.el.querySelector('.sheet-body') : null }
      if (!here()) return
      let failed = ''
      const data = await call(API).catch((err) => { failed = err?.message || 'no answer'; return null })
      const body = here()
      if (!body) return
      if (!data) return void (body.innerHTML = `<p class="none err">The tools could not be read: ${esc(failed)}. Tools are run from the computer Botyard runs on, or from the phone app.</p>`)
      this._tools = data
      const typed = body.querySelector('[data-tools-search]')?.value || this._toolsQuery || ''
      swapIn(body, toolsScreen(data))
      const search = body.querySelector('[data-tools-search]')
      if (search && typed) { search.value = typed; this._toolsFilter(body, typed) }
      this._toolsListen()
    },

    /** Typing in the search box hides the cards that do not match; nothing is asked of the server. */
    _toolsFilter(body, text) {
      const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean)
      this._toolsQuery = text
      let shown = 0
      for (const group of body.querySelectorAll('.tool-group')) {
        let any = 0
        for (const card of group.querySelectorAll('.tool-card')) {
          const hit = words.every((word) => card.dataset.words.includes(word))
          card.parentElement.hidden = !hit
          if (hit) any += 1
        }
        group.hidden = !any
        shown += any
      }
      const none = body.querySelector('.tool-nomatch')
      if (none) none.hidden = shown > 0
    },

    /** One listener per column for what a click does not say: typing in the search box, Enter on a run's row. */
    _toolsListen() {
      for (const col of [this.cols.a, this.cols.b]) {
        if (col.el.dataset.toolsListen) continue
        col.el.dataset.toolsListen = '1'
        col.el.addEventListener('input', (e) => { if (e.target.matches?.('[data-tools-search]')) this._toolsFilter(e.target.closest('.sheet-body'), e.target.value) })
        col.el.addEventListener('submit', (e) => { if (e.target.matches?.('[data-tool-form]')) { e.preventDefault(); this._toolRun() } })
      }
    },

    /** One tool's page. `run` shows an earlier run of it. */
    async openTool(id, { run = '' } = {}) {
      if (!this._tools) this._tools = await call(API).catch(() => null)
      const tool = this._tools?.tools.find((t) => t.id === id)
      if (!tool) return void this.actions.toast('That tool is not in this yard any more', 'err')
      const body = this._openSheet('tool', tool.name, tool.does, { wide: false })
      this._reopen = () => this.openTool(id, { run: this._toolWatch?.run || '' })
      const seq = ++this._sheetSeq
      this._toolId = id
      this._toolForms = this._toolForms || {}
      body.innerHTML = toolScreen(tool, { kept: this._toolForms[id], runs: (this._tools.runs || []).filter((r) => r.tool === id) })
      this._toolsListen()
      const going = run || tool.running?.[0] || ''
      if (going) this._toolFollow(going, seq)
    },

    /** The open tool's page, if it is still the one on the sheet. */
    _toolBody(seq) {
      const col = this._colOf('tool')
      if (!col || (seq && seq !== col.seq)) return null
      return col.el.querySelector('.tool')
    },

    /** Start the open tool with what its form holds. */
    async _toolRun() {
      const page = this._toolBody()
      const tool = this._tools?.tools.find((t) => t.id === this._toolId)
      if (!page || !tool || page.querySelector('[data-act="tool-run"]').disabled) return
      const inputs = formValues(page.querySelector('[data-tool-form]'), tool.inputs)
      this._toolForms[tool.id] = inputs
      const error = page.querySelector('.tool-error')
      const button = page.querySelector('[data-act="tool-run"]')
      error.hidden = true
      button.disabled = true
      try {
        const started = await call(API, { action: 'run', tool: tool.id, inputs })
        const col = this._colOf('tool')
        this._toolFollow(started.run, col?.seq)
      } catch (err) {
        button.disabled = false
        error.textContent = err.message || 'It could not be started'
        error.hidden = false
      }
    },

    /** Show a run on the open tool's page and read it again every second while it goes. */
    _toolFollow(run, seq) {
      const watch = { run, next: 0, seq }
      this._toolWatch = watch
      const first = this._toolBody(seq)
      if (first) {
        first.querySelector('.tool-run').hidden = false
        first.querySelector('.tool-out').textContent = ''
        first.querySelector('.tool-results').innerHTML = ''
      }
      const tick = async () => {
        if (this._toolWatch !== watch) return
        const page = this._toolBody(seq)
        if (!page) return
        let view = null
        try { view = await call(`${API}/run?id=${encodeURIComponent(run)}&from=${watch.next}`) } catch (err) {
          page.querySelector('.tool-state').innerHTML = `<span class="chip bad">Could not be read</span> <small>${esc(err.message || '')}</small>`
          return
        }
        if (this._toolWatch !== watch || !page.isConnected) return
        const out = page.querySelector('.tool-out')
        if (view.text) {
          const stuck = out.scrollTop + out.clientHeight >= out.scrollHeight - 24
          out.append(view.text)
          if (stuck) out.scrollTop = out.scrollHeight
        }
        watch.next = view.next
        const going = view.run.state === 'running'
        page.querySelector('.tool-state').innerHTML = `${stateChip(view.run.state)} <small>${esc(going ? `${took(view.run)}${view.run.heavy ? ', through the heavy-job queue' : ''}` : [view.run.says, `took ${took(view.run)}`].filter(Boolean).join(', '))}</small>`
        page.querySelector('[data-act="tool-stop"]').hidden = !going
        page.querySelector('[data-act="tool-run"]').disabled = going || !this._tools?.tools.find((t) => t.id === this._toolId)?.runnable
        if (going || view.more) return void setTimeout(tick, view.more ? 0 : POLL_MS)
        if (!out.textContent) out.textContent = 'It printed nothing.'
        page.querySelector('.tool-results').innerHTML = resultsHtml({ ...view.run, folderShown: view.run.folderShown }, { answer: view.run.answer })
        // The cards and the runs table say how it ended the next time they are drawn.
        this._tools = await call(API).catch(() => this._tools)
        const earlier = page.isConnected && page.querySelector('.tool-earlier')
        if (earlier && this._tools) earlier.innerHTML = runsHtml((this._tools.runs || []).filter((one) => one.tool === this._toolId), { tool: true })
        const list = this._colOf('tools')?.el.querySelector('.sheet-body')
        if (list && this._tools) { swapIn(list, toolsScreen(this._tools)); const search = list.querySelector('[data-tools-search]'); if (search && this._toolsQuery) { search.value = this._toolsQuery; this._toolsFilter(list, this._toolsQuery) } }
      }
      tick()
    },

    /** Open, or fold away, the picker under a file input, and show a folder in it. */
    async _toolPick(name, dir) {
      const page = this._toolBody()
      const tool = this._tools?.tools.find((t) => t.id === this._toolId)
      const input = tool?.inputs.find((i) => i.name === name)
      const box = page?.querySelector(`.tool-file[data-input="${CSS.escape(name)}"] .tool-picker`)
      if (!input || !box) return
      if (dir === undefined && !box.hidden) { box.hidden = true; return }
      box.hidden = false
      if (dir === undefined) { const now = page.querySelector(`[name="${CSS.escape(name)}"]`).value; dir = this._toolDirs?.[name] ?? (now && !input.folder ? now.replace(/[\\/][^\\/]*$/, '') : now) }
      box.innerHTML = '<p class="hint">Reading…</p>'
      const ask = (at) => call(`${API}/files?dir=${encodeURIComponent(at || '')}&accept=${encodeURIComponent((input.accept || []).join(','))}${input.folder ? '&folder=1' : ''}`)
      try {
        // A folder that is gone, or was never inside the yard, falls back to the list of the yard's folders.
        const listing = await ask(dir).catch((err) => { if (!dir) throw err; return ask('') })
        this._toolDirs = { ...(this._toolDirs || {}), [name]: listing.at }
        box.innerHTML = pickerHtml(listing, input)
      } catch (err) { box.innerHTML = `<p class="none err bare">${esc(err.message || 'The folders could not be read')}</p>` }
    },

    _toolsAct(el) {
      const { act, id, run, input, path } = el.dataset
      if (act === 'tool-open') { this._go(() => this.openTool(id)); return true }
      if (act === 'tool-show-run') {
        // From the Tools list a run opens its tool's page; on a tool's own page it shows in place.
        if (this._colOf('tool') && this._toolId === id && el.closest('.tool')) { const col = this._colOf('tool'); this._toolFollow(run, col.seq); el.closest('.sheet-body').scrollTop = 0 } else this._go(() => this.openTool(id, { run }))
        return true
      }
      if (act === 'tool-run') { this._toolRun(); return true }
      if (act === 'tool-stop') {
        const watch = this._toolWatch
        if (watch) call(API, { action: 'stop', run: watch.run }).catch((err) => this.actions.toast(err.message || 'It could not be stopped', 'err'))
        return true
      }
      if (act === 'tool-pick') { this._toolPick(input); return true }
      if (act === 'tool-pick-go') { this._toolPick(input, path || ''); return true }
      if (act === 'tool-pick-take') {
        const page = this._toolBody()
        const field = page?.querySelector(`[name="${CSS.escape(input)}"]`)
        const shown = field?.parentElement.querySelector('.tool-picked')
        if (field) field.value = path
        if (shown) { shown.innerHTML = pickedHtml(path, field.closest('.tool-file').dataset.what); shown.title = path }
        const box = el.closest('.tool-picker')
        if (box) box.hidden = true
        return true
      }
      return false
    },
  }
}
