/**
 * What runs on which model, for the app's Models screen.
 *
 * Read-only. It reads the files the crew's own scripts keep in $BOTYARD_HOME/crew (which free model
 * answered last, which is set aside and why, where the thinking bots run, the switch logs) and asks
 * The engine which model each bot is on. No model is called, and nothing is written. The free list
 * itself lives in setup-bots.py; it is parsed here rather than run, because the door must not
 * execute crew code and the list is plain tuples. The parser refuses anything but that shape, so a
 * change to the list's form shows up as a test failure instead of an empty screen.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crewDir } from './home.mjs'

/** The FREE list Botyard carries (crew/setup-bots.py in this checkout or inside the installed app), read when the crew folder has no copy of its own. */
export const CARRIED_FREE_LIST = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'crew', 'setup-bots.py')

const SHOWN_SWITCHES = 15
const SHOWN_SCOUT = 10
const TUPLE = /^\(\s*'([^'\s]+)'\s*,\s*'([^'\s]+)'\s*,\s*'(strong|light)'\s*\)$/
const LOG_LINE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) (.*)$/

/** Known facts about each free provider's limits, as text: none of them publish live counters. */
export const PROVIDER_LIMITS = [
  { provider: 'OpenCode Zen free models', note: 'No key needed. Limits are not published except LongCat, 100 requests a day; a model that stops answering is tried again at gaps learned from how long it stayed out before.' },
  { provider: 'OpenRouter free models', note: '20 requests a minute and 1,000 a day, shared by every model on the key; a new day at 01:00.' },
  { provider: 'NVIDIA', note: 'About 40 requests a minute, shared by every NVIDIA model on the key.' },
  { provider: 'Cloudflare Workers AI', note: '10,000 neurons a day shared by its models; a new day at 01:00.' },
]

const WHERE = { claude_local: 'Claude', codex_local: 'Codex', gemini_local: 'Antigravity', opencode_local: 'free' }
const WORDS = {
  deepseek: 'DeepSeek', glm: 'GLM', gpt: 'GPT', mimo: 'MiMo', longcat: 'LongCat', minimax: 'MiniMax', vl: 'VL',
  oss: 'OSS', ai: 'AI', agi: 'AGI', it: 'IT', north: 'North',
}
/** The states and the words that tell them apart: one data file, which the crew's free_checks.py reads too. */
export const CARRIED_FREE_STATES = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'crew', 'free-states.json')
const PROVIDERS = { openrouter: 'OpenRouter', nvidia: 'NVIDIA', opencode: '' }

export const crewFolder = (env = process.env) => env.BOTYARD_CREW_FOLDER || crewDir(env)

function readJson(file, empty) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value === null || typeof value !== typeof empty || Array.isArray(value) !== Array.isArray(empty) ? empty : value
  } catch {
    return empty
  }
}

/**
 * The FREE list in setup-bots.py: `FREE = [('model', 'family', 'strong'|'light'), ...]` with
 * comments between. Throws on any other shape, so the door says so rather than showing nothing.
 */
