/**
 * A project's name is short: one or two words, 14 characters at most. It is the name every page, the
 * phone, the crew's messages and any script show, so a long one was cut in some places and written in
 * full in others (one long name was cut in places). The numbers live in
 * project-name-rule.json, which the crew's Python scripts read too, so both sides keep one rule.
 */
import fs from 'node:fs'

const RULE = JSON.parse(fs.readFileSync(new URL('./project-name-rule.json', import.meta.url), 'utf8'))
export const NAME_MOST = RULE.most
export const NAME_WORDS = RULE.words
const SHORT_FORMS = new Set(RULE.upper)

const words = (name) => String(name || '').trim().split(/\s+/).filter(Boolean)

/** Why a name is not a project name, as a sentence the owner can act on, or '' when it is fine. */
export function nameProblem(name) {
  const text = String(name || '').trim()
  if (!text) return 'A project needs a name'
  const count = words(text).length
  if (count <= NAME_WORDS && text.length <= NAME_MOST) return ''
  const try_ = shortName(text)
  return `Keep a project's name short: 1 or 2 words, ${NAME_MOST} characters at most. "${text}" has ${count} word${count === 1 ? '' : 's'} and ${text.length} characters${try_ && try_ !== text ? `. Try "${try_}"` : ''}.`
}

/** One word as a name shows it: "ai" → "AI", "shop" → "Shop", "MyApp" stays as written. */
function cased(word) {
  if (SHORT_FORMS.has(word.toLowerCase())) return word.toUpperCase()
  if (/[A-Z]/.test(word.slice(1)) || /^[A-Z0-9]+$/.test(word)) return word
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * A short name made from a folder, a repository or a long title: "plant-care-reminders-for-busy-people" →
 * "Plant Care", "tide_tables" → "Tide Tables". The first words that fit; one long word is cut.
 */
export function shortName(raw) {
  const parts = String(raw || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\.git$/i, '')
    .split(/[\s\-_.]+/).filter(Boolean).map(cased)
  let out = ''
  for (const part of parts) {
    const next = out ? `${out} ${part}` : part
    if (words(next).length > NAME_WORDS || next.length > NAME_MOST) break
    out = next
  }
  return out || (parts[0] || '').slice(0, NAME_MOST)
}
