
import { inkOn } from './crew-colours.js'
import { DESCRIBE } from './describe.js'
import { busyWords, copyTag, jobsTitle } from './copies-view.js'

/**
 * The crew map: who leads, who does what, who tells whom. One of the three homes: a page that stands where
 * the yard stands.
 *
 * The picture is the chain of command and nothing else: the owner on top, whoever answers to them under
 * it, and the rest of the crew in columns by the work they do. The messages that passed between them are
 * counted on each card (in, out, and a red mark where the last one failed) and drawn as lines only for the
 * bot under the hand or the keyboard, or for everyone when "Show all messages" is on. Beside it, the
 * projects in the owner's work order; under it, the scripts that tell the crew things.
 *
 * The List says the same without the picture: a row per bot with its state and its messages, each a button.
 * It is what a narrow window gets, and what a screen reader reads best.
 *
 * Nothing here moves by itself: it is drawn when the flow changes or the window is resized.
 */

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Each kind of message: its words and its mark. The marks are drawn on a 12-unit square. */
export const KIND = {
  order: { one: 'order', many: 'orders', mark: 'M2 3l4 3.4L10 3M2 6.6L6 10l4-3.4' },
  brief: { one: 'brief', many: 'briefs', mark: 'M3 1.5h4.4L10 4.1v6.4H3zM5 6h3M5 8.2h3' },
  report: { one: 'report', many: 'reports', mark: 'M6 10.5V1.8M2.6 5.2L6 1.8l3.4 3.4' },
  check: { one: 'check asked', many: 'checks asked', mark: 'M8.6 5.2a3.4 3.4 0 1 1-6.8 0a3.4 3.4 0 1 1 6.8 0M7.6 7.6l2.9 2.9' },
  verdict: { one: 'verdict', many: 'verdicts', mark: 'M1.8 6.4l2.8 2.8L10.4 3.2' },
  ask: { one: 'ruling asked', many: 'rulings asked', mark: 'M3.9 4.1a2.1 2.1 0 1 1 3.2 1.8c-.8.5-1.1 1-1.1 1.8M6 9.6v.6' },
  ruling: { one: 'ruling', many: 'rulings', mark: 'M1.8 10.5h5.4M4.3 4.3l2.6-2.6 3 3-2.6 2.6zM5.6 5.6L2.2 9' },
  idea: { one: 'idea', many: 'ideas', mark: 'M4.2 8.4h3.6M4.6 10.5h2.8M6 1.4a3.1 3.1 0 0 1 1.9 5.5v1.5H4.1V6.9A3.1 3.1 0 0 1 6 1.4z' },
  approval: { one: 'approval', many: 'approvals', mark: 'M6 1.4l1.4 2.9 3.1.4-2.3 2.1.6 3.1L6 8.4l-2.8 1.5.6-3.1-2.3-2.1 3.1-.4z' },
  start: { one: 'start', many: 'starts', mark: 'M3.4 1.8v8.4L10.2 6z' },
  card: { one: 'card', many: 'cards', mark: 'M1.4 2.4h9.2v7.2H1.4zM6 4.2v2.6M6 8v.2' },
  notice: { one: 'notice', many: 'notices', mark: 'M3 8.3V5.6a3 3 0 0 1 6 0v2.7l1.1 1.1H1.9zM5 10.6h2' },
  wait: { one: 'waits on', many: 'waits on', mark: 'M3 1.5h6M3 10.5h6M3.6 1.5c0 2.9 4.8 2.9 4.8 4.5S3.6 7.6 3.6 10.5M8.4 1.5c0 2.9-4.8 2.9-4.8 4.5s4.8 1.6 4.8 4.5' },
}
const markSvg = (kind) => `<svg class="mk" viewBox="0 0 12 12" aria-hidden="true"><path d="${KIND[kind]?.mark || ''}"/></svg>`
export const kindWords = (kind, n) => (n === 1 ? KIND[kind]?.one : KIND[kind]?.many) || kind

const STATUS = { working: 'Working', waiting: 'Waiting', free: 'Free', resting: 'Resting', paused: 'Paused', error: 'Stopped on an error' }
/** The chip each state wears: green works, amber waits, red has stopped, grey is idle. */
const STATE_CHIP = { working: 'go', waiting: 'warn', error: 'bad' }
const WINDOW_WORDS = { now: 'the work in hand now', '24h': 'the last 24 hours', '7d': 'the last 7 days' }

/** The crew stands in columns by the work it does: who leads and rules, who builds, who checks. */
const TIER_OF = { lead: 0, ruler: 0, researcher: 0, builder: 1, general: 1, checker: 2, reviewer: 2 }
const ROLE_ORDER = { lead: 0, ruler: 1, researcher: 2, builder: 0, general: 1, checker: 0, reviewer: 1 }
const ROLE_DOES = { lead: 'lead', ruler: 'rule', researcher: 'research', builder: 'build', general: 'other work', checker: 'check', reviewer: 'review' }

// The picture's measures, in px. The cards' own are in crew-map.css and have to agree with these.
const CARD_MIN = 200
const CARD_MAX = 264
const SIDE = 16
const COL_GAP = 16
const GROUP_GAP = 28
const TOP = 4
const OWNER_W = 330
const OWNER_H = 50
const APEX_GAP = 26
const BUS_DROP = 19
const LANE = 14
const LABEL_H = 18
const ROW_GAP = 32
const INDENT = 18
const ROOM_GAP = 44
const ROOM_LABEL = 124
const SCRIPT_W = 168
const SCRIPT_H = 32
const SCRIPT_GAP = 10
const SCRIPT_ROW_GAP = 30
const BOTTOM = 14
/** A card without its name: its edges and padding, the state row, two lines of job, the strip of figures. */
const CARD_BASE = 133
const FACE = 28
const NAME_LINE = 21
/** What a card's width loses before its name: edges, padding, the face and the gap after it. */
const NAME_OFF = 62

