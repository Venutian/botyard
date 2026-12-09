import * as THREE from 'three'
import { CLOUD_PARS, Kit, PAINT, lit, painted } from '../robots/kit.js'
import { shade } from '../robots/look.js'
import { BAY_RADIUS, BAY_STEP } from './layout.js'

/**
 * The yard's ground and light: paving laid in the same honeycomb the bays stand on, the air the
 * ground fades into at its edge (the page's own ground colour, so the yard sits in the page with no
 * seam), the sun or the floodlights, and the few things that stand about and frame the yard
 * (containers, pallets, cable reels, light masts, painted marks). Day and night are the same yard
 * in two lights; nothing here moves.
 */

export const LIGHTS = {
  // A clear morning: a warm sun from the left and a little in front, the cool sky filling the shade and
  // warm light thrown back up off the ground, so every box shows three tones. Shadows fall to the right as
  // the yard is first seen, clear of the names that stand under the bots. Shade reads blue-grey.
  day: {
    sky: '#e9ecf0',
    ground: '#9097a2', lot: 0.85, joint: 0.84,
    hemi: ['#dfe9f8', '#b3a999', 1.6], sun: ['#fff0dc', 2.75], sunFrom: [-0.56, 0.95, 0.74],
    concrete: '#e4e1da', mark: '#d3d7dd', lampPool: 0, bayGlow: 0,
    rim: ['#d6e4f7', 0.16], wear: 0.7, exposure: 0.92,
  },
  // Moonlight from the viewer's side so faces still read, a deep blue-graphite ground, the
  // floodlights pooled warm on it and each worked bay lit by its own lamp and edged in its paint.
  night: {
    sky: '#0d1015',
    ground: '#5b6068', lot: 0.72, joint: 1.22,
    hemi: ['#7c89a8', '#191c23', 1.08], sun: ['#cdd7f2', 1.22], sunFrom: [0.42, 1, 0.55],
    concrete: '#747a83', mark: '#6c737e', lampPool: 0.5, bayGlow: 0.36,
    rim: ['#8296c4', 0.34], wear: 0.6, exposure: 0.92,
  },
}

/** Paints of what stands about the yard: few and quiet, so they frame the bays and never compete with them. */
const CRATES = ['#5d6c7f', '#7c9796', '#cbbd9f', '#474f5b']
const WOOD = '#b79f7e'
const STEEL = '#59616c'
const STEEL_DARK = '#2b3038'
/** How far past a zone's edge the ground takes to fade into the air. */
const FADE = BAY_STEP * 1.9
const UP = new THREE.Vector3(0, 1, 0)

/** What the ground's own shader is told: the quiet lot's cells and how the joints are drawn. */
const GROUND = {
  // The lot's middle in cells (x, z), how many rings it has, and how much of the light its ground keeps (1: no lot).
  uLot: { value: new THREE.Vector4(0, 0, 0, 1) },
  // A joint's half width in yard units, and what its paint keeps of the slab's light.
  uJoint: { value: new THREE.Vector2(0.07, 0.86) },
}

/**
 * The paving: one flat material that works the honeycomb out for each pixel, so the joints are crisp
 * from any distance and cost no texture. Each slab is the cell a bay could stand in; a slab's tone
 * differs a hair from its neighbour's, the middle of the yard is a touch lighter, the quiet lot's
 * cells are a shade darker, and at its edge the ground fades into the air.
 */