export function parseFreeList(source) {
  const start = /^FREE = \[/m.exec(source)
  if (!start) throw new Error('setup-bots.py has no FREE list')
  const rest = source.slice(start.index + start[0].length)
  const end = rest.indexOf(']')
  if (end < 0) throw new Error('the FREE list never closes')
  const body = rest.slice(0, end).split('\n').map((line) => line.replace(/#.*$/, '').trim()).filter(Boolean).join(' ')
  const tuples = body.match(/\([^()]*\)/g) || []
  const leftover = body.replace(/\([^()]*\)/g, '').replace(/[\s,]/g, '')
  if (!tuples.length || leftover) throw new Error('the FREE list is not a list of (model, family, tier) tuples')
  return tuples.map((tuple) => {
    const match = TUPLE.exec(tuple)
    if (!match) throw new Error(`the FREE list has an entry that is not (model, family, tier): ${tuple}`)
    return { model: match[1], family: match[2], tier: match[3] }
  })
}

/** 'opencode/deepseek-v4.1-flash-free' as "DeepSeek V4.1 Flash, free"; 'claude-sonnet-5-5' as "Sonnet 5.5". */
export function modelLabel(id) {
  if (typeof id !== 'string' || !id) return 'Unknown model'
  const parts = id.split('/')
  const provider = parts.length > 1 ? PROVIDERS[parts[0]] ?? parts[0] : ''
  let name = parts[parts.length - 1]
  let free = false
  if (name.endsWith(':free')) {
    free = true
    name = name.slice(0, -5)
  }
  if (name.endsWith('-free')) {
    free = true
    name = name.slice(0, -5)
  }
  const words = []
  for (const raw of name.split('-')) {
    if (!raw || (raw === 'claude' && words.length === 0)) continue
    const last = words[words.length - 1]
    if (/^\d+$/.test(raw) && last && /^\d+(\.\d+)*$/.test(last)) {
      words[words.length - 1] = `${last}.${raw}`
      continue
    }
    if (WORDS[raw]) words.push(WORDS[raw])
    else if (/^v\d/.test(raw)) words.push(raw.toUpperCase())
    else if (/^\d+[a-z]\d*[a-z]?$/.test(raw) || /^[a-z]\d+[a-z]$/.test(raw)) words.push(raw.toUpperCase())
    else words.push(raw[0].toUpperCase() + raw.slice(1))
  }
  const base = words.join(' ') || id
  return `${base}${free ? ', free' : ''}${provider ? ` via ${provider}` : ''}`
}

/** The last lines of a log, newest first, each with its time in epoch seconds where the line has one. */
function readLog(file, count) {
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  return text.split('\n').filter((line) => line.trim()).slice(-count).reverse().map((line) => {
    const match = LOG_LINE.exec(line)
    if (!match) return { at: null, text: line.slice(0, 160) }
    const [, y, mo, d, h, mi, rest] = match
    return { at: Math.floor(new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)).getTime() / 1000), text: rest.slice(0, 160) }
  })
}

const clock = (stamp) => new Date(stamp * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** Replaces every model id in a log line with its label, so the phone shows no internal names. */
function plain(text, labels) {
  let out = text
  for (const [id, label] of labels) out = out.split(id).join(label)
  return out
}

/**
 * What the providers publish of their free limits, by the start of a model's id: the same table as
 * free-limits.py's PUBLISHED, first match wins.
 */
export const PUBLISHED_LIMITS = [
  ['opencode/longcat', '100 requests a day, which one long build can use up'],
  ['opencode/', 'No limit published; free for a limited time with no end date given'],
  ['zai/', 'No limit published; said to allow one request at a time'],
  ['cloudflare-workers-ai/', '10,000 neurons a day shared by all its models (about 1.2M tokens on GLM 4.7 Flash), a new day at 01:00'],
  ['nvidia/', 'About 40 requests a minute shared by every NVIDIA model on the key, no daily cap published'],
  ['openrouter/', '20 requests a minute and 1,000 a day shared by all its free models, a new day at 01:00'],
]
export const publishedLimit = (model) => PUBLISHED_LIMITS.find(([start]) => String(model).startsWith(start))?.[1] || ''

/** The provider a free model's id belongs to, by the name the usage rows give it. */
const FREE_PROVIDERS = [['opencode/', 'OpenCode free'], ['openrouter/', 'OpenRouter free'], ['nvidia/', 'NVIDIA'], ['cloudflare-workers-ai/', 'Cloudflare'], ['zai/', 'Z.ai']]
export const freeProvider = (model) => FREE_PROVIDERS.find(([start]) => String(model).startsWith(start))?.[1] || 'Other free'

const MIN_SEEN = 2
function typical(values) {
  const v = values.filter((x) => Number(x) > 0).map(Number).sort((a, b) => a - b)
  if (v.length < MIN_SEEN) return null
  const mid = Math.floor(v.length / 2)
  return { usual: v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2, low: v[0], high: v[v.length - 1], seen: v.length }
}

/**
 * What free-limits.py has learned of each free model, as its forecast() gives it: the work it did this
 * round, the work it usually gives before it stops (and so what is left), and when one that is out is
 * usually back. Every number is a typical value from its own history, never a promise.
 */
export function freeForecast(state, now) {
  const out = new Map()
  for (const [model, m] of Object.entries(state?.models || {})) {
    if (!m || typeof m !== 'object') continue
    const rounds = (Array.isArray(m.rounds) ? m.rounds : []).filter((r) => r && !r.fixed)
    const seconds = typical(rounds.map((r) => r.seconds))
    const tokens = typical(rounds.map((r) => r.tokens))
    const rest = typical(rounds.filter((r) => r.back).map((r) => r.back - r.out))
    const row = { state: m.state === 'out' ? 'out' : 'up', since: Number(m.since) || null, round: { seconds: Number(m.seconds) || 0, tokens: Number(m.tokens) || 0, runs: Number(m.runs) || 0 } }
    if (seconds) row.usualSeconds = Math.round(seconds.usual)
    if (tokens) row.usualTokens = Math.round(tokens.usual)
    if (row.state === 'up' && seconds) row.leftSeconds = Math.max(0, Math.round(seconds.usual - row.round.seconds))
    if (row.state === 'up' && tokens) row.leftTokens = Math.max(0, Math.round(tokens.usual - row.round.tokens))
    if (row.state === 'out') {
      const back = Number(m.fixed_until) || (rest && row.since ? row.since + rest.usual : 0)
      if (back) row.back = Math.floor(back)
    }
    out.set(model, row)
  }
  return out
}

/**
 * Where a free model stands against Claude, as one short chip: -Haiku, Haiku, +Haiku, Sonnet, +Sonnet, Opus, or
 * unrated. The one scale, used on the page and the phone, and for every model the list gains later. It reads the
 * crew's own record of the model (free-scores.json: how much of its work passed the checker) and nothing else, so
 * the same record always gives the same chip. Fewer than three checks is unrated, never a guess.
 */
export const CLAUDE_SCALE = [
  // [chip, colour family, the least share passed, the fewest checks, what it means]
  ['Opus', 'opus', 0.95, 15, 'about as good as Claude Opus'],
  ['+Sonnet', 'sonnet', 0.85, 8, 'about as good as Claude Sonnet, a bit better'],
  ['Sonnet', 'sonnet', 0.7, 5, 'about as good as Claude Sonnet'],
  ['+Haiku', 'haiku', 0.55, 3, 'about as good as Claude Haiku, a bit better'],
  ['Haiku', 'haiku', 0.4, 3, 'about as good as Claude Haiku'],
  ['-Haiku', 'below', 0, 3, 'weaker than Claude Haiku'],
]

const TIER_OF = { '-Haiku': 'below', Haiku: 'haiku', '+Haiku': 'haiku', Sonnet: 'sonnet', '+Sonnet': 'sonnet', Opus: 'opus' }

/**
 * Published coding benchmarks first (model-grades.json: one row per model, matched by its name in the id, any
 * provider, each with its score, the benchmark and the source); the crew's own record only for a model no
 * benchmark covers. `from` says which, so the page can say it.
 */
let GRADES = null
function grades() {
  if (GRADES) return GRADES
  try { GRADES = JSON.parse(fs.readFileSync(new URL('./model-grades.json', import.meta.url), 'utf8')) } catch { GRADES = { models: [] } }
  return GRADES
}
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '')
export function benchmarkGrade(model, table = grades()) {
  const id = slug(String(model).split('/').pop().replace(/:free$|-free$/, ''))
  return (table.models || []).find((row) => row.grade && row.grade !== 'unrated' && (row.match || []).some((m) => id.includes(slug(m)))) || null
}

export function claudeLike({ pass = 0, fail = 0, model = '' }) {
  const bench = model ? benchmarkGrade(model) : null
  if (bench) return { chip: bench.grade, tier: TIER_OF[bench.grade] || 'below', from: 'benchmark', score: bench.score, benchmark: bench.benchmark }
  const checked = pass + fail
  if (checked < 3) return { chip: 'unrated', tier: 'unrated' }
  const share = pass / checked
  const [chip, tier] = CLAUDE_SCALE.find(([, , least, fewest]) => share >= least && checked >= fewest) || CLAUDE_SCALE.at(-1)
  // Only the chip travels (the phone's answer is kept small); each page says what it means (chipMeaning).
  return { chip, tier, from: 'checks' }
}

/** What a chip means, in words: the same sentence on the page and the phone. */
export function chipMeaning(chip) {
  if (chip === 'unrated') return 'Not rated yet: fewer than three of its jobs have been checked'
  const name = String(chip).replace(/^[+-]/, '')
  if (chip.startsWith('-')) return `Weaker than Claude ${name}`
  return `About as good as Claude ${name}${chip.startsWith('+') ? ', a bit better' : ''}`
}

/** The state words and rules, from the yard's crew folder or the copy Botyard carries. */
export function freeRules(folder = crewFolder(), carried = CARRIED_FREE_STATES) {
  const own = path.join(folder, 'free-states.json')
  const got = readJson(fs.existsSync(own) ? own : carried, {})
  const states = Array.isArray(got.states) ? got.states.filter((r) => Array.isArray(r) && r.length === 2) : []
  return { states: new Map(states), rules: Array.isArray(got.rules) ? got.rules : [], most: Number(got.errorMost) || 200, attemptsKept: Number(got.attemptsKept) || 20 }
}

/** What an older yard's set-aside words mean, by the same rules free_checks.py applies: the first rule whose words fit; busy when none does. */
export function stateOfWords(text, rules) {
  const low = String(text || '').toLowerCase()
  return rules.rules.find((r) => Array.isArray(r.words) && r.words.some((w) => low.includes(w)))?.state || 'busy'
}

const STATE_ORDER = ['available', 'busy', 'not_checked', 'check_failed', 'rate_limited', 'unavailable']
/** A model out of use for a reason a person has to wait out or fix, as against one not asked yet or briefly busy. */
const OUT = new Set(['rate_limited', 'unavailable'])
const cut = (text, most) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, most)

