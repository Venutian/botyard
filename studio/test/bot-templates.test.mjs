/**
 * The bot gallery (crew/templates, docs/templates.md): the check refuses each bad shape of a template,
 * every shipped template passes it, a template adds a working bot to an empty studio through the real
 * engine, and the bot speaks first: its chat opens with its first message, and no run is spent on it.
 * The bot's first chat run, on a stand-in tool, is shown what it asked beside the owner's answer.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkGallery } from '../../tools/template-check.mjs'
import { checkLine } from '../../tools/release-check.mjs'
import { LIMITS, checkTemplate, gallery, galleryTemplate, renderTemplate } from '../server/lib/bot-templates.mjs'
import { addBot, firstRun, newBotChoices } from '../server/lib/shape.mjs'
import { chatThread, sendChat } from '../server/lib/engine.mjs'
import { startEngine } from '../server/engine/main.mjs'
import { openStore } from '../server/engine/store.mjs'
import { putAgent } from '../server/engine/bots.mjs'
import { addComment } from '../server/engine/write.mjs'
import { tick } from '../server/engine/runner.mjs'
import { phoneHandler } from '../server/phone.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SHIPPED = path.resolve(here, '..', '..', 'crew', 'templates')
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A template that passes, written into a gallery of its own (with the one skill it names). */
function goodTemplate(gallery = path.join(tmp('gallery'), 'templates'), slug = 'test-sorter') {
  const dir = path.join(gallery, slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(path.dirname(gallery), 'skills', 'botyard'), { recursive: true })
  fs.writeFileSync(path.join(path.dirname(gallery), 'skills', 'botyard', 'SKILL.md'), '---\nname: botyard\n---\n')
  const bot = { name: 'Test Sorter', title: 'Sorts the tests', does: 'Sorts a project\'s tests by how long each one takes, and says which to split.', role: 'checker', ai: 'free', model: 'auto', effort: 'high', minutes: 30, mayNot: ['push', 'commit'], atOnce: 1, skills: ['botyard'], look: { colour: '#2f7cf6', hat: 'cap' } }
  const card = { name: 'Test Sorter', does: 'Sorts your tests by how long each takes, and says which to split.', hello: 'Hello, I\'m {{name}}. I time every test in a project and tell you which few take most of the time, and how to split them. Which project should I time first?', worksWith: ['A test suite that runs from one command'], tags: ['tests'] }
  const md = 'You are {{name}}, {{title}} at {{studio}}.\n\nYou time tests. Your run is stopped after {{minutes}} minutes.\n'
  fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify(bot, null, 2))
  fs.writeFileSync(path.join(dir, 'card.json'), JSON.stringify(card, null, 2))
  fs.writeFileSync(path.join(dir, 'bot.md'), md)
  return { dir, gallery, bot, card, md }
}

/** Write one file of a good template over, and say what the check says of it. */
function problemsWith(change) {
  const t = goodTemplate()
  change(t)
  fs.writeFileSync(path.join(t.dir, 'bot.json'), JSON.stringify(t.bot, null, 2))
  fs.writeFileSync(path.join(t.dir, 'card.json'), JSON.stringify(t.card, null, 2))
  fs.writeFileSync(path.join(t.dir, 'bot.md'), t.md)
  return checkTemplate(t.dir, { lineCheck: checkLine }).join('\n')
}

// ── the check ───────────────────────────────────────────────────────────────────────

test('every template that ships with Botyard passes the check, four to six of them, each with its own name', () => {
  const results = checkGallery({ dir: SHIPPED })
  const faults = results.flatMap((r) => r.problems.map((p) => `${r.slug}: ${p}`))
  assert.deepEqual(faults, [])
  assert.ok(results.length >= 4 && results.length <= 6, `${results.length} templates`)
  const listed = gallery({ galleryDir: SHIPPED })
  assert.equal(listed.length, results.length, 'the gallery lists every template that passes')
  for (const t of listed) {
    assert.match(t.hello, new RegExp(`^Hello, I'm ${t.name}\\.`), `${t.slug} introduces itself by name`)
    assert.ok(t.hello.endsWith('?'), `${t.slug} ends its first message with its question`)
  }
})

