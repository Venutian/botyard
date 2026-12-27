#!/usr/bin/env node
/**
 * One run's own keeper. The engine starts this small program for each run and lets go of it: it
 * starts the bot's tool, writes everything the tool prints to the run's log, stops it at its time
 * limit, and leaves a result file when it ends. Because the keeper owns the run, restarting Botyard
 * or its engine does not kill a bot in the middle of its work.
 *
 * Usage: node run-one.mjs <spec.json>
 * The spec: { runId, command, args, cwd, env, promptFile, logFile, resultFile, pidFile, timeoutSec, graceSec, limits, hide, bounded, sandbox }
 * `sandbox` ({ on, home, network, read, write, gvisor, adapterType, dataDir, extraRead }) holds the tool in a sandbox
 * (sandbox.mjs) when bubblewrap is installed; the result says how the run was held (`sandbox`, one line).
 * On Linux the tool is started in a scope of its own (boundary.mjs): what it starts cannot leave it, it has its own
 * memory, swap and task limits, and when the tool ends everything still in the scope is stopped. The keeper itself
 * stays outside the scope, so it is there to write the result and end the scope.
 * The log is one JSON object a line (ts, stream, chunk, seq): the shape the crew's scripts that
 * read run logs expect.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bounded, canBound, endUnit, hideWords, signalUnit } from './boundary.mjs'
import { heldMs, heldState } from './hold-runs.mjs'
import { HIDE_KEY, claimHeld, clearHeld, layoutKey, makeHeld, probeFile, sandboxLine, sandboxPlan, sandboxSettings, settleLayout } from './sandbox.mjs'
import { launchable, notStarted, stopTree } from './start-tool.mjs'
import { identityIn, putBack, sharedConfigOf } from './git-identity.mjs'
import { DETACH_FOLDER, detachedStart, makeDetacher } from './detached.mjs'
import { RUN_CLOSED, RUN_VARS, WORKTREE_FOLDER } from './names.mjs'
import { makeLender } from './second-worktree.mjs'
import { SCRATCH_PREFIX } from './scratch.mjs'
import { changedSince, wholeOf } from './find-repositories.mjs'

/** Botyard's own program folder: a run's tool may be one of its scripts (acp-run.mjs), so the run reads it. */
const BOTYARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const onPath = (name, env) => {
  for (const dir of String(env?.PATH || '').split(':').filter(Boolean)) {
    try { if (fs.statSync(path.join(dir, name)).isFile()) return path.join(dir, name) } catch { /* not here */ }
  }
  return ''
}

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const startedAt = new Date().toISOString()
/** Who keeps the run, and once it is started its tool: written whole, so no reader meets half a file. */
const known = (more = {}) => {
  const text = JSON.stringify({ keeper: process.pid, startedAt, ...more })
  try {
    fs.writeFileSync(`${spec.pidFile}.tmp`, text)
    fs.renameSync(`${spec.pidFile}.tmp`, spec.pidFile)
  } catch {
    // Windows refuses a rename onto a file that is being read: written in place then. A folder gone is no reason to die.
    try { fs.writeFileSync(spec.pidFile, text) } catch { /* the run's folder went away */ }
  }
}
const log = fs.createWriteStream(spec.logFile, { flags: 'a' })
let seq = 0
let bytes = 0
const write = (stream, chunk) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), stream, chunk, seq: seq++ }) + '\n'
  bytes += Buffer.byteLength(line)
  log.write(line)
}