const chipOf = (claude, phone) => (!phone ? { claude } : claude.chip === 'unrated' ? {} : { claude: Object.fromEntries(Object.entries(claude).filter(([key]) => key !== 'tier')) })

function freeModels({ folder, now, listed, detail = false, rules, phone = false }) {
  const found = readJson(path.join(folder, 'free-found.json'), [])
    .filter((row) => Array.isArray(row) && row.length === 3 && row.every((v) => typeof v === 'string'))
    .filter((row) => !listed.some((r) => r.model === row[0]))
    .map(([model, family, tier]) => ({ model, family, tier: tier === 'light' ? 'light' : 'strong', found: true }))
  const scores = readJson(path.join(folder, 'free-scores.json'), {})
  const ok = readJson(path.join(folder, 'free-ok.json'), {})
  const out = readJson(path.join(folder, 'free-out.json'), {})
  const seen = readJson(path.join(folder, 'free-checks.json'), {}).models
  const checked = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {}
  const whyMost = phone ? 90 : rules.most
  // What each model's history says, for the top bar's usage list: the phone's answer stays small without it.
  const learned = detail ? freeForecast(readJson(path.join(folder, 'free-limits.json'), {}), now) : new Map()
  const ids = []
  const rows = [...listed, ...found].map((row) => {
    ids.push(row.model)
    const score = scores[row.model] && typeof scores[row.model] === 'object' ? scores[row.model] : {}
    const pass = Number(score.pass) || 0
    const fail = Number(score.fail) || 0
    const total = pass + fail
    const demoted = total >= 3 && pass / total < 0.5
    const aside = out[row.model] && typeof out[row.model] === 'object' && Number(out[row.model].until) > now ? out[row.model] : null
    const answeredAt = Number(ok[row.model]) > 0 ? Math.floor(Number(ok[row.model])) : null
    const entry = checked[row.model] && typeof checked[row.model] === 'object' ? checked[row.model] : null
    // One entry per model from the crew's helpers wins; an older yard has only the two older files, read by the same rules.
    let state, checkedAt = null, why = '', retryAt = null
    if (entry && rules.states.has(entry.state)) {
      state = entry.state
      checkedAt = Number(entry.checkedAt) > 0 ? Math.floor(Number(entry.checkedAt)) : null
      why = cut(entry.error, whyMost)
      retryAt = Number(entry.retryAt) > 0 ? Math.floor(Number(entry.retryAt)) : null
    } else if (aside) {
      state = stateOfWords(aside.error, rules)
      why = cut(aside.error || 'did not answer', whyMost)
      retryAt = Math.floor(Number(aside.until))
    } else if (answeredAt) {
      state = 'available'
      checkedAt = answeredAt
    } else {
      state = 'not_checked'
    }
    return {
      id: row.model,
      label: modelLabel(row.model),
      // Where it stands against Claude, shown as a chip beside the name (CLAUDE_SCALE).
      ...chipOf(claudeLike({ pass, fail, model: row.model }), phone),
      // The phone's answer is kept under 20 KB: it has no use for the family, the chip's tier, nor an "unrated" chip.
      ...(phone ? {} : { family: row.family }),
      // The phone takes a missing tier as strong, the common one: its answer is kept under 20 KB.
      ...(phone && !demoted && row.tier === 'strong' ? {} : { tier: demoted ? 'light' : row.tier }),
      ...(demoted ? { demoted: true } : {}),
      ...(row.found ? { found: true } : {}),
      state,
      ...(checkedAt ? { checkedAt } : {}),
      ...(why ? { why } : {}),
      ...(retryAt ? { retryAt } : {}),
      ...(total ? { pass, fail } : {}),
      ...(detail ? { provider: freeProvider(row.model), published: publishedLimit(row.model) } : {}),
      ...(learned.has(row.model) ? { learned: learned.get(row.model) } : {}),
    }
  })
  return { ids, rows: rows.map((row, index) => ({ row, index })).sort((a, b) => STATE_ORDER.indexOf(a.row.state) - STATE_ORDER.indexOf(b.row.state) || a.index - b.index).map(({ row }) => row) }
}

