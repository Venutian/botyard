// The crew map and Engram on a phone and on a PC: each is the page's one main landmark, and the timeline dates are 12px on a phone.
// Measured in a real page at 375 and 1440, day and night, by axe (no landmark-one-main) and a width probe (no sideways scroll); this holds what made it pass.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (f) => fs.readFileSync(new URL(`../src/ui/${f}`, import.meta.url), 'utf8')

test('the crew map and Engram are the main landmark of their page', () => {
  assert.match(read('crew-map.js'), /this\.el\.setAttribute\('role', 'main'\)\s*\n\s*this\.el\.setAttribute\('aria-label', 'Crew map'\)/)
  assert.match(read('brain-map.js'), /this\.el\.setAttribute\('role', 'main'\)\s*\n\s*this\.el\.setAttribute\('aria-label', 'Engram'\)/)
})

test("Engram's timeline dates are 12px or more on a phone", () => {
  const css = read('brain-map.css')
  const phone = css.slice(css.indexOf('/* ── a phone: fingers'))
  assert.match(phone, /\.brainmap \.bm-ticks \{ font-size: 12px; \}/)
})

test('the page can be pinch-zoomed, and the yard canvas and its rail are landmarks (axe: meta-viewport, region)', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /user-scalable=no|maximum-scale/)
  assert.match(fs.readFileSync(new URL('../src/yard/stage.js', import.meta.url), 'utf8'), /canvas\.setAttribute\('role', 'region'\)/)
  assert.match(fs.readFileSync(new URL('../src/shell/shell.js', import.meta.url), 'utf8'), /class="rail panel" role="region"/)
})
