/**
 * Webhooks, outside the engine: the door's path that takes an event, and what the map and the phone
 * ask to add one, switch it and remove it (docs/webhooks.md; the engine's side is engine/hooks.mjs).
 *
 * Where an event comes in: the phone's door, on `POST /v1/hooks/<token>`. The engine's own port
 * answers this computer only and that does not change; the door is the one part of Botyard made to
 * face another device, it already counts wrong tries per sender and locks them out, and the owner's
 * tunnel and Cloudflare Worker already lead to it. So a webhook opens nothing new: with no phone
 * paired the door is closed and no event can arrive.
 *
 * Through Cloudflare, the Worker lets an event through only when its address carries a signature
 * made with the gate secret (`?g=`, as a build link does), so a guessed token is refused there and
 * never reaches this computer. The door then checks the token itself, whatever way the event came.
 */
import { EVENT_HEADERS, MAX_EVENT_BYTES, TOKEN } from '../engine/hooks.mjs'
import { EngineError, call } from './engine.mjs'
import { edgeFile, readEdge, signHook } from './edge.mjs'
import { forgetReads } from './crew.mjs'
import { sendJson } from './page-guard.mjs'
import { DOOR_PORT, doorFile, readDoor } from './pairing.mjs'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = (res) => sendJson(res, 404, { error: 'Not found' })

/** An event's own bytes, up to the cap: null when it is larger. */
async function eventBytes(req) {
  if (Number(req.headers['content-length']) > MAX_EVENT_BYTES) return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_EVENT_BYTES) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * The door's answer to `/v1/hooks/<token>`. The sender is told little: started or not, and why not.
 * A token that is no webhook's gets the plain 404 of a path that does not exist, and counts as a
 * wrong try (`failed`), as a wrong signature does; a right token never clears that count, so a
 * webhook's address cannot be used to reset the lockout on the phone's keys.
 */
export async function takeEvent(req, res, token, { failed = () => {}, options } = {}) {
  if (req.method !== 'POST') return notFound(res)
  if (!TOKEN.test(token)) { failed(); return notFound(res) }
  let bytes = null
  try { bytes = await eventBytes(req) } catch { return sendJson(res, 400, { error: 'The event could not be read' }) }
  if (!bytes) {
    res.setHeader('Connection', 'close')
    return sendJson(res, 413, { error: `An event is limited to ${MAX_EVENT_BYTES / 1024} KB` })
  }
  const headers = Object.fromEntries(EVENT_HEADERS.filter((name) => typeof req.headers[name] === 'string').map((name) => [name, req.headers[name]]))
  let out
  try {
    out = await call('/routine-hooks/fire', { ...options, method: 'POST', body: { token, body: bytes.toString('base64'), headers } })
  } catch (err) {
    const status = err instanceof EngineError ? err.status : 0
    if (status === 404) { failed(); return notFound(res) }
    if (status === 401) { failed(); return sendJson(res, 401, { error: 'The signature does not match this webhook\'s secret' }) }
    if (status === 413 || status === 429) return sendJson(res, status, { error: err.message })
    if (status === 409) return sendJson(res, 409, { error: 'The event arrived, but the routine could not start its job. The routine\'s page in Botyard says why' })
    return sendJson(res, 503, { error: 'Botyard could not take the event now. Send it again later' })
  }
  return sendJson(res, 200, { ok: true, started: Boolean(out?.started), ...(out?.why ? { why: String(out.why) } : {}) })
}

/**
 * Where a webhook's events are sent, said once when it is made. `outside` is the address through the
 * owner's Cloudflare Worker, when that is set up; `local` reaches the door from this computer.
 */
export function hookAddresses(token, { edge = readEdge(edgeFile()), port = doorPort() } = {}) {
  return {
    outside: edge ? `https://${edge.studio}/v1/hooks/${token}?g=${signHook(edge.gate, token)}` : null,
    local: `http://127.0.0.1:${port}/v1/hooks/${token}`,
  }
}