let ended = false
let timedOut = false
let cancelled = false
/** The run's scope ('' when this computer makes none), and what was kept out of the run's sight. */
let unit = ''
let hidden = []
let unbounded = ''
/** How the run was held: one line for its record, and the places, for whoever looks closer. */
let held = ''
let heldBy = null
/** Folders the sandbox made in a git folder that must not stay behind empty (sandbox.mjs, clearHeld). */
let holding = []
/** The run's own copies of files (sandbox.mjs, `drop`), taken away with it. */
let dropping = []
let exitedAt = 0
let sweeping = null
/** The run's broker for jobs that outlive it (detached.mjs): null where there is no temp folder to hold its requests. */
let detacher = null
let detachTimer = null
/** Who makes the run's job folders in a second repository (second-worktree.mjs): null where no sandbox holds it. */
let lender = null
let lendTimer = null
/** The repositories there when the run started, once it is held: `{ open, before }` of its plan, and which of the open ones were `whole`. */
let there = null
const endGraceMs = Math.max(0, Number(spec.limits?.endGraceSec ?? 30)) * 1000
/** Stops the tool, once there is one. */
let stopTool = null
// The engine cancels a run by asking its keeper to stop, also while the keeper is still getting ready.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { if (!cancelled) { cancelled = true; write('stderr', 'Cancelled.\n'); stopTool?.() } })
// Before anything slow: a keeper the engine can see alive is never called lost, however long it gets ready. After the
// line above, because the engine signals a keeper it can see: one that does not listen yet dies and leaves no result.
known()
/** Stop everything the tool left in its scope. Asked once; later callers wait for the same end. */
const sweep = () => (sweeping ||= endUnit(unit).catch(() => 0))
/**
 * The repository's shared git identity as the run found it (git-identity.mjs). The sandbox keeps that file read-only;
 * a run without it (no bubblewrap, switched off, another system) has any user.* change it made put back at its end.
 */
let gitConfig = ''
let gitIdentity = null
try { gitConfig = sharedConfigOf(spec.cwd); if (gitConfig && fs.existsSync(gitConfig)) gitIdentity = identityIn(gitConfig) } catch { gitIdentity = null }
function finish(exitCode, signal, error = '') {
  if (ended) return
  ended = true
  if (detacher) {
    clearInterval(detachTimer)
    // A request written just before the tool ended is still answered; after this, no process of the run is left to ask.
    pollDetached()
    // A run the owner cancelled takes its detached jobs with it; one that ran out of time leaves them to finish.
    if (cancelled) for (const u of detacher.units) endUnit(u).catch(() => 0)
  }
  if (lender) { clearInterval(lendTimer); pollLender(); try { lender.end() } catch { /* put back by the next run there */ } }
  const left = repositoriesNow()
  clearHeld(holding)
  for (const file of dropping) { try { fs.rmSync(file, { force: true }) } catch { /* its folder went away */ } }
  if (gitIdentity) {
    try {
      const back = putBack(gitConfig, gitIdentity)
      if (back.length) write('stderr', `Botyard put back the repository's shared git identity this run changed (${back.join('; ')}). A run signs its commits through its environment; for a setting of its own it uses git -c name=value.\n`)
    } catch { /* the repository went away */ }
  }
  const result = { runId: spec.runId, exitCode, signal: signal || null, timedOut, cancelled, error, startedAt, finishedAt: new Date().toISOString(), logBytes: bytes, unit, hidden: hidden.length, ...(unbounded ? { unbounded } : {}), ...(held ? { sandbox: held, sandboxed: heldBy } : {}), ...(left ? { repositories: left } : {}) }
  log.end(() => {
    // The result is written first, so the engine books the run at once; the scope is ended after.
    fs.writeFileSync(`${spec.resultFile}.tmp`, JSON.stringify(result))
    fs.renameSync(`${spec.resultFile}.tmp`, spec.resultFile)
    if (!unit) return process.exit(0)
    // What the tool left is given the rest of its grace (a last write, a browser closing itself), then stopped.
    const wait = timedOut || cancelled ? 0 : Math.max(0, endGraceMs - (exitedAt ? Date.now() - exitedAt : 0))
    setTimeout(() => sweep().then((left) => {
      if (left) { try { fs.writeFileSync(`${spec.resultFile}.left`, JSON.stringify({ runId: spec.runId, left, at: new Date().toISOString() })) } catch { /* the folder went away */ } }
      process.exit(0)
    }), wait)
  })
}

/** One line in the run's log for each detached job started or refused. */
const detachLine = (d) => d.refused ? `botyard-detach: refused (${d.refused}).\n` : `botyard-detach: started outside the run${d.unit ? ` in ${d.unit}` : ''} (pid ${d.pid}); it keeps running after the run ends.\n`

/** Answers the run's requests for detached jobs; each job started holds what the run's sandbox holds, as long as it lives. */
function pollDetached() {
  try {
    for (const d of detacher.poll()) {
      if (d.pid) { claimHeld(holding, d.pid); lender?.also(d.pid) }
      write('stderr', detachLine(d))
    }
  } catch { /* the folder went away */ }
}

/** Answers the run's requests for a job folder in a second repository. */
function pollLender() {
  try {
    for (const got of lender.poll()) write('stderr', got.why ? `A job folder in a second repository was refused: ${got.why}.\n` : `Botyard made room for a job folder in a second repository: ${got.path}\n`)
  } catch { /* the folder went away */ }
}

