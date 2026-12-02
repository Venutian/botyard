/**
 * The owner's Pace, as the engine reads it: at Stop no new bot run starts (the owner's chats still do).
 * The yard's pace tool (lib/throttle.mjs) is asked at most every 30 seconds; a failed read keeps the last answer.
 * (2 Dec: the owner pressed Stop and three runs started in the next four minutes.)
 */
import { throttleState } from '../lib/throttle.mjs'

export function paceReader({ read = throttleState, everyMs = 30_000 } = {}) {
  let at = -Infinity
  let stopped = false
  return async (now = Date.now()) => {
    if (now - at < everyMs) return stopped
    at = now
    try {
      const s = await read()
      stopped = Boolean(s?.configured) && s.now === 'stop'
    } catch { /* keep the last answer */ }
    return stopped
  }
}