const pct = (share) => (share >= 0.995 ? '100%' : share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`)

/** A bot's card, said in one sentence: what a screen reader reads, in the picture and in the List. */
export function nodeSentence(node, nodes) {
  if (node.kind === 'owner') return node.needs ? `You. ${plural(node.needs, 'card waits', 'cards wait')} for your answer.` : 'You. Nothing waits for your answer.'
  if (node.kind === 'script') return `${node.name}, a script. ${plural(node.notices, 'notice')} to the crew.`
  const boss = nodes.find((n) => n.id === node.under)
  const many = busyWords(node.jobs)
  const job = many ? `${many[0].toUpperCase()}${many.slice(1)}: ${node.jobs.map((j) => j.ref).join(', ')}.` : node.job ? `${node.job.stage} ${node.job.title}, ${node.job.ref}${node.job.project ? `, in ${node.job.project}` : ''}.` : node.why || 'No job now.'
  const copies = node.copies?.length > 1 ? ` On ${node.on}, one of ${node.copies.length} copies.` : ''
  const share = node.week?.share === null || node.week?.share === undefined ? '' : ` ${pct(node.week.share)} of the Claude week.`
  const met = node.met || node.notMet ? ` ${node.met} met, ${node.notMet} not met this week.` : ''
  const first = node.firstTry?.merged ? ` ${node.firstTry.first} of ${node.firstTry.merged} merged without rework.` : ''
  return `${node.name}, ${node.roleName.toLowerCase()}, ${node.model}.${copies} ${STATUS[node.status] || node.status}. ${job} Answers to ${boss ? (boss.kind === 'owner' ? 'you' : boss.name) : 'nobody'}. ${plural(node.runsToday, 'run')} today.${share}${met}${first}`
}

const NAME_OF = (nodes, id) => { const n = nodes.find((x) => x.id === id); return n ? (n.kind === 'owner' ? 'you' : n.name) : 'someone' }

/** One kind of message one way, said in one sentence. */
export function edgeSentence(edge, nodes, window = '24h') {
  const failed = edge.failed ? `, ${edge.failed} failed` : ''
  if (edge.kind === 'wait') return `${NAME_OF(nodes, edge.from)} waits on ${NAME_OF(nodes, edge.to)}${edge.count > 1 ? ` (${edge.count})` : ''}.`
  return `${plural(edge.count, KIND[edge.kind]?.one || edge.kind, KIND[edge.kind]?.many)} from ${NAME_OF(nodes, edge.from)} to ${NAME_OF(nodes, edge.to)} in ${WINDOW_WORDS[window] || window}${failed}.`
}

/**
 * Every message between two nodes in one direction is one line: its total, its kinds (most first), whether
 * the last one failed, and its newest messages with their kind.
 */
export function bundleEdges(edges = []) {
  const order = new Map(Object.keys(KIND).map((k, i) => [k, i]))
  const out = new Map()
  for (const e of edges) {
    const id = `${e.from}>${e.to}`
    const b = out.get(id) || { id, from: e.from, to: e.to, count: 0, failed: 0, last: 0, lastFailed: false, kinds: [], messages: [] }
    b.count += e.count
    b.failed += e.failed || 0
    if ((e.last || 0) >= b.last) { b.last = e.last || 0; b.lastFailed = Boolean(e.lastFailed) }
    b.kinds.push({ kind: e.kind, count: e.count, failed: e.failed || 0, lastFailed: Boolean(e.lastFailed) })
    for (const m of e.messages || []) b.messages.push({ ...m, kind: e.kind })
    out.set(id, b)
  }
  return [...out.values()].map((b) => {
    b.kinds.sort((x, y) => y.count - x.count || order.get(x.kind) - order.get(y.kind))
    b.messages.sort((x, y) => y.at - x.at)
    return { ...b, kind: b.kinds[0].kind, messages: b.messages.slice(0, 8) }
  })
}

/** A bundled line, said in one sentence: its total, then each kind. */
export function lineSentence(line, nodes, window = '24h') {
  const kinds = line.kinds.map((k) => (k.kind === 'wait' ? 'waits on' : `${k.count} ${kindWords(k.kind, k.count)}`)).join(', ')
  const failed = line.failed ? `, ${line.failed} failed` : ''
  return `${plural(line.count, 'message')} from ${NAME_OF(nodes, line.from)} to ${NAME_OF(nodes, line.to)} in ${WINDOW_WORDS[window] || window}: ${kinds}${failed}.`
}

/**
 * Each node's messages in the window: how many came in and went out, and how many of those on a line
 * whose last one failed or was not met. A failure is marked on the bot it is about: the one who was
 * handed the work, or the one who reported it not met.
 */
export function trafficOf(flow) {
  const out = new Map(flow.nodes.map((n) => [n.id, { in: 0, out: 0, bad: 0 }]))
  const at = (id) => out.get(id) || { in: 0, out: 0, bad: 0 }
  for (const e of flow.edges || []) {
    if (e.kind === 'wait') continue
    at(e.from).out += e.count
    at(e.to).in += e.count
    if (!e.lastFailed) continue
    const about = e.kind === 'report' ? e.from : e.to
    at(about === 'owner' ? (about === e.from ? e.to : e.from) : about).bad += e.failed || 1
  }
  return out
}

// ── who answers to whom ───────────────────────────────────────────────────────

/** A column's heading, from the work its bots do: "Build", "Check and review". */
function labelOf(roles) {
  const words = [...new Set(roles.map((r) => ROLE_DOES[r] || ROLE_DOES.general))]
  const said = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0] || ''
  return said ? `${said[0].toUpperCase()}${said.slice(1)}` : ''
}

/**
 * The chain of command as a tree. The owner is the root. While somebody has exactly one bot under them
 * the two stand in a line (owner, lead); the first who has several has them in groups by their work.
 * A bot under one of those stands under it in the same column. A bot whose chain never reaches the owner
 * (its boss is gone, or two bots answer to each other) answers to the owner.
 */
export function crewTree(nodes = []) {
  const bots = nodes.filter((n) => n.kind === 'bot')
  const owner = nodes.find((n) => n.kind === 'owner') || null
  const byId = new Map(bots.map((n) => [n.id, n]))
  const parent = new Map()
  for (const n of bots) {
    let up = n.under
    const seen = new Set([n.id])
    let reaches = true
    while (up && up !== 'owner') {
      if (seen.has(up) || !byId.has(up)) { reaches = false; break }
      seen.add(up)
      up = byId.get(up).under
    }
    parent.set(n.id, reaches && byId.has(n.under) ? n.under : 'owner')
  }
  const inOrder = (a, b) => (TIER_OF[a.role] ?? 1) - (TIER_OF[b.role] ?? 1) || (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || String(a.name).localeCompare(String(b.name))
  const under = new Map()
  for (const n of [...bots].sort(inOrder)) under.set(parent.get(n.id), [...(under.get(parent.get(n.id)) || []), n])
  const chain = []
  let head = 'owner'
  while ((under.get(head) || []).length === 1) { const only = under.get(head)[0]; chain.push(only); head = only.id }
  const groups = []
  for (const child of under.get(head) || []) {
    const tier = TIER_OF[child.role] ?? 1
    let group = groups.find((g) => g.tier === tier)
    if (!group) groups.push(group = { tier, units: [] })
    // A bot and everyone under it, in the order they are read: one run down a column.
    const unit = []
    const walk = (n, depth) => { unit.push({ node: n, depth, parent: depth ? parent.get(n.id) : null }); for (const k of under.get(n.id) || []) walk(k, depth + 1) }
    walk(child, 0)
    group.units.push(unit)
  }
  groups.sort((a, b) => a.tier - b.tier)
  for (const g of groups) g.label = labelOf(g.units.map((u) => u[0].node.role))
  return { owner, chain, groups, parent }
}

/** Where a group's cards stand in its columns: row by row, or, when a bot has others under it, each run down the shortest column. */
function placeUnits(units, cols) {
  const cells = []
  if (units.every((u) => u.length === 1)) {
    units.forEach((u, i) => cells.push({ ...u[0], col: i % cols, row: Math.floor(i / cols) }))
    return cells
  }
  const tall = Array(cols).fill(0)
  for (const unit of units) {
    let col = 0
    for (let i = 1; i < cols; i++) if (tall[i] < tall[col]) col = i
    unit.forEach((item, k) => cells.push({ ...item, col, row: tall[col] + k }))
    tall[col] += unit.length
  }
  return cells
}
const rowsOf = (units, cols) => Math.max(0, ...placeUnits(units, cols).map((c) => c.row + 1))

/** How many columns each group gets: one each, then more to the tallest while that makes the picture shorter. */
function columnsFor(groups, most) {
  const cols = groups.map(() => 1)
  let spare = most - groups.length
  while (spare > 0) {
    const rows = groups.map((g, i) => rowsOf(g.units, cols[i]))
    const top = Math.max(...rows)
    if (top <= 1) break
    const tallest = groups.map((_, i) => i).filter((i) => rows[i] === top)
    const more = tallest.map((i) => {
      for (let c = cols[i] + 1; c <= groups[i].units.length; c++) if (rowsOf(groups[i].units, c) < top) return c - cols[i]
      return Infinity
    })
    const cost = more.reduce((sum, n) => sum + n, 0)
    if (cost > spare) break
    tallest.forEach((i, k) => { cols[i] += more[k] })
    spare -= cost
  }
  return cols
}

// ── how tall a card is ────────────────────────────────────────────────────────

/**
 * Each character's width in the heading face (Barlow Semi Condensed 600), in hundredths of an em, as the
 * browser measures it: a name's width is known without a browser, so the picture can be laid out and
 * checked anywhere. A character not listed counts as a wide lower-case one.
 */
const HEAD_EM = Object.fromEntries([
  ...[...'0123456789'].map((c, i) => [c, [51, 31, 49, 48, 52, 48, 48, 44, 48, 48][i]]),
  ...[...'abcdefghijklmnopqrstuvwxyz'].map((c, i) => [c, [48, 50, 48, 50, 48, 33, 49, 49, 24, 23, 48, 22, 75, 49, 49, 50, 50, 34, 45, 33, 49, 46, 68, 47, 45, 41][i]]),
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c, i) => [c, [55, 54, 53, 55, 51, 49, 54, 56, 24, 51, 55, 49, 63, 59, 54, 53, 52, 54, 51, 52, 56, 54, 77, 54, 53, 48][i]]),
  [' ', 20], ['-', 36], ['.', 24], [',', 23], ['&', 64], ["'", 20], [':', 24], ['(', 30], [')', 30], ['/', 36],
])
const nameWidth = (text) => [...String(text)].reduce((sum, c) => sum + (HEAD_EM[c] ?? 55), 0) * 0.18 + 1
/** How many lines a name takes in this width. A name is never cut: it wraps, and its card grows. */
export function nameLines(name, width) {
  let lines = 1
  let used = 0
  for (const word of String(name || '').split(/\s+/).filter(Boolean)) {
    // A word breaks after a hyphen, as the browser breaks it.
    word.split(/(?<=-)/).forEach((piece, i) => {
      const w = nameWidth(piece)
      const gap = used && i === 0 ? nameWidth(' ') : 0
      if (used + gap + w <= width) { used += gap + w; return }
      if (used) lines += 1
      lines += Math.max(0, Math.ceil(w / width) - 1)
      used = Math.min(w, width)
    })
  }
  return lines
}
const cardHeight = (lines) => CARD_BASE + Math.max(FACE, Math.min(3, lines) * NAME_LINE)

/** A route through points, its corners rounded. */
function roundPath(pts, r = 5) {
  const f = (n) => Math.round(n * 10) / 10
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]; const b = pts[i]; const c = pts[i + 1]
    const in1 = Math.min(r, Math.hypot(b.x - a.x, b.y - a.y) / 2); const out1 = Math.min(r, Math.hypot(c.x - b.x, c.y - b.y) / 2)
    const p = { x: b.x - Math.sign(b.x - a.x) * in1, y: b.y - Math.sign(b.y - a.y) * in1 }
    const q = { x: b.x + Math.sign(c.x - b.x) * out1, y: b.y + Math.sign(c.y - b.y) * out1 }
    d += `L${f(p.x)} ${f(p.y)}Q${f(b.x)} ${f(b.y)} ${f(q.x)} ${f(q.y)}`
  }
  const z = pts[pts.length - 1]
  return `${d}L${f(z.x)} ${f(z.y)}`
}

/** Runs that may share a track when they do not overlap: each gets the first track that is free. Returns how many tracks. */
function pack(items, gap) {
  const ends = []
  items.sort((p, q) => p.a - q.a || p.b - q.b)
  for (const item of items) {
    let slot = ends.findIndex((end) => end + gap < item.a)
    if (slot < 0) { slot = ends.length; ends.push(0) }
    ends[slot] = item.b
    item.slot = slot
  }
  return ends.length
}

/**
 * The lines of messages, one per pair of nodes, routed in the gaps between the cards.
 *
 * Every line belongs to the tree of one of its two ends (its hub): the fewest hubs that reach every line
 * are picked, busiest first, and the lines of one hub share their way out of it, like branches. A line
 * leaves and enters a card on the edge that faces its other end (over it when the other stands higher,
 * else under it), runs along the gap between two rows, and passes rows through a gap between columns
 * that is free in all of them. So no line crosses a card or a heading.
 */
function routeWires(lines, { box, band, bands, kind, gutters, zone, rank, portX }) {
  const pairs = new Map()
  for (const l of lines) {
    const [a, b] = rank(l.from) <= rank(l.to) ? [l.from, l.to] : [l.to, l.from]
    const w = pairs.get(`${a}|${b}`) || { id: `${a}|${b}`, a, b, lines: [], count: 0 }
    w.lines.push(l)
    w.count += l.count
    pairs.set(w.id, w)
  }
  const wires = [...pairs.values()]
  const open = new Set(wires)
  while (open.size) {
    const tally = new Map()
    for (const w of open) for (const id of [w.a, w.b]) tally.set(id, (tally.get(id) || 0) + 1)
    const hub = [...tally].sort((p, q) => q[1] - p[1] || rank(p[0]) - rank(q[0]))[0][0]
    for (const w of [...open]) if (w.a === hub || w.b === hub) { w.hub = hub; w.leaf = w.a === hub ? w.b : w.a; open.delete(w) }
  }
  const port = (id, other) => {
    const b = box.get(id)
    const up = kind.get(id) === 'script' || band.get(other) < band.get(id)
    return { edge: up ? 'top' : 'bottom', x: portX(id, up), y: up ? b.y : b.y + b.h }
  }
  const channelOf = (p, id) => (p.edge === 'bottom' ? band.get(id) : band.get(id) - 1)
  const inChannel = new Map()
  const inGutter = new Map()
  const note = (map, key, a, b) => { const it = map.get(key) || { a: Infinity, b: -Infinity }; it.a = Math.min(it.a, a, b); it.b = Math.max(it.b, a, b); map.set(key, it) }
  for (const w of wires) {
    w.from = port(w.hub, w.leaf)
    w.to = port(w.leaf, w.hub)
    w.cs = channelOf(w.from, w.hub)
    w.ce = channelOf(w.to, w.leaf)
    w.gutter = null
    if (w.cs !== w.ce) {
      // The rows in between are passed through a gap between columns that is free in every one of them.
      const crossed = bands.slice(Math.min(w.cs, w.ce) + 1, Math.max(w.cs, w.ce) + 1)
      const free = gutters.map((g, i) => ({ g, i })).filter(({ g }) => crossed.every((row) => !row.boxes.some((b) => g.x > b.x - 6 && g.x < b.x + b.w + 6)))
      const far = ({ g }) => Math.abs(w.from.x - g.x) + Math.abs(g.x - w.to.x)
      w.gutter = (free.length ? free : gutters.map((g, i) => ({ g, i }))).sort((p, q) => far(p) - far(q) || p.i - q.i)[0].i
      note(inGutter, `${w.gutter}|${w.hub}`, w.cs, w.ce)
    }
    const gx = w.gutter === null ? w.to.x : gutters[w.gutter].x
    note(inChannel, `${w.cs}|${w.hub}`, w.from.x, gx)
    if (w.gutter !== null) note(inChannel, `${w.ce}|${w.hub}`, gx, w.to.x)
  }
  // Each hub's run in a gap is on a track of its own, shared only with runs that do not reach it.
  const tracks = (map, gap) => {
    const by = new Map()
    for (const [key, it] of map) { const [where] = key.split('|'); by.set(where, [...(by.get(where) || []), { ...it, key }]) }
    const out = new Map()
    for (const [where, items] of by) { const n = pack(items, gap); for (const it of items) out.set(it.key, { slot: it.slot, n, where: Number(where) }) }
    return out
  }
  const rowTrack = tracks(inChannel, 12)
  const colTrack = tracks(inGutter, 0)
  const yIn = (c, hub) => {
    const t = rowTrack.get(`${c}|${hub}`)
    const [y1, y2] = zone(c)
    const step = t.n > 1 ? Math.min(6, (y2 - y1) / (t.n - 1)) : 0
    return (y1 + y2) / 2 + (t.slot - (t.n - 1) / 2) * step
  }
  const xIn = (g, hub) => {
    const t = colTrack.get(`${g}|${hub}`)
    const step = t.n > 1 ? Math.min(5, (gutters[g].w - 6) / (t.n - 1)) : 0
    return gutters[g].x + (t.slot - (t.n - 1) / 2) * step
  }
  for (const w of wires) {
    const pts = [{ x: w.from.x, y: w.from.y }]
    if (w.gutter === null) {
      if (w.from.x !== w.to.x) pts.push({ x: w.from.x, y: yIn(w.cs, w.hub) }, { x: w.to.x, y: yIn(w.cs, w.hub) })
    } else {
      const x = xIn(w.gutter, w.hub)
      pts.push({ x: w.from.x, y: yIn(w.cs, w.hub) }, { x, y: yIn(w.cs, w.hub) }, { x, y: yIn(w.ce, w.hub) }, { x: w.to.x, y: yIn(w.ce, w.hub) })
    }
    pts.push({ x: w.to.x, y: w.to.y })
    w.points = pts
    w.d = roundPath(pts)
    w.bad = w.lines.some((l) => l.lastFailed)
    w.dashed = w.lines.every((l) => l.kinds.every((k) => k.kind === 'wait'))
    // Its counts are shown on the card at the far end from the bot that is picked: one badge at each end.
    const badge = (on, p, other) => ({ on, for: other, x: p.x, y: p.edge === 'bottom' ? p.y + 3 : p.y - 3, edge: p.edge })
    w.badges = [badge(w.hub, w.from, w.leaf), badge(w.leaf, w.to, w.hub)]
  }
  return wires
}

/**
 * Where everything stands, for a picture this wide. Pure: the same flow and width give the same picture.
 * The picture is as tall as it needs to be; the page scrolls.
 *
 * `heights` are cards the page measured as taller than this guessed (a name that wrapped once more).
 */
export function layoutFlow(flow, { width = 1200, heights = null } = {}) {
  const W = Math.max(280, Math.round(width))
  const tree = crewTree(flow.nodes)
  const scripts = flow.nodes.filter((n) => n.kind === 'script')
  const need = (k, g) => k * CARD_MIN + (k - g) * COL_GAP + Math.max(0, g - 1) * GROUP_GAP + 2 * SIDE
  let groups = tree.groups
  // Too narrow for its columns side by side: the crew stands as one group, and the page shows the List instead.
  let cramped = false
  if (groups.length > 1 && need(groups.length, groups.length) > W) { cramped = true; groups = [{ tier: 0, label: 'Crew', units: groups.flatMap((g) => g.units) }] }
  const G = groups.length
  if (need(1, 1) > W) cramped = true
  let most = G
  while (G && need(most + 1, G) <= W) most += 1
  const cols = G ? columnsFor(groups, most) : []
  const used = cols.reduce((sum, c) => sum + c, 0)
  const gaps = (used - G) * COL_GAP + Math.max(0, G - 1) * GROUP_GAP
  const cardW = G ? Math.max(150, Math.min(CARD_MAX, Math.floor((W - 2 * SIDE - gaps) / used))) : Math.max(150, Math.min(CARD_MAX, W - 2 * SIDE))
  const total = G ? used * cardW + gaps : cardW
  const x0 = Math.round((W - total) / 2)
  const cx = x0 + total / 2

  const box = new Map()
  const kind = new Map()
  const band = new Map()
  const bands = []
  const order = []
  const links = []
  const addBand = (ids, what, extra = []) => {
    const boxes = [...ids.map((id) => box.get(id)), ...extra]
    bands.push({ kind: what, top: Math.min(...boxes.map((b) => b.y)), bottom: Math.max(...boxes.map((b) => b.y + b.h)), boxes })
    for (const id of ids) { band.set(id, bands.length - 1); kind.set(id, what); order.push(id) }
  }
  const heightOf = (n, w) => Math.max(heights?.get(n.id) || 0, cardHeight(nameLines(n.name, w - NAME_OFF)))

  // The owner, then whoever stands in line under them.
  let y = TOP
  let foot = null
  if (tree.owner) {
    const w = Math.min(OWNER_W, W - 2 * SIDE)
    box.set(tree.owner.id, { x: Math.round(cx - w / 2), y, w, h: OWNER_H })
    addBand([tree.owner.id], 'apex')
    y += OWNER_H
    foot = y
  }
  for (const n of tree.chain) {
    if (foot !== null) { links.push([{ x: cx, y: foot }, { x: cx, y: foot + APEX_GAP }]); y += APEX_GAP }
    const h = heightOf(n, cardW)
    box.set(n.id, { x: Math.round(cx - cardW / 2), y, w: cardW, h })
    addBand([n.id], 'apex')
    y += h
    foot = y
  }

  // The groups: one bar under whoever leads them, each group's heading on the bar over its columns, and
  // their cards in rows that run across all of them.
  const labels = []
  let busY = null
  if (G) {
    busY = foot === null ? y + LABEL_H / 2 : foot + BUS_DROP
    const cells = []
    let gx = x0
    groups.forEach((g, i) => {
      const gw = cols[i] * cardW + (cols[i] - 1) * COL_GAP
      for (const c of placeUnits(g.units, cols[i])) cells.push({ ...c, x: gx + c.col * (cardW + COL_GAP) + c.depth * INDENT, w: cardW - c.depth * INDENT })
      const lw = Math.min(gw, Math.ceil(g.label.length * 6.8) + 18)
      labels.push({ text: g.label, x: Math.round(gx + gw / 2 - lw / 2), y: busY - LABEL_H / 2, w: lw, h: LABEL_H, cx: gx + gw / 2 })
      gx += gw + GROUP_GAP
    })
    if (foot !== null) {
      // The bar runs from the first heading to the last; a line passing down from above keeps clear of the headings.
      const on = labels.find((l) => Math.abs(l.cx - cx) < l.w / 2)
      links.push([{ x: cx, y: foot }, { x: cx, y: on ? on.y - 2 : busY }])
      const xs = on ? labels.map((l) => l.cx) : [cx, ...labels.map((l) => l.cx)]
      if (Math.max(...xs) > Math.min(...xs)) links.push([{ x: Math.min(...xs), y: busY }, { x: Math.max(...xs), y: busY }])
      bands[bands.length - 1].boxes.push(...labels)
    }
    y = busY + LABEL_H / 2 + 5 + LANE + 11
    const rows = Math.max(...cells.map((c) => c.row)) + 1
    for (let r = 0; r < rows; r++) {
      const row = cells.filter((c) => c.row === r).sort((a, b) => a.x - b.x)
      const h = Math.max(...row.map((c) => heightOf(c.node, c.w)))
      for (const c of row) box.set(c.node.id, { x: Math.round(c.x), y, w: c.w, h })
      addBand(row.map((c) => c.node.id), 'card')
      if (r === 0) bands[bands.length - 1].headed = foot !== null
      y += h + ROW_GAP
    }
    y -= ROW_GAP
    // A bot under another: a short line down the side of its boss, into its own card.
    for (const c of cells) {
      if (!c.depth) continue
      const p = box.get(c.parent); const b = box.get(c.node.id)
      links.push([{ x: p.x + 9, y: p.y + p.h }, { x: p.x + 9, y: b.y + 24 }, { x: b.x, y: b.y + 24 }])
    }
  }

  // The machine room: the scripts in rows, their name in front.
  let room = null
  if (scripts.length) {
    const roomW = Math.max(Math.min(W - 2 * SIDE, 520), G ? total : 0)
    const rx = Math.round((W - roomW) / 2)
    if (bands.length) y += ROOM_GAP
    const per = Math.max(1, Math.floor((roomW - ROOM_LABEL + SCRIPT_GAP) / (SCRIPT_W + SCRIPT_GAP)))
    const sw = Math.min(SCRIPT_W, roomW - ROOM_LABEL)
    room = { x: rx, y: y - 2, w: ROOM_LABEL - 12, h: SCRIPT_H + 4 }
    for (let i = 0; i < scripts.length; i += per) {
      const row = scripts.slice(i, i + per)
      row.forEach((n, k) => box.set(n.id, { x: rx + ROOM_LABEL + k * (SCRIPT_W + SCRIPT_GAP), y, w: sw, h: SCRIPT_H }))
      addBand(row.map((n) => n.id), 'script', i === 0 ? [room] : [])
      y += SCRIPT_H + SCRIPT_ROW_GAP
    }
    y -= SCRIPT_ROW_GAP
  }

  // The gaps a line may run down: beside the columns, and between them.
  const gutters = []
  const columns = [...new Set([...box].filter(([id]) => kind.get(id) === 'card').map(([, b]) => b.x - (cardW - b.w)))].sort((a, b) => a - b)
  const spans = columns.length ? columns.map((x) => [x, x + cardW]) : [[cx - Math.min(OWNER_W, cardW + 40) / 2, cx + Math.min(OWNER_W, cardW + 40) / 2]]
  const lean = Math.min(SIDE, Math.max(8, spans[0][0]))
  gutters.push({ x: Math.max(5, spans[0][0] - lean / 2), w: lean })
  for (let i = 1; i < spans.length; i++) gutters.push({ x: (spans[i - 1][1] + spans[i][0]) / 2, w: spans[i][0] - spans[i - 1][1] })
  gutters.push({ x: Math.min(W - 5, spans[spans.length - 1][1] + lean / 2), w: lean })

  // The gap under each row, and the part of it lines run along: under the bar and its headings, and clear of the cards' edges.
  const zone = (c) => {
    const a = bands[c]; const b = bands[c + 1]
    if (!b) return [a.bottom + 12, a.bottom + 24]
    if (b.headed) return [busY + LABEL_H / 2 + 5, busY + LABEL_H / 2 + 5 + LANE]
    const top = a.bottom + (a.kind === 'script' ? 5 : 9)
    const bottom = b.top - (b.kind === 'script' ? 16 : 9)
    return bottom > top ? [top, bottom] : [(a.bottom + b.top) / 2, (a.bottom + b.top) / 2]
  }
  // Where a line meets a card's edge: near its right end; under the owner and the lead, beside the line that hangs
  // the crew from them, and clear of the headings on the bar.
  const portX = (id, up) => {
    const b = box.get(id)
    if (kind.get(id) === 'script') return b.x + b.w - 28
    if (kind.get(id) !== 'apex') return b.x + b.w - 26
    let x = Math.round(b.x + b.w / 2 + Math.min(64, b.w / 2 - 36))
    const hit = up ? null : labels.find((l) => x > l.x - 8 && x < l.x + l.w + 8)
    if (hit) x = hit.x + hit.w + 8 <= b.x + b.w - 12 ? hit.x + hit.w + 8 : Math.max(b.x + 12, hit.x - 8)
    return x
  }
  const place = new Map(order.map((id, i) => [id, i]))
  const bundles = bundleEdges(flow.edges).filter((l) => box.has(l.from) && box.has(l.to))
  const wires = routeWires(bundles, { box, band, bands, kind, gutters, zone, portX, rank: (id) => place.get(id) ?? 1e6 })
  // A line that runs under the last row needs the room for it.
  const under = wires.some((w) => [w.cs, w.ce].includes(bands.length - 1))
  const height = Math.round(y + (under ? 26 : 0) + BOTTOM)
  return {
    width: W, height, cardW, cramped, box, kind, order, labels, room,
    tree: links, treeD: links.map((pts) => roundPath(pts, 6)).join(''),
    lines: bundles, wires,
    empty: !tree.chain.length && !G,
  }
}

// ── the picture, as HTML ──────────────────────────────────────────────────────

const face = (node, faces) => {
  const src = faces?.[node.id]
  if (src) return `<img class="face" src="${esc(src)}" alt="" draggable="false">`
  const paint = /^#[0-9a-f]{6}$/i.test(node.look?.colour || '') ? node.look.colour : ''
  return `<i class="face"${paint ? ` style="--bot:${paint};--bot-ink:${inkOn(paint)}"` : ''} aria-hidden="true">${esc(String(node.name).slice(0, 1))}</i>`
}

/** A state as a chip. On a card "Stopped on an error" is "Stopped": the chip is red, and its title and the List say the rest. */
const stateChip = (node, short = false) => `<span class="chip ${STATE_CHIP[node.status] || ''}" title="${esc(DESCRIBE.botStatus[STATUS[node.status]] || '')}">${esc(short && node.status === 'error' ? 'Stopped' : STATUS[node.status] || node.status)}</span>`
const troubleChip = (t) => (t.bad ? `<span class="chip bad cm-trouble" title="${esc(DESCRIBE.map.failed)}">${t.bad} failed</span>` : '')
const troubleWords = (t) => (t.bad ? ` ${plural(t.bad, 'message')} failed or ${t.bad === 1 ? 'was' : 'were'} not met.` : '')

/** What a bot is on now: several jobs as a count, one job as its step, code and title, none as the reason. */
function jobHtml(node) {
  const many = busyWords(node.jobs)
  if (many) return `<span class="cm-job" title="${esc(jobsTitle(node.jobs))}"><b class="cm-step">${esc(many)}</b> <span class="cm-title">${esc(node.jobs.map((j) => j.ref).join(', '))}</span></span>`
  if (node.job) return `<span class="cm-job" title="${esc(`${node.job.title} ${node.job.ref}`)}"><b class="cm-step" title="${esc(DESCRIBE.status[node.job.stage] || '')}">${esc(node.job.stage)}</b> <span class="cm-ref">${esc(node.job.ref)}</span> <span class="cm-title">${esc(node.job.title)}</span></span>`
  return `<span class="cm-job idle">${esc(node.why || (node.status === 'waiting' ? 'Waiting on other work' : 'No job now'))}</span>`
}

const SHARE_SAYS = 'Its share of all the Claude tokens the crew used this week, cached reads included'
const hasShare = (node) => node.week?.share !== null && node.week?.share !== undefined
/** One figure on a card: the number over what it counts. The words in `more` show only on a card wide enough for them. */
const fig = (value, label, { title = '', cls = '', more = '' } = {}) => `<span class="cm-fig${cls ? ` ${cls}` : ''}"${title ? ` title="${esc(title)}"` : ''}><b>${value}</b><small>${esc(label)}${more ? `<span class="cm-more-words"> ${esc(more)}</span>` : ''}</small></span>`

/** One card. Every card is the same: face and name, state, what it is on, then its figures and its messages. */
function cardHtml(node, b, flow, { faces, traffic, window }) {
  const style = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`
  const said = nodeSentence(node, flow.nodes)
  if (node.kind === 'owner') {
    return `<button type="button" class="cm-node cm-owner card${node.needs ? ' wants' : ''}" data-k="n:owner" data-node="owner" style="${style}" aria-label="${esc(said)} Open Needs you.">
      <span class="cm-you">You</span>
      <span class="cm-needs" title="${esc(DESCRIBE.map.owner)}"><b class="count${node.needs ? ' yours' : ''}">${node.needs || 0}</b><span>${node.needs ? (node.needs === 1 ? 'card waits for your answer' : 'cards wait for your answer') : 'Nothing waits for your answer'}</span></span>
      <svg class="cm-go" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5"/></svg>
    </button>`
  }
  if (node.kind === 'script') {
    return `<button type="button" class="cm-node cm-script" data-k="n:${esc(node.id)}" data-node="${esc(node.id)}" style="${style}" aria-label="${esc(said)} Show its notices.">
      <svg class="cm-cog" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 3.8a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 1 0 0-4.4zM6 .8v1.6M6 9.6v1.6M.8 6h1.6M9.6 6h1.6M2.3 2.3l1.1 1.1M8.6 8.6l1.1 1.1M2.3 9.7l1.1-1.1M8.6 3.4l1.1-1.1"/></svg>
      <span class="cm-name">${esc(node.name)}</span><span class="count" title="${esc(DESCRIBE.map.script)}">${node.notices}</span>
    </button>`
  }
  const t = traffic.get(node.id) || { in: 0, out: 0, bad: 0 }
  const figures = [
    fig(node.runsToday, node.runsToday === 1 ? 'run' : 'runs', { more: 'today', title: 'Runs today' }),
    hasShare(node) ? fig(pct(node.week.share).replace('under ', '&lt;'), 'Claude', { more: 'week', title: SHARE_SAYS }) : '',
    node.met || node.notMet ? fig(`${node.met}<i>/${node.met + node.notMet}</i>`, 'met', { title: DESCRIBE.map.met, cls: node.notMet > node.met ? 'low' : '' }) : '',
  ].join('')
  const flowFigs = `<span class="cm-flow" title="${esc(`Messages in ${WINDOW_WORDS[window] || window}: ${t.in} in, ${t.out} out`)}">${fig(`<i>↓</i>${t.in}`, 'in', { cls: t.in ? '' : 'nil' })}${fig(`<i>↑</i>${t.out}`, 'out', { cls: t.out ? '' : 'nil' })}</span>`
  return `<button type="button" class="cm-node cm-bot card st-${esc(node.status)}" data-k="n:${esc(node.id)}" data-node="${esc(node.id)}" style="${style}" aria-label="${esc(`${said} ${plural(t.in, 'message')} in, ${t.out} out in ${WINDOW_WORDS[window] || window}.${troubleWords(t)}`)} Open its page.">
    <span class="cm-top" title="${esc(`${node.roleName}, ${node.model}`)}">${face(node, faces)}<span class="cm-name">${esc(node.name)}</span></span>
    <span class="cm-state">${stateChip(node, true)}<span class="cm-what">${esc(node.roleName)} · ${esc(node.model)}${copyTag(node)}</span>${troubleChip(t)}</span>
    ${jobHtml(node)}
    <span class="cm-strip"><span class="cm-facts">${figures}</span>${flowFigs}</span>
  </button>`
}

