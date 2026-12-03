/**
 * Sending the run traces on (trace.mjs) to an OpenTelemetry collector over OTLP/HTTP, as JSON: a self-hosted
 * Langfuse, a collector, anything that takes `POST /v1/traces`. Off unless the owner names an endpoint in
 * `config/trace.json` in Botyard's home folder:
 *
 *   { "endpoint": "http://localhost:3000/api/public/otel", "headers": { "Authorization": "Basic ..." }, "serviceName": "botyard" }
 *
 * `endpoint` is the collector's base (`/v1/traces` is added) or the whole traces address. Only spans that have
 * ended are sent, each once; a collector that does not answer is asked again later, waiting longer each time.
 */
import fs from 'node:fs'
import path from 'node:path'

const MOST_A_SEND = 200
const TIMEOUT_MS = 10_000
const KINDS = { run: 1, step: 1, trip: 1, model: 3, tool: 1 }
const CODES = { ok: 1, error: 2 }

/** The owner's trace settings, or null when no endpoint is named (export is off). */
export function traceSettings(dataDir, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (!dataDir) return null
  let got
  try { got = JSON.parse(read(path.join(dataDir, 'config', 'trace.json'))) } catch { return null }
  const endpoint = typeof got?.endpoint === 'string' ? got.endpoint.trim().replace(/\/+$/, '') : ''
  if (!/^https?:\/\/[^\s]+$/i.test(endpoint)) return null
  const headers = {}
  for (const [k, v] of Object.entries(got.headers && typeof got.headers === 'object' ? got.headers : {})) if (/^[\w-]{1,80}$/.test(k) && typeof v === 'string') headers[k] = v
  return { url: /\/v1\/traces$/.test(endpoint) ? endpoint : `${endpoint}/v1/traces`, headers, serviceName: String(got.serviceName || 'botyard').slice(0, 80) }
}

const nanos = (iso) => `${BigInt(Date.parse(iso) || 0) * 1_000_000n}`

/** One attribute value in OTLP's JSON form. */
function value(v) {
  if (typeof v === 'boolean') return { boolValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }
  return { stringValue: String(v ?? '') }
}
const attributes = (obj) => Object.entries(obj || {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([key, v]) => ({ key, value: value(v) }))

/** Spans as one OTLP/HTTP JSON body. */
export function otlpBody(spans, { serviceName = 'botyard', version = '' } = {}) {
  return {
    resourceSpans: [{
      resource: { attributes: attributes({ 'service.name': serviceName, ...(version ? { 'service.version': version } : {}) }) },
      scopeSpans: [{
        scope: { name: 'botyard', ...(version ? { version } : {}) },
        spans: spans.map((s) => ({
          traceId: s.traceId, spanId: s.id, ...(s.parentId ? { parentSpanId: s.parentId } : {}), name: s.name, kind: KINDS[s.kind] || 1,
          startTimeUnixNano: nanos(s.startedAt), endTimeUnixNano: nanos(s.endedAt || s.startedAt),
          attributes: attributes({ ...s.attributes, 'botyard.span.kind': s.kind }),
          status: { code: CODES[s.status] || 0, ...(s.message ? { message: s.message } : {}) },
        })),
      }],
    }],
  }
}

/**
 * Send the spans that ended and were not sent yet. Returns `{ off: true }` when no endpoint is named, else how many
 * were sent, or why not.
 */
export async function exportSpans(store, { dataDir, settings = traceSettings(dataDir), fetcher = fetch, version = '', most = MOST_A_SEND } = {}) {
  if (!settings) return { off: true }
  const spans = store.objects('SELECT raw FROM spans WHERE exported = 0 AND ended_at IS NOT NULL ORDER BY ended_at LIMIT ?', most)
  if (!spans.length) return { sent: 0 }
  const res = await fetcher(settings.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...settings.headers },
    body: JSON.stringify(otlpBody(spans, { serviceName: settings.serviceName, version })), signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) return { sent: 0, why: `The collector answered ${res.status}` }
  store.tx(() => { for (const s of spans) store.patch('spans', s.id, { exported: 1 }) })
  return { sent: spans.length }
}

/** The exporter the engine runs each turn: one send at a time, and after a failure a wait that doubles to half an hour. */
export function exporter({ log = () => {}, version = '' } = {}) {
  let busy = false
  let waitUntil = 0
  let misses = 0
  return async (store, { dataDir, now = Date.now(), fetcher = fetch } = {}) => {
    if (busy || now < waitUntil) return null
    busy = true
    try {
      const out = await exportSpans(store, { dataDir, fetcher, version })
      if (out.why) throw new Error(out.why)
      if (misses) log(`[engine] traces are reaching the collector again`)
      misses = 0
      return out
    } catch (err) {
      misses += 1
      waitUntil = now + Math.min(30 * 60_000, 15_000 * 2 ** (misses - 1))
      if (misses === 1) log(`[engine] traces could not be sent: ${String(err?.message || err).slice(0, 200)}`)
      return { sent: 0, why: String(err?.message || err) }
    } finally {
      busy = false
    }
  }
}
