/**
 * The start order, the MCP part of Setup and the refusals as the page server hands them on and the page draws
 * them (server/lib/line.mjs, mcp-setup.mjs, lane.mjs; src/ui/start-line.js, mcp-section.js). The order itself is
 * the engine's and is tested there (engine-start-line.test.mjs): here a line is given, and what each reader makes
 * of it is held.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { buildManager } from '../server/lib/manager.mjs'
import { workView } from '../server/lib/work-list.mjs'
import { jobStart, lineBlocks, lineView, withLine, withYardBlocks } from '../server/lib/line.mjs'
import { connectTexts, extraEnv, mcpSetup, usedOf, WRITES } from '../server/lib/mcp-setup.mjs'
import { laneBlocks, laneLine, laneOf, laneView } from '../server/lib/lane.mjs'
import { TOOLS } from '../server/lib/mcp.mjs'
import { prioMark, priorityFact, startBlock } from '../src/ui/start-line.js'
import { mcpSection, usedLine } from '../src/ui/mcp-section.js'
import { jobScreen, workRow } from '../src/ui/studio-work.js'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [SHOP, BUILDER, CHECKER] = [id(901), id(801), id(802)]
let number = 0
const job = (title, status, more = {}) => {
  number += 1
  const at = more.at || ago(120)
  return { id: id(number), identifier: `LH-${number}`, issueNumber: number, title, status, projectId: SHOP, assigneeAgentId: BUILDER, priority: 'medium', createdAt: at, updatedAt: at, lastActivityAt: at, startedAt: at, ...more }
}
/** One entry of the engine's line, as engine/start-line.mjs sends it. */
const entry = (j, more = {}) => ({
  wakeId: `w-${j.identifier}`, jobId: j.id, ref: j.identifier, title: j.title, botId: BUILDER, bot: 'Builder', chat: false,
  priority: j.priority, lifted: 0, countsAs: j.priority, nextLiftInMs: 600_000, askedAt: ago(20), waitedMs: 20 * 60_000,
  state: 'bot', why: 'Builder runs one job at a time and is on LH-1.', place: 1, of: 1, ahead: [], moreAhead: 0, busy: [], waitsOn: [],
  head: 'Next for Builder', note: 'Next for Builder, who is on LH-1', rankNote: 'It has waited 20 min. In 10 min it counts one step higher.', ...more,
})

function yard() {
  number = 0
  const running = job('Checkout: one page instead of three', 'in_progress')
  const pay = job('Pay button does nothing on Safari', 'todo', { priority: 'critical', at: ago(5) })
  const footer = job('Footer: two columns', 'todo', { priority: 'low', at: ago(90) })
  const widget = job('Home screen widget', 'todo', { at: ago(30) })
  const idle = job('Colours: a night set', 'todo', { at: ago(10) })
  const done = job('Search by any word', 'done', { priority: 'high', at: ago(300) })
  const issues = [running, pay, footer, widget, idle, done]
  const agents = [
    { id: BUILDER, name: 'Builder', role: 'engineer', title: 'Builds', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} },
    { id: CHECKER, name: 'Checker', role: 'qa', title: 'Checks', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} },
  ]
  const busy = [{ jobId: running.id, ref: 'LH-1', title: running.title, since: ago(40) }]
  const line = {
    at: new Date(NOW).toISOString(), liftsEveryMs: 1_800_000, stopped: false, most: 0, running: 1, leaving: 0,
    counts: { next: 0, bot: 3, crew: 0, pace: 0, held: 0, after: 1 },
    waiting: [
      entry(pay, { place: 1, of: 3, busy }),
      entry(footer, { place: 2, of: 3, lifted: 3, countsAs: 'critical', nextLiftInMs: null, waitedMs: 90 * 60_000, busy, head: '2nd in line for Builder', note: '2nd in line for Builder, who is on LH-1', rankNote: 'It has waited 1 h 30 min, so it counts as critical.', ahead: [{ jobId: pay.id, ref: 'LH-2', title: pay.title, why: 'Critical priority' }] }),
      entry(widget, { place: 3, of: 3, busy, head: '3rd in line for Builder', note: '3rd in line for Builder, who is on LH-1', ahead: [{ jobId: pay.id, ref: 'LH-2', title: pay.title, why: 'Critical priority' }, { jobId: footer.id, ref: 'LH-3', title: footer.title, why: 'Low, counts as critical after waiting 1 h 30 min' }] }),
      // A second run asked for on the job that is running: not a job waiting to start.
      entry(running, { state: 'after', why: 'A run is going on this job; this one starts when it ends.', place: null, of: null, head: 'After this run', note: 'Another run follows when this one ends', rankNote: '' }),
    ],
  }
  const files = { merges: [], stopped: [], switches: [], pace: {}, thinker: {}, freeOut: {}, freeOk: {}, notInMain: {}, ownerNotes: [], rested: [] }
  const manager = buildManager({ agents, issues, projects: [{ id: SHOP, name: 'Harbour Shop' }], live: [{ agentId: BUILDER, issueId: running.id }], files, startLine: line, now: NOW })
  return { manager, line, jobs: { running, pay, footer, widget, idle, done } }
}
const byRef = (lines) => Object.fromEntries(lines.map((l) => [l.ref, l]))

