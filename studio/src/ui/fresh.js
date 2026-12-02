/**
 * A page left open keeps up with the service: after a restart on a new build, it reloads itself.
 *
 * The service's /api/health says which build it hands out (`page`, the hashed name of the entry
 * script); the page knows its own from its script tag. When they differ the page reloads, but only
 * for a build that has stood for SETTLE_MS (many merges rebuild the page each day, and a build that
 * is replaced a few minutes later is not worth a reload), and never under the owner's hands: not
 * while a field has the focus or text in it, or a dialog or question is open. It first shows a small
 * "Updated, reloading" notice with a Later button; Later keeps this page on its build until a newer
 * one appears. A page served by the dev server (no hashed name) never reloads.
 */

/** This page's own build: the hashed entry script it was loaded with, or '' (the dev server). */
export function ownBuild(doc = document) {
  const src = [...doc.querySelectorAll('script[type="module"][src]')].map((s) => s.getAttribute('src')).find((s) => /assets\/[^/]+\.js$/.test(s)) || ''
  return src.replace(/^\//, '')
}

/** Whether the owner is in the middle of something a reload would lose. */
export function busy(doc = document) {
  const at = doc.activeElement
  if (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return true
  // Typed text anywhere (a draft, a reply to a card) is also something a reload would lose.
  if ([...(doc.querySelectorAll?.('textarea, input[type="text"], input:not([type]), [contenteditable="true"]') || [])].some((el) => String(el.value ?? el.textContent ?? '').trim())) return true
  return Boolean(doc.querySelector('[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), dialog[open]'))
}

export const SETTLE_MS = 10 * 60_000
export const NOTICE_MS = 8_000

/** Whether to reload now: the service hands out another build and the owner is not busy. */
export function shouldReload(own, served, isBusy) {
  return Boolean(own && served && own !== served && !isBusy)
}

/**
 * The debounce: what to do at one look. `track` is `{ build, since, later }` kept between looks.
 * 'wait' while the served build is new (it must stand SETTLE_MS unchanged), 'hold' when it is ready but the owner is busy
 * or said Later, 'notify' when it is time to show the notice, '' when there is nothing to do.
 */
export function settle(track, own, served, isBusy, now) {
  if (!own || !served || own === served) { track.build = ''; track.since = 0; return '' }
  if (track.build !== served) { track.build = served; track.since = now; track.later = false }
  if (track.later) return 'hold'
  if (now - track.since < SETTLE_MS) return 'wait'
  return isBusy ? 'hold' : 'notify'
}

/** The small notice: "Updated, reloading" with a Later button. Returns a function that removes it. */
function showNotice(doc, onLater) {
  if (!doc.createElement || !doc.body) return () => {}
  const box = doc.createElement('div')
  box.setAttribute('role', 'status')
  box.className = 'fresh-notice'
  box.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:50;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:10px;background:#1c2330;color:#fff;font:600 13px system-ui;box-shadow:0 4px 18px rgba(0,0,0,.4)'
  box.textContent = 'Updated, reloading'
  const later = doc.createElement('button')
  later.type = 'button'; later.textContent = 'Later'
  later.style.cssText = 'min-height:32px;padding:0 12px;border-radius:8px;border:1px solid #fff6;background:transparent;color:#fff;font:600 13px system-ui;cursor:pointer'
  later.addEventListener('click', onLater)
  box.append(later)
  doc.body.append(box)
  return () => box.remove?.()
}

/** Look every `every` ms. Returns a stop function. */
export function keepFresh({ every = 60_000, doc = document, fetcher = fetch, reload = () => location.reload(), now = () => Date.now(), wait = setTimeout, notice = showNotice } = {}) {
  const own = ownBuild(doc)
  if (!own) return () => {}
  const track = { build: '', since: 0, later: false }
  let pending = false
  const look = async () => {
    if (pending) return
    try {
      const health = await (await fetcher('/api/health', { cache: 'no-store' })).json()
      if (settle(track, own, health.page, busy(doc), now()) !== 'notify') return
      pending = true
      let off = () => {}
      off = notice(doc, () => { track.later = true; pending = false; off() })
      wait(() => { if (pending && !busy(doc)) reload(); else { pending = false; off() } }, NOTICE_MS)
    } catch { /* the service is restarting: look again later */ }
  }
  const timer = setInterval(look, every)
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') look() })
  return () => clearInterval(timer)
}
