/**
 * The computer's memory, as the engine reads it before it starts a run, and who holds the swap.
 *
 * Each run has a limit of its own (boundary.mjs), and all runs together have one (the runs' slice, boundary.mjs).
 * Neither knows what the rest of the computer is doing: a browser, a game, or a desktop program that leaked can fill
 * the memory and the swap, and a run started then pushes the computer into stalling. So no new run starts while the
 * memory is short. The wakes stay queued and start by themselves when it is back; the owner's chats are never held.
 *
 * "Short" is measured, not guessed from how full the swap is. A swap that is full of pages nobody has touched for
 * hours costs little; what hurts is no room left to give:
 *   - less memory available than the floor (2 GB or 8% of the memory, whichever is more);
 *   - swap nearly full (90%) and less than 15% of the memory available: nothing left to push out;
 *   - programs stalled on memory for 15% of the last ten seconds or more (the kernel's own pressure count).
 * Once holding, it lets go only with a quarter more room than the floor, so it does not flip on every turn.
 *
 * Linux only (/proc/meminfo, /proc/pressure/memory); elsewhere nothing is read and nothing is held.
 * Settings: `config/runs.json`, `"memory": { "hold": false }` switches the hold off; `minFreeGb`, `minFreeShare`,
 * `swapFullShare`, `minFreeShareSwapFull`, `stallPercent` move the lines.
 */
import fs from 'node:fs'
import path from 'node:path'

const GB = 1024 ** 3
export const DEFAULTS = { hold: true, minFreeGb: 2, minFreeShare: 0.08, swapFullShare: 0.9, minFreeShareSwapFull: 0.15, stallPercent: 15 }

const readFile = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }

/** /proc/meminfo's lines as bytes by name. */
export function parseMeminfo(text = '') {
  const out = {}
  for (const m of String(text).matchAll(/^(\w+):\s+(\d+)\s*kB/gm)) out[m[1]] = Number(m[2]) * 1024
  return out
}

/** The "full avg10" and "some avg60" of /proc/pressure/memory, in percent; 0 where the kernel does not count it. */
export function parsePressure(text = '') {
  const of = (kind, window) => Number(new RegExp(`^${kind} .*?avg${window}=([\\d.]+)`, 'm').exec(String(text))?.[1] || 0)
  return { full10: of('full', 10), some60: of('some', 60) }
}

/**
 * What the computer has now: `{ total, available, swapTotal, swapFree, full10, some60 }` in bytes and percent, or null
 * where it cannot be read (not Linux, no /proc).
 */
export function readMemory({ platform = process.platform, read = readFile } = {}) {
  if (platform !== 'linux') return null
  const m = parseMeminfo(read('/proc/meminfo'))
  if (!m.MemTotal) return null
  return { total: m.MemTotal, available: m.MemAvailable ?? m.MemFree ?? 0, swapTotal: m.SwapTotal || 0, swapFree: m.SwapFree || 0, ...parsePressure(read('/proc/pressure/memory')) }
}

const gb = (bytes) => `${(bytes / GB).toFixed(1)} GB`

/** The owner's lines for the hold (config/runs.json "memory"), over the defaults; anything odd keeps the default. */
export function memorySettings(settings = {}) {
  const own = settings?.memory && typeof settings.memory === 'object' ? settings.memory : {}
  const number = (name, low, high) => (Number.isFinite(Number(own[name])) && Number(own[name]) >= low && Number(own[name]) <= high && own[name] !== null && own[name] !== '' ? Number(own[name]) : DEFAULTS[name])
  return {
    hold: own.hold !== false,
    minFreeGb: number('minFreeGb', 0, 1024),
    minFreeShare: number('minFreeShare', 0, 0.9),
    swapFullShare: number('swapFullShare', 0.1, 1),
    minFreeShareSwapFull: number('minFreeShareSwapFull', 0, 0.9),
    stallPercent: number('stallPercent', 1, 100),
  }
}

/**
 * Why no new run should start now, or '' when the computer has room. `holding` is whether it was held a moment ago:
 * then a quarter more room is asked for before it lets go.
 */
