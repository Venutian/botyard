/**
 * How lively the yard is, and the one clock that moves it.
 *
 * The yard used to stand still and draw only when something changed. It now has a little life: bots
 * walk to their work, hammer, scan and idle; worked bays glow; clouds pass by day and fireflies drift
 * by night. All of it hangs on this clock, which is capped and backs off:
 * - "Lively" ticks 30 times a second, "Calm" 15, "Still" never (the yard is drawn on change, as before);
 * - after two minutes with no mouse or keys it drops to 10 a second, after fifteen to 4;
 * - it stops while the yard is not on screen (another home, a hidden tab) and for anyone who asked their
 *   system for less motion.
 * Measured on the demo yard: about 0.3 ms of GPU and 0.6 ms of script a frame at 1080p, so 30 a second
 * is about 2% of one core.
 *
 * `fpsFor` is plain numbers, so it is tested without a browser.
 */

export const MOTIONS = {
  lively: { name: 'Lively', fps: 30 },
  calm: { name: 'Calm', fps: 15 },
  still: { name: 'Still', fps: 0 },
}

/** No input this long: fewer ticks. */
export const IDLE_MS = 2 * 60 * 1000
/** No input this long: fewer still. */
export const ASLEEP_MS = 15 * 60 * 1000

/**
 * How many ticks a second the yard gets now.
 * @param {{ motion: string, reduced?: boolean, hidden?: boolean, paused?: boolean, idleMs?: number }} now
 */
export function fpsFor({ motion, reduced = false, hidden = false, paused = false, idleMs = 0 }) {
  const fps = (MOTIONS[motion] || MOTIONS.lively).fps
  if (!fps || reduced || hidden || paused) return 0
  if (idleMs >= ASLEEP_MS) return Math.min(fps, 4)
  if (idleMs >= IDLE_MS) return Math.min(fps, 10)
  return fps
}

/**
 * The clock. Parts are functions `(t, dt) => void` called on each tick with the seconds since the clock
 * started and since the last tick; after them the stage draws once.
 */
export class Motion {
  /**
   * @param {import('./stage.js').Stage} stage
   * @param {import('./settings.js').MapSettings} settings
   */
  constructor(stage, settings) {
    this.stage = stage
    this.settings = settings
    this.parts = new Set()
    /** Called when the clock stops, so whatever was mid-move settles where the yard put it. */
    this.rests = new Set()
    this.t = 0
    this.ticks = 0
    this._last = 0
    this._input = performance.now()
    this._frame = 0
    const woke = () => { const was = this.fps(); this._input = performance.now(); if (!was) this.start() }
    for (const kind of ['pointermove', 'pointerdown', 'wheel', 'keydown']) addEventListener(kind, woke, { passive: true })
    document.addEventListener('visibilitychange', () => this.start())
    this._reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
    this._reduced?.addEventListener?.('change', () => this.start())
    settings.watch((name) => { if (name === 'motion') this.start() })
  }

  /** Ticks a second now. */
  fps() {
    return fpsFor({
      motion: this.settings.get('motion'),
      reduced: Boolean(this._reduced?.matches),
      hidden: document.hidden,
      paused: Boolean(this.stage.paused),
      idleMs: performance.now() - this._input,
    })
  }

  /** Whether anything moves at all: parts that would otherwise jump (a bot to its new bay) ask this. */
  get on() {
    return this.fps() > 0
  }

  /** Start ticking if the yard may move now; it stops by itself when it may not. */
  start() {
    if (this._frame || !this.fps()) return
    this._last = 0
    const tick = (now) => {
      const fps = this.fps()
      if (!fps) { this._frame = 0; this._last = 0; for (const rest of this.rests) rest(); this.stage.redraw(); return }
      this._frame = requestAnimationFrame(tick)
      if (this._last && now - this._last < 1000 / fps - 2) return
      const dt = this._last ? Math.min(0.25, (now - this._last) / 1000) : 1 / fps
      this._last = now
      this.t += dt
      this.ticks++
      for (const part of this.parts) part(this.t, dt)
      this.stage.redraw()
    }
    this._frame = requestAnimationFrame(tick)
  }
}
