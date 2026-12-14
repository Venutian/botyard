#!/usr/bin/env node
/**
 * Link check: every `href` and `src` in a built site's HTML that points inside the site, checked against the
 * files that are there. Addresses on other sites are counted and not fetched. Reads only. Exits 1 when a link is broken.
 */
import fs from 'node:fs'
import path from 'node:path'

const site = process.argv[2]
if (!site) { console.error('Usage: links.mjs SITE-FOLDER'); process.exit(2) }
const root = fs.realpathSync(site)
const pages = []
const walk = (dir, depth = 0) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (depth < 8) walk(full, depth + 1) } else if (/\.html?$/i.test(entry.name)) pages.push(full)
  }
}
walk(root)

const there = (file) => { try { const stat = fs.statSync(file); return stat.isFile() || (stat.isDirectory() && fs.existsSync(path.join(file, 'index.html'))) } catch { return false } }
let links = 0
let outside = 0
const broken = []
for (const page of pages) {
  const html = fs.readFileSync(page, 'utf8')
  for (const match of html.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const raw = (match[1] ?? match[2] ?? '').trim()
    if (!raw || raw.startsWith('#') || /^(mailto|tel|data|javascript|blob):/i.test(raw)) continue
    if (/^([a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) { outside += 1; continue }
    links += 1
    let target = raw.split('#')[0].split('?')[0]
    try { target = decodeURIComponent(target) } catch { /* left as written */ }
    if (!target) continue
    const file = target.startsWith('/') ? path.join(root, target) : path.resolve(path.dirname(page), target)
    if (!there(file) && !there(`${file}.html`)) broken.push(`${path.relative(root, page)}: ${raw}`)
  }
}
console.log(`${pages.length} pages, ${links} links inside the site, ${outside} to other sites (not fetched).`)
if (!pages.length) { console.log('No HTML file was found in that folder.'); process.exit(1) }
if (!broken.length) { console.log('Every link inside the site points at a file that is there.'); process.exit(0) }
console.log(`\n${broken.length} broken:`)
for (const line of broken.slice(0, 200)) console.log(`  ${line}`)
process.exit(1)