export function memoryShort(now, settings = {}, holding = false) {
  if (!now) return ''
  const s = memorySettings(settings)
  if (!s.hold) return ''
  const more = holding ? 1.25 : 1
  const floor = Math.max(s.minFreeGb * GB, s.minFreeShare * now.total) * more
  const swapUsed = Math.max(0, now.swapTotal - now.swapFree)
  const room = `${gb(now.available)} of ${gb(now.total)} memory available`
  if (now.available < floor) return `${room}, under the ${gb(floor)} a new run needs left over`
  if (now.swapTotal > 0 && swapUsed / now.swapTotal >= s.swapFullShare && now.available < s.minFreeShareSwapFull * now.total * more) {
    return `the swap is full (${gb(swapUsed)} of ${gb(now.swapTotal)}) and only ${room}: there is nothing left to push out`
  }
  if (now.full10 >= s.stallPercent / more) return `programs stood still waiting for memory ${now.full10.toFixed(0)}% of the last ten seconds (${room})`
  return ''
}

/**
 * The reader the engine's turn asks: reads at most every `everyMs` (a turn is every second or so), remembers whether it
 * holds, and answers '' or the reason.
 */
export function memoryReader({ read = readMemory, settings = () => ({}), everyMs = 5000 } = {}) {
  let at = -Infinity
  let why = ''
  return (now = Date.now()) => {
    if (now - at < everyMs) return why
    at = now
    try { why = memoryShort(read(), settings(), Boolean(why)) } catch { why = '' }
    return why
  }
}

export const heldFile = (dataDir) => path.join(dataDir, 'memory-held.json')

/**
 * What the health page reads: written when the hold starts, changes its count or ends, never on every turn.
 * `{ since, why, waiting }` while held; `{ since: '', last: { from, until, why, most } }` after.
 */
export function noteMemoryHold(dataDir, { why = '', waiting = 0 } = {}, now = Date.now(), fsx = fs) {
  const file = heldFile(dataDir)
  let was = {}
  try { was = JSON.parse(fsx.readFileSync(file, 'utf8')) || {} } catch { was = {} }
  const iso = new Date(now).toISOString()
  let next
  if (why) {
    if (was.since && was.why === why && was.waiting === waiting) return was
    next = { since: was.since || iso, why, waiting, most: Math.max(Number(was.most) || 0, waiting), ...(was.last ? { last: was.last } : {}) }
  } else {
    if (!was.since) return was
    next = { since: '', last: { from: was.since, until: iso, why: was.why, most: Math.max(Number(was.most) || 0, Number(was.waiting) || 0) } }
  }
  try {
    const tmp = `${file}.${process.pid}.tmp`
    fsx.writeFileSync(tmp, JSON.stringify(next))
    fsx.renameSync(tmp, file)
  } catch { /* the hold itself still stands */ }
  return next
}

/**
 * Who holds the swap: the programs with the most of it, largest first, `[{ pid, name, swap, rss, unit }]`.
 * Read from /proc/<pid>/status (VmSwap) and /proc/<pid>/cgroup; a process that ends while it is read is passed over.
 * `unit` is the last part of its control group that names a service, a scope or a slice.
 */
export function swapHolders({ most = 5, least = 256 * 1024 ** 2, proc = '/proc', fsx = fs } = {}) {
  let pids = []
  try { pids = fsx.readdirSync(proc).filter((n) => /^\d+$/.test(n)) } catch { return [] }
  const found = []
  for (const pid of pids) {
    let status = ''
    try { status = fsx.readFileSync(path.join(proc, pid, 'status'), 'utf8') } catch { continue }
    const swap = Number(/^VmSwap:\s+(\d+)\s*kB/m.exec(status)?.[1] || 0) * 1024
    if (swap < least) continue
    let unit = ''
    try {
      const group = fsx.readFileSync(path.join(proc, pid, 'cgroup'), 'utf8').trim().split('\n').at(-1) || ''
      unit = group.split('/').filter((part) => /\.(service|scope|slice)$/.test(part)).at(-1) || ''
    } catch { /* gone, or not ours to read */ }
    found.push({ pid: Number(pid), name: /^Name:\s+(.+)$/m.exec(status)?.[1]?.trim() || pid, swap, rss: Number(/^VmRSS:\s+(\d+)\s*kB/m.exec(status)?.[1] || 0) * 1024, unit })
  }
  return found.sort((a, b) => b.swap - a.swap).slice(0, most)
}

/** Whether a control group's unit is the yard's own: a bot's run, a job it left running, or the service itself. */
export const yardUnit = (unit = '') => /^botyard[-.]/.test(String(unit))