/** A line's counts, on the card at one of its ends: what that card got and what it sent. Each half opens its way's breakdown. */
function badgeHtml(wire, badge, flow, window) {
  const waits = (line) => line.kinds.every((k) => k.kind === 'wait')
  const half = (line, dir) => (line ? `<button type="button" class="cm-chip ${dir}${line.lastFailed ? ' bad' : ''}" data-edge="${esc(line.id)}" title="${esc(waits(line) ? DESCRIBE.map.dashed : DESCRIBE.map.chip)}" aria-label="${esc(lineSentence(line, flow.nodes, window))} Show the breakdown and the last messages.">${waits(line) ? markSvg('wait') : `<i aria-hidden="true">${dir === 'in' ? '↓' : '↑'}</i>${line.count}`}</button>` : '')
  const got = wire.lines.find((l) => l.to === badge.on)
  const sent = wire.lines.find((l) => l.from === badge.on)
  return `<span class="cm-badge${wire.bad ? ' bad' : ''}" data-k="b:${esc(badge.on)}|${esc(badge.for)}" data-on="${esc(badge.on)}" data-for="${esc(badge.for)}" style="left:${Math.round(badge.x)}px;top:${Math.round(badge.y)}px">${half(got, 'in')}${half(sent, 'out')}</span>`
}

