#!/usr/bin/env node
/**
 * Bot evals from the command line (docs/evals.md).
 *
 *   node tools/evals.mjs add NGE-123 [--merge SHA] [--no-check] [--not-default]
 *        make a case from a finished job: its brief, the commit it started from, the tests its merged fix changed.
 *        The case is checked first: its tests must fail where the job started and pass on the real fix.
 *   node tools/evals.mjs check CASE-ID      check a case again
 *   node tools/evals.mjs list               the cases
 *   node tools/evals.mjs run BOT [--model M] [--instructions FILE] [--lean | --full] [--cases a,b] [--paid]
 *        ask for replays of the default set (or the named cases); the engine starts them on its next turn.
 *        --lean or --full gives a Claude bot a lean start (its own rules, skills and tools only) or the full one,
 *        whatever its own setting is; the two stand apart on the board.
 *        A bot on a paid engine (Claude and the rest) needs --paid: that is the owner asking for it.
 *   node tools/evals.mjs board              the scoreboard as text
 */
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { places } from '../server/lib/home.mjs'
import { storeFile } from '../server/engine/names.mjs'
import { askReplays, caseFromJob, checkCase, evalsDir, listCases, readResults, writeCase } from '../server/engine/evals.mjs'
import { evalBoard } from '../server/engine/eval-board.mjs'

const [verb, ...rest] = process.argv.slice(2)
const flag = (name) => rest.includes(name)
const value = (name) => { const i = rest.indexOf(name); return i === -1 ? '' : rest[i + 1] || '' }
const firstWord = rest.find((w, i) => !w.startsWith('--') && !(i > 0 && ['--merge', '--model', '--instructions', '--cases'].includes(rest[i - 1])))
const home = places(process.env).home

/** The store, read-only, with the few questions a case needs. */
function readStore() {
  const db = new DatabaseSync(storeFile(home), { readOnly: true })
  const unpack = (r) => (r ? JSON.parse(typeof r.raw === 'string' ? r.raw : Buffer.from(r.raw).toString()) : null)
  return {
    row: (sql, ...p) => db.prepare(sql).get(...p) || null,
    rows: (sql, ...p) => db.prepare(sql).all(...p),
    object: (sql, ...p) => unpack(db.prepare(sql).get(...p)),
    objects: (sql, ...p) => db.prepare(sql).all(...p).map(unpack),
    close: () => db.close(),
  }
}

const said = (g) => (g ? `${g.passed ? 'passes' : 'fails'} (${g.why}, ${g.seconds} s)` : 'not checked')

async function main() {
  if (verb === 'add') {
    if (!firstWord) throw new Error('Say which job: evals.mjs add NGE-123')
    const store = readStore()
    let made
    try { made = await caseFromJob(store, firstWord, { merge: value('--merge') }) } finally { store.close() }
    const c = { ...made.case, default: !flag('--not-default') }
    const dir = writeCase(home, c, made.files)
    console.log(`Case ${c.id}: ${c.grader.files.length} test file(s), from ${c.start.slice(0, 9)}, fix ${c.fix.slice(0, 9)}`)
    if (flag('--no-check')) return
    const check = await checkCase({ ...c, dir }, { dataDir: home })
    console.log(`  where the job started: ${said(check.before)}\n  on the real fix:       ${said(check.after)}`)
    if (!check.good) {
      writeCase(home, { ...c, default: false, unproven: true })
      console.log('  Not a fair case (it must fail before and pass after): kept out of the default set.')
      process.exitCode = 2
    }
    return
  }
  if (verb === 'check') {
    const c = listCases(home).find((x) => x.id === firstWord)
    if (!c) throw new Error(`No case ${firstWord}`)
    const check = await checkCase(c, { dataDir: home })
    console.log(`${c.id}\n  before: ${said(check.before)}\n  after:  ${said(check.after)}\n  ${check.good ? 'fair' : 'NOT fair'}`)
    if (!check.good) process.exitCode = 2
    return
  }
  if (verb === 'list') {
    const cases = listCases(home)
    if (!cases.length) console.log(`No cases in ${path.join(evalsDir(home), 'cases')}`)
    for (const c of cases) console.log(`${c.default ? '*' : ' '} ${c.id}${c.problem ? `  BROKEN: ${c.problem}` : `  ${c.grader.files?.length || 0} test file(s)${c.from?.job ? `, from ${c.from.job}` : ''}`}`)
    return
  }
  if (verb === 'run') {
    if (!firstWord) throw new Error('Say which bot: evals.mjs run Builder')
    const asked = askReplays(home, {
      bot: firstWord, model: value('--model'), instructionsFile: value('--instructions') ? path.resolve(value('--instructions')) : '',
      cases: value('--cases') ? value('--cases').split(',').map((s) => s.trim()).filter(Boolean) : undefined, paid: flag('--paid'), by: 'owner',
      ...(flag('--lean') ? { lean: true } : flag('--full') ? { lean: false } : {}),
    })
    console.log(`Asked: ${asked.id}. The engine starts the replays on its next turn (not while the Pace is at Stop).`)
    return
  }
  if (verb === 'board') {
    const board = evalBoard(readResults(home))
    for (const w of board.warnings) console.log(`WORSE: ${w.text}`)
    for (const s of board.setups) console.log(`${s.bot.padEnd(28)} ${String(s.model).padEnd(44)} ${s.passed}/${s.total}  $${(s.cents / 100).toFixed(2)}  ${Math.round(s.seconds / 60)} min${s.start ? `  starts at ${Math.round(s.start / 1000)}k` : ''}${s.instructions.endsWith('+lean') ? '  lean' : ''}`)
    if (board.unrun) console.log(`${board.unrun} replay(s) could not start and are not counted.`)
    if (!board.setups.length) console.log('No replays graded yet.')
    return
  }
  console.log('evals.mjs add JOB | check CASE | list | run BOT | board  (see the top of this file)')
}

main().catch((err) => { console.error(err.message); process.exitCode = 1 })
