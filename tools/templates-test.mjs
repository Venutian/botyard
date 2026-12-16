/** The phone's gallery of ready-made bots (src/templates.ts, src/screens/BotNew.tsx): search, and a new bot opens its chat. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findTemplates, templateWords } from '../src/templates.ts'

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const screen = read('src/screens/BotNew.tsx')

const t = (slug, name, does, hello, worksWith, tags) => ({ id: `gallery/${slug}`, slug, name, title: name, does, hello, worksWith, tags, ai: 'free', aiName: 'Free models', role: 'general', look: {}, colour: '#2f7cf6' })
const list = [
  t('release-notes', 'Release Notes', 'Writes release notes from what landed.', 'Which project should I write them for?', ['A project that tags its releases'], ['changelog']),
  t('docs-keeper', 'Docs Keeper', 'Keeps the docs true to the code.', 'Which project\'s docs should I check first?', ['A README'], ['docs']),
]
assert.deepEqual(findTemplates(list).map((x) => x.slug), ['release-notes', 'docs-keeper'])
assert.deepEqual(findTemplates(list, 'CHANGELOG').map((x) => x.slug), ['release-notes'], 'a tag finds it')
assert.deepEqual(findTemplates(list, 'readme docs').map((x) => x.slug), ['docs-keeper'], 'every word must be there')
assert.deepEqual(findTemplates(list, 'project').map((x) => x.slug), ['release-notes', 'docs-keeper'], 'the first message is searched too')
assert.deepEqual(findTemplates(list, 'spreadsheet'), [])
assert.ok(templateWords(list[0]).includes('free models'))
// The phone and the PC find a template by the same words.
assert.ok(read('studio/src/ui/studio-shape.js').includes('export const templateWords = (t) => [t.name, t.title, t.does, t.hello, ...(t.worksWith || []), ...(t.tags || []), t.aiName].join(\' \').toLowerCase()'))

// Its own phone view: the gallery with search, one tap to add, then the new bot's chat, where it has spoken first.
assert.ok(screen.includes('findTemplates('))
assert.ok(screen.includes('Start from a template'))
assert.match(screen, /nav\.replace\(\{ name: 'chat', botId: made\.id \}\)/)
assert.doesNotMatch(screen, /open (it|this) on the PC/i)
console.log('templates: ok')