test('a row of waiting work says its place in line in place of "Waiting for Builder to start", and every row has its priority', () => {
  const { manager } = yard()
  const l = byRef(manager.allLines)
  assert.deepEqual([l['LH-2'].note, l['LH-3'].note, l['LH-4'].note], ['Next for Builder, who is on LH-1', '2nd in line for Builder, who is on LH-1', '3rd in line for Builder, who is on LH-1'])
  assert.deepEqual([l['LH-2'].queue.place, l['LH-3'].queue.place, l['LH-3'].queue.countsAs, l['LH-4'].queue.state], [1, 2, 'critical', 'bot'])
  // Work that reads "Waiting for Builder to start" with no run asked for says so: nothing will start it as it stands.
  assert.deepEqual([l['LH-5'].queue.state, l['LH-5'].queue.head, l['LH-5'].note], ['none', 'Not in line', 'Not in line: no run is asked for'])
  // The running job's second wake does not make it a waiting job.
  assert.equal(l['LH-1'].queue, undefined)
  assert.match(l['LH-1'].note, /Builder is building it/)
  assert.deepEqual(['LH-1', 'LH-2', 'LH-3', 'LH-6'].map((ref) => l[ref].priority), ['medium', 'critical', 'low', 'high'])
  // The board's lines carry both, so the yard's board and the phone's home show them too.
  assert.equal(byRef(manager.lines)['LH-3'].queue.head, '2nd in line for Builder')
  assert.equal(byRef(manager.lines)['LH-2'].priority, 'critical')
})

test('the Next tab is in the order the runs start in, with work that has no run asked for after it', () => {
  const { manager } = yard()
  assert.deepEqual(workView(manager.allLines, { tab: 'next', now: NOW }).rows.map((r) => r.ref), ['LH-2', 'LH-3', 'LH-4', 'LH-5'])
  // The other tabs keep their own order: newest step first.
  assert.equal(workView(manager.allLines, { tab: 'running', now: NOW }).rows[0].ref, 'LH-1')
})

test('with no line from the engine every row is as it was, with its priority', () => {
  const lines = withLine([{ id: 'a', open: true, stage: 'queued', note: 'Waiting for Builder to start' }], { issues: [{ id: 'a', priority: 'high' }], line: null })
  assert.deepEqual(lines, [{ id: 'a', open: true, stage: 'queued', note: 'Waiting for Builder to start', priority: 'high' }])
  // A card that waits for the owner is never said to wait in line.
  const yours = withLine([{ id: 'a', open: true, stage: 'queued', pill: 'waits', note: 'Waiting for your answer' }], { issues: [], line: { waiting: [{ jobId: 'a', state: 'next', head: 'Starts now', note: 'Starts now' }] } })
  assert.equal(yours[0].queue, undefined)
  assert.equal(yours[0].note, 'Waiting for your answer')
})

