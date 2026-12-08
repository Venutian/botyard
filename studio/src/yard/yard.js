import * as THREE from 'three'
import { Ground, LIGHTS } from './ground.js'
import { BAY_PAINTS, BEACON, DEPOT_PAINT, DECK_TOP, buildBay, buildGate } from './bays.js'
import { Kit, lit, painted } from '../robots/kit.js'
import { MINI_SCALE, miniAt, planMinis } from './minis.js'
import { BAY_RADIUS, BAY_STEP, centreOf, cornersOf, gateAt, lotCentreOf, places, planYard, standAt } from './layout.js'
import { buildRobot } from '../robots/robot.js'
import { specOf, stateOf } from '../robots/look.js'
import { Effects } from './effects.js'
import { phaseOf, poseOf, stepOf, walkOf } from './life.js'

/**
 * Everything on the ground: the bays, the gate, the things standing about and the crew. Given the
 * yard's view (its projects and its bots), it changes only what differs from what is already
 * standing: a bay is built once, a robot is built again only when its look or state changes.
 */

/** The places given, by project id and zone: { build: { id: place }, quiet: { id: place } }. v1 kept them by name. */
const KEPT = 'botyard.bays.v2'
const KEPT_V1 = 'botyard.bays.v1'
/** Robots are drawn a size up from their own units, so a bot reads at a glance across a bay. */
const ROBOT_SCALE = 1.6
/** How long a bay takes to glide to its new place when its project changes zones, in seconds. */
const GLIDE = 0.9
/** How often the watch lights turn a step: a slow sweep needs no more, and the rest of the time nothing is drawn. */
const SWEEP_MS = 90
const SWEEP_TURN = (Math.PI * 2) / 7
const stored = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } }
const keep = (kept) => { try { localStorage.setItem(KEPT, JSON.stringify(kept)) } catch { /* kept for this visit only */ } }
const stillPlease = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

/**
 * What the view says about each project, in the work order: from the server's standing list (lib/standing.mjs), or,
 * from an older server, the project names with the shelved ones parked.
 */
export function standingsOf(view) {
  const depot = view.depot || 'Depot'
  if (Array.isArray(view.standing) && view.standing.length) return view.standing.filter((s) => s.name !== depot)
  const shelf = new Set(view.shelved || [])
  return (view.projects || []).filter((n) => n !== depot)
    .map((name) => ({ id: name, name, look: shelf.has(name) ? 'parked' : 'build', quiet: shelf.has(name), red: false, state: shelf.has(name) ? 'shelved' : '' }))
}

/** The places remembered, moved over from the old name-keyed list once. */
function readKept(list) {
  const now = stored(KEPT)
  if (now && typeof now === 'object' && now.build) return now
  const old = stored(KEPT_V1) || {}
  const build = {}
  for (const s of list) if (Number.isInteger(old[s.name])) build[s.id] = old[s.name]
  return { build, quiet: {} }
}

export class Yard {
  /** @param {import('./stage.js').Stage} stage */
  constructor(stage) {
    this.stage = stage
    this.ground = new Ground(stage.scene)
    this.bays = new Map()
    this.robots = new Map()
    this.minis = new Map()
    this.gate = null
    this.gateAnchor = null
    this.depot = ''
    this.effects = typeof document === 'undefined' ? null : new Effects(stage.scene)
    /** The clock that moves the yard (motion.js), when there is one: without it every bot just stands where it is put. */
    this.motion = null
    this.shiftTo('day')
  }

  shiftTo(hour) {
    if (this.hour === hour) return
    this.hour = hour
    this.ground.light(hour)
    this.stage.grade?.(hour)
    // Concrete is painted per hour, so the bays and the gate are built again in the new light.
    for (const bay of this.bays.values()) this._drop(bay.group)
    this.bays.clear()
    if (this.gate) { this._drop(this.gate); this.gate = null }
    if (this._last) this.show(this._last)
    this._reshade()
  }