/**
 * The picture's parts, each with a key: the lines first, then every card followed by the counts that show
 * when it is picked. The page puts them in the stage, and next time swaps only the ones that changed.
 */
export function flowParts(flow, layout, { faces = {}, window = '24h' } = {}) {
  const traffic = trafficOf(flow)
  const byId = new Map(flow.nodes.map((n) => [n.id, n]))
  // The lines of one bot share their way out of it. Where they do, the plain one is drawn last: a dashed or a
  // red line shows as dashed or red only where it runs alone, so the stretch they share does not read as failed.
  const over = (w) => (w.dashed ? 0 : w.bad ? 1 : 2)
  const drawn = [...layout.wires].sort((a, b) => over(a) - over(b))
  const parts = [{
    key: 'lines',
    html: `<svg class="cm-lines" data-k="lines" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" aria-hidden="true"><path class="cm-tree" d="${layout.treeD}"/>${
      drawn.map((w) => `<path class="cm-edge${w.dashed ? ' dashed' : ''}${w.bad ? ' bad' : ''}" data-a="${esc(w.a)}" data-b="${esc(w.b)}" d="${w.d}"/>`).join('')}</svg>`,
  }]
  for (const l of layout.labels) if (l.text) parts.push({ key: `l:${l.text}`, html: `<span class="cm-label" data-k="l:${esc(l.text)}" style="left:${Math.round(l.cx)}px;top:${l.y}px;max-width:${l.w}px">${esc(l.text)}</span>` })
  if (layout.room) parts.push({ key: 'room', html: `<span class="cm-room" data-k="room" style="left:${layout.room.x}px;top:${layout.room.y}px;width:${layout.room.w}px;height:${layout.room.h}px"><b>Machine room</b><small>Scripts, no AI</small></span>` })
  for (const id of layout.order) {
    const node = byId.get(id)
    if (!node || !layout.box.has(id)) continue
    parts.push({ key: `n:${id}`, html: cardHtml(node, layout.box.get(id), flow, { faces, traffic, window }) })
    for (const w of layout.wires) for (const b of w.badges) if (b.for === id) parts.push({ key: `b:${b.on}|${b.for}`, html: badgeHtml(w, b, flow, window) })
  }
  return parts
}

