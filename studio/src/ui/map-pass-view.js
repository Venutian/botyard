/**
 * The sign-in other devices pass to open the map (studio/server/lib/map-signin.mjs), as Settings shows it.
 * `m` is what GET /api/studio/map-pass says; `made` is a pass phrase made just now, shown this once.
 */
import { esc } from './studio-crew.js'

const note = (tone, html) => `<p class="banner ${tone}"><span class="dot ${tone === 'good' ? 'go' : tone}" aria-hidden="true"></span><span>${html}</span></p>`
const devices = (n) => (n === 1 ? 'One device is' : `${n} devices are`)

export function mapPassHtml(m, made = '') {
  if (!m) return '<div class="skeleton" aria-busy="true"><i></i><i></i></div>'
  // A device that came in through the sign-in: it is told so, and shown the way out. Nothing else is its to change.
  if (m.signedIn) {
    return `<p class="hint">This device is signed in to the yard with its pass phrase. It sees the yard and its work; jobs, answers and settings are changed on the computer Botyard runs on, or from the phone app.</p>
      <form method="post" action="/signout" class="acts"><button class="btn" type="submit">Sign this device out</button></form>`
  }
  if (!m.here) return ''
  const shown = made
    ? `${note('good', 'The new pass phrase, shown this once. Only a hash of it is kept.')}
      <p class="pair-link"><label class="stack">Pass phrase<input readonly value="${esc(made)}" aria-label="The new pass phrase" spellcheck="false"></label></p>`
    : ''
  if (!m.open) {
    return `<p class="hint">The map answers this computer only, so nothing else can open it and there is no sign-in. To open it from another device on your network, start Botyard with <code>BOTYARD_HOST=0.0.0.0</code>; other devices then sign in with a pass phrase, and this computer still needs none.</p>
      ${shown}${m.set ? `<div class="acts"><button class="btn" type="button" data-act="map-pass-new">Make a new pass phrase</button></div>` : ''}`
  }
  const state = m.set
    ? `A pass phrase is set. ${m.devices ? `${devices(m.devices)} signed in.` : 'No other device is signed in.'}`
    : 'No pass phrase is set, so no other device can sign in.'
  return `<p class="hint">The map is open to your network. Another device signs in with the pass phrase; this computer needs none. A signed-in device sees the yard and its work; jobs, answers and settings are still changed here or from the phone app. Ten wrong tries and a device waits five minutes.</p>
    <p class="hint">${state}</p>
    ${shown}
    <div class="acts"><button class="btn" type="button" data-act="map-pass-new">Make a new pass phrase</button></div>`
}