  /** The yard changed: its kept shadows are drawn again (a stand-in stage in a test only redraws). */
  _reshade() {
    if (this.stage.reshade) this.stage.reshade()
    else this.stage.redraw()
  }

  /** How fine the shadows are. */
  shadows(size) {
    this.ground.shadows(size)
    this._reshade()
  }

  /**
   * Show the yard as the view says.
   * @param {{ projects: string[], depot: string, crew: { id: string, project: string, crew: { name: string, look?: object, status?: string, job?: object|null } }[] }} view
   *   the projects by name, the Depot's name, and the crew as the yard's view lists them (one entry per bot, in the bay of its job)
   * @returns {boolean} whether the bays changed (so the whole yard may want framing again)
   */
  show(view) {
    this._last = view
    this.depot = view.depot || 'Depot'
    const list = standingsOf(view)
    const before = readKept(list)
    const plan = planYard({ build: list.filter((s) => !s.quiet && !s.red).map((s) => s.id), quiet: list.filter((s) => s.quiet || s.red).map((s) => s.id) }, before)
    // An empty project list is a failed read, not a yard with nothing in it: the places are not wiped.
    if (list.length) keep(plan.kept)
    this.plan = plan
    const concrete = LIGHTS[this.hour].concrete
    // name -> where it stands and how it looks; the Depot first.
    const wanted = new Map([[this.depot, { key: this.depot, zone: 'depot', at: 0, look: 'build', red: false, centre: centreOf(0) }]])
    for (const s of list) {
      const quiet = s.id in plan.quiet
      const at = quiet ? plan.quiet[s.id] : plan.build[s.id]
      wanted.set(s.name, { key: s.id, zone: quiet ? 'quiet' : 'build', at, look: s.look || 'build', red: Boolean(s.red), state: s.state || '', care: s.care || 'build', centre: quiet ? lotCentreOf(at, plan.rings, plan.lot.rings) : centreOf(at) })
    }
    let moved = false
    const from = new Map()

    // Bays: built for what is new, moved or changed its look, taken down for what left.
    for (const [name, bay] of this.bays) {
      const w = wanted.get(name)
      if (w && w.zone === bay.zone && w.at === bay.at && w.look === bay.look && w.red === bay.red && w.centre.x === bay.home.x && w.centre.z === bay.home.z) {
        Object.assign(bay, { state: w.state, care: w.care })
        continue
      }
      // A bay that only changed zones glides from where it stood.
      if (w) from.set(name, bay.group.position.clone())
      this._drop(bay.group)
      this.bays.delete(name)
      moved = true
    }
    for (const [name, w] of wanted) {
      if (this.bays.has(name)) continue
      const depot = name === this.depot
      // A bay's paint is its own: from its place in the build rings, or from its key in the lot.
      const paint = depot ? DEPOT_PAINT : BAY_PAINTS[(w.zone === 'build' ? w.at - 1 : hashOf(w.key)) % BAY_PAINTS.length]
      const group = buildBay({ name, paint, concrete, depot, look: w.look, red: w.red })
      group.position.set(w.centre.x, 0, w.centre.z)
      this.stage.scene.add(group)
      const bay = {
        name, key: w.key, zone: w.zone, at: w.at, look: w.look, red: w.red, state: w.state, care: w.care, group, depot,
        shelved: w.look === 'parked',
        quiet: w.zone === 'quiet',
        paint,
        accent: parseInt(paint.slice(1), 16),
        home: { x: w.centre.x, z: w.centre.z },
        middle: new THREE.Vector3(w.centre.x, 0, w.centre.z),
        corners: cornersOf(w.centre, BAY_RADIUS).map((c) => new THREE.Vector3(c.x, DECK_TOP, c.z)),
      }
      this.bays.set(name, bay)
      const was = from.get(name)
      if (was && (was.x !== w.centre.x || was.z !== w.centre.z) && !stillPlease()) this._glide(bay, was)
      moved = true
    }

    // The gate beyond the last ring, the quiet lot's ground, and the things standing about between the bays.
    const rings = plan.rings
    if (moved || !this.gate) {
      if (this.gate) this._drop(this.gate)
      const g = gateAt(rings)
      this.gate = buildGate(concrete)
      this.gate.position.set(g.x, 0, g.z)
      this.stage.scene.add(this.gate)
      this.gateAnchor = this.gate.userData.plate.clone().add(this.gate.position)
      this._lot(plan, concrete)
      this._dress(new Set(Object.values(plan.build)), rings, plan)
    }

    // The crew: each in the bay of its job, the rest at the Depot. Nobody walks to a quiet bay unless a job of its
    // there is running.
    const byBay = new Map()
    for (const bot of view.crew) {
      if (!bot.crew) continue
      const bay = this.bays.get(bot.project)
      const state = stateOf(bot.crew)
      const home = bay && (!bay.quiet || state === 'building' || state === 'checking') ? bot.project : this.depot
      if (!byBay.has(home)) byBay.set(home, [])
      byBay.get(home).push(bot)
    }
    const seen = new Set()
    for (const [home, bots] of byBay) {
      const bay = this.bays.get(home)
      bots.sort((a, b) => String(a.id).localeCompare(String(b.id)))
      bots.forEach((bot, n) => {
        seen.add(bot.id)
        const spec = specOf(bot.crew)
        const state = stateOf(bot.crew)
        const key = JSON.stringify([spec, state])
        let robot = this.robots.get(bot.id)
        // Where it stood before, so a bot that changes bays walks there rather than jumping.
        const was = robot ? robot.base.clone() : null
        if (robot && robot.key !== key) { this._drop(robot.group); robot = null }
        if (!robot) {
          const group = buildRobot(spec, state)
          group.scale.setScalar(ROBOT_SCALE)
          group.rotation.order = 'YXZ'
          this.stage.scene.add(group)
          robot = { id: bot.id, key, group, state, phase: phaseOf(bot.id), base: new THREE.Vector3(), beat: -1 }
          this.robots.set(bot.id, robot)
        }
        const spot = standAt(n, bots.length)
        const to = { x: bay.home.x + spot.x, z: bay.home.z + spot.z }
        // A bot at work faces the bay's middle; one with nothing to do faces out toward the viewer's side.
        robot.facing = state === 'building' || state === 'checking' ? spot.facing + Math.PI : spot.facing * 0.25
        if (was && Math.hypot(was.x - to.x, was.z - to.z) > 1.5 && this.motion?.on) {
          robot.walk = walkOf(was, to)
          robot.walked = 0
          robot.base.set(was.x, DECK_TOP, was.z)
        } else {
          robot.walk = null
          robot.base.set(to.x, DECK_TOP, to.z)
        }
        robot.target = to
        robot.group.position.copy(robot.base)
        robot.group.rotation.set(0, robot.walk ? robot.walk.facing : robot.facing, 0)
        robot.thread = bot
        // The name under a bot follows where it stands or walks, not its bob.
        robot.pos = robot.base
        robot.top = robot.group.userData.top.y * ROBOT_SCALE
      })
    }
    for (const [id, robot] of this.robots) {
      if (seen.has(id)) continue
      this._drop(robot.group)
      this.robots.delete(id)
    }
    this._showMinis(view, new Set([...this.bays.values()].filter((b) => b.quiet).map((b) => b.name)))
    // At night each worked bay glows in its paint (a watch bay in its beacon's), the Depot in plain white light; a
    // kept, frozen or parked bay stays dark.
    if (moved) {
      this.ground.glows([...this.bays.values()].filter((b) => b.look === 'build' || b.look === 'watch')
        .map((b) => ({ x: b.home.x, z: b.home.z, paint: b.depot ? '#c9d2e0' : b.look === 'watch' ? (b.red ? BEACON.red : BEACON.ok) : b.paint })))
      this._sweeps()
    }
    // Where a bot is at work, its bay's ground glows softly while the yard moves.
    if (this.effects) {
      const worked = new Set([...this.robots.values()].filter((r) => r.state === 'building' || r.state === 'checking').map((r) => r.thread?.project))
      this.effects.glowAt([...this.bays.values()].filter((b) => worked.has(b.name) && !b.depot).map((b) => ({ key: b.name, x: b.home.x, z: b.home.z, paint: b.paint || '#ffffff' })))
      this.effects.reach(this.extent())
    }
    this._reshade()
    this.motion?.start()
    return moved
  }

