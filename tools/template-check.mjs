#!/usr/bin/env node
/**
 * The check every bot template passes before it is in the gallery (docs/templates.md).
 *
 *   node tools/template-check.mjs                    every template in crew/templates
 *   node tools/template-check.mjs crew/templates/x   only these folders
 *
 * It refuses a template that is malformed (files, settings, card, instructions), that names a
 * secret, a path on one computer or one person's set-up (the release check's own lists), or that
 * asks for more than a bot may have: no "push", leading the crew, a variable or a folder of its own,
 * more time or more runs at once than the limits. Prints one line per fault and ends with status 1
 * when there is any. No AI, nothing is written. The tests and CI run it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkLine } from './release-check.mjs'
import { checkTemplate, galleryDir, templateFolders } from '../studio/server/lib/bot-templates.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Everything wrong with each template: `[{ slug, problems }]`, one entry a folder. */
export function checkGallery({ dir = galleryDir(), only = [] } = {}) {
  const folders = only.length ? only.map((f) => path.resolve(f)) : templateFolders({ galleryDir: dir }).map((slug) => path.join(dir, slug))
  // Two templates with one name would be two bots the owner cannot tell apart.
  const names = new Map()
  const out = folders.map((folder) => {
    const problems = checkTemplate(folder, { lineCheck: checkLine })
    try {
      const name = JSON.parse(fs.readFileSync(path.join(folder, 'card.json'), 'utf8')).name
      if (typeof name === 'string') {
        if (names.has(name.toLowerCase())) problems.push(`card.json: "${name}" is already the name of the template ${names.get(name.toLowerCase())}`)
        else names.set(name.toLowerCase(), path.basename(folder))
      }
    } catch { /* said by checkTemplate */ }
    return { slug: path.basename(folder), problems }
  })
  // A loose file beside the templates is not a template: it would be shipped and never shown.
  if (!only.length) {
    try {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) if (!f.isDirectory()) out.push({ slug: f.name, problems: ['a file beside the templates: each template is a folder of its own'] })
    } catch { /* no gallery folder: nothing to check */ }
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv.slice(2)
  const results = checkGallery({ only })
  let faults = 0
  for (const { slug, problems } of results) {
    for (const p of problems) { console.log(`${slug}: ${p}`); faults++ }
  }
  const where = path.relative(root, galleryDir()) || '.'
  if (faults) {
    console.log(`\n${faults} ${faults === 1 ? 'fault' : 'faults'} in ${results.filter((r) => r.problems.length).length} of ${results.length} templates. docs/templates.md says what a template is.`)
    process.exit(1)
  }
  console.log(`${results.length} ${results.length === 1 ? 'template' : 'templates'} in ${where}: all pass.`)
}
