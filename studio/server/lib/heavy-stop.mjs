/**
 * Stopping a heavy job whose run has ended, for the owner (the Running list's Stop button).
 *
 * A run may leave a job to finish after it (engine/detached.mjs: a simulation, a render check, a test suite in the
 * heavy queue). Such a job is held in a systemd scope of its own, and nothing stops it but its own end, its job being
 * closed, or its time cap (six hours of running, queueing not counted). One that hangs (a headless browser that renders nothing for an hour and a half) takes
 * its processors all that time. The owner can end it: every scope of that run is asked to stop, then killed.
 *
 * Only for a run that has ended: a run still going is stopped from its own page, which also tells the engine. Never
 * for a bot: the route is the owner's page alone (server/studio.mjs).
 */
import { endUnit } from '../engine/boundary.mjs'
import { listDetachedUnits } from '../engine/detached.mjs'

const RUN_ID = /^[0-9a-f-]{36}$/

/**
 * @param {string} runId
 * @param {object} with_ `runOf(id)` gives the run ({ status }) or null; `list` the detached scopes; `end` ends one.
 * @returns {Promise<[number, object]>} the HTTP status and its body
 */
export async function stopHeavyJob(runId, { runOf, list = listDetachedUnits, end = endUnit, log = () => {} } = {}) {
  if (!RUN_ID.test(String(runId || ''))) return [400, { error: 'Name the run whose heavy job to stop' }]
  const run = await runOf(runId).catch(() => null)
  if (!run) return [404, { error: 'That run is not known' }]
  if (['running', 'queued'].includes(run.status)) return [409, { error: 'That run is still going: stop it from its own page' }]
  const units = (await list()).filter((u) => u.runId === runId)
  if (!units.length) return [404, { error: 'No heavy job of that run is running: it has ended' }]
  let stopped = 0
  for (const { unit } of units) stopped += await end(unit, { waitMs: 3000 })
  log(`[running] the owner stopped the heavy job(s) of run ${runId}: ${units.length} scope(s), ${stopped} program(s)`)
  return [200, { ok: true, scopes: units.length, programs: stopped }]
}