test('a job\'s page gets its whole entry, the words for "no run asked for", or nothing when it runs or is closed', () => {
  const { line, jobs } = yard()
  const footer = jobStart(line, { id: jobs.footer.id, status: 'todo' })
  assert.deepEqual([footer.head, footer.place, footer.ahead.length, footer.liftsEveryMs], ['2nd in line for Builder', 2, 1, 1_800_000])
  const none = jobStart(line, { id: jobs.idle.id, status: 'todo' })
  assert.deepEqual([none.state, none.head, none.why], ['none', 'Not in line', 'No run is asked for on this job. A comment on it asks for one.'])
  assert.equal(jobStart(line, { id: jobs.done.id, status: 'done' }), null)
  assert.equal(jobStart(line, { id: id(77), status: 'in_progress', live: true }), null)
  assert.equal(jobStart(null, { id: jobs.footer.id, status: 'todo' }), null, 'an engine with no line: the page shows none')
})

test('the job page draws the place, what is ahead and why, and the priority as one control', () => {
  const { line, jobs } = yard()
  const page = { id: jobs.footer.id, ref: 'LH-3', priority: 'low', status: 'todo', start: jobStart(line, { id: jobs.footer.id, status: 'todo' }) }
  const html = startBlock(page)
  assert.match(html, /aria-label="Start order"/)
  assert.match(html, /2nd in line for Builder/)
  assert.match(html, /Builder runs one job at a time and is on LH-1\./)
  // What it waits behind: the job its bot is on, then what starts before it, each with why.
  assert.match(html, /<b>LH-1<\/b> Checkout: one page instead of three<\/button><small>Builder is on it now/)
  assert.match(html, /<b>LH-2<\/b> Pay button does nothing on Safari<\/button><small>Critical priority/)
  assert.match(html, /It has waited 1 h 30 min, so it counts as critical\. Every 30 min a job waits counts as one step higher\./)
  // One click sets a priority: four buttons, the one in force pressed, each naming the job.
  const buttons = [...html.matchAll(/aria-pressed="(true|false)" data-set-priority="(\w+)" data-job-id="([^"]+)"/g)].map((m) => [m[2], m[1], m[3]])
  assert.deepEqual(buttons, [['critical', 'false', page.id], ['high', 'false', page.id], ['medium', 'false', page.id], ['low', 'true', page.id]])
  // A job that runs has no place: its priority is a row of its details. A closed job has neither.
  assert.equal(startBlock({ id: 'x', status: 'in_progress', start: null }), '')
  assert.match(priorityFact({ id: 'x', ref: 'LH-9', status: 'in_progress', priority: 'high', start: null })[0][1], /aria-pressed="true" data-set-priority="high"/)
  assert.deepEqual(priorityFact({ id: 'x', status: 'done', priority: 'high', start: null }), [])
  assert.deepEqual(priorityFact(page), [], 'never two controls on one page')
  // What a bot wrote in a title is text, never markup.
  assert.ok(!startBlock({ ...page, start: { ...page.start, ahead: [{ jobId: 'j', ref: 'LH-8', title: '<img src=x>', why: '<b>' }] } }).includes('<img'))
})