const doorSettings = () => ({ ...readDoor(doorFile()), ...(process.env.BOTYARD_PHONE_TOKEN ? { BOTYARD_PHONE_TOKEN: process.env.BOTYARD_PHONE_TOKEN } : {}), ...(process.env.BOTYARD_PHONE_PORT ? { BOTYARD_PHONE_PORT: process.env.BOTYARD_PHONE_PORT } : {}) })
const doorPort = () => Number(doorSettings().BOTYARD_PHONE_PORT) || DOOR_PORT

/** Can an event arrive at all? `open`: the door has its settings (a phone was paired); `outside`: the way through Cloudflare is set up. */
export function hookDoor({ door = doorSettings(), edge = readEdge(edgeFile()) } = {}) {
  return { open: Boolean(door.BOTYARD_PHONE_TOKEN), outside: Boolean(edge) }
}

/** A webhook as a screen shows it: never its token or its secret, which no later answer holds. */
export const hookView = (t) => ({
  id: t.id, name: t.label || '', on: Boolean(t.enabled), signed: Boolean(t.signed), ends: t.tokenEnd || '',
  lastAt: t.lastFiredAt || null, count: Number(t.fireCount) || 0,
  refusedAt: t.lastRefusedAt || null, refusal: t.lastRefusal || '',
  // The events it starts on (`field = value`, one to a line; none: every event), a sender's last test ping, and the last event left out.
  only: (Array.isArray(t.only) ? t.only : []).map((c) => `${c.path} = ${c.is}`).join('\n'),
  pingAt: t.lastPingAt || null, skippedAt: t.lastSkippedAt || null,
})

export const hooksOf = (routine) => (routine.triggers || []).filter((t) => t.kind === 'webhook').map(hookView)

/** The routine's webhook of that id, or a 404: a screen names a webhook only through its routine. */
async function hookOf(routineId, hookId, options) {
  if (!ID.test(routineId || '')) throw new EngineError(400, 'That is not a routine id')
  const routine = await call(`/routines/${routineId}`, options)
  const hook = ID.test(hookId || '') ? (routine.triggers || []).find((t) => t.kind === 'webhook' && t.id === hookId) : null
  if (!hook) throw new EngineError(404, 'This routine has no such webhook')
  return hook
}

/**
 * Add a webhook to a routine. The answer holds its address, and its secret when one was asked for:
 * both are shown this once and cannot be read again.
 */
export async function addWebhook(routineId, { name = '', sign = false, only = '' } = {}, options, where = {}) {
  if (!ID.test(routineId || '')) throw new EngineError(400, 'That is not a routine id')
  if (typeof name !== 'string' || name.length > 120) throw new EngineError(400, 'Names are limited to 120 characters')
  const made = await call(`/routines/${routineId}/triggers`, { ...options, method: 'POST', body: { kind: 'webhook', label: name.trim(), ...(sign ? { sign: true } : {}), ...(typeof only === 'string' && only.trim() ? { only } : {}) } })
  forgetReads()
  return { webhook: hookView(made), address: hookAddresses(made.token, where), secret: made.secret || null, door: hookDoor(where) }
}

/** Switch a webhook on or off, rename it, or change the events it starts on (`only`: lines of `field = value`; empty for every event). */
export async function setWebhook(routineId, hookId, { on, name, only } = {}, options) {
  const hook = await hookOf(routineId, hookId, options)
  const body = { ...(typeof on === 'boolean' ? { enabled: on } : {}), ...(typeof name === 'string' ? { label: name.slice(0, 120).trim() } : {}), ...(typeof only === 'string' ? { only } : {}) }
  if (!Object.keys(body).length) throw new EngineError(400, 'Say what to change: on or off, its name, or the events it starts on')
  const next = await call(`/routine-triggers/${hook.id}`, { ...options, method: 'PATCH', body })
  forgetReads()
  return { webhook: hookView(next) }
}

/** Remove a webhook: its address stops working at once. */
export async function removeWebhook(routineId, hookId, options) {
  const hook = await hookOf(routineId, hookId, options)
  await call(`/routine-triggers/${hook.id}`, { ...options, method: 'DELETE' })
  forgetReads()
  return { ok: true }
}
