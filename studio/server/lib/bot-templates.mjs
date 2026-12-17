/**
 * The bot gallery: ready-made bots anyone can add to with a pull request (docs/templates.md).
 *
 * One template is one folder in `crew/templates/<slug>/`, with three files:
 *
 *   bot.json   its settings, in the same words as a bot of the starter crew (crew/bots/<slug>.json)
 *   bot.md     its instructions, whole: no shared parts, and only the marks {{name}} {{title}} {{studio}} {{minutes}}
 *   card.json  what the gallery shows: its name, one line on what it does, the first thing it says
 *              in its chat (`hello`), and what it works better with
 *
 * `checkTemplate` says everything wrong with one folder, in plain words. The service lists only
 * templates with nothing wrong; `tools/template-check.mjs` runs the same check, and also looks for
 * secrets and one person's names, for the tests and CI. No AI, nothing is written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(here, '..', '..', '..')

export const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/
/** The three files of a template, and nothing else. */
export const FILES = ['bot.json', 'bot.md', 'card.json']
/** The settings a template may give its bot. Anything else (variables, folders, permissions, who it answers to) is the owner's. */
export const BOT_KEYS = ['name', 'title', 'does', 'role', 'ai', 'model', 'effort', 'minutes', 'turns', 'atOnce', 'mayNot', 'skills', 'look']
const CARD_KEYS = ['name', 'does', 'hello', 'worksWith', 'tags']
/** The crew's words for a bot's kind of work that a template may use. A template never leads the crew or rules on its work. */
export const TEMPLATE_ROLES = ['builder', 'checker', 'reviewer', 'researcher', 'general']
const AIS = ['free', 'claude', 'codex', 'gemini']
const EFFORTS = ['low', 'medium', 'high', 'xhigh']
const MAY_NOT = ['push', 'commit', 'edit']
/** The most a template's bot may ask for: one run's time, runs at once, turns in a run. The owner can give more. */
export const LIMITS = { minutes: 120, atOnce: 2, turns: 300 }
const MARKS = ['name', 'title', 'studio', 'minutes']
const MAX_MD = 12_000
const MODEL = /^[\w.:/@+-]{1,120}$/
const HEX = /^#[0-9a-f]{6}$/i
/** The words a look may use: what the yard's robots are drawn with (src/robots/look.js). */
const LOOK = {
  hat: ['none', 'crown', 'wizard', 'beret', 'cog', 'hardhat', 'headphones', 'feelers', 'tophat', 'cap', 'antenna'],
  build: ['standard', 'slim', 'sleek', 'heavy', 'barrel', 'robed', 'curvy', 'lady', 'vee'],
  gear: ['sash', 'cape', 'toolbelt', 'wrench', 'satchel', 'magnifier', 'ponytail', 'bowtie', 'clipboard'],
  face: ['shade', 'light'],
}
/** A path on one computer: a home folder, a drive, the home folder written short. */
const REAL_PATH = /(?<![\w.-])\/home\/[\w.-]|(?<![\w.-])\/Users\/[\w.-]|\b[A-Za-z]:\\|(?<![\w.-])~\/[\w.-]/

/** Where the gallery is: the repository's crew folder, unless a test or a packaged copy says otherwise. */
export const galleryDir = (options = {}) => options.galleryDir || process.env.BOTYARD_TEMPLATES || path.join(options.crewRepo || process.env.BOTYARD_CREW_SETS || path.join(REPO, 'crew'), 'templates')
/** The skills the repository ships: a template may list these, by name. */
export const shippedSkills = (options = {}) => {
  const dir = options.skillsDir || path.join(path.dirname(galleryDir(options)), 'skills')
  try { return fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, 'SKILL.md'))) } catch { return [] }
}

const readJson = (file, problems, name) => {
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch { problems.push(`${name} is missing`); return null }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
    problems.push(`${name} is not a set of settings in braces`)
  } catch (err) { problems.push(`${name} is not valid JSON: ${err.message}`) }
  return null
}
const words = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max && v === v.trim()
const wholeIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max