/** The whole picture. */
export function flowHtml(flow, layout, options = {}) {
  return flowParts(flow, layout, options).map((p) => p.html).join('')
}

/**
 * What decides where everything stands: the width, who is in the crew and under whom, and who talked to
 * whom. While it stays the same, a change (a new message, a bot starting work) only swaps the parts it touched.
 */
export const shapeOf = (flow, size) => JSON.stringify([size, flow.nodes.map((n) => [n.id, n.kind, n.role, n.under, n.name]), [...new Set(bundleEdges(flow.edges).map((l) => [l.from, l.to].sort().join('|')))].sort()])

// ── the projects ──────────────────────────────────────────────────────────────

/** A care level or state as a short badge: its class and its word. */
export function careBadge(lane) {
  if (lane.red) return ['red', 'Check red']
  if (lane.care && lane.care !== 'build') return [lane.care, CARE_BADGE[lane.care] || lane.care]
  return lane.state ? ['parked', STATE_BADGE[lane.state] || 'Parked'] : ['', '']
}
const CARE_BADGE = { keep: 'Keep', watch: 'Watch', frozen: 'Frozen' }
const STATE_BADGE = { shelved: 'Shelved', parked: 'Parked', finished: 'Finished' }
const CARE_CHIP = { red: ' bad', watch: ' look' }