  /** How high the ground is at a point: a bay's deck, or the asphalt between them. */
  _floor(x, z) {
    for (const bay of this.bays.values()) if (Math.hypot(x - bay.home.x, z - bay.home.z) < BAY_RADIUS - 0.2) return DECK_TOP
    return 0.02
  }

  /** One tick of the clock: every bot walks or does what its state does, and the lights and weather move. */
  live(t, dt) {
    let walking = false
    for (const r of this.robots.values()) {
      const g = r.group
      if (r.walk) {
        r.walked += dt
        const at = stepOf(r.walk, r.walked, (x, z) => this._floor(x, z))
        r.base.set(at.x, DECK_TOP, at.z)
        g.position.set(at.x, at.y, at.z)
        g.rotation.set(0, r.walk.facing, 0)
        walking = true
        if (at.done) {
          r.walk = null
          r.base.set(r.target.x, DECK_TOP, r.target.z)
        }
        continue
      }
      const pose = poseOf(r.state, t, r.phase)
      g.position.set(r.base.x, r.base.y + pose.y, r.base.z)
      g.rotation.set(pose.tip, r.facing + pose.turn, pose.roll)
      // A blow lands each time the hammer's count goes up: sparks where it strikes, in front of the bot.
      if (pose.beat >= 0 && pose.beat !== r.beat) {
        if (r.beat >= 0 && this.effects) this.effects.burst(r.base.x + Math.sin(r.facing) * 1.1, DECK_TOP + 0.45, r.base.z + Math.cos(r.facing) * 1.1)
        r.beat = pose.beat
      }
    }
    this.effects?.step(t, dt, this.hour)
    // Shadows are kept, not drawn each picture; a walking bot's shadow follows it a few times a second.
    if (walking && this.stage.renderer && (this._shade = (this._shade || 0) + dt) > 0.12) {
      this._shade = 0
      this.stage.renderer.shadowMap.needsUpdate = true
    }
  }