test('the whole job page has the start order under the summary, and does not say the wait twice', () => {
  const { line, jobs, manager } = yard()
  const base = { id: jobs.footer.id, ref: 'LH-3', title: 'Footer: two columns', description: '', status: 'todo', priority: 'low', bot: 'Builder', project: 'Harbour Shop', files: [], products: [], documents: [], comments: [], runs: [], questions: [], summary: { text: '', waiting: '' } }
  const html = jobScreen({ ...base, start: jobStart(line, { id: jobs.footer.id, status: 'todo' }) }, { line: byRef(manager.lines)['LH-3'], steps: ['Build', 'Check', 'Final check', 'Merge', 'Push'], crew: [], projects: [] })
  assert.ok(html.indexOf('class="job-summary') < html.indexOf('class="start-line"') && html.indexOf('class="start-line"') < html.indexOf('class="acts"'))
  assert.ok(!html.includes('js-wait'), 'the summary leaves the wait to the start order')
  assert.equal(html.split('data-set-priority="low"').length - 1, 1)
  // Without a line the summary says why it waits, as before.
  const old = jobScreen({ ...base, start: null }, { line: { ...byRef(manager.lines)['LH-3'], note: 'Waiting for Builder to start' }, steps: ['Build', 'Check', 'Final check', 'Merge', 'Push'], crew: [], projects: [] })
  assert.match(old, /js-wait.*Waiting for Builder to start/s)
  // A job marked in progress with no run going or asked for: said once, by the start order, and never as "Working".
  const held = jobScreen({ ...base, status: 'in_progress', start: jobStart(line, { id: 'no-such-run', status: 'in_progress' }) }, { line: { ...byRef(manager.lines)['LH-3'], stage: 'queued', note: 'Not in line: no run is asked for' }, steps: ['Build', 'Check', 'Final check', 'Merge', 'Push'], crew: [], projects: [] })
  assert.ok(!held.includes('js-wait'))
  assert.match(held, /<span class="chip ">Not in line<\/span><span>No run is asked for on this job\. A comment on it asks for one\.<\/span>/)
  assert.match(held, /<span class="state ">In progress, no run going<\/span>/)
  assert.doesNotMatch(held, />Working</)
  // With a run going it is being worked on, and has no place in line.
  const going = jobScreen({ ...base, status: 'in_progress', start: jobStart(line, { id: 'x', status: 'in_progress', live: true }), run: { live: true, bot: 'Builder' } }, { line: byRef(manager.lines)['LH-3'], steps: ['Build'], crew: [], projects: [] })
  assert.match(going, /<span class="state [a-z]*">Working<\/span><small>Running now, Builder/)
})

test('a row marks a priority only when it is not medium, before the title, and only while the work is open', () => {
  assert.equal(prioMark('medium'), '')
  assert.equal(prioMark(undefined), '')
  assert.match(prioMark('critical'), /^<i class="prio critical" title="Critical priority: it starts before medium work">Critical<\/i> $/)
  assert.match(prioMark('low'), /starts after medium work/)
  const row = (more) => workRow({ id: 'a', ref: 'LH-2', title: 'Pay button', stage: 'queued', note: 'Next for Builder', steps: [], at: NOW, tab: 'next', open: true, ...more }, { now: NOW })
  assert.match(row({ priority: 'critical' }), /<span class="title"><i class="prio critical"[^>]*>Critical<\/i> Pay button<\/span>/)
  assert.ok(!row({ priority: 'medium' }).includes('class="prio'))
  assert.ok(!row({ priority: 'critical', open: false }).includes('class="prio'), 'finished work has no priority left to say')
})

test('Status gets the line as a heading and one box, first to start first, and nothing when no job waits', () => {
  const { line, jobs } = yard()
  const view = lineView(line)
  assert.equal(view.total, 3, 'a run that follows one that is going is counted beside, not as a job waiting')
  assert.equal(view.summary, '3 wait for room on their bot. Also asked for: 1 run that follows one that is going.')
  assert.deepEqual(view.rows.map((r) => [r.ref, r.head]), [['LH-2', 'Next for Builder'], ['LH-3', '2nd in line for Builder'], ['LH-4', '3rd in line for Builder']])
  const [heading, box] = lineBlocks(view)
  assert.deepEqual(heading, { kind: 'heading', text: 'In line to start: 3' })
  assert.deepEqual([box.kind, box.items.length], ['rows', 4])
  assert.deepEqual(box.items[0], { title: 'LH-2 Pay button does nothing on Safari', detail: 'Next for Builder', note: 'Builder runs one job at a time and is on LH-1.', right: 'Critical', tone: '' })
  assert.equal(box.items[1].right, 'Low')
  assert.equal(box.items[2].right, '', 'medium is not said')
  assert.deepEqual(box.items[3], { title: 'In the order they start', detail: '3 wait for room on their bot. Also asked for: 1 run that follows one that is going. Work, Up next has every one.' })
  // More than fit: the last row says how many more.
  assert.equal(lineBlocks(view, { most: 2 })[1].items[2].title, 'And 1 more, in the order they start')
  // A chat's reply is counted beside too, and with nothing but those there is no box.
  const chat = { ...line, counts: { after: 1 }, waiting: [{ ...line.waiting[3] }, { jobId: 'c', chat: true, state: 'next', head: 'Starts now' }] }
  assert.equal(lineView(chat).summary, 'No job waits to start. Also asked for: 1 chat reply, 1 run that follows one that is going.')
  assert.deepEqual(lineBlocks(lineView(chat)), [])
  assert.deepEqual(lineBlocks(lineView({ counts: {}, waiting: [] })), [])
  assert.deepEqual(lineBlocks(null), [])
  // The running job's page is not told it waits in line.
  assert.equal(jobStart(line, { id: jobs.running.id, status: 'in_progress', live: true }), null)
})