/** Everything wrong with one bot.json, in plain words. */
function botProblems(bot, skills) {
  const out = []
  for (const key of Object.keys(bot)) if (!BOT_KEYS.includes(key)) out.push(`bot.json: "${key}" is not a template setting (a template may set ${BOT_KEYS.join(', ')})`)
  if (!words(bot.name, 2, 40)) out.push('bot.json: "name" is 2 to 40 characters')
  if (!words(bot.title, 2, 80)) out.push('bot.json: "title" is a few words, up to 80 characters')
  if (!words(bot.does, 20, 400)) out.push('bot.json: "does" says in a sentence or two what it does, 20 to 400 characters')
  if (!TEMPLATE_ROLES.includes(bot.role)) out.push(`bot.json: "role" is one of ${TEMPLATE_ROLES.join(', ')}. A template does not lead the crew`)
  if (!AIS.includes(bot.ai)) out.push(`bot.json: "ai" is one of ${AIS.join(', ')}`)
  if (bot.model !== undefined && !(typeof bot.model === 'string' && MODEL.test(bot.model))) out.push('bot.json: "model" is a model id, or "auto" on free models')
  if (bot.effort !== undefined && !EFFORTS.includes(bot.effort)) out.push(`bot.json: "effort" is one of ${EFFORTS.join(', ')}`)
  if (!wholeIn(bot.minutes, 5, LIMITS.minutes)) out.push(`bot.json: "minutes" is a whole number from 5 to ${LIMITS.minutes}: a run longer than that is the owner's to give`)
  if (bot.turns !== undefined && bot.turns !== null && !wholeIn(bot.turns, 1, LIMITS.turns)) out.push(`bot.json: "turns" is empty or a whole number up to ${LIMITS.turns}`)
  if (bot.atOnce !== undefined && !wholeIn(bot.atOnce, 1, LIMITS.atOnce)) out.push(`bot.json: "atOnce" is 1 or ${LIMITS.atOnce}: more runs at once is the owner's to give`)
  if (!Array.isArray(bot.mayNot) || !bot.mayNot.includes('push') || bot.mayNot.some((m) => !MAY_NOT.includes(m))) out.push('bot.json: "mayNot" lists "push" (no bot pushes, merges, publishes or deletes), and may add "commit" or "edit"')
  if (!Array.isArray(bot.skills)) out.push('bot.json: "skills" is a list of the skills it uses, by name ("all" is not allowed: it shows the bot every skill on the computer)')
  else for (const s of bot.skills) if (!skills.includes(s)) out.push(`bot.json: the skill "${s}" does not ship with Botyard (crew/skills has ${skills.join(', ') || 'none'})`)
  if (bot.look !== undefined) {
    const l = bot.look
    if (!l || typeof l !== 'object' || Array.isArray(l)) out.push('bot.json: "look" is a set of settings')
    else {
      for (const key of Object.keys(l)) if (!['colour', 'hat', 'build', 'gear', 'face'].includes(key)) out.push(`bot.json: "look.${key}" is not part of a look (colour, hat, build, gear, face)`)
      if (l.colour !== undefined && !HEX.test(l.colour)) out.push('bot.json: "look.colour" is a colour like #2f7cf6')
      for (const key of ['hat', 'build', 'face']) if (l[key] !== undefined && !(typeof l[key] === 'string' && LOOK[key].includes(l[key]))) out.push(`bot.json: "look.${key}" is one of ${LOOK[key].join(', ')}`)
      if (l.gear !== undefined && !(Array.isArray(l.gear) && l.gear.length <= 4 && l.gear.every((g) => LOOK.gear.includes(g)))) out.push(`bot.json: "look.gear" is a list of up to four of ${LOOK.gear.join(', ')}`)
    }
  }
  return out
}

/** Everything wrong with one card.json. */
function cardProblems(card, bot) {
  const out = []
  for (const key of Object.keys(card)) if (!CARD_KEYS.includes(key)) out.push(`card.json: "${key}" is not part of a card (${CARD_KEYS.join(', ')})`)
  if (!words(card.name, 2, 40)) out.push('card.json: "name" is 2 to 40 characters')
  else if (bot && card.name !== bot.name) out.push('card.json: "name" is the same as the bot\'s name in bot.json')
  if (!words(card.does, 20, 140) || /\n/.test(card.does || '')) out.push('card.json: "does" is one line on what it does, 20 to 140 characters')
  const hello = typeof card.hello === 'string' ? card.hello : ''
  if (!words(hello, 60, 600)) out.push('card.json: "hello" is its first message, 60 to 600 characters')
  else if (!hello.endsWith('?') || hello.split('?').length !== 2) out.push('card.json: "hello" ends with the one question the bot needs answered to start, and asks no other')
  if (/\{\{(?!\s*name\s*\}\})[^}]*\}\}/.test(hello)) out.push('card.json: "hello" may use {{name}} and no other mark')
  if (!Array.isArray(card.worksWith) || !card.worksWith.length || card.worksWith.length > 4 || card.worksWith.some((w) => !words(w, 3, 80))) out.push('card.json: "worksWith" lists one to four things it works better with, each up to 80 characters')
  if (card.tags !== undefined && !(Array.isArray(card.tags) && card.tags.length <= 6 && card.tags.every((t) => typeof t === 'string' && /^[a-z][a-z0-9-]{1,24}$/.test(t)))) out.push('card.json: "tags" is up to six short words in small letters, for search')
  return out
}

