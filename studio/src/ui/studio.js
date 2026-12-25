import { LOT_KEYS, quietTag } from '../yard/looks.js'
import './system/patterns.css'
import './system/shell.css'
import './system/yard-labels.css'
import './pages/pages.css'
import './crew-map.css'
import './brain-map.css'
import './marks.js'
import './marks-change.js'
import './marks-page.js'
import './marks-record.js'
import './tray.js'
import './tracks.css'
import './review.css'
import './launch.css'
import './pages/tools.css'
import './status.css'
import { CrewMap } from './crew-map.js'
import { DESCRIBE } from './describe.js'
import { BrainMap } from './brain-map.js'
import { claudeChip } from './usage.js'
import { chatList } from './chat-list.js'
import { botDoing } from './bot-words.js'
import { isDecision, waitingCount } from './needs-count.js'
import { digestHtml } from './digest-view.js'
import { factsHtml, keyHtml, laterHtml } from './card-extras.js'
import { mapPassHtml } from './map-pass-view.js'
import { alwaysHtml, rulesHtml, scopeFrom, tryHtml } from './card-rules-view.js'
import { botFace, botStyle, learnColours } from './crew-colours.js'
import { markdown } from './markdown.js'
import { loadOwnPages, mountOwnPage, ownDock, ownName, ownTools } from './own-pages.js'
import { rankProjects } from './rank.js'
import { botScreen, botsScreen, editSummary, improvementsScreen, labelTables, moneyScreen, recordClick, runScreen, runsScreen, toggleRecord } from './studio-crew.js'
import { FeedView, feedFrameHtml } from './run-feed.js'
import { usageHtml } from './usage.js'
import { chipLevel, chipText, runningHtml } from './running.js'
import { connectorNewScreen, connectorScreen, connectorsScreen } from './studio-connect.js'
import { CLEARABLE, STAGE, changesHtml, docHistory, filesScreen, jobScreen, kitJob, madeScreen, projectExtras, workRowsHtml, workShell, workTabsHtml, projectGoal, projectPlan, routineScreen, routinesScreen, skillScreen, skillsScreen } from './studio-work.js'
import './lightbox.js'
import './shape.css'
import { shapeMethods } from './studio-shape-acts.js'
import { trackMethods } from './studio-tracks.js'
import { reviewMethods } from './studio-review.js'
import { launchMethods } from './studio-launch.js'
import { statusMethods } from './studio-status.js'
import { toolsMethods } from './studio-tools.js'
import { mountTrace, traceMethods } from './trace-view.js'
import { readWhen, repositoriesHtml } from './studio-shape.js'
import { mountThrottle } from './throttle.js'
import { busyWords, copyTag, jobsTitle } from './copies-view.js'
import { prioMark } from './start-line.js'
import './start-line-acts.js'

/**
 * The yard's panels: everything over the map.
 *
 * Plain DOM over the canvas: a manager's panel that
 * says what the crew is doing and what is wrong, a portrait and name under each bot of the crew, a
 * drawer to talk to the one you clicked, and a sheet for the screens that are rooms on the map
 * (every conversation, the settings). Nothing here exists until the server says the studio is on.
 *
 * Every list is rebuilt only when what it shows has changed: the panel sits over a render loop,
 * and a poll that brings the same answer must cost one string comparison, not a layout.
 */

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

async function call(url, payload) {
  let res
  try {
    res = await fetch(url, payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : undefined)
  } catch {
    throw new Error('Botyard\'s own server is not answering. It may be restarting: try again in a moment')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`)
  return body
}

/** A file's own bytes to the server, which answers in JSON. */
async function upload(url, file) {
  let res
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file })
  } catch {
    throw new Error('Botyard\'s own server is not answering. It may be restarting: try again in a moment')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`)
  return body
}

/** A small picture of a chosen file for the tray, or '' when it is not a picture the browser can draw. */
async function thumbOf(file, side = 128) {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, side / Math.min(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    return canvas.toDataURL('image/png')
  } catch {
    return ''
  }
}

/** This computer's date and time, for a pasted screenshot's name. */
function localStamp(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
}

/** A message's pictures, small; a click opens one large. */
const pictureStrip = (pictures = []) => (pictures.length
  ? `<div class="pics" data-gallery>${pictures.map((p) => `<a class="view-img" href="${fileUrl(p.id)}" target="_blank" rel="noopener" title="${esc(p.name)}" data-name="${esc(p.name)}"><img src="${fileUrl(p.id)}" alt="${esc(p.name)}" loading="lazy"></a>`).join('')}</div>`
  : '')

export const fetchStudio = () => call('/api/studio')

function since(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / 1440)} d`
}

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

// The third step is the lead's own check: called a ruling only when a bot whose role is ruler makes it.
const STEP_NAMES = ['Build', 'Check', 'Final check', 'Merge', 'Push']
const CHAT_MS = 4000
const SHOWN_LINES = 12
const SHOWN_FEED = 10
/** How often the owner's own asks (approvals, questions) are read again: they are heavier than the map's poll. */
const NEEDS_EVERY_MS = 60_000
/** How often the open Work list is read again. */
const WORK_EVERY_MS = 10_000
/** Lists whose last answer is shown again while they are read afresh: read-only pages that take a moment to answer. */
const KEPT = new Set(['bots', 'runs', 'improvements', 'models'])
/** Where the window keeps which home it last stood on (the yard or the crew map). */
const HOME_KEY = 'botyard.home.v2'
const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>'

/** The dock: what each button opens. Chats and settings are the same screens their rooms open. */
const DOCK = [
  { id: 'home:yard', home: 'yard', name: 'Yard', icon: 'yard', group: 'home', title: 'The yard: every project, and the crew where their work is', key: '0' },
  { id: 'attention', name: 'Needs you', icon: 'bell', group: 'now', key: '1' },
  { id: 'work', name: 'Work', icon: 'work', group: 'now', key: '2' },
  { id: 'projects', name: 'Projects', icon: 'rooms', group: 'now', key: '3' },
  { id: 'status', name: 'Status', icon: 'status', screen: true, group: 'now', title: 'Status: what the crew is doing, where every project stands, whether everything works' },
  { id: 'bots', name: 'Crew', icon: 'bots', screen: true, group: 'crew', title: 'The crew: who runs on what, and how their runs go', key: '4' },
  { id: 'home:map', home: 'map', name: 'Crew map', icon: 'tree', group: 'crew', title: 'Crew map: who does what and who tells whom', key: 'M' },
  { id: 'chats', name: 'Chats', icon: 'chat', screen: true, group: 'crew', key: '5' },
  { id: 'runs', name: 'Runs', icon: 'runs', screen: true, group: 'crew', key: '6' },
  { id: 'improvements', name: 'Improvements', icon: 'rise', screen: true, group: 'crew', title: 'Improvements: what the audits found worth improving, and who is on it' },
  { id: 'home:brain', home: 'brain', name: 'Engram', icon: 'notes', group: 'make', title: 'Engram: your notes, decisions and preferences' },
  { id: 'library', name: 'Library', icon: 'book', screen: true, group: 'make', title: 'What the crew made, and its skills', key: '7' },
  { id: 'routines', name: 'Routines', icon: 'clock', screen: true, group: 'make', title: 'Routines and helpers', key: '8' },
  { id: 'tracks', name: 'Tracks', icon: 'track', screen: true, group: 'make', title: 'Tracks: how each request moves, step by step, and what it cost' },
  { id: 'launch', name: 'Launch', icon: 'launch', screen: true, group: 'make', title: 'Launch: every product on every store and channel, and what it waits on' },
  { id: 'tools', name: 'Tools', icon: 'tools', screen: true, group: 'make', title: 'Tools: the yard\'s tools, for you to run with a form and a button' },
  { id: 'setup', name: 'Setup', icon: 'wrench', screen: true, group: 'setup', title: 'What this studio needs: AI sign-ins, keys, git' },
  { id: 'models', name: 'Models', icon: 'gauge', screen: true, group: 'setup', title: 'Models, limits and money' },
  { id: 'connectors', name: 'Connectors', icon: 'plug', screen: true, group: 'setup', title: 'Services the crew may use, and its sign-ins' },
  { id: 'settings', name: 'Settings', icon: 'dials', screen: true, group: 'setup' },
]
/** The rail's groups, in order, and the word over each. The first has none: it is the yard itself. */
const DOCK_GROUPS = { home: '', now: 'Now', crew: 'Bots', make: 'Studio', setup: 'System', own: 'Yours' }
/** What the bar along the bottom of a narrow window holds: the four places opened most, and the rest. */
const TABS = [
  { id: 'home', name: 'Home', icon: 'house' },
  { id: 'attention', name: 'Needs you', icon: 'bell' },
  { id: 'work', name: 'Work', icon: 'work' },
  { id: 'chats', name: 'Chats', icon: 'chat' },
  { id: 'more', name: 'More', icon: 'more' },
]
/** What a job row says under its title: who is on it, by first name, and only once. */
const noteOf = (l) => {
  const first = (name) => String(name || '').split(' ')[0]
  const who = first(l.bot)
  // The bot's whole name in the note is said by its first name, like everywhere else in the row.
  const said = l.bot ? String(l.note || l.stage || '').split(l.bot).join(who) : String(l.note || l.stage || '')
  // A note that names the bot anywhere ("2nd in line for Builder") is not given its name a second time.
  return who && !said.includes(who) ? `${who}: ${said}` : said
}

/** The engine's own phrases, said the way the owner says things. */
const PLAIN = [
  [/Agent is in error status and needs operator action or dismissal\.?/i, 'It stopped on an error.'],
  [/Run failed after automatic retries were exhausted\.?/i, 'Its run failed, and the automatic retries are used up.'],
  [/needs operator action/i, 'needs you'],
  [/\btimed_out\b/g, 'timed out'],
]
const plainWords = (text) => PLAIN.reduce((t, [from, to]) => t.replace(from, to), String(text || ''))
/** What a page shows while it is read: its shape in grey, so the column does not sit empty. */
const SKELETON = `<div class="skeleton" aria-label="Reading" role="status">${'<i></i>'.repeat(3)}<b></b>${'<i></i>'.repeat(5)}<b></b>${'<i></i>'.repeat(4)}</div>`
/** What a row in the list column is, so the row whose page is open beside it can be marked. */
const PICKABLE = '[data-line],[data-project],[data-id],[data-routine],[data-bot],[data-shelf]'
const pickKey = (el) => el?.dataset.line || el?.dataset.project || el?.dataset.id || el?.dataset.routine || el?.dataset.bot || ''
const COL = (key) => `<section class="deck-col studio-sheet col-${key}" data-col="${key}" hidden tabindex="-1" aria-labelledby="deck-${key}-title">
  <header class="col-head">
    <button type="button" class="btn icon ghost back" data-act="back" title="Back" aria-label="Back" hidden>${ICONS.back}</button>
    <div><strong id="deck-${key}-title"></strong><p></p></div>
    <button type="button" class="btn icon ghost" data-act="close-col" title="Close (Esc)" aria-label="Close">${CLOSE_ICON}</button>
  </header>
  <div class="sheet-body studio-body"></div>
  <footer class="sheet-confirm" hidden role="alertdialog" aria-live="assertive">
    <p></p>
    <button class="btn ghost" data-act="confirm-no">Keep it as it is</button>
    <button class="btn primary" data-act="confirm-yes"></button>
  </footer>
</section>`
/** What a chat message may carry: plain pictures, as many and as large as the server takes. */
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MOST_PICTURES = 6
const PICTURE_BYTES = 10 * 1024 * 1024
const fileUrl = (id) => `/api/studio/file?id=${encodeURIComponent(id)}`
const svg = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
const ICONS = {
  page: svg('<path d="M7 3.5h7l4 4V20.5H7z"/><path d="M14 3.5v4h4M10 12h5M10 16h5"/>'),
  bell: svg('<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>'),
  work: svg('<path d="M4 6h16M4 12h16M4 18h10"/>'),
  rooms: svg('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 20 7.5M12 12 4 7.5M12 12v9"/>'),
  chat: svg('<path d="M5 5h14v10H10l-5 4z"/>'),
  picture: svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5"/>'),
  dials: svg('<path d="M5 7h8M17 7h2M5 17h2M11 17h8"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  book: svg('<path d="M5 4.5h5a2 2 0 0 1 2 2V20a1.5 1.5 0 0 0-1.5-1.5H5z"/><path d="M19 4.5h-5a2 2 0 0 0-2 2V20a1.5 1.5 0 0 1 1.5-1.5H19z"/>'),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'),
  home: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  look: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 17h.01"/>'),
  back: svg('<path d="m14 6-6 6 6 6"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  launch: svg('<path d="M12 3c3 2.5 4.5 6 4.5 10H7.5C7.5 9 9 5.5 12 3z"/><path d="M7.5 13 5 16.5h3M16.5 13l2.5 3.5h-3M10 18.5h4M11 21h2"/><circle cx="12" cy="9.5" r="1.5"/>'),
  status: svg('<path d="M4 20V12M10 20V6M16 20v-6M22 20V4"/>'),
  tools: svg('<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17v3h3l5.2-5.2a4 4 0 0 0 5.3-5.3l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
  track: svg('<circle cx="6" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M8 6h7a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h7"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  bots: svg('<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9.5 16.5h5"/>'),
  runs: svg('<path d="M4 18h3l3-11 4 13 3-8h3"/>'),
  shift: svg('<circle cx="12" cy="12" r="7.5"/><path d="M12 4.5v15"/><path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" stroke="none"/>'),
  yard: svg('<path d="M12 3.5 19.5 7.8v8.4L12 20.5 4.5 16.2V7.8z"/><circle cx="12" cy="12" r="2.2"/>'),
  tree: svg('<rect x="9" y="3.5" width="6" height="4.5" rx="1.2"/><rect x="3.5" y="16" width="6" height="4.5" rx="1.2"/><rect x="14.5" y="16" width="6" height="4.5" rx="1.2"/><path d="M12 8v4M6.5 16v-2.5A1.5 1.5 0 0 1 8 12h8a1.5 1.5 0 0 1 1.5 1.5V16"/>'),
  notes: svg('<circle cx="6" cy="7" r="2.2"/><circle cx="17.5" cy="6" r="2.2"/><circle cx="12" cy="17.5" r="2.6"/><path d="m8.1 6.7 7.2-.5M7.1 8.9l3.5 6.3M16.5 8l-3.2 7.1"/>'),
  sun: svg('<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>'),
  moon: svg('<path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z"/>'),
  more: svg('<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>'),
  up: svg('<path d="m6 14 6-6 6 6"/>'),
  down: svg('<path d="m6 10 6 6 6-6"/>'),
  house: svg('<path d="M4.5 11 12 4.5l7.5 6.5v8.5h-5V14h-5v5.5h-5z"/>'),
  plug: svg('<path d="M9 3v5M15 3v5"/><path d="M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0z"/><path d="M12 17v4"/>'),
  gauge: svg('<path d="M4.5 16a8 8 0 1 1 15 0"/><path d="m12 13 3.5-4"/><circle cx="12" cy="13" r="1.2"/>'),
  coin: svg('<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.5-.8-1.5-1.3-2.8-1.3-1.7 0-2.8.9-2.8 2.1 0 2.8 5.8 1.6 5.8 4.3 0 1.2-1.2 2.1-3 2.1-1.4 0-2.5-.6-3-1.5M12 6.5v1.4M12 16.4v1.1"/>'),
  save: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14"/>'),
  rise: svg('<path d="M12 19V6M6.5 11.5 12 6l5.5 5.5M5 4.5h14"/>'),
  wrench: svg('<path d="M14.5 6.5a4 4 0 0 0-5.2 5.2L4 17l3 3 5.3-5.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
}

/**
 * The answers a question form holds: the options picked, and what the owner typed in Other
 * (so the owner can give another answer). A
 * typed answer to a one-choice question replaces the choice. Null when a required question has neither.
 */
export function answersFrom(form, items) {
  const picked = new FormData(form)
  const answers = items.map((item) => {
    const otherText = String(picked.get(`${item.id}::other`) || '').trim()
    const optionIds = picked.getAll(item.id).map(String)
    return { questionId: item.id, optionIds: otherText && !item.multiple ? [] : optionIds, ...(otherText ? { otherText } : {}) }
  })
  return items.some((item, i) => item.required && !answers[i].optionIds.length && !answers[i].otherText) ? null : answers
}

const hueOf = (name) => [...name].reduce((hue, c) => (hue * 31 + c.charCodeAt(0)) % 360, 0)

const HELP = `
  <h2>Keys and help</h2>
  <p class="sub">The yard has a bay for each project. The crew stand where their work is; free bots wait in the Depot. The sign over a bay says how much of its work is being built, checked and waiting: click it to open the project. The rail on the left opens a page; what you pick in a list opens beside it. Click a bot, in the yard or along the bottom, to talk to it.</p>
  <div class="cols">
    <div>
      <div class="k"><span>Open a page (its key shows when you point at it)</span><span><kbd>1</kbd> to <kbd>8</kbd></span></div>
      <div class="k"><span>Go to the yard</span><kbd>0</kbd></div>
      <div class="k"><span>Crew map</span><kbd>M</kbd></div>
      <div class="k"><span>Close the page on the right</span><kbd>Esc</kbd></div>
      <div class="k"><span>Move round the page</span><kbd>Tab</kbd></div>
      <div class="k"><span>Open the row in focus</span><kbd>Enter</kbd></div>
      <div class="k"><span>This sheet</span><kbd>?</kbd></div>
    </div>
    <div>
      <div class="k"><span>Move the yard</span><kbd>drag</kbd></div>
      <div class="k"><span>Tilt and turn</span><kbd>right-drag</kbd></div>
      <div class="k"><span>Come closer, step back</span><span><kbd>scroll</kbd> <kbd>+</kbd> <kbd>-</kbd></span></div>
      <div class="k"><span>Next bot that is stopped or waiting</span><kbd>N</kbd></div>
      <div class="k"><span>Hide everything but the yard</span><kbd>H</kbd></div>
      <div class="k"><span>Yard settings</span><kbd>S</kbd></div>
      <div class="k"><span>Save a picture of the yard</span><kbd>P</kbd></div>
    </div>
  </div>
  <p class="sub">Colour means state, and the word is always written beside it.</p>
  <p class="legend"><span class="chip yours">Waits for you</span><span class="chip go">Working</span><span class="chip look">Being checked</span><span class="chip warn">Waiting or slow</span><span class="chip bad">Stopped</span><span class="chip">Idle</span></p>
  <div class="acts"><button type="button" class="btn primary" data-part="help-close">Close</button></div>`

/** Botyard's mark: the yard's yellow hex nut. The same shapes as public/icon.svg, without the plate. */
const MARK = '<svg class="mark-nut" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" fill="#ffc61a"/><path d="M16 2.5 27.7 9.25 16 16 4.3 9.25z" fill="#ffd95c"/><path d="M16 16v13.5L4.3 22.75V9.25z" fill="#e6ad0c"/><circle cx="16" cy="16" r="5.2" fill="#15181d"/></svg>'

const TEMPLATE = `
<header class="studio-top panel">
  <button type="button" class="brand" data-home="yard" data-brand title="The yard (0)" aria-label="Botyard: go to the yard">${MARK}<strong class="mark">Botyard</strong></button>
  <p class="studio-state"></p>
  <div class="top-tools">
    <div class="ld" data-part="load"></div>
    <button type="button" class="top-chip usage-btn run-btn" data-act="running" aria-expanded="false" aria-controls="running-pop" title="What runs on this PC now, and for which bot and job"><span class="run-chip" data-part="run-chip">PC</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <button type="button" class="top-chip usage-btn usage-open" data-act="usage" aria-expanded="false" aria-controls="usage-pop" title="Usage of each AI, and what is left">${ICONS.gauge}<span class="meters" data-part="meters"></span><span class="usage-word">Usage</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <button type="button" class="btn primary new-job" data-act="new-job" title="Give the crew a job">${ICONS.plus}<span>New job</span></button>
    <i class="top-sep" aria-hidden="true"></i>
    <button type="button" class="btn icon ghost" data-act="shift" title="Switch between day and night" aria-label="Switch between day and night"><span class="when-day">${ICONS.moon}</span><span class="when-night">${ICONS.sun}</span></button>
    <button type="button" class="btn icon ghost" data-act="look" title="Yard settings (S)" aria-label="Yard settings">${ICONS.dials}</button>
    <button type="button" class="btn icon ghost" data-act="help" title="Keys and help (?)" aria-label="Keys and help">${ICONS.help}</button>
  </div>
</header>
<div class="ld-layer" data-part="load-layer"></div>
<div class="usage-pop panel" id="usage-pop" role="dialog" aria-label="Usage of each AI" hidden><div class="pop-scroll"></div></div>
<div class="usage-pop running-pop panel" id="running-pop" role="dialog" aria-label="What runs on this PC now" hidden><div class="pop-scroll"></div></div>
<nav class="studio-dock panel" aria-label="Pages"></nav>
<main class="studio-manager" aria-label="Home" hidden></main>
<div class="studio-scrim" data-act="scrim" aria-hidden="true"></div>
<div class="studio-deck">${COL('a')}${COL('b')}</div>
<footer class="studio-crew panel" aria-label="The crew"></footer>
<nav class="studio-tabs panel" aria-label="Main pages"></nav>
<div class="studio-tags" aria-hidden="true"></div>
<aside class="studio-chat panel" hidden aria-label="Chat with a bot">
  <header>
    <span class="portrait"></span>
    <i class="light"></i>
    <div class="who"><strong></strong><span></span></div>
    <button type="button" class="btn ghost small" data-act="review" data-part="review" title="Mark exact places in what this bot said or made, and send every mark at once">Review</button>
    <button type="button" class="btn ghost small" data-act="bot-page" title="Engine, runs, cost and instructions">Page</button>
    <button type="button" class="btn ghost small" data-act="pause"></button>
    <button type="button" class="btn icon ghost" data-act="close" title="Close (Esc)" aria-label="Close the chat">${CLOSE_ICON}</button>
  </header>
  <p class="doing"></p>
  <div class="talk" tabindex="0"></div>
  <form>
    <div class="tray" hidden aria-label="Pictures to send"></div>
    <button class="btn icon ghost attach" type="button" data-act="add-picture" title="Add a picture (or paste one)" aria-label="Add a picture">${ICONS.picture}</button>
    <input type="file" accept="${PICTURE_TYPES.join(',')}" multiple hidden>
    <textarea rows="2" maxlength="4000" placeholder="Write to this bot" aria-label="Write to this bot"></textarea>
    <button class="btn primary" type="submit">Send</button>
  </form>