/** An engine that answers the few paths these readers ask. */
function engine({ line = null, refused = null, tally = null } = {}) {
  const asked = []
  const fetcher = async (url) => {
    const where = new URL(url).pathname.replace(/^\/api/, '')
    asked.push(where)
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (where === '/companies') return answer([{ id: 'co-1', status: 'active' }])
    if (where === '/companies/co-1/start-line') return line ? answer(line) : answer({ error: 'No such path' }, 404)
    if (where === '/companies/co-1/refusals') return refused ? answer(refused) : answer({ error: 'No such path' }, 404)
    if (where === '/script-calls') return tally ? answer(tally) : answer({ error: 'No such path' }, 404)
    return answer({ error: 'No such path' }, 404)
  }
  return { fetcher, asked }
}

test('Status adds the waiting runs after the numbers and the refusals after the checks; an engine that says neither adds nothing', async () => {
  const { line } = yard()
  const blocks = [{ kind: 'hero' }, { kind: 'tiles' }, { kind: 'projects' }, { kind: 'heading', text: 'Does everything work' }, { kind: 'text', text: 'ok' }, { kind: 'heading', text: 'Helpers' }, { kind: 'text', text: 'ok' }]
  const refused = { since: ago(7 * 1440), total: 3, bots: [{ botId: BUILDER, bot: 'Builder', times: 3, runs: 2, last: ago(60), what: [{ what: 'git push', times: 2 }, { what: 'gh pr create', times: 1 }] }] }
  const out = await withYardBlocks(blocks, engine({ line, refused }))
  assert.deepEqual(out.map((b) => b.title || b.text || b.kind), ['hero', 'tiles', 'In line to start: 3', 'rows', 'projects', 'Does everything work', 'ok', 'Refused outside their lane this week: 3', 'Helpers', 'ok'])
  assert.deepEqual(out[7].items[0], { title: 'Builder', detail: 'git push (2); gh pr create', note: 'Each was refused; nothing went out. In 2 runs.', right: '3 times', tone: 'warn' })
  assert.deepEqual(await withYardBlocks(blocks, engine()), blocks)
  assert.equal(blocks.length, 7, 'the blocks given are not changed')
  // The figure for what waits for the owner is the Needs you page's own count, whatever the store's cards say.
  const figures = [{ kind: 'tiles', items: [{ label: 'Blocked', value: '1' }, { label: 'Waiting for you', value: '2', tone: 'warn', note: 'cards in Needs you' }] }]
  assert.deepEqual((await withYardBlocks(figures, { ...engine(), needs: 5 }))[0].items, [{ label: 'Blocked', value: '1' }, { label: 'Waiting for you', value: '5', tone: 'warn', note: 'cards in Needs you' }])
  assert.deepEqual((await withYardBlocks(figures, { ...engine(), needs: 0 }))[0].items[1], { label: 'Waiting for you', value: '0', tone: 'good', note: '' })
  assert.deepEqual((await withYardBlocks(figures, { ...engine(), needs: null }))[0].items[1].value, '2', 'not known: the figure stands')
  // Work not started and work blocked are the Work list's own tabs, by its names and its counts.
  const tabs = [{ kind: 'tiles', items: [{ label: 'Waiting to start', value: '9' }, { label: 'Blocked', value: '7', tone: 'warn' }] }]
  assert.deepEqual((await withYardBlocks(tabs, { ...engine(), needs: null, work: { next: 4, backlog: 3, blocked: 11 } }))[0].items,
    [{ label: 'Up next', value: '4', note: 'and 3 in the backlog' }, { label: 'Blocked', value: '11', tone: 'warn' }])
  assert.deepEqual((await withYardBlocks(tabs, { ...engine(), needs: null, work: { next: 0, backlog: 0, blocked: 0 } }))[0].items,
    [{ label: 'Up next', value: '0', note: '' }, { label: 'Blocked', value: '0', tone: '' }])
  assert.deepEqual((await withYardBlocks(tabs, { ...engine(), needs: null, work: null }))[0].items, tabs[0].items, 'not known: the figures stand')
})