/** The last runs' lists of what was asked in order and what was skipped, newest first, cut down for a phone. */
function attemptsView(folder, rules, phone) {
  const list = readJson(path.join(folder, 'free-checks.json'), {}).attempts
  const most = phone ? 3 : rules.attemptsKept
  return (Array.isArray(list) ? list : []).filter((a) => a && typeof a === 'object').slice(-rules.attemptsKept).reverse().slice(0, most).map((a) => ({
    at: Math.floor(Number(a.at)) || 0,
    bot: cut(a.bot, 40),
    result: cut(a.result, 40),
    asked: (Array.isArray(a.asked) ? a.asked : []).slice(0, 8).map((m) => ({ model: cut(m.model, 80), state: rules.states.has(m.state) ? m.state : 'check_failed', ...(m.error ? { why: cut(m.error, phone ? 40 : rules.most) } : {}) })),
    skipped: (Array.isArray(a.skipped) ? a.skipped : []).slice(0, phone ? 3 : 8).map((m) => ({ model: cut(m.model, 80), why: cut(m.why, phone ? 50 : 120) })),
  }))
}

function subscriptions({ folder, plans, now }) {
  const thinker = readJson(path.join(folder, 'thinker.json'), {})
  const usedUp = readJson(path.join(folder, 'agy-used-up.json'), {})
  return {
    claude: plans?.claude ?? null,
    codex: plans?.codex ?? null,
    backup: plans?.backup ?? null,
    thinking: {
      on: thinker.on === 'gemini' ? 'gemini' : 'codex',
      since: Number(thinker.moved) > 0 ? Math.floor(Number(thinker.moved)) : null,
      back: Number(thinker.back) > 0 ? Math.floor(Number(thinker.back)) : null,
      onClaude: Array.isArray(thinker.claude) ? thinker.claude.filter((n) => typeof n === 'string').slice(0, 20) : [],
    },
    antigravityUsedUp: Object.entries(usedUp)
      .filter(([model, until]) => typeof model === 'string' && Number(until) > now)
      .map(([model, until]) => ({ label: modelLabel(model), until: Math.floor(Number(until)) })),
  }
}

