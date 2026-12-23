/**
 * How long one run of a project's checks may take, the same for every step that runs them (tests.mjs, land.mjs).
 * BOTYARD_TEST_LIMIT_MIN overrides it, in minutes (decimals allowed). docs/landing.md, "How long the tests may take".
 */
const DEFAULT_MIN = 120

export function testLimitMs(env = process.env) {
  const min = Number(env.BOTYARD_TEST_LIMIT_MIN)
  return Math.round((min > 0 && Number.isFinite(min) ? min : DEFAULT_MIN) * 60_000)
}

export const testLimitWords = (env = process.env) => `its time limit of ${testLimitMs(env) / 60_000} min`

/**
 * The whole step's limit in seconds, never under what the track gives it: a step that runs the checks has room for
 * every run it can make, or the engine would stop it before the runs' own limit does. The tests step runs them on the
 * work and on main; the landing runs up to three checks on the merged tree and one again on main. The hour on top is
 * for the installs and for GitHub's checks. A day at most, as for any script step.
 */
export function scriptLimitSec(step, env = process.env) {
  const runs = /BOTYARD_TRACK_TOOLS\W+(tests|land)\.mjs/.exec(step.command || '')?.[1]
  if (!runs) return step.timeoutSec
  const need = Math.ceil(((runs === 'land' ? 4 : 2) * testLimitMs(env)) / 1000) + 3600
  return Math.max(step.timeoutSec, Math.min(24 * 3600, need))
}