test('a good template passes, and the check refuses each bad shape in plain words', () => {
  assert.deepEqual(checkTemplate(goodTemplate().dir, { lineCheck: checkLine }), [])
  const refused = [
    // Malformed.
    [(t) => { fs.rmSync(path.join(t.dir, 'card.json')); delete t.card.name; t.card = null }, /card.json/],
    [(t) => { t.bot.name = '' }, /"name" is 2 to 40/],
    [(t) => { t.card.name = 'Another Name' }, /same as the bot's name/],
    [(t) => { t.card.hello = 'Hi. What do you want? Which project?' }, /"hello"/],
    [(t) => { t.card.hello = 'Hello, I sort tests by time and tell you which ones to split up into smaller pieces.' }, /ends with the one question/],
    [(t) => { t.card.worksWith = [] }, /worksWith/],
    [(t) => { t.md = 'I am a bot.\n' }, /starts "You are \{\{name\}\}"/],
    [(t) => { t.md += '\n{{shared: job}}\n' }, /the mark \{\{shared: job\}\} is not one a template may use/],
    [(t) => { t.md += '\nRun it — then stop.\n' }, /em-dash/],
    [(t) => { fs.writeFileSync(path.join(t.dir, 'notes.txt'), 'extra') }, /notes.txt is not part of a template/],
    [(t) => { t.bot.skills = ['no-such-skill'] }, /does not ship with Botyard/],
    // A secret, a real path, one person's set-up.
    [(t) => { t.md += `\nUse the key ghp_${'a1B2c3D4e5'.repeat(4)} for GitHub.\n` }, /GitHub token/],
    [(t) => { t.md += '\nWork in /home/user/projects/shop.\n' }, /a path on one computer/],
    [(t) => { t.md += '\nThe notes are in ~/notes/today.md.\n' }, /a path on one computer/],
    [(t) => { t.md += `\nAsk ${['n', 'e', 'G', 'n'].reverse().join('')} first.\n` }, /belongs to one person's set-up/],
    // More than a bot may have.
    [(t) => { t.bot.mayNot = ['commit'] }, /"mayNot" lists "push"/],
    [(t) => { t.bot.role = 'lead' }, /does not lead the crew/],
    [(t) => { t.bot.variables = { TOKEN: 'x' } }, /"variables" is not a template setting/],
    [(t) => { t.bot.folder = '/srv/work' }, /"folder" is not a template setting/],
    [(t) => { t.bot.reportsTo = 'lead' }, /"reportsTo" is not a template setting/],
    [(t) => { t.bot.minutes = LIMITS.minutes + 1 }, /"minutes"/],
    [(t) => { t.bot.atOnce = LIMITS.atOnce + 1 }, /"atOnce"/],
    [(t) => { t.bot.skills = 'all' }, /"all" is not allowed/],
  ]
  for (const [change, why] of refused) assert.match(problemsWith(change), why, String(change))
})

test('the gallery lists a template only when it passes, and a gallery check counts two templates of one name', () => {
  const t = goodTemplate()
  const twin = goodTemplate(t.gallery, 'test-sorter-two')
  assert.equal(gallery({ galleryDir: t.gallery }).length, 2)
  const names = checkGallery({ dir: t.gallery })
  assert.match(names.find((r) => r.slug === 'test-sorter-two').problems.join('\n'), /already the name of the template test-sorter/)
  fs.writeFileSync(path.join(twin.dir, 'bot.md'), 'no name here\n')
  assert.deepEqual(gallery({ galleryDir: t.gallery }).map((g) => g.slug), ['test-sorter'], 'a broken template is not offered')
  assert.equal(galleryTemplate('test-sorter-two', { galleryDir: t.gallery }), null)
  assert.equal(galleryTemplate('../test-sorter', { galleryDir: t.gallery }), null, 'only a slug in the gallery is read')
})

// ── a template adds a working bot that speaks first ────────────────────────────────

/** An empty studio on the real engine, in a temp folder, and the page's calls pointed at it. */
async function emptyStudio() {
  const dir = tmp('templates-home')
  const engine = await startEngine({ dataDir: path.join(dir, 'data'), runs: false, log: () => {} })
  const fetcher = async (url, init = {}) => {
    const u = new URL(url)
    const out = await engine.handle({ method: init.method || 'GET', url: u.pathname + u.search, body: init.body ? JSON.parse(init.body) : undefined, headers: {} })
    return new Response(JSON.stringify(out.body ?? null), { status: out.status })
  }
  return { dir, engine, options: { fetcher, galleryDir: SHIPPED, retired: [] } }
}

test('each shipped template adds a working bot to an empty studio, and its chat opens with its first message and no run', async () => {
  const s = await emptyStudio()
  const offer = await newBotChoices(s.options)
  assert.deepEqual(offer.gallery.map((g) => g.id).sort(), fs.readdirSync(SHIPPED).map((slug) => `gallery/${slug}`).sort())
  for (const g of offer.gallery) {
    const t = galleryTemplate(g.slug, { galleryDir: SHIPPED })
    const made = await addBot({ from: g.id }, s.options)
    assert.equal(made.name, t.bot.name)
    assert.equal(made.chat, true, 'the page is told to open its chat')
    const agent = s.engine.store.object('SELECT raw FROM agents WHERE id = ?', made.id)
    assert.equal(agent.adapterType, 'opencode_local')
    assert.equal(agent.adapterConfig.model, 'auto')
    assert.equal(agent.adapterConfig.timeoutSec, t.bot.minutes * 60)
    assert.deepEqual(agent.adapterConfig.mayNot, t.bot.mayNot.includes('edit') ? ['push', 'edit'] : t.bot.mayNot.includes('commit') ? ['push', 'commit'] : ['push'])
    assert.deepEqual(agent.adapterConfig.skills, t.bot.skills)
    assert.equal(agent.metadata.look.colour, t.bot.look.colour, 'it is drawn as its template says')
    // Its instructions, written out whole with its name in them and no mark left over.
    const rules = fs.readFileSync(agent.adapterConfig.instructionsFilePath, 'utf8')
    assert.ok(rules.startsWith(`You are ${t.bot.name}, ${t.bot.title} at `), rules.slice(0, 80))
    assert.doesNotMatch(rules, /\{\{/)
    assert.match(rules, new RegExp(`stopped after ${t.bot.minutes} minutes`))
    // It speaks first: its chat holds its first message, from it, and nothing ran or waits to run.
    const chat = await chatThread(made.id, s.options)
    assert.equal(chat.messages.length, 1)
    assert.equal(chat.messages[0].from, t.bot.name)
    assert.equal(chat.messages[0].mine, false)
    assert.equal(chat.messages[0].text, t.card.hello.replace('{{name}}', t.bot.name))
    assert.equal(chat.working, false)
  }
  // A first message is not the first-run proof that a bot's AI answers on this computer.
  const first = await firstRun({ file: path.join(s.dir, 'first-run.json'), devices: path.join(s.dir, 'devices.json'), ...s.options })
  assert.notEqual(first.steps.find((x) => x.id === 'chat').state, 'done')
  assert.equal(s.engine.store.rows('SELECT id FROM runs').length, 0, 'no run was spent on a first message')
  assert.equal(s.engine.store.rows('SELECT id FROM wakes').length, 0, 'and none waits to start')
  // A second one of the same template gets a name of its own, and speaks first too.
  const again = await addBot({ from: 'gallery/docs-keeper' }, s.options)
  assert.equal(again.name, 'Docs Keeper 2')
  assert.match((await chatThread(again.id, s.options)).messages[0].text, /^Hello, I'm Docs Keeper 2\./)
  await assert.rejects(addBot({ from: 'gallery/no-such-bot' }, s.options), /template is not in this copy/)
  // The owner's answer wakes it, on its chat.
  await sendChat(made0(s), 'The Lighthouse project, please.', '0b0e7c7e-1111-4222-8333-444455556666', s.options)
  assert.equal(s.engine.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 1)
  await s.engine.close?.()
})
const made0 = (s) => s.engine.store.objects('SELECT raw FROM agents').find((a) => a.name === 'Release Notes').id

test('a first message is for a new bot only, and is words', async () => {
  const s = await emptyStudio()
  const co = s.engine.store.object('SELECT raw FROM company LIMIT 1').id
  const call = (method, url, body) => s.engine.handle({ method, url, body, headers: {} })
  assert.equal((await call('POST', `/api/companies/${co}/agents`, { name: 'Pat', greeting: '  ' })).status, 400)
  assert.equal((await call('POST', `/api/companies/${co}/agents`, { name: 'Pat', greeting: 'x'.repeat(2001) })).status, 400)
  const pat = (await call('POST', `/api/companies/${co}/agents`, { name: 'Pat' })).body
  assert.equal((await call('PATCH', `/api/agents/${pat.id}`, { greeting: 'Hello again?' })).status, 400, 'a bot that exists does not speak first again')
  assert.equal(s.engine.store.rows('SELECT id FROM jobs').length, 0, 'a bot made without one has no chat until the owner opens it')
})

test("the bot's first chat run is shown what it asked and the owner's answer, and its answer lands in the chat", async () => {
  const dir = tmp('templates-run')
  const tool = path.join(dir, 'tool.sh')
  // A stand-in for the bot's tool: notes the prompt, and answers as Claude Code does at the end of a run.
  fs.writeFileSync(tool, `#!/bin/sh
cat > "${path.join(dir, 'prompt.txt')}"
echo '{"type":"system","subtype":"init","session_id":"0b0e7c7e-1111-4222-8333-444455556666","model":"test-model"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"I made the job: release notes for Lighthouse, in CHANGELOG.md.","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":1,"output_tokens":1},"total_cost_usd":0}'
`)
  fs.chmodSync(tool, 0o755)
  fs.mkdirSync(path.join(dir, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'data', 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false } }))
  const store = openStore(':memory:')
  store.put('company', { id: 'co-1', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 10 })
  const t = galleryTemplate('release-notes', { galleryDir: SHIPPED })
  const hello = t.card.hello.replace('{{name}}', t.bot.name)
  const dataDir = path.join(dir, 'data')
  const bot = putAgent(store, 'co-1', null, {
    name: t.bot.name, adapterType: 'claude_local', adapterConfig: { command: tool, model: 'test-model', timeoutSec: 30, graceSec: 1 },
    instructions: renderTemplate(t, { studio: 'Lighthouse Works' }), greeting: hello,
  }, { dataDir })
  const chat = store.objects('SELECT raw FROM jobs').find((j) => j.conversationAgentId === bot.id)
  assert.ok(chat, 'the chat was opened with the bot')
  assert.equal(store.rows('SELECT id FROM wakes').length, 0, 'the first message woke nobody')
  addComment(store, chat.id, { body: 'Lighthouse, into CHANGELOG.md.' }, { actor: { user: 'local-board' } })
  const opts = () => ({ dataDir, apiUrl: 'http://127.0.0.1:3210', now: Date.now() })
  const end = Date.now() + 8000
  for (;;) {
    await tick(store, opts())
    const run = store.objects('SELECT raw FROM runs')[0]
    if (run && !['queued', 'running'].includes(run.status)) break
    if (Date.now() > end) throw new Error('the run did not end in time')
    await sleep(80)
  }
  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8')
  assert.match(prompt, /You, in your first message, before the owner had said anything/)
  assert.ok(prompt.includes(hello), 'the bot is shown what it asked')
  assert.ok(prompt.indexOf(hello) < prompt.indexOf('Lighthouse, into CHANGELOG.md.'), 'before the answer')
  const said = store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', chat.id).map((c) => [c.authorAgentId ? 'bot' : 'owner', c.body])
  assert.deepEqual(said, [['bot', hello], ['owner', 'Lighthouse, into CHANGELOG.md.'], ['bot', 'I made the job: release notes for Lighthouse, in CHANGELOG.md.']])
})

test('the phone gets the same gallery and adds a bot from it in one tap; the bot has spoken first in its chat', async () => {
  const s = await emptyStudio()
  const folder = tmp('templates-door')
  const handler = phoneHandler({
    token: 'a'.repeat(40), engine: { fetcher: s.options.fetcher }, sessions: async () => [], devices: path.join(folder, 'devices.json'), guard: folder,
    away: path.join(folder, 'away.json'), edge: path.join(folder, 'edge.json'), crew: folder, plans: async () => null, timers: async () => [], research: folder,
    firstRunFile: path.join(folder, 'first-run.json'), shape: { retired: [], galleryDir: SHIPPED },
    connectors: { crew: [], options: { folder: path.join(folder, 'keys'), out: path.join(folder, 'out'), engines: () => [] } },
  })
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await handler.warmed
  const ask = async (where, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${where}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${'a'.repeat(40)}` }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, body: await res.json() }
  }
  try {
    const offer = await ask('/v1/bots/new')
    assert.equal(offer.status, 200)
    const briefer = offer.body.gallery.find((g) => g.slug === 'morning-briefer')
    assert.equal(briefer.aiName, 'Free models')
    assert.match(briefer.hello, /^Hello, I'm Morning Briefer\./)
    assert.ok(briefer.worksWith.length && briefer.look.colour, 'the card has what the phone draws')
    const made = await ask('/v1/bots', { from: briefer.id })
    assert.equal(made.status, 201)
    assert.equal(made.body.chat, true)
    const chat = await ask(`/v1/chats/${made.body.id}`)
    assert.equal(chat.status, 200)
    assert.deepEqual(chat.body.messages.map((m) => [m.from, m.mine, m.text]), [['Morning Briefer', false, briefer.hello]])
    assert.equal(s.engine.store.rows('SELECT id FROM runs').length, 0)
  } finally { server.close() }
})