/** One sentence a first-time reader can act on: what is stuck, and why. */
function health({ bots, free, plans, now }) {
  const answering = free.filter((m) => m.state === 'available')
  const aside = free.filter((m) => OUT.has(m.state))
  const parts = []
  let tone = 'good'
  const troubled = bots.filter((b) => b.status === 'error')
  if (troubled.length) {
    tone = 'bad'
    parts.push(`${troubled.map((b) => b.name).join(' and ')} in trouble`)
  }
  if (free.length) {
    const count = (state) => free.filter((m) => m.state === state).length
    const others = [['busy', 'busy'], ['rate_limited', 'rate limited'], ['unavailable', 'unavailable'], ['check_failed', 'check failed'], ['not_checked', 'not checked yet']]
      .map(([state, words]) => [count(state), words]).filter(([n]) => n)
    // A model nobody has asked is not an unusable one: only a model that was asked and said no counts against the list.
    parts.push(`${answering.length} of ${free.length} free models answer${others.length ? ` (${others.map(([n, w]) => `${n} ${w}`).join(', ')})` : ''}`)
    if (aside.length === free.length) {
      tone = 'bad'
      const times = aside.map((m) => m.retryAt).filter(Boolean)
      parts.push(times.length ? `every free model is out, the first is back at ${clock(Math.min(...times))}` : 'every free model is out')
    } else if (aside.length || count('check_failed')) {
      if (tone === 'good') tone = 'warn'
    }
  }
  if (plans.thinking.on === 'gemini') {
    if (tone === 'good') tone = 'warn'
    parts.push(plans.thinking.back ? `Codex is out until ${clock(plans.thinking.back)}` : 'Codex is out')
    if (plans.antigravityUsedUp.length) parts.push('Antigravity is used up')
    for (const name of plans.thinking.onClaude) {
      const bot = bots.find((b) => b.name === name)
      if (bot) parts.push(`${name} on ${bot.label}`)
    }
  }
  for (const [name, plan] of [['Claude', plans.claude], ['Codex', plans.codex]]) {
    // Codex at 100% is already said above as "Codex is out".
    if (plan && plan.week >= 0.9 && !(name === 'Codex' && plans.thinking.on === 'gemini')) {
      if (tone === 'good') tone = 'warn'
      parts.push(`${name} is at ${Math.round(plan.week * 100)}% of its week`)
    }
  }
  const lead = tone === 'good' ? 'All good' : tone === 'warn' ? 'Mostly fine' : 'Something is stuck'
  return { tone, text: parts.length ? `${lead}: ${parts.join(', ')}.` : `${lead}.`, at: now }
}