/** Which repositories the engine looks into once the run is booked (left-in-git.mjs): null when none changed. */
function repositoriesNow() {
  if (!there) return null
  try {
    const [{ changed, rebased }, made] = [changedSince(there.open, Date.parse(startedAt)), lender?.trees() || []]
    const whole = new Set(wholeOf(there.whole))
    const damaged = there.whole.filter((t) => !whole.has(t))
    return changed.length || rebased.length || made.length || damaged.length ? { changed, rebased, made, damaged, before: there.before.filter((p) => [...changed, ...made].some((t) => p.startsWith(t + path.sep))) } : null
  } catch (err) { write('stderr', `Botyard could not see what this run changed in git: ${err.message}\n`); return null }
}

/** Thrown to end the run before its tool is started, with the reason ('' when the log says it already). */
const stopped = (why) => Object.assign(new Error(why), { stopped: why })

/** The run's own temp folder is gone: the engine removes it once the run is over (scratch.mjs). */
const scratchGone = () => {
  const dir = String(spec.env?.TMPDIR || '')
  return path.basename(dir).startsWith(SCRATCH_PREFIX) && !fs.existsSync(dir)
}
const NO_SCRATCH = `Not started: this run's temporary folder is gone (${spec.env?.TMPDIR}). Start the job again.`

/** Why the run is not started when the trial says nothing about what this computer can hold ('' when it does). */
const unready = (fit) => {
  if (fit.silent) return `Not started: bubblewrap did not answer, so the sandbox could not be tried (${fit.why}). The computer is very busy: start the job again later.`
  return fit.gone ? `Not started: files or folders the sandbox is made from kept going away or changing while this run got ready (${fit.why}). Start the job again.` : ''
}
/** A turn of the loop between tries, so a Cancel that came in meanwhile ends the run here. */
const hear = async () => {
  await new Promise((resolve) => setTimeout(resolve, 10))
  if (cancelled) throw stopped('')
}