/** One project: its place in the work order (or its care badge when it is quiet), its name, its open jobs, who works in it. */
function laneHtml(lane, nodes, faces) {
  const who = lane.bots.map((id) => nodes.find((n) => n.id === id)).filter(Boolean)
  const [cls, word] = careBadge(lane)
  const place = lane.rank ? `${lane.rank}. ` : ''
  return `<button type="button" class="cm-lane${lane.quiet ? ' quiet' : ''}${lane.red ? ' red' : ''}" data-lane="${esc(lane.name)}" data-bots="${esc(lane.bots.join(' '))}" title="${esc(DESCRIBE.map.lane)}" aria-label="${esc(`${place}${lane.name}${word ? `, ${word}` : ''}: ${plural(lane.open, 'open job')}, ${who.length ? `${who.map((n) => n.name).join(', ')} working` : 'nobody working'}. Open the project.`)}">
      <span class="cm-rank"${lane.rank ? ` title="${esc(DESCRIBE.map.rank)}"` : ''}>${lane.rank || ''}</span>
      <span class="cm-lane-text"><span class="cm-lane-name">${esc(lane.name)}</span><span class="cm-lane-sub">${word ? `<i class="chip plain${CARE_CHIP[cls] || ''} cm-care c-${cls}">${esc(word)}</i>` : ''}<span>${plural(lane.open, 'open job')}${who.length || lane.quiet ? '' : ', nobody on it'}</span></span></span>
      <span class="cm-lane-who">${who.slice(0, 4).map((n) => face(n, faces)).join('')}${who.length > 4 ? `<i class="cm-more" title="${esc(DESCRIBE.map.more)}">+${who.length - 4}</i>` : ''}</span>
    </button>`
}

/**
 * The projects in the owner's work order, as a ranked list. The quiet ones (keep, watch, frozen, shelved,
 * parked, finished) fold into a group under the worked ones, closed unless the owner opened it.
 */
export function lanesHtml(flow, { faces = {}, quietOpen = false } = {}) {
  const lanes = flow.lanes || []
  const live = lanes.filter((l) => !l.quiet)
  const quiet = lanes.filter((l) => l.quiet)
  const list = (items) => items.map((l) => `<li>${laneHtml(l, flow.nodes, faces)}</li>`).join('')
  return `<h2 class="cm-h">Projects in work order</h2>
    ${live.length ? `<ol class="cm-lanes">${list(live)}</ol>` : `<p class="none">${lanes.length ? 'No project is being worked on now.' : 'No projects yet. Make one on the Projects page.'}</p>`}
    ${quiet.length ? `<details class="cm-quiet"${quietOpen ? ' open' : ''}><summary><span>Quiet</span><b class="count">${quiet.length}</b><small>keep, watch, frozen, parked</small></summary><ul class="cm-lanes">${list(quiet)}</ul></details>` : ''}`
}

// ── the List ──────────────────────────────────────────────────────────────────

/**
 * The same crew without the picture: a row per bot with its state, what it is on, its figures, and its
 * messages in and out by kind. A row opens to who each came from and went to, each a button that opens
 * the last ones (`open` is the rows the owner has opened). What a narrow window shows.
 */
export function flowList(flow, { window = '24h', faces = {}, open = new Set() } = {}) {
  const nodes = flow.nodes
  const traffic = trafficOf(flow)
  const tree = crewTree(nodes)
  const edge = (e, way) => `<li><button type="button" class="cm-list-edge${e.lastFailed ? ' bad' : ''}" data-edge="${esc(e.id)}" aria-label="${esc(edgeSentence(e, nodes, window))} Show the last messages.">${markSvg(e.kind)}<span>${e.kind === 'wait' ? 'Waits on' : `${e.count} ${esc(kindWords(e.kind, e.count))}`} <span class="cm-with">${e.kind === 'wait' ? '' : way === 'in' ? 'from ' : 'to '}${esc(NAME_OF(nodes, way === 'in' ? e.from : e.to))}</span>${e.failed ? `, <span class="cm-failed">${e.failed} failed</span>` : ''}</span></button></li>`
  // A bot's messages: in a line each way by kind ("8 briefs, 2 reports"); opened, one button for each kind from each other end.
  const ways = (id) => {
    const into = flow.edges.filter((e) => e.to === id && e.kind !== 'wait')
    const out = flow.edges.filter((e) => e.from === id)
    if (!into.length && !out.length) return ''
    const total = (list) => list.filter((e) => e.kind !== 'wait').reduce((sum, e) => sum + e.count, 0)
    const failed = (list) => list.reduce((sum, e) => sum + (e.failed || 0), 0)
    const byKind = (list) => {
      const sum = new Map()
      for (const e of list) sum.set(e.kind, (sum.get(e.kind) || 0) + e.count)
      return [...sum].sort((p, q) => q[1] - p[1]).map(([kind, n]) => (kind === 'wait' ? `waits on ${n}` : `${n} ${kindWords(kind, n)}`)).join(', ')
    }
    const name = (word, arrow, list) => `<span class="cm-way-name"><i aria-hidden="true">${arrow}</i>${word} <b>${total(list)}</b></span>`
    const sum = (word, arrow, list) => (list.length ? `<span class="cm-sum">${name(word, arrow, list)}<span class="cm-sum-kinds">${esc(byKind(list))}${failed(list) ? `, <span class="cm-failed">${failed(list)} failed</span>` : ''}</span></span>` : '')
    const way = (word, list, dir) => (list.length ? `<ul class="cm-way" aria-label="${word}">${list.map((e) => edge(e, dir)).join('')}</ul>` : '')
    return `<details class="cm-ways" data-ways="${esc(id)}"${open.has(id) ? ' open' : ''}><summary title="Shows who each message came from and went to"><span class="cm-sums">${sum('In', '↓', into)}${sum('Out', '↑', out)}</span></summary>${way('In', into, 'in')}${way('Out', out, 'out')}</details>`
  }
  const row = (n) => {
    const said = esc(nodeSentence(n, nodes))
    if (n.kind === 'owner') {
      return `<li class="cm-row${n.needs ? ' wants' : ''}"><button type="button" class="cm-row-main" data-node="owner" aria-label="${said} Open Needs you.">
          <span class="cm-row-who"><span class="cm-you">You</span></span>
          <span class="cm-row-now"><b class="count${n.needs ? ' yours' : ''}">${n.needs || 0}</b> ${n.needs ? (n.needs === 1 ? 'card waits for your answer' : 'cards wait for your answer') : 'Nothing waits for your answer'}</span>
        </button>${ways(n.id)}</li>`
    }
    if (n.kind === 'script') {
      return `<li class="cm-row"><button type="button" class="cm-row-main" data-node="${esc(n.id)}" aria-label="${said} Show its notices.">
          <span class="cm-row-who"><b class="cm-name">${esc(n.name)}</b></span>
          <span class="cm-row-now">${plural(n.notices, 'notice')} to the crew</span>
        </button>${ways(n.id)}</li>`
    }
    const t = traffic.get(n.id) || { in: 0, out: 0, bad: 0 }
    const boss = nodes.find((x) => x.id === tree.parent.get(n.id))
    const facts = [
      `${plural(n.runsToday, 'run')} today`,
      hasShare(n) ? `<span title="${esc(SHARE_SAYS)}">${pct(n.week.share)} of Claude</span>` : '',
      n.met || n.notMet ? `<span title="${esc(DESCRIBE.map.met)}">${n.met} met, <span${n.notMet > n.met ? ' class="bad"' : ''}>${n.notMet} not met</span></span>` : '',
    ].filter(Boolean).join('<i class="cm-sep" aria-hidden="true">·</i>')
    return `<li class="cm-row"><button type="button" class="cm-row-main" data-node="${esc(n.id)}" aria-label="${said}${esc(troubleWords(t))} Open its page.">
        <span class="cm-row-who">${face(n, faces)}<span class="cm-row-name"><b class="cm-name">${esc(n.name)}</b><small>${esc(n.roleName)} · ${esc(n.model)}${copyTag(n)}${boss ? ` · answers to ${esc(boss.kind === 'owner' ? 'you' : boss.name)}` : ''}</small></span></span>
        <span class="cm-row-state">${troubleChip(t)}${stateChip(n)}</span>
        ${jobHtml(n).replace('class="cm-job', 'class="cm-row-now cm-job')}
        <span class="cm-row-facts">${facts}</span>
      </button>${ways(n.id)}</li>`
  }
  // In the picture's order: the owner, whoever stands in line under them, then each group, a boss before its own.
  const crew = [tree.owner, ...tree.chain, ...tree.groups.flatMap((g) => g.units.flatMap((u) => u.map((c) => c.node)))].filter(Boolean)
  const scripts = nodes.filter((n) => n.kind === 'script')
  return `<h2 class="cm-h">The crew<small>${esc(WINDOW_WORDS[window] || window)}</small></h2>
    ${crew.length ? `<ul class="cm-rows">${crew.map(row).join('')}</ul>` : '<p class="none">No bots in the crew yet. Add one on the Crew page.</p>'}
    ${scripts.length ? `<h2 class="cm-h">Machine room<small>Scripts, no AI</small></h2><ul class="cm-rows">${scripts.map(row).join('')}</ul>` : ''}`
}

// ── the legend ────────────────────────────────────────────────────────────────

/** The legend: only what the picture shows now. The grey lines always; the messages when they are all drawn; red and dashed when there are any. */
export function legendHtml(flow, { all = false } = {}) {
  const lines = bundleEdges(flow.edges || [])
  const failed = lines.some((l) => l.lastFailed)
  const waits = lines.some((l) => l.kinds.every((k) => k.kind === 'wait'))
  return [
    '<span class="cm-key"><i class="cm-key-line tree"></i>Answers to</span>',
    all ? '<span class="cm-key"><i class="cm-key-line"></i>Messages</span>' : '',
    all && waits ? `<span class="cm-key" title="${esc(DESCRIBE.map.dashed)}"><i class="cm-key-line dashed"></i>Waits on</span>` : '',
    failed ? `<span class="cm-key cm-key-bad" title="${esc(DESCRIBE.map.failed)}"><i class="cm-key-line bad"></i>Last one failed or not met</span>` : '',
    all ? '' : '<span class="cm-key cm-hint">Point at a bot to see who it talked to</span>',
  ].join('')
}

