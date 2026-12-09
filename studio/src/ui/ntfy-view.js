/**
 * Pushes to the phone through ntfy, on the PC: the same settings the phone has (studio/server/lib/ntfy.mjs),
 * and the QR code the ntfy app subscribes with. Drawn in Settings and on the Pair a phone step.
 */
import { esc } from './studio-crew.js'

/** One kind of push, as a setting on a line: what it is on the left, the switch on the right. */
const tick = (name, on, label) => `<label class="row"><span class="label">${label}</span><input type="checkbox" class="toggle" data-part="ntfy-send" name="${name}" ${on ? 'checked' : ''}></label>`

const note = (tone, html) => `<p class="banner ${tone}"><span class="dot ${tone === 'good' ? 'go' : tone}" aria-hidden="true"></span><span>${html}</span></p>`

/** `v` is what GET /api/studio/ntfy says; `qr` the subscribe link drawn as an SVG. `short` leaves the server form out. */
export function ntfyHtml(v, qr, { short = false } = {}) {
  if (!v) return '<div class="skeleton" aria-busy="true"><i></i><i></i></div>'
  if (v.error) return `<p class="none err">${esc(v.error)}</p>`
  const head = '<p class="hint ntfy-about">The free ntfy app on the phone gets a push for each card that waits, each job that finishes and each fault. A card\'s push has Approve and Reject on it; they open the Botyard app, which asks for the fingerprint and answers with that phone\'s own key. Nothing secret goes through ntfy.</p>'
  if (!v.on) {
    return `<div class="ntfy">${head}
      <div class="acts"><button class="btn" type="button" data-act="ntfy-on">Send pushes to the phone</button></div>
      <p class="hint">Uses ${esc(v.server.replace(/^https?:\/\//, ''))} with a long random topic.${short ? ' The server can be changed in Settings.' : ' You can change the server below.'}</p>
      ${short ? '' : serverForm(v)}</div>`
  }
  const sub = v.subscribe
  return `<div class="ntfy">${head}
    <div class="pair-code">
      ${qr ? `<div class="qr" role="img" aria-label="Code that subscribes the ntfy app">${qr}</div>` : ''}
      <ol class="pair-how">
        <li>Install <b>ntfy</b> on the phone, free from Google Play or F-Droid.</li>
        <li>Point the phone's camera at this code and open the link. ntfy opens on the topic. Tap <b>Subscribe</b>.</li>
        <li>No camera to hand? In ntfy, add the topic <code>${esc(v.topic)}</code>${v.public ? '' : ` on the server <code>${esc(v.server)}</code>`}.</li>
        <li>Answering from a push needs the Botyard app paired on the same phone, with alerts on.</li>
      </ol>
      ${sub ? `<p class="pair-link"><label class="stack">Subscribe link<input readonly value="${esc(sub.app)}" aria-label="ntfy subscribe link"></label></p>` : ''}
    </div>
    ${v.public && !v.details ? note('good', 'On ntfy.sh anyone who knows the topic can read it, so pushes say what happened and not what it was about.') : ''}
    <div class="acts"><button class="btn" type="button" data-act="ntfy-test">Send a test push</button><button class="btn" type="button" data-act="ntfy-topic">New topic</button><button class="btn ghost" type="button" data-act="ntfy-off">Stop pushes</button></div>
    ${short ? '' : `<div class="rows-list">${tick('cards', v.send.cards, 'Cards that wait on you')}${tick('done', v.send.done, 'Finished jobs')}${tick('faults', v.send.faults, 'Faults: a failed run, a stuck job')}${tick('details', v.details, 'Say what each one is about (card and job titles)')}</div>${serverForm(v)}`}</div>`
}

function serverForm(v) {
  return `<form class="fields" data-part="ntfy-server">
    <div class="two"><label class="stack">ntfy server<input name="server" value="${esc(v.server)}" placeholder="https://ntfy.sh" autocomplete="off" spellcheck="false"></label>
    <label class="stack">Access token, for a locked server<input name="token" type="password" placeholder="${v.hasToken ? 'Saved. Type to replace' : 'Optional'}" autocomplete="off"></label></div>
    <div class="acts"><button class="btn" type="submit">Save server</button>${v.hasToken ? '<button class="btn ghost" type="button" data-act="ntfy-token-off">Remove the token</button>' : ''}</div>
  </form>`
}