  /** The clock stopped: every bot stands where the yard put it, and the lights and weather are put away. */
  rest() {
    for (const r of this.robots.values()) {
      if (r.walk) { r.walk = null; r.base.set(r.target.x, DECK_TOP, r.target.z) }
      r.group.position.copy(r.base)
      r.group.rotation.set(0, r.facing, 0)
    }
    this.effects?.rest()
    this._reshade()
  }

  /** A bay that changed zones glides from its old place to its new one, once; its signs follow it. */
  _glide(bay, was) {
    const to = new THREE.Vector3(bay.home.x, 0, bay.home.z)
    const start = was.clone()
    bay.group.position.copy(start)
    let t = 0
    const offsets = bay.corners.map((c) => c.clone().sub(to))
    const step = (dt) => {
      if (!this.bays.has(bay.name) || this.bays.get(bay.name) !== bay) { this.stage.steps.delete(step); return false }
      t = Math.min(1, t + dt / GLIDE)
      const k = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
      bay.group.position.lerpVectors(start, to, k)
      bay.middle.copy(bay.group.position)
      bay.corners.forEach((c, i) => c.copy(bay.group.position).add(offsets[i]).setY(DECK_TOP))
      if (t >= 1) { this.stage.steps.delete(step); this._reshade(); return false }
      if (this.stage.renderer) this.stage.renderer.shadowMap.needsUpdate = true
      return true
    }
    this.stage.steps?.add(step)
  }

