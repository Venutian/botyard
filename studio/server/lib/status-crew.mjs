/**
 * The Status page's crew sections (docs/status.md): what the crew is doing now, does everything work, the
 * bots, what happened that you did not start, the week (with its scoreboard, lib/scoreboard.mjs) and the timers. Read from Botyard's own store
 * (read-only), its health checklist and the timetable's state file, and given as blocks in the phone's
 * view format (src/ownView.ts), so the PC and the phone app draw the same sections.
 *
 * A page of the owner's own may add sections of its own: its page.json says `"status": true` and its
 * server file answers `GET /status` with `{ blocks }` in the same format (lib/own-pages.mjs). Such a page
 * has no screen of its own; its old address opens the Status page.
 *
 * `{ kind: 'projects' }` marks where the project rows (lib/status.mjs) go: the PC draws its own list there,
 * the phone gets them as bars.
 * Anything missing reads as empty, so a fresh yard gets a calm page, not an error. Nothing here writes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { places } from './home.mjs'
import { KEPT_CODES_SQL, storeFile } from '../engine/names.mjs'
import { scoreboard, scoreboardBlock } from './scoreboard.mjs'
import { evalBlocks, evalBoard, resultsIn } from '../engine/eval-board.mjs'
import { waitShown } from '../engine/overlap.mjs'
import { claimRows, holderWords } from '../engine/claims.mjs'

const MIN = 60e3
const HOUR = 3600e3
const DAY = 24 * HOUR
const MAX_OWN_BLOCKS = 40
const OWN_MS = 8_000

/** Words for the screen: no home path, e-mail address or long run of digits gets through. */
export function plain(value, max = 160) {
  let t = typeof value === 'string' ? value : value == null ? '' : String(value)
  t = t.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\s+/g, ' ')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, 'an address')
    .replace(/(?:~|\/(?:home|Users|root))(?:\/[^\s"'`,;)]*)?/g, 'a folder')
    .replace(/\d{6,}/g, '…')
    .trim()
  return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : t
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null }
/** "35 min", "6 h", "2 d 4 h". */
export function waited(from, to) {
  const m = Math.max(0, Math.round((to - from) / MIN))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`
}
/** "just now", "35 min ago". */
export const ago = (from, to) => (to - from < MIN ? 'just now' : `${waited(from, to)} ago`)
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/** The store, read-only: a query that answers rows, or none when the store cannot be opened. */
export async function openStore(file) {
  try {
    if (!fs.existsSync(file)) return { q: () => [], close() {} }
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    return { q: (sql, ...args) => { try { return db.prepare(sql).all(...args) } catch { return [] } }, close: () => { try { db.close() } catch { /* already shut */ } } }
  } catch { return { q: () => [], close() {} } }
}

/** What started a line of the record, from who is written on it (the engine's record.mjs says the same). */
export function startedBy(row = {}) {
  const id = String(row.actor_id || '')
  if (row.actor_type === 'agent') return 'bot'
  if (id.startsWith('helper:')) return 'helper'
  if (id.startsWith('script:')) return 'script'
  if (row.actor_type === 'system' || id === 'engine' || id.startsWith('engine:')) return 'engine'
  return id === 'local-board' || id === 'owner' || id === '' ? 'owner' : 'script'
}
const ACTIONS = {
  'issue.created': 'opened a job', 'issue.interaction_created': 'asked on a card', 'issue.interaction_applied_by_default': 'answered a card with its default',
  'issue.interaction_answered_by_rule': 'answered a card by your standing rule', 'issue.interaction_withdrawn': 'took a card back', 'run.started': 'started a run', 'claim.held': 'kept new work off a piece somebody holds', 'claim.taken': 'took a piece', 'claim.released': 'let go of a piece',
  'heartbeat.failed': 'a run failed', 'heartbeat.timed_out': 'a run hit its time limit', 'agent.paused': 'paused a bot', 'agent.resumed': 'resumed a bot',
  'blocked.swept': 'swept the blocked jobs', 'trip.land_refused': 'a landing was refused', 'trip.waived': 'a check was waived', mend: 'mended by itself',
  'helper.first_failure': 'a timer failed', 'helper.switched_off': 'a timer was switched off',
  'breaker.stopped': 'stopped a job whose runs changed nothing',
}
const STARTER = { bot: 'A bot', script: 'A script', helper: 'A timer', engine: 'Botyard' }

/**
 * What happened that the owner did not start: counts by what started it, and the lines worth reading (the routine
 * ones, a job changed or a run ending well, are counted and left out of the list).
 * @param rows activity rows, newest first: { action, actor_type, actor_id, created_at, who, ref, title }
 */
export function unwatched(rows, now) {
  const count = { bot: 0, script: 0, helper: 0, engine: 0 }
  const lines = []
  for (const r of rows) {
    const by = startedBy(r)
    if (by === 'owner') continue
    count[by] += 1
    if (!ACTIONS[r.action] || lines.length >= 8) continue
    const who = by === 'bot' ? r.who || 'A bot' : by === 'script' || by === 'helper' ? String(r.actor_id).replace(/^(script|helper):/, '') : STARTER[by]
    lines.push({ title: plain(`${who}: ${ACTIONS[r.action]}`, 80), detail: plain(r.ref ? `${r.ref} ${r.title || ''}` : '', 160), right: ms(r.created_at) ? ago(ms(r.created_at), now) : '' })
  }
  return { count, lines, total: count.bot + count.script + count.helper + count.engine }
}

/** The health checklist as blocks: what needs a fix first, then what nobody has checked, then a line for the rest. */
export function healthBlocks(got, now) {
  const rows = Array.isArray(got?.rows) ? got.rows : []
  if (!rows.length) return [{ kind: 'text', text: 'The health checks did not answer. Open Setup and press Check again.', tone: 'warn' }]
  const fix = rows.filter((r) => r.state === 'needs_setup')
  const open = rows.filter((r) => r.state === 'not_checked')
  const ok = rows.length - fix.length - open.length
  const out = [{ kind: 'tiles', items: [
    { label: 'Works', value: String(ok), tone: ok ? 'good' : '' },
    { label: 'Needs a fix', value: String(fix.length), tone: fix.length ? 'bad' : 'good' },
    { label: 'Not checked', value: String(open.length), tone: open.length ? 'warn' : '' },
  ] }]
  const row = (r, tone) => ({ title: plain(r.title, 80), detail: plain(r.detail || '', 160), note: plain(r.fix || '', 160), right: r.checkedAt ? ago(Number(r.checkedAt), now) : '', tone })
  if (fix.length || open.length) out.push({ kind: 'rows', wide: true, items: [...fix.map((r) => row(r, 'bad')), ...open.map((r) => row(r, 'warn'))].slice(0, 12) })
  else out.push({ kind: 'text', text: 'Everything on the checklist was checked and works.', tone: 'good' })
  return out
}

/** Timers the timetable switched off after their failures, from its state file. */
export function switchedOff(state) {
  const latest = new Map()
  for (const n of Array.isArray(state?.notices) ? state.notices : []) if (n?.timer) latest.set(n.timer, n)
  return [...latest.values()].filter((n) => n.kind === 'switched-off' && Number(state?.last?.[n.timer]?.failing) > 0)
}

/** The timers as blocks: the ones switched off first, then how the last runs went, folded. None in the file: nothing. */
export function timerBlocks(state, now) {
  const table = state?.last && typeof state.last === 'object' ? state.last : {}
  const names = Object.keys(table)
  if (!names.length) return []
  const out = [{ kind: 'heading', text: 'Timers' }]
  const off = switchedOff(state)
  if (off.length) out.push({ kind: 'alerts', title: 'Switched off after failing', items: off.slice(0, 6).map((n) => ({ title: plain(n.timer, 80), text: plain(n.text || '', 560), tone: 'warn' })) })
  const failing = names.filter((n) => table[n]?.lastOk === false)
  out.push({ kind: 'fold', title: failing.length ? `${failing.length} of ${names.length} failed their last run` : `All ${names.length} finished their last run`, blocks: [failing.length
    ? { kind: 'rows', items: failing.map((n) => ({ title: plain(n, 40), detail: plain(table[n].lastError || 'no error given', 160), right: table[n].lastStart ? ago(Number(table[n].lastStart), now) : '', tone: 'bad' })) }
    : { kind: 'text', text: 'Every timer finished its last run without an error.', tone: 'good' }] })
  return out
}

/** The seven days ending today, as YYYY-MM-DD. */
const weekDays = (t) => [...Array(7)].map((_, i) => new Date(t - (6 - i) * DAY).toISOString().slice(0, 10))
const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
const chart = (days, title, map, note) => ({ kind: 'chart', title, note, items: days.map((d, i) => ({ label: dayLabel(d), value: map[d] || 0, shown: String(map[d] || 0), on: i === days.length - 1 })) })

/**
 * Jobs the overlap rule holds (engine/overlap.mjs): each waits for a job under way that changes the same file, and
 * starts by itself when that one is in main. Nothing when none waits.
 */
export function overlapBlocks(q, now) {
  const held = q(`select identifier ref, title, json_extract(raw, '$.overlapWait') wait, json_extract(raw, '$.executionWorkspaceId') space, status from jobs
    where status in ('todo', 'backlog', 'in_progress') and hidden_at is null and json_extract(raw, '$.overlapWait.since') is not null`)
    .map((r) => { try { return { ...r, wait: waitShown({ overlapWait: JSON.parse(r.wait), executionWorkspaceId: r.space, status: r.status }, now) } } catch { return { ...r, wait: null } } })
    .filter((r) => r.wait).sort((a, b) => b.wait.minutes - a.wait.minutes)
  if (!held.length) return []
  return [{ kind: 'rows', title: 'Waiting for another job', wide: true, items: held.slice(0, 12).map((r) => ({
    title: plain(`${r.ref} ${r.title}`, 110), detail: plain(`Waits for ${r.wait.on}: both change ${r.wait.path}`, 160), right: `${r.wait.minutes} min` })) }]
}

/** Who holds which piece of a project (engine/claims.mjs): new work on a held piece goes to its holder. Nothing when none is held. */
export function claimBlocks(q, now) {
  const held = claimRows(q, now)
  if (!held.length) return []
  return [{ kind: 'rows', title: 'Who holds what', wide: true, items: held.slice(0, 14).map((c) => ({
    title: plain(c.piece || `Changes in ${c.areas.slice(0, 2).join(', ')}`, 90), detail: plain(`${c.project ? `${c.project}: ` : ''}${holderWords(c)}${c.notes?.length ? `, ${plural(c.notes.length, 'ask')} handed to it` : ''}`, 160), right: `since ${ago(ms(c.createdAt), now)}` })) }]
}

/**
 * The crew sections, in page order. `q` is a store query (openStore), `health` the checklist's answer,
 * `timers` the timetable's state file, `own` the blocks the owner's own pages add.
 */
export function crewBlocks({ q, health, timers, own = [], evals = [], now }) {
  const t = now
  const blocks = []
  const live = q(`select r.started_at, r.created_at, a.name, j.identifier ref, j.title from runs r join agents a on a.id = r.agent_id
    left join jobs j on j.id = r.job_id where r.status in ('queued','running') order by coalesce(r.started_at, r.created_at)`)
  const byStatus = Object.fromEntries(q("select status, count(*) n from jobs where hidden_at is null and status in ('todo','backlog','blocked','in_progress','in_review') group by status").map((r) => [r.status, r.n]))
  const cards = q("select count(*) n from cards c join jobs j on j.id = c.job_id where c.status = 'pending' and j.status not in ('done','cancelled')")[0]?.n || 0
  const lastDone = ms(q("select max(finished_at) t from runs where status = 'succeeded'")[0]?.t)
  const fix = (Array.isArray(health?.rows) ? health.rows : []).filter((r) => r.state === 'needs_setup')

  // 1. The state in one line, and the numbers now.
  const names = live.map((r) => String(r.name || '').split(' ')[0]).filter((n, i, a) => n && a.indexOf(n) === i)
  const state = fix.length ? { value: `${plural(fix.length, 'thing')} need${fix.length === 1 ? 's' : ''} a fix`, tone: 'bad', note: plain(fix[0].title, 80) }
    : live.length ? { value: `Working: ${plural(live.length, 'run')}`, tone: 'good', note: plain(names.join(', '), 80) }
      : { value: 'Standing still', tone: 'warn', note: lastDone ? `Nothing runs. The last run ended ${ago(lastDone, t)}.` : 'Nothing is running.' }
  blocks.push({ kind: 'hero', label: 'Botyard now', ...state })
  blocks.push({ kind: 'tiles', items: [
    { label: 'Running now', value: String(live.length), tone: live.length ? 'good' : 'warn' },
    { label: 'Waiting to start', value: String((byStatus.todo || 0) + (byStatus.backlog || 0)) },
    { label: 'Blocked', value: String(byStatus.blocked || 0), tone: byStatus.blocked ? 'warn' : '' },
    { label: 'Waiting for you', value: String(cards), tone: cards ? 'warn' : 'good', note: cards ? 'cards in Needs you' : '' },
    { label: 'Last finished run', value: lastDone ? ago(lastDone, t) : 'none', tone: lastDone && t - lastDone > 3 * HOUR ? 'warn' : '' },
  ] })

  // 2. The projects (lib/status.mjs), then what the owner's own pages add.
  blocks.push({ kind: 'projects' })
  blocks.push(...own)

  // 3. Does everything work: real checks, three states, never green for what nobody tried.
  blocks.push({ kind: 'heading', text: 'Does everything work' })
  blocks.push(...healthBlocks(health, t))

  // 4. What runs now, and each bot: its last run, its day.
  blocks.push({ kind: 'heading', text: 'The crew' })
  if (live.length) blocks.push({ kind: 'rows', title: 'Running now', wide: true, items: live.slice(0, 12).map((r) => ({ title: plain(r.name, 40), detail: plain(`${r.ref || ''} ${r.title || ''}`, 110), right: waited(ms(r.started_at || r.created_at) || t, t) })) })
  else blocks.push({ kind: 'text', text: 'Nothing is running.', quiet: true })
  blocks.push(...overlapBlocks(q, t))
  try { blocks.push(...claimBlocks(q, t)) } catch { /* a store from before claims has no such table until the service has started once */ }
  const since = new Date(t - DAY).toISOString()
  const bots = q(`select a.id, a.name, a.status,
      (select max(coalesce(r.finished_at, r.started_at)) from runs r where r.agent_id = a.id) last,
      (select count(*) from runs r where r.agent_id = a.id and r.created_at >= ? and r.status = 'succeeded') ok,
      (select count(*) from runs r where r.agent_id = a.id and r.created_at >= ? and r.status in ('failed','timed_out') and coalesce(r.error_code, '') not in (${KEPT_CODES_SQL})) bad,
      (select count(*) from jobs j where j.assignee_agent_id = a.id and j.status = 'todo' and j.hidden_at is null and j.title not like 'Chat with%') todo
    from agents a where a.status <> 'terminated' order by a.name`, since, since)
  const busy = new Set(live.map((r) => r.name))
  const shown = bots.filter((b) => b.last || b.todo)
  if (shown.length) {
    blocks.push({ kind: 'table', title: 'Runs kept and failed in 24 hours, jobs waiting', columns: ['Now', 'Last run', 'Kept', 'Failed', 'Waiting'], rows: shown.map((b) => ({
      label: plain(b.name, 30),
      cells: [busy.has(b.name) ? 'working' : b.status === 'paused' ? 'paused' : 'idle', b.last ? ago(ms(b.last), t) : 'never', String(b.ok), String(b.bad), String(b.todo)],
      tones: [busy.has(b.name) ? 'good' : b.status === 'paused' ? 'warn' : '', b.last && t - ms(b.last) > DAY ? 'warn' : '', '', b.bad > b.ok && b.bad > 2 ? 'bad' : '', b.todo && !busy.has(b.name) ? 'warn' : ''],
    })) })
  }

  // Bot evals (engine/evals.mjs): each bot's pass rate on replayed past jobs, and any "worse than before".
  blocks.push(...evals)

  // 5. While nobody was watching: everything of the last day that you did not start yourself.
  const acts = q(`select a.action, a.actor_type, a.actor_id, a.created_at, g.name who, j.identifier ref, j.title
    from activity a left join agents g on g.id = a.actor_id left join jobs j on j.id = a.entity_id and a.entity_type = 'issue'
    where a.created_at >= ? order by a.created_at desc limit 4000`, since)
  const seen = unwatched(acts, t)
  const rules = q('select raw from card_rules where removed_at is null order by created_at desc').map((r) => { try { return JSON.parse(r.raw) } catch { return null } }).filter(Boolean)
  blocks.push({ kind: 'heading', text: 'While nobody was watching, 24 hours' })
  blocks.push({ kind: 'tiles', items: [
    { label: 'Started by bots', value: String(seen.count.bot) },
    { label: 'Started by scripts', value: String(seen.count.script + seen.count.helper) },
    { label: 'Started by Botyard', value: String(seen.count.engine) },
    { label: 'Your standing rules', value: String(rules.length), note: rules.length ? plain(`used ${rules.reduce((n, r) => n + (Number(r.uses) || 0), 0)} times`, 80) : 'none yet' },
  ] })
  if (seen.lines.length) blocks.push({ kind: 'rows', wide: true, items: seen.lines })
  else blocks.push({ kind: 'text', text: 'Nothing but routine work in the last day.', quiet: true })
  if (rules.length) blocks.push({ kind: 'fold', title: `Cards your rules answer for you: ${rules.length}`, blocks: [{ kind: 'rows', items: rules.slice(0, 12).map((r) => ({ title: plain(r.kind, 40), detail: plain(`Answer: ${r.answer?.type === 'option' ? r.answer.label : r.answer?.type || ''}`, 160), right: plain(`used ${Number(r.uses) || 0}`, 24) })) }] })

  // 6. The week as charts.
  const days = weekDays(t)
  const weekSince = `${days[0]}T00:00:00`
  const perDay = (rows) => Object.fromEntries(rows.map((r) => [r.d, r.n]))
  const ok = perDay(q("select substr(created_at, 1, 10) d, count(*) n from runs where created_at >= ? and status = 'succeeded' group by d", weekSince))
  const bad = perDay(q(`select substr(created_at, 1, 10) d, count(*) n from runs where created_at >= ? and status in ('failed','timed_out') and coalesce(error_code, '') not in (${KEPT_CODES_SQL}) group by d`, weekSince))
  const done = perDay(q("select substr(completed_at, 1, 10) d, count(*) n from jobs where completed_at >= ? and status = 'done' group by d", weekSince))
  blocks.push({ kind: 'heading', text: 'The last seven days' })
  blocks.push(scoreboardBlock(scoreboard(q, t)))
  if (Object.keys(ok).length || Object.keys(done).length) {
    const failedWeek = days.reduce((s, d) => s + (bad[d] || 0), 0)
    blocks.push(chart(days, 'Runs that finished well, a day', ok, `${failedWeek} failed or cut off in the week`))
    blocks.push(chart(days, 'Jobs finished, a day', done, ''))
  }

  // 7. The timers.
  blocks.push(...timerBlocks(timers, t))
  return blocks
}

/** A block list an own page sent, kept to the format's plain shape: an object with a kind, at most so many. */
export function ownBlocks(got) {
  const list = Array.isArray(got?.blocks) ? got.blocks : Array.isArray(got) ? got : []
  return list.filter((b) => b && typeof b === 'object' && typeof b.kind === 'string' && b.kind !== 'projects').slice(0, MAX_OWN_BLOCKS)
}

/** The blocks every own page with `"status": true` adds, in the pages' order. A page that fails or is slow adds a line saying so. */
export async function ownStatusBlocks({ env = process.env, timeoutMs = OWN_MS } = {}) {
  const { ownPages, ownHandler } = await import('./own-pages.mjs')
  const pages = ownPages(env).pages.filter((p) => p.status && p.server)
  const out = []
  for (const page of pages) {
    let timer
    try {
      const handle = await ownHandler(page)
      const got = await Promise.race([
        handle({ method: 'GET', path: '/status', query: {}, body: {}, home: places(env).home, folder: page.folder }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it did not answer in time')), timeoutMs); timer.unref?.() }),
      ])
      out.push(...ownBlocks(got?.body ?? got))
    } catch (err) {
      out.push({ kind: 'text', text: plain(`The page "${page.title}" added nothing: ${err?.message || err}`, 200), tone: 'warn' })
    } finally { clearTimeout(timer) }
  }
  return out
}

/** The whole crew part of the Status page, read now. A test hands in its own store, health, timers and own blocks. */
export async function crewStatus({
  env = process.env,
  now = Date.now(),
  db = storeFile(places(env).data),
  health = async () => (await import('./health.mjs')).health().rows(),
  timers = () => readJson(path.join(places(env).home, 'timetable-state.json')),
  own = () => (env.BOTYARD_DEMO === '1' ? [] : ownStatusBlocks({ env })),
  // The crew folder beside the store read here, so a test's store brings its own (or none).
  evals = () => evalStatus(path.join(path.dirname(db), 'crew', 'evals'), now),
} = {}) {
  const store = await openStore(db)
  try {
    const [got, extra] = await Promise.all([health().catch(() => null), Promise.resolve().then(own).catch(() => [])])
    return crewBlocks({ q: store.q, health: got, timers: timers(), own: extra, evals: (() => { try { return evals() } catch { return [] } })(), now })
  } finally { store.close() }
}

/** The evals section: the board from results.jsonl, or a line saying how many cases wait (none: no section). */
export function evalStatus(folder, now = Date.now()) {
  let cases = 0
  try { cases = fs.readdirSync(path.join(folder, 'cases')).length } catch { return [] }
  return evalBlocks(evalBoard(resultsIn(folder)), { now, cases })
}

const WAITS = { crew: 'the crew', owner: 'you', ruling: 'a ruling', nobody: 'nobody' }
const MAX_PHONE_BLOCKS = 60

const PHASE_WORD = { moving: 'Moving', idle: 'Nothing open', blocked: 'Blocked', stalled: 'Stalled', parked: 'Parked', finished: 'Finished' }
const QUIET_PHASE = new Set(['parked', 'finished'])
const CARE_WORD = { build: 'Build', keep: 'Keep', watch: 'Watch', frozen: 'Frozen' }
const STATE_WORD = { shelved: 'On the shelf', parked: 'Parked', finished: 'Finished' }
/** Quiet from the server's standing (lib/standing.mjs), or for a row without it, parked and finished. */
const quietRow = (r) => (typeof r.quiet === 'boolean' ? r.quiet : QUIET_PHASE.has(r.phase))
/** What the watch script last found, in a few words; '' when the project is not at watch. */
export function watchWords(r, now = Date.now()) {
  const w = r.watch
  if (r.care !== 'watch' || !w) return ''
  if (w.none) return 'no check set'
  if (w.ok === null) return 'not checked yet'
  const when = w.at ? `, ${ago(w.at, now)}` : ''
  return w.ok ? `checks pass${when}` : `check red: ${w.red.join(', ')}${when}`
}
const shipWords = (ship) => (!ship ? 'No ship date' : ship.overdue ? `${-ship.daysLeft} days late (${ship.shipBy})` : `Ships ${ship.shipBy}, ${ship.daysLeft} days left`)
const jobRows = (list) => (list || []).slice(0, 6).map((j) => ({ title: plain(`${j.ref} ${j.title}`, 110), right: plain(j.bot || '', 30) }))

/**
 * The project rows (lib/status.mjs) as the phone's blocks: the same as the PC's cards. One bar each (the goal's
 * percent when a reader measures it), then a fold per project with where it is heading, its pace and its jobs.
 */
export function projectBlocks(view, { now = Date.now() } = {}) {
  const rows = Array.isArray(view?.rows) ? view.rows : []
  const out = [{ kind: 'heading', text: 'Projects' }]
  // A first answer that has not read the projects yet (`reading`) says so; it does not say there are none.
  if (!rows.length) return [...out, { kind: 'text', text: view?.reading ? 'Reading every project…' : 'No project yet.', quiet: true }]
  const mix = view?.mix
  if (mix?.total) {
    const pct = (n) => Math.round((n / mix.total) * 100)
    out.push({ kind: 'text', tone: mix.over ? 'bad' : undefined, text: plain(`Last ${mix.days} days: ${pct(mix.work)}% project work (${mix.work}), `
      + `${pct(mix.upkeep)}% crew upkeep (${mix.upkeep}${mix.limit < 1 ? `, limit ${Math.round(mix.limit * 100)}%` : ''})${mix.hunt ? `, ${pct(mix.hunt)}% money hunting (${mix.hunt})` : ''}`, 200) })
  }
  // A watch project whose check fails comes first; the quiet ones fold away at the bottom.
  const live = [...rows.filter((r) => !quietRow(r) && r.red), ...rows.filter((r) => !quietRow(r) && !r.red)]
  const rest = rows.filter(quietRow)
  const red = live.filter((r) => r.red)
  if (red.length) out.push({ kind: 'text', tone: 'bad', text: plain(`Watch check red: ${red.map((r) => `${r.name} (${(r.watch?.red || []).join(', ')})`).join(', ')}`, 300) })
  const bad = live.filter((r) => !r.red && (['idle', 'blocked', 'stalled'].includes(r.phase) || r.ship?.overdue))
  if (bad.length) out.push({ kind: 'text', tone: 'bad', text: plain(`Needs the crew: ${bad.map((r) => `${r.name} (${(PHASE_WORD[r.phase] || '').toLowerCase()}${r.ship?.overdue ? ', late' : ''})`).join(', ')}`, 300) })
  out.push({ kind: 'bars', items: live.slice(0, 40).map((r) => ({
    label: plain(r.name, 60),
    value: r.percent ?? 0, mark: 100,
    shown: r.percent === null ? (PHASE_WORD[r.phase] || 'not measured') : `${r.percent}%`,
    note: plain(r.red ? `Watch: ${watchWords(r, now)}` : r.pace?.word && r.ship ? `${shipWords(r.ship)}, ${r.pace.word}` : r.pace?.text || shipWords(r.ship), 80),
    tone: r.red || ['idle', 'blocked', 'stalled'].includes(r.phase) || r.ship?.overdue ? 'bad' : r.percent === null ? 'warn' : r.percent >= 100 ? 'good' : '',
  })) })
  for (const r of live.slice(0, 20)) {
    const j = r.jobs
    out.push({ kind: 'fold', title: plain(`${r.name}: ${r.red ? 'watch check red' : PHASE_WORD[r.phase] || 'where it is'}`, 80), blocks: [
      ...(r.care ? [{ kind: 'text', quiet: true, text: plain(`Care: ${CARE_WORD[r.care] || r.care}${r.care === 'watch' ? `, ${watchWords(r, now)}` : ''}`, 160), tone: r.red ? 'bad' : undefined }] : []),
      { kind: 'text', text: plain(r.goal ? `Heading to: ${r.goal}` : 'No goal set', 300) },
      { kind: 'text', text: plain(`${shipWords(r.ship)}. ${r.percent === null ? `Goal not measured: ${r.why || 'no reader'}` : `${r.percent}% of the goal${r.percentHow ? ` (${r.percentHow})` : ''}`}`, 240), quiet: true },
      ...(r.pace ? [{ kind: 'text', text: plain(r.pace.text, 200), tone: r.pace.tone || undefined }] : []),
      ...(j?.plan ? [{ kind: 'text', text: plain(`Plan ${j.plan.ref}: ${j.plan.done} of ${j.plan.jobs} jobs done`, 120) }] : []),
      ...(r.openNow ? [{ kind: 'text', text: plain(`In the way: ${r.openNow}`, 300), tone: 'warn' }] : []),
      ...(j ? [{ kind: 'text', quiet: true, text: `${j.working} working, ${j.waiting} waiting, ${j.review} to review, ${j.blocked} blocked, ${j.doneWeek} finished this week` }] : []),
      ...(j?.now?.length ? [{ kind: 'rows', title: 'Working now', items: jobRows(j.now) }] : []),
      ...(j?.stuck?.length ? [{ kind: 'rows', title: 'Blocked', items: jobRows(j.stuck).map((x) => ({ ...x, tone: 'bad' })) }] : []),
      ...(j?.next?.length ? [{ kind: 'rows', title: 'Next', items: jobRows(j.next) }] : []),
      ...(j?.lately?.length ? [{ kind: 'rows', title: 'Finished lately', items: jobRows(j.lately) }] : []),
      ...(r.headline ? [{ kind: 'text', text: plain(r.headline, 200) }] : []),
      ...(r.left.length ? [{ kind: 'rows', title: 'Left', items: r.left.slice(0, 12).map((l) => ({ title: plain(l.what, 80), right: plain(String(l.number ?? ''), 24) })) }] : []),
      ...(r.done.length ? [{ kind: 'list', title: 'Done', items: r.done.slice(0, 12).map((d) => plain(d, 160)) }] : []),
      ...(r.nextStep ? [{ kind: 'text', text: plain(`Next: ${r.nextStep}${r.waits ? `, waits for ${WAITS[r.waits] || r.waits}` : ''}`, 200) }] : []),
      ...(r.doneWhen ? [{ kind: 'text', quiet: true, text: plain(`Done when: ${r.doneWhen}`, 600) }] : []),
    ] })
  }
  if (rest.length) {
    out.push({ kind: 'fold', title: `Quiet: ${rest.length}`, blocks: [{ kind: 'rows', items: rest.map((r) => {
      const level = r.care && r.care !== 'build' ? CARE_WORD[r.care] : STATE_WORD[r.state] || PHASE_WORD[r.phase] || ''
      const check = watchWords(r, now)
      return { title: plain(r.name, 60), detail: plain(check ? `${check[0].toUpperCase()}${check.slice(1)}${r.goal ? `. ${r.goal}` : ''}` : r.goal || '', 120), right: plain(level, 24), tone: r.watch?.none ? 'warn' : undefined }
    }) }] })
  }
  return out
}

/** The whole Status page for the phone app: the crew's blocks with the projects where they mark them. */
export function statusPhone(view, blocks, { now = Date.now() } = {}) {
  const out = []
  for (const b of Array.isArray(blocks) ? blocks : []) out.push(...(b?.kind === 'projects' ? projectBlocks(view, { now }) : [b]))
  return {
    title: 'Status',
    note: plain(view?.reading ? (view.checkedAt ? `Projects read ${ago(view.checkedAt, now)}, reading again` : 'Reading every project…') : view?.checkedAt ? `Projects read ${ago(view.checkedAt, now)}` : '', 60),
    blocks: out.slice(0, MAX_PHONE_BLOCKS),
    // The quick first answer (`?quick=1`): the app draws it and asks again for the fresh rows.
    ...(view?.reading ? { reading: true } : {}),
  }
}