test('a bot\'s refusals are one sentence, and a bot refused nothing has none', async () => {
  const refused = { since: ago(7 * 1440), total: 4, bots: [
    { botId: BUILDER, bot: 'Builder', times: 3, runs: 2, last: ago(60), what: [{ what: 'git push', times: 2 }, { what: 'gh pr create', times: 1 }] },
    { botId: CHECKER, bot: 'Checker', times: 1, runs: 0, last: ago(600), what: [{ what: 'only the owner pauses a bot or starts it again', times: 1 }] },
  ] }
  const view = await laneView(engine({ refused }))
  assert.equal(laneOf(view, BUILDER).line, 'Tried something outside its lane 3 times this week: git push (2); gh pr create')
  assert.equal(laneOf(view, CHECKER).line, 'Tried something outside its lane once this week: only the owner pauses a bot or starts it again')
  assert.equal(laneOf(view, id(1)), null)
  assert.equal(laneLine({ times: 5, what: [{ what: 'a', times: 2 }, { what: 'b', times: 1 }, { what: 'c', times: 1 }, { what: 'd', times: 1 }] }, 30), 'Tried something outside its lane 5 times in 30 days: a (2); b; c and 1 more')
  assert.equal(await laneView(engine()), null, 'an engine that does not write refusals down')
  assert.deepEqual(laneBlocks({ days: 7, total: 0, bots: [] }), [])
})

test('Setup\'s MCP part: the text to paste has this copy\'s own path, and another yard\'s place only when it is not the usual one', () => {
  const script = '/home/user/botyard/studio/tools/mcp.mjs'
  const [claude, codex, other] = connectTexts(script)
  assert.equal(claude.text, `claude mcp add botyard -- node ${script}`)
  assert.equal(codex.text, `[mcp_servers.botyard]\ncommand = "node"\nargs = ["${script}"]`)
  assert.deepEqual(JSON.parse(other.text), { mcpServers: { botyard: { command: 'node', args: [script] } } })
  // Another data folder or engine address is told to the tool, in each tool's own way.
  const extra = { BOTYARD_HOME: '/data/yard two', BOTYARD_API_URL: 'http://127.0.0.1:3999' }
  const [c2, x2, o2] = connectTexts('/opt/my yard/studio/tools/mcp.mjs', extra)
  assert.equal(c2.text, `claude mcp add botyard --env 'BOTYARD_HOME=/data/yard two' --env BOTYARD_API_URL=http://127.0.0.1:3999 -- node '/opt/my yard/studio/tools/mcp.mjs'`)
  assert.match(x2.text, /\nenv = \{ BOTYARD_HOME = "\/data\/yard two", BOTYARD_API_URL = "http:\/\/127\.0\.0\.1:3999" \}$/)
  assert.deepEqual(JSON.parse(o2.text).mcpServers.botyard.env, extra)
  // The usual yard needs neither.
  assert.deepEqual(extraEnv({ HOME: '/home/user' }), {})
  assert.deepEqual(extraEnv({ HOME: '/home/user', BOTYARD_HOME: '/home/user/.botyard' }), {})
  assert.deepEqual(extraEnv({ HOME: '/home/user', BOTYARD_HOME: '/srv/yard', BOTYARD_ENGINE_PORT: '3999' }), { BOTYARD_HOME: path.resolve('/srv/yard'), BOTYARD_API_URL: 'http://127.0.0.1:3999' })
})

