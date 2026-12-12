/** The four dock places the phone had no screen of (src/places.ts): their routes, screens, ways in and content. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PLACES, SETTINGS_GROUPS, crewLine, yardRows } from '../src/places.ts'

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const app = read('App.tsx')
const crew = read('src/crew.ts')
const studio = read('src/screens/Studio.tsx')
const places = read('src/screens/Places.tsx')
const pc = read('studio/src/ui/studio.js')

// The names are the PC dock's own ids, and the dock is untouched.
assert.deepEqual([...PLACES], ['home:yard', 'home:map', 'home:brain', 'settings'])
for (const id of PLACES) {
  assert.match(pc, new RegExp(`id: '${id}'`), `${id} is a dock id on the PC`)
  assert.ok(crew.includes(`{ name: '${id}' }`), `${id} is in the Route type`)
  assert.ok(app.includes(`route.name === '${id}'`), `${id} is drawn by App.tsx`)
  assert.ok(studio.includes(`route: { name: '${id}' }`), `${id} has a way in from the Studio tab`)
}
for (const screen of ['YardScreen', 'CrewMapScreen', 'BrainScreen', 'SettingsScreen']) assert.ok(places.includes(`export function ${screen}`), screen)
// Each reads the studio's own data, with the page's loading and error states, and invents none.
assert.match(places, /getManager\(connection\)/)
assert.match(places, /getFlow\(connection/)
assert.match(places, /<EngramScreen/)
assert.doesNotMatch(places, /sample|lorem|placeholder data/i)
assert.equal((places.match(/loading=\{/g) || []).length, 2, 'the yard and the map show loading and errors through Page')

const bot = (id, name, projectId, status) => ({ id, name, projectId, status, job: null })
const view = {
  projects: [
    { id: 'p1', name: 'Quiet', running: 0, queued: 0, blocked: 0, doneToday: 0, unpushed: 0, bots: [], at: 1 },
    { id: 'p2', name: 'Busy', running: 2, queued: 1, blocked: 0, doneToday: 1, unpushed: 0, bots: [], at: 2 },
    { id: 'p3', name: 'Resting', running: 0, queued: 0, blocked: 1, doneToday: 0, unpushed: 0, bots: [], at: 3 },
  ],
  bots: [bot('b1', 'Zed', 'p2', 'idle'), bot('b2', 'Amy', 'p2', 'running'), bot('b3', 'Kim', 'p3', 'idle'), bot('b4', 'Ola', 'nowhere', 'running')],
}
const rows = yardRows(view)
assert.deepEqual(rows.map((r) => r.project.name), ['Busy', 'Resting', 'Quiet'])
assert.deepEqual(rows[0].bots.map((b) => b.name), ['Amy', 'Zed'], 'working bots first')
assert.equal(crewLine(rows[0]), '1 working: Amy, Zed')
assert.equal(crewLine(rows[1]), 'Resting: Kim')
assert.equal(crewLine(rows[2]), 'No bot is on it')
assert.deepEqual(yardRows({ projects: [], bots: [] }), [])
const many = yardRows({ projects: [view.projects[1]], bots: ['a', 'b', 'c', 'd', 'e'].map((n) => bot(n, n, 'p2', 'idle')) })
assert.equal(crewLine(many[0]), 'Resting: a, b, c and 2 more')

// Settings: every link is a route the app draws, once.
const named = new Set([...app.matchAll(/route\.name === '([^']+)'/g)].map((m) => m[1]))
const titles = SETTINGS_GROUPS.flatMap((g) => g.links.map((l) => l.title))
assert.equal(new Set(titles).size, titles.length)
for (const group of SETTINGS_GROUPS) for (const link of group.links) {
  assert.ok(named.has(link.route.name), `${link.title} opens a drawn route`)
  assert.ok(link.detail.length > 10, `${link.title} says what it is`)
}

console.log('places tests pass')
