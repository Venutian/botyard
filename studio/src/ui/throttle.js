/**
 * The top bar's throttle (PC load) control: a radio group of six paces (Sprint, Run, Jog, Walk, Crawl, Stop),
 * a state line, and a small popover to set Day and Night apart. Pure HTML from the state, so it is
 * tested in Node; `mountThrottle` wires it to the server's /api/studio/throttle.
 * Stop is the only level that asks first, and while it holds the control offers Resume.
 * A yard with no throttle tool (the server answers `configured: false`) shows no control at all.
 */

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

export const LEVELS = ['sprint', 'run', 'jog', 'walk', 'crawl', 'stop']
export const NAMES = { sprint: 'Sprint', run: 'Run', jog: 'Jog', walk: 'Walk', crawl: 'Crawl', stop: 'Stop' }
export const UNKNOWN = "Pace unknown: can't read the setting"
export const CONFIRM = 'Pause all heavy work and stop new builds? The lead bot and checks keep running. You can resume any time.'
const STOP = '<svg class="ld-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>'
// What each level means comes from the server (`about`, studio/server/lib/throttle.mjs SAYS), the one source the phone reads too.
const hint = (state, id) => {
  const a = (state?.about || []).find((x) => x.id === id)
  return a ? [a.says, a.numbers].filter(Boolean).join('. ') : NAMES[id]
}

/** The buttons and the state line. `ui` is `{ confirming, busy, error }`. */
export function throttleHtml(state, ui = {}) {
  const now = state?.now || ''
  const full = now === 'stop'
  // The line says what the buttons cannot: Stop's paused jobs, a day and night set apart, or what went wrong.
  const unknown = !now
  // The line always says the pace and what it means; an unreadable setting says so, in amber, never a blank.
  const line = unknown ? UNKNOWN : state?.line || NAMES[now]
  const seg = LEVELS.map((id) => {
    const on = id === now
    return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on || (!now && id === 'run') ? 0 : -1}" class="ld-seg ld-${id}${on ? ' on' : ''}" data-level="${id}" title="${esc(hint(state, id))}"${ui.busy ? ' aria-disabled="true"' : ''}>${id === 'stop' ? STOP : ''}<span>${NAMES[id]}</span></button>`
  }).join('')
  const resume = full ? '<button type="button" class="ld-resume" data-act="load-resume">Resume</button>' : ''
  return `<span class="ld-label" id="ld-label" title="${esc(state?.labelSays || '')}">${esc(state?.label || 'Pace')}</span>
<div class="ld-group${full ? ' is-full' : ''}" role="radiogroup" aria-labelledby="ld-label">${seg}</div>
${resume}<button type="button" class="ld-more" data-act="load-more" aria-expanded="${Boolean(ui.more)}" aria-controls="ld-pop" title="Set day and night apart" aria-label="Day and night settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg></button>
<span class="ld-line${unknown ? ' ld-unknown' : ''}" role="status" aria-live="polite" title="${esc(ui.error || line)}">${esc(ui.error || line)}</span>
`
}

/** The popover and the question, drawn outside the bar (which clips) in their own layer. */
export function throttleLayerHtml(state, ui = {}) {
  const scope = ui.scope || 'both'
  const scopes = [['both', 'Day and night'], ['day', 'Day only'], ['night', 'Night only']]
    .map(([id, name]) => `<label class="ld-scope"><input type="radio" name="ld-scope" value="${id}"${scope === id ? ' checked' : ''}> ${name}</label>`).join('')
  const split = state?.day && state?.night ? `Day: ${esc(NAMES[state.day] || state.day)}. Night: ${esc(NAMES[state.night] || state.night)}.` : ''
  const confirm = ui.confirming
    ? `<div class="ld-confirm panel" role="alertdialog" aria-label="Stop: pause heavy work"><p>${CONFIRM}</p><div class="ld-acts"><button type="button" class="btn primary" data-act="load-full-yes">Pause all</button><button type="button" class="btn ghost" data-act="load-full-no">Cancel</button></div></div>`
    : ''
  // Every pace with what it means, for a bar too narrow to show all six and for anyone who wants the words.
  const now = state?.now || ''
  const levels = LEVELS.map((id) => {
    const a = (state?.about || []).find((x) => x.id === id)
    const what = a ? [a.says, a.numbers].filter(Boolean).join('. ') : ''
    return `<button type="button" class="ld-opt ld-${id}${id === now ? ' on' : ''}" data-level="${id}" aria-pressed="${id === now}"${ui.busy ? ' aria-disabled="true"' : ''}><b>${id === 'stop' ? STOP : ''}${NAMES[id]}</b>${what ? `<small>${esc(what.replace(new RegExp(`^${NAMES[id]}: `), ''))}</small>` : ''}</button>`
  }).join('')
  return `<div class="ld-pop panel" id="ld-pop" role="dialog" aria-label="Day and night load"${ui.more ? '' : ' hidden'}><div class="ld-opts" role="group" aria-label="Pace">${levels}</div><p>${split}</p><fieldset><legend>A press sets</legend>${scopes}</fieldset></div>${confirm}`
}