let child
try {
  // On Windows a tool installed with npm is a .cmd file, started through cmd.exe (start-tool.mjs).
  const found = launchable(spec.command, spec.args, spec.env)
  if (!found.found) throw Object.assign(new Error(`spawn ${spec.command} ENOENT`), { code: 'ENOENT' })
  const can = spec.bounded === false ? { ok: false, why: 'Switched off in the settings' } : canBound({ env: spec.env })
  if (!can.ok) unbounded = can.why
  // The sandbox: on Linux with bubblewrap, unless the owner switched it off. Without bubblewrap the run starts as before.
  let env = spec.env
  let plan = null
  const box = spec.sandbox && typeof spec.sandbox === 'object' ? spec.sandbox : null
  // `bwrap` in the spec names the program (a test gives '' to be a computer without it).
  const bwrap = typeof box?.bwrap === 'string' ? box.bwrap : process.platform === 'linux' ? onPath('bwrap', process.env) || onPath('bwrap', spec.env) : ''
  if (box && box.on !== false) {
    if (!bwrap) held = sandboxLine({ why: process.platform === 'linux' ? 'bubblewrap is not installed' : 'sandboxing needs Linux' })
    else {
      // Made before the plan: a run that gets the crew folder read-only cannot make its one writable folder itself.
      if (Array.isArray(spec.argsWhenHeld) && box.dataDir) { try { fs.mkdirSync(path.join(box.dataDir, 'crew', 'bot-writes'), { recursive: true }) } catch { /* no place to make it */ } }
      let unmade = []
      const layout = () => {
        plan = sandboxPlan({
          cwd: spec.cwd, env: spec.env, command: found.command, args: found.args, adapterType: box.adapterType || '', dataDir: box.dataDir || '',
          runDir: path.dirname(spec.resultFile), scratch: spec.env?.TMPDIR || '', extraRead: [BOTYARD, ...(box.extraRead || [])], hide: spec.hide || [], settings: sandboxSettings({ sandbox: box }),
          held: Array.isArray(spec.argsWhenHeld) ? { write: box.heldWrite || [] } : null, job: String(spec.env?.[RUN_VARS.jobId] || ''),
        })
        holding = plan.clear
        dropping = plan.drop
        claimHeld(holding)
        unmade = makeHeld(plan.make)
        return { words: plan.words, env: plan.env, key: layoutKey(bwrap, plan.words, { cwd: spec.cwd ? path.resolve(spec.cwd) : '', scratch: spec.env?.TMPDIR || '', run: path.dirname(spec.resultFile), gitOwn: plan.gitOwn, id: String(spec.runId || '') }) }
      }
      // A layout this machine's bubblewrap cannot build never stops a run: it runs as before, and says why. One that the
      // disk changed under (another job's folder removed) is made again from what is there now.
      const fit = await settleLayout(bwrap, layout, {
        file: probeFile(box.dataDir), over: scratchGone,
        between: async () => {
          clearHeld(holding)
          for (const file of dropping) fs.rmSync(file, { force: true })
          await hear()
        },
      })
      if (unmade.length) write('stderr', `Not held read-only in this run, because it could not be made: ${unmade.join(', ')}.\n`)
      for (const line of plan.notes) write('stderr', `${line}\n`)
      if (!fit.ok) {
        // Refused because the run's folder was taken away: that says nothing about this computer, and never drops the sandbox.
        if (scratchGone()) throw stopped(NO_SCRATCH)
        if (unready(fit)) throw stopped(unready(fit))
        held = sandboxLine({ why: `bubblewrap cannot build the sandbox here (${fit.why || 'no reason given'})` })
        write('stderr', `Not sandboxed: bubblewrap cannot build the sandbox here (${fit.why || 'no reason given'}). The run starts as before.\n`)
        plan = null
      }
    }
    if (plan) {
      const settings = sandboxSettings({ sandbox: box })
      env = plan.env
      const runsc = settings.gvisor && settings.network === 'closed' ? onPath('runsc', process.env) : ''
      there = { ...plan.repositories, whole: wholeOf(plan.repositories.open) }
      plan.tool = runsc ? 'gvisor' : 'bubblewrap'
      plan.runsc = runsc
      held = sandboxLine({ tool: plan.tool, network: plan.network, home: plan.home, write: plan.write, sessionBus: plan.sessionBus })
      heldBy = { tool: plan.tool, network: plan.network, home: plan.home, write: plan.write, hidden: plan.hidden.length, sessionBus: plan.sessionBus }
    }
  } else if (box) held = sandboxLine({ why: 'switched off in the settings' })
  // A tool whose own sandbox is left to this one (Codex in a worktree) is started that way only when this one holds it.
  const alt = plan && Array.isArray(spec.argsWhenHeld) ? launchable(spec.command, spec.argsWhenHeld, spec.env) : null
  const tool = alt?.found ? alt : found
  if (tool !== found) write('stderr', 'The tool\'s own sandbox is off for this run: the run is held by Botyard\'s sandbox.\n')
  // With no sandbox around the run (switched off, or refused here), the hidden places are still hidden where this
  // machine's bubblewrap can do that much: asked once per list, like the sandbox's own layout.
  let hide = spec.hide || []
  let wrap = plan ? bwrap : ''
  if (!plan && bwrap && hide.length) {
    let refused = false
    const fit = await settleLayout(bwrap, () => {
      // A hidden place that went away cannot be covered. Each time from the whole list: one that is back is hidden again.
      if (refused) hide = spec.hide.filter((place) => fs.existsSync(place))
      const words = hideWords(hide)
      return { words, env: spec.env, key: `${HIDE_KEY}${layoutKey(bwrap, words)}` }
    }, { file: probeFile(box?.dataDir), between: async () => { refused = true; await hear() } })
    if (fit.ok) wrap = bwrap
    else if (unready(fit)) throw stopped(unready(fit))
    else write('stderr', 'Botyard\'s keys are not hidden from this run: bubblewrap cannot start here. Only the tool\'s own rules keep it from them.\n')
  }
  const inside = bounded(tool.command, tool.args, { runId: spec.runId, limits: spec.limits || {}, hide, can, bwrap: wrap, sandbox: plan, runsc: plan?.runsc || '' })
  unit = inside.unit
  hidden = inside.hidden
  const start = { ...tool, command: inside.command, args: inside.args }
  // Getting ready can take minutes on a busy computer. One turn of the loop lets a Cancel that came in meanwhile be
  // heard; nothing waits between this look and the start of the tool.
  await new Promise((resolve) => setTimeout(resolve, 10))
  if (cancelled) throw stopped('')
  if (fs.existsSync(path.join(path.dirname(spec.resultFile), RUN_CLOSED))) throw stopped('Not started: the engine had already closed this run.')
  if (scratchGone()) throw stopped(NO_SCRATCH)
  // The broker for jobs the run starts to outlive it (detached.mjs): a folder in the run's own temp folder, which the
  // sandbox lets the run write, read by this keeper, which is outside the sandbox.
  const scratch = spec.env?.TMPDIR
  if (scratch && process.platform === 'linux' && path.isAbsolute(scratch)) {
    const dir = path.join(scratch, DETACH_FOLDER)
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      env = { ...env, [RUN_VARS.detachDir]: dir }
      const box = { plan, limits: spec.limits || {}, can, bwrap: wrap, runsc: plan?.runsc || '', hide }
      detacher = makeDetacher({ dir, runId: spec.runId, env, logDir: path.dirname(spec.resultFile), start: (req, n) => detachedStart(req, { runId: spec.runId, n, ...box }) })
    } catch { detacher = null }
    if (plan) {
      const asks = path.join(scratch, WORKTREE_FOLDER)
      try {
        fs.mkdirSync(asks, { recursive: true, mode: 0o700 })
        lender = makeLender({ dir: asks, git: plan.lend, job: String(spec.env?.[RUN_VARS.jobId] || '') })
        env = { ...env, [RUN_VARS.worktreeDir]: asks }
      } catch { lender = null }
    }
  }
  child = spawn(start.command, start.args, { cwd: spec.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true, ...start.options })
  if (detacher) detachTimer = setInterval(pollDetached, 1000)
  if (lender) lendTimer = setInterval(pollLender, 300)
} catch (err) {
  const why = err.stopped ?? notStarted(spec.command, err)
  if (why) write('stderr', `${why}\n`)
  finish(null, null, why)
}

