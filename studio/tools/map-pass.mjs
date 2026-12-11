#!/usr/bin/env node
/**
 * The pass phrase other devices sign in to the map with (server/lib/map-signin.mjs).
 *
 *   npm run map-pass              make a new one and show it, this once
 *   npm run map-pass -- --set     type your own (at least 12 characters); it is not shown as you type
 *   npm run map-pass -- --status  say whether one is set, and since when
 *
 * Only a hash is kept, in `config/map-signin.json` in the yard's home, readable by you alone. A new
 * pass phrase signs every other device out. A running Botyard takes it up at once: no restart.
 */
import fs from 'node:fs'
import readline from 'node:readline'
import { pathToFileURL } from 'node:url'
import { MIN_PHRASE, madePhrase, setPhrase, signInFile } from '../server/lib/map-signin.mjs'

/** One line from the keyboard, not echoed; from a pipe, the first line as it is. */
function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
    if (process.stdin.isTTY) {
      // What is typed is not written back: only the question is.
      rl._writeToOutput = (text) => { if (text.includes(question)) process.stdout.write(question) }
    }
    rl.question(question, (answer) => { rl.close(); if (process.stdin.isTTY) process.stdout.write('\n'); resolve(answer) })
  })
}

export async function main(args = process.argv.slice(2), { file = signInFile(), out = console.log } = {}) {
  if (args.includes('--status')) {
    let kept = null
    try { kept = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none */ }
    out(kept?.hash ? `A pass phrase is set (since ${String(kept.setAt || 'an unknown time')}); ${(kept.sessions || []).filter((s) => s.until > Date.now()).length} device(s) are signed in.` : 'No pass phrase is set. Other devices cannot sign in to the map.')
    return 0
  }
  if (args.includes('--set')) {
    const phrase = (await ask(`Your pass phrase (at least ${MIN_PHRASE} characters): `)).trim()
    try { await setPhrase(phrase, { file }) } catch (err) { out(err.message); return 1 }
    out('Saved. Other devices sign in to the map with it; every device that was signed in is signed out.')
    return 0
  }
  const phrase = madePhrase()
  await setPhrase(phrase, { file })
  out(`The new pass phrase, shown this once:  ${phrase}`)
  out('Other devices sign in to the map with it; every device that was signed in is signed out.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exit(await main())
