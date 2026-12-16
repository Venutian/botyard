/**
 * Two things the owner does to a card besides answering it, the same on the map and the phone:
 *
 *   snooze   set it aside until later (an hour, tomorrow at 9:00, Monday at 9:00), or bring it back. It leaves
 *            Needs you and the count until then, and its default answer waits for it (engine/write.mjs, snoozeCard).
 *   key      paste the key a key card asks for. Botyard writes it to `keys/<name>.key` in the home folder, readable
 *            by the owner alone, and then tells the engine only that it did: the key never goes to the engine, the
 *            job, a chat or a run. Not through the outside link (edge/README.md): Cloudflare can read what passes it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { EngineError, call } from './engine.mjs'
import { keysDir } from './home.mjs'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const MOST_KEY = 16_000
export const THROUGH_EDGE = 'A key is not taken through the outside link: Cloudflare can read what passes it. Paste it on the PC, or on the phone at home or over Tailscale.'

/** When "later" is, in the computer's own time: an hour from now, tomorrow at 9:00, or the next Monday at 9:00. */
export function snoozeChoices(now = Date.now()) {
  const at9 = (days) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d }
  const day = new Date(now).getDay()
  const toMonday = ((8 - day) % 7) || 7
  return [
    { id: 'hour', label: 'For an hour', until: new Date(now + 3600_000).toISOString() },
    { id: 'tomorrow', label: 'Tomorrow, 9:00', until: at9(1).toISOString() },
    { id: 'monday', label: 'Monday, 9:00', until: at9(toMonday).toISOString() },
  ]
}

function ids(jobId, cardId) {
  if (!ID.test(String(jobId || '')) || !ID.test(String(cardId || ''))) throw new EngineError(400, 'Say which card')
}

/** Set a card aside (`choice`: hour, tomorrow, monday) or bring it back (`choice`: back). */
export async function snoozeCard({ jobId, cardId, choice } = {}, options, now = Date.now()) {
  ids(jobId, cardId)
  const until = choice === 'back' ? null : snoozeChoices(now).find((c) => c.id === choice)?.until
  if (until === undefined) throw new EngineError(400, 'Set it aside for an hour, until tomorrow or until Monday, or bring it back')
  const card = await call(`/issues/${jobId}/interactions/${cardId}/snooze`, { ...options, method: 'POST', body: { until } })
  return { ok: true, until: card?.snoozedUntil || null }
}

/**
 * Write the key a key card asks for, then settle the card. `viaEdge`: the request came through the outside link,
 * and is refused before anything is read from it. `keys`: the folder (a test gives its own).
 */
export async function storeCardKey({ jobId, cardId, key } = {}, { viaEdge = false, keys } = {}, options) {
  if (viaEdge) throw new EngineError(403, THROUGH_EDGE)
  ids(jobId, cardId)
  const value = typeof key === 'string' ? key.trim() : ''
  if (value.length < 8 || value.length > MOST_KEY || value.includes('\0')) throw new EngineError(400, 'That does not look like a key: paste it whole')
  const cards = await call(`/issues/${jobId}/interactions`, options)
  const card = (Array.isArray(cards) ? cards : []).find((c) => c.id === cardId)
  if (!card) throw new EngineError(404, 'That card is gone')
  if (card.kind !== 'request_secret') throw new EngineError(400, 'This card does not ask for a key')
  if (card.status !== 'pending') throw new EngineError(409, 'This card was already answered')
  const name = String(card.payload?.name || '')
  if (!NAME.test(name)) throw new EngineError(400, 'This card does not name its key in a way Botyard can save')
  const folder = keys || keysDir()
  const file = path.join(folder, `${name}.key`)
  const replaced = fs.existsSync(file)
  // Written closed from the first byte, then moved into place: never readable by others, never half there.
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${value}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
  try {
    await call(`/issues/${jobId}/interactions/${cardId}/stored`, { ...options, method: 'POST', body: { replaced } })
  } catch (err) {
    throw new EngineError(err.status || 502, `The key is saved, but the card could not be closed: ${err.message}. Paste it again to close it.`)
  }
  return { ok: true, file: `keys/${name}.key`, replaced }
}
