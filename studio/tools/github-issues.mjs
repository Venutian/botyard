#!/usr/bin/env node
/**
 * One pass of GitHub issues into jobs (docs/issue-to-pr.md), run by the timetable every few minutes. It does
 * nothing until the yard's Every project switch or a project's own issues switch is on. Prints what it took, told and
 * closed; what it saw is kept for the health row "GitHub issues". Exits 0 unless the engine is out.
 */
import { callAsScript } from '../server/lib/engine.mjs'
import { syncIssues } from '../server/lib/github-issues.mjs'

// The timetable starts this as its own program: it calls the engine as a script, not as the owner (lib/engine.mjs).
callAsScript('github-issues')

try {
  const did = await syncIssues()
  for (const t of did.taken) console.log(`took ${t.key} as ${t.job}${t.trust === 'report' ? ' (an outside report)' : ''}`)
  for (const t of did.told) console.log(`told ${t.key}: ${t.said}`)
  for (const t of did.closed) console.log(`closed ${t.key}`)
  for (const s of did.skipped) console.log(`skipped ${s.projectId}: ${s.why}`)
  if (!did.taken.length && !did.told.length && !did.closed.length && !did.skipped.length) console.log('nothing to do')
} catch (err) {
  console.error(err.message || err)
  process.exit(2)
}