test('Setup\'s MCP part: whether it was used is read from the engine\'s tally of the script "mcp"', async () => {
  const today = new Date(NOW).toISOString().slice(0, 10)
  const old = new Date(NOW - 20 * 86_400_000).toISOString().slice(0, 10)
  const tally = { since: ago(40 * 1440), keptDays: 30, scripts: { mcp: { calls: 31, writes: 2, first: ago(40 * 1440), last: ago(5), days: { [today]: 9 }, uses: {
    yard_status: { n: 5, last: ago(5), days: { [today]: 2, [old]: 3 } },
    add_job: { n: 1, last: ago(300), days: { [today]: 1 } },
  } }, sweep: { calls: 900, writes: 0, last: ago(1), days: {}, uses: {} } } }
  const got = await mcpSetup({ ...engine({ tally }), env: { HOME: '/home/user' }, now: NOW })
  assert.deepEqual(got.used, { times: 6, week: 3, last: ago(5), calls: 31 })
  assert.deepEqual(got.tools.map((t) => t.name), TOOLS.map((t) => t.name), 'every tool the server offers, in its order')
  assert.equal(got.tools.length, 8)
  for (const t of got.tools) assert.ok(t.does && !/[.]$/.test(t.does) && t.does.length < 130, `${t.name} has a plain line`)
  assert.deepEqual(got.tools.filter((t) => t.writes).map((t) => t.name), [...WRITES])
  assert.deepEqual(got.tools.filter((t) => t.times).map((t) => [t.name, t.times]), [['yard_status', 5], ['add_job', 1]])
  assert.ok(path.isAbsolute(got.script) && got.script.endsWith(path.join('studio', 'tools', 'mcp.mjs')) && got.found, 'the real path of this copy')
  assert.ok(got.ways[0].text.includes(got.script))
  // Nothing called yet, and an engine that keeps no tally, are two different answers.
  assert.deepEqual((await mcpSetup({ ...engine({ tally: { scripts: {} } }), env: { HOME: '/home/user' }, now: NOW })).used, { times: 0, week: 0, last: '', calls: 0 })
  assert.equal((await mcpSetup({ ...engine(), env: { HOME: '/home/user' }, now: NOW })).used, null)
  // A server from before tools were named still called the engine: that much is said.
  assert.deepEqual(usedOf({ calls: 4, last: ago(9), uses: {} }, NOW), { times: 0, week: 0, last: ago(9), calls: 4, tools: {} })
})

test('Setup\'s MCP part draws what it is, the three texts each with a copy button, the eight tools and whether it was used', async () => {
  const d = await mcpSetup({ ...engine({ tally: { scripts: { mcp: { calls: 12, last: ago(120), uses: { get_job: { n: 3, last: ago(120), days: { [new Date(NOW).toISOString().slice(0, 10)]: 3 } } } } } } }), env: { HOME: '/home/user' }, now: NOW })
  const html = mcpSection(d, NOW)
  assert.match(html, /<h3>Use Botyard from another AI tool<\/h3>/)
  assert.match(html, /Botyard is an MCP server: an AI tool you use yourself/)
  assert.equal(html.split('data-copy-text').length - 1, 3)
  assert.equal(html.split(' data-copy ').length - 1, 3, 'a copy button for each text')
  assert.match(html, /<code data-copy-text>claude mcp add botyard -- node [^<]+studio\/tools\/mcp\.mjs<\/code>/)
  assert.equal(html.split('<li class="part">').length - 1, 8)
  assert.match(html, /The eight tools it offers/)
  assert.match(html, /<span class="chip go">Used<\/span><span>A tool has called it 3 times\. Last 2 h ago\.<\/span>/)
  assert.match(html, /<code>get_job<\/code>.*?3 times, last 2 h ago/s)
  assert.match(html, /It cannot answer a card, change a bot or a setting, merge or push/)
  // Only the first text shows; the tabs show the others.
  assert.deepEqual([...html.matchAll(/data-panel="(\w+)" (hidden)?/g)].map((m) => [m[1], Boolean(m[2])]), [['claude', false], ['codex', true], ['other', true]])
  assert.deepEqual(usedLine({ times: 0, week: 0, last: '', calls: 0 }).chip, ['', 'Not used yet'])
  assert.deepEqual(usedLine(null).chip, ['', 'Not counted'])
  assert.match(usedLine({ times: 14, week: 6, last: ago(120), calls: 80 }, NOW).text, /^A tool has called it 14 times, 6 times in the last 7 days\. Last 2 h ago\.$/)
  assert.equal(mcpSection(null), '', 'an older server that has no such part: Setup is as it was')
})