if (child) {
  known({ tool: child.pid, unit })
  /** The tool and everything it started. */
  const stop = (signal) => { stopTree(child.pid, signal); if (unit) signalUnit(unit, signal).catch(() => {}) }
  const grace = () => setTimeout(() => stop('SIGKILL'), Math.max(1, Number(spec.graceSec) || 15) * 1000).unref()
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => write('stdout', chunk))
  // A tool that says it is refused for now (spec.refuseOn) and would only wait is stopped at once, with the reason.
  const refuseOn = (spec.refuseOn || []).map((w) => String(w).toLowerCase())
  let refused = false
  child.stderr.on('data', (chunk) => {
    write('stderr', chunk)
    if (!refused && refuseOn.length && refuseOn.some((w) => chunk.toLowerCase().includes(w))) {
      refused = true
      write('stderr', `${spec.refuseWhy || 'The tool was refused.'}\n`)
      stop('SIGTERM'); grace()
      child.removeAllListeners('close')
      child.on('close', () => finish(1, null, spec.refuseWhy || 'The tool was refused.'))
    }
  })
  child.on('error', (err) => { const why = notStarted(spec.command, err); write('stderr', `${why}\n`); finish(null, null, why) })
  // The tool is over when it exits. What it started may still hold its output open, so "close" may never come by
  // itself: after the grace everything in the scope is stopped, which closes the output and ends the run.
  child.on('exit', () => { exitedAt = Date.now(); if (unit) setTimeout(() => { sweep() }, endGraceMs).unref() })
  child.on('close', (code, signal) => finish(code, signal))
  child.stdin.on('error', () => { /* the tool closed its input early */ })
  child.stdin.end(spec.promptFile ? fs.readFileSync(spec.promptFile) : '')
  if (Number(spec.timeoutSec) > 0) {
    // Time the owner's Stop held the run (hold-runs.mjs) is not counted against its limit.
    const begun = Date.now()
    const runDir = path.dirname(spec.pidFile)
    const due = () => {
      const left = begun + Number(spec.timeoutSec) * 1000 + heldMs(runDir) - Date.now()
      const held = heldState(runDir).held
      if (left > 1000 || held) return void setTimeout(due, held ? 60_000 : left).unref()
      timedOut = true; write('stderr', `Stopped at its time limit of ${spec.timeoutSec} seconds.\n`); stop('SIGTERM'); grace()
    }
    setTimeout(due, Number(spec.timeoutSec) * 1000).unref()
  }
  stopTool = () => { stop('SIGTERM'); grace() }
}
