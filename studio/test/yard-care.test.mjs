/**
 * Care levels on the yard (docs/care.md): build projects on the rings round the Depot by the work order, the quiet
 * ones (keep, watch, frozen, shelved, parked, finished) in a lot of their own past a lane, each look drawn apart,
 * and the standing every view reads (lib/standing.mjs).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { BAY_RADIUS, BAY_STEP, MAX_RING, assignLot, assignRanked, centreOf, gateAt, lotCentreOf, lotRings, places, planYard, ringForRank } from '../src/yard/layout.js'
import { buildBay } from '../src/yard/bays.js'
import { Yard, standingsOf } from '../src/yard/yard.js'
import { standingOf, standings, watchResults } from '../server/lib/standing.mjs'

const ALL = places(MAX_RING)
const ring = (at) => ALL[at].ring
const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

test('the work order fills the rings from the Depot out: six on the first, twelve on the second', () => {
  assert.deepEqual([0, 5, 6, 17, 18].map(ringForRank), [1, 1, 2, 2, 3])
  const keys = Array.from({ length: 20 }, (_, i) => `p${i}`)
  const placed = assignRanked(keys)
  keys.forEach((k, i) => assert.equal(ring(placed[k]), ringForRank(i), `${k} is on ring ${ringForRank(i)}`))
  assert.equal(new Set(Object.values(placed)).size, 20)
  assert.ok(!Object.values(placed).includes(0), 'the middle is the Depot\'s')
})

test('a build project keeps its place while its rank keeps it on its ring, and moves only when its rank changes ring', () => {
  const keys = Array.from({ length: 9 }, (_, i) => `p${i}`)
  const first = assignRanked(keys)
  // p1 and p4 swap ranks: both stay on the first ring, so neither moves.
  const swapped = assignRanked(['p0', 'p4', 'p2', 'p3', 'p1', ...keys.slice(5)], first)
  for (const k of keys) assert.equal(swapped[k], first[k], `${k} kept its place`)
  // p8 is ranked first: it comes in to the first ring, and the sixth of the first ring goes out to the second.
  const order = ['p8', ...keys.slice(0, 8)]
  const moved = assignRanked(order, first)
  assert.equal(ring(moved.p8), 1)
  assert.equal(ring(moved.p5), 2)
  for (const k of ['p0', 'p1', 'p2', 'p3', 'p4', 'p6', 'p7']) assert.equal(moved[k], first[k], `${k} stayed`)
  assert.equal(moved.p8, first.p5, 'the newcomer takes the freed place on the first ring')
})

test('the quiet lot has its own places, keeps them, and grows a ring at a time', () => {
  assert.deepEqual([0, 1, 2, 7, 8, 19, 20].map(lotRings), [0, 0, 1, 1, 2, 2, 3])
  const first = assignLot(['a', 'b', 'c'])
  assert.deepEqual(first, { a: 0, b: 1, c: 2 })
  const later = assignLot(['c', 'd'], first)
  assert.equal(later.c, 2)
  assert.equal(later.d, 0, 'a freed place is used again')
})

test('the quiet lot lies past a lane from the build rings, clear of the gate, and its bays never touch a build bay', () => {
  for (const build of [1, 2, 3, 5]) {
    for (const count of [1, 6, 7, 19, 37]) {
      const lr = lotRings(count)
      const lot = Array.from({ length: count }, (_, at) => lotCentreOf(at, build, lr))
      const rings = places(build).map(centreOf)
      let least = Infinity
      for (const q of lot) for (const b of rings) least = Math.min(least, far(q, b))
      assert.ok(least >= 2 * BAY_STEP - 1e-6, `${build} rings, ${count} quiet: a lot bay is ${least.toFixed(1)} from a build bay (a lane wide or more)`)
      assert.equal(new Set(lot.map((c) => `${c.x.toFixed(2)},${c.z.toFixed(2)}`)).size, count, 'no two lot bays share a place')
      const gate = gateAt(build)
      for (const q of lot) assert.ok(far(q, gate) > BAY_RADIUS + 4, 'the gate stands clear of the lot')
      // West of the Depot: up and to the left as the yard is first seen.
      for (const q of lot) assert.ok(q.x < 0)
    }
  }
})

test('planYard keeps each zone\'s places by key, and a project that moves zones forgets its old place', () => {
  const one = planYard({ build: ['a', 'b', 'c'], quiet: ['q'] })
  assert.equal(one.lot.rings, 0)
  assert.ok(one.lot.centre)
  const two = planYard({ build: ['a', 'c'], quiet: ['q', 'b'] }, one.kept)
  assert.equal(two.build.a, one.build.a)
  assert.equal(two.build.c, one.build.c)
  assert.equal(two.quiet.q, one.quiet.q)
  assert.ok(!('b' in two.kept.build) && 'b' in two.kept.quiet)
  assert.equal(planYard({ build: ['a'], quiet: [] }).lot.centre, null, 'no quiet project, no lot')
})

// ── where a project stands ───────────────────────────────────────────────────────

const project = (name, description = '', extra = {}) => ({ id: `id-${name}`, name, description, status: 'in_progress', ...extra })

test('each care level and state gives one look, and only build projects are worked', () => {
  const cases = [
    [project('A', 'GOAL: x. DONE WHEN: y.'), 'build', false],
    [project('B', 'CARE: keep'), 'keep', true],
    [project('C', 'CARE: watch every 3 days'), 'watch', true],
    [project('D', 'CARE: frozen'), 'frozen', true],
    [project('E', 'DONE WHEN: parked until spring.'), 'parked', true],
    [project('F', 'DONE WHEN: none.'), 'parked', true],
    [project('G', '', { status: 'completed' }), 'parked', true],
    [project('H', '', { pausedAt: '2026-12-01' }), 'parked', true],
  ]
  for (const [p, look, quiet] of cases) {
    const s = standingOf(p)
    assert.equal(s.look, look, `${p.name} looks ${look}`)
    assert.equal(s.quiet, quiet, `${p.name} is ${quiet ? '' : 'not '}quiet`)
  }
  assert.equal(standingOf(project('S'), { shelved: ['S'] }).state, 'shelved')
  assert.equal(standingOf(project('S', 'CARE: frozen'), { shelved: ['S'] }).look, 'frozen', 'frozen shows over the shelf')
  assert.equal(standingOf(project('C', 'CARE: watch')).every, 7)
})

test('a watch project whose check fails comes back up, flagged red; one that passes stays quiet', () => {
  const watch = watchResults({
    projects: {
      Site: { checks: { links: { at: 1796687180, ok: false }, speed: { at: 1796687100, ok: true } } },
      Docs: { checks: { links: { at: 1796687180, ok: true } } },
      Shop: { checks: {} },
    },
    faults: ['Shop is at watch but has no check set (watch-checks.json): nothing checks it'],
  })
  assert.deepEqual(watch.Site.red, ['links'])
  assert.equal(watch.Site.ok, false)
  assert.equal(watch.Docs.ok, true)
  assert.equal(watch.Shop.ok, null)
  assert.equal(watch.Shop.none, true)
  assert.equal(watch.Site.at, 1796687180 * 1000)
  const red = standingOf(project('Site', 'CARE: watch'), { watch })
  assert.equal(red.red, true)
  assert.equal(red.quiet, false)
  assert.equal(standingOf(project('Docs', 'CARE: watch'), { watch }).quiet, true)
  assert.equal(watchResults(null).Site, undefined)
})

test('standings follow the work order and rank only the build projects', () => {
  const list = standings([project('A'), project('B', 'CARE: keep'), project('C'), project('D', '', { archivedAt: 'x' })], { ranked: ['C', 'B', 'A'] })
  assert.deepEqual(list.map((s) => [s.name, s.rank]), [['C', 1], ['B', 0], ['A', 2]])
  assert.equal(list[0].id, 'id-C')
})

// ── the looks ─────────────────────────────────────────────────────────────────

const lightOf = (mesh) => {
  const c = mesh.geometry.attributes.color
  const out = new THREE.Color()
  const hsl = {}
  let l = 0, s = 0
  for (let i = 0; i < c.count; i++) { out.setRGB(c.getX(i), c.getY(i), c.getZ(i), THREE.LinearSRGBColorSpace); out.getHSL(hsl, THREE.SRGBColorSpace); l += hsl.l; s += hsl.s }
  return { l: l / c.count, s: s / c.count }
}
const args = { name: 'Lantern', paint: '#d9534f', concrete: '#dcd8cc' }
const lamps = (g) => g.children.filter((m) => m.material.isMeshBasicMaterial && !m.material.transparent).length

test('each look is drawn apart: watch sweeps, keep is low, frozen is frosted and covered, parked is grey', () => {
  const looks = Object.fromEntries(['build', 'watch', 'keep', 'frozen', 'parked'].map((look) => [look, buildBay({ ...args, look })]))
  const base = lightOf(looks.build.children[0])
  assert.ok(looks.watch.userData.sweep, 'a watch bay has its sweeping light')
  assert.ok(looks.watch.userData.sweep.material.transparent)
  assert.equal(lamps(looks.watch), 1, 'its beacon is lit')
  assert.ok(!looks.build.userData.sweep && !looks.keep.userData.sweep && !looks.frozen.userData.sweep)
  assert.ok(lightOf(looks.keep.children[0]).l < base.l * 0.8, 'keep: its lights are low')
  for (const look of ['keep', 'frozen', 'parked']) assert.equal(lamps(looks[look]), 0, `${look}: no lamp lit`)
  assert.ok(lightOf(looks.parked.children[0]).s < base.s * 0.2, 'parked: greyed')
  const frost = lightOf(looks.frozen.children[0])
  assert.ok(frost.l > base.l, 'frozen: frosted paler')
  assert.equal(looks.frozen.children.length, 2, 'frozen: a tarpaulin over it')
  assert.equal(looks.parked.children.length, 2, 'parked: shuttered')
  const red = buildBay({ ...args, look: 'watch', red: true })
  assert.notEqual(red.userData.sweep.material.color.getHex(), looks.watch.userData.sweep.material.color.getHex(), 'a failing check turns the light red')
  for (const g of [...Object.values(looks), red]) g.userData.dispose()
})

// ── the yard ─────────────────────────────────────────────────────────────────

const stage = () => ({ scene: new THREE.Scene(), steps: new Set(), redraw() {} })
const bot = (id, project, status = 'running') => ({ id, project, crew: { id, name: id, status, job: { stage: 'build' } } })
const stand = (name, look = 'build', extra = {}) => ({ id: `id-${name}`, name, look, quiet: look !== 'build', red: false, state: '', care: look === 'parked' ? 'build' : look, ...extra })

test('the yard puts build projects on the rings by the work order and the quiet ones in the lot', () => {
  const yard = new Yard(stage())
  const standing = [stand('Top'), stand('Keep', 'keep'), stand('Second'), stand('Site', 'watch'), stand('Ice', 'frozen')]
  yard.show({ projects: standing.map((s) => s.name), depot: 'Depot', crew: [], standing })
  for (const name of ['Top', 'Second']) assert.equal(yard.bays.get(name).zone, 'build')
  for (const name of ['Keep', 'Site', 'Ice']) assert.equal(yard.bays.get(name).zone, 'quiet')
  assert.equal(yard.bays.get('Top').at, 1, 'the first in the work order stands first on the first ring')
  assert.equal(yard.bays.get('Site').group.userData.look, 'watch')
  assert.ok(yard.lotAnchor)
  assert.ok(yard.extent().includes(yard.lotAnchor), 'the whole yard is framed with its lot')
  assert.ok(yard.plotOrder.find((p) => p.name === 'Ice').quiet)
})

test('bots walk to a quiet bay only to run a job there', () => {
  const yard = new Yard(stage())
  const standing = [stand('Top'), stand('Keep', 'keep')]
  yard.show({ projects: ['Top', 'Keep'], depot: 'Depot', standing, crew: [bot('a', 'Keep', 'running'), bot('b', 'Keep', 'idle')] })
  const keep = yard.bays.get('Keep').middle
  const depot = yard.bays.get('Depot').middle
  assert.ok(far(yard.robots.get('a').pos, keep) < BAY_RADIUS, 'a running job brings its bot to the quiet bay')
  assert.ok(far(yard.robots.get('b').pos, depot) < BAY_RADIUS, 'a waiting one stays at the Depot')
})

test('a project that changes level moves zones once, gliding there, and keeps the paint of its key in the lot', () => {
  const s = stage()
  const yard = new Yard(s)
  yard.show({ projects: ['Top', 'Mill'], depot: 'Depot', crew: [], standing: [stand('Top'), stand('Mill')] })
  const was = yard.bays.get('Mill').middle.clone()
  yard.show({ projects: ['Top', 'Mill'], depot: 'Depot', crew: [], standing: [stand('Top'), stand('Mill', 'keep')] })
  const bay = yard.bays.get('Mill')
  assert.equal(bay.zone, 'quiet')
  assert.equal(s.steps.size, 1, 'a glide is under way')
  assert.ok(far(bay.group.position, was) < 1e-6, 'it starts where it stood')
  for (let i = 0; i < 80 && s.steps.size; i++) for (const step of [...s.steps]) step(0.02)
  assert.equal(s.steps.size, 0, 'the glide ends')
  assert.ok(far(bay.group.position, bay.home) < 1e-6, 'and the bay stands in the lot')
  assert.ok(far(bay.middle, bay.home) < 1e-6, 'its sign follows it')
})

test('an older server with no standing list still parks its shelved projects', () => {
  const list = standingsOf({ projects: ['A', 'B', 'Depot'], depot: 'Depot', shelved: ['B'] })
  assert.deepEqual(list.map((s) => [s.name, s.look, s.quiet]), [['A', 'build', false], ['B', 'parked', true]])
})

// ── the crew map ─────────────────────────────────────────────────────────────

test('the crew map folds quiet lanes into a closed Quiet group with a care badge; a red watch lane stays up', async () => {
  const { careBadge, lanesHtml } = await import('../src/ui/crew-map.js')
  const lane = (name, extra = {}) => ({ id: name, name, rank: 0, care: 'build', state: '', quiet: false, red: false, open: 1, running: 0, bots: [], ...extra })
  const flow = {
    window: '24h', nodes: [], edges: [], kinds: [], needs: 0,
    lanes: [lane('Top', { rank: 1 }), lane('Site', { care: 'watch', red: true }), lane('Shop', { care: 'keep', quiet: true }), lane('Ice', { care: 'frozen', quiet: true }), lane('Old', { state: 'shelved', quiet: true })],
  }
  const html = lanesHtml(flow)
  const [worked, quiet] = html.split('<details')
  assert.deepEqual([...worked.matchAll(/data-lane="([^"]+)"/g)].map((m) => m[1]), ['Top', 'Site'])
  assert.deepEqual([...quiet.matchAll(/data-lane="([^"]+)"/g)].map((m) => m[1]), ['Shop', 'Ice', 'Old'])
  assert.match(html, /<details class="cm-quiet"><summary><span>Quiet<\/span><b class="count">3<\/b>/, 'closed by default')
  assert.match(lanesHtml(flow, { quietOpen: true }), /<details class="cm-quiet" open>/)
  assert.match(html, /cm-care c-keep">Keep/)
  assert.match(html, /cm-care c-frozen">Frozen/)
  assert.match(html, /cm-care c-parked">Shelved/)
  assert.match(html, /class="cm-lane red"[^>]*data-lane="Site"/)
  assert.ok(html.indexOf('data-lane="Site"') < html.indexOf('cm-quiet'), 'the red watch lane is with the worked ones')
  assert.deepEqual(careBadge(lane('x')), ['', ''])
  // The same list stands beside the picture and beside the List, and reads each project's level aloud.
  // A lane is named by what it shows (its name, its care level, its jobs); what a press does is its description.
  assert.match(html, /data-lane="Shop"[^>]*aria-description="Open the project\.">[\s\S]{0,200}<span class="cm-lane-name">Shop<\/span><span class="cm-lane-sub"><i class="chip plain cm-care c-keep">Keep<\/i><span>1 open job<\/span>/)
  assert.match(html, /data-lane="Top"[^>]*>\s*<span class="cm-rank"[^>]*>1<\/span>\s*<span class="cm-lane-text"><span class="cm-lane-name">Top<\/span><span class="cm-lane-sub"><span>1 open job/)
})

test('a quiet bay\'s board says its level in a word', async () => {
  const { LOT_KEYS, quietTag } = await import('../src/yard/looks.js')
  assert.deepEqual(LOT_KEYS.map(([look]) => look), ['watch', 'keep', 'frozen', 'parked'])
  assert.equal(quietTag({ look: 'watch', red: true })[1], 'CHECK RED')
  assert.equal(quietTag({ look: 'keep' })[1], 'KEEP')
  assert.match(quietTag({ look: 'frozen' })[1], /FROZEN/)
  assert.match(quietTag({ look: 'parked', state: 'shelved' })[1], /SHELVED/)
  assert.equal(quietTag({ look: 'parked', state: 'finished' })[1], 'FINISHED')
})