/** Wire the control into `host`. `call(url, payload)` talks to the server. Returns `{ refresh, destroy }`. */
export function mountThrottle(host, { call, layer = host, every = 30_000 } = {}) {
  const ui = { scope: 'both', more: false, confirming: false, busy: false, error: '' }
  let state = null
  let timer = 0
  let before = 'run'
  const draw = () => {
    // Hidden until the server says this yard has a throttle tool, so a yard without one never sees it.
    const shown = state?.configured === true
    host.hidden = !shown; layer.hidden = !shown
    if (!shown) { host.innerHTML = ''; layer.innerHTML = ''; return }
    host.innerHTML = throttleHtml(state, ui); host.dataset.now = state?.now || ''
    layer.innerHTML = throttleLayerHtml(state, ui)
    const at = host.getBoundingClientRect(); const home = (layer.offsetParent || document.body).getBoundingClientRect()
    layer.style.top = `${Math.round(at.bottom - home.top + 10)}px`
    layer.style.right = `${Math.max(8, Math.round(home.right - at.right))}px`
  }
  const refresh = async () => {
    try { state = await call('/api/studio/throttle'); ui.error = '' } catch (err) {
      if (state && !state.unknown) ui.error = err.message || 'The load could not be read'
      else { state = { configured: true, now: '', unknown: true, line: UNKNOWN }; ui.error = '' }
    }
    draw()
  }
  const set = async (level) => {
    if (ui.busy) return
    if (state?.now && state.now !== 'stop') before = state.now
    ui.busy = true; ui.confirming = false; draw()
    try { state = await call('/api/studio/throttle', { level, scope: ui.scope }); ui.error = '' } catch (err) { ui.error = err.message || 'The load could not be set' }
    ui.busy = false; draw()
    host.querySelector('.ld-seg.on')?.focus()
  }
  const onClick = (e) => {
    // A pace is pressed in the bar (a segment) or in the list under it (an option); nothing else names a level.
    const seg = e.target.closest('.ld-seg[data-level]')
    const opt = e.target.closest('.ld-opt[data-level]')
    const level = (seg || opt)?.dataset.level
    // The pace in force, pressed again in the bar: it changes nothing, so it opens the list of paces instead.
    if (seg && level === state?.now && level !== 'stop') { ui.more = !ui.more; return draw() }
    if (opt && level === state?.now) return
    if (level) { ui.more = false; return level === 'stop' && state?.now !== 'stop' ? (ui.confirming = true, draw()) : set(level) }
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'load-full-yes') return set('stop')
    if (act === 'load-full-no') { ui.confirming = false; draw() }
    if (act === 'load-resume') return set(before)
    if (act === 'load-more') { ui.more = !ui.more; draw() }
  }
  host.addEventListener('click', onClick)
  if (layer !== host) layer.addEventListener('click', onClick)
  layer.addEventListener('change', (e) => { if (e.target.name === 'ld-scope') ui.scope = e.target.value })
  const onKey = (e) => {
    if (e.key === 'Escape' && (ui.more || ui.confirming)) { ui.more = ui.confirming = false; draw(); return }
    const i = LEVELS.indexOf(e.target.closest?.('.ld-seg[data-level]')?.dataset.level)
    if (i < 0 || !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const next = LEVELS[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : LEVELS.length - 1)) % LEVELS.length]
    host.querySelector(`[data-level="${next}"]`)?.focus()
  }
  host.addEventListener('keydown', onKey)
  if (layer !== host) layer.addEventListener('keydown', onKey)
  draw()
  refresh()
  timer = setInterval(refresh, every)
  return { refresh, close: () => { if (ui.more || ui.confirming) { ui.more = ui.confirming = false; draw() } }, destroy: () => clearInterval(timer) }
}
