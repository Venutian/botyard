// Botyard's reader. DONE WHEN: the studio and crew test suites pass on main, every page has a phone view, and the
// crew watch shows 0 critical faults. Suites come from the cache the refresh keeps (_kit.mjs suitePart).
import fs from 'node:fs'
import path from 'node:path'
import { args, counted, notMeasured, print, readJson, report, suitePart, yardHome, yesNo, DAY } from './_kit.mjs'

const { project } = args()
const parts = [suitePart('studio test suite', 'botyard-studio'), suitePart('crew test suite', 'botyard-crew')]

// Every page has a phone view: the yard's own pages say "phone": true when their server answers a view of its own.
const pages = path.join(yardHome(), 'pages')
let list = []
try {
  list = fs.readdirSync(pages).map((n) => readJson(path.join(pages, n, 'page.json'))).filter((m) => m && !m.status)
} catch { /* no pages folder */ }
// A page with no phone view of its own opens a stub that says to use the PC; a yard with no own pages has none.
parts.push(list.length ? counted('own pages with a phone view', list.filter((m) => m.phone === true).length, list.length, `${list.length} own pages in ${pages}`) : yesNo('own pages with a phone view', true, 'the yard has no own page without a phone view (0 own pages)'))

// The crew watch: its signals over their limit now. The watch keeps no 7-day history, so this is today's read only.
const watch = readJson(path.join(yardHome(), 'crew', 'crew-watch.json'))
const signals = Array.isArray(watch?.signals) ? watch.signals : null
const ageOk = watch && Date.now() - Number(watch.at) * 1000 < 2 * DAY
parts.push(signals && ageOk ? yesNo('crew watch signals within limits', signals.every((s) => !s.over), `${signals.filter((s) => s.over).length} of ${signals.length} signals over their limit in the ${watch.date} round (today only, no 7-day history is kept)`) : notMeasured('crew watch signals within limits', 'the watch has no round from the last 2 days'))

print(report(project || 'Botyard', parts, { next: 'Get the suites green on main and give every page a phone view', waits: 'crew' }))
