#!/usr/bin/env node
/**
 * Fill in the "what changed" notes on the Launch page (docs/launch.md), for a state written before
 * the notes were read. Each product's own repository is read by script (server/lib/release-notes.mjs),
 * exactly as a check reads it: a check does the same thing the next time it runs, so this is needed
 * once, to bring an existing state forward.
 *
 *   node studio/tools/launch-notes.mjs [--plan FILE] [--state FILE] [--dry] [--json]
 *
 * It writes only the notes and keeps every other part of the state as it was. A record the last
 * check left stands: a product whose repository is not on this computer keeps the notes it had.
 * Reads the repositories only; sends nothing anywhere.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { planFile, readPlan, readState, stateFile } from '../server/lib/launch.mjs'
import { productRepo, releaseNotes } from '../server/lib/release-notes.mjs'

/**
 * Each product's notes, read from its own repository: one entry per product it could read, kept in
 * the state beside the rest. `made` is kept when the commit has not moved, so a second run changes
 * nothing. Returns `{ notes, read }`, where `read` is one line per product for whoever ran it.
 */
export async function backfillNotes({ plan = readPlan(), state = readState(), now = Date.now() } = {}) {
  const kept = state.notes || {}
  const notes = { ...kept }
  const read = []
  for (const product of plan.products) {
    if (!product?.repo) continue
    const folder = productRepo(product.repo)
    const note = folder ? await releaseNotes(folder, { now }) : null
    if (!note) { read.push(`${product.name}: no repository here, the record it had stands`); continue }
    const before = kept[product.name]
    const same = before && before.commit === note.commit
    notes[product.name] = same ? { ...note, made: before.made } : note
    const lines = note.groups.reduce((n, g) => n + g.lines.length, 0)
    read.push(`${product.name}: ${note.version} at ${note.commit.slice(0, 7)}, ${note.source}, ${lines} lines${same ? ', unchanged' : ''}`)
  }
  return { notes, read }
}

/** The state file with the notes filled in, written the way a check writes it (one rename, never half-written). */
export function writeNotes(file, state, notes) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify({ ...state, notes }, null, 1))
  fs.renameSync(temp, file)
}

const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] || '') : '' }
const dry = args.includes('--dry')

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const planPath = opt('plan') || planFile()
  const statePath = opt('state') || stateFile()
  const plan = readPlan(planPath)
  const state = readState(statePath)
  if (!plan.products.length) { console.error('The launch plan has no products.'); process.exit(1) }
  const { notes, read } = await backfillNotes({ plan, state })
  for (const line of read) console.log(line)
  const named = Object.keys(notes).length
  if (dry) console.log(`${named} product(s) with notes; --dry: nothing written`)
  else {
    writeNotes(statePath, state, notes)
    console.log(`${named} product(s) with notes, written to ${statePath}`)
  }
  if (args.includes('--json')) console.log(JSON.stringify(notes, null, 1))
}