import * as THREE from 'three'
import { QUALITIES } from './settings.js'

// The film-like curve: a fit of the ACES curve in one line of sums (K. Narkowicz), in place of three's own, which
// is two matrix products dearer for every pixel of the picture. Used by this renderer only: it is the one that
// asks for the custom curve.
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping( vec3 color ) {
	color *= toneMappingExposure;
	return saturate( ( color * ( 2.51 * color + 0.03 ) ) / ( color * ( 2.43 * color + 0.59 ) + 0.14 ) );
}`,
)

/**
 * The picture: one canvas, one scene, one camera, drawn only when something asks.
 *
 * There is no loop here. Whoever changes what is seen calls `redraw()`; the next animation frame
 * draws once. A helper that is still moving something (the camera gliding to a bay) says so from
 * its `step` and gets the frame after that too; the yard's own life is a clock of its own
 * (motion.js) that asks for a drawing on each of its ticks. After each drawing the `drawn`
 * listeners place whatever sits over the picture (signs, names).
 */
export class Stage {
  /**
   * @param {HTMLElement} holder the element the canvas fills
   * @param {import('./settings.js').MapSettings} settings
   */
  constructor(holder, settings) {
    this.holder = holder
    this.settings = settings
    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(32, 1, 1, 900)
    this.size = { w: 1, h: 1 }
    this.steps = new Set()
    this.drawn = new Set()
    this.frames = 0
    this._asked = false
    this._last = 0
    this._make()
    // A soft shade round the picture's edge, drawn by the page once: it holds the eye on the yard.
    if (typeof document !== 'undefined') {
      this.veil = document.createElement('div')
      this.veil.className = 'yard-veil'
      this.canvas.after(this.veil)
    }
    this._watch = new ResizeObserver(() => this._fit())
    this._watch.observe(holder)
    this._fit()
    settings.watch((name) => { if (name === 'quality') this._make() })
  }

  /** The renderer is made again when the picture quality changes: smoothing is fixed at its birth. */
  _make() {
    const quality = QUALITIES[this.settings.get('quality')]
    const old = this.renderer
    const canvas = document.createElement('canvas')
    canvas.className = 'yard-canvas'
    canvas.setAttribute('role', 'region')
    canvas.setAttribute('aria-label', 'The yard: a bay for each project and the crew at work')
    canvas.tabIndex = 0
    if (this.air) canvas.style.background = this.air
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.smooth, powerPreference: 'high-performance' })
    // Light is added up in linear numbers and brought to the screen through a film-like curve, worked out by each
    // paint as it is drawn (no extra pass over the picture): bright faces roll off softly and never burn out.
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.CustomToneMapping
    renderer.toneMappingExposure = this.exposure ?? 1
    renderer.shadowMap.enabled = quality.shadows > 0
    renderer.shadowMap.type = THREE.PCFShadowMap
    // The sun's shadows fall on things that stand still, so they are drawn once and kept: only a
    // change in the yard (`reshade`) draws them again, never a turn of the camera.
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = true
    this.renderer = renderer
    this.canvas = canvas
    this.quality = quality
    if (old) {
      old.domElement.replaceWith(canvas)
      old.dispose()
      for (const remade of this.remade || []) remade(canvas)
    } else this.holder.prepend(canvas)
    this._fit()
  }

  /** Called with the new canvas whenever it is replaced, so input can move to it. */
  onCanvas(remade) {
    (this.remade ||= []).push(remade)
  }

  _fit() {
    if (!this.renderer) return
    const w = Math.max(1, this.holder.clientWidth)
    const h = Math.max(1, this.holder.clientHeight)
    this.size = { w, h }
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, this.quality.pixels))
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    for (const resized of this.resized || []) resized(this.size)
    this.redraw()
  }

  /** Called with `{ w, h }` after the picture's size changed. */
  onResize(resized) {
    (this.resized ||= []).push(resized)
  }

  /**
   * The picture's grade for the hour: the page's edge shade (light by day, deeper by night), and how much light the
   * film-like curve lets in.
   */
  grade(hour, exposure = 1, air = '') {
    if (this.veil) this.veil.dataset.hour = hour
    this.exposure = exposure
    if (this.renderer) this.renderer.toneMappingExposure = exposure
    // The canvas's own ground is the colour the yard fades into at its edge: should the browser ever fail to show
    // part of the picture (seen in a headless browser while a sheet's entrance animation is held), the page's
    // own ground colour shows there, not whatever lies behind the canvas.
    this.air = air || this.air
    if (this.canvas && this.air) this.canvas.style.background = this.air
  }

  /**
   * Stop drawing while another view is the home (the crew map), and draw once on coming back. Nothing
   * else changes: the yard keeps its data, so the switch back is instant.
   */
  pause(on) {
    this.paused = Boolean(on)
    this.canvas.style.display = on ? 'none' : ''
    if (!on) this.redraw()
  }

  /** Something in the yard was built, moved or relit: its shadows are drawn again with the next picture. */
  reshade() {
    this.renderer.shadowMap.needsUpdate = true
    this.redraw()
  }

  /** Ask for one drawing. Any number of asks before the next frame make one drawing. */
  redraw() {
    if (this._asked || this.paused) return
    this._asked = true
    requestAnimationFrame((now) => {
      this._asked = false
      const dt = Math.min(0.05, this._last ? (now - this._last) / 1000 : 0.016)
      this._last = now
      let moving = false
      for (const step of this.steps) moving = step(dt) || moving
      this.renderer.render(this.scene, this.camera)
      this.frames++
      for (const after of this.drawn) after()
      if (moving) this.redraw()
      else this._last = 0
    })
  }

  /** A world point as page pixels inside the picture, or null when it is behind the viewer. */
  toPage(point, out = {}) {
    const v = this._v || (this._v = new THREE.Vector3())
    v.set(point.x, point.y ?? 0, point.z).project(this.camera)
    if (v.z > 1 || v.z < -1) return null
    out.x = (v.x * 0.5 + 0.5) * this.size.w
    out.y = (-v.y * 0.5 + 0.5) * this.size.h
    return out
  }

  /** The picture as a PNG, drawn afresh so the buffer is still there to read. */
  picture() {
    this.renderer.render(this.scene, this.camera)
    return this.canvas.toDataURL('image/png')
  }
}
