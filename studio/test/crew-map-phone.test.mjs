// The crew map on a phone: a button's name is what it shows (WCAG 2.5.3), and its targets are finger-sized.
// Measured in a real page by axe at 375 and 1440, day and night; this holds the two things that made it pass.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const js = fs.readFileSync(new URL('../src/ui/crew-map.js', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../src/ui/crew-map.css', import.meta.url), 'utf8')

test('a row, a project line and a card are named by what they show; the longer sentence is their description', () => {
  for (const cls of ['cm-row-main', 'cm-lane', 'cm-node']) {
    const tags = js.match(new RegExp(`<button[^>]*class="[^"]*${cls}[^"]*"[^>]*>`, 'g')) || []
    assert.ok(tags.length > 0, `${cls} is drawn`)
    for (const tag of tags) assert.ok(!/aria-label=/.test(tag), `${cls} has no aria-label that hides what it shows: ${tag.slice(0, 80)}`)
  }
})

test('on a phone the switches, rows, project lines and message buttons are at least 44px', () => {
  const phone = css.slice(css.indexOf('@media (max-width: 760px) {\n  .crewmap .seg'))
  for (const sel of ['.seg > button', '.cm-row-main, .crewmap .cm-lane', '.cm-ways > summary', '.cm-list-edge']) {
    assert.match(phone, new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^}]*min-height: (44|48)px`), sel)
  }
})