/** One line's breakdown by kind and its last messages, for the box a click opens. */
export function edgeDetail(line, nodes, window) {
  const when = (at) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return `<header><h3>${esc(`${plural(line.count, 'message')} from ${NAME_OF(nodes, line.from)} to ${NAME_OF(nodes, line.to)}`)}<small>${esc(WINDOW_WORDS[window] || window)}</small></h3>
    <button type="button" class="btn icon ghost small" data-act="cm-close" aria-label="Close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></header>
    <ul class="cm-kinds">${line.kinds.map((k) => `<li${k.lastFailed ? ' class="bad"' : ''}>${markSvg(k.kind)}<span>${k.kind === 'wait' ? 'Waits on' : `${k.count} ${esc(kindWords(k.kind, k.count))}`}${k.failed ? `, ${k.failed} failed` : ''}</span></li>`).join('')}</ul>
    <ol class="cm-said-list">${line.messages.map((m) => `<li${m.failed ? ' class="bad"' : ''}><time>${markSvg(m.kind)}${esc(when(m.at))}</time><p>${esc(m.text || '(no words)')}</p>${m.job ? `<button type="button" class="link cm-job-link" data-job="${esc(m.job.id)}">${esc(m.job.title)} <span class="cm-ref">${esc(m.job.ref)}</span></button>` : ''}</li>`).join('')}</ol>`
}

/** What the page is drawn from: two flows that give the same key give the same page. */
const keyOf = (flow) => JSON.stringify([flow.nodes, flow.edges.map((e) => [e.id, e.count, e.failed, e.lastFailed, e.last]), flow.lanes, flow.window])

/** Under this the picture has no room: the window gets the List. */
const PICTURE_MIN = 640