/**
 * The whole answer for GET /v1/models. `agents` is a function that lists the engine's agents with
 * their models, `plans` what readPlans() gives. Every file may be missing: each part then shows
 * less, and the free list says why when it cannot be read.
 */
export async function readModels({ folder = crewFolder(), carried = CARRIED_FREE_LIST, agents, plans = null, now = Math.floor(Date.now() / 1000), detail = false, phone = false, carriedStates = CARRIED_FREE_STATES, checking = freeCheckRunning } = {}) {
  let listed = []
  let freeListError = null
  try {
    // The crew folder's own copy wins; a fresh install (a Mac app, say) has none, so the one Botyard carries is read.
    const own = path.join(folder, 'setup-bots.py')
    listed = parseFreeList(fs.readFileSync(fs.existsSync(own) || !carried ? own : carried, 'utf8'))
  } catch (err) {
    freeListError = err.code === 'ENOENT' ? 'The free model list is not on this machine' : err.message
  }
  const rules = freeRules(folder, carriedStates)
  const { ids, rows: free } = freeModels({ folder, now, listed, detail, rules, phone })
  const freeIds = new Set(ids)
  const agentList = await agents()
  const order = { error: 0, running: 1, idle: 2, paused: 3 }
  const bots = [...agentList].sort((a, b) => (order[a.status] ?? 4) - (order[b.status] ?? 4) || String(a.name).localeCompare(String(b.name))).map((a) => ({
    id: a.id,
    name: a.name,
    status: a.status,
    label: modelLabel(a.model),
    where: WHERE[a.adapter] || 'Other',
    free: freeIds.has(a.model) || a.adapter === 'opencode_local',
  }))
  const subs = subscriptions({ folder, plans, now })
  // The phone shows names, never ids: the log lines get the same names, longest ids first so none is cut in half.
  const known = [...ids, ...agentList.map((a) => a.model), ...Object.keys(readJson(path.join(folder, 'agy-used-up.json'), {}))]
  const labels = [...new Set(known.filter(Boolean))].map((id) => [id, modelLabel(id)]).sort((a, b) => b[0].length - a[0].length)
  const tidy = (line) => ({ ...line, text: plain(line.text, labels) })
  return {
    health: health({ bots, free, plans: subs, now }),
    bots,
    subscriptions: subs,
    free,
    freeListError,
    // The state words (one list, free-states.json), what the last runs asked in order, and whether a check is running now.
    states: [...rules.states],
    attempts: attemptsView(folder, rules, phone),
    ...(await checking() ? { checking: true } : {}),
    switches: readLog(path.join(folder, 'fallback.log'), SHOWN_SWITCHES).map(tidy),
    scout: readLog(path.join(folder, 'free-scout.log'), SHOWN_SCOUT).map(tidy),
    limits: PROVIDER_LIMITS,
    at: now,
  }
}

