#!/usr/bin/env node
/**
 * One pass of GitHub issues into jobs (docs/issue-to-pr.md), run by the timetable every few minutes. It does
 * nothing until a project's issues switch is on. Prints what it took and told; exits 0 unless the engine is out.
 */
import { callAsScript } from '../server/lib/engine.mjs'
import { syncIssues } from '../server/lib/github-issues.mjs'

// The timetable starts this as its own program: it calls the engine as a script, not as the owner (lib/engine.mjs).
callAsScript('github-issues')

try {
  const did = await syncIssues()
  for (const t of did.taken) console.log(`took ${t.key} as ${t.job}`)
  for (const t of did.told) console.log(`told ${t.key}: ${t.said}`)
  for (const s of did.skipped) console.log(`skipped ${s.projectId}: ${s.why}`)
  if (!did.taken.length && !did.told.length && !did.skipped.length) console.log('nothing to do')
} catch (err) {
  console.error(err.message || err)
  process.exit(2)
}