function paving() {
  const material = new THREE.MeshLambertMaterial({ color: '#ffffff' })
  const step = BAY_STEP.toFixed(3)
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, PAINT, GROUND)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec4 uLot;
uniform vec2 uJoint;
uniform vec3 uHaze;
uniform vec4 uZoneA;
uniform vec4 uZoneB;
float yardFar;${CLOUD_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  // Which cell of the honeycomb this point lies in, and how far it is from the cell's edge.
  vec2 p = vWorld.xz / ${step};
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 hc = floor(vec4(p, p - vec2(0.5, 0.8660254)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - hc.xy * s, p - (hc.zw + 0.5) * s);
  bool first = dot(h.xy, h.xy) < dot(h.zw, h.zw);
  vec2 local = abs(first ? h.xy : h.zw);
  vec2 cell = first ? hc.xy * s : (hc.zw + 0.5) * s;
  float edge = (0.5 - max(local.x, local.x * 0.5 + local.y * 0.8660254)) * ${step};
  float aa = max(fwidth(edge), 1e-4);
  float joint = saturate((uJoint.x - edge) / aa * 0.5 + 0.5) * min(1.0, 2.5 * uJoint.x / aa);
  float tone = fract(cell.x * 0.731 + cell.y * 0.417);
  // How far out from the yard's middle: it is a touch lighter there, as if the light pooled.
  yardFar = distance(vWorld.xz, uZoneA.xy);
  float lightness = 0.955 + 0.045 * tone + 0.05 * saturate(1.0 - yardFar / uZoneA.z);
  // The quiet lot, when there is one: the cells within its rings of its middle are a shade darker.
  if (uLot.w < 1.0) {
    vec2 d = cell - uLot.xy;
    float row = d.y / 0.8660254;
    float col = d.x - row * 0.5;
    if (max(max(abs(col), abs(row)), abs(col + row)) < uLot.z + 0.5) lightness *= uLot.w;
  }
  diffuseColor.rgb *= lightness * mix(1.0, uJoint.y, joint);
}`)
      .replace('#include <envmap_fragment>', '#include <envmap_fragment>\noutgoingLight *= yardCloud(vWorld.xz);')
      .replace('#include <fog_fragment>', `#include <fog_fragment>
{
  // The air: none inside the build rings or the quiet lot, all of it a little way past them.
  float air = smoothstep(uZoneA.z, uZoneA.w, yardFar);
  if (uZoneB.w > 0.0) air = min(air, smoothstep(uZoneB.z, uZoneB.w, distance(vWorld.xz, uZoneB.xy)));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, air);
  // A grain too fine to see, so the slow fade into the air shows no steps, least of all in the dark.
  gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}`)
  }
  return material
}

let soft = null
/** A soft round spot, drawn once: the shadow a thing lays where it meets the ground, and a lamp's pool of light. */
function softTexture() {
  if (soft) return soft
  const n = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = n
  const g = canvas.getContext('2d')
  const fade = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2)
  fade.addColorStop(0, 'rgba(255,255,255,1)')
  fade.addColorStop(0.45, 'rgba(255,255,255,0.5)')
  fade.addColorStop(0.75, 'rgba(255,255,255,0.14)')
  fade.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = fade
  g.fillRect(0, 0, n, n)
  soft = new THREE.CanvasTexture(canvas)
  // It is only ever drawn large and soft, so the plainest reading of it will do.
  soft.generateMipmaps = false
  soft.minFilter = THREE.LinearFilter
  return soft
}

let skirt = null
/**
 * The shade round a bay's pad where it meets the ground: a six-sided band, dark at the pad's edge
 * and gone a little way out. One shape for every bay.
 */
function skirtShape() {
  if (skirt) return skirt
  const rings = [[BAY_RADIUS - 0.4, 0.3], [BAY_RADIUS + 0.5, 0.13], [BAY_RADIUS + 2.3, 0]]
  const position = [], colour = [], index = []
  for (const [r, a] of rings) {
    for (let k = 0; k < 6; k++) {
      position.push(r * Math.sin((k * Math.PI) / 3), 0, r * Math.cos((k * Math.PI) / 3))
      colour.push(0, 0, 0, a)
    }
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let k = 0; k < 6; k++) {
      const a = ring * 6 + k, b = ring * 6 + ((k + 1) % 6), c = a + 6, d = b + 6
      index.push(a, c, b, b, c, d)
    }
  }
  skirt = new THREE.BufferGeometry()
  skirt.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  skirt.setAttribute('color', new THREE.Float32BufferAttribute(colour, 4))
  skirt.setIndex(index)
  return skirt
}

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()
const _c = new THREE.Color()

export class Ground {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene
    this.group = new THREE.Group()
    this.group.name = 'ground'
    scene.add(this.group)

    const plane = new THREE.PlaneGeometry(1, 1)
    plane.rotateX(-Math.PI / 2)
    this.floor = new THREE.Mesh(plane, paving())
    this.floor.receiveShadow = true
    // The ground is drawn after everything standing on it, so the card never shades paving that a
    // bay or a container then covers.
    this.floor.renderOrder = 1
    this.group.add(this.floor)

    this.hemi = new THREE.HemisphereLight()
    this.sun = new THREE.DirectionalLight()
    this.sun.castShadow = true
    this.sun.shadow.bias = -0.0005
    this.sun.shadow.normalBias = 0.04
    // A wide soft edge costs nothing more: the same taps, spread further.
    this.sun.shadow.radius = 2.4
    scene.add(this.hemi, this.sun, this.sun.target)
    this.props = null
    /** Where the ground is clear before it fades into the air: the build rings, and the quiet lot when there is one. */
    this.zones = [{ x: 0, z: 0, r: BAY_STEP * 2.5 }]
    this._lay()
  }

  /** Dress the ground for day or night. */
  light(hour) {
    const l = LIGHTS[hour] || LIGHTS.day
    this.hour = hour
    this.scene.background = new THREE.Color(l.sky)
    this.scene.fog = null
    // The air's colour is given as the screen shows it, so the ground's edge is the page's own colour exactly.
    new THREE.Color(l.sky).getRGB(_c, THREE.SRGBColorSpace)
    PAINT.uHaze.value.set(_c.r, _c.g, _c.b)
    this.floor.material.color.set(l.ground)
    GROUND.uJoint.value.y = l.joint
    GROUND.uLot.value.w = this.lot ? l.lot : 1
    this.hemi.color.set(l.hemi[0])
    this.hemi.groundColor.set(l.hemi[1])
    this.hemi.intensity = l.hemi[2]
    this.sun.color.set(l.sun[0])
    this.sun.intensity = l.sun[1]
    if (this.pools) {
      this.pools.material.opacity = l.lampPool
      this.pools.visible = l.lampPool > 0
    }
    if (this.lensMaterial) this.lensMaterial.color.setScalar(hour === 'night' ? 1.7 : 0.82)
    if (this.glowMesh) {
      this.glowMesh.material.opacity = l.bayGlow
      this.glowMesh.visible = l.bayGlow > 0
    }
    // By night the ground is dark already: the shade round the pads would not be seen, so it is not drawn.
    if (this.shadeMesh) this.shadeMesh.visible = hour !== 'night'
    PAINT.uRim.value.set(l.rim[0]).multiplyScalar(l.rim[1])
    PAINT.uWear.value = l.wear
    this._aimSun()
  }

  /** The ground is laid as far as the zones reach and their fade, and the air is told where they are. */
  _lay() {
    const [a, b] = this.zones
    PAINT.uZoneA.value.set(a.x, a.z, a.r, a.r + FADE)
    PAINT.uZoneB.value.set(b ? b.x : 0, b ? b.z : 0, b ? b.r : 0, b ? b.r + FADE : 0)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const zone of this.zones) {
      const r = zone.r + FADE
      x0 = Math.min(x0, zone.x - r); x1 = Math.max(x1, zone.x + r)
      z0 = Math.min(z0, zone.z - r); z1 = Math.max(z1, zone.z + r)
    }
    this.floor.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2)
    this.floor.scale.set(x1 - x0, 1, z1 - z0)
    this.floor.updateMatrixWorld()
  }

  /** The sun is placed so its shadows cover exactly the ground in use, and no more. */
  _aimSun() {
    const l = LIGHTS[this.hour] || LIGHTS.day
    const from = _p.set(...l.sunFrom).normalize().clone()
    const along = from.clone().negate()
    const right = new THREE.Vector3().crossVectors(along, UP).normalize()
    const up = new THREE.Vector3().crossVectors(right, along)
    const flatUp = Math.hypot(up.x, up.z), flatAlong = Math.hypot(along.x, along.z)
    // What stands on the ground is at most this high.
    const high = 9
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (const zone of this.zones) {
      _s.set(zone.x, 0, zone.z)
      const mid = [_s.dot(right), _s.dot(up), _s.dot(along)]
      const half = [zone.r, zone.r * flatUp + high * Math.abs(up.y), zone.r * flatAlong + high * Math.abs(along.y)]
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], mid[k] - half[k]); hi[k] = Math.max(hi[k], mid[k] + half[k]) }
    }
    const mid = lo.map((v, k) => (v + hi[k]) / 2)
    const target = new THREE.Vector3().addScaledVector(right, mid[0]).addScaledVector(up, mid[1]).addScaledVector(along, mid[2])
    const deep = (hi[2] - lo[2]) / 2 + 20
    this.sun.target.position.copy(target)
    this.sun.position.copy(target).addScaledVector(from, deep)
    const cam = this.sun.shadow.camera
    cam.right = (hi[0] - lo[0]) / 2
    cam.left = -cam.right
    cam.top = (hi[1] - lo[1]) / 2
    cam.bottom = -cam.top
    cam.near = 1
    cam.far = deep * 2
    cam.updateProjectionMatrix()
  }

  /** How fine the sun's shadows are; 0 for none. */
  shadows(size) {
    this.sun.castShadow = size > 0
    if (size > 0 && this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size)
      this.sun.shadow.map?.dispose()
      this.sun.shadow.map = null
    }
  }

  /** Flat things laid on the ground or on a deck, many at once in one drawing: `{ x, y?, z, w, d?, turn?, colour? }` each. */
  _laid(old, list, material, order) {
    if (old) {
      this.group.remove(old)
      old.dispose()
    }
    if (!list.length || typeof document === 'undefined') return null
    this.quad ||= new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
    const mesh = new THREE.InstancedMesh(this.quad, material, list.length)
    list.forEach((it, i) => {
      _m.compose(_p.set(it.x, it.y ?? 0.03, it.z), _q.setFromAxisAngle(UP, it.turn || 0), _s.set(it.w, 1, it.d ?? it.w))
      mesh.setMatrixAt(i, _m)
      if (it.colour) mesh.setColorAt(i, _c.set(it.colour))
    })
    mesh.renderOrder = order
    this.group.add(mesh)
    return mesh
  }

  /**
   * The bays, told to the ground: a soft shade round each pad where it meets the paving, and by night a pool of
   * its lamp's light on the pad of each bay that is lit.
   * @param {{x:number,z:number}[]} pads every bay
   * @param {{x:number,z:number,paint:string}[]} lamps the bays whose lamp is lit, and its colour
   */
  bays(pads, lamps) {
    if (this.shadeMesh) {
      this.group.remove(this.shadeMesh)
      this.shadeMesh.dispose()
      this.shadeMesh = null
    }
    if (pads.length) {
      this.shadeMaterial ||= new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false })
      const mesh = new THREE.InstancedMesh(skirtShape(), this.shadeMaterial, pads.length)
      pads.forEach((b, i) => mesh.setMatrixAt(i, _m.makeTranslation(b.x, 0.02, b.z)))
      mesh.renderOrder = -3
      this.shadeMesh = mesh
      this.group.add(mesh)
    }
    this.glowMaterial ||= typeof document === 'undefined' ? null : new THREE.MeshBasicMaterial({ map: softTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })
    this.glowMesh = this._laid(this.glowMesh, lamps.map((b) => ({ x: b.x, y: 0.34, z: b.z, w: BAY_RADIUS * 1.9, colour: b.paint })), this.glowMaterial, -1)
    if (this.hour) this.light(this.hour)
  }

  /** A bay on the move takes the shade round its pad with it. */
  shadeAt(index, x, z) {
    if (!this.shadeMesh || index >= this.shadeMesh.count) return
    this.shadeMesh.setMatrixAt(index, _m.makeTranslation(x, 0.02, z))
    this.shadeMesh.instanceMatrix.needsUpdate = true
  }

  /**
   * The soft spot under each bot, so it stands on its deck even with shadows off: `{ x, y, z, r }` each. They are
   * one drawing however many bots there are, and are moved, not built again, as the bots walk.
   */
  spots(list) {
    if (typeof document === 'undefined') return
    if (!this.spotMesh || this.spotMesh.instanceMatrix.count < list.length) {
      if (this.spotMesh) { this.group.remove(this.spotMesh); this.spotMesh.dispose() }
      this.quad ||= new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
      this.spotMaterial ||= new THREE.MeshBasicMaterial({ map: softTexture(), color: '#0b0e14', transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false })
      this.spotMesh = new THREE.InstancedMesh(this.quad, this.spotMaterial, Math.max(16, list.length * 2))
      this.spotMesh.frustumCulled = false
      this.group.add(this.spotMesh)
    }
    const mesh = this.spotMesh
    for (let i = 0; i < list.length; i++) {
      const it = list[i]
      mesh.setMatrixAt(i, _m.compose(_p.set(it.x, it.y + 0.02, it.z), _q.identity(), _s.set(it.r * 2.3, 1, it.r * 1.9)))
    }
    mesh.count = list.length
    mesh.instanceMatrix.needsUpdate = true
  }

  /**
   * Stand things about the yard and paint its marks.
   * @param {{ things: {x:number,z:number,kind:string,turn:number,pick:number}[], masts: {x:number,z:number,turn:number}[],
   *   free: {x:number,z:number}[], lane: {x:number,z0:number,z1:number}|null, kerb: {x0:number,z0:number,x1:number,z1:number}[] }} what
   *   what stands in the free places round the yard, the light masts, the free places among the bays (marked out for
   *   the next project), the walk from the gate, and the quiet lot's edge
   * @param {{ build: {x:number,z:number,r:number}, lot: {x:number,z:number,r:number,rings:number}|null }} zones how far the ground reaches
   */
  dress({ things = [], masts = [], free = [], lane = null, kerb = [] }, zones) {
    this.zones = zones.lot ? [zones.build, zones.lot] : [zones.build]
    this.lot = zones.lot
    GROUND.uLot.value.set(zones.lot ? zones.lot.x / BAY_STEP : 0, zones.lot ? zones.lot.z / BAY_STEP : 0, zones.lot ? zones.lot.rings : 0, 1)
    this._lay()
    if (this.props) {
      this.group.remove(this.props)
      this.props.traverse((o) => { if (o.isMesh && !o.isInstancedMesh) o.geometry.dispose() })
    }
    const mark = (LIGHTS[this.hour] || LIGHTS.day).mark
    const solid = new Kit()
    const lenses = new Kit()
    lenses.joint = solid.joint
    const blobs = []
    for (const t of things) {
      solid.from([t.x, 0, t.z], [0, t.turn, 0], () => {
        if (t.kind === 'stack') stack(solid, t.pick)
        else if (t.kind === 'pallets') pallets(solid, t.pick)
        else reel(solid, t.pick)
      })
      const [w, d] = t.kind === 'stack' ? [9.4, 5.4] : t.kind === 'pallets' ? [6.2, 4.6] : [5.6, 4.2]
      blobs.push({ x: t.x, z: t.z, w, d, turn: t.turn })
    }
    for (const m of masts) {
      solid.from([m.x, 0, m.z], [0, m.turn, 0], () => mast(solid, lenses))
      blobs.push({ x: m.x, z: m.z, w: 2.6 })
    }
    for (const f of free) freePlace(solid, f, mark)
    if (lane) walk(solid, lane, mark)
    for (const k of kerb) dashes(solid, k, mark, 4, 0.2)

    this.props = new THREE.Group()
    this.props.name = 'yard-things'
    if (!solid.empty) {
      const mesh = new THREE.Mesh(solid.weld(), painted())
      mesh.castShadow = mesh.receiveShadow = true
      this.props.add(mesh)
    }
    if (!lenses.empty) {
      this.lensMaterial ||= lit().clone()
      this.props.add(new THREE.Mesh(lenses.weld(), this.lensMaterial))
    }
    this.group.add(this.props)
    if (typeof document !== 'undefined') {
      this.blobMaterial ||= new THREE.MeshBasicMaterial({ map: softTexture(), color: '#0b0e14', transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false })
      this.blobs = this._laid(this.blobs, blobs, this.blobMaterial, -3)
      this.poolMaterial ||= new THREE.MeshBasicMaterial({ map: softTexture(), color: '#ffca8c', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })
      this.pools = this._laid(this.pools, masts.map((m) => ({ x: m.x, z: m.z, w: 14.5 })), this.poolMaterial, -2)
    }
    if (this.hour) this.light(this.hour)
  }
}

// ── what stands about ────────────────────────────────────────────────────────────

/** One shipping container, standing on `y`. */
function container(kit, paint, y = 0) {
  const dark = shade(paint, -0.3)
  const pale = shade(paint, 0.09)
  kit.box(6, 2.4, 2.36, paint, [0, y + 1.26, 0])
  for (const z of [-1.2, 1.2]) {
    kit.box(6.06, 0.13, 0.1, dark, [0, y + 2.41, z])
    kit.box(6.06, 0.13, 0.1, dark, [0, y + 0.12, z])
    // The ribs of its sides: flat marks a touch paler, so the wall is not one blank face.
    for (let k = -3; k <= 3; k++) kit.box(0.36, 2.0, 0.04, pale, [k * 0.78, y + 1.26, z * 0.992])
  }
  for (const x of [-2.97, 2.97]) for (const z of [-1.14, 1.14]) kit.box(0.14, 2.42, 0.14, dark, [x, y + 1.26, z])
  // Its doors, at one end: the seam between them and a lock bar on each.
  kit.box(0.04, 2.1, 0.05, dark, [3.01, y + 1.26, 0])
  for (const z of [-0.52, 0.52]) kit.box(0.05, 2.04, 0.05, STEEL, [3.03, y + 1.26, z])
}

/** One to three containers, stacked and set side by side as its place says. */
function stack(kit, pick) {
  const paint = (k) => CRATES[(pick + k) % 3]
  const kind = (pick >> 4) % 4
  if (kind === 0) {
    container(kit, paint(0))
  } else if (kind === 1) {
    container(kit, paint(0))
    kit.from([0.5, 2.5, 0], [0, 0, 0], () => container(kit, paint(1)))
  } else if (kind === 2) {
    kit.from([0, 0, -1.35], [0, 0, 0], () => container(kit, paint(0)))
    kit.from([0.7, 0, 1.35], [0, 0, 0], () => container(kit, paint(2)))
  } else {
    kit.from([0, 0, -1.35], [0, 0, 0], () => container(kit, paint(0)))
    kit.from([0.4, 0, 1.35], [0, 0, 0], () => container(kit, paint(1)))
    kit.from([-0.4, 2.5, -1.35], [0, 0, 0], () => container(kit, paint(2)))
  }
}

/** Two pallets of boxes and a drum. */
function pallets(kit, pick) {
  const foot = shade(WOOD, -0.2)
  for (const [x, layers, n] of [[-1.05, 2, 0], [1.05, 1 + (pick % 2), 1]]) {
    for (const dz of [-0.58, 0, 0.58]) kit.box(1.6, 0.11, 0.17, foot, [x, 0.055, dz])
    kit.box(1.6, 0.06, 1.4, WOOD, [x, 0.14, 0])
    for (let k = 0; k < layers; k++) kit.box(1.34 - k * 0.22, 0.64, 1.14 - k * 0.18, CRATES[(pick + n + k) % 3], [x, 0.49 + k * 0.64, 0], [0, k * 0.14, 0])
  }
  kit.rod(0.36, 0.36, 0.92, CRATES[3], [0.25, 0.46, 1.5], null, 12)
  kit.rod(0.37, 0.37, 0.06, STEEL, [0.25, 0.7, 1.5], null, 12)
}

/** A cable reel on its chocks, and a smaller one lying beside it. */
function reel(kit, pick) {
  const cable = CRATES[pick % 2 ? 3 : 0]
  for (const s of [-1, 1]) kit.rod(1.05, 1.05, 0.1, WOOD, [0, 1.07, s * 0.44], [Math.PI / 2, 0, 0], 18)
  kit.rod(0.74, 0.74, 0.76, cable, [0, 1.07, 0], [Math.PI / 2, 0, 0], 14)
  kit.rod(0.15, 0.15, 1.06, STEEL_DARK, [0, 1.07, 0], [Math.PI / 2, 0, 0], 8)
  for (const s of [-1, 1]) kit.box(0.42, 0.16, 1.0, STEEL_DARK, [s * 0.72, 0.08, 0])
  kit.rod(0.72, 0.72, 0.09, WOOD, [2.15, 0.045, 0.25], null, 16)
  kit.rod(0.46, 0.46, 0.48, cable, [2.15, 0.33, 0.25], null, 12)
  kit.rod(0.72, 0.72, 0.09, WOOD, [2.15, 0.615, 0.25], null, 16)
}

/** A light mast: two lamp heads on a cross arm, their lenses lit. */
function mast(kit, lenses) {
  kit.rod(0.46, 0.52, 0.26, STEEL_DARK, [0, 0.13, 0], null, 8)
  kit.rod(0.085, 0.12, 5.7, STEEL, [0, 3.05, 0], null, 8)
  kit.box(1.9, 0.1, 0.14, STEEL_DARK, [0, 5.86, 0])
  for (const s of [-1, 1]) {
    kit.from([s * 0.76, 5.74, 0], [0, 0, s * -0.2], () => {
      kit.box(0.58, 0.2, 0.46, STEEL_DARK, [0, 0, 0])
      lenses.box(0.48, 0.035, 0.36, '#fff1cf', [0, -0.115, 0])
    })
  }
}

// ── painted marks ────────────────────────────────────────────────────────────────

/** A dashed line on the ground from one point to another: `count` dashes, each `wide` across. */
function dashes(kit, { x0, z0, x1, z1 }, paint, count, wide) {
  const dx = x1 - x0, dz = z1 - z0
  const turn = Math.atan2(dx, dz) + Math.PI / 2
  const len = Math.hypot(dx, dz)
  for (let k = 0; k < count; k++) {
    const t = (k + 0.5) / count
    kit.flat((len / count) * 0.56, wide, paint, [x0 + dx * t, 0.025, z0 + dz * t], [0, turn, 0])
  }
}

/** A free place among the bays, marked out for the next project: a bay's outline in dashes. */
function freePlace(kit, at, paint) {
  const r = BAY_RADIUS - 0.4
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3, b = ((k + 1) * Math.PI) / 3
    dashes(kit, { x0: at.x + r * Math.sin(a), z0: at.z + r * Math.cos(a), x1: at.x + r * Math.sin(b), z1: at.z + r * Math.cos(b) }, paint, 5, 0.16)
  }
}

/** The walk in from the gate: a line down each side and arrows pointing into the yard. */
function walk(kit, { x, z0, z1 }, paint) {
  const len = Math.abs(z1 - z0)
  if (len < 3) return
  for (const s of [-1, 1]) kit.flat(0.14, len, paint, [x + s * 1.5, 0.025, (z0 + z1) / 2])
  const arrows = Math.max(1, Math.floor(len / 5.5))
  for (let k = 0; k < arrows; k++) {
    const z = z0 + ((k + 0.5) / arrows) * (z1 - z0)
    for (const s of [-1, 1]) kit.flat(0.16, 1.1, paint, [x + s * 0.36, 0.025, z], [0, s * -0.72, 0])
  }
}