/** True while the free-check helper runs (the timetable knows). A service with no timetable says no. */
export async function freeCheckRunning() {
  try {
    const { timetableState } = await import('./timetable.mjs')
    return Boolean(timetableState()?.jobs?.find((job) => job.name === 'free-check')?.running)
  } catch {
    return false
  }
}

/**
 * The Check now button: starts the crew's free-check helper through the timetable (never a spawn of its own) and
 * answers at once. A second start while one runs is the timetable's own refusal. `act` is the timetable's order taker.
 * → [status, body]
 */
export async function startFreeCheck({ folder = crewFolder(), carried = CARRIED_FREE_LIST, act } = {}) {
  let count = 0
  try {
    const own = path.join(folder, 'setup-bots.py')
    const listed = parseFreeList(fs.readFileSync(fs.existsSync(own) || !carried ? own : carried, 'utf8'))
    const extra = readJson(path.join(folder, 'free-found.json'), []).filter((r) => Array.isArray(r) && !listed.some((l) => l.model === r[0]))
    count = listed.length + extra.length
  } catch { /* the helper reads the list itself */ }
  const [status, body] = act({ action: 'run', name: 'free-check' })
  if (status === 200) return [200, { started: true, count, text: count ? `Checking ${count} models` : 'Checking the free models' }]
  const running = /already running/i.test(String(body?.error || ''))
  return [409, { started: false, running, error: running ? 'A check is already running. It fills the list in when it is done.' : String(body?.error || 'The check could not be started').slice(0, 200) }]
}
