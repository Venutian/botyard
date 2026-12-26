import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Waits until a run can be looked at and stopped: its keeper has started the tool and noted it in pid.json. On a loaded
 * computer that takes well over a second, so a test never waits a fixed time for it.
 */
export async function runStarted(dataDir, runId, ms = 60_000) {
  const file = path.join(dataDir, 'runs', runId, 'pid.json')
  for (const end = Date.now() + ms; Date.now() < end;) {
    try { const said = JSON.parse(fs.readFileSync(file, 'utf8')); if (said.tool) return said } catch { /* not written yet */ }
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(`the run ${runId} did not start in ${ms / 1000} seconds`)
}