export class CrewMap {
  /**
   * @param {HTMLElement} host where the map sits
   * @param {{ openBot: (id: string) => void, openNeeds: () => void, openJob: (id: string) => void, openProject: (name: string) => void, faces: () => object, needsSeen?: (n: number) => void }} acts
   */
  constructor(host, acts) {
    this.acts = acts
    this.window = '24h'
    this.mode = 'picture'
    this.all = false
    try {
      this.window = localStorage.getItem('botyard.flow.window') || '24h'
      this.mode = localStorage.getItem('botyard.flow.mode') || 'picture'
      this.all = localStorage.getItem('botyard.flow.all') === '1'
    } catch { /* storage off */ }
    this.el = document.createElement('section')
    this.el.className = 'crewmap'
    this.el.setAttribute('aria-label', 'Crew map')
    this.el.innerHTML = `<header class="cm-head">
        <div class="cm-head-text">
          <h1 class="cm-title-main">Crew map</h1>
          <p class="cm-said" role="status" aria-live="polite">Reading the crew</p>
        </div>
        <div class="cm-tools">
          <label class="cm-all" title="Draws every line of messages. Off: only for the bot you point at"><input type="checkbox" role="switch" class="toggle" data-all><span>Show all messages</span></label>
          <div class="seg" role="group" aria-label="Messages from">${[['now', 'Now'], ['24h', '24 h'], ['7d', '7 days']].map(([w, t]) => `<button type="button" data-window="${w}" title="${esc(DESCRIBE.map[w])}" aria-pressed="false">${t}</button>`).join('')}</div>
          <div class="seg cm-modes" role="group" aria-label="Show as">${[['picture', 'Map', DESCRIBE.map.picture], ['list', 'List', 'Shows the same crew as a list']].map(([m, t, says]) => `<button type="button" data-mode="${m}" title="${esc(says)}" aria-pressed="false">${t}</button>`).join('')}</div>
        </div>
      </header>
      <div class="cm-scroll">
        <div class="cm-page">
          <div class="cm-main">
            <div class="cm-wait skeleton" aria-label="Reading the crew"><b></b><i></i><i></i><i></i><i></i></div>
            <div class="cm-stage" role="group" aria-label="The crew, by who answers to whom" hidden></div>
            <div class="cm-list" hidden></div>
            <div class="cm-legend" role="note" aria-label="What the map shows" hidden></div>
          </div>
          <aside class="cm-side" aria-label="Projects in work order" hidden></aside>
          <div class="cm-pop pop" role="dialog" aria-label="The messages on this line" hidden></div>
        </div>
      </div>`
    host.prepend(this.el)
    const part = (sel) => this.el.querySelector(sel)
    this.page = part('.cm-page')
    this.main = part('.cm-main')
    this.wait = part('.cm-wait')
    this.stage = part('.cm-stage')
    this.list = part('.cm-list')
    this.legend = part('.cm-legend')
    this.side = part('.cm-side')
    this.pop = part('.cm-pop')
    this.said = part('.cm-said')
    this.flow = null
    this._key = ''
    this._size = ''
    this._hot = null
    this.on = false
    this.drawMs = []
    this._syncBar()
    this.el.addEventListener('click', (e) => this._click(e))
    this.el.addEventListener('change', (e) => { if (e.target.matches('[data-all]')) this._setAll(e.target.checked) })
    this.el.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') this._aim(e.target) })
    this.el.addEventListener('pointerleave', () => this._aim(null))
    this.el.addEventListener('focusin', (e) => this._aim(e.target, true))
    this.el.addEventListener('focusout', (e) => { if (!this.el.contains(e.relatedTarget)) this._aim(null) })
    this.el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.pop.hidden) { e.stopPropagation(); this._closePop() } })
    // What the owner folded open stays open when the page is drawn again.
    this.openRows = new Set()
    this.side.addEventListener('toggle', (e) => { if (e.target.matches('.cm-quiet')) this.quietOpen = e.target.open }, true)
    this.list.addEventListener('toggle', (e) => { const id = e.target.dataset?.ways; if (id) this.openRows[e.target.open ? 'add' : 'delete'](id) }, true)
    new ResizeObserver(() => this._draw()).observe(this.main)
    // The heading face decides where a name wraps: once it has loaded, the cards are measured again.
    document.fonts?.ready?.then(() => { this._heights = null; this._draw({ force: true }) })
  }

  show(on) {
    this.on = on
    this.el.hidden = !on
    if (on) { this._draw(); this.refresh() }
  }

  /** Ask for the flow again; drawn only if something in it changed. */
  async refresh() {
    if (!this.on || this._asking) return
    this._asking = true
    try {
      const res = await fetch(`/api/studio/flow?window=${encodeURIComponent(this.window)}`, { headers: { accept: 'application/json' } })
      if (!res.ok) throw new Error(`The flow answered ${res.status}`)
      this.setFlow(await res.json())
    } catch (err) {
      if (!this.flow) {
        this.said.textContent = 'Could not be read'
        this.wait.className = 'cm-wait'
        this.wait.innerHTML = '<p class="none err">The crew map could not be read. It tries again in a few seconds.</p>'
      }
    } finally {
      this._asking = false
    }
  }

  setFlow(flow) {
    if (!flow || !Array.isArray(flow.nodes)) return
    this.flow = flow
    this.acts.needsSeen?.(flow.needs)
    const key = keyOf(flow)
    if (key === this._key) return
    this._key = key
    this._draw({ force: true })
  }

  _syncBar() {
    for (const b of this.el.querySelectorAll('[data-window]')) b.setAttribute('aria-pressed', String(b.dataset.window === this.window))
    for (const b of this.el.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === (this._listed ? 'list' : this.mode)))
    this.el.querySelector('[data-all]').checked = this.all
  }

  _setAll(on) {
    this.all = Boolean(on)
    try { localStorage.setItem('botyard.flow.all', this.all ? '1' : '0') } catch { /* storage off */ }
    this._draw({ force: true })
  }

  /** Draw it, if the flow or the width changed since the last time. Measured, so the 16 ms budget can be checked. */
  _draw({ force = false } = {}) {
    if (!this.flow || !this.on) return
    const width = Math.round(this.main.clientWidth)
    if (!width) return
    const size = `${width}:${this.mode}`
    if (!force && size === this._size) return
    const t0 = performance.now()
    if (size !== this._size) this._heights = null
    this._size = size
    const flow = this.flow
    const faces = this.acts.faces?.() || {}
    // A window too narrow for the picture gets the List: a chart that does not fit is worse than the same facts in rows.
    let layout = width >= PICTURE_MIN ? layoutFlow(flow, { width, heights: this._heights }) : null
    const narrow = !layout || layout.cramped
    this._listed = narrow || this.mode === 'list'
    this.el.classList.toggle('cm-narrow', narrow)
    this.el.dataset.view = this._listed ? 'list' : 'picture'
    this.wait.hidden = true
    this.stage.hidden = this._listed
    this.list.hidden = !this._listed
    this.legend.hidden = this._listed
    this.side.hidden = false
    this._syncBar()
    this._lines = bundleEdges(flow.edges)
    const kept = this._focused()
    if (this._listed) {
      this._wires = []
      this._put(this.list, 'list', flowList(flow, { window: this.window, faces, open: this.openRows }))
    } else {
      this._paint(flow, layout, faces)
      // A name that wrapped once more than guessed: its card is measured, and the picture laid out again around it.
      const tall = new Map(this._heights || [])
      for (const el of this.stage.querySelectorAll('.cm-bot')) {
        const over = el.scrollHeight - el.clientHeight
        if (over > 1) tall.set(el.dataset.node, el.offsetHeight + over)
      }
      if (tall.size > (this._heights?.size || 0)) {
        this._heights = tall
        layout = layoutFlow(flow, { width, heights: tall })
        this._paint(flow, layout, faces)
      }
      // With nobody in the crew there is nothing to explain: the line under the owner says what to do.
      this._put(this.legend, 'legend', layout.empty ? '<p class="none">No bots in the crew yet. Add one on the Crew page.</p>' : legendHtml(flow, { all: this.all }))
    }
    this._put(this.side, 'side', lanesHtml(flow, { faces, quietOpen: this.quietOpen }))
    this._refocus(kept)
    this._setHot(this._hot)
    const bots = flow.nodes.filter((n) => n.kind === 'bot')
    const working = bots.filter((n) => n.status === 'working').length
    const failed = this._lines.filter((l) => l.lastFailed).length
    this._put(this.said, 'said', `<span>${bots.length ? `${working} of ${plural(bots.length, 'bot')} working` : 'No bots yet'}</span><span>${plural(flow.edges.reduce((s, e) => s + (e.kind === 'wait' ? 0 : e.count), 0), 'message')} in ${esc(WINDOW_WORDS[this.window])}</span>${failed ? `<span class="bad">${failed} failed or not met</span>` : ''}`)
    // Laid out, so the time counts the browser's work too, not only the string.
    void this.stage.offsetHeight
    this.drawMs.push(Math.round((performance.now() - t0) * 10) / 10)
    if (this.drawMs.length > 20) this.drawMs.shift()
    this.drawn = (this.drawn || 0) + 1
  }

  /** Put the picture in the stage: all of it when its shape changed, else only the parts that did. */
  _paint(flow, layout, faces) {
    const parts = flowParts(flow, layout, { faces, window: this.window })
    const shape = shapeOf(flow, `${layout.width}:${layout.height}`)
    this.stage.style.height = `${layout.height}px`
    this.stage.toggleAttribute('data-all', this.all)
    if (shape === this._shape && this._parts) {
      for (const p of parts) {
        if (this._parts.get(p.key) === p.html) continue
        const el = this.stage.querySelector(`[data-k="${CSS.escape(p.key)}"]`)
        if (el) el.outerHTML = p.html
      }
    } else {
      this.stage.innerHTML = parts.map((p) => p.html).join('')
    }
    this._shape = shape
    this._parts = new Map(parts.map((p) => [p.key, p.html]))
    this._wires = layout.wires
  }

  /** Write a part of the page only when it changed, so nothing is read out or redrawn for nothing. */
  _put(el, name, html) {
    this._kept = this._kept || {}
    if (this._kept[name] === html) return
    this._kept[name] = html
    el.innerHTML = html
  }

  /** What has the keyboard, as something that can be found again after a redraw. */
  _focused() {
    const el = document.activeElement
    if (!el || !this.main.contains(el) && !this.side.contains(el)) return null
    for (const name of ['edge', 'node', 'lane']) if (el.dataset[name]) return `[data-${name}="${CSS.escape(el.dataset[name])}"]`
    if (el.matches('summary') && el.parentElement.dataset.ways) return `[data-ways="${CSS.escape(el.parentElement.dataset.ways)}"] > summary`
    return null
  }

  _refocus(sel) {
    if (!sel || this.el.contains(document.activeElement) && document.activeElement !== document.body) return
    const again = [...this.el.querySelectorAll(sel)].find((el) => el.offsetParent)
    again?.focus({ preventScroll: true })
  }

  /**
   * Which bot the hand or the keyboard is on. A card is picked at once when nothing is; going from one card
   * to another takes a moment's rest on it, so the hand can cross other cards on its way to a count.
   */
  _aim(target, now = false) {
    if (this._listed || !this.pop.hidden) return
    const idOf = (from) => { const el = from?.closest?.('[data-node],[data-for]'); return el && this.stage.contains(el) ? (el.dataset.for || el.dataset.node) : null }
    // While the hand is on nothing, what the keyboard is on stays picked: a redraw under a resting mouse must not drop it.
    const id = idOf(target) || (now ? null : idOf(document.activeElement))
    clearTimeout(this._aiming)
    if (id === this._hot) return
    if (now || (id && !this._hot)) return this._setHot(id)
    this._aiming = setTimeout(() => this._setHot(id), id ? 140 : 320)
  }

  /** Light one bot's lines: the bot, everyone it talked to, the lines between them and their counts. The rest steps back. */
  _setHot(id) {
    const stage = this.stage
    if (id && !stage.querySelector(`.cm-node[data-node="${CSS.escape(id)}"]`)) id = null
    this._hot = id
    const wires = id ? (this._wires || []).filter((w) => w.a === id || w.b === id) : []
    const ends = new Set(wires.flatMap((w) => [w.a, w.b]).concat(id ? [id] : []))
    stage.toggleAttribute('data-hot', Boolean(id))
    for (const el of stage.querySelectorAll('.cm-node')) { el.classList.toggle('hot', ends.has(el.dataset.node)); el.classList.toggle('picked', el.dataset.node === id) }
    for (const el of stage.querySelectorAll('.cm-edge')) el.classList.toggle('hot', Boolean(id) && (el.dataset.a === id || el.dataset.b === id))
    for (const el of stage.querySelectorAll('.cm-badge')) el.classList.toggle('hot', el.dataset.for === id)
    // The project the picked bot is working in is lit too.
    for (const el of this.side.querySelectorAll('.cm-lane')) el.classList.toggle('hot', Boolean(id) && (el.dataset.bots || '').split(' ').includes(id))
  }

  _click(e) {
    const t = e.target
    const win = t.closest('[data-window]')?.dataset.window
    if (win && win !== this.window) {
      this.window = win
      try { localStorage.setItem('botyard.flow.window', win) } catch { /* storage off */ }
      this._syncBar()
      this._closePop()
      return void this.refresh()
    }
    const mode = t.closest('[data-mode]')?.dataset.mode
    if (mode && mode !== this.mode) {
      this.mode = mode
      try { localStorage.setItem('botyard.flow.mode', mode) } catch { /* storage off */ }
      this._closePop()
      this._setHot(null)
      return void this._draw({ force: true })
    }
    if (t.closest('[data-act="cm-close"]')) return this._closePop()
    const job = t.closest('[data-job]')?.dataset.job
    if (job) { this._closePop(); return this.acts.openJob(job) }
    const edge = t.closest('[data-edge]')?.dataset.edge
    if (edge) return this._openPop(edge, t.closest('[data-edge]'))
    // Anything else outside the box closes it; then the click does what it does.
    if (!t.closest('.cm-pop')) this._closePop({ refocus: false })
    const node = t.closest('[data-node]')?.dataset.node
    if (node === 'owner') return this.acts.openNeeds()
    if (node && !node.startsWith('script:')) return this.acts.openBot(node)
    if (node) return this._openPop((this._lines || []).find((x) => x.from === node)?.id, t.closest('[data-node]'))
    const lane = t.closest('[data-lane]')?.dataset.lane
    if (lane) return this.acts.openProject(lane)
    // A click on the picture's own ground lets go of the picked bot: on a touch screen nothing else does.
    if (t === this.stage || (this.stage.contains(t) && !t.closest('.cm-badge'))) {
      if (this.stage.contains(document.activeElement)) document.activeElement.blur()
      this._setHot(null)
    }
  }

  _openPop(edgeId, near) {
    // The List names a line by its kind too ("brief:a>b"); its box is the whole line between the two.
    const edge = (this._lines || []).find((x) => x.id === edgeId || x.id === String(edgeId || '').replace(/^[a-z]+:/, ''))
    if (!edge) return
    this.pop.innerHTML = edgeDetail(edge, this.flow.nodes, this.window)
    this.pop.hidden = false
    // Under what opened it, or over it when there is no room under; never off the page's edge.
    const host = this.page.getBoundingClientRect()
    const view = this.el.getBoundingClientRect()
    const r = near.getBoundingClientRect()
    const w = Math.min(380, host.width)
    this.pop.style.width = `${w}px`
    this.pop.style.left = `${Math.max(0, Math.min(host.width - w, r.left - host.left + r.width / 2 - w / 2))}px`
    const h = this.pop.offsetHeight
    const below = r.bottom + 8 + h <= view.bottom - 8 || r.top - 8 - h < view.top
    this.pop.style.top = `${Math.max(0, below ? r.bottom - host.top + 8 : r.top - host.top - h - 8)}px`
    this._popFrom = near
    this.pop.querySelector('[data-act="cm-close"]').focus({ preventScroll: true })
  }

  /** Close the box. The keyboard goes back to what opened it, unless a click has already taken it elsewhere. */
  _closePop({ refocus = true } = {}) {
    if (this.pop.hidden) return
    this.pop.hidden = true
    if (refocus && this._popFrom?.isConnected && this._popFrom.offsetParent) this._popFrom.focus({ preventScroll: true })
    this._popFrom = null
  }
}
