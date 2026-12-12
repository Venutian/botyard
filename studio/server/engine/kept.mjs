/**
 * Answers kept until the store changes.
 *
 * The same question is asked of the engine many times between two writes: the phone's live line builds its
 * summary every three seconds, the page polls, forty helpers each read the same lists. On 11 December 2026 the
 * store was written about six times a minute while the attention feed, the badges, the live runs and the
 * request list were each worked out again for every one of those asks, and that was a fifth of the service's
 * processor time. An answer here is worked out once and kept as the JSON text that is sent, until anything is
 * written to the store, and never longer than `KEPT_MS`: some answers count from the clock (the last two days,
 * the last five hours), so a kept one is at most that much older than a fresh one.
 *
 * Only the read paths named in `KEPT_PATHS` are kept: lists that are the same for every caller and change
 * nothing by being read. A new path goes on the list only when both are true of it.
 */
import { storeStamp } from './read.mjs'

/** How long an answer is kept when nothing is written to the store. */
export const KEPT_MS = 10_000
const MOST_KEPT = 200

/** The read paths whose answers are kept, as the engine names them (no `/api`). */
export const KEPT_PATHS = [
  /^\/companies\/[^/]+\/(attention|sidebar-badges|dashboard|live-runs|job-counts|requests|heartbeat-runs|agents|projects|chats)$/,
  /^\/companies\/[^/]+\/costs\/[a-z-]+$/,
]
export const isKeptPath = (where) => KEPT_PATHS.some((pattern) => pattern.test(where))

const keptBy = new WeakMap()
const counts = { asked: 0, kept: 0 }

/**
 * The text for `key`: the kept one while the store has not changed and it is younger than `maxAgeMs`,
 * else what `make()` gives now (a string, or null for an answer that is not to be kept).
 */
export function keptText(store, key, make, { now = Date.now(), maxAgeMs = KEPT_MS } = {}) {
  const stamp = storeStamp(store)
  let kept = keptBy.get(store)
  if (!kept || kept.stamp !== stamp) keptBy.set(store, kept = { stamp, texts: new Map() })
  counts.asked += 1
  const had = kept.texts.get(key)
  if (had && Math.abs(now - had.at) <= maxAgeMs) { counts.kept += 1; return had.text }
  const text = make()
  if (typeof text !== 'string') return null
  // Making the answer may itself have written (it should not): the answer is then kept under the store as it is now.
  const after = storeStamp(store)
  if (after !== stamp) keptBy.set(store, kept = { stamp: after, texts: new Map() })
  kept.texts.delete(key)
  if (kept.texts.size >= MOST_KEPT) kept.texts.delete(kept.texts.keys().next().value)
  kept.texts.set(key, { text, at: now })
  return text
}

/** How many asks of a kept path there were, and how many were answered from the kept text: for the health page. */
export const keptCounts = () => ({ ...counts })

/** An answer that is JSON text already: sent as it is, read into an object only by a caller that asks for `body`. */
export function textAnswer(status, text) {
  let read
  return { status, text, get body() { return read === undefined ? (read = JSON.parse(text)) : read } }
}