/** Everything wrong with one bot.md. */
function mdProblems(md) {
  const out = []
  if (!md.trim()) return ['bot.md is empty']
  if (md.length > MAX_MD) out.push(`bot.md is ${md.length} characters: keep it under ${MAX_MD}, since all of it is read and paid for on every run`)
  if (!md.startsWith('You are {{name}}')) out.push('bot.md starts "You are {{name}}", so the bot knows who it is whatever the owner calls it')
  for (const m of md.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
    if (!MARKS.includes(m[1])) out.push(`bot.md: the mark {{${m[1]}}} is not one a template may use (${MARKS.map((k) => `{{${k}}}`).join(' ')}); write the text out in full`)
  }
  if (/—/.test(md)) out.push('bot.md: an em-dash; use a colon, a comma or two sentences')
  return out
}

/**
 * Everything wrong with one template folder, as plain sentences; [] when it may be listed.
 * `lineCheck(file, line)` is an extra check on every line (the release check's names and secrets),
 * given by tools/template-check.mjs; the service lists without it.
 */
export function checkTemplate(dir, { lineCheck = null, skills = null } = {}) {
  const problems = []
  const slug = path.basename(dir)
  if (!SLUG.test(slug)) problems.push(`the folder's name "${slug}" is small letters, digits and dashes`)
  let names = []
  try { names = fs.readdirSync(dir) } catch { return [`${slug}: not a folder`] }
  for (const f of names) if (!FILES.includes(f)) problems.push(`${f} is not part of a template: a template is ${FILES.join(', ')} and nothing else`)
  const bot = readJson(path.join(dir, 'bot.json'), problems, 'bot.json')
  const card = readJson(path.join(dir, 'card.json'), problems, 'card.json')
  let md = ''
  try { md = fs.readFileSync(path.join(dir, 'bot.md'), 'utf8') } catch { problems.push('bot.md is missing') }
  const known = skills || shippedSkills({ galleryDir: path.dirname(dir) })
  if (bot) problems.push(...botProblems(bot, known))
  if (card) problems.push(...cardProblems(card, bot))
  if (md) problems.push(...mdProblems(md))
  for (const file of FILES) {
    let text = ''
    try { text = fs.readFileSync(path.join(dir, file), 'utf8') } catch { continue }
    text.split('\n').forEach((line, n) => {
      if (REAL_PATH.test(line)) problems.push(`${file}:${n + 1}: a path on one computer; a template names no folder of anyone's`)
      for (const hit of lineCheck ? lineCheck(`crew/templates/${slug}/${file}`, line) : []) problems.push(`${file}:${n + 1}: ${hit.what}`)
    })
  }
  return problems
}

/** Every template folder in the gallery, by its slug, sorted. */
export function templateFolders(options = {}) {
  const dir = galleryDir(options)
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort()
  } catch { return [] }
}

/** One template, read: `{ slug, dir, bot, card, md }`, or null when it is missing or has anything wrong. */
export function galleryTemplate(slug, options = {}) {
  if (!SLUG.test(slug || '') || !templateFolders(options).includes(slug)) return null
  const dir = path.join(galleryDir(options), slug)
  if (checkTemplate(dir).length) return null
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8')
  return { slug, dir, bot: JSON.parse(read('bot.json')), card: JSON.parse(read('card.json')), md: read('bot.md') }
}

/** The gallery as the map and the phone show it: every template with nothing wrong, by name. */
export function gallery(options = {}) {
  return templateFolders(options).map((slug) => galleryTemplate(slug, options)).filter(Boolean)
    .map((t) => ({
      id: `gallery/${t.slug}`, slug: t.slug, name: t.card.name, does: t.card.does, hello: fillHello(t.card.hello, t.card.name),
      worksWith: t.card.worksWith, tags: t.card.tags || [], title: t.bot.title, ai: t.bot.ai, role: t.bot.role, look: t.bot.look || {}, colour: t.bot.look?.colour || '',
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The first message, with the bot's own name in it. */
export const fillHello = (hello, name) => String(hello).replace(/\{\{\s*name\s*\}\}/g, name)

/** A template's instructions as its bot is given them: its four marks filled. */
export function renderTemplate(t, { name, title, studio = 'this studio', minutes } = {}) {
  const values = { name: name || t.bot.name, title: title || t.bot.title, studio: studio || 'this studio', minutes: String(minutes || t.bot.minutes) }
  return t.md.replace(/\{\{\s*(name|title|studio|minutes)\s*\}\}/g, (m, key) => values[key]).trim()
}