  /**
   * The watch bays' lights turn slowly round their posts: a step every SWEEP_MS while any watch bay stands and the
   * yard is shown, nothing at all otherwise. Someone who asked for less motion sees them standing still.
   */
  _sweeps() {
    const sweeps = [...this.bays.values()].map((b) => b.group.userData.sweep).filter(Boolean)
    clearInterval(this._sweepTimer)
    this._sweepTimer = null
    if (!sweeps.length || stillPlease() || typeof window === 'undefined') return
    let last = performance.now()
    this._sweepTimer = setInterval(() => {
      if (this.stage.paused || document.hidden) { last = performance.now(); return }
      const now = performance.now()
      const turn = ((now - last) / 1000) * SWEEP_TURN
      last = now
      for (const s of sweeps) s.rotation.y -= turn
      this.stage.redraw()
    }, SWEEP_MS)
  }

  /** The quiet lot's ground: a darker pad under its bays, its edge painted, and its name on a sign (drawn on the page). */
  _lot(plan, concrete) {
    if (this.lot) { this._drop(this.lot); this.lot = null }
    this.lotAnchor = null
    if (!plan.lot.centre) return
    const c = plan.lot.centre
    const r = plan.lot.reach + 3.2
    const kit = new Kit()
    kit.rod(r, r, 0.04, '#4b5058', [0, 0.02, 0], [0, Math.PI / 6, 0], 6)
    // The painted kerb: a dashed line round its edge.
    // Its corners point east and west, as the lot's honeycomb does, so the bays at its ends sit in its corners.
    const corners = Array.from({ length: 6 }, (_, k) => ({ x: (r - 0.5) * Math.cos((k * Math.PI) / 3), z: (r - 0.5) * Math.sin((k * Math.PI) / 3) }))
    for (let k = 0; k < 6; k++) {
      const a = corners[k], b = corners[(k + 1) % 6]
      for (let d = 0; d < 8; d += 2) {
        const p = (d + 0.5) / 8, q = (d + 1.5) / 8
        const x0 = a.x + (b.x - a.x) * p, z0 = a.z + (b.z - a.z) * p, x1 = a.x + (b.x - a.x) * q, z1 = a.z + (b.z - a.z) * q
        kit.box(Math.hypot(x1 - x0, z1 - z0), 0.02, 0.28, '#d8d2bf', [(x0 + x1) / 2, 0.05, (z0 + z1) / 2], [0, Math.atan2(x1 - x0, z1 - z0) + Math.PI / 2, 0])
      }
    }
    const mesh = new THREE.Mesh(kit.weld(), painted())
    mesh.receiveShadow = true
    const group = new THREE.Group()
    group.add(mesh)
    group.position.set(c.x, 0, c.z)
    group.userData.dispose = () => mesh.geometry.dispose()
    this.stage.scene.add(group)
    this.lot = group
    // The sign stands at the lot's corner nearest the viewer, on the lane toward the Depot, clear of the bays' own signs.
    this.lotAnchor = new THREE.Vector3(c.x + (r + 1) * 0.5, 0.4, c.z + (r + 1) * 0.866)
  }

  /**
   * A small copy of each bot that works in two or more projects, in each of its other bays: the
   * bot's own colour, hat and gear, a thin ring on the ground to show it is a copy. Built again only when the look or state changes.
   */
  _showMinis(view, shelf) {
    const plan = planMinis(view.crew.filter((b) => b.crew), { depot: this.depot, bays: this.bays.keys(), shelved: shelf })
    const byId = new Map(view.crew.map((b) => [b.id, b]))
    const seen = new Set()
    for (const { id, project, n } of plan) {
      const bot = byId.get(id)
      const bay = this.bays.get(project)
      const spec = specOf(bot.crew)
      const state = stateOf(bot.crew)
      const key = `${JSON.stringify([spec, state])}@${project}`
      const name = `${id}@${project}`
      seen.add(name)
      let mini = this.minis.get(name)
      if (mini && mini.key !== key) { this._drop(mini.group); mini = null }
      if (!mini) {
        const robot = buildRobot(spec, state)
        robot.scale.setScalar(ROBOT_SCALE * MINI_SCALE)
        const ring = new Kit().ring(0.62, 0.035, '#f2f4f6', [0, 0.04, 0])
        const band = new THREE.Mesh(ring.weld(), lit())
        const group = new THREE.Group()
        group.add(robot, band)
        group.userData.dispose = () => { robot.userData.dispose?.(); band.geometry.dispose() }
        this.stage.scene.add(group)
        mini = { id, project, key, group }
        this.minis.set(name, mini)
      }
      const spot = miniAt(n)
      mini.group.position.set(bay.middle.x + spot.x, DECK_TOP, bay.middle.z + spot.z)
      // A mini at work faces the bay's middle.
      mini.group.rotation.y = state === 'building' || state === 'checking' ? Math.atan2(-spot.x, -spot.z) : 0
    }
    for (const [name, mini] of this.minis) {
      if (seen.has(name)) continue
      this._drop(mini.group)
      this.minis.delete(name)
    }
  }

