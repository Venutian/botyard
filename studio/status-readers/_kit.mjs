/**
 * The shared part of the status readers (docs/status.md, "Writing a reader").
 *
 * A reader builds a list of parts, one per piece of its project's DONE WHEN, each either measured (a fraction from
 * 0 to 1 and what it was counted from) or not measured (and why). The percent is the mean of the measured parts
 * only, so a part nobody can read yet never pulls the number up or down, and a project with no measured part says
 * so and prints no percent. No number is typed in: every figure here comes from a file or a command's output.
 * Nothing here writes to a product; the one thing written is the test results cache in the yard.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

/** Where the project folders are: STATUS_ROOT, else ~/projects (a set-up with its own readers sets STATUS_ROOT, as can a test). */
export const projectsRoot = (env = process.env) => env.STATUS_ROOT || path.join(os.homedir(), 'projects')
export const repo = (name, env = process.env) => path.join(projectsRoot(env), name)

/** The yard's own folder for what the readers keep: the test results cache. */
export const yardHome = (env = process.env) => path.resolve((env.BOTYARD_HOME || '').trim() || path.join(os.homedir(), '.botyard'))
export const resultsDir = (env = process.env) => path.join(yardHome(env), 'status-results')

export const DAY = 86_400_000
export const readText = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return null } }
export const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
export const ageDays = (file, now = Date.now()) => { try { return (now - fs.statSync(file).mtimeMs) / DAY } catch { return null } }

export function args(argv = process.argv.slice(2)) {
  const at = (k) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] ?? '') : '' }
  return { project: at('--project'), doneWhen: at('--done-when') }
}

// ── parts ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A measured part: `have` of `total` (a total of 0 is not a measurement), counted from `how`. */
export const counted = (name, have, total, how) => (total > 0
  ? { name, measured: true, fraction: Math.max(0, Math.min(1, have / total)), have, total, how }
  : notMeasured(name, `${how || 'its source'} counted nothing`))
export const yesNo = (name, ok, how) => ({ name, measured: true, fraction: ok ? 1 : 0, have: ok ? 1 : 0, total: 1, how })
export const notMeasured = (name, why) => ({ name, measured: false, why })

/** Run a command read-only and give back what it printed; never throws. */
export function run(cmd, cmdArgs, { cwd, timeout = 12_000 } = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd, timeout, encoding: 'utf8', maxBuffer: 4_000_000 })
  return { ok: r.status === 0, status: r.status, out: String(r.stdout || ''), err: String(r.stderr || ''), failed: r.error ? String(r.error.message || r.error) : '' }
}

// ── test results: suites take longer than a page may wait, so a detached refresh runs them ───────────────────────
/** What the last refresh left for one suite: { at, pass, fail, cmd } or null. */
export const resultOf = (key, env = process.env) => readJson(path.join(resultsDir(env), `${key}.json`))

/**
 * A suite's part, from the cache. A result older than `maxDays`, or none yet, is not measured; then a detached
 * refresh is started (once, STATUS_NO_SPAWN stops it in tests) so the next look has it.
 */
export function suitePart(name, key, { maxDays = 3, now = Date.now(), env = process.env, refreshArgs = [key] } = {}) {
  const r = resultOf(key, env)
  const fresh = r && Number.isFinite(r.at) && now - r.at < maxDays * DAY && Number.isFinite(r.pass) && Number.isFinite(r.fail)
  if (fresh && r.pass + r.fail > 0) return { ...counted(name, r.pass, r.pass + r.fail, `${r.cmd} ran ${new Date(r.at).toISOString().slice(0, 16)}Z`), fail: r.fail }
  if (!env.STATUS_NO_SPAWN) {
    try {
      const child = spawn(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), '_refresh.mjs'), ...refreshArgs], { detached: true, stdio: 'ignore', env })
      child.unref()
    } catch { /* the next look tries again */ }
  }
  return notMeasured(name, r ? `its last test run is over ${maxDays} days old; a new one was started` : 'no test run recorded yet; one was started')
}

// ── the printed object ───────────────────────────────────────────────────────────────────────────────────────────
/**
 * One JSON object for the page. `parts` is the list above; `next` and `waits` are the reader's own words.
 * With no measured part the percent is left out and the headline says why.
 */
export function report(project, parts, { next = '', waits = 'crew', headline = '', now = new Date() } = {}) {
  const got = parts.filter((p) => p.measured)
  const sum = got.reduce((s, p) => s + p.fraction, 0)
  const percent = got.length ? Math.round((100 * sum) / got.length) : null
  const met = got.filter((p) => p.fraction >= 1)
  const open = got.filter((p) => p.fraction < 1)
  const skipped = parts.filter((p) => !p.measured)
  const out = {
    project,
    headline: headline || (got.length ? `${met.length} of ${got.length} measured parts fully met${open.length ? `; ${open.map((p) => `${p.name} ${p.have} of ${p.total}`).slice(0, 2).join(', ')}` : ''}${skipped.length ? `, ${skipped.length} not measured yet` : ''}` : `Nothing measured yet: ${skipped[0]?.why || 'no source'}`),
    done: met.map((p) => `${p.name} (${p.how})`),
    left: [
      ...open.map((p) => ({ what: `${p.name}: ${p.have} of ${p.total}${p.how ? ` (${p.how})` : ''}`, number: Math.max(0, p.total - p.have) })),
      ...skipped.map((p) => ({ what: `not measured: ${p.name} (${p.why})` })),
    ],
    percentHow: got.length ? `mean of ${got.length} measured part${got.length === 1 ? '' : 's'}: ${got.map((p) => `${p.name} ${Math.round(p.fraction * 100)}%`).join(', ')}` : 'no part could be read',
    nextStep: next,
    waits,
    updated: now.toISOString(),
  }
  if (percent !== null) out.percent = percent
  return out
}

export function print(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`) }

/** The data rows of a simple comma-separated file as objects (no quoted commas are expected in the studio's ledgers). */
export function csv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim())
  if (!lines.length) return []
  const head = lines[0].split(',').map((h) => h.trim())
  return lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v.trim()])))
}
