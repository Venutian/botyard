#!/usr/bin/env node
/** Folder sizes: each thing directly inside a folder with the room it takes, biggest first. Reads only; links are not followed. */
import fs from 'node:fs'
import path from 'node:path'

const [folder, most = '20'] = process.argv.slice(2)
if (!folder) { console.error('Usage: sizes.mjs FOLDER [HOW MANY]'); process.exit(2) }

function weigh(at) {
  let bytes = 0
  let files = 0
  const todo = [at]
  while (todo.length) {
    const here = todo.pop()
    let stat
    try { stat = fs.lstatSync(here) } catch { continue }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) { try { for (const name of fs.readdirSync(here)) todo.push(path.join(here, name)) } catch { /* not readable */ } } else { bytes += stat.size; files += 1 }
  }
  return { bytes, files }
}
const words = (n) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.max(n ? 1 : 0, Math.round(n / 1024))} KB`)

const rows = fs.readdirSync(folder).map((name) => ({ name, ...weigh(path.join(folder, name)), folder: fs.lstatSync(path.join(folder, name)).isDirectory() }))
rows.sort((a, b) => b.bytes - a.bytes)
const total = rows.reduce((sum, row) => sum + row.bytes, 0)
console.log(`${folder}: ${words(total)} in ${rows.reduce((sum, row) => sum + row.files, 0)} file(s)`)
console.log('')
for (const row of rows.slice(0, Number(most) || 20)) console.log(`${words(row.bytes).padStart(9)}  ${row.name}${row.folder ? `/  (${row.files} inside)` : ''}`)
if (rows.length > (Number(most) || 20)) console.log(`\n${rows.length - (Number(most) || 20)} smaller ones are not listed.`)