  /** Free ground round the bays gets something standing on it; the lane to the gate stays clear. */
  _dress(taken, rings, plan) {
    const spots = []
    const lot = plan?.lot?.centre
    const all = places(rings + 1)
    const used = new Set([...taken].map((at) => `${all[at]?.a},${all[at]?.b}`))
    const gate = gateAt(rings)
    for (const p of all) {
      if (used.has(`${p.a},${p.b}`) || p.ring === 0) continue
      const c = centreOf(p)
      if (Math.abs(c.x - gate.x) < BAY_STEP * 0.6 && c.z < 0) continue
      // The quiet lot stays clear: nothing stands about in it.
      if (lot && Math.hypot(c.x - lot.x, c.z - lot.z) < plan.lot.reach + BAY_STEP * 0.6) continue
      // A free place gets two things, off its middle, so they sit in the lanes between bays.
      spots.push({ x: c.x - 3.2, z: c.z + 2.2, key: `${p.a},${p.b},1` }, { x: c.x + 3.6, z: c.z - 2.6, key: `${p.a},${p.b},2` })
    }
    // The ground is dressed and lit as far as the yard reaches, the quiet lot included.
    const lotFar = lot ? Math.hypot(lot.x, lot.z) + plan.lot.reach : 0
    this.ground.dress(spots, Math.max((rings + 1.5) * BAY_STEP, lotFar + BAY_STEP * 0.5))
  }

  /** Every point the whole yard should show: the bays' corners and the gate. */
  extent() {
    const out = []
    for (const bay of this.bays.values()) out.push(...bay.corners)
    if (this.gateAnchor) out.push(this.gateAnchor)
    if (this.lotAnchor) out.push(this.lotAnchor)
    return out
  }

  /** The bays in a list, for the signs over them. */
  get plotOrder() { return [...this.bays.values()].filter((b) => !b.hidden) }

  /** The robots in a list, shaped for the names placed under them. */
  get agents() {
    return [...this.robots.values()].map((r) => r.tagged ||= { id: r.id, get thread() { return r.thread }, get pos() { return r.pos }, scale: ROBOT_SCALE, state: 'here', robot: r })
  }

  /** The robot under a ray, if any. */
  pick(ray) {
    let best = null
    let near = Infinity
    const box = new THREE.Box3()
    const hit = new THREE.Vector3()
    for (const robot of this.robots.values()) {
      box.setFromCenterAndSize(new THREE.Vector3(robot.pos.x, robot.pos.y + robot.top / 2, robot.pos.z), new THREE.Vector3(1.3 * ROBOT_SCALE, robot.top, 1.3 * ROBOT_SCALE))
      if (!ray.ray.intersectBox(box, hit)) continue
      const d = hit.distanceTo(ray.ray.origin)
      if (d < near) { near = d; best = robot }
    }
    return best
  }

  /** The bay under a ground point. */
  bayAt(point) {
    for (const bay of this.bays.values()) if (Math.hypot(point.x - bay.middle.x, point.z - bay.middle.z) < BAY_RADIUS) return bay
    return null
  }

  _drop(group) {
    this.stage.scene.remove(group)
    group.userData.dispose?.()
  }
}

/** A small steady number from a key, for a lot bay's paint. */
function hashOf(key) {
  let h = 7
  for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h
}
