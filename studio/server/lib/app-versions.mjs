/**
 * What the door tells the app about itself, and the oldest app it still answers.
 *
 * The app sends its version on every request (`X-Botyard-App`) and reads the door's version and its
 * list of features from `GET /v1/hello`. The app decides what to show from the feature names, never
 * by comparing version numbers, so a feature can come and go without either side counting versions.
 */
import fs from 'node:fs'

/**
 * The oldest app the door answers. An older one gets 426 with the code `app-too-old`, and shows one
 * "Update the app" screen.
 *
 * To raise it: set it to the first app version that has what the door can no longer do without, in
 * the same commit that removes the old way. Apps from before the header existed send no version and
 * count as UNNAMED_APP, so raising this above UNNAMED_APP turns every one of them away too. Check
 * that the release page has an app at or above the new floor first.
 */
export const MIN_APP = '1.0.0'
/** The last app version that sent no version header. */
export const UNNAMED_APP = '1.15.0'

/** What this door can do, by name. Add a name when the app has to know; never take one's meaning away. */
export const FEATURES = ['hello-features', 'pair-code', 'signed-requests', 'app-version', 'live', 'ntfy', 'work-list', 'job-summary', 'tools']

let version = ''
/** The service's own version, from its package file. */
export function serviceVersion() {
  if (!version) {
    try { version = String(JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '') } catch { version = '' }
  }
  return version
}

const parts = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0)
/** Is version `a` older than `b`? Numbers part by part; anything after a third part is ignored. */
export function older(a, b) {
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0)
  return false
}

/** The refusal for an app below the floor, or null. A header that is not a version counts as none. */
export function appTooOld(header, minimum = MIN_APP) {
  const given = /^\d+\.\d+(\.\d+)?/.exec(String(header || ''))?.[0] || UNNAMED_APP
  if (!older(given, minimum)) return null
  return { error: 'This Botyard app is too old for this computer\'s Botyard. Update the app, then open it again.', code: 'app-too-old', minimum, version: serviceVersion() }
}