</aside>`

export class Studio {
  /**
   * @param {HTMLElement} root the HUD layer
   * @param {{ pickBot: (botId: string) => void, closed: () => void, refresh: () => void, toast: (text: string, kind?: string) => void }} actions
   */
  constructor(root, actions) {
    this.root = root
    this.actions = actions
    this.on = false
    this.view = null
    this.chatBot = null
    this._last = {}
    this._tags = new Map()
    this._chatTimer = 0
    this._chatSeq = 0
    /** The job whose "clear it?" question is showing, and the ones cleared but not yet gone from a poll. */
    this._clearing = null
    this._cleared = new Set()
    /**
     * The two columns beside the dock. A holds the list the dock opened (or a screen); B holds the page
     * of what was picked in A, with its own way back. Each keeps which screen it shows, its way back,
     * how to open it again, and a count that tells a late answer from the one on screen.
     */
    const col = (key) => ({ key, el: null, screen: null, stack: [], reopen: null, seq: 0 })
    this.cols = { a: col('a'), b: col('b') }
    this.cur = this.cols.a
    this._runs = { view: 'runs', filter: { bot: '', status: '' }, page: 0 }
    /** The Jobs screen's filter and page; each project page's extras, by project id, with when they were read. */
    /** The Work list: the tab and filters chosen, how many rows are asked for, and the server's last answer. */
    this._work = { tab: 'running', period: 'week', project: '', bot: '', q: '', limit: 40, data: null, error: '', at: 0, seq: 0 }
    this._projectInfo = new Map()
    /** What the left panel shows: 'attention', 'work', 'projects', a project's name after 'project:', or nothing. */
    this.tab = null
  }

  // The screen code reads and writes "the sheet": the column it is working in now.
  get sheet() { return this.cur.el }
  get panel() { return this.cols.a.el }
  get screen() { return this.cur.screen }
  set screen(v) { this.cur.screen = v }
  get _stack() { return this.cur.stack }
  set _stack(v) { this.cur.stack = v }
  get _reopen() { return this.cur.reopen }
  set _reopen(v) { this.cur.reopen = v }
  get _sheetSeq() { return this.cur.seq }
  set _sheetSeq(v) { this.cur.seq = v }

  /** The column showing this screen now, the page column first. */
  _colOf(screen) {
    return [this.cols.b, this.cols.a].find((c) => c.screen === screen && !c.el.hidden) || null
  }

  /** Put the studio's panels on the page. Called once, when the server first says it is on. */
  /** Day or night: the map's own setting, so the plates and the yard can never disagree. */
  _plates() {
    return this.actions.shiftNow?.() === 'night' ? 'night' : 'day'
  }

  /** Switch between the two, or set one. */
  _shift(to = this.root.dataset.plates === 'night' ? 'day' : 'night', { asked = true } = {}) {
    this.root.dataset.plates = to
    // The yard follows: night pages over a sunlit yard would read as two products.
    if (asked) this.actions.platesShift?.(to)
  }

  mount() {
    if (this.on) return
    this.on = true
    this.root.classList.add('studio')
    this._shift(this._plates(), { asked: false })
    this.root.insertAdjacentHTML('beforeend', TEMPLATE)
    // The help sheet's frame is the map layer's; its words are written here.
    const help = this.root.querySelector('.help .sheet')
    if (help) {
      help.innerHTML = HELP
      help.querySelector('[data-part="help-close"]').addEventListener('click', () => this.actions.help?.())
    }
    // The map's own camera keys come last for the keyboard: the page's controls first.
    const camera = this.root.querySelector('.rail')
    if (camera) this.root.append(camera)
    this.deck = this.root.querySelector('.studio-deck')
    this.cols.a.el = this.deck.querySelector('.col-a')
    this.cols.b.el = this.deck.querySelector('.col-b')
    this.tagLayer = this.root.querySelector('.studio-tags')
    // Under every panel: a name belongs to the floor, and must not be drawn across a list.
    this.root.prepend(this.tagLayer)
    this._boards = new Map()
    this.tagLayer.addEventListener('click', (e) => {
      const next = e.target.closest('[data-yard-next]')
      if (next) return this._first?.left?.length ? this.openFirst(this._first.left[0]) : this.openProjectNew()
      const job = e.target.closest('[data-bay-job]')?.dataset.bayJob
      if (job) return this._beside(() => this.openNewJob(job))
      const you = e.target.closest('[data-bay-you]')
      if (you) return this.show('attention')
      const bay = e.target.closest('[data-bay]')?.dataset.bay
      if (!bay) return
      if (bay === this.view?.depot) return this._dockOpen(DOCK.find((d) => d.id === 'bots'))
      this.openProject(bay, { fly: true })
    })
    this.chat = this.root.querySelector('.studio-chat')
    this.talk = this.chat.querySelector('.talk')
    this.input = this.chat.querySelector('textarea')
    this.top = this.root.querySelector('.studio-top')
    this.dock = this.root.querySelector('.studio-dock')
    this.crewBar = this.root.querySelector('.studio-crew')
    this.top.addEventListener('click', (e) => {
      const step = e.target.closest('[data-first-step]')?.dataset.firstStep
      if (step) return this.openFirst(step)
      const act = e.target.closest('[data-act]')?.dataset.act
      const home = e.target.closest('[data-home]')?.dataset.home
      if (home) return this.goHome(home)
      if (act === 'new-job') return this._beside(() => this.openNewJob())
      if (act === 'needs') return this.show('attention')
      if (act === 'shift') return this._shift()
      if (act === 'usage') return this.usageOpen ? this.closeUsage() : this.openUsage()
      if (act === 'running') return this.runningOpen ? this.closeRunning() : this.openRunning()
      if (act) this.actions[act]?.()
    })
    this._load = mountThrottle(this.top.querySelector('[data-part="load"]'), { call, layer: this.root.querySelector('[data-part="load-layer"]') })
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.ld, .ld-layer')) this._load.close() })
    // A click anywhere else closes the usage list.
    document.addEventListener('pointerdown', (e) => { if (this.usageOpen && !e.target.closest('.usage-pop, .usage-open')) this.closeUsage() })
    this.root.querySelector('.usage-pop').addEventListener('click', (e) => { if (e.target.closest('[data-act="usage-more"]')) { this.closeUsage(); this._enter('a', () => this.openMoney()) } })
    window.addEventListener('resize', () => this.usageOpen && this._placeUsage())
    // What runs on this PC: the chip reads every 20 s, the open list every 5 s (lib/heavy.mjs takes about a second).
    document.addEventListener('pointerdown', (e) => { if (this.runningOpen && !e.target.closest('.running-pop, .run-btn')) this.closeRunning() })
    this.root.querySelector('.running-pop').addEventListener('click', (e) => {
      const run = e.target.closest('[data-act="running-run"]')?.dataset.run
      if (run) { this.closeRunning(); return this._go(() => this.openRun(run)) }
      const stop = e.target.closest('[data-act="running-stop"]')?.dataset.run
      if (stop) this._stopHeavy(stop)
    })
    window.addEventListener('resize', () => this.runningOpen && this._placeRunning())
    this._readRunning()
    this._runningTimer = setInterval(() => this._readRunning(), 20_000)
    this.dock.addEventListener('click', (e) => {
      const home = e.target.closest('[data-home]')?.dataset.home
      if (home) return this.goHome(home)
      const act = e.target.closest('[data-act]')?.dataset.act
      if (act === 'shift') return this._shift()
      if (act === 'nav-close') return this._nav(false)
      if (act) return void this.actions[act]?.()
      const item = this._dockItems().find((d) => d.id === e.target.closest('[data-tab]')?.dataset.tab)
      if (item) { this._nav(false); this._dockOpen(item) }
    })
    // A narrow window: the bar along the bottom, and the home that stands in for the yard.
    this.tabs = this.root.querySelector('.studio-tabs')
    this.manager = this.root.querySelector('.studio-manager')
    this.tabs.addEventListener('click', (e) => this._tabOpen(e.target.closest('[data-go]')?.dataset.go))
    this.manager.addEventListener('click', (e) => this._managerClick(e))
    this.root.querySelector('.studio-scrim').addEventListener('click', () => this._guard(() => this._closeCol(this.cols.a)))
    this._narrow = window.matchMedia('(max-width: 760px)')
    this._narrow.addEventListener('change', () => { this._nav(false); this._putManager(); this._layout() })
    this.crewBar.addEventListener('click', (e) => {
      const bot = e.target.closest('[data-bot]')?.dataset.bot
      if (bot) this.actions.pickBot(bot)
    })
    this._mountDeck()
    // The tray and the review sheet (tray.js, marks.js) ask Needs you to read the cards again after a send.
    window.botyardStudio = { refreshNeeds: () => this._loadNeeds() }
    this.crewMap = new CrewMap(this.root, {
      openBot: (id) => { this.openScreen('bots'); this._beside(() => this.openBot(id)) },
      openNeeds: () => this.show('attention'),
      openJob: (id) => this._beside(() => this.openJob(id)),
      openProject: (name) => this.openProject(name),
      faces: () => this.view?.faces || {},
      // The owner's plate and the badge show one number: when the map's differs, the cards are read again.
      needsSeen: (n) => { if (this._needs && n !== waitingCount(this._needs) && Date.now() - (this._needsAt || 0) > 2000) this._loadNeeds() },
    })
    // Engram is opened by a click and sleeps when left: the page never starts on it, and after five idle minutes
    // it hands the screen back to the yard.
    this.brainMap = new BrainMap(this.root, { sleep: () => { if (this.home === 'brain') this.setHome('yard') } })
    // The yard is the home. A window that last stood on the crew map opens on it again; Engram never opens by itself.
    let home = 'yard'
    try { home = localStorage.getItem(HOME_KEY) === 'map' ? 'map' : 'yard' } catch { /* storage off */ }
    this.setHome(home, { quiet: true })
  }

  /**
   * The home view: the crew map (who does what, who tells whom) or the 3D yard. The yard is not drawn while
   * the map is the home, so the page draws nothing while the owner only looks.
   */
  setHome(mode) {
    this.home = mode === 'map' || mode === 'brain' ? mode : 'yard'
    // The crew map and Engram are pages that stand where the yard stands: the yard is not drawn behind either.
    this.root.classList.toggle('map-home', this.home !== 'yard')
    // Which home is under the sheets, for the styles (not `data-home`: that is what a button that goes home carries).
    this.root.dataset.under = this.home
    this.crewMap.show(this.home === 'map')
    this.brainMap.show(this.home === 'brain')
    try { localStorage.setItem(HOME_KEY, this.home) } catch { /* storage off */ }
    if (this.view) { this._putDock(); this._putManager() }
    this._layout()
    this._yardShown()
    this.actions.homeChanged?.(this.home)
  }

  /** Go to one of the three homes from the rail or the mark: what is open over it closes first. */
  goHome(mode) {
    if (this._unsaved()) return this._guard(() => this.goHome(mode))
    // A note being edited in Engram asks before it is left for another home.
    if (this.home === 'brain' && mode !== 'brain' && this.brainMap?.dirty) return this.brainMap._leave(() => this.goHome(mode))
    this._nav(false)
    if (!this.cols.a.el.hidden) this._closeCol(this.cols.a)
    if (this.chatBot && this._narrow?.matches) this.closeChat()
    this.setHome(mode)
  }

  /** Is the window as narrow as a phone? Then there is no yard: the manager's home stands in for it. */
  get narrow() { return Boolean(this._narrow?.matches) }

  /** The whole list of pages over a narrow window, opened by More. */
  _nav(open) {
    this.root.classList.toggle('nav-open', Boolean(open))
    if (this.view) this._putTabs()
  }

  /** The bar along the bottom of a narrow window. */
  _tabOpen(id) {
    if (!id) return
    if (id === 'more') return this._nav(!this.root.classList.contains('nav-open'))
    this._nav(false)
    if (id === 'home') return this.goHome('yard')
    const item = DOCK.find((d) => d.id === id)
    if (!item) return
    const here = item.screen ? this.cols.a.screen === item.id : this.tab === item.id
    if (here && !this.cols.a.el.hidden) return
    this._dockOpen(item)
  }

  /** The rail: the map's own entries, then the owner's own pages (server/lib/own-pages.mjs). */
  _dockItems() {
    return this._ownDock?.length ? [...DOCK, ...this._ownDock] : DOCK
  }

  /** A dock item by its number key. */
  dockKey(key) {
    this._dockOpen(DOCK.find((d) => d.key === key && !d.home))
  }

  /** A column is leaving one of the owner's pages: the page tidies up what it started. */
  _leaveOwnPage(col) {
    if (!ownName(col.screen) || !this._ownTidy) return
    const tidy = this._ownTidy
    this._ownTidy = null
    try { tidy() } catch { /* the page's own trouble */ }
  }

  /** One of the owner's own pages, on the sheet. Its script draws it; the sheet is the map's. */
  openOwnPage(name) {
    const page = (this._ownPages || []).find((p) => p.name === name)
    // A page that adds to the Status page has no screen of its own: its old address opens Status.
    if (page?.status) return void this.openStatus()
    if (!page) return
    const id = `own:${name}`
    const body = this._openSheet(id, page.title, page.does || '', { wide: page.wide })
    this._reopen = () => this.openOwnPage(name)
    const col = this.cur
    const seq = ++this._sheetSeq
    mountOwnPage(page, body, ownTools(page, { markdown, toast: (text) => this.actions.toast(text) })).then((tidy) => {
      // The sheet moved on while the script loaded: the page is tidied up at once.
      if (col.screen !== id || seq !== col.seq) return tidy()
      this._ownTidy = tidy
    })
  }

  _dockOpen(item) {
    {
      if (!item) return
      // The dock toggles: its own item again closes the column.
      const here = item.screen ? this.cols.a.screen === item.id : this.tab === item.id
      if (this._unsaved()) return this._guard(() => this._dockOpen(item))
      if (here && !this.cols.a.el.hidden) return this._closeCol(this.cols.a)
      // Where a conversation takes the page's place, a list opened from the rail takes it back.
      if (this.chatBot && window.innerWidth <= 900) this.closeChat()
      if (item.screen) this._enter('a', () => this._screen(item.id))
      else this.show(item.id)
    }
  }

  _mountDeck() {
    // The owner's own pages, if this yard has any: they join the rail once the server has listed them.
    loadOwnPages().then((pages) => {
      this._ownPages = pages
      this._ownDock = ownDock(pages)
      if (pages.length && this.view) this._putDock()
    })

    for (const col of [this.cols.a, this.cols.b]) {
      // Every table a sheet shows, however late it comes, gets its column names on its cells (labelTables).
      let labelling = 0
      new MutationObserver(() => { if (!labelling) labelling = requestAnimationFrame(() => { labelling = 0; labelTables(col.el) }) }).observe(col.el, { childList: true, subtree: true })
      col.el.addEventListener('click', (e) => this._colClick(col, e))
      col.el.addEventListener('submit', (e) => { this.cur = col; this._sheetSubmit(e) })
      col.el.addEventListener('change', (e) => { this.cur = col; this._sheetChange(e) })
      col.el.addEventListener('input', (e) => {
        if (!e.target.closest('[data-part="connector-find"]')) return
        clearTimeout(this._findTimer)
        const q = e.target.value
        this._findTimer = setTimeout(() => { this.cur = col; this.openConnectors({ q }) }, 180)
      })
      col.el.addEventListener('input', (e) => {
        // The Work list narrows as words are typed, a moment after the last key.
        if (!e.target.closest('[data-part="work-filter"]')) return
        clearTimeout(this._workTimer)
        const q = e.target.value.trim()
        this._workTimer = setTimeout(() => this._workPick({ q }), 260)
      })
      col.el.addEventListener('input', (e) => this._shapeInput(col, e))
      col.el.addEventListener('keydown', (e) => { this.cur = col; this._sheetKey(e) })
    }
    window.addEventListener('resize', () => this._layout())
    this._mountChat()
  }

  /**
   * A click in a column. In A's list a click opens its page in B, beside the list, and marks the row;
   * in a screen it does what the screen says, and anything it opens goes one column to the right.
   */
  _colClick(col, e) {
    const { a: A, b: B } = this.cols
    const head = e.target.closest('.col-head [data-act]')
    if (head) {
      this.cur = col
      if (head.dataset.act === 'back') return this._guard(() => { this.cur = col; col.stack.length ? this._back() : this._closeCol(col) })
      if (head.dataset.act === 'close-col') return this._guard(() => this._closeCol(col))
      return
    }
    const panelMode = col === A && this.tab && !A.screen
    const row = col === A ? e.target.closest(PICKABLE) : null
    const was = { screen: B.screen, seq: B.seq, hidden: B.el.hidden }
    if (col === A && B.dirty && !B.el.hidden && !e.target.closest('.sheet-confirm')) return this._guard(() => this._colClick(col, e))
    if (panelMode) { this.cur = B; this._freshB = true; this._panelClick(e) } else { this.cur = col; this._sheetClick(e) }
    this._freshB = false
    const opened = B.seq !== was.seq || B.screen !== was.screen || B.el.hidden !== was.hidden
    if (panelMode && !opened) this.cur = A
    if (row && opened && !B.el.hidden) this._pick(pickKey(row))
  }

  _panelClick(e) {
    {
      const el = e.target.closest('[data-clear],[data-act],[data-project],[data-bot],[data-job],[data-line],[data-routine]')
      if (!el) return
      if (el.dataset.act === 'card') {
        const card = this._cards?.[Number(el.dataset.card)]
        const flag = (v) => (v === undefined ? undefined : v === 'true')
        return card && this._markCards([card], { read: flag(el.dataset.read), archived: flag(el.dataset.archived) })
      }
      if (el.dataset.act === 'digest-take-back') return this._takeBack(el.dataset.job, el.dataset.cardId)
      if (el.dataset.act === 'digest-bring-back') return this._bringBack(el.dataset.job, el.dataset.cardId)
      if (el.dataset.act === 'rule-remove') return this._removeRule(el.dataset.rule)
      if (el.dataset.act === 'cards-read') return this._markCards((this._cards || []).filter((c) => !c.read && !c.archived), { read: true })
      // Opening a card reads it.
      const opened = this._cards?.[Number(el.closest('.ask[data-card]')?.dataset.card)]
      // A question card opens the chat on that question, not at the end of the conversation.
      if (opened?.kind === 'question' && el.dataset.bot) this._focusCard = opened.asks?.[0]?.id || opened.items?.[0]?.id || 'any'
      if (opened && !opened.read && (el.dataset.line || el.dataset.bot)) this._markCards([opened], { read: true })
      if (el.dataset.routine) return this.openRoutine(el.dataset.routine)
      if (el.dataset.act === 'open-bot') return this.openBot(el.dataset.id)
      if (el.dataset.act === 'repository') return this.openRepository(el.dataset.pid, el.dataset.folder, el.dataset.name)
      if (el.dataset.act === 'work-tab') return this._workPick({ tab: el.dataset.workTab })
      if (el.dataset.act === 'work-period') return this._workPick({ period: el.dataset.period })
      if (el.dataset.act === 'work-more') return this._workPick({ limit: this._work.limit + 40 }, { keep: true })
      if (el.dataset.act === 'work-retry') return this._loadWork()
      if (el.dataset.act === 'work-clear-filters') return this._workPick({ project: '', bot: '', q: '' }, { shell: true })
      if (el.dataset.act === 'project-new') return this.openProjectNew()
      if (el.dataset.act === 'find-projects') return this.findProjects('dry')
      if (el.dataset.act === 'found-add') return this.findProjects('add', el.dataset.key ? [el.dataset.key] : undefined)
      if (el.dataset.act === 'found-ignore') return this.findProjects('ignore', [el.dataset.key])
      if (el.dataset.act === 'found-close') { this._sync = null; this._last.panel = null; return this._putPanel() }
      if (el.dataset.act === 'project-jobs') return this.openWork({ project: el.dataset.id, tab: 'all' })
      if (el.dataset.clear) return this._askClear(el.dataset.clear, el.dataset.answer)
      if (el.dataset.act === 'approve' || el.dataset.act === 'reject') return this._decide(el.dataset.id, el.dataset.act)
      if (el.dataset.act === 'close-panel') return this.show(null)
      if (el.dataset.act === 'projects') return this.show('projects')
      if (el.dataset.act === 'fly') return this.actions.focusProject(el.dataset.project)
      if (el.dataset.act === 'shelve') return this.shelve(el.dataset.project)
      if (el.dataset.act === 'rank') return this.rank(el.dataset.project, Number(el.dataset.by))
      if (el.dataset.project) return this.openProject(el.dataset.project, { fly: true })
      if (el.dataset.line) return this.openJob(el.dataset.line)
      if (el.dataset.bot) this.actions.pickBot(el.dataset.bot)
    }
  }

  _mountChat() {
    // "Always for this kind" on a card, wherever the card is shown: a chat or a job's page.
    this.root.addEventListener('click', (e) => { const el = e.target.closest('[data-always]'); if (el) this._always(el) })
    this.chat.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act
      if (act === 'close') return this.closeChat()
      if (act === 'pause') this.pause()
      if (act === 'bot-page' && this.chatBot) { const id = this.chatBot; this._beside(() => this.openBot(id)) }
      if (act === 'open-job') { const id = e.target.closest('[data-id]').dataset.id; this._beside(() => this.openJob(id)) }
      if (act === 'to-card') { this._focusCard = e.target.closest('[data-id]').dataset.id; return this._showFocusCard() }
      const later = e.target.closest('[data-later]')
      if (later) return this._later(later)
      const verb = e.target.closest('[data-verb]')
      if (verb) this._answerCard(verb.closest('[data-card]').dataset.card, verb.dataset.verb)
    })
    this.talk.addEventListener('submit', (e) => {
      e.preventDefault()
      const form = e.target.closest('form[data-card]')
      const card = this._chatCards?.get(form?.dataset.card)
      if (!card) return
      if (form.dataset.keyCard) return this._saveCardKey(form)
      const answers = answersFrom(form, card.question.items)
      if (!answers) return this.actions.toast('Pick an answer or write one first', 'err')
      this._answerCard(card.id, 'respond', answers)
    })
    this.chat.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); this.send() })
    // Pictures for the next message: the button, a paste (a screenshot copied a moment ago), or a drop.
    this._pictures = []
    this.tray = this.chat.querySelector('.tray')
    this.picker = this.chat.querySelector('input[type="file"]')
    this.chat.querySelector('[data-act="add-picture"]').addEventListener('click', () => this.picker.click())
    this.picker.addEventListener('change', () => { this._addPictures([...this.picker.files]); this.picker.value = '' })
    this.tray.addEventListener('click', (e) => {
      const drop = e.target.closest('[data-drop]')
      if (!drop) return
      this._pictures.splice(Number(drop.dataset.drop), 1)
      this._showTray()
      this.input.focus()
    })
    this.input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])]
      if (!files.length) return
      e.preventDefault()
      this._addPictures(files)
    })
    this.chat.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return
      e.preventDefault()
      this.chat.classList.add('dropping')
    })
    this.chat.addEventListener('dragleave', (e) => { if (!this.chat.contains(e.relatedTarget)) this.chat.classList.remove('dropping') })
    this.chat.addEventListener('drop', (e) => {
      this.chat.classList.remove('dropping')
      const files = [...(e.dataTransfer?.files || [])]
      if (!files.length) return
      e.preventDefault()
      this._addPictures(files)
    })
    this.input.addEventListener('keydown', (e) => {
      // The map's own keys (R, A, H…) must not fire while a message is being written.
      e.stopPropagation()
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send() }
      if (e.key === 'Escape') { e.preventDefault(); this.closeChat() }
    })
  }

  _sheetClick(e) {
    {
      const clear = e.target.closest('[data-clear]')
      if (clear) return this._askClear(clear.dataset.clear, clear.dataset.answer)
      const later = e.target.closest('[data-later]')
      if (later) return this._later(later)
      const el = e.target.closest('[data-act],[data-bot],[data-verb],[data-line],[data-routine]')
      if (!el) return void recordClick(e.target)
      if (el.dataset.routine && !el.dataset.act) return this._go(() => this.openRoutine(el.dataset.routine))
      if (this._crewAct(el) || this._workAct(el) || this._tracksAct(el) || this._reviewAct(el) || this._launchAct(el) || this._toolsAct(el) || this._statusAct(el) || this._connectAct(el) || this._shapeAct(el)) return
      if (el.dataset.act === 'close-sheet') return this.closeSheet()
      if (el.dataset.act === 'pause') return this.pause(el.dataset.bot)
      if (el.dataset.act === 'shelve') return this.shelve(el.dataset.project)
      if (el.dataset.act === 'kit') return this._kitJob(el.dataset.project, el.dataset.title)
      if (el.dataset.act === 'github-switch') return this._githubSwitch(el)
      if (el.dataset.act === 'rank') return this.rank(el.dataset.project, Number(el.dataset.by))
      if (el.dataset.act === 'routine') return this._routine(el.dataset.id, el.dataset.do)
      if (el.dataset.act === 'job') return this._jobAct(el.dataset.do)
      if (el.dataset.verb) return this._answerJobCard(el.closest('[data-card]').dataset.card, el.dataset.verb)
      if (el.dataset.act === 'device') return this._revoke(el.dataset.id, el.dataset.name)
      if (el.dataset.act === 'map-pass-new') return this._newMapPass()
      if (el.dataset.act === 'models-check') return this._checkModels()
      if (el.dataset.act === 'invite-add') return this._invite()
      if (el.dataset.act === 'invite-revoke') return this._takeBackInvite(el.dataset.id)
      if (el.dataset.act === 'goal-edit') return this._goalEdit(true)
      if (el.dataset.act === 'goal-cancel') return this._goalEdit(false)
      if (el.dataset.act === 'care-set') return this._saveCare(el.dataset.level)
      if (el.dataset.act === 'project-jobs') return this.openWork({ project: el.dataset.id, tab: 'all' })
      if (el.dataset.act === 'fly') return this.actions.focusProject(el.dataset.project)
      if (el.dataset.act === 'open-plan') return this._go(() => this.openJob(el.dataset.id))
      if (el.dataset.line) return this._go(() => this.openJob(el.dataset.line))
      if (el.dataset.bot) this.actions.pickBot(el.dataset.bot)
    }
  }

  _sheetSubmit(e) {
    {
      e.preventDefault()
      const part = e.target.dataset.part
      if (this._shapeSubmit(e.target)) return
      if (part === 'work-filter') return this._workPick({ q: e.target.elements.q.value.trim() })
      if (part === 'files-filter' && this._files) return this._filesFilter({ q: e.target.elements.q.value.trim() })
      if (part === 'job-edit') return this._saveJob(e.target)
      if (part === 'routine-add') return this._addRoutine(e.target)
      if (part === 'goal') return this._saveGoal(e.target)
      if (part === 'connector-find') return this.openConnectors({ q: e.target.elements.q.value })
      if (part === 'connector-add') return this._connectorAdd({ from: e.target.dataset.from || '', ...Object.fromEntries(new FormData(e.target)) })
      const asked = e.target.closest('form[data-card]')
      if (this.screen === 'job' && asked?.dataset.keyCard) return this._saveCardKey(asked)
      if (this.screen === 'job' && asked) return this._answerJobCard(asked.dataset.card, 'respond', asked)
      if (this.screen === 'newjob') this._addJob()
      else if (this.screen === 'job') this._comment()
      else this._saveSettings()
    }
  }

  _sheetChange(e) {
    {
      if (e.target.dataset.part === 'attach') return this._attach(e.target)
      if (this._shapeChange(e.target)) return
      if (e.target.closest('[data-part="bot-edit"], [data-part="bot-add"], .when')) return
      if (['connector-level', 'connector-write', 'connector-owner'].includes(e.target.dataset.part)) return this._connectorAccess()
      if (e.target.dataset.part === 'skill-file' && this._skill) return this.openSkill(this._skill.id, e.target.value)
      if (e.target.dataset.files === 'project') return this._filesFilter({ project: e.target.value })
      const pick = e.target.dataset.work
      if (pick === 'project' || pick === 'bot') return this._workPick({ [pick]: e.target.value })
      const filter = e.target.closest('[data-filter]')?.dataset.filter
      if (!filter) return
      this._runs.filter[filter] = e.target.value
      this._runs.page = 0
      this._loadRuns()
    }
  }

  _sheetKey(e) {
    {
      // A table row that opens something opens on Enter too.
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-act]')) { e.preventDefault(); this._crewAct(e.target) || this._workAct(e.target) || this._tracksAct(e.target) || this._reviewAct(e.target) || this._launchAct(e.target) || this._toolsAct(e.target) || this._connectAct(e.target) || this._shapeAct(e.target); return }
      // Typing a number must not fire the map's own keys.
      if (e.target.closest('input,textarea,select')) e.stopPropagation()
      if (e.key === 'Escape' && !this.sheet.querySelector('.sheet-confirm').hidden) { e.stopPropagation(); this._confirmAsk(null); return }
      if (e.key === 'Escape') { e.stopPropagation(); this._guard(() => this.closeSheet() || this.closePanel()) }
      // Save from the keyboard, in an editor.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && (this.screen === 'bot-rules' || this.screen === 'bot-edit')) { e.preventDefault(); this.screen === 'bot-rules' ? this._saveRules() : this.sheet.querySelector('[data-part="bot-edit"]')?.requestSubmit() }
    }
  }

  /** Open column A on one of the dock's lists, or close it with nothing. The map is the page; the columns are a visit. */
  show(tab) {
    const A = this.cols.a
    if (!tab) return void this._closeCol(A)
    if (tab.startsWith('project:')) return this.openProject(tab.slice('project:'.length))
    this._closeCol(this.cols.b)
    const fresh = A.el.hidden
    Object.assign(A, { screen: null, stack: [], reopen: null })
    this.tab = tab
    this.cur = A
    A.el.hidden = false
    A.el.classList.remove('wide')
    A.el.classList.toggle('tab-wide', tab === 'attention' || tab === 'work')
    const body = A.el.querySelector('.sheet-body')
    body.classList.add('studio-body')
    this.root.classList.add('studio-open')
    this._confirmAsk(null)
    this._syncBack(A)
    this._animate(A, fresh)
    this._layout()
    if (!this.view) return
    this._last.panel = null
    this._putPanel()
    this._putDock()
    body.scrollTop = 0
    if (tab === 'attention') this._loadNeeds()
    if (tab === 'work' && Date.now() - this._work.at > 2500) this._loadWork()
  }

  // ── the two columns ──────────────────────────────────────────────────────────────

  /**
   * Open something fresh in a column: A from the dock, a room or the top bar (B closes with it); B for the
   * page of what was picked in A. Its way back starts empty.
   */
  _enter(key, open) {
    const col = this.cols[key]
    if (key === 'a') { this._closeCol(this.cols.b); this.tab = null }
    this.cur = col
    Object.assign(col, { screen: null, stack: [] })
    this._navigating = false
    open()
    this._layout()
  }

  /** Open beside what is open: in B when A shows something, else in A. */
  _beside(open) {
    this._enter(this.cols.a.el.hidden ? 'a' : 'b', open)
  }

  /** Close a column. Closing A closes B too: a page beside nothing is lost. */
  _closeCol(col) {
    const { a: A, b: B } = this.cols
    if (col === A) this._closeCol(B)
    if (col.el.hidden) return
    this._leaveOwnPage(col)
    Object.assign(col, { screen: null, stack: [], reopen: null })
    col.el.hidden = true
    col.el.querySelector('.sheet-confirm').hidden = true
    if (col === A) { this.tab = null; this.root.classList.remove('studio-open') }
    if (col === B) { this._picked = ''; this._applyPick() }
    if (this.cur === col) this.cur = A
    if (this.view) this._putDock()
    this._layout()
  }

  /** How the columns stand: one or two, a list or a screen in A, and whether B must cover A for room. */
  _layout() {
    if (!this.deck) return
    const { a: A, b: B } = this.cols
    const a = !A.el.hidden
    const b = !B.el.hidden
    A.el.classList.toggle('page', Boolean(A.screen))
    this.deck.classList.toggle('two', a && b)
    const need = (A.screen ? 460 : 360) + 12 + 560
    this.deck.classList.toggle('stacked', a && b && this.deck.clientWidth < need)
    this._syncBack(B)
    this.root.classList.toggle('sheet-open', a)
    this._cover()
  }

  /**
   * Whether the sheets leave any of the home to see. When they do not (a page that fills the well, a list
   * with its page beside it on a small window, any sheet on a narrow one) the home is shaded, the roster steps
   * aside and the yard is not drawn. Measured after the columns have taken their widths.
   */
  _cover() {
    cancelAnimationFrame(this._coverFrame)
    this._coverFrame = requestAnimationFrame(() => {
      const { a: A, b: B } = this.cols
      const open = [A, B].filter((c) => !c.el.hidden)
      const used = open.reduce((sum, c) => sum + c.el.getBoundingClientRect().width + 12, 0)
      const free = this.deck.clientWidth - used
      const full = open.length > 0 && (this.narrow || free < 220)
      this.root.classList.toggle('sheet-full', full)
      // What is left of the yard is where its roster and its controls stand: beside the sheets, clear of a chat.
      this.root.style.setProperty('--cover-l', `${Math.round(used)}px`)
      this.root.style.setProperty('--cover-r', this.chatBot && !this.narrow ? `${Math.round(this.chat.getBoundingClientRect().width + 12)}px` : '0px')
      this._yardShown()
    })
  }

  /** The well changes width when a chat opens or closes: measure now, and again once it has finished moving. */
  _coverSoon() {
    this._cover()
    clearTimeout(this._coverTimer)
    this._coverTimer = setTimeout(() => this._cover(), 280)
  }

  /** Tell the page whether the yard can be seen at all: it is drawn only then. */
  _yardShown() {
    const shown = this.home === 'yard' && !this.narrow && !this.root.classList.contains('sheet-full')
    if (shown === this._yardWas) return
    this._yardWas = shown
    this.actions.yardShown?.(shown)
  }

  /** Back shows where there is a step back, and on B when it covers A (it goes back to the list). */
  _syncBack(col) {
    const button = col.el?.querySelector('.col-head .back')
    if (!button) return
    const covering = col === this.cols.b && this.deck?.classList.contains('stacked')
    button.hidden = !(col.stack.length || covering)
    button.title = col.stack.length ? 'Back' : covering ? `Back to ${this.cols.a.el.querySelector('.col-head strong').textContent}` : 'Back'
  }

  /** A column that opens slides in; one whose page changes fades the new page in. Reduced motion: neither. */
  _animate(col, fresh) {
    const el = fresh ? col.el : col.el.querySelector('.sheet-body')
    const cls = fresh ? 'entering' : 'swap'
    el.classList.remove('entering', 'swap')
    void el.offsetWidth
    el.classList.add(cls)
  }

  /** Mark the row in A whose page B shows. */
  _pick(key) {
    this._picked = key || ''
    this._applyPick()
  }

  _applyPick() {
    const body = this.cols.a.el?.querySelector('.sheet-body')
    if (!body) return
    for (const el of body.querySelectorAll('.picked')) el.classList.remove('picked')
    if (!this._picked || this.cols.b.el.hidden) return
    // The row itself, not the buttons on it that carry the same name (rank, clear).
    for (const el of body.querySelectorAll(PICKABLE)) if (!el.dataset.act && !el.dataset.clear && pickKey(el) === this._picked) el.classList.add('picked')
  }

  /** What waits on the owner's own word: approvals to give, questions to answer, jobs to look at. */
  /** The bot behind one card, by its name as the crew lists it: '' when nobody is. */
  _cardBot(a) {
    const m = this.view?.manager
    if (!m) return ''
    if (a.botId) return m.bots.find((b) => b.id === a.botId)?.name || ''
    if (a.id) return m.lines.find((l) => l.id === a.id)?.bot || ''
    return m.bots.find((b) => b.name === a.title)?.name || ''
  }

  _asks() {
    // The bot a card is the bot's own: the one that asked it in its chat, the one on the job it is
    // about, or the one that stopped (a card with nothing to open names the bot itself).
    // The same failure many times over is one line with a count: ten "The checker run failed" hide the one ask that matters.
    const seen = new Map()
    for (const a of this._needs || []) {
      const key = a.kind === 'failed' || !a.id ? `${a.kind}:${a.title}` : `${a.kind}:${a.id}`
      if (seen.has(key)) {
        const group = seen.get(key)
        group.times += 1
        group.keys.push(a.key)
        group.read = group.read && a.read
        group.archived = group.archived && a.archived
      } else seen.set(key, { ...a, times: 1, keys: [a.key] })
    }
    // A bot stopped on an error and its runs that failed are one incident: one card, with the count.
    for (const stopped of [...seen.values()].filter((a) => a.kind === 'failed' && !a.id)) {
      for (const [key, run] of seen) {
        if (run === stopped || run.kind !== 'failed' || !String(run.title).startsWith(`${stopped.title} run`)) continue
        stopped.runs = (stopped.runs || 0) + run.times
        stopped.keys.push(...run.keys)
        stopped.read = stopped.read && run.read
        seen.delete(key)
      }
    }
    const order = { approval: 0, question: 1, review: 2, blocked: 3, failed: 4 }
    // New first, then read; archived ones fold away at the bottom.
    const all = [...seen.values()].sort((a, b) => (a.read - b.read) || ((order[a.kind] ?? 5) - (order[b.kind] ?? 5)))
    this._cards = all
    const live = all.filter((a) => !a.archived)
    const archived = all.filter((a) => a.archived)
    this._alsoHtml = ''
    if (!all.length) return digestHtml(this._digest) + rulesHtml(this._rules) + '<div class="tray-slot" data-part="tray"></div>'
    const KIND = { approval: 'Wants your yes or no', question: 'Asks you', blocked: 'Blocked', review: 'To review', failed: 'Failed' }
    // The digest (lib/digest.mjs) says which of these only the owner may answer and which have a default: said on
    // the card itself, so no question is listed twice. A digest card with no card of its own here keeps its own.
    const fromDigest = new Map((this._digest?.cards || []).map((c, i) => [c.jobId, { ...c, order: i }]))
    const merged = new Set()
    const card = (a) => {
      const n = all.indexOf(a)
      const d = a.kind === 'question' || a.kind === 'approval' ? fromDigest.get(a.id) : null
      if (d) merged.add(d.id)
      // One action: Archive. Opening a card marks it read; the phone does the same.
      const sort = `<span class="sort">${a.archived
        ? `<button type="button" class="btn ghost small" data-act="card" data-card="${n}" data-archived="false" title="Back to the list">Restore</button>`
        : `<button type="button" class="btn ghost small" data-act="card" data-card="${n}" data-archived="true" title="Put away; it comes back if anything new is asked">Archive</button>`}</span>`
      const tone = d ? (d.kind === 'must' ? 'yours' : 'wait') : { approval: 'yours', question: 'yours', review: 'look', blocked: 'bad', failed: 'bad' }[a.kind] || ''
      const word = d ? (d.kind === 'must' ? 'Only you' : 'Has a default') : KIND[a.kind] || a.kind
      // Whose the card is: the bot that asked it, or the bot the job it is about belongs to.
      const who = this._cardBot(a)
      const about = [who ? who.split(' ')[0] : '', d?.job || ''].filter(Boolean).join(', ')
      const label = `<span class="kind">${a.read ? '' : '<i class="new" aria-label="New"></i>'}${botFace(who)}<span class="about">${esc(about)}${a.times > 1 ? ` (${a.times} times)` : ''}</span><span class="chip plain ${tone}">${esc(word)}</span></span>
        <b>${esc(plainWords(a.title))}</b>${d?.question ? `<small>${esc(d.question)}</small>` : a.detail ? `<small>${esc(plainWords(a.detail))}${a.runs ? ` Its runs failed ${a.runs} time${a.runs === 1 ? '' : 's'}.` : ''}</small>` : ''}${d && d.kind !== 'must' && d.line ? `<small class="default">${esc(d.line)}</small>` : ''}`
      // Only what waits for the owner's own answer wears the owner's yellow; the rest is news to look at.
      const cls = `ask ${a.read ? 'read' : 'unread'} ${a.kind === 'approval' || a.kind === 'question' ? 'wants' : ''}`
      if (a.kind === 'approval') {
        return `<div class="${cls}" data-card="${n}" style="${who ? botStyle(who) : ''}"><div class="ask-open">${label}</div><div class="ask-foot"><span class="pair"><button type="button" class="btn primary small" data-act="approve" data-id="${esc(a.id)}">Approve</button><button type="button" class="btn small" data-act="reject" data-id="${esc(a.id)}">Reject</button></span>${sort}</div></div>`
      }
      // A question asked in a chat is answered in that chat; one on a job, on the job's page.
      // A bot that stopped on an error opens its page, where it can start fresh or be paused.
      const stopped = !a.id && !a.botId && a.kind === 'failed' ? this.view?.manager.bots.find((b) => b.name === a.title) : null
      const open = a.botId ? `data-bot="${esc(a.botId)}"` : stopped ? `data-act="open-bot" data-id="${esc(stopped.id)}"` : a.repository ? this._repositoryOpen(a) : a.id ? `data-line="${esc(a.id)}"` : ''
      const go = a.botId ? 'Open the chat to answer'
        : stopped ? `Open ${stopped.name.split(' ')[0]}'s page`
        : a.repository ? 'Look at the repository'
        : a.kind === 'question' ? 'Open the job to answer'
        : a.kind === 'blocked' ? 'See what blocks it'
        : a.kind === 'failed' ? 'See why it failed'
        : a.kind === 'review' ? 'Open the job' : ''
      const goButton = go && open ? `<button type="button" class="btn small ${a.kind === 'question' ? 'primary' : ''}" ${open}>${esc(go)}</button>` : ''
      // A question is also answered right here, into the tray, to send with the others at once (tray.js).
      const here = a.kind === 'question' && !a.archived && (a.id || a.botId) ? `<button type="button" class="btn small tray-here" data-act="tray-answer" ${a.botId ? `data-bot="${esc(a.botId)}"` : `data-job="${esc(a.id)}"`} data-title="${esc(a.title)}">Answer here</button>` : ''
      return `<div class="${cls}" data-card="${n}" style="${who ? botStyle(who) : ''}">${open ? `<button type="button" class="ask-open" ${open}>${label}</button>` : `<div class="ask-open">${label}</div>`}<div class="ask-foot">${goButton}${here}${sort}</div></div>`
    }
    // "Needs you" holds only what waits for the owner's answer; the rest is news, listed under "Also going on".
    // The digest's order comes first: what only the owner may answer, then what has a default.
    const place = (a) => fromDigest.get(a.id)?.order ?? 99
    const decide = live.filter(isDecision).sort((x, y) => place(x) - place(y))
    const other = live.filter((a) => !isDecision(a))
    this._alsoHtml = other.map((a) => {
      const n = all.indexOf(a)
      const stopped = !a.id && !a.botId && a.kind === 'failed' ? this.view?.manager.bots.find((b) => b.name === a.title) : null
      const open = a.kind !== 'question' && a.botId && !a.id ? `data-bot="${esc(a.botId)}"` : stopped ? `data-act="open-bot" data-id="${esc(stopped.id)}"` : a.repository ? this._repositoryOpen(a) : a.id ? `data-line="${esc(a.id)}"` : ''
      const tone = { review: 'look', blocked: 'bad', failed: 'bad' }[a.kind] || ''
      const words = `<span class="chip ${tone}">${esc(KIND[a.kind] || a.kind)}</span><span>${esc(plainWords(a.title))}${a.times > 1 ? ` (${a.times} times)` : ''}</span>`
      return open ? `<button type="button" class="also" data-card="${n}" ${open}>${words}</button>` : `<p class="also" data-card="${n}">${words}</p>`
    }).join('')
    const cards = decide.map(card).join('')
    const rest = this._digest ? { ...this._digest, cards: (this._digest.cards || []).filter((c) => !merged.has(c.id)) } : null
    return '<div class="tray-slot" data-part="tray"></div>' + cards + digestHtml(rest)
      + (archived.length ? `<details class="archived-cards"><summary>Archived (${archived.length})</summary>${archived.map(card).join('')}</details>` : '')
      + rulesHtml(this._rules)
  }

  /** A card about a repository opens the page where the owner looks at it (studio-shape-acts.js). */
  _repositoryOpen(a) {
    return `data-act="repository" data-pid="${esc(a.repository.projectId)}" data-folder="${esc(a.repository.folderId)}" data-name="${esc(a.project || '')}"`
  }

  /** Mark cards read or archived, here and on the phone, and redraw at once. */
  async _markCards(cards, change) {
    const keys = cards.flatMap((c) => c.keys)
    for (const n of this._needs || []) {
      if (!keys.includes(n.key)) continue
      if (change.read !== undefined) n.read = change.read
      if (change.archived !== undefined) { n.archived = change.archived; if (change.archived) n.read = true }
    }
    this._last.panel = null
    this._putPanel()
    this._putDock()
    try {
      await call('/api/studio/cards', { keys, ...change })
    } catch (err) {
      this.actions.toast(err.message || 'That did not save', 'err')
      this._loadNeeds()
    }
  }

  /** Take back an answer the engine applied by default: the card is open again, for the owner alone. */
  async _takeBack(jobId, cardId) {
    try {
      this._digest = await call('/api/studio/digest', { action: 'take-back', jobId, cardId })
      this.actions.toast('Taken back. It waits for your answer')
      this._loadNeeds()
    } catch (err) {
      this.actions.toast(err.message || 'That could not be taken back', 'err')
    }
  }

  /** A card set aside, brought back now: it is in Needs you again. */
  async _bringBack(jobId, cardId) {
    try {
      await call('/api/studio/card', { chat: jobId, card: cardId, verb: 'snooze', choice: 'back' })
      this.actions.toast('Brought back')
      this._loadNeeds()
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'That could not be brought back', 'err')
    }
  }

  /** Remove a standing rule: it answers nothing from now on; what it answered stays answered. */
  async _removeRule(id) {
    try {
      this._rules = await call('/api/studio/card-rules', { action: 'remove', id })
      this.actions.toast('Rule removed')
      this._last.panel = null
      this._putPanel()
    } catch (err) {
      this.actions.toast(err.message || 'The rule was not removed', 'err')
    }
  }

  /**
   * "Always for this kind" on a waiting card, in a chat or on a job. Try: the answer picked in the card and whose
   * cards the rule is for go to the server, which says what the rule would have answered in the last 30 days;
   * nothing is saved. Save: the same answer is sent and kept as a rule.
   */
  async _always(el) {
    const cardEl = el.closest('[data-card]')
    const inChat = this.chat.contains(el)
    const card = (inChat ? this._chatCards : this._jobCards)?.get(cardEl?.dataset.card)
    const jobId = inChat ? this._chatId : this._job?.id
    const out = cardEl?.querySelector('[data-part="always-out"]')
    if (!card || !jobId || !out || this._answering) return
    if (el.dataset.always === 'cancel') { this._alwaysAsk = null; out.innerHTML = ''; return }
    try {
      if (el.dataset.always === 'try') {
        const verb = el.dataset.as
        const answers = verb === 'respond' ? answersFrom(cardEl, card.question.items) : undefined
        if (verb === 'respond' && !answers) return this.actions.toast('Pick an answer first', 'err')
        const ask = { jobId, cardId: card.id, verb, answers, always: scopeFrom(cardEl) }
        out.innerHTML = tryHtml(await call('/api/studio/card-rules', { action: 'try', ...ask }))
        this._alwaysAsk = ask
        return
      }
      const ask = this._alwaysAsk
      if (el.dataset.always !== 'save' || !ask || ask.cardId !== card.id) return
      this._answering = true
      await call('/api/studio/card', { chat: ask.jobId, card: ask.cardId, verb: ask.verb, answers: ask.answers, always: ask.always })
      this._alwaysAsk = null
      this.actions.toast('Answer sent. Rule saved')
      this.actions.refresh()
      this._loadNeeds()
      if (inChat) this._loadChat()
      else this.openJob(jobId)
    } catch (err) {
      this.actions.toast(err.message || 'The rule was not saved', 'err')
    }
    this._answering = false
  }

  async _loadNeeds() {
    this._needsAt = Date.now()
    try {
      // The digest rides on the same read; a server without one simply shows none.
      const [{ needs }, digest, rules] = await Promise.all([call('/api/studio/needs'), call('/api/studio/digest').catch(() => null), call('/api/studio/card-rules').catch(() => null)])
      this._needs = needs
      this._digest = digest
      this._rules = rules
      this._last.panel = null
      this._putPanel()
      this._putDock()
      this._putTop()
      // The manager's home says the same number as the bar, as soon as it is known.
      this._putManager()
      this.actions.redraw?.()
    } catch { /* the trouble list still shows; this is tried again on the next poll */ }
  }

  async _decide(id, decision) {
    try {
      await call('/api/studio/approval', { id, decision })
      this.actions.toast(decision === 'approve' ? 'Approved' : 'Rejected')
      this._needs = (this._needs || []).filter((a) => a.id !== id)
      this._last.panel = null
      this._putPanel()
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
  }

  /** A room was clicked: its project's page. */
  /** A project from the map or a list: the list of projects in A, and its page beside it in B. */
  openProject(name, { fly = false } = {}) {
    if (fly) this.actions.focusProject(name)
    if (this.tab !== 'projects' || this.cols.a.screen) this.show('projects')
    this._enter('b', () => this.openProjectPage(name))
    this._pick(name)
  }

  /** @returns {boolean} whether there was a panel to close */
  closePanel() {
    if (!this.tab) return false
    this.show(null)
    return true
  }

    _put(key, el, html) {
    if (this._last[key] === html) return
    this._last[key] = html
    el.innerHTML = html
  }

  /** The newest answer of `/api/studio`. */
setView(view) {
    this.view = view
    learnColours(view.manager?.bots)
    if (!this._shelfTouched) this._shelved = new Set(view.shelved || [])
    if (!this._rankTouched) this._ranked = view.ranked || []
    this._rankTouched = false
    this._shelfTouched = false
    this._putTop()
    this._putDock()
    this._putPanel()
    this._putCrew()
    if (this.chatBot) this._syncChatHead()
    if (this._colOf('settings')) this._putSettingsCrew()
    this._putProject()
    if (this._colOf('first')) this._putFirst()
    // A yard that has not had its first job opens on its first run, once per visit; after that the
    // top bar keeps naming the step that is left, so closing the sheet never loses the way.
    this._firstCheck()
    if (this._first?.left?.length && Date.now() - (this._firstAt2 || 0) > 20_000) {
      this._firstAt2 = Date.now()
      call('/api/studio/first-run').then((first) => { if (first) { this._first = first; this._putTop() } }).catch(() => {})
    }
    if (Date.now() - (this._needsAt || 0) > NEEDS_EVERY_MS) this._loadNeeds()
    // The Work list, while it is open, is read again every few polls: it is heavier than the board.
    if (this.tab === 'work' && !this.cols.a.screen && !this.cols.a.el.hidden && Date.now() - this._work.at > WORK_EVERY_MS) this._loadWork()
  }

  // ── the deck: top bar, dock, crew ────────────────────────────────────────────────

  _putTop() {
    const { manager: m, plans } = this.view
    // The whole sentence where there is room; on a narrow window, only how many are at work.
    const busy = m.bots.filter((b) => b.status === 'running').length
    // What waits for the owner is counted once: the top bar says the same number as the bell and the bays.
    const waiting = waitingCount(this._cards || this._needs || [])
    const said = m.state.replace(/ \d+ things? needs? a look\./, '')
    // Pairing a phone is optional: it never keeps the top bar asking on its own.
    const left = (this._first?.left || []).filter((s) => s !== 'phone')
    const stepNames = { name: 'name your yard', setup: 'connect an AI', crew: 'pick a crew', chat: 'say hello to a bot', project: 'add a project', job: 'give a first job' }
    const next = left.length && !busy ? `<button type="button" class="next-step" data-first-step="${esc(left[0])}">Next: ${esc(stepNames[left[0]] || 'finish setting up')}</button>` : ''
    const stopped = m.bots.some((b) => b.status === 'error')
    const light = stopped ? 'bad' : busy ? 'go' : ''
    const yours = waiting ? `<button type="button" class="chip yours state-yours" data-act="needs" title="Open Needs you">${waiting} for you</button>` : ''
    this._put('state', this.top.querySelector('.studio-state'), next
      ? next
      : `<i class="dot ${light}" aria-hidden="true"></i><span class="long" title="${esc(said)}">${esc(said)}</span><span class="short">${busy ? `${busy} working` : 'All free'}</span>${yours}`)
    const meter = (name, plan) => {
      if (!plan) return ''
      const share = Math.min(1, Math.max(0, plan.week || 0))
      const level = share >= 0.9 ? 'bad' : share >= 0.75 ? 'warn' : ''
      return `<span class="meter ${level}" title="${name}: ${Math.round(share * 100)}% of this week's limit is used"><b>${name}</b><i class="bar-track"><i class="bar-fill ${level}" style="width:${Math.round(share * 100)}%"></i></i><em>${Math.round(share * 100)}%</em></span>`
    }
    const meters = plans ? meter('Claude', plans.claude) + meter('Codex', plans.codex) : ''
    this._put('meters', this.top.querySelector('[data-part="meters"]'), meters)
    // With no limit to show, the button says what it opens instead of standing empty.
    this.top.querySelector('.usage-open').classList.toggle('bare', !meters)
  }

  get usageOpen() { return Boolean(this._usagePop && !this._usagePop.hidden) }

  /** The list under the meters: every AI the crew runs on, what is used and what is left. Read on each open. */
  async openUsage() {
    this.closeRunning()
    const pop = (this._usagePop = this.root.querySelector('.usage-pop'))
    const button = this.top.querySelector('.usage-open')
    pop.hidden = false
    this._placeUsage()
    button.setAttribute('aria-expanded', 'true')
    if (!pop.firstElementChild.innerHTML) pop.firstElementChild.innerHTML = '<p class="u-empty">Reading what each AI has used…</p>'
    const seq = (this._usageSeq = (this._usageSeq || 0) + 1)
    try {
      const data = await call('/api/studio/usage')
      if (seq === this._usageSeq && this.usageOpen) pop.firstElementChild.innerHTML = usageHtml(data)
    } catch (err) {
      if (seq === this._usageSeq && this.usageOpen) pop.firstElementChild.innerHTML = `<p class="u-empty">${esc(err.message || 'The usage could not be read')}</p>`
    }
  }

  /** Under its button, its right edge on the button's, kept inside the window. */
  _placeUsage() {
    const b = this.top.querySelector('.usage-open').getBoundingClientRect()
    const host = this.root.getBoundingClientRect()
    this._usagePop.style.top = `${Math.round(b.bottom - host.top + 10)}px`
    this._usagePop.style.right = `${Math.max(8, Math.round(host.right - b.right))}px`
  }

  get runningOpen() { return Boolean(this._runningPop && !this._runningPop.hidden) }

  /** The chip's numbers, and the list when it is open. */
  async _readRunning() {
    if (this._runningBusy) return
    this._runningBusy = true
    try {
      const data = await call('/api/studio/running')
      const chip = this.top.querySelector('[data-part="run-chip"]')
      if (chip) { chip.textContent = chipText(data) || 'PC'; chip.dataset.level = chipLevel(data) }
      this._runningData = data
      this._drawRunning()
    } catch (err) {
      if (this.runningOpen && !this._runningHtml) this._runningPop.firstElementChild.innerHTML = `<p class="u-empty">${esc(err.message || 'What runs could not be read')}</p>`
    } finally { this._runningBusy = false }
  }

  /** The open list from the last answer, with the Stop button that waits for its second click. */
  _drawRunning() {
    if (!this.runningOpen || !this._runningData) return
    const html = runningHtml(this._runningData, Date.now(), { asking: this._stopAsk || '' })
    if (html !== this._runningHtml) this._runningPop.firstElementChild.innerHTML = this._runningHtml = html
  }

  /** Stop a heavy job whose run has ended: the first click asks, the second within six seconds does it. */
  async _stopHeavy(runId) {
    clearTimeout(this._stopTimer)
    if (this._stopAsk !== runId) {
      this._stopAsk = runId
      this._stopTimer = setTimeout(() => { this._stopAsk = ''; this._drawRunning() }, 6000)
      return this._drawRunning()
    }
    this._stopAsk = ''
    try {
      await call('/api/studio/running/stop', { runId })
    } catch (err) {
      this._runningPop.firstElementChild.insertAdjacentHTML('afterbegin', `<p class="u-empty">${esc(err.message || 'It could not be stopped')}</p>`)
      this._runningHtml = ''
      return undefined
    }
    return this._readRunning()
  }

  openRunning() {
    this.closeUsage()
    const pop = (this._runningPop = this.root.querySelector('.running-pop'))
    pop.hidden = false
    this._placeRunning()
    this.top.querySelector('.run-btn').setAttribute('aria-expanded', 'true')
    if (!pop.firstElementChild.innerHTML) pop.firstElementChild.innerHTML = runningHtml(null)
    this._readRunning()
    clearInterval(this._runningFast)
    this._runningFast = setInterval(() => (this.runningOpen ? this._readRunning() : clearInterval(this._runningFast)), 5_000)
  }

  _placeRunning() {
    const b = this.top.querySelector('.run-btn').getBoundingClientRect()
    const host = this.root.getBoundingClientRect()
    this._runningPop.style.top = `${Math.round(b.bottom - host.top + 10)}px`
    this._runningPop.style.right = `${Math.max(8, Math.round(host.right - b.right))}px`
  }

  closeRunning() {
    if (!this.runningOpen) return false
    this._runningPop.hidden = true
    clearInterval(this._runningFast)
    this.top.querySelector('.run-btn').setAttribute('aria-expanded', 'false')
    return true
  }

  closeUsage() {
    if (!this.usageOpen) return false
    this._usagePop.hidden = true
    this.top.querySelector('.usage-open').setAttribute('aria-expanded', 'false')
    return true
  }

  /** Where the owner is: the page open in the first column, or else the home under it. */
  _here() {
    const A = this.cols.a
    return A.el.hidden ? `home:${this.home}` : A.screen || this.tab
  }

  _putDock() {
    const m = this.view.manager
    // The badge is THE Needs-you number: cards that wait for the owner's answer (lib/cards.mjs), the same on
    // the crew map's owner plate, the bay tags, the sheet and the phone.
    const waiting = waitingCount(this._cards || this._needs || [])
    const counts = {
      attention: waiting,
      // Work still open (running, up next, blocked), in the Work list's own unit; an older service sends only the board's lines.
      work: m.work ? m.work.open : m.lines.filter((l) => l.open && !this._cleared.has(l.id)).length,
    }
    const here = this._here()
    const items = this._dockItems()
    const entry = (d) => {
      const on = here === d.id
      const count = counts[d.id] ? `<b class="count ${d.id === 'attention' ? 'yours' : ''}">${counts[d.id]}</b>` : ''
      return `<button type="button" ${d.home ? `data-home="${d.home}"` : `data-tab="${d.id}"`} class="nav-item ${on ? 'on' : ''}" ${on ? 'aria-current="page"' : ''} title="${esc(d.title || d.name)}${d.key ? ` (${d.key})` : ''}">
      ${ICONS[d.icon]}<span>${esc(d.name)}</span>${count}${d.key ? `<kbd aria-hidden="true">${d.key}</kbd>` : ''}</button>`
    }
    const groups = Object.keys(DOCK_GROUPS).map((g) => [g, items.filter((d) => d.group === g)]).filter(([, list]) => list.length)
    this._put('dock', this.dock, `<div class="nav-head"><strong>All pages</strong><button type="button" class="btn icon ghost" data-act="nav-close" aria-label="Close the list of pages">${CLOSE_ICON}</button></div>
    <div class="nav-scroll">${groups.map(([g, list]) => `<div class="nav-group" role="group" ${DOCK_GROUPS[g] ? `aria-label="${DOCK_GROUPS[g]}"` : ''}>${DOCK_GROUPS[g] ? `<h2 class="nav-label">${DOCK_GROUPS[g]}</h2>` : ''}${list.map(entry).join('')}</div>`).join('')}</div>
    <div class="nav-foot">
      <button type="button" class="nav-item" data-act="shift"><span class="when-day">${ICONS.moon}</span><span class="when-night">${ICONS.sun}</span><span class="when-day">Night</span><span class="when-night">Day</span></button>
      <button type="button" class="nav-item" data-act="help">${ICONS.help}<span>Keys and help</span></button>
    </div>`)
    this._putTabs()
  }

  /** The bar along the bottom of a narrow window: four places and the rest. */
  _putTabs() {
    if (!this.tabs || !this.view) return
    const here = this._here()
    const waiting = waitingCount(this._cards || this._needs || [])
    const open = this.root.classList.contains('nav-open')
    const at = open ? 'more' : here.startsWith('home:') ? 'home' : TABS.some((t) => t.id === here) ? here : 'more'
    this._put('tabs', this.tabs, TABS.map((t) => `<button type="button" data-go="${t.id}" class="${at === t.id ? 'on' : ''}" ${at === t.id ? 'aria-current="page"' : ''}>${ICONS[t.icon]}<span>${t.name}</span>${t.id === 'attention' && waiting ? `<b class="count yours">${waiting}</b>` : ''}</button>`).join(''))
  }

  /**
   * The crew along the bottom, each in a fixed place by the chain of command (the server's order), with a
   * gap between tiers. Who is working shows on the bot (its light and what it is on), never by moving it.
   */
  _putCrew() {
    const crew = this.view.manager.bots
    this._put('crew', this.crewBar, crew.map((b, n) => {
      const many = busyWords(b.jobs)
      // What it is on, from the one place that words it (bot-words.js); a bot that holds a job with no run going
      // gets the amber light the yard gives it.
      const d = botDoing(b)
      const tier = n > 0 && b.tier !== crew[n - 1].tier ? `<i class="tier-gap" aria-hidden="true"></i>` : ''
      return `${tier}<button type="button" class="mate ${esc(b.status)}${d.state === 'holds' ? ' holds' : ''} ${this.chatBot === b.id ? 'on' : ''}" style="${botStyle(b.name)}" data-bot="${esc(b.id)}" title="${esc(b.name)}: ${esc(d.line)}${many ? `\n${esc(jobsTitle(b.jobs))}` : ''}" aria-label="${esc(b.name)}: ${esc(d.line)}${b.copies ? `, on ${esc(b.on)}` : ''}">
        <span class="who">${this._face(b)}<i class="light"></i></span>
        <span class="text"><b>${esc(b.name.split(' ')[0])}${copyTag(b)}</b><small>${esc(d.short)}</small></span>
      </button>`
    }).join(''))
    this._putManager()
  }

  /**
   * The manager's home: what a narrow window shows in place of the yard. What waits for the owner, who is
   * working on what, and every project with its counts; each line opens the thing it names.
   */
  _putManager() {
    if (!this.manager || !this.view) return
    const show = this.narrow && this.home === 'yard'
    this.manager.hidden = !show
    if (!show) return
    const m = this.view.manager
    const waiting = waitingCount(this._cards || this._needs || [])
    const busy = m.bots.filter((b) => b.status === 'running')
    const rest = m.bots.filter((b) => b.status !== 'running')
    const bot = (b) => { const d = botDoing(b); return `<button type="button" class="mh-row" data-bot="${esc(b.id)}" style="${botStyle(b.name)}">${this._face(b)}<span class="mh-text"><b>${esc(b.name)}</b><small>${esc(d.line)}</small></span><i class="dot ${esc(b.status)}${d.state === 'holds' ? ' warn' : ''}" aria-hidden="true"></i></button>` }
    const project = (p) => {
      const parts = [p.running ? `<span class="go">${p.running} in hand</span>` : '', p.queued ? `${p.queued} waiting` : '', p.blocked ? `<span class="bad">${p.blocked} blocked</span>` : '', p.doneToday ? `${p.doneToday} done today` : ''].filter(Boolean)
      return `<button type="button" class="mh-row" data-project="${esc(p.name)}"><span class="mh-text"><b>${esc(p.name)}</b><small>${parts.join(', ') || 'Nothing open'}</small></span>${ICONS.back.replace('<svg', '<svg class="mh-go"')}</button>`
    }
    const trouble = m.trouble.filter((t) => t.level === 'bad').slice(0, 3)
    this._put('manager', this.manager, `
      <header class="mh-head"><h1>${esc(this.view.yard || 'Your yard')}</h1><p>${busy.length ? `${busy.length} of ${m.bots.length} bots working` : `All ${m.bots.length} bots are free`}</p></header>
      <button type="button" class="mh-needs ${waiting ? 'yours' : ''}" data-go="attention"><b>${waiting || 'Nothing'}</b><span>${waiting === 1 ? 'waits for your answer' : waiting ? 'wait for your answer' : 'waits for you'}</span>${ICONS.back.replace('<svg', '<svg class="mh-go"')}</button>
      ${trouble.length ? `<section><h2>Stopped</h2>${trouble.map((t) => `<p class="mh-trouble"><i class="dot bad" aria-hidden="true"></i>${esc(t.text)}</p>`).join('')}</section>` : ''}
      <section><h2>Working now</h2>${busy.length ? busy.map(bot).join('') : '<p class="none">No bot is working. Give the crew a job.</p>'}</section>
      <section><h2>Projects</h2>${m.projects.length ? m.projects.map(project).join('') : '<p class="none">No projects yet. A project is a folder of code the crew works in.</p>'}</section>
      ${rest.length ? `<section><h2>The rest of the crew</h2>${rest.map(bot).join('')}</section>` : ''}
      <button type="button" class="btn primary mh-new" data-act="new-job">${ICONS.plus}<span>New job</span></button>`)
  }

  _managerClick(e) {
    const el = e.target.closest('[data-bot],[data-project],[data-go],[data-act]')
    if (!el) return
    if (el.dataset.bot) return this.actions.pickBot(el.dataset.bot)
    if (el.dataset.project) return this.openProject(el.dataset.project)
    if (el.dataset.go) return this._tabOpen(el.dataset.go)
    if (el.dataset.act === 'new-job') return this._beside(() => this.openNewJob())
  }

  // ── the panel ────────────────────────────────────────────────────────────────────

  _putPanel() {
    if (!this.tab || !this.view || this.cols.a.screen) return
    const m = this.view.manager
    const A = this.cols.a.el
    // Needs you and Work are wider than the other lists: a card is read, and the work has its tabs and filters.
    A.classList.toggle('tab-wide', this.tab === 'attention' || this.tab === 'work')
    // A list's name and what it is for go in the column's own head, which stays put while the list scrolls.
    const head = (title, sub = '') => {
      A.querySelector('.col-head strong').textContent = title
      A.querySelector('.col-head p').textContent = sub
      return ''
    }
    let html = ''
    if (this.tab === 'attention') {
      const asks = this._asks()
      const waiting = waitingCount(this._cards || [])
      const also = (this._alsoHtml || '') + m.trouble.map((t) => `<p class="trouble ${esc(t.level)}"><i class="dot ${esc(t.level)}" aria-hidden="true"></i><span>${esc(t.text)}</span></p>`).join('')
      html = head('Needs you', waiting ? `${waiting} ${waiting === 1 ? 'card waits' : 'cards wait'} for your answer` : 'Your answers and approvals')
        + (waiting ? asks : `<p class="none">${(this._cards || []).some((a) => a.repository && !a.archived) ? 'A repository needs you to look at it, under Also going on.' : 'Nothing waits for your answer. The crew is getting on with it.'}</p>${asks}`)
        + (also ? `<h3>Also going on</h3><div class="also-list">${also}</div>` : '')
        + (m.feed.length ? `<h3>Lately</h3><div class="feed">${m.feed.slice(0, SHOWN_FEED).map((f) => `<p class="event ${esc(f.kind)}"><time>${clock(f.at)}</time><span>${esc(f.text)}</span></p>`).join('')}</div>` : '')
    } else if (this.tab === 'work') {
      head('Work', 'Every piece of work. A build with its checks and fixes is one row; Up next is in the order it starts')
      return this._putWork()
    } else if (this.tab === 'projects') {
      const order = this._rankedProjects()
      html = head('Projects', 'Ranked: a free bot takes the next job from the highest project with work for it')
        + `<button class="find add" data-act="project-new">${ICONS.plus}<span>Add a project</span></button>`
        + `<button class="find add" data-act="find-projects" ${this._sync?.busy ? 'disabled' : ''}>${ICONS.search}<span>${this._sync?.busy ? 'Looking in your folders and GitHub…' : 'Find projects'}</span></button>`
        + this._syncHtml()
        + (order.length ? '' : '<p class="none">No projects yet. A project is a folder of code the crew works in.</p>')
        + this._projectRows(order)
    }
    this._put('panel', this.panel.querySelector('.sheet-body'), html)
    this._applyPick()
    // The dock's badge is counted from the cards just drawn.
    this._putDock()
  }

  /** A project page's folders, routines and spend, read when the page opens and again after a minute. */
  async _loadProject(id) {
    const known = this._projectInfo.get(id)
    if (known && (known.loading || Date.now() - known.at < 60_000)) return
    this._projectInfo.set(id, { ...known, loading: true })
    try {
      const [page, github] = await Promise.all([call(`/api/studio/project?id=${encodeURIComponent(id)}`), call(`/api/studio/github-issues?project=${encodeURIComponent(id)}`).catch(() => null)])
      this._projectInfo.set(id, { page: { ...page, github }, at: Date.now() })
    } catch (err) {
      this._projectInfo.set(id, { page: known?.page || null, at: Date.now() })
      if (!known?.page) this.actions.toast(err.message || 'The project could not be read', 'err')
    }
    this._last.project = null
    this._putProject()
  }

  // ── a project's page ─────────────────────────────────────────────────────────────

  /** A project's page, in the column it is opened in: its goal, what is going on, the lead's plan, the rest. */
  openProjectPage(name) {
    const p = this.view?.manager.projects.find((x) => x.name === name)
    this._openSheet('project', name, '', { wide: false })
    this._reopen = () => this.openProjectPage(name)
    this._projectName = name
    this._goalEditing = false
    ++this._sheetSeq
    this._last.project = null
    this._putProject()
    if (p) this._loadProject(p.id)
  }

  /** What the lead does with a project that has no goal, from his own rules (the crew's goal rules). */
  _standing(name) {
    if (this._shelved?.has(name)) return 'It is on the shelf: The lead gives nobody work here until you take it off.'
    const live = this._rankedProjects().filter((x) => !this._shelved.has(x.name))
    const at = live.findIndex((x) => x.name === name)
    const rank = at < 0 ? '' : ` It is rank ${at + 1} of ${live.length}: a free bot takes work here only when the projects above have none it can do.`
    return `Without one, the lead works from what the project is and its own plan and notes, and briefs nothing toward a finish line.${rank} Set a goal to give the crew one.`
  }

  /** Switch a project's GitHub issues or pull requests on or off (docs/issue-to-pr.md). */
  async _githubSwitch(el) {
    const id = el.dataset.project
    try {
      const github = await call('/api/studio/github-issues', { project: id, [el.dataset.switch]: el.checked })
      const known = this._projectInfo.get(id)
      if (known?.page) this._projectInfo.set(id, { ...known, page: { ...known.page, github } })
      const which = el.dataset.switch
      this.actions.toast(which === 'every' ? (el.checked ? 'Every project\'s open issues are now read' : 'Only projects switched on by name are read') : el.checked ? (which === 'prs' ? 'Its work now ends as pull requests' : github.needsLabel ? `Issues labelled "${github.label}" become jobs` : 'Its open issues become jobs') : 'Switched off')
      // The yard switch changes every project's page.
      if (which === 'every') for (const [pid, info] of this._projectInfo) if (pid !== id && info?.page) this._projectInfo.set(pid, { ...info, at: 0 })
    } catch (err) {
      el.checked = !el.checked
      this.actions.toast(err.message, 'err')
    }
    this._last.project = null
    this._putProject()
  }

  /** Draw the project page again from what is known; live parts change with every poll. */
  _putProject() {
    const col = this._colOf('project')
    if (!col || !this.view || this._goalEditing) return
    const name = this._projectName
    const m = this.view.manager
    const p = m.projects.find((x) => x.name === name)
    const body = col.el.querySelector('.sheet-body')
    if (!p) return this._put('project', body, '<p class="none">Nothing is known about this project yet.</p>')
    const info = this._projectInfo.get(p.id)
    const shelved = this._shelved.has(name)
    const live = this._rankedProjects().filter((x) => !this._shelved.has(x.name))
    const at = live.findIndex((x) => x.name === name)
    const bots = m.bots.filter((b) => p.bots.includes(b.name))
    col.el.querySelector('.col-head p').innerHTML = `${shelved ? 'On the shelf' : `Rank ${at + 1} of ${live.length}`}<span class="dot-sep"></span>${this._counts(p).replace(/<span>Nothing going<\/span>/, 'Nothing going')}`
    const html = repositoriesHtml(info?.page) + projectGoal(info?.page?.goal || (info && !info.loading ? { goal: '', about: '' } : null), { standing: this._standing(name) })
      + (p.unpushed ? `<p class="trouble info"><i></i>${p.unpushed} merged piece${p.unpushed === 1 ? ' is' : 's are'} not pushed yet</p>` : '')
      + `<h3>Going on now</h3>${this._lines(m.lines.filter((l) => l.project === name), shelved ? 'On the shelf: nothing is given out here.' : 'Nothing is running or queued here.')}`
      + (bots.length ? `<h3>Here now</h3>${bots.map((b) => `<button class="bot ${esc(b.status)}" data-bot="${esc(b.id)}"><span class="who">${this._face(b)}<i class="light"></i></span><span class="name">${esc(b.name)}</span><span class="model">${esc(b.model || '')}</span><span class="doing">${esc(botDoing(b).line)}</span></button>`).join('')}` : '')
      + projectPlan(info?.page?.plan)
      + (info?.page ? projectExtras(info.page) : '')
      + `<h3>Reviews</h3><div class="acts"><button class="btn ghost" data-act="reviews" data-project="${esc(p.id)}" data-title="${esc(name)}">Every piece approved or sent back, with its marks</button></div>`
      + githubHtml(p.id, info?.page?.github)
      + `<h3>Marketing</h3><div class="acts"><button class="btn" data-act="kit" data-project="${esc(p.id)}" data-title="${esc(name)}">Make the marketing kit</button></div>`
      + `<h3>Its place</h3><div class="acts">${shelved ? '' : `<button class="btn" data-act="rank" data-by="-1" data-project="${esc(name)}" ${at === 0 ? 'disabled' : ''}>Rank higher</button><button class="btn" data-act="rank" data-by="1" data-project="${esc(name)}" ${at === live.length - 1 ? 'disabled' : ''}>Rank lower</button>`}</div>
        <div class="acts"><button class="btn" data-act="fly" data-project="${esc(name)}">Show its bay</button><button class="btn ${shelved ? 'primary' : ''}" data-act="shelve" data-project="${esc(name)}" aria-pressed="${shelved}">${shelved ? 'Take off the shelf' : 'Put on the shelf'}</button></div>
        <div class="acts"><button class="btn ghost" data-act="project-edit" data-project="${esc(name)}">Name, folder, archive…</button></div>`
    this._put('project', body, html)
  }

  /** Edit the goal in place, or stop editing. */
  _goalEdit(on) {
    const col = this._colOf('project')
    const p = this.view?.manager.projects.find((x) => x.name === this._projectName)
    if (!col || !p) return
    const goal = this._projectInfo.get(p.id)?.page?.goal || { about: '', goal: '' }
    this._goalEditing = false
    this._last.project = null
    if (!on) return this._putProject()
    this._putProject()
    const card = col.el.querySelector('.goal-card')
    if (!card) return
    card.outerHTML = projectGoal(goal, { editing: true })
    this._goalEditing = true
    col.el.querySelector('.goal-edit textarea')?.focus()
  }

  async _saveGoal(form) {
    const p = this.view?.manager.projects.find((x) => x.name === this._projectName)
    if (!p || this._savingGoal) return
    const field = (k) => form.elements[k]?.value.trim() || ''
    this._savingGoal = true
    try {
      const done = await call('/api/studio/project-goal', { id: p.id, about: field('about'), goal: field('goal'), doneWhen: field('doneWhen'), shipBy: field('shipBy'), first: field('first'), parked: field('parked'), tell: form.elements.tell?.checked !== false })
      const info = this._projectInfo.get(p.id)
      if (info?.page) info.page.goal = done.goal
      this.actions.toast(!done.changed ? 'Nothing changed' : done.told ? 'Goal saved, and the lead is told' : 'Goal saved')
      this._goalEditing = false
      this._last.project = null
      this._putProject()
    } catch (err) {
      this.actions.toast(err.message || 'The goal was not saved', 'err')
    }
    this._savingGoal = false
  }

  /** The care level alone, from the goal card's row: only the CARE mark changes, and the lead is told what it means. */
  async _saveCare(level) {
    const p = this.view?.manager.projects.find((x) => x.name === this._projectName)
    if (!p || this._savingGoal) return
    this._savingGoal = true
    try {
      const done = await call('/api/studio/project-goal', { id: p.id, care: level, tell: true })
      const info = this._projectInfo.get(p.id)
      if (info?.page) info.page.goal = done.goal
      this.actions.toast(!done.changed ? 'It was already at that level' : `Care set to ${level}${done.told ? ', and the lead is told' : ''}`)
      this._last.project = null
      this._putProject()
    } catch (err) {
      this.actions.toast(err.message || 'The care level was not saved', 'err')
    }
    this._savingGoal = false
  }

  _counts(p) {
    const part = (n, word, level) => (n ? `<span class="${level}">${n} ${word}</span>` : '')
    // The same numbers and words as the sign over the project's bay.
    const c = this._bayCounts().get(p.name) || {}
    return part(c.build, 'building', 'go') + part(c.check, 'checking', 'go') + part(c.wait, 'waiting', '') + part(c.stop, 'stopped', 'bad') + part(c.you, c.you === 1 ? 'needs you' : 'need you', 'warn') + part(p.doneToday, 'done today', 'done')
      || '<span>Nothing going</span>'
  }

  // ── work in hand, and calling it off ─────────────────────────────────────────────

  _lines(all, none = 'No open jobs. Give the crew one with New job, or click a bot in the yard and tell it what to do.') {
    const m = this.view.manager
    const known = new Set(m.lines.map((l) => l.id))
    for (const id of this._cleared) if (!known.has(id)) this._cleared.delete(id)
    const lines = all.filter((l) => l.open && !this._cleared.has(l.id)).slice(0, SHOWN_LINES)
    if (this._clearing && !m.lines.some((l) => l.id === this._clearing)) this._clearing = null
    return lines.length
      ? lines.map((l) => (l.id === this._clearing
        ? `<div class="ask">
          <p><b>Clear ${esc(l.ref)}?</b> It stops and closes, its checks too. It can be reopened from its page.</p>
          <button class="btn primary" data-clear="${esc(l.id)}" data-answer="yes">Clear it</button>
          <button class="btn ghost" data-clear="${esc(l.id)}" data-answer="no">Keep it</button>
        </div>`
        : `<div class="row"><button class="line ${l.late ? 'late' : ''}" style="${l.bot ? botStyle(l.bot) : ''}" data-line="${esc(l.id)}" data-job="${esc(l.ref)}" data-bot="${esc(m.bots.find((b) => b.name === l.bot)?.id || '')}">
        <span class="ref">${esc(l.ref)}</span><span class="title">${prioMark(l.priority)}${esc(l.title)}</span>
        <span class="stage ${esc(STAGE[l.pill || l.stage]?.[1] || '')}" title="${esc([DESCRIBE.status[STAGE[l.pill || l.stage]?.[0]], l.steps.map((s, i) => `${STEP_NAMES[i]}: ${s}`).join(', ')].filter(Boolean).join('. '))}">${esc(STAGE[l.pill || l.stage]?.[0] || l.stage)}</span>
        <span class="note">${esc(noteOf(l))}</span>
      </button>${CLEARABLE.has(l.stage) ? `<button class="clear" data-clear="${esc(l.id)}" title="Clear ${esc(l.ref)}: no longer needed" aria-label="Clear ${esc(l.ref)}">${CLOSE_ICON}</button>` : ''}</div>`)).join('')
      : `<p class="none">${none}</p>`
  }

  _putLines() {
    this._putPanel()
    this._last.project = null
    this._putProject()
    this._putDock()
  }

  /** The cross on a line asks first; only "Clear it" closes anything. */
  async _askClear(id, answer) {
    if (!answer) { this._clearing = id; return this._putLines() }
    this._clearing = null
    if (answer !== 'yes') return this._putLines()
    const line = this.view.manager.lines.find((l) => l.id === id)
    try {
      await call('/api/studio/job', { id, action: 'clear' })
      this._cleared.add(id)
      this.actions.toast(`${line?.ref || (this._work.data?.rows || []).find((l) => l.id === id)?.ref || 'The job'} is cleared`)
      this.actions.refresh()
      if (this.tab === 'work') this._loadWork()
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
    this._putLines()
  }

  // ── what a bot looks like ────────────────────────────────────────────────────────

  /** A bot's portrait, or its initial on a colour of its own where nobody has drawn it yet. */
  _face(bot) {
    const src = this.view?.faces?.[bot.id]
    return src
      ? `<img class="face" src="${esc(src)}" alt="" draggable="false">`
      : `<i class="face plain" style="--hue:${hueOf(bot.name)};${botStyle(bot.name)}" aria-hidden="true">${esc(bot.name.slice(0, 1))}</i>`
  }

  /** Dress each bot of the crew in a roster as itself: its own colour and the kit its job wears. */

  // ── the screens that are rooms ───────────────────────────────────────────────────

  /** Which screen a room on the map opens, if it is one of those rooms. */
  screenOf(room) {
    return (this.on && this.view?.screens?.find((s) => s.room === room)?.id) || null
  }

  /** Show the sheet with a title, ready to be filled. */
  _openSheet(id, title, sub, { wide = false } = {}) {
    const col = this.cur
    // Opened from the dock, a room or a list: a fresh start. Opened from inside the column: one step deeper.
    // Reopened in place (after a change on it), it keeps the way back.
    if (this._freshB && col === this.cols.b) col.stack = []
    else if (!this._navigating && id !== col.screen) col.stack = []
    this._freshB = false
    this._confirmAsk(null)
    const fresh = col.el.hidden
    const same = col.screen === id
    if (!same) this._leaveOwnPage(col)
    col.el.classList.toggle('wide', wide)
    // Launch is a board: its sheet takes the whole deck, so nothing scrolls sideways while the screen has room.
    col.el.classList.toggle('fill', id === 'launch')
    col.el.classList.remove('tab-wide')
    col.screen = id
    if (col === this.cols.a) { this.tab = null; this.root.classList.add('studio-open') }
    const body = col.el.querySelector('.sheet-body')
    this._last.sheet = this._last['sheet-projects'] = this._last.project = null
    col.el.hidden = false
    col.el.querySelector('.col-head strong').textContent = title
    col.el.querySelector('.col-head p').textContent = sub
    if (!same) body.innerHTML = SKELETON
    if (!same) body.scrollTop = 0
    this._putDock()
    this._syncBack(col)
    if (!same || fresh) this._animate(col, fresh)
    this._layout()
    // A sheet that opens takes the focus itself: Tab goes on into it, Esc closes it, and no one button is ringed.
    if (fresh) col.el.focus({ preventScroll: true })
    return body
  }

  /** Give the crew a job from the map. The lead gets it unless a bot is picked. */
  /** @param {string} [project] the project's name the job is for; with one project it is that one */
  openNewJob(project = '') {
    const m = this.view.manager
    const pick = m.projects.find((p) => p.name === project)?.id || (m.projects.length === 1 ? m.projects[0].id : '')
    const body = this._openSheet('newjob', 'New job', 'The lead takes it and hands it on, unless you pick who does it')
    body.innerHTML = `<form class="fields newjob">
      <label class="stack">What should be done<input name="title" maxlength="180" required placeholder="One line, the outcome you want"></label>
      <label class="stack">Details<textarea name="description" rows="6" placeholder="What done looks like, where to look, what not to touch"></textarea></label>
      <div class="pair">
        <label class="stack">Project<select name="projectId"><option value="">None</option>${m.projects.map((p) => `<option value="${esc(p.id)}"${p.id === pick ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label class="stack">Who<select name="botId"><option value="">The lead decides</option>${m.bots.filter((b) => b.status !== 'paused').map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select></label>
      </div>
      <div class="acts"><button class="btn primary" type="submit">Give the job</button></div>
    </form>`
    body.querySelector('input').focus()
  }

  async _addJob() {
    const form = this.sheet.querySelector('form')
    if (!form?.reportValidity() || this._adding) return
    this._adding = true
    const field = (name) => form.elements[name].value.trim()
    try {
      const job = await call('/api/studio/job', { action: 'add', title: field('title'), description: field('description'), ...(field('projectId') ? { projectId: field('projectId') } : {}), ...(field('botId') ? { botId: field('botId') } : {}) })
      this.actions.toast(`Job given${job.ref ? ` (${job.ref})` : ''}`)
      this.closeSheet()
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'The job was not given', 'err')
    }
    this._adding = false
  }

  /** One tap opens one marketing-kit job for the project (kitJob): no card, the kit's own gates stay. */
  async _kitJob(projectId, name) {
    if (this._adding) return
    this._adding = true
    const { body, artist } = kitJob(this.view?.manager.bots || [], projectId, name)
    try {
      const job = await call('/api/studio/job', body)
      this.actions.toast(`Kit job given${job.ref ? ` (${job.ref})` : ''}${artist ? ` to ${artist.name}` : ''}`)
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'The job was not given', 'err')
    }
    this._adding = false
  }

  // ── a job, and every job ─────────────────────────────────────────────────────────

  /**
   * One job: where it stands, what was asked, what it made and cost, and what was last said on it.
   * `id` is its id, or the engine's number from a link in a message.
   */
  async openJob(id, { editing = false } = {}) {
    const line = this.view.manager.lines.find((l) => l.id === id)
    this._openSheet('job', line ? `${line.ref} ${line.title}` : 'Job', line ? `${line.project || 'No project'}${line.bot ? `, ${line.bot}` : ''}: ${line.note || line.stage}` : '', { wide: true })
    this._reopen = () => this.openJob(id)
    const seq = ++this._sheetSeq
    const job = await this._fill('job', seq, () => call(`/api/studio/job?id=${encodeURIComponent(id)}`), (j) => {
      this._job = j
      // The questions a bot put on this job, answered right here.
      this._jobCards = new Map((j.questions || []).map((q) => [q.id, { id: q.id, state: 'pending', kind: q.kind, title: q.title, question: q, at: Date.now() }]))
      const cards = [...this._jobCards.values()].map((c) => this._card(c)).join('')
      const m = this.view.manager
      const lineNow = line || m.lines.find((l) => l.id === j.id)
      const bot = m.bots.find((b) => b.id === j.botId || b.name === j.bot)
      return jobScreen(j, { line: lineNow, steps: STEP_NAMES, cards, bot, editing, crew: m.bots, projects: m.projects })
    })
    const col = this._colOf('job')
    if (!job || !col) return
    // Right under the summary: what the bot on it is doing now, or did in its last run, step by step like its own
    // transcript. A run that is going follows its newest step; one that has ended shows its last steps first.
    const shown = job.runs.find((r) => r.status === 'running' || r.status === 'queued') || job.runs[0]
    const spot = col.el.querySelector('[data-part="job-feed"]')
    if (shown && spot) {
      const live = shown.status === 'running' || shown.status === 'queued'
      const who = esc(shown.bot.split(' ')[0])
      spot.innerHTML = `<div class="job-feed-head"><h3>${live ? `What ${who} is doing now` : `What ${who} did in its last run`}</h3><button type="button" class="link" data-act="open-run" data-id="${esc(shown.id)}">Open the whole run</button></div>${feedFrameHtml()}`
      const jobSeq = col.seq
      this._followRun(spot.querySelector('[data-part="run-feed"]'), shown.id, () => this._colOf('job') === col && col.seq === jobSeq && this._job?.id === job.id, null, { keep: 30 })
    }
    col.el.querySelector('.col-head strong').textContent = `${job.ref} ${job.title}`
    if (!line) col.el.querySelector('.col-head p').textContent = [job.project || 'No project', job.bot].filter(Boolean).join(', ')
  }

  async _jobAct(action) {
    if (!this._job) return
    const run = async () => {
      try {
        await call('/api/studio/job', { action, id: this._job.id })
        this.actions.toast({ stop: 'Run stopped', cancel: 'Job cancelled', reopen: 'Job reopened', retry: 'Asking for a free model now' }[action])
        this.actions.refresh()
        this.openJob(this._job.id)
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    }
    if (action === 'stop' || action === 'retry') return run()
    // Both wake or stop a bot: each asks first.
    if (action === 'reopen') return this._confirmAsk(`<b>Reopen ${esc(this._job.ref)}?</b> ${esc(this._job.bot || 'The bot on it')} is woken and starts on it again. Add a comment first if it should do something new.`, 'Reopen', run)
    this._confirmAsk(`<b>Cancel ${esc(this._job.ref)}?</b> The crew stops work on it. It can be reopened from its page later.`, 'Cancel the job', run)
  }

  async _saveJob(form) {
    const j = this._job
    if (!j || !form.reportValidity()) return
    const now = { title: form.elements.title.value.trim(), description: form.elements.description.value, priority: form.elements.priority.value, projectId: form.elements.projectId.value, botId: form.elements.botId.value }
    const was = { title: j.title, description: j.description, priority: j.priority, projectId: j.projectId, botId: j.botId }
    const changes = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== was[k]))
    // The page shows the title made plain; an untouched title is never written back in that form.
    if (changes.title === j.title) delete changes.title
    if (!Object.keys(changes).length) return this.openJob(j.id)
    try {
      await call('/api/studio/job', { action: 'edit', id: j.id, changes })
      this.actions.toast(`${j.ref} saved`)
      this.actions.refresh()
      this.openJob(j.id)
    } catch (err) {
      this.actions.toast(err.message || 'The job was not saved', 'err')
    }
  }

  /** A file from this computer, attached to the open job. */
  async _attach(input) {
    const file = input.files?.[0]
    const j = this._job
    input.value = ''
    if (!file || !j) return
    if (file.size > 10 * 1024 * 1024) return this.actions.toast('Files are limited to 10 MB', 'err')
    this.actions.toast(`Attaching ${file.name}…`)
    try {
      const res = await fetch(`/api/studio/attach?id=${encodeURIComponent(j.id)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `${res.status}`)
      this.actions.toast(`${file.name} is attached to ${j.ref}`)
      this.openJob(j.id)
    } catch (err) {
      this.actions.toast(err.message || 'The file was not attached', 'err')
    }
  }

  async _jobChanges() {
    const el = this.deck.querySelector('[data-part="job-changes"]')
    if (!el || !this._job) return
    el.innerHTML = '<p class="none">Reading the branch…</p>'
    try {
      el.innerHTML = `<h3>The changes</h3>${changesHtml(await call(`/api/studio/job/changes?id=${encodeURIComponent(this._job.id)}`))}`
    } catch (err) {
      el.innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
    el.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  _docBox(key) {
    return [...this.sheet.querySelectorAll('[data-doc]')].find((d) => d.dataset.doc === key)
  }

  _docEdit(key) {
    const doc = this._job?.documents.find((d) => d.key === key)
    const box = this._docBox(key)
    if (!doc || !box) return
    box.querySelector('[data-part="doc-text"]').outerHTML = `<div class="fields instr-edit" data-part="doc-text"><textarea rows="18" spellcheck="false">${esc(doc.body)}</textarea>
      <div class="acts"><button class="btn primary" data-act="doc-save" data-key="${esc(key)}">Save…</button><button class="btn ghost" data-act="doc-cancel">Keep it as it is</button></div></div>`
    box.querySelector('textarea').focus()
  }

  _docSave(key) {
    const doc = this._job?.documents.find((d) => d.key === key)
    const text = this._docBox(key)?.querySelector('textarea')?.value
    if (!doc || text == null) return
    if (text === doc.body) return this.actions.toast('Nothing changed')
    this._confirmAsk(`<b>Save “${esc(doc.title)}”?</b> ${esc(editSummary(doc.body, text))}. It becomes version ${doc.revision + 1}; version ${doc.revision} stays in its history.`, 'Save', async () => {
      try {
        await call('/api/studio/document', { action: 'save', id: this._job.id, key, body: text, base: doc.revisionId })
        this.actions.toast(`${doc.title} saved`)
        this.openJob(this._job.id)
      } catch (err) {
        this.actions.toast(err.message || 'The document was not saved', 'err')
      }
    })
  }

  async _docHistory(key) {
    const el = this._docBox(key)?.querySelector('[data-part="doc-history"]')
    if (!el) return
    el.innerHTML = '<p class="none">Reading…</p>'
    try {
      const { revisions } = await call(`/api/studio/job/document?id=${encodeURIComponent(this._job.id)}&key=${encodeURIComponent(key)}`)
      el.innerHTML = docHistory(key, revisions)
    } catch (err) {
      el.innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
  }

  _docRestore(key, revision, number) {
    const doc = this._job?.documents.find((d) => d.key === key)
    if (!doc) return
    this._confirmAsk(`<b>Restore version ${esc(number)} of “${esc(doc.title)}”?</b> It is saved as a new version; nothing is lost.`, 'Restore', async () => {
      try {
        await call('/api/studio/document', { action: 'restore', id: this._job.id, key, revision })
        this.actions.toast(`${doc.title} restored`)
        this.openJob(this._job.id)
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  /** Answer a question on the open job: a choice from its form, or a yes or no. */
  async _answerJobCard(id, verb, form) {
    const card = this._jobCards?.get(id)
    if (!card || !this._job || this._answering || verb === 'open') return
    let answers
    if (verb === 'respond') {
      answers = answersFrom(form, card.question.items)
      if (!answers) return this.actions.toast('Pick an answer or write one first', 'err')
    }
    this._answering = true
    try {
      await call('/api/studio/card', { chat: this._job.id, card: id, verb, answers })
      this.actions.toast('Answer sent')
      this.actions.refresh()
      this.openJob(this._job.id)
    } catch (err) {
      this.actions.toast(err.message || 'The answer was not sent', 'err')
    }
    this._answering = false
  }

  async _comment() {
    const form = this.sheet.querySelector('form.comment')
    if (!form?.reportValidity() || !this._job) return
    try {
      await call('/api/studio/job', { action: 'comment', id: this._job.id, text: form.elements.text.value.trim() })
      this.actions.toast('Comment added')
      this.openJob(this._job.id)
    } catch (err) {
      this.actions.toast(err.message || 'The comment was not added', 'err')
    }
  }

  // ── the Work list: one list, filtered in place ───────────────────────────────────

  /** Open the Work list on a tab and filters: "every job of this project" from a project's page, say. */
  openWork(pick = {}) {
    Object.assign(this._work, { tab: 'running', period: 'week', project: '', bot: '', q: '', limit: 40, ...pick, data: null, error: '' })
    this._last.panel = null
    this.show('work')
  }

  /** A tab, a period, a filter or more rows was chosen: note it, show it at once where it can be, and read. */
  _workPick(change, { keep = false, shell = false } = {}) {
    const w = this._work
    const same = Object.entries(change).every(([k, v]) => w[k] === v)
    if (same) return
    Object.assign(w, change)
    // A new tab or filter starts at the top with the first rows; "more" keeps the place.
    if (!keep) w.limit = 40
    if (shell) this._last.panel = null
    this._putWork()
    this._loadWork()
  }

  /** Read the list for the tab and filters in hand. A late answer for an older choice is dropped. */
  async _loadWork() {
    const w = this._work
    const seq = ++w.seq
    w.at = Date.now()
    const ask = new URLSearchParams({ tab: w.tab, period: w.period, limit: String(w.limit) })
    for (const key of ['project', 'bot', 'q']) if (w[key]) ask.set(key, w[key])
    const A = this.cols.a.el
    A.classList.add('reading')
    try {
      const data = await call(`/api/studio/work?${ask}`)
      if (seq !== w.seq) return
      w.data = data
      w.error = ''
    } catch (err) {
      if (seq !== w.seq) return
      w.error = err.message || 'the service did not answer'
    }
    A.classList.remove('reading')
    if (this.tab === 'work' && !this.cols.a.screen) this._putWork()
  }

  /**
   * Draw the Work list. The filters are drawn once (so a word being typed keeps the cursor); the tabs and the
   * rows under them are redrawn when they change.
   */
  _putWork() {
    if (this.tab !== 'work' || this.cols.a.screen) return
    const w = this._work
    const body = this.panel.querySelector('.sheet-body')
    const m = this.view?.manager
    const lists = { projects: w.data?.projects || (m?.projects || []).map((p) => ({ id: p.id, name: p.name })), bots: w.data?.bots || (m?.bots || []).map((b) => ({ id: b.id, name: b.name })) }
    const shell = `work|${w.project}|${w.bot}|${JSON.stringify(lists)}`
    if (this._last.panel !== shell || !body.querySelector('[data-part="work-rows"]')) {
      this._last.panel = shell
      this._last['work-tabs'] = this._last['work-rows'] = null
      body.innerHTML = workShell(w, lists)
    }
    // The answer in hand is for another tab while the new one is read: its rows wait, its counts stay.
    const view = w.data && w.data.tab === w.tab && (w.tab !== 'done' || w.data.period === w.period) ? w.data : null
    const tabs = body.querySelector('[data-part="work-tabs"]')
    this._put('work-tabs', tabs, workTabsHtml(w.data, w))
    // Where the tabs slide in one row (a narrow column), the one in hand is brought into sight.
    const on = tabs.querySelector('[aria-pressed="true"]')
    if (on && tabs.scrollWidth > tabs.clientWidth && (on.offsetLeft < tabs.scrollLeft || on.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) tabs.scrollLeft = Math.max(0, on.offsetLeft - 16)
    const known = new Set((m?.lines || []).map((l) => l.id))
    for (const id of this._cleared) if (!known.has(id) && !(w.data?.rows || []).some((l) => l.id === id)) this._cleared.delete(id)
    this._put('work-rows', body.querySelector('[data-part="work-rows"]'), workRowsHtml(view, w, {
      clearing: this._clearing || '', cleared: this._cleared,
      botIdOf: (name) => m?.bots.find((b) => b.name === name)?.id || '',
    }))
    this._applyPick()
  }

  async openConnectors({ q = this._connectQ || '' } = {}) {
    this._connectQ = q
    if (this.screen !== 'connectors') this._openSheet('connectors', 'Connectors', 'Services the crew may use, and the sign-ins the bots run on', { wide: true })
    this._reopen = () => this.openConnectors()
    const seq = ++this._sheetSeq
    const d = await this._fill('connectors', seq, () => call('/api/studio/connectors'), (data) => connectorsScreen(data, { q }))
    if (d) this._connectors = d
    if (q) { const box = this._colOf('connectors')?.el.querySelector('input.search'); box?.focus(); box?.setSelectionRange(q.length, q.length) }
  }

  async openConnector(id) {
    this._openSheet('connector', 'Connector', '', { wide: true })
    this._reopen = () => this.openConnector(id)
    const seq = ++this._sheetSeq
    const d = await this._fill('connector', seq, () => call('/api/studio/connectors'), (data) => {
      const c = data.connectors.find((x) => x.id === id)
      return c ? connectorScreen(c) : '<p class="none">That connector was removed.</p>'
    })
    const c = d?.connectors.find((x) => x.id === id)
    const col = this._colOf('connector')
    if (!c || !col) return
    this._connector = c
    col.el.querySelector('.col-head strong').textContent = c.name
    col.el.querySelector('.col-head p').textContent = c.about || c.stateWords
  }

  openConnectorNew(from) {
    const app = this._connectors?.catalogue.find((a) => a.id === from) || null
    const body = this._openSheet('connector-new', app ? `Add ${app.name}` : 'Add a service', app ? 'How you sign in to it' : 'Any service with an MCP server', { wide: true })
    this._reopen = () => this.openConnectorNew(from)
    body.innerHTML = connectorNewScreen(app)
    body.querySelector('input')?.focus()
  }

  async _connectorAdd(input) {
    if (this._connecting) return
    this._connecting = true
    // Whose account it is, asked once on the page that adds it: the owner's own unless they say otherwise.
    const owner = this._colOf('connector-new')?.el.querySelector('input[name="owner"]:checked')?.value || input.owner || 'own'
    try {
      const made = await call('/api/studio/connector', { action: 'add', ...input, owner })
      this.openConnector(made.id)
      this._refreshConnectorList()
      if (made.state === 'signed-out') await this._connectorSignIn(made.id)
      else this.actions.toast(`${made.name} is added. Choose who may use it`)
    } catch (err) {
      this.actions.toast(err.message || 'It was not added', 'err')
    }
    this._connecting = false
  }

  /** The service's own sign-in page in a new tab; this page reads the connector again when the tab reports back or the owner returns. */
  async _connectorSignIn(id) {
    // Opened at the click, before the address is known: a tab opened later would be blocked as a pop-up.
    const tab = window.open('about:blank', '_blank')
    try {
      const { url } = await call('/api/studio/connector', { action: 'signin', id })
      if (tab) tab.location = url
      else window.location.assign(url)
      const back = () => { if (this.screen === 'connector' && this._connector?.id === id) this.openConnector(id); this._refreshConnectorList() }
      const told = (e) => { if (e.data && 'studioConnector' in e.data) { window.removeEventListener('message', told); back() } }
      window.addEventListener('message', told)
      window.addEventListener('focus', back, { once: true })
      this.openConnector(id)
    } catch (err) {
      tab?.close()
      this.actions.toast(err.message || 'The sign-in page could not be opened', 'err')
    }
  }

  _refreshConnectorList() {
    const A = this.cols.a
    if (A.screen === 'connectors' && !A.el.hidden) call('/api/studio/connectors').then((d) => { this._connectors = d; if (A.screen === 'connectors') A.el.querySelector('.sheet-body').innerHTML = connectorsScreen(d, { q: this._connectQ || '' }); this._applyPick() }).catch(() => {})
  }

  /** Who may use it and which changing tools are allowed, saved as soon as it is changed. */
  async _connectorAccess() {
    const col = this._colOf('connector')
    const c = this._connector
    if (!col || !c) return
    const bots = Object.fromEntries(c.bots.map((b) => [b.id, col.el.querySelector(`input[data-bot="${CSS.escape(b.id)}"]:checked`)?.value || 'off']))
    const writes = [...col.el.querySelectorAll('input[data-part="connector-write"]:checked')].map((i) => i.value)
    const owner = col.el.querySelector('input[data-part="connector-owner"]:checked')?.value || c.owner
    try {
      this._connector = await call('/api/studio/connector', { action: 'access', id: c.id, bots, writes, owner })
      const count = col.el.querySelector('h3 small')
      if (count) count.textContent = `${writes.length} of ${c.changes} allowed`
      this.actions.toast('Saved. It reaches each bot at its next run')
      this._refreshConnectorList()
    } catch (err) {
      this.actions.toast(err.message || 'That was not saved', 'err')
      this.openConnector(c.id)
    }
  }

  /** The Connectors screens' own buttons. @returns {boolean} whether it was one */
  _connectAct(el) {
    const { act, id } = el.dataset
    if (act === 'open-connector') { this._go(() => this.openConnector(id)); return true }
    if (act === 'connector-new') { this._go(() => this.openConnectorNew(el.dataset.from)); return true }
    if (act === 'connector-add') { this._connectorAdd({ from: el.dataset.from, how: el.dataset.how }); return true }
    if (act === 'connector-signin') { this._connectorSignIn(id); return true }
    if (act === 'connector-check') {
      el.disabled = true
      call('/api/studio/connector', { action: 'check', id }).then(() => this.actions.toast('Checked')).catch((err) => this.actions.toast(err.message, 'err')).finally(() => { this.openConnector(id); this._refreshConnectorList() })
      return true
    }
    if (act === 'connector-remove') {
      this._confirmAsk(`Remove ${this._connector?.name || 'this connector'}? Its key is deleted from this computer and every bot loses it.`, 'Remove it', async () => {
        await call('/api/studio/connector', { action: 'remove', id })
        this.actions.toast('Removed')
        this._closeCol(this.cols.b)
        this._refreshConnectorList()
      })
      return true
    }
    return false
  }

  // ── routines and timers ──────────────────────────────────────────────────────────

  /** Work that starts by itself, and the crew's own timers on this computer. */
  async openRoutines({ adding = false } = {}) {
    if (this.screen !== 'routines') this._openSheet('routines', 'Routines', 'Work that starts by itself, and the helpers that keep the crew moving', { wide: true })
    this._reopen = () => this.openRoutines()
    const seq = ++this._sheetSeq
    const m = this.view.manager
    const [routines, timers] = await Promise.all([
      call('/api/studio/routines').then((r) => r.routines),
      call('/api/studio/timers').then((r) => r.timers).catch(() => []),
    ]).catch((err) => { this.actions.toast(err.message, 'err'); return [null, null] })
    const col = this._colOf('routines')
    if (!col || seq !== col.seq) return
    if (!routines) { col.el.querySelector('.sheet-body').innerHTML = '<p class="none">The routines could not be read.</p>'; return }
    col.el.querySelector('.sheet-body').innerHTML = routinesScreen(routines, timers, { adding, crew: m.bots, projects: m.projects })
    if (adding) this.deck.querySelector('[data-part="routine-add"] input')?.focus()
    this._loadHelpers()
  }

  async openRoutine(id) {
    this._openSheet('routine', 'Routine', '', { wide: true })
    this._reopen = () => this.openRoutine(id)
    const seq = ++this._sheetSeq
    const m = this.view.manager
    // A webhook just added on this routine keeps its address on the page until the owner says it is copied.
    if (this._hookOnce && this._hookOnce.routineId !== id) this._hookOnce = null
    const r = await this._fill('routine', seq, () => call(`/api/studio/routine?id=${encodeURIComponent(id)}`), (page) => routineScreen(page, { crew: m.bots, projects: m.projects, once: this._hookOnce }))
    const col = this._colOf('routine')
    if (!r || !col) return
    this._routinePage = r
    col.el.querySelector('.col-head strong').textContent = r.title
    col.el.querySelector('.col-head p').textContent = [r.bot, r.project, r.when].filter(Boolean).join(', ')
  }

  async _routine(id, action) {
    try {
      await call('/api/studio/routine', { id, action })
      this.actions.toast(action === 'run' ? 'Started' : action === 'pause' ? 'Paused' : 'Resumed')
      this._reopen?.()
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
  }

  async _addRoutine(form) {
    if (!form.reportValidity() || this._adding) return
    this._adding = true
    const field = (name) => form.elements[name].value.trim()
    try {
      await call('/api/studio/routine', { action: 'add', title: field('title'), description: field('description'), plan: readWhen(form), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', ...(field('botId') ? { botId: field('botId') } : {}), ...(field('projectId') ? { projectId: field('projectId') } : {}) })
      this.actions.toast('Routine added')
      this.openRoutines()
    } catch (err) {
      this.actions.toast(err.message || 'The routine was not added', 'err')
    }
    this._adding = false
  }

  _routineRemove(id) {
    const r = this._routinePage
    if (!r || r.id !== id) return
    this._confirmAsk(`<b>Remove the routine “${esc(r.title)}”?</b> It stops starting work. Jobs it already made stay.`, 'Remove it', async () => {
      try {
        await call('/api/studio/routine', { action: 'remove', id })
        this.actions.toast(`${r.title} is removed`)
        this._stack = []
        this.openRoutines()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  // ── the library ──────────────────────────────────────────────────────────────────

  openLibrary(shelf = this._shelf || 'made') {
    this._shelf = shelf
    this._openSheet('library', 'Library', shelf === 'skills' ? 'The skills the crew can be given' : shelf === 'files' ? 'The art, voice and sound of every project, in its own folders' : 'What the crew made, newest first', { wide: true })
    this._reopen = () => this.openLibrary(shelf)
    const seq = ++this._sheetSeq
    if (shelf === 'skills') {
      this._fill('library', seq, () => call('/api/studio/skills'), ({ skills }) => { this._skills = skills; return skillsScreen(skills) })
      return
    }
    if (shelf === 'files') { this._files = { kind: 'all', q: '', project: '', items: [], next: '' }; this._loadFiles(); return }
    this._made = { items: [], next: '' }
    this._fill('library', seq, () => call('/api/studio/artifacts'), (page) => { this._made = { items: page.items, next: page.next }; return madeScreen(page.items, { more: Boolean(page.next) }) })
  }

  /** The projects' own files: a page of them, kept so More, a filter or a search carries on from here. */
  _loadFiles() {
    const col = this._colOf('library')
    if (!col || !this._files) return
    const { kind, q, project, items, next } = this._files
    const seq = ++this._sheetSeq
    const url = new URLSearchParams({ kind, ...(q ? { q } : {}), ...(project ? { project } : {}), ...(next ? { cursor: next } : {}) })
    this._fill('library', seq, () => call(`/api/studio/project-files?${url}`), (page) => {
      this._files = { kind, q, project, items: next ? [...items, ...page.items] : page.items, next: page.next, projects: page.projects, kinds: page.kinds, roots: page.roots, total: page.total, builtAt: page.builtAt }
      return filesScreen(this._files)
    })
  }

  /** A kind chip, the project picker or the search box: the list starts again from the top. */
  _filesFilter(changed) {
    if (!this._files) return
    Object.assign(this._files, changed, { items: [], next: '' })
    this._loadFiles()
  }

  /** The play button on a voice line, a sound or music: it plays where it stands. */
  _filesPlay(el) {
    const track = el.closest('.pf-card')?.querySelector('audio, video')
    if (!track) return
    if (track.paused) track.play().catch(() => {})
    else track.pause()
  }

  /** The set's back and forward buttons: the file beside this one in the same group plays instead. */
  _filesStep(el) {
    const card = el.closest('.pf-card')
    const list = [...(card?.parentElement?.querySelectorAll('audio, video') || [])]
    const at = list.indexOf(card?.querySelector('audio, video'))
    const next = list[at + Number(el.dataset.by)]
    if (next) { next.scrollIntoView({ block: 'center', behavior: 'smooth' }); next.play().catch(() => {}) }
  }

  async _madeMore() {
    if (!this._made?.next) return
    const seq = ++this._sheetSeq
    await this._fill('library', seq, () => call(`/api/studio/artifacts?cursor=${encodeURIComponent(this._made.next)}`), (page) => {
      this._made = { items: [...this._made.items, ...page.items], next: page.next }
      return madeScreen(this._made.items, { more: Boolean(page.next) })
    })
  }

  async openSkill(id, file = null, { editing = false } = {}) {
    const skill = this._skills?.find((s) => s.id === id)
    if (!skill) return
    const path = file || (skill.files.includes('SKILL.md') ? 'SKILL.md' : skill.files[0])
    if (this.screen !== 'skill' || this._skill?.id !== id) this._openSheet('skill', skill.name, skill.editable ? 'A skill the crew may change' : skill.locked, { wide: true })
    this._reopen = () => this.openSkill(id, path)
    const seq = ++this._sheetSeq
    const body = this.sheet.querySelector('.sheet-body')
    body.innerHTML = skillScreen(skill, null)
    if (!path) { body.innerHTML = '<p class="none">This skill has no files.</p>'; return }
    const got = await this._fill('skill', seq, () => call(`/api/studio/skill/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`), (f) => skillScreen(skill, f, { editing: editing && f.editable && skill.editable }))
    if (got) this._skill = { id, skill, file: got }
  }

  _skillSave() {
    const s = this._skill
    const text = this.deck.querySelector('[data-part="skill-text"]')?.value
    if (!s || text == null) return
    if (text === s.file.content) return this.actions.toast('Nothing changed')
    this._confirmAsk(`<b>Change ${esc(s.file.path)} of the skill ${esc(s.skill.name)}?</b> ${esc(editSummary(s.file.content, text))}. Every bot given this skill reads it on its next run.`, 'Save the skill', async () => {
      try {
        await call('/api/studio/skill', { action: 'save', id: s.id, path: s.file.path, content: text })
        this.actions.toast(`${s.skill.name} saved`)
        this.openSkill(s.id, s.file.path)
      } catch (err) {
        this.actions.toast(err.message || 'The skill was not saved', 'err')
      }
    })
  }

  /** A screen by its id, from a room on the map or the dock: in column A, fresh. */
  openScreen(id) {
    if (id === 'manager') return this.show('attention')
    this._enter('a', () => this._screen(id))
  }

  _screen(id) {
    if (ownName(id)) return void this.openOwnPage(ownName(id))
    if (id === 'routines') return void this.openRoutines()
    if (id === 'tracks') return void this.openTracks()
    if (id === 'launch') return void this.openLaunch()
    if (id === 'tools') return void this.openTools()
    if (id === 'status') return void this.openStatus()
    if (id === 'setup') return void this.openSetup()
    if (id === 'connectors') return void this.openConnectors()
    if (id === 'bots') return void this.openBots()
    if (id === 'runs') return void this.openRuns()
    if (id === 'models') return void this.openMoney()
    if (id === 'improvements') return void this.openImprovements()
    if (id === 'library') return void this.openLibrary('made')
    const screen = this.view?.screens?.find((s) => s.id === id)
    if (!screen) return
    if (id === 'manager') {
      this.closeSheet()
      return this.show('attention')
    }
    // The dock's names, not the rooms': the same thing is called the same everywhere.
    const named = { settings: ['Settings', 'Claude limits, projects, the crew, phones and computers, the company'], chats: ['Chats', 'Every conversation with the crew, newest first'] }[id]
    const body = this._openSheet(id, named?.[0] || screen.room, named?.[1] || screen.does)
    this._reopen = () => this._screen(id)
    const load = id === 'chats' ? this._loadChats() : this._loadSettings()
    load.catch((err) => { if (this._colOf(id)) body.innerHTML = `<p class="none">${esc(err.message)}</p>` })
  }

  /** Close the right-most column that shows a screen: B, else A's screen. @returns {boolean} whether one closed */
  closeSheet() {
    const { a: A, b: B } = this.cols
    if (!B.el.hidden) { this._closeCol(B); return true }
    if (!A.el.hidden && A.screen) { this._closeCol(A); return true }
    return false
  }

  async _loadChats() {
    const { chats } = await call('/api/studio/chats')
    const col = this._colOf('chats')
    if (!col) return
    const rows = [...chats].sort((a, b) => Date.parse(b.lastActiveAt || 0) - Date.parse(a.lastActiveAt || 0))
    const row = (c) => {
      const said = c.lastMessage ? `${c.lastMessage.mine ? 'You: ' : ''}${c.lastMessage.text}` : 'Nothing said yet'
      return `<button type="button" class="chat-row ${c.lastMessage ? '' : 'quiet'}" data-bot="${esc(c.id)}">
        ${this._face(c)}
        <span class="name">${esc(c.name)}</span><time>${c.lastActiveAt ? esc(since(Date.parse(c.lastActiveAt))) : ''}</time>
        <span class="said">${esc(said)}</span>
      </button>`
    }
    // The chats with something said come first; the bots nobody has written to yet fold under them (chatList).
    col.el.querySelector('.sheet-body').innerHTML = chatList(rows, row) || '<p class="none">There is nobody to talk to yet.</p>'
  }

  async _loadSettings() {
    const g = await call('/api/studio/settings')
    const col = this._colOf('settings')
    if (!col) return
    col.el.querySelector('.sheet-body').innerHTML = `<form class="settings-limits">
      <h3>Claude's week</h3>
      <p class="hint">The crew's Claude bots pause when this much of the weekly limit is used, and start again when it resets. The rest is yours.</p>
      <div class="set-card">
        <label>The crew stops at <span class="num"><input name="weekCeiling" type="number" min="50" max="100" step="1" value="${Math.round(g.weekCeiling * 100)}" required> %</span></label>
        <label>The lead stops at <span class="num"><input name="leadCeiling" type="number" min="50" max="100" step="1" value="${Math.round(g.leadCeiling * 100)}" required> %</span></label>
      </div>
      <h3>Token limit</h3>
      <p class="hint">A second stop, counted in Claude tokens over 7 days. ${(g.used / 1e6).toFixed(1)} million used so far.</p>
      <div class="set-card">
        <label class="check"><input name="enabled" type="checkbox" ${g.enabled ? 'checked' : ''}> Pause the Claude bots at a token limit</label>
        <label>Limit <span class="num"><input name="limit" type="number" min="0" max="100000" step="1" value="${Math.round(g.limit / 1e6)}"> million</span></label>
      </div>
      <div class="acts"><button class="btn primary" type="submit">Save settings</button></div>
    </form>
    <h3>Projects</h3>
    <p class="hint">A project on the shelf gets no new work: The lead briefs nothing for it and gives the bots on free models nothing from it, until you take it off.</p>
    <div data-part="settings-projects"></div>
    <h3>Crew</h3>
    <div data-part="settings-crew"></div>
    <h3>Models, limits and money</h3>
    <p class="hint">Which model each bot runs on, the free models, Claude's pace and what the crew used have their own screen.</p>
    <div class="acts"><button class="btn" type="button" data-act="models">Open Models</button></div>
    <h3>Phones and computers</h3>
    <p class="hint">Each one has its own key to the studio. Removing one locks it out at once.</p>
    <div data-part="settings-devices"><p class="none">Reading…</p></div>
    <div class="acts"><button class="btn" type="button" data-act="first-open" data-step="phone">Pair a phone</button></div>
    <h3>Other devices on your network</h3>
    <div data-part="settings-map-pass"><p class="none">Reading…</p></div>
    <h3>Pushes to the phone</h3>
    <div data-part="settings-ntfy"><p class="none">Reading…</p></div>
    <h3>Company</h3>
    <div data-part="settings-company"><p class="none">Reading…</p></div>`
    this._shelved = new Set(g.shelved || [])
    this._putSettingsCrew()
    this._loadDevices()
    this._loadMapPass()
    this._loadNtfy()
    this._loadCompany()
  }

  /**
   * The sign-in other devices pass to open the map (server/lib/map-signin.mjs). On this computer: whether the map
   * is open to the network, how many devices are signed in, and a new pass phrase, shown once. On a device that
   * signed in: that it is, and the way out.
   */
  async _loadMapPass(made = '') {
    const el = () => this.deck.querySelector('[data-part="settings-map-pass"]')
    try {
      const m = await call('/api/studio/map-pass')
      if (!el()) return
      el().innerHTML = mapPassHtml(m, made)
    } catch (err) {
      if (el()) el().innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
  }

  _newMapPass() {
    this._confirmAsk('<b>Make a new pass phrase?</b> Every other device that is signed in to the map is signed out, and signs in again with the new one.', 'Make a new one', async () => {
      try {
        const out = await call('/api/studio/map-pass', { action: 'new' })
        this._loadMapPass(out.phrase)
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  /**
   * The projects in the owner's order: the ranked ones first, as ranked, then any the ranking does
   * not name yet, in the order the crew lists them. Shelved ones stay where they are but hold no rank.
   */
  /**
   * The Projects list: the build projects ranked first, then the quiet ones (keep, watch, frozen, shelved, parked,
   * finished) in their own group with their care chip, as the yard puts them in the quiet lot. A watch project whose
   * check fails stays with the build ones, flagged red.
   */
  _projectRows(order) {
    const stand = new Map((this.view?.standing || []).map((s) => [s.name, s]))
    const quietOf = (p) => { const s = stand.get(p.name); return s ? Boolean(s.quiet) && !s.red : this._shelved.has(p.name) }
    const live = order.filter((p) => !quietOf(p))
    const quiet = order.filter(quietOf)
    const chip = (p) => {
      const s = stand.get(p.name)
      if (!s) return this._shelved.has(p.name) ? '<em>On the shelf</em>' : ''
      if (!s.quiet && !s.red) return ''
      const [cls, word, what] = quietTag(s)
      return `<span class="care-chip ${esc(cls)}" title="${esc(what)}">${esc(word)}</span>`
    }
    const row = (p, at, isQuiet) => `<div class="proj-row ${isQuiet ? 'shelved' : ''}">
          <span class="rank" title="${isQuiet ? 'Quiet: not ranked' : `Rank ${at + 1}`}">${isQuiet ? '–' : at + 1}</span>
          <button type="button" class="proj ${isQuiet ? 'shelved' : ''}" data-project="${esc(p.name)}">
            <b>${esc(p.name)}</b>${chip(p)}
            <span class="counts">${this._counts(p)}</span>
          </button>
          <span class="rank-moves">${isQuiet ? '' : `<button type="button" class="btn icon ghost" data-act="rank" data-by="-1" data-project="${esc(p.name)}" title="Rank higher" aria-label="Rank ${esc(p.name)} higher" ${at === 0 ? 'disabled' : ''}>${ICONS.up}</button><button class="btn icon ghost" data-act="rank" data-by="1" data-project="${esc(p.name)}" title="Rank lower" aria-label="Rank ${esc(p.name)} lower" ${at === live.length - 1 ? 'disabled' : ''}>${ICONS.down}</button>`}</span>
        </div>`
    return live.map((p, i) => row(p, i, false)).join('')
      + (quiet.length ? `<details class="proj-quiet"><summary>Quiet: ${quiet.length} <small>keep, watch, frozen or shelved, in the yard's quiet lot</small></summary>${quiet.map((p) => row(p, -1, true)).join('')}</details>` : '')
  }

  _rankedProjects() {
    const all = this.view?.manager?.projects || []
    return rankProjects(all, this._ranked || [])
  }

  /** What "Find projects" found: the new ones first, each with Add and Not a project, then why the rest was left out. */
  _syncHtml() {
    const s = this._sync
    if (!s || s.busy) return ''
    if (s.error) return `<p class="flag warn"><i></i><span>${esc(s.error)}</span></p>`
    const home = (f) => String(f || '').replace(/^\/home\/[^/]+|^\/Users\/[^/]+/, '~')
    const row = (i) => `<li class="found"><span><b>${esc(i.name || i.repo)}</b>${i.private ? ' (private)' : ''}${i.description ? ` – ${esc(i.description)}` : ''}<br><small>${esc(i.folder ? home(i.folder) : i.note || '')}</small></span>
      <span class="acts"><button class="btn small" data-act="found-add" data-key="${esc(i.key)}">Add</button><button class="btn small ghost" data-act="found-ignore" data-key="${esc(i.key)}" title="Never offer it again">Not a project</button></span></li>`
    const left = (i) => `<li>${esc(i.repo)}${i.private ? ' (private)' : ''}: ${esc(i.reason)}</li>`
    const have = (i) => `<li>${esc(i.repo)} → ${esc(i.project)}</li>`
    const hint = (s.suggest || []).map((x) => `<p class="flag good"><i></i><span>${esc(x.text)}</span></p>`).join('')
    const done = (s.did || []).length ? `<p class="flag good"><i></i><span>${esc(s.did.join('; '))}</span></p>` : ''
    return `<div class="sync">${done}${hint}
      <h3>New (${s.add.length})</h3>
      ${s.add.length ? `<ul>${s.add.map(row).join('')}</ul>` : '<p class="none">Nothing new: every repo that looks like a project is one.</p>'}
      ${s.add.length > 1 ? `<div class="acts"><button class="btn" data-act="found-add">Add all ${s.add.length}</button></div>` : ''}
      <details><summary>Left out (${s.drop.length})</summary><ul>${s.drop.map(left).join('')}</ul></details>
      <details><summary>Already projects (${(s.have || []).length})</summary><ul>${(s.have || []).map(have).join('')}</ul></details>
      <div class="acts"><button class="btn ghost" data-act="found-close">Close</button></div></div>`
  }

  async findProjects(action, keys) {
    if (this._sync?.busy) return
    this._sync = { busy: true }
    this._last.panel = null
    this._putPanel()
    try {
      this._sync = await call('/api/studio/find-projects', { action, ...(keys ? { keys } : {}) })
      if (action === 'add') { const n = this._sync.added.length; this.actions.toast(n ? `${this._sync.added.join(', ')} ${n === 1 ? 'is' : 'are'} added` : 'Nothing was added'); this._refreshSoon() }
      if (action === 'ignore') this.actions.toast('Kept out: it is not offered again')
    } catch (err) {
      this._sync = { error: err.message || 'The projects could not be read' }
    }
    this._last.panel = null
    this._putPanel()
  }

  /** Move a project up (by -1) or down (by +1) the ranking, and save the whole order. */
  async rank(name, by) {
    const live = this._rankedProjects().filter((p) => !this._shelved.has(p.name)).map((p) => p.name)
    const from = live.indexOf(name)
    const to = from + by
    if (from < 0 || to < 0 || to >= live.length) return
    live.splice(to, 0, live.splice(from, 1)[0])
    const before = this._ranked
    this._ranked = live
    this._rankTouched = true
    this._last.panel = null
    this._putPanel()
    try {
      const saved = await call('/api/studio/settings', { ranked: live })
      this._ranked = saved.ranked
      this.actions.toast(`${name} is now rank ${to + 1}. The lead is told within half an hour.`)
    } catch (err) {
      this._ranked = before
      this.actions.toast(err.message || 'That did not work', 'err')
    }
    this._last.panel = this._last.project = null
    this._putPanel()
    this._putProject()
    if (this._colOf('settings')) this._putSettingsCrew()
  }

  /** Put a project on the shelf, or take it off. */
  async shelve(name) {
    const shelved = new Set(this._shelved)
    if (!shelved.delete(name)) shelved.add(name)
    try {
      const saved = await call('/api/studio/settings', { shelved: [...shelved] })
      this._shelved = new Set(saved.shelved)
      this._shelfTouched = true
      this._last.panel = this._last.project = null
      this._putPanel()
      this._putProject()
      this.actions.toast(this._shelved.has(name) ? `${name} is on the shelf. The lead is told within half an hour.` : `${name} is active again`)
      this._putSettingsCrew()
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
  }

  _putSettingsCrew() {
    const el = this.deck.querySelector('[data-part="settings-crew"]')
    if (!el || !this.view) return
    const shelf = this._shelved || new Set()
    this._put('sheet-projects', this.deck.querySelector('[data-part="settings-projects"]'), this._rankedProjects().map((p) => {
      const on = shelf.has(p.name)
      const c = this._bayCounts().get(p.name) || {}
      const work = [c.build && `${c.build} building`, c.check && `${c.check} checking`, c.wait && `${c.wait} waiting`, c.stop && `${c.stop} stopped`, c.you && `${c.you} ${c.you === 1 ? 'needs' : 'need'} you`].filter(Boolean).join(', ') || 'No open jobs'
      return `<div class="crew-row project ${on ? 'paused' : ''}">
        <span class="name">${esc(p.name)}</span>
        <span class="said">${on ? 'On the shelf' : esc(work)}</span>
        <button class="btn ghost" type="button" data-act="shelve" data-project="${esc(p.name)}" aria-pressed="${on}">${on ? 'Make active' : 'Shelve'}</button>
      </div>`
    }).join('') || '<p class="none">No projects yet.</p>')
    this._put('sheet', el, this.view.manager.bots.map((b) => `<div class="crew-row ${esc(b.status)}">
      ${this._face(b)}
      <span class="name">${esc(b.name)}${copyTag(b)}</span>
      <span class="said">${esc(botDoing(b).line)}</span>
      <button class="btn ghost" type="button" data-act="pause" data-bot="${esc(b.id)}">${b.status === 'paused' ? 'Resume' : 'Pause'}</button>
    </div>`).join(''))
  }

  async _loadModels() {
    const el = () => this.deck.querySelector('[data-part="settings-models"]')
    try {
      const m = await call('/api/studio/models')
      if (!el()) return
      const words = new Map(m.states)
      const open = (name) => (el().querySelector(`details[data-open="${name}"]`)?.open ? ' open' : '')
      const was = { free: open('free'), tries: open('tries') }
      const day = (at) => new Date(at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
      const stamp = (sec) => (new Date(sec * 1000).toDateString() === new Date().toDateString() ? clock(sec * 1000) : `${day(sec * 1000)} ${clock(sec * 1000)}`)
      const back = (f) => (!f.retryAt ? '' : f.retryAt * 1000 <= Date.now() ? 'Any time' : stamp(f.retryAt))
      const answering = m.free.filter((f) => f.state === 'available').length
      const rows = m.free.map((f) => `<tr class="state-${esc(f.state)}"><td data-label="Model">${esc(f.label)} ${claudeChip(f.claude)}<br><small class="id">${esc(f.id)}</small></td><td data-label="State"><b>${esc(words.get(f.state) || f.state)}</b></td><td data-label="Last asked">${f.checkedAt ? (since(f.checkedAt * 1000) === 'now' ? 'Just now' : `${esc(since(f.checkedAt * 1000))} ago`) : 'Never'}</td><td data-label="Why">${esc(f.why || '')}</td><td data-label="Back at">${esc(back(f))}</td><td data-label="Coding test">${f.pass != null ? `${f.pass} passed, ${f.fail} failed` : ''}</td></tr>`).join('')
      const tries = m.attempts.map((a) => `<div class="attempt"><p><time>${esc(stamp(a.at))}</time> ${esc(a.bot)}: ${esc(a.result)}</p>
          <ol>${a.asked.map((x) => `<li><code>${esc(x.model)}</code>: <b>${esc(words.get(x.state) || x.state)}</b>${x.why ? `, ${esc(x.why)}` : ''}</li>`).join('')}</ol>
          ${a.skipped.length ? `<p class="hint">Not asked: ${a.skipped.map((x) => `<code>${esc(x.model)}</code> (${esc(x.why)})`).join('; ')}</p>` : ''}</div>`).join('')
      el().innerHTML = `<p class="hint">${esc(m.health.text)}</p>
        <div class="acts"><button class="btn" type="button" data-act="models-check"${m.checking ? ' disabled' : ''}>${m.checking ? 'Checking…' : 'Check now'}</button> <span class="hint" data-part="models-check-said">${m.checking ? 'Asking every free model one word. The list fills in as each answers.' : 'Asks every free model one word, three at a time, and fills in the whole list.'}</span></div>
        <div class="said"><details data-open="free"${was.free}><summary>Free models (${answering} of ${m.free.length} answering)</summary><div class="table"><table class="models-table"><thead><tr><th>Model</th><th>State</th><th>Last asked</th><th>Why</th><th>Back at</th><th>Coding test</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${m.limits.map((l) => `<p class="hint"><b>${esc(l.provider)}:</b> ${esc(l.note)}</p>`).join('')}</details>
        <details data-open="tries"${was.tries}><summary>Latest attempts (${m.attempts.length})</summary>${tries || '<p class="none">No run has had to look for a free model yet.</p>'}</details>
        ${m.switches.length ? `<details><summary>Latest switches</summary>${m.switches.slice(0, 8).map((x) => `<p class="event"><time>${clock(x.at * 1000)}</time>${esc(x.text)}</p>`).join('')}</details>` : ''}</div>`
      // A running check fills the list in as it goes: look again until it ends.
      clearTimeout(this._modelsTimer)
      if (m.checking) this._modelsTimer = setTimeout(() => this._loadModels(), 4000)
    } catch (err) {
      if (el()) el().innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
  }

  async _checkModels() {
    try {
      const said = await call('/api/studio/models/check', {})
      this.actions.toast(said.text)
    } catch (err) {
      this.actions.toast(err.message || 'The check did not start', 'err')
    }
    this._loadModels()
  }

  async _loadDevices() {
    const el = () => this.deck.querySelector('[data-part="settings-devices"]')
    try {
      const { devices } = await call('/api/studio/devices')
      if (!el()) return
      el().innerHTML = devices.map((d) => `<div class="crew-row plain">
        <span class="name">${esc(d.name)}</span>
        <span class="said">${d.lastSeen ? `Last seen ${esc(since(Date.parse(d.lastSeen)))} ago` : 'Not seen yet'}</span>
        <button class="btn ghost" type="button" data-act="device" data-id="${esc(d.id)}" data-name="${esc(d.name)}">Remove</button>
      </div>`).join('') || '<p class="none">No phone has a key yet.</p>'
    } catch (err) {
      if (el()) el().innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
  }

  /**
   * Who is in the company, open invites, the secrets it holds (names only) and the instance's
   * switches and backups. Read at a glance; inviting and taking an invite back ask first.
   */
  async _loadCompany() {
    const el = () => this.deck.querySelector('[data-part="settings-company"]')
    try {
      const c = await call('/api/studio/company')
      if (!el()) return
      const on = c.flags.filter((f) => f.on)
      const day = (at) => (at ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '')
      el().innerHTML = `<p class="hint"><b>${esc(c.name)}</b>${c.about ? ` · ${esc(c.about)}` : ''}${c.code ? ` · jobs are ${esc(c.code)}-…` : ''}</p>
        ${c.members.map((m) => `<div class="crew-row plain"><span class="name">${esc(m.name)}</span><span class="said">${esc(m.role)}${m.active ? '' : ', not active'}${m.email ? ` · ${esc(m.email)}` : ''}</span></div>`).join('')}
        ${c.invites.map((i) => `<div class="crew-row plain"><span class="name">Invite, ${esc(i.role || 'member')}</span><span class="said">Open${i.expires ? ` until ${esc(day(i.expires))}` : ''}</span><button class="btn ghost" type="button" data-act="invite-revoke" data-id="${esc(i.id)}">Take back</button></div>`).join('')}
        <div class="acts"><button class="btn" type="button" data-act="invite-add">Invite someone</button></div>
        <p class="hint">Secrets the crew can use, by name only (their values never leave this computer): ${c.secrets.length ? c.secrets.map((s) => `<b>${esc(s.name)}</b>`).join(', ') : 'none'}.</p>
        <p class="hint">Backups are kept ${c.backups.days} days daily, ${c.backups.weeks} weeks weekly and ${c.backups.months} month${c.backups.months === 1 ? '' : 's'} monthly.</p>
        <details class="flags"><summary>${on.length} of ${c.flags.length} experimental switches on</summary><p class="hint">${c.flags.map((f) => `${f.on ? '<b>' : ''}${esc(f.name)}${f.on ? '</b>' : ''}`).join(' · ')}</p></details>`
    } catch (err) {
      if (el()) el().innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
  }

  _invite() {
    this._confirmAsk('<b>Make an invite link for one person?</b> It lets whoever opens it join the company as a member, until it runs out or you take it back.', 'Make the link', async () => {
      try {
        const made = await call('/api/studio/invite', { action: 'add', role: 'member' })
        try { await navigator.clipboard.writeText(made.link) } catch { /* the toast still shows it */ }
        this.actions.toast(`Invite link copied: ${made.link}`)
        this._loadCompany()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  _takeBackInvite(id) {
    this._confirmAsk('<b>Take this invite back?</b> Its link stops working at once.', 'Take it back', async () => {
      try {
        await call('/api/studio/invite', { action: 'revoke', id })
        this.actions.toast('Invite taken back')
        this._loadCompany()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  _revoke(id, name) {
    this._confirmAsk(`<b>Remove ${esc(name)}?</b> It can no longer reach the studio until it is paired again.`, 'Remove it', async () => {
      try {
        await call('/api/studio/device', { action: 'revoke', id })
        this.actions.toast(`${name} removed`)
        this._loadDevices()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  async _saveSettings() {
    const form = this.sheet.querySelector('form')
    if (!form?.reportValidity()) return
    const value = (name) => Number(form.elements[name].value)
    try {
      const saved = await call('/api/studio/settings', {
        weekCeiling: value('weekCeiling') / 100, leadCeiling: value('leadCeiling') / 100,
        enabled: form.elements.enabled.checked, limit: value('limit') * 1e6,
      })
      // The server may have corrected a number: show what it kept.
      form.elements.weekCeiling.value = Math.round(saved.weekCeiling * 100)
      form.elements.leadCeiling.value = Math.round(saved.leadCeiling * 100)
      this.actions.toast('Settings saved')
    } catch (err) {
      this.actions.toast(err.message || 'The settings were not saved', 'err')
    }
  }

  // ── names over the crew ──────────────────────────────────────────────────────────

  /**
   * Called every frame with the agents and a way to find one on screen. A name sits under its
   * bot's feet, where the status badge over its head never covers it. Ten transforms
   * a frame, written only when a tag has moved a whole pixel.
   */
  placeTags(agents, screenOf) {
    if (!this.on) return
    const seen = new Set()
    for (const agent of agents) {
      const thread = agent.thread
      const crew = thread?.crew || (thread?.screen && { id: thread.id, status: 'screen', name: thread.title })
      if (!crew || agent.state === 'gone') continue
      seen.add(agent.id)
      let tag = this._tags.get(agent.id)
      if (!tag) {
        tag = { el: document.createElement('span'), x: -1, y: -1, text: '', shown: true }
        this.tagLayer.appendChild(tag.el)
        this._tags.set(agent.id, tag)
      }
      const face = thread.crew ? this._face(crew) : ''
      // Under the name, what the bot is on: the map answers "who is doing what" without a click.
      const doing = !thread.crew ? 'Click to open' : botDoing(crew).tag
      const text = `${crew.status}|${crew.name}|${face}|${doing}`
      if (tag.text !== text) {
        tag.text = text
        tag.el.className = `tag ${crew.status}`
        tag.el.style.cssText = botStyle(crew.name)
        tag.el.innerHTML = `${face}<span><b>${esc(crew.name)}</b><small>${esc(doing || '')}</small></span>`
        tag.size = null
      }
      // Which name wins where two meet: a bot stopped on an error, then one at work, then the rest.
      tag.rank = crew.status === 'error' ? 0 : crew.status === 'running' ? 1 : thread.crew ? 2 : 3
      const at = agent.scale > 0.4 ? screenOf(agent, -0.12) : null
      const head = at ? screenOf(agent, 1.5 * (agent.thread?.size || 1)) : null
      tag.lift = head ? Math.round(head.y - at.y) : 0
      if (!at) {
        if (tag.shown) { tag.shown = false; tag.el.style.display = 'none' }
        continue
      }
      const x = Math.round(at.x), y = Math.round(at.y)
      if (!tag.shown) { tag.shown = true; tag.el.style.display = '' }
      if (x !== tag.x || y !== tag.y) {
        tag.x = x; tag.y = y
        tag.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, 0)`
      }
    }
    for (const [id, tag] of this._tags) {
      if (seen.has(id)) continue
      tag.el.remove()
      this._tags.delete(id)
    }
    this._untangleTags()
  }

  /**
   * Names on the map never sit on each other: where two meet, the one that matters less folds to its face
   * (its name shows again when there is room, and on hover). Sizes are measured once per change of text.
   */
  _untangleTags() {
    const shown = [...this._tags.values()].filter((t) => t.shown).sort((a, b) => a.rank - b.rank)
    // A bay's sign stays whole: a name that would lie across one folds to its face.
    const placed = [...(this._boards?.values() || [])].filter((b) => b.box).map((b) => b.box)
    for (const tag of shown) {
      if (!tag.size) {
        tag.el.classList.remove('tucked')
        tag.size = { w: tag.el.offsetWidth, h: tag.el.offsetHeight }
      }
      const box = { l: tag.x - tag.size.w / 2, r: tag.x + tag.size.w / 2, t: tag.y, b: tag.y + tag.size.h }
      const hit = placed.some((o) => box.l < o.r - 4 && box.r > o.l + 4 && box.t < o.b - 2 && box.b > o.t + 2)
      if (tag.tucked !== hit) { tag.tucked = hit; tag.el.classList.toggle('tucked', hit) }
      const lift = hit ? tag.lift : 0
      if (tag.lifted !== lift) { tag.lifted = lift; tag.el.style.marginTop = lift ? `${lift - 30}px` : '' }
      if (!hit) placed.push(box)
    }
  }

  // ── the bays' boards ─────────────────────────────────────────────────────────────

  /**
   * What each bay's board says, by project name: how many of its jobs are being built, are being
   * checked, wait their turn, and wait for the owner. Counted from the pipeline's own lines and
   * from "Needs you", so the map and the lists can never tell two stories.
   */
  _bayCounts() {
    const m = this.view?.manager
    if (!m) return new Map()
    const counts = new Map()
    const of = (name) => counts.get(name) || counts.set(name, { build: 0, check: 0, wait: 0, stop: 0, you: 0 }).get(name)
    for (const p of m.projects) of(p.name)
    for (const line of m.lines) {
      if (!line.project) continue
      const c = of(line.project)
      if (line.stage === 'build') c.build++
      else if (line.stage === 'check' || line.stage === 'ruling') c.check++
      else if (line.stage === 'queued' || line.stage === 'built') c.wait++
      // Stopped with nothing to replace it, or failed its check with no fix begun: nobody has it.
      else if (line.stage === 'stopped' || line.stage === 'fix') c.stop++
    }
    // What waits for the owner is exactly what "Needs you" lists: on its job's bay, or, when it is
    // not about a job (a question in a chat), on the bay the asking bot stands in, else the depot.
    const depot = this.view.depot
    for (const need of this._needs || []) {
      // THE Needs-you number, split by bay: only cards that wait for the owner's answer.
      if (need.archived || !isDecision(need)) continue
      const asker = m.bots.find((b) => b.id === need.botId)
      const home = need.project || (asker?.job && m.projects.find((p) => p.id === asker.projectId)?.name) || depot
      if (home) of(home).you++
    }
    return counts
  }

  /**
   * The boards over the bays: a sign plate with the project's name and, under it, its work as
   * painted tags. Placed against the frame just drawn, like the crew's names.
   * @param plots the floor's bays, each with `name`, `accent` and its `corners` in world space
   * @param project world point to page pixels, or null when it is behind the camera
   * @param gate where the yard's own name plate hangs
   */
  placeBoards(plots, project, gate, lot = null) {
    if (!this.on) return
    const counts = this._bayCounts()
    const depot = this.view?.depot
    const seen = new Set()
    const put = (id, html, cls, x, y, accent, wide) => {
      seen.add(id)
      let board = this._boards.get(id)
      if (!board) {
        board = { el: document.createElement('div'), x: -1, y: -1, html: '', cls: '' }
        this.tagLayer.appendChild(board.el)
        this._boards.set(id, board)
      }
      const redrawn = board.html !== html || board.cls !== cls
      if (board.html !== html) { board.html = html; board.el.innerHTML = html }
      if (board.cls !== cls) { board.cls = cls; board.el.className = cls }
      // Measured once per change of words, never per frame.
      if (redrawn) board.size = { w: board.el.offsetWidth, h: board.el.offsetHeight }
      if (accent && board.accent !== accent) { board.accent = accent; board.el.style.setProperty('--bay', accent) }
      // Tags keep to their own bay's width and stack, so a long row never reaches the next bay's sign.
      const room = Math.max(150, Math.round(wide || 0))
      if (board.room !== room) { board.room = room; board.el.style.maxWidth = `${room}px`; board.size = { w: board.el.offsetWidth, h: board.el.offsetHeight } }
      if (x !== board.x || y !== board.y) {
        board.x = x; board.y = y
        board.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -34px)`
      }
      board.box = { l: x - board.size.w / 2, r: x + board.size.w / 2, t: y - 34, b: y - 34 + board.size.h }
    }
    for (const plot of plots) {
      let top = Infinity, left = Infinity, right = -Infinity, behind = false
      for (const corner of plot.corners || []) {
        const at = project(corner)
        if (!at) { behind = true; break }
        top = Math.min(top, at.y); left = Math.min(left, at.x); right = Math.max(right, at.x)
      }
      if (behind || top === Infinity) continue
      const width = right - left
      const c = counts.get(plot.name)
      const tag = (kind, n, word) => (n ? `<b class="t ${kind}">${n} ${word}</b>` : '')
      const isDepot = plot.name === depot
      let tags
      if (isDepot) {
        const free = this.view.manager.bots.filter((b) => !b.job && b.status !== 'paused').length
        tags = `<b class="t none">${free ? `${free} free ${free === 1 ? 'bot waits' : 'bots wait'} here` : 'Free bots wait here'}</b>`
          + (c?.you ? `<button type="button" class="t you" data-bay-you="${esc(plot.name)}" title="Open what waits for you">${c.you} ${c.you === 1 ? 'needs' : 'need'} you</button>` : '')
      } else if (plot.quiet) {
        // A quiet bay says what it is in small type, then only what runs there now and what waits for the owner.
        const [cls, word, why] = quietTag(plot)
        tags = `<b class="t q ${cls}" title="${esc(why)}">${word}</b>`
          + (c ? tag('build', c.build, 'building') + tag('check', c.check, 'checking') : '')
          + (c?.you ? `<button type="button" class="t you" data-bay-you="${esc(plot.name)}" title="Open what waits for you in ${esc(plot.name)}">${c.you} ${c.you === 1 ? 'needs' : 'need'} you</button>` : '')
      } else if (!c) tags = ''
      else {
        // What waits for the owner comes first, so it is never the tag that wraps out of sight.
        tags = (c.you ? `<button type="button" class="t you" data-bay-you="${esc(plot.name)}" title="Open what waits for you in ${esc(plot.name)}">${c.you} ${c.you === 1 ? 'needs' : 'need'} you</button>` : '')
          + tag('stop', c.stop, 'stopped') + tag('build', c.build, 'building') + tag('check', c.check, 'checking') + tag('wait', c.wait, 'waiting')
        if (!tags) tags = `<b class="t none">No open jobs</b><button type="button" class="t add" data-bay-job="${esc(plot.name)}">New job</button>`
      }
      const html = `<button type="button" class="name" data-bay="${esc(plot.name)}" title="${isDepot ? 'Open the crew' : `Open ${esc(plot.name)}`}"><i></i>${esc(plot.name)}</button><span class="tags">${tags}</span>`
      const accent = '#' + plot.accent.toString(16).padStart(6, '0')
      put(plot.name, html, `bay${c?.you ? ' you' : ''}${!isDepot && plot.quiet ? ` quiet look-${plot.look}${plot.red ? ' red' : ''}` : ''}${width < 150 ? ' far' : ''}`, Math.round((left + right) / 2), Math.round(top) - 4, accent, width)
    }
    // Two signs never lie across each other: where they would, the one with nothing for the owner
    // keeps its name and drops its tags until there is room again.
    const hits = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t
    const boards = [...seen].map((id) => this._boards.get(id)).sort((a, b) => b.cls.includes(' you') - a.cls.includes(' you') || a.y - b.y)
    const kept = []
    for (const board of boards) {
      if (kept.some((o) => hits(board.box, o)) && !board.cls.includes(' far')) {
        board.cls += ' far'
        board.el.className = board.cls
        board.size = { w: board.el.offsetWidth, h: board.el.offsetHeight }
        board.box = { l: board.x - board.size.w / 2, r: board.x + board.size.w / 2, t: board.y - 34, b: board.y - 34 + board.size.h }
      }
      kept.push(board.box)
    }
    // The yard's own signs (the gate's, the quiet lot's) rise above a bay's sign they would lie across.
    const lift = (id) => {
      const board = this._boards.get(id)
      for (let tries = 0; tries < 4; tries++) {
        const under = kept.find((o) => hits(board.box, o))
        if (!under) break
        const y = Math.round(under.t - 6 - board.size.h + 34)
        board.y = y
        board.el.style.transform = `translate(${board.x}px, ${y}px) translate(-50%, -34px)`
        board.box = { l: board.x - board.size.w / 2, r: board.x + board.size.w / 2, t: y - 34, b: y - 34 + board.size.h }
      }
      kept.push(board.box)
    }
    const at = gate && this.view?.yard ? project(gate) : null
    // An empty yard says so at its gate, with the one thing to do next.
    const nextStep = this._first?.left?.[0]
    const empty = !plots.length ? `<span class="tags"><b class="t none">Nothing in the yard yet</b><button type="button" class="t add" data-yard-next="${esc(nextStep || 'project')}">${nextStep ? 'Set up your yard' : 'Add a project'}</button></span>` : ''
    // The quiet lot's sign: its name, and a key to the looks of the bays in it.
    const lotAt = lot ? project(lot) : null
    if (lotAt) {
      const quiet = plots.filter((p) => p.quiet)
      const keys = LOT_KEYS.filter(([look]) => quiet.some((p) => p.look === look))
      put('\u0000lot', `<span class="name lot" title="Projects that are not being built: kept, watched, frozen, parked or finished. Bots come here only to run a job.">Quiet lot<small>${quiet.length}</small></span><span class="tags legend">${keys.map(([look, word, why]) => `<b class="t key k-${look}" title="${esc(why)}"><i aria-hidden="true"></i>${word}</b>`).join('')}</span>`, 'bay lot', Math.round(lotAt.x), Math.round(lotAt.y) + 17)
      lift('\u0000lot')
    }
    if (at) {
      put('\u0000gate', `<span class="name gate">${esc(this.view.yard)}</span>${empty}`, 'bay yard', Math.round(at.x), Math.round(at.y) + 17)
      lift('\u0000gate')
    }
    for (const [id, board] of this._boards) {
      if (seen.has(id)) continue
      board.el.remove()
      this._boards.delete(id)
    }
  }

  // ── talking to a bot ─────────────────────────────────────────────────────────────

  _bot(id = this.chatBot) {
    return this.view?.manager.bots.find((b) => b.id === id) || null
  }

  _syncChatHead() {
    const bot = this._bot()
    if (!bot) return
    const paused = bot.status === 'paused'
    this._put('chat-face', this.chat.querySelector('.portrait'), this._face(bot))
    this._put('chat-head', this.chat.querySelector('.who'), `<strong>${esc(bot.name)}</strong><span>${esc([bot.title, bot.model].filter(Boolean).join(', '))}</span>`)
    this.chat.querySelector('header').className = bot.status
    this.chat.style.cssText = botStyle(bot.name)
    const button = this.chat.querySelector('[data-act="pause"]')
    button.textContent = paused ? 'Resume' : 'Pause'
    const doing = botDoing(bot, { ago: since }).full
    this._put('chat-doing', this.chat.querySelector('.doing'), esc(doing))
  }

  /** Open the drawer on one bot of the crew. */
  openChat(botId) {
    if (!this.on) return
    if (this.chatBot !== botId) {
      this.chatBot = botId
      this.chat.querySelector('[data-part="review"]').dataset.bot = botId
      this._last.talk = null
      this.talk.innerHTML = '<p class="none">Reading the conversation…</p>'
      this.input.value = ''
      this._clearPictures()
    }
    this.chat.hidden = false
    this.root.classList.add('studio-chatting')
    this._coverSoon()
    if (this.view) this._putCrew()
    this._syncChatHead()
    this._loadChat()
  }

  focus() {
    this.input.focus()
  }

  /** The question the owner opened from Needs you: brought into view in the chat and marked. */
  _showFocusCard() {
    const id = this._focusCard
    if (!id) return
    const card = this.talk.querySelector(`.waiting-cards [data-card="${CSS.escape(id)}"]`) || this.talk.querySelector('.waiting-cards [data-card]')
    if (!card) return
    this._focusCard = null
    card.scrollIntoView({ block: 'nearest' })
    card.classList.remove('flash')
    void card.offsetWidth
    card.classList.add('flash')
    card.querySelector('input, textarea')?.focus({ preventScroll: true })
  }

  closeChat() {
    if (!this.chatBot) return false
    this.chatBot = null
    this.chat.hidden = true
    this.root.classList.remove('studio-chatting')
    this._coverSoon()
    clearTimeout(this._chatTimer)
    if (this.view) this._putCrew()
    return true
  }

  async _loadChat() {
    clearTimeout(this._chatTimer)
    const bot = this.chatBot
    if (!bot) return
    const seq = ++this._chatSeq
    try {
      const chat = await call(`/api/studio/chat?bot=${encodeURIComponent(bot)}`)
      if (seq !== this._chatSeq || bot !== this.chatBot) return
      this._chatId = chat.chatId
      this._chatCards = new Map((chat.cards || []).map((c) => [c.id, c]))
      // Messages and the cards a bot put between them, in the order they happened.
      // A question still waiting stays pinned at the top until it is answered, so no later message buries
      // it; where it was asked, the conversation keeps a line pointing up.
      const waiting = (chat.cards || []).filter((c) => c.state === 'pending')
      const parts = [
        ...chat.messages.map((m) => ({ at: Date.parse(m.at), html: `<div class="msg ${m.mine ? 'mine' : ''}"><span class="from">${esc(m.mine ? 'You' : m.from)} <time>${clock(m.at)}</time></span>${pictureStrip(m.pictures)}${m.text ? `<div class="said">${markdown(m.text, { jobs: true })}</div>` : ''}</div>` })),
        ...(chat.cards || []).map((c) => ({ at: Date.parse(c.at), html: c.state === 'pending'
          ? `<button type="button" class="asked-here" data-act="to-card" data-id="${esc(c.id)}">Asked here: ${esc(c.title)}. It waits at the top.</button>`
          : this._card(c) })),
      ].sort((a, b) => a.at - b.at)
      const pinnedCards = waiting.length
        ? `<section class="waiting-cards" aria-label="Waiting for your answer"><p class="waiting-head">Waiting for your answer${waiting.length > 1 ? ` (${waiting.length})` : ''}</p>${waiting.map((c) => this._card(c)).join('')}</section>`
        : ''
      const html = parts.length
        ? pinnedCards + parts.map((p) => p.html).join('')
          + (chat.working ? '<p class="typing">Writing an answer…</p>' : '')
          + (chat.stopped ? `<p class="chat-stopped" role="status"><strong>${esc(chat.bot.name)} could not answer.</strong> ${esc(chat.stopped.why)}</p>` : '')
        : '<p class="none">Nothing said yet. Write what you want done; the bot answers here.</p>'
      if (this._last.talk !== html) {
        // Stay at the bottom only if the reader was already there: scrolling back is reading.
        const pinned = this.talk.scrollHeight - this.talk.scrollTop - this.talk.clientHeight < 40 || this._last.talk == null
        this._last.talk = html
        // A typed answer not yet sent survives the next refresh of the conversation.
        const drafts = [...this.talk.querySelectorAll('textarea[name$="::other"]')].map((t) => [t.closest('[data-card]')?.dataset.card, t.name, t.value]).filter(([, , v]) => v)
        const checked = [...this.talk.querySelectorAll('.waiting-cards input:checked')].map((i) => [i.closest('[data-card]')?.dataset.card, i.name, i.value])
        this.talk.innerHTML = html
        for (const [card, name, value] of drafts) {
          const box = this.talk.querySelector(`[data-card="${CSS.escape(card || '')}"] textarea[name="${CSS.escape(name)}"]`)
          if (box) box.value = value
        }
        for (const [card, name, value] of checked) {
          const box = this.talk.querySelector(`[data-card="${CSS.escape(card || '')}"] input[name="${CSS.escape(name)}"][value="${CSS.escape(value)}"]`)
          if (box) box.checked = true
        }
        if (pinned) this.talk.scrollTop = this.talk.scrollHeight
      }
      this._showFocusCard()
    } catch (err) {
      if (seq === this._chatSeq && this._last.talk == null) this.talk.innerHTML = `<p class="none">${esc(err.message)}</p>`
    }
    // A hidden page asks nothing; `wake` picks the conversation up again.
    if (bot === this.chatBot && !document.hidden) this._chatTimer = setTimeout(() => this._loadChat(), CHAT_MS)
  }

  /** A card in the conversation: one still waiting can be answered here, a settled one says how it ended. */
  _card(card) {
    const head = `<span class="from">${card.state === 'pending' ? 'Needs you' : card.state === 'done' ? (card.byRule ? 'Answered by your rule' : 'Answered') : 'Withdrawn'} <time>${clock(card.at)}</time></span>`
    if (card.state !== 'pending') {
      return `<div class="card settled">${head}<p><b>${esc(card.title)}</b>${card.detail ? ` ${esc(card.detail)}` : ''}</p>${card.byRule ? `<p class="hint">${esc(card.byRule)}</p>` : ''}</div>`
    }
    if (card.kind === 'choice') {
      const items = card.question.items
      // Every question also takes an answer of the owner's own, typed in Other.
      return `<form class="card" data-card="${esc(card.id)}">${head}<p><b>${esc(card.title)}</b></p>${factsHtml(card.question)}${items.map((item) => `
        <fieldset>${item.prompt && item.prompt !== card.title ? `<legend>${esc(item.prompt)}</legend>` : ''}
          ${item.options.map((o) => `<label><input type="${item.multiple ? 'checkbox' : 'radio'}" name="${esc(item.id)}" value="${esc(o.id)}"><span><b>${esc(o.label)}</b>${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</span></label>`).join('')}
          <label class="other"><span><b>${item.options.length ? 'Other' : 'Your answer'}</b></span><textarea name="${esc(item.id)}::other" rows="2" placeholder="${item.options.length ? 'None of these? Write your own answer' : 'Write your answer'}"></textarea></label>
        </fieldset>`).join('')}
        <div class="row"><button class="btn primary" type="submit">Send answer</button>${laterHtml(card.question)}</div>
        ${alwaysHtml(card)}
      </form>`
    }
    if (card.kind === 'confirm') {
      return `<div class="card" data-card="${esc(card.id)}">${head}<p><b>${esc(card.title)}</b></p>${card.question.prompt ? `<p class="prompt">${esc(card.question.prompt)}</p>` : ''}${factsHtml(card.question)}
        ${card.question.reviewTrip ? `<p><button class="btn" data-act="open-review" data-id="${esc(card.question.reviewTrip)}">Look at the change first</button></p>` : ''}
        <div class="row"><button class="btn primary" data-verb="accept">${esc(card.question.accept)}</button><button class="btn ghost" data-verb="reject">${esc(card.question.reject)}</button>${laterHtml(card.question)}</div>${alwaysHtml(card)}</div>`
    }
    // A bot asked for a key: pasted here, it goes to a file only the owner can read (lib/card-acts.mjs).
    if (card.kind === 'secret') {
      return `<form class="card key-card" data-card="${esc(card.id)}" data-key-card="1" autocomplete="off">${head}<p><b>${esc(card.title)}</b></p>${keyHtml(card.question)}
        <div class="row"><button class="btn primary" type="submit">Save key</button><button class="btn ghost" type="button" data-verb="reject">No</button>${laterHtml(card.question)}</div></form>`
    }
    // A bot asked for a service: it is connected on the Connectors page, and the card is settled here.
    if (card.kind === 'connect') {
      return `<div class="card" data-card="${esc(card.id)}">${head}<p><b>${esc(card.title)}</b></p>${card.detail ? `<p>${esc(card.detail)}</p>` : ''}
        <p class="hint">Connect it on the Connectors page and choose who may use it. Then say so here, and the bot carries on.</p>
        <div class="row"><button class="btn primary" data-verb="connectors">Open Connectors</button><button class="btn" data-verb="connected">It is connected</button><button class="btn ghost" data-verb="not-connected">No</button></div></div>`
    }
    return `<div class="card" data-card="${esc(card.id)}">${head}<p><b>${esc(card.title)}</b></p>${card.detail ? `<p>${esc(card.detail)}</p>` : ''}
      <p class="hint">Answer it in a message below.</p></div>`
  }

  /** "Later" on a waiting card, in a chat or on a job: set it aside until the time picked, or bring it back now. */
  async _later(el) {
    const cardEl = el.closest('[data-card]')
    const inChat = this.chat.contains(el)
    const jobId = inChat ? this._chatId : this._job?.id
    if (!cardEl || !jobId || this._answering) return
    this._answering = true
    try {
      const out = await call('/api/studio/card', { chat: jobId, card: cardEl.dataset.card, verb: 'snooze', choice: el.dataset.later })
      this.actions.toast(out.until ? 'Set aside. It comes back by itself' : 'Brought back')
      if (inChat) this._loadChat()
      else this.openJob(jobId)
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
    this._answering = false
  }

  /** A key pasted on a key card: sent once to this computer's service, which writes it to its file and closes the card. */
  async _saveCardKey(form) {
    const inChat = this.chat.contains(form)
    const jobId = inChat ? this._chatId : this._job?.id
    const box = form.elements.key
    if (!jobId || !box || this._answering) return
    if (!form.reportValidity()) return
    this._answering = true
    try {
      const out = await call('/api/studio/card', { chat: jobId, card: form.dataset.card, verb: 'key', key: box.value })
      box.value = ''
      this.actions.toast(out.replaced ? `Key saved to ${out.file}, in place of the one before` : `Key saved to ${out.file}`)
      if (inChat) this._loadChat()
      else this.openJob(jobId)
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'The key was not saved', 'err')
    }
    this._answering = false
  }

  async _answerCard(id, verb, answers) {
    const card = this._chatCards?.get(id)
    if (!card || this._answering) return
    if (verb === 'connectors') return this.openScreen('connectors')
    this._answering = true
    try {
      await call('/api/studio/card', { chat: this._chatId, card: id, verb, answers, service: card.service })
      this.actions.toast('Answer sent')
      this._loadChat()
      this.actions.refresh()
    } catch (err) {
      this.actions.toast(err.message || 'The answer was not sent', 'err')
    }
    this._answering = false
  }

  /** The page came back into view. */
  wake() {
    if (this.chatBot) this._loadChat()
  }

  /** Pictures chosen for the next message, checked here first so a wrong one is named before it is sent. */
  async _addPictures(files) {
    for (const file of files) {
      if (!PICTURE_TYPES.includes(file.type)) { this.actions.toast(`${file.name || 'That file'} is not a picture Botyard can send. Use PNG, JPEG, WebP or GIF`, 'err'); continue }
      if (file.size > PICTURE_BYTES) { this.actions.toast(`${file.name || 'That picture'} is larger than 10 MB`, 'err'); continue }
      if (this._pictures.length >= MOST_PICTURES) { this.actions.toast(`A message carries at most ${MOST_PICTURES} pictures`, 'err'); break }
      // A pasted screenshot has no name of its own.
      const name = file.name && file.name !== 'image.png' ? file.name : `screenshot-${localStamp()}.${file.type.split('/')[1].replace('jpeg', 'jpg')}`
      const url = await thumbOf(file)
      if (!url) { this.actions.toast(`${file.name || 'That picture'} could not be read as a picture`, 'err'); continue }
      if (this._pictures.length >= MOST_PICTURES) break
      this._pictures.push({ file, name, url })
    }
    this._showTray()
    this.input.focus()
  }

  _showTray() {
    this.tray.hidden = !this._pictures.length
    this.tray.innerHTML = this._pictures.map((p, i) => `<figure><img src="${esc(p.url)}" alt="${esc(p.name)}"><button type="button" data-drop="${i}" title="Take this picture out" aria-label="Take ${esc(p.name)} out">${CLOSE_ICON}</button></figure>`).join('')
  }

  _clearPictures() {
    this._pictures = []
    if (this.tray) this._showTray()
  }

  async send() {
    const text = this.input.value.trim()
    const pictures = [...(this._pictures || [])]
    if ((!text && !pictures.length) || !this.chatBot || this._sending) return
    const bot = this.chatBot
    this._sending = true
    this.chat.classList.add('sending')
    try {
      // Each picture goes up first; the message then names them, so the bot sees them with the words.
      const ids = []
      for (const p of pictures) {
        p.id ||= (await upload(`/api/studio/chat/picture?bot=${encodeURIComponent(bot)}&name=${encodeURIComponent(p.name)}`, p.file)).id
        ids.push(p.id)
      }
      await call('/api/studio/chat', { bot, text, pictures: ids })
      this.input.value = ''
      if (this.chatBot === bot) this._clearPictures()
      await this._loadChat()
      this.talk.scrollTop = this.talk.scrollHeight
    } catch (err) {
      this.actions.toast(err.message || 'The message did not go', 'err')
    } finally {
      this._sending = false
      this.chat.classList.remove('sending')
    }
  }

  // ── bots, runs, models: the crew in full ─────────────────────────────────────────

  /** The sheet's own links and buttons for the crew screens. @returns {boolean} whether it was one */
  _crewAct(el) {
    const { act, id } = el.dataset
    if (act === 'back') { this._back(); return true }
    if (act === 'retry') { this._reopen?.(); return true }
    if (act === 'confirm-yes') { const yes = this._confirmFn; this._confirmAsk(null); yes?.(); return true }
    if (act === 'confirm-no') { this._confirmAsk(null); return true }
    if (act === 'open-bot') { this._go(() => this.openBot(id)); return true }
    if (act === 'crew-map') { this.closeSheet(); this.closeSheet(); this.setHome('map'); return true }
    if (act === 'open-run') { this._go(() => this.openRun(id)); return true }
    if (act === 'open-trace') { this._go(() => this.openTrace()); return true }
    if (act === 'open-job') { this._go(() => this.openJob(id)); return true }
    if (act === 'models') { this._go(() => this.openMoney()); return true }
    if (act === 'improve-filter') { this._improve = el.dataset.status || ''; this.openImprovements(); return true }
    if (act === 'improve-reject-open') {
      const form = el.closest('.rec-acts, .rec-detail')?.querySelector('.imp-reject')
      if (form) { form.hidden = !form.hidden; if (!form.hidden) form.querySelector('input')?.focus() }
      return true
    }
    if (act === 'rec-toggle') { toggleRecord(el); return true }
    if (['improve-accept', 'improve-ask', 'improve-send', 'improve-reject-go'].includes(act)) {
      const action = { 'improve-accept': 'accept', 'improve-ask': 'ask', 'improve-send': 'send', 'improve-reject-go': 'reject' }[act]
      const reason = action === 'reject' ? (el.closest('.imp-reject')?.querySelector('input')?.value || '').trim() : ''
      if (action === 'reject' && !reason) { this.actions.toast('Say in one line why you reject it', 'err'); return true }
      this._improveDecide(id, action, reason)
      return true
    }
    if (act === 'bot-runs') { this._runs = { view: 'runs', filter: { bot: id, status: '' }, page: 0 }; this._go(() => this.openRuns()); return true }
    if (act === 'talk') { this.actions.pickBot(id); return true }
    if (act === 'runs-view') { this._runs.view = el.dataset.view; this._runs.page = 0; this._loadRuns(); return true }
    if (act === 'page') { this._runs.page += Number(el.dataset.by); this._loadRuns(); return true }
    if (act === 'reset') { this._resetBot(); return true }
    if (act === 'bot-evals') { this._evalBot(); return true }
    if (act === 'rollback') { this._rollback(id); return true }
    return false
  }

  /** The sheet's own links and buttons for the jobs, routines and library screens. @returns {boolean} whether it was one */
  _workAct(el) {
    const { act, id, key } = el.dataset
    if (act === 'job-edit') { this.openJob(this._job?.id, { editing: el.getAttribute('aria-pressed') !== 'true' }); return true }
    if (act === 'job-attach') { this.deck.querySelector('[data-part="attach"]')?.click(); return true }
    if (act === 'job-changes') { this._jobChanges(); return true }
    if (act === 'doc-edit') { this._docEdit(key); return true }
    if (act === 'doc-save') { this._docSave(key); return true }
    if (act === 'doc-cancel') { this.openJob(this._job?.id); return true }
    if (act === 'doc-history') { this._docHistory(key); return true }
    if (act === 'doc-restore') { this._docRestore(key, id, el.dataset.n); return true }
    if (act === 'open-routine') { this._go(() => this.openRoutine(id)); return true }
    if (act === 'routine-add') { this.openRoutines({ adding: !this.deck.querySelector('[data-part="routine-add"]') }); return true }
    if (act === 'routine-remove') { this._routineRemove(id); return true }
    if (act === 'shelf') { this._stack = []; this.openLibrary(el.dataset.shelf); return true }
    if (act === 'made-more') { this._madeMore(); return true }
    if (act === 'files-kind') { this._filesFilter({ kind: el.dataset.kind }); return true }
    if (act === 'files-more') { this._loadFiles(); return true }
    if (act === 'pf-play') { this._filesPlay(el); return true }
    if (act === 'pf-step') { this._filesStep(el); return true }
    if (act === 'unclip') { el.previousElementSibling?.classList.remove('clip'); el.remove(); return true }
    if (act === 'open-skill') { this._go(() => this.openSkill(id)); return true }
    if (act === 'skill-edit') { this.openSkill(this._skill.id, this._skill.file.path, { editing: true }); return true }
    if (act === 'skill-cancel') { this.openSkill(this._skill.id, this._skill.file.path); return true }
    if (act === 'skill-save') { this._skillSave(); return true }
    return false
  }

  /** Open another sheet screen from this one, so Back returns here. */
  /** Open another screen from this one: from A it opens in B, beside it; from B one step deeper, so Back returns. */
  _go(open) {
    if (this.cur === this.cols.a) return this._enter('b', open)
    if (this.screen && this._reopen) this._stack.push(this._reopen)
    this._navigating = true
    try { open() } finally { this._navigating = false }
  }

  _back() {
    const open = this._stack.pop()
    if (!open) return
    this._navigating = true
    try { open() } finally { this._navigating = false }
    this._syncBack(this.cur)
  }

  /**
   * Ask before anything that changes a bot: the question sits at the foot of the sheet, with the
   * safe answer first. `null` takes it away.
   */
  _confirmAsk(text, yes = '', fn = null) {
    const bar = this.sheet?.querySelector('.sheet-confirm')
    if (!bar) return
    this._confirmFn = fn
    bar.hidden = !text
    if (!text) return
    bar.querySelector('p').innerHTML = text
    bar.querySelector('[data-act="confirm-yes"]').textContent = yes
    bar.querySelector('[data-act="confirm-no"]').focus()
  }

  /**
   * Fill the open screen if it is still the one asked for. While the answer is on its way the sheet's head shows a
   * thin moving line; a list that was read before (KEPT) shows its last answer meanwhile, so a page that takes a
   * second to read does not start from blank each time it is opened.
   */
  async _fill(screen, seq, load, render) {
    const col = this.cur
    const body = col.el.querySelector('.sheet-body')
    const kept = KEPT.has(screen) ? (this._kept ||= new Map()) : null
    if (kept?.has(screen) && body.querySelector(':scope > .skeleton')) body.innerHTML = kept.get(screen)
    col.el.classList.add('reading')
    const settled = () => { if (col.screen !== screen || seq === col.seq) col.el.classList.remove('reading') }
    try {
      const data = await load()
      if (col.screen !== screen || seq !== col.seq) return null
      const html = render(data)
      body.innerHTML = html
      kept?.set(screen, html)
      if (col === this.cols.a) this._applyPick()
      settled()
      return data
    } catch (err) {
      if (col.screen === screen && seq === col.seq) body.innerHTML = `<p class="none err">This could not be read: ${esc(err.message)}.</p><div class="acts"><button type="button" class="btn" data-act="retry">Try again</button></div>`
      settled()
      return null
    }
  }

  /** The live view of each bot by id: it knows the job a bot is on this minute. */
  _liveBots() {
    return new Map((this.view?.manager?.bots || []).map((b) => [b.id, b]))
  }

  openBots() {
    this._openSheet('bots', 'Crew', 'Who runs on what, its share of the Claude week, and how its work ended', { wide: true })
    this._reopen = () => this.openBots()
    const seq = ++this._sheetSeq
    this._fill('bots', seq, () => call('/api/studio/bots'), (list) => botsScreen(list, this._liveBots(), (b) => this._face(b)))
  }

  async openBot(id) {
    const known = this._liveBots().get(id)
    this._openSheet('bot', known?.name || 'Bot', known ? [known.title, known.model].filter(Boolean).join(', ') : '', { wide: true })
    this._reopen = () => this.openBot(id)
    const seq = ++this._sheetSeq
    const bot = await this._fill('bot', seq, () => call(`/api/studio/bot?id=${encodeURIComponent(id)}`), (b) => botScreen(b, this._liveBots().get(b.id)))
    const col = this._colOf('bot')
    if (!bot || !col) return
    this._botPage = bot
    // What the engine was too slow to give comes on a second read, in place, while the page stays open.
    if (bot.pending && !this._botRetry) {
      this._botRetry = setTimeout(() => {
        this._botRetry = 0
        const page = this._colOf('bot')
        if (page && this._botPage?.id === id) { this.cur = page; this._navigating = true; try { this.openBot(id) } finally { this._navigating = false } }
      }, 4000)
    }
    col.el.querySelector('.col-head strong').textContent = bot.name
    col.el.querySelector('.col-head p').textContent = [bot.title, `${bot.engine}${bot.model ? `, ${bot.model}` : ''}`].filter(Boolean).join(' · ')
  }

  openRuns() {
    this._openSheet('runs', 'Runs and activity', 'Every run across the crew, and who did what to which job', { wide: true })
    this._reopen = () => this.openRuns()
    this._loadRuns()
  }

  _loadRuns() {
    const col = this._colOf('runs')
    if (!col) return
    this.cur = col
    const { view, filter, page } = this._runs
    const seq = ++this._sheetSeq
    const q = new URLSearchParams({ page: String(page), ...(filter.bot ? { bot: filter.bot } : {}), ...(view === 'runs' && filter.status ? { status: filter.status } : {}) })
    // The activity page needs the bot names for its filter too: the runs answer carries them.
    const load = view === 'runs'
      ? () => call(`/api/studio/runs?${q}`).then((d) => { this._runBots = d.bots; return d })
      : async () => ({ ...(await call(`/api/studio/activity?${q}`)), bots: this._runBots || (await call('/api/studio/runs').then((d) => (this._runBots = d.bots))) })
    this._fill('runs', seq, load, (data) => {
      // The crew's colours, from the same list: a run row is drawn in the bot's own paint.
      learnColours(data.bots)
      return runsScreen({ view, filter, data })
    })
  }

  async openRun(id) {
    this._openSheet('run', 'Run', '', { wide: true })
    this._reopen = () => this.openRun(id)
    const seq = ++this._sheetSeq
    const run = await this._fill('run', seq, () => call(`/api/studio/run?id=${encodeURIComponent(id)}`), runScreen)
    const col = this._colOf('run')
    if (!run || !col) return
    const here = () => this._colOf('run') === col && col.seq === seq
    // When a run it was following ends, the page is read again for how it ended.
    this._followRun(col.el.querySelector('[data-part="run-feed"]'), run, here, () => { if (here()) { this.cur = col; this._navigating = true; try { this.openRun(id) } finally { this._navigating = false } } })
    col.el.querySelector('.col-head strong').textContent = `${run.bot}${run.job ? ` on ${run.job.ref}` : ''}`
    // The run's trace under it, once it has ended: its model and tool calls in time order (trace-view.js).
    if (!run.live) {
      const spot = document.createElement('section')
      spot.className = 'trace-spot'
      col.el.querySelector('.sheet-body').append(spot)
      mountTrace(spot, { run: id }, { call })
    }
    col.el.querySelector('.col-head p').textContent = `${run.state}${run.at ? `, ${new Date(run.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`
  }

  /**
   * Show a run's feed in `root` and keep it current while the run goes: read every few seconds while
   * `here()` holds and the feed is on the page. `run` is a run already read, or its id.
   */
  async _followRun(root, run, here, ended, { keep = 0 } = {}) {
    if (!root) return
    const view = new FeedView(root, { keep })
    let wasLive = false
    let data = typeof run === 'object' ? run : null
    const id = typeof run === 'object' ? run.id : run
    for (let misses = 0; root.isConnected && here();) {
      if (!data) {
        try { data = await call(`/api/studio/run?id=${encodeURIComponent(id)}`); misses = 0 } catch (err) {
          // A read that fails is tried again; three in a row and the feed says so.
          if (++misses >= 3) { root.querySelector('.feed-says').textContent = err.message || 'The run could not be read'; return }
        }
      }
      if (!root.isConnected || !here()) return
      if (data) {
        view.update(data)
        if (wasLive && !data.live) return void ended?.()
        wasLive = data.live
        if (!data.live) return
      }
      data = null
      await new Promise((go) => setTimeout(go, document.hidden ? 8000 : 2500))
    }
  }

  /** The owner's decision on one finding; the page is read again so the change shows at once. */
  async _improveDecide(id, action, reason) {
    try {
      const done = await call(`/api/studio/improvements/${encodeURIComponent(id)}`, { action, reason })
      const said = { accept: 'Accepted', reject: 'Rejected', ask: 'Marked Ask me', send: 'Sent to the lead' }[action]
      this.actions.toast(done.jobRef ? `${said}: job ${done.jobRef}` : said)
    } catch (err) {
      this.actions.toast(err.message || 'That did not save', 'err')
    }
    this.openImprovements()
  }

  async openImprovements() {
    this._improve = this._improve ?? 'open'
    this._openSheet('improvements', 'Improvements', 'What the audits found worth improving, and who is on it', { wide: true })
    this._reopen = () => this.openImprovements()
    const seq = ++this._sheetSeq
    await this._fill('improvements', seq, () => call('/api/studio/improvements'), (d) => improvementsScreen(d, this._improve))
  }

  async openMoney() {
    this._openSheet('models', 'Models, limits and money', 'How close the crew is to its limits, and what is using them', { wide: true })
    this._reopen = () => this.openMoney()
    const seq = ++this._sheetSeq
    if (await this._fill('models', seq, () => call('/api/studio/spend'), (m) => moneyScreen(m, this.view?.plans))) this._loadModels()
  }

  _resetBot() {
    const b = this._botPage
    if (!b) return
    this._confirmAsk(`<b>Start ${esc(b.name)}'s conversations afresh?</b> Its ${b.sessions} saved conversation${b.sessions === 1 ? '' : 's'} are dropped; the next run starts from its instructions and the job, without what it remembered.`, 'Start afresh', async () => {
      try {
        await call('/api/studio/bot', { bot: b.id, action: 'reset' })
        this.actions.toast(`${b.name} starts afresh on its next run`)
        this._reopen?.()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  _evalBot() {
    const b = this._botPage
    if (!b) return
    const cost = b.evalsFree ? 'It runs on free models.' : `It runs on ${esc(b.engine || 'a paid engine')}, so this uses paid tokens.`
    this._confirmAsk(`<b>Replay past jobs with ${esc(b.name)}?</b> It gets the default set of finished jobs again, each in a throwaway worktree, and its work is graded by the tests the real fix made pass. ${cost} Nothing starts while the Pace is at Stop.`, 'Replay', async () => {
      try {
        await call('/api/studio/bot', { bot: b.id, action: 'evals' })
        this.actions.toast(`${b.name}'s replays start on the engine's next turn`)
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  _rollback(revision) {
    const b = this._botPage
    const rev = b?.revisions.find((r) => r.id === revision)
    if (!rev) return
    this._confirmAsk(`<b>Put ${esc(b.name)}'s settings back</b> as they were after ${esc(rev.what.toLowerCase())}${rev.detail ? ` (${esc(rev.detail)})` : ''}? Its next run uses them. The crew's scripts may change them again.`, 'Roll back', async () => {
      try {
        await call('/api/studio/bot', { bot: b.id, action: 'rollback', revision })
        this.actions.toast(`${b.name}'s settings are rolled back`)
        this.actions.refresh()
        this._reopen?.()
      } catch (err) {
        this.actions.toast(err.message || 'That did not work', 'err')
      }
    })
  }

  async pause(id) {
    const bot = this._bot(id)
    if (!bot) return
    const action = bot.status === 'paused' ? 'resume' : 'pause'
    try {
      await call('/api/studio/bot', { bot: bot.id, action })
      this.actions.toast(action === 'pause' ? `${bot.name} is paused` : `${bot.name} is back at work`)
      this.actions.refresh()
      const page = this._colOf('bot')
      if (page) { this.cur = page; page.reopen?.() }
    } catch (err) {
      this.actions.toast(err.message || 'That did not work', 'err')
    }
  }
}

Object.assign(Studio.prototype, shapeMethods({ call, STAGE }))
/**
 * A project's GitHub switches, on its page, all off until the owner turns them on: the yard's "every project" switch,
 * this project's own (which wins over it either way), and pull requests.
 */
function githubHtml(id, g) {
  if (!g) return ''
  const repo = g.repo ? `<code>${esc(g.repo)}</code>` : ''
  const which = g.needsLabel ? `Open issues labelled <b>${esc(g.label)}</b>` : 'Open issues'
  const own = g.own === null || g.own === undefined ? (g.every ? ' (on through Every project)' : '') : g.every && !g.own ? ' (switched off by name)' : ''
  return `<h3>GitHub issues</h3>
    <label class="inline"><input type="checkbox" data-act="github-switch" data-switch="every" data-project="${esc(id)}" ${g.every ? 'checked' : ''}> <b>Every project</b>: read the open issues of every project with a GitHub repo, labelled or not, at most ${esc(String(g.cap || 3))} jobs open per project; issues by outside people are handled as reports</label>
    ${g.repo ? '' : '<p class="hint">This project\'s folder has no GitHub remote, so there are no issues to read.</p>'}
    <label class="inline"><input type="checkbox" data-act="github-switch" data-switch="issues" data-project="${esc(id)}" ${g.issues ? 'checked' : ''} ${g.repo ? '' : 'disabled'}> ${which} on ${repo || 'its repo'} become jobs; progress is posted on the issue, and it is closed when the change is on GitHub${own}</label>
    <label class="inline"><input type="checkbox" data-act="github-switch" data-switch="prs" data-project="${esc(id)}" ${g.prs ? 'checked' : ''} ${g.repo ? '' : 'disabled'}> The work ends as a pull request with GitHub's checks, not merged here</label>
    ${g.taken?.length ? `<p class="hint">Taken: ${g.taken.slice(-8).map((t) => esc(`${t.issue.split('/').pop()}${t.job ? ` as ${t.job}` : ''}${t.refused ? ' (not started)' : ''}`)).join(', ')}</p>` : ''}`
}

Object.assign(Studio.prototype, trackMethods({ call }))
Object.assign(Studio.prototype, reviewMethods({ call }))
Object.assign(Studio.prototype, launchMethods({ call }))
Object.assign(Studio.prototype, statusMethods({ call }))
Object.assign(Studio.prototype, toolsMethods({ call }))
Object.assign(Studio.prototype, traceMethods({ call }))
