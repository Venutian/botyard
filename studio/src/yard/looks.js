/**
 * The words for a quiet bay on the yard (lib/standing.mjs gives each project its look): the tag on its board, and the
 * quiet lot's key. Plain strings, so they are tested without a browser.
 */

/** The quiet lot's key: each look a quiet bay can have, its word and what it means. */
export const LOT_KEYS = [
  ['watch', 'Watch', 'A light sweeps round it: a script checks it every few days, with no AI. Red when the check fails.'],
  ['keep', 'Keep', 'Lights low: done, fixed only when you ask.'],
  ['frozen', 'Frozen', 'Frosted over: nothing runs here.'],
  ['parked', 'Parked', 'Greyed and shuttered: shelved, paused or finished.'],
]

/** A quiet bay's tag: its class, its word and what it means. */
export function quietTag(plot) {
  if (plot.look === 'watch') {
    return plot.red ? ['red', 'CHECK RED', 'At Watch, and its script check fails: a job is opened for it'] : ['watch', 'WATCH', 'At Watch: a script checks it every few days, with no AI']
  }
  if (plot.look === 'keep') return ['keep', 'KEEP', 'At Keep: done, fixed only when you ask']
  if (plot.look === 'frozen') return ['frozen', '\u2744 FROZEN', 'Frozen: nothing runs here']
  if (plot.state === 'shelved') return ['parked', '\u{1F512} SHELVED', 'On the shelf: nothing is given out here until you take it off']
  if (plot.state === 'finished') return ['parked', 'FINISHED', 'Finished: nothing is planned for it']
  return ['parked', 'PARKED', 'Parked: nothing is planned for it']
}
