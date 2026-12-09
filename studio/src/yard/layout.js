/**
 * Where the bays stand. The yard is a honeycomb of six-sided bays, the shape of the nut in
 * Botyard's sign: the Depot in the middle, the projects round it ring by ring, the gate beyond the
 * last ring. A project keeps the place it was first given, so the yard can be learnt: a new
 * project takes the first free place, and a place freed by a project that left is used again.
 *
 * Everything here is plain numbers, so it is tested without a browser.
 */

/** A bay, centre to corner. */
export const BAY_RADIUS = 8.21
/** Centre to centre of two neighbouring bays: two bays and a lane to walk between them. */
export const BAY_STEP = 18.6
/** How many places the yard has: the middle and five rings round it. */
export const MAX_RING = 5

const SIXTH = Math.PI / 3
/** The six ways from one place to its neighbours, as steps on the honeycomb's two axes. */
const WAYS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]]

/** Every place in order: the middle, then each ring from its northern corner round. */
export function places(rings = MAX_RING) {
  const out = [{ a: 0, b: 0, ring: 0 }]
  for (let ring = 1; ring <= rings; ring++) {
    // From the ring's northern corner, one side at a time.
    let a = WAYS[4][0] * ring, b = WAYS[4][1] * ring
    for (let side = 0; side < 6; side++) {
      const [da, db] = WAYS[side]
      for (let step = 0; step < ring; step++) {
        out.push({ a, b, ring })
        a += da
        b += db
      }
    }
  }
  return out
}

const ALL = places()

/** The middle of a place on the ground: x to the right, z toward the viewer. */
export function centreOf(place) {
  const { a, b } = typeof place === 'number' ? ALL[place] : place
  return { x: BAY_STEP * (a + b / 2), z: BAY_STEP * (Math.sqrt(3) / 2) * b }
}

/** A bay's six corners round a centre, flat sides to east and west. */
export function cornersOf(centre, radius = BAY_RADIUS) {
  return Array.from({ length: 6 }, (_, k) => ({
    x: centre.x + radius * Math.sin(k * SIXTH),
    z: centre.z + radius * Math.cos(k * SIXTH),
  }))
}

/**
 * Give every bay its place.
 * @param {string[]} names the projects, in any order
 * @param {Record<string, number>} [kept] the places given before (name to place number)
 * @returns {Record<string, number>} name to place number, for exactly these names; place 0 is the Depot's
 */
export function assign(names, kept = {}) {
  const out = {}
  const taken = new Set([0])
  for (const name of names) {
    const at = kept[name]
    if (Number.isInteger(at) && at > 0 && at < ALL.length && !taken.has(at)) {
      out[name] = at
      taken.add(at)
    }
  }
  let next = 1
  for (const name of names) {
    if (name in out) continue
    while (taken.has(next) && next < ALL.length) next++
    // A yard with more projects than places stacks the rest on the last one rather than losing them.
    out[name] = Math.min(next, ALL.length - 1)
    taken.add(next)
  }
  return out
}

/** The ring a project of this work-order rank (0 for the first) belongs on: ring 1 holds the first six, ring 2 the next twelve. */
export function ringForRank(index) {
  let ring = 1
  while (index >= 3 * ring * (ring + 1) && ring < MAX_RING) ring++
  return ring
}

/**
 * The build projects round the Depot, by the work order: the top six on the first ring, the next twelve on the
 * second, and so on. Within its ring a project keeps the place it was given; it moves only when its rank takes it to
 * another ring. A new one takes the first free place of its ring.
 * @param {string[]} keys the build projects' keys (ids), in the work order
 * @param {Record<string, number>} [kept] the places given before
 * @returns {Record<string, number>} key to place number (never 0, the Depot's)
 */
export function assignRanked(keys, kept = {}) {
  const out = {}
  const taken = new Set([0])
  const ringOf = (at) => ALL[at]?.ring
  const wanted = keys.map((_, i) => ringForRank(i))
  keys.forEach((key, i) => {
    const at = kept[key]
    if (Number.isInteger(at) && at > 0 && at < ALL.length && !taken.has(at) && ringOf(at) === wanted[i]) {
      out[key] = at
      taken.add(at)
    }
  })
  keys.forEach((key, i) => {
    if (key in out) return
    const free = ALL.findIndex((p, at) => at > 0 && p.ring === wanted[i] && !taken.has(at))
    // A yard with more build projects than places stacks the rest on the last place rather than losing them.
    const at = free < 0 ? ALL.length - 1 : free
    out[key] = at
    taken.add(at)
  })
  return out
}

/** The quiet lot's own honeycomb: up to three rings round its own middle, which is a place too. */
export const LOT_RINGS = 3
const LOT = places(LOT_RINGS)

