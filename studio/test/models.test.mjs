/**
 * The Models answer is read from the crew's files, and every one of them may be missing, empty or
 * stale. These tests pin what the phone sees in each case, and that the answer stays small.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelLabel, parseFreeList, readModels, startFreeCheck } from '../server/lib/models.mjs'
import { createTimetable } from '../server/lib/timetable.mjs'

const NOW = 1_794_290_000
const HOUR = 3600

// The list as setup-bots.py writes it: tuples, comments between them, one trailing comment.
const SETUP_BOTS = `import json
FREE = [('opencode/deepseek-v4.1-flash-free', 'deepseek', 'strong'),
        ('opencode/glm-5.3-flash-free', 'glm', 'strong'),
        # NVIDIA's free tier on the owner's key: 40 requests a minute.
        ('nvidia/nvidia/nemotron-3-ultra-550b-a55b', 'nemotron', 'strong'),
        ('openrouter/cohere/north-mini-code:free', 'cohere', 'strong'),
        # Small or unknown models: they passed our test, but long agent work needs more than that.
        ('opencode/flint-40b-free', 'flint', 'light'),
        ('opencode/beam-free', 'beam', 'light')]
# Groq is left out: its free tokens-per-minute is smaller than one OpenCode request.
BUILDER, CHECKER = 'Builder', 'Checker'
`

const AGENTS = [
  { id: 'lead', name: 'Lead', status: 'idle', model: 'claude-sonnet-5-5', adapter: 'claude_local' },
  { id: 'freelancer', name: 'Freelancer The Builder', status: 'running', model: 'opencode/deepseek-v4.1-flash-free', adapter: 'opencode_local' },
  { id: 'critic', name: 'Critic', status: 'paused', model: 'gpt-6.1-sol', adapter: 'codex_local' },
]

function crew(files = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-crew-'))
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(folder, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return folder
}

const read = (folder, extra = {}) => readModels({ folder, carried: path.join(folder, 'no-carried-list.py'), agents: async () => AGENTS, now: NOW, ...extra })

test('the FREE list is parsed from the file as written, comments and all', () => {
  const rows = parseFreeList(SETUP_BOTS)
  assert.deepEqual(rows.map((r) => [r.model, r.family, r.tier]), [
    ['opencode/deepseek-v4.1-flash-free', 'deepseek', 'strong'],
    ['opencode/glm-5.3-flash-free', 'glm', 'strong'],
    ['nvidia/nvidia/nemotron-3-ultra-550b-a55b', 'nemotron', 'strong'],
    ['openrouter/cohere/north-mini-code:free', 'cohere', 'strong'],
    ['opencode/flint-40b-free', 'flint', 'light'],
    ['opencode/beam-free', 'beam', 'light'],
  ])
})

test('a FREE list of another shape is refused, not misread', () => {
  assert.throws(() => parseFreeList('FRED = 1\n'), /no FREE list/)
  assert.throws(() => parseFreeList("FREE = [('a/b-free', 'b', 'strong', 'extra')]\n"), /not \(model, family, tier\)/)
  assert.throws(() => parseFreeList("FREE = [('a/b-free', 'b', 'medium')]\n"), /not \(model, family, tier\)/)
  assert.throws(() => parseFreeList("FREE = [{'model': 'a/b-free'}]\n"), /not a list of/)
  assert.throws(() => parseFreeList('FREE = [\n'), /never closes/)
  assert.throws(() => parseFreeList("FREE = [('a/b-free', 'b', 'strong'), MORE]\n"), /not a list of/)
})

test('model ids become plain names the owner can read', () => {
  assert.equal(modelLabel('opencode/deepseek-v4.1-flash-free'), 'DeepSeek V4.1 Flash, free')
  assert.equal(modelLabel('openrouter/cohere/north-mini-code:free'), 'North Mini Code, free via OpenRouter')
  assert.equal(modelLabel('nvidia/nvidia/nemotron-3-ultra-550b-a55b'), 'Nemotron 3 Ultra 550B A55B via NVIDIA')
  assert.equal(modelLabel('claude-sonnet-5-5'), 'Sonnet 5.5')
  assert.equal(modelLabel('gpt-6.1-sol'), 'GPT 6.1 Sol')
  assert.equal(modelLabel('gemini-3.8-flash-high'), 'Gemini 3.8 Flash High')
  assert.equal(modelLabel(''), 'Unknown model')
})

test('a model set aside stays aside only until its time, then counts by its last good check', async () => {
  const folder = crew({
    'setup-bots.py': SETUP_BOTS,
    'free-out.json': {
      'opencode/deepseek-v4.1-flash-free': { until: NOW - 60, error: 'did not answer' },
      'opencode/glm-5.3-flash-free': { until: NOW + HOUR, error: 'did not answer: its free limit, or the offer ended' },
    },
    'free-ok.json': { 'opencode/deepseek-v4.1-flash-free': NOW - 600, 'opencode/glm-5.3-flash-free': NOW - 7200 },
  })
  const { free, health } = await read(folder)
  const deepseek = free.find((m) => m.family === 'deepseek')
  const glm = free.find((m) => m.family === 'glm')
  assert.equal(deepseek.state, 'available')
  assert.equal(deepseek.checkedAt, NOW - 600)
  assert.equal(deepseek.until, undefined)
  assert.equal(free.find((m) => m.state === 'not_checked').checkedAt, undefined)
  // Its words name no limit, so by the shared rules an older yard's set-aside reads as busy, back at its time.
  assert.equal(glm.state, 'busy')
  assert.equal(glm.retryAt, NOW + HOUR)
  assert.equal(glm.why, 'did not answer: its free limit, or the offer ended')
  // Answering first, then busy, then never checked.
  assert.deepEqual(free.map((m) => m.state), ['available', 'busy', 'not_checked', 'not_checked', 'not_checked', 'not_checked'])
  assert.equal(health.tone, 'good')
  assert.match(health.text, /^All good: 1 of 6 free models answer \(1 busy, 4 not checked yet\)\.$/)
})

test('a crew folder with no free list of its own reads the one Botyard carries', async () => {
  const folder = crew()
  const answer = await readModels({ folder, agents: async () => AGENTS, now: NOW })
  assert.equal(answer.freeListError, null)
  assert.ok(answer.free.length > 0)
})

test('with every file missing the answer still stands, and says the free list is not there', async () => {
  const answer = await read(crew())
  assert.equal(answer.freeListError, 'The free model list is not on this machine')
  assert.deepEqual(answer.free, [])
  assert.deepEqual(answer.switches, [])
  assert.deepEqual(answer.scout, [])
  assert.deepEqual(answer.subscriptions.thinking, { on: 'codex', since: null, back: null, onClaude: [] })
  assert.deepEqual(answer.subscriptions.antigravityUsedUp, [])
  assert.equal(answer.subscriptions.claude, null)
  assert.equal(answer.health.text, 'All good.')
  // Working bots first, then ready, then resting.
  assert.deepEqual(answer.bots.map((b) => [b.name, b.label, b.where, b.free]), [
    ['Freelancer The Builder', 'DeepSeek V4.1 Flash, free', 'free', true],
    ['Lead', 'Sonnet 5.5', 'Claude', false],
    ['Critic', 'GPT 6.1 Sol', 'Codex', false],
  ])
  assert.equal(answer.limits.length, 4)
})

test('a list of another shape is reported, and broken state files count as empty', async () => {
  const folder = crew({ 'setup-bots.py': "FREE = [('a/b-free', 'b', 'strong', 'extra')]\n", 'free-ok.json': '{not json', 'free-out.json': '[]', 'fallback.log': '\n\n' })
  const answer = await read(folder)
  assert.match(answer.freeListError, /not \(model, family, tier\)/)
  assert.deepEqual(answer.free, [])
  assert.deepEqual(answer.switches, [])
})

test('the scout\'s finds join the list once, and a model that keeps failing checks drops to light', async () => {
  const folder = crew({
    'setup-bots.py': SETUP_BOTS,
    'free-found.json': [['opencode/minimax-m3.1-flash-free', 'minimax', 'strong'], ['opencode/glm-5.3-flash-free', 'glm', 'strong'], ['bad'], 'junk'],
    'free-scores.json': { 'opencode/deepseek-v4.1-flash-free': { pass: 1, fail: 2 }, 'opencode/glm-5.3-flash-free': { pass: 1, fail: 1 } },
  })
  const { free } = await read(folder)
  assert.equal(free.length, 7)
  const minimax = free.find((m) => m.family === 'minimax')
  assert.equal(minimax.found, true)
  assert.equal(minimax.tier, 'strong')
  const deepseek = free.find((m) => m.family === 'deepseek')
  assert.deepEqual([deepseek.tier, deepseek.demoted, deepseek.pass, deepseek.fail], ['light', true, 1, 2])
  const glm = free.find((m) => m.family === 'glm')
  assert.deepEqual([glm.tier, glm.demoted], ['strong', undefined])
})

test('switches read newest first with their time, and show model names instead of ids', async () => {
  const lines = Array.from({ length: 20 }, (_, i) => `2026-11-${String(1 + Math.floor(i / 10)).padStart(2, '0')} 0${i % 10}:15 line ${i}`)
  const folder = crew({
    'setup-bots.py': SETUP_BOTS,
    'fallback.log': `${lines.join('\n')}\n2026-11-10 01:21 Freelancer moved from opencode/deepseek-v4.1-flash-free to opencode/glm-5.3-flash-free\n`,
    'free-scout.log': 'no time on this line\n',
  })
  const { switches, scout } = await read(folder)
  assert.equal(switches.length, 15)
  assert.equal(switches[0].text, 'Freelancer moved from DeepSeek V4.1 Flash, free to GLM 5.3 Flash, free')
  assert.equal(switches[0].at, Math.floor(new Date(2026, 10, 10, 1, 21).getTime() / 1000))
  assert.equal(switches[1].text, 'line 19')
  assert.deepEqual(scout, [{ at: null, text: 'no time on this line' }])
})

test('the subscriptions say where the thinking bots are and what is used up', async () => {
  const folder = crew({
    'setup-bots.py': SETUP_BOTS,
    'thinker.json': { on: 'gemini', back: NOW + 3 * HOUR, moved: NOW - HOUR, claude: ['Lead', 7] },
    'agy-used-up.json': { 'gemini-3.8-flash-high': NOW + HOUR, 'claude-opus-4-6-thinking': NOW - 1 },
    'free-ok.json': { 'opencode/deepseek-v4.1-flash-free': NOW - 10 },
  })
  const plans = { claude: { week: 0.93, resets: NOW + 86_400 }, codex: { week: 1, fiveHours: 0, resets: NOW + 3 * HOUR, fiveHoursResets: null }, backup: { until: NOW + 3 * HOUR } }
  const { subscriptions, health } = await read(folder, { plans })
  assert.deepEqual(subscriptions.thinking, { on: 'gemini', since: NOW - HOUR, back: NOW + 3 * HOUR, onClaude: ['Lead'] })
  assert.deepEqual(subscriptions.antigravityUsedUp.map((m) => m.label), ['Gemini 3.8 Flash High'])
  assert.equal(subscriptions.claude.week, 0.93)
  assert.equal(subscriptions.codex.fiveHours, 0)
  assert.equal(health.tone, 'warn')
  assert.match(health.text, /^Mostly fine: 1 of 6 free models answer \(5 not checked yet\), Codex is out until \w{3},? \d\d:\d\d, Antigravity is used up, Lead on Sonnet 5\.5, Claude is at 93% of its week\.$/)
})

test('every free model set aside, or a bot in trouble, reads as stuck', async () => {
  const folder = crew({
    'setup-bots.py': "FREE = [('opencode/a-free', 'a', 'strong'), ('opencode/b-free', 'b', 'strong')]\n",
    'free-out.json': { 'opencode/a-free': { until: NOW + 2 * HOUR, error: 'Rate limit exceeded: free-models-per-day' }, 'opencode/b-free': { until: NOW + HOUR, error: '429 too many requests' } },
  })
  const stuck = await read(folder)
  // Both were set aside with words that name a limit: every model is out, and the page says when the first is back.
  assert.equal(stuck.health.tone, 'bad')
  assert.match(stuck.health.text, /^Something is stuck: 0 of 2 free models answer \(2 rate limited\), every free model is out, the first is back at \w{3},? \d\d:\d\d\.$/)
  const trouble = await read(crew({ 'setup-bots.py': SETUP_BOTS }), { agents: async () => [{ ...AGENTS[0], status: 'error' }] })
  assert.equal(trouble.health.tone, 'bad')
  assert.match(trouble.health.text, /^Something is stuck: Lead in trouble, 0 of 6 free models answer \(6 not checked yet\)\.$/)
})

test('the answer stays under 20 KB with a long free list, a full crew and full logs', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `('openrouter/maker-${i}/some-long-model-name-${i}-preview:free', 'maker${i}', 'strong')`)
  const line = (i) => `2026-11-10 ${String(i % 24).padStart(2, '0')}:00 Freelancer moved from openrouter/maker-1/some-long-model-name-1-preview:free to openrouter/maker-2/some-long-model-name-2-preview:free because it did not answer in time`
  const folder = crew({
    'setup-bots.py': `FREE = [${many.join(',\n')}]\n`,
    'free-out.json': Object.fromEntries(many.map((_, i) => [`openrouter/maker-${i}/some-long-model-name-${i}-preview:free`, { until: NOW + HOUR, error: 'did not answer: its free limit, or the offer ended' }])),
    'free-scores.json': Object.fromEntries(many.map((_, i) => [`openrouter/maker-${i}/some-long-model-name-${i}-preview:free`, { pass: 3, fail: 4 }])),
    'free-ok.json': Object.fromEntries(many.map((_, i) => [`openrouter/maker-${i}/some-long-model-name-${i}-preview:free`, NOW])),
    'fallback.log': Array.from({ length: 300 }, (_, i) => line(i)).join('\n'),
    'free-scout.log': Array.from({ length: 300 }, (_, i) => line(i)).join('\n'),
    'agy-used-up.json': Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`gemini-3.8-flash-level-${i}`, NOW + HOUR])),
    'thinker.json': { on: 'gemini', back: NOW + HOUR, moved: NOW, claude: ['Lead', 'Planner', 'Critic', 'Scout', 'Clerk'] },
  })
  const agents = async () => Array.from({ length: 12 }, (_, i) => ({ id: `bot-${i}`, name: `Bot number ${i}`, status: 'running', model: `openrouter/maker-${i}/some-long-model-name-${i}-preview:free`, adapter: 'opencode_local' }))
  const answer = await read(folder, { phone: true, agents, plans: { claude: { week: 0.5, resets: NOW }, codex: { week: 0.5, fiveHours: 0.5, resets: NOW, fiveHoursResets: NOW }, backup: null } })
  assert.equal(answer.free.length, 40)
  assert.equal(answer.switches.length, 15)
  assert.equal(answer.scout.length, 10)
  assert.ok(Buffer.byteLength(JSON.stringify(answer)) < 20 * 1024, `${Buffer.byteLength(JSON.stringify(answer))} bytes`)
})

// ── what is known about every free model (free-checks.json, written by the crew's helpers) ──

const SIX = `FREE = [('provider-a/model-one', 'one', 'strong'), ('provider-a/model-two', 'two', 'strong'), ('provider-b/model-three:free', 'three', 'strong'),
  ('provider-b/model-four:free', 'four', 'strong'), ('provider-c/model-five', 'five', 'light'), ('provider-c/model-six', 'six', 'light')]\n`
const entry = (state, extra = {}) => ({ state, checkedAt: NOW - 120, error: '', retryAt: null, source: 'check', ...extra })

test('a yard with free-checks.json shows all six states, each with its id, when it was asked, why and when to ask again', async () => {
  const folder = crew({
    'setup-bots.py': SIX,
    'free-checks.json': { models: {
      'provider-a/model-one': entry('available'),
      'provider-a/model-two': entry('busy', { error: 'No reply within 30 seconds', retryAt: NOW + 600 }),
      'provider-b/model-three:free': entry('rate_limited', { error: 'Rate limit exceeded: free-models-per-day', retryAt: NOW + 5 * HOUR }),
      'provider-b/model-four:free': entry('unavailable', { error: 'Model not found' }),
      'provider-c/model-five': entry('check_failed', { error: 'The check could not start', retryAt: NOW + 600 }),
      'provider-c/model-six': entry('not_checked', { error: 'not asked: no key for its provider' }),
    }, attempts: [] },
  })
  const { free, states } = await read(folder)
  assert.deepEqual(free.map((m) => m.state), ['available', 'busy', 'not_checked', 'check_failed', 'rate_limited', 'unavailable'])
  assert.deepEqual(states.map(([id]) => id).sort(), ['available', 'busy', 'check_failed', 'not_checked', 'rate_limited', 'unavailable'])
  const by = Object.fromEntries(free.map((m) => [m.id, m]))
  assert.equal(by['provider-b/model-three:free'].retryAt, NOW + 5 * HOUR)
  assert.equal(by['provider-b/model-three:free'].why, 'Rate limit exceeded: free-models-per-day')
  assert.equal(by['provider-a/model-two'].checkedAt, NOW - 120)
  assert.equal(by['provider-c/model-six'].why, 'not asked: no key for its provider')
})

test('an older yard with only free-ok.json and free-out.json still reads: aside is classified, answered is available, none is not checked', async () => {
  const folder = crew({
    'setup-bots.py': SIX,
    'free-out.json': {
      'provider-a/model-two': { until: NOW + HOUR, error: 'did not answer' },
      'provider-b/model-three:free': { until: NOW + HOUR, error: 'Rate limit exceeded: free-models-per-day' },
      'provider-b/model-four:free': { until: NOW + HOUR, error: 'never serves this PC: model not found' },
    },
    'free-ok.json': { 'provider-a/model-one': NOW - 300 },
  })
  const { free } = await read(folder)
  const state = (id) => free.find((m) => m.id === id).state
  assert.equal(state('provider-a/model-one'), 'available')
  assert.equal(state('provider-a/model-two'), 'busy')
  assert.equal(state('provider-b/model-three:free'), 'rate_limited')
  assert.equal(state('provider-b/model-four:free'), 'unavailable')
  assert.equal(state('provider-c/model-five'), 'not_checked')
  assert.equal(state('provider-c/model-six'), 'not_checked')
})

test('a model nobody has asked never makes the health bad and never counts as unusable', async () => {
  const folder = crew({ 'setup-bots.py': SIX })
  const { health, free } = await read(folder)
  assert.equal(health.tone, 'good')
  assert.match(health.text, /6 not checked yet/)
  assert.doesNotMatch(health.text, /out|stuck|unusable|set aside/)
  assert.ok(free.every((m) => m.state === 'not_checked'))
  // The same list with every model out for a stated reason is what turns it bad.
  const out = await read(crew({ 'setup-bots.py': SIX, 'free-checks.json': { models: Object.fromEntries(free.map((m) => [m.id, entry('rate_limited', { error: '429', retryAt: NOW + HOUR })])) } }))
  assert.equal(out.health.tone, 'bad')
  assert.match(out.health.text, /6 rate limited/)
})

test('the words in the file say counts plainly: seven answer, two busy, one rate limited, two not checked yet', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `provider-a/model-${i}`)
  const states = [...Array(7).fill('available'), 'busy', 'busy', 'rate_limited', 'not_checked', 'not_checked']
  const folder = crew({ 'setup-bots.py': `FREE = [${ids.map((id, i) => `('${id}', 'f${i}', 'strong')`).join(', ')}]\n`, 'free-checks.json': { models: Object.fromEntries(ids.map((id, i) => [id, entry(states[i], { retryAt: NOW + HOUR })])) } })
  assert.match((await read(folder)).health.text, /^Mostly fine: 7 of 12 free models answer \(2 busy, 1 rate limited, 2 not checked yet\)\.$/)
})

test('the phone answer stays under 20 KB with 60 models and 20 lists of attempts, and the PC answer keeps the long reasons', async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `provider-${i % 5}/model-number-${i}`)
  const states = ['available', 'busy', 'rate_limited', 'unavailable', 'check_failed', 'not_checked']
  const why = 'HTTP 429 Too Many Requests: the free tier allows 20 requests a minute for this model and every other one on the key'
  const attempts = Array.from({ length: 20 }, (_, n) => ({ at: NOW - n, bot: `Builder ${n}`, result: 'no free model answered',
    asked: ids.slice(0, 8).map((model, i) => ({ model, state: states[i % 6], error: why })), skipped: ids.slice(8, 20).map((model) => ({ model, why: 'set aside until 14:00: its provider is at its daily cap' })) }))
  const folder = crew({ 'setup-bots.py': `FREE = [${ids.map((id, i) => `('${id}', 'f${i}', 'strong')`).join(', ')}]\n`, 'free-checks.json': { models: Object.fromEntries(ids.map((id, i) => [id, entry(states[i % 6], { error: why, retryAt: NOW + HOUR })])), attempts } })
  const phone = await read(folder, { phone: true })
  assert.equal(phone.free.length, 60)
  assert.ok(Buffer.byteLength(JSON.stringify(phone)) < 20 * 1024, `${Buffer.byteLength(JSON.stringify(phone))} bytes`)
  const pc = await read(folder)
  assert.equal(pc.attempts.length, 20)
  assert.equal(pc.free.find((m) => m.state === 'busy').why, why)
  assert.equal(pc.attempts[0].asked.length, 8)
})

test('Check now starts the helper once through the timetable, says how many models, and refuses a second start while one runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-check-'))
  fs.writeFileSync(path.join(dir, 'slow.mjs'), 'setTimeout(() => {}, 30000)\n')
  fs.writeFileSync(path.join(dir, 'timetable.json'), JSON.stringify({ jobs: [{ name: 'free-check', command: ['{node}', '{scripts}/slow.mjs'], every: '6h', first: '6h', limit: '1m' }] }))
  const table = createTimetable({ file: path.join(dir, 'timetable.json'), stateFile: path.join(dir, 'state.json'), logDir: path.join(dir, 'logs'), tickMs: 25, vars: { node: process.execPath, scripts: dir, repo: dir }, log: () => {} })
  const folder = crew({ 'setup-bots.py': SIX })
  const act = (body) => table.act(body)
  try {
    const first = await startFreeCheck({ folder, carried: '', act })
    assert.equal(first[0], 200)
    assert.deepEqual([first[1].started, first[1].count, first[1].text], [true, 6, 'Checking 6 models'])
    const second = await startFreeCheck({ folder, carried: '', act })
    assert.equal(second[0], 409)
    assert.equal(second[1].started, false)
    assert.equal(second[1].running, true)
    assert.match(second[1].error, /already running/)
    assert.equal((await read(folder, { checking: async () => table.state().jobs.find((j) => j.name === 'free-check').running })).checking, true)
  } finally {
    await table.stop?.()
  }
})

test('the shipped timetable has the free-check helper, the check script exists, and the phone door lists the route', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const table = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'crew', 'timetable.json'), 'utf8'))
  assert.ok(table.jobs.some((job) => job.name === 'free-check' && job.command.includes('{scripts}/free_checks.py')))
  assert.ok(fs.existsSync(path.join(here, '..', '..', 'crew', 'free_checks.py')))
  assert.match(fs.readFileSync(path.join(here, '..', 'server', 'phone.mjs'), 'utf8'), /'\/v1\/models\/check'/)
})