/** How many rings the quiet lot needs for this many projects (0 for none). */
export function lotRings(count) {
  if (count <= 0) return 0
  let ring = 0
  while (1 + 3 * ring * (ring + 1) < count && ring < LOT_RINGS) ring++
  return ring
}

/**
 * The quiet projects' places in the lot: each keeps the one it was given, a new one takes the first free place,
 * and the lot's middle is a place like any other.
 * @returns {Record<string, number>} key to lot place number
 */
export function assignLot(keys, kept = {}) {
  const out = {}
  const taken = new Set()
  const room = LOT.length
  for (const key of keys) {
    const at = kept[key]
    if (Number.isInteger(at) && at >= 0 && at < room && !taken.has(at)) {
      out[key] = at
      taken.add(at)
    }
  }
  let next = 0
  for (const key of keys) {
    if (key in out) continue
    while (taken.has(next) && next < room) next++
    out[key] = Math.min(next, room - 1)
    taken.add(next)
  }
  return out
}

/**
 * The quiet lot's middle, as a place on the yard's honeycomb: to the west of the build rings (up and to the left as
 * the yard is first seen), one empty row of places between its edge and the outer build ring, so a lane runs between.
 */
export function lotMiddle(buildRings, rings) {
  return { a: -(buildRings + rings + 2), b: 0 }
}

/** A lot place's middle on the ground. */
export function lotCentreOf(at, buildRings, rings) {
  const mid = lotMiddle(buildRings, rings)
  const p = LOT[at] || LOT[0]
  return centreOf({ a: mid.a + p.a, b: mid.b + p.b })
}

/**
 * The whole yard's plan: build projects on the rings by the work order, quiet ones in the lot.
 * @param {{ build: string[], quiet: string[] }} keys the build projects in work order, and the quiet ones
 * @param {{ build?: Record<string, number>, quiet?: Record<string, number> }} [kept] what was given before, per zone
 * @returns {{ build: Record<string, number>, quiet: Record<string, number>, rings: number, lot: { rings: number, centre: {x:number,z:number}|null, reach: number }, kept: object }}
 */
export function planYard({ build = [], quiet = [] }, kept = {}) {
  const b = assignRanked(build, kept.build || {})
  const q = assignLot(quiet, kept.quiet || {})
  const rings = ringsUsed(b)
  const lr = lotRings(quiet.length)
  const lot = { rings: lr, centre: quiet.length ? centreOf(lotMiddle(rings, lr)) : null, reach: lr * BAY_STEP + BAY_RADIUS }
  // A zone's places are remembered by key; a project that moved zones forgets its place in the old one.
  return { build: b, quiet: q, rings, lot, kept: { build: { ...b }, quiet: { ...q } } }
}

/**
 * What to remember after a placing. An empty project list is a failed read, not a yard with
 * nothing in it, so it must not wipe the places: every project would be re-placed by order.
 */
export function remember(names, placed, kept = {}) {
  return names.length ? placed : kept
}

/** The outermost ring in use, for where the gate stands and how far the ground is dressed. */
export function ringsUsed(placed) {
  return Math.max(1, ...Object.values(placed).map((at) => ALL[at].ring))
}

/** The gate: beyond the last ring, to the north (the far side from the viewer). */
export function gateAt(rings) {
  return { x: 0, z: -(rings + 0.5) * BAY_STEP * (Math.sqrt(3) / 2) - BAY_RADIUS }
}

/**
 * Where bot number `n` of `count` stands in a bay, bay-local, and which way it faces (radians
 * round the upright, 0 looking toward the viewer). Rings of six, twelve, eighteen round the
 * middle, which is left free for the bay's post. Uses hexagonal packing with 1.5 minimum spacing.
 */
export function standAt(n, count) {
  let ring = 1, first = 0
  while (n >= first + ring * 6) { first += ring * 6; ring++ }
  const rings = Math.max(1, Math.ceil((Math.sqrt(1 + (4 * Math.max(count, 1)) / 3) - 1) / 2))
  // Hexagonal packing: ring k has radius 1.5 * k for 1.5 minimum spacing.
  // Use 1.5001 to avoid floating-point precision issues at the 1.5 boundary.
  // Max reach is bay radius minus margin (2.2 instead of 2.4 to fit 4 rings).
  const maxReach = BAY_RADIUS - 2.2
  const idealRadius = 1.5001 * ring
  const r = Math.min(idealRadius, maxReach)
  const angle = ((n - first) / (ring * 6)) * Math.PI * 2 + (ring % 2 ? SIXTH / 2 : 0)
  return { x: r * Math.sin(angle), z: r * Math.cos(angle), facing: angle }
}
