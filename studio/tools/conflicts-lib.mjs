/**
 * What a store's record and its repositories say about merges that were refused. Read by conflicts-measure.mjs
 * (the numbers) and overlap-replay.mjs (what the overlap rule would have done about them). Reads only: the store is
 * opened read-only, the repositories are only asked for their history, and the trial merges (git merge-tree) write
 * their objects to a temporary folder, not into the repository.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { mustBeKnown } from '../server/lib/repositories.mjs'

/** The command line's options: `--name value`, and the bare flags. */
export function options(argv = process.argv.slice(2)) {
  const opt = (name, fallback = '') => { const i = argv.indexOf(`--${name}`); return i >= 0 ? String(argv[i + 1] || '') : fallback }
  const file = opt('store') || path.join(process.env.BOTYARD_HOME || path.join(os.homedir(), '.botyard'), 'studio.db')
  const days = Number(opt('days', '30')) || 30
  const until = opt('until') ? new Date(opt('until')).toISOString() : new Date().toISOString()
  return { opt, has: (name) => argv.includes(`--${name}`), file, days, until, from: new Date(Date.parse(until) - days * 86_400_000).toISOString(), cacheFile: opt('cache'), progress: argv.includes('--progress') }
}

/**
 * The record of a window of time: the jobs, their runs and folders, the repositories, and every commit the yard's
 * scripts said did not merge (`conflicts`), each with the merge made again against main as it stood then.
 */
export function conflictsIn({ file, from, until, cacheFile = '', progress = false }) {
  if (!fs.existsSync(file)) throw new Error(`No store at ${file}`)

  const db = new DatabaseSync(file, { readOnly: true })
  db.exec('PRAGMA busy_timeout = 5000')
  const unpack = (raw) => JSON.parse(typeof raw === 'string' ? raw : zlib.inflateSync(raw).toString())
  const rows = (sql, ...p) => db.prepare(sql).all(...p)

  /** What the yard's scripts write when a merge is refused. A bot that only mentions a conflict is not counted. */
  const REFUSED = /conflicts with main in |into main is not clean|does not merge cleanly into|main conflicted, so|FAIL(?:ED)? merges_clean|botyard-send-back: \d+ merge|^CONFLICT \(/m

  // ── the repositories ────────────────────────────────────────────────────────────────

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'conflicts-'))
  process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }))
  // Only in a repository that is known to be yours (lib/repositories.mjs): this reads the folders runs work in.
  const git = (cwd, a, env) => mustBeKnown(cwd) || execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28, timeout: 120_000, env: env ? { ...process.env, ...env } : process.env })
  const tryGit = (cwd, a, env) => { try { return git(cwd, a, env).trim() } catch (err) { return err.stdout ? { failed: String(err.stdout) } : null } }
  const repos = new Map()   // folder -> { root, main }
  function repoAt(cwd) {
    if (!cwd) return null
    if (repos.has(cwd)) return repos.get(cwd)
    let found = null
    const root = fs.existsSync(cwd) ? tryGit(cwd, ['rev-parse', '--show-toplevel']) : null
    if (typeof root === 'string' && root) {
      const main = ['main', 'master'].find((b) => typeof tryGit(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]) === 'string' && tryGit(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]))
      if (main) found = { root, main, name: path.basename(root) }
    }
    repos.set(cwd, found)
    return found
  }
  const projectRepos = new Map()
  for (const w of rows('SELECT project_id, cwd FROM project_workspaces ORDER BY is_primary DESC')) {
    const repo = repoAt(w.cwd)
    if (repo) projectRepos.set(w.project_id, [...(projectRepos.get(w.project_id) || []), repo].filter((r, i, all) => all.findIndex((x) => x.root === r.root) === i))
  }
  const allRepos = [...new Map([...projectRepos.values()].flat().map((r) => [r.root, r])).values()]
  const fullCommit = (repo, short) => { const out = tryGit(repo.root, ['rev-parse', '--verify', '-q', `${short}^{commit}`]); return typeof out === 'string' ? out : '' }

  /** The merge made again, apart: the files that conflict, [] when it is clean, null when it cannot be asked. */
  function trialMerge(repo, ours, theirs) {
    const objects = git(repo.root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim()
    const env = { GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects }
    fs.mkdirSync(env.GIT_OBJECT_DIRECTORY, { recursive: true })
    const out = tryGit(repo.root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], env)
    if (out === null) return null
    if (typeof out === 'string') return []
    return out.failed.split('\n').slice(1).map((l) => l.trim()).filter(Boolean)
  }

  // ── the record ──────────────────────────────────────────────────────────────────────

  const jobs = new Map(rows('SELECT id, identifier, title, status, priority, project_id, created_at FROM jobs').map((j) => [j.id, j]))
  const byCode = new Map([...jobs.values()].map((j) => [j.identifier, j]))
  const projects = new Map(rows('SELECT id, name FROM projects').map((p) => [p.id, p.name]))
  const spaces = rows('SELECT raw FROM workspaces').map((w) => unpack(w.raw))
  const spaceOfBranch = new Map(spaces.map((w) => [`${repoAt(w.cwd)?.root || path.dirname(path.dirname(path.dirname(w.cwd || '')))}\n${w.branchName}`, w]))
  const spaceOfJob = new Map(spaces.map((w) => [w.sourceIssueId, w]))
  const runsOf = new Map()
  for (const r of rows("SELECT id, job_id, agent_id, status, started_at, finished_at FROM runs WHERE started_at IS NOT NULL ORDER BY started_at")) {
    if (!runsOf.has(r.job_id)) runsOf.set(r.job_id, [])
    runsOf.get(r.job_id).push({ ...r, from: Date.parse(r.started_at), to: Date.parse(r.finished_at || until) })
  }
  const hours = (ms) => Math.round(ms / 360_000) / 10

  /** The job a commit was built on: the job whose branch holds it, else the job the words name ("Check LH-12: ..."), else the job spoken on. */
  function buildJobOf(repo, commit, spokenOn) {
    if (repo && commit) {
      const held = tryGit(repo.root, ['for-each-ref', '--format=%(refname:short)', '--contains', commit, 'refs/heads'])
      for (const branch of typeof held === 'string' ? held.split('\n').filter((b) => b && b !== repo.main) : []) {
        const space = spaceOfBranch.get(`${repo.root}\n${branch}`)
        if (space && jobs.has(space.sourceIssueId)) return jobs.get(space.sourceIssueId)
        const code = /^([A-Z]+-\d+)/.exec(branch)?.[1]
        if (code && byCode.has(code)) return byCode.get(code)
      }
    }
    const named = /^(?:Check|Review|Recheck)\s+([A-Z]+-\d+)/i.exec(spokenOn.title || '')?.[1]
    return (named && byCode.get(named)) || spokenOn
  }

  /**
   * A repository's recent history, read once: for each commit, the commit on main's own line (first parent) that
   * brought it in. A commit that is on that line itself was made straight on main.
   */
  const histories = new Map()
  function historyOf(repo) {
    if (histories.has(repo.root)) return histories.get(repo.root)
    const since = new Date(Date.parse(from) - 45 * 86_400_000).toISOString()
    const commits = new Map()
    for (const l of git(repo.root, ['log', `--since=${since}`, '--format=%H%x09%P%x09%ct%x09%s', repo.main]).split('\n').filter(Boolean)) {
      const [sha, parents, at, ...subject] = l.split('\t')
      commits.set(sha, { sha, parents: parents ? parents.split(' ') : [], at: Number(at) * 1000, subject: subject.join('\t') })
    }
    const line = []   // main's own line, newest first
    for (let at = git(repo.root, ['rev-parse', repo.main]).trim(); commits.has(at); at = commits.get(at).parents[0]) line.push(at)
    const onLine = new Set(line)
    const landedBy = new Map()
    for (const sha of [...line].reverse()) {
      landedBy.set(sha, sha)
      const todo = commits.get(sha).parents.slice(1)
      while (todo.length) {
        const next = todo.pop()
        if (!commits.has(next) || onLine.has(next) || landedBy.has(next)) continue
        landedBy.set(next, sha)
        todo.push(...commits.get(next).parents)
      }
    }
    const out = { commits, line, onLine, landedBy }
    histories.set(repo.root, out)
    return out
  }
  /** Main as it stood at a moment: the newest commit on its own line made before then. */
  const mainAt = (repo, when) => { const h = historyOf(repo); return h.line.find((sha) => h.commits.get(sha).at <= Date.parse(when)) || '' }

  /** The job a commit on main came from: the merge that brought it in is named after the job ("Merge: <title>"), or it names a job code. */
  function jobOfMainCommit(repo, sha, project) {
    const h = historyOf(repo)
    const own = h.commits.get(sha); const landing = h.commits.get(h.landedBy.get(sha) || sha) || own
    if (!own) return { job: null, landedAt: 0, direct: false, subject: '' }
    const direct = h.onLine.has(sha)
    const title = /^Merge: (.+)$/.exec(landing.subject)?.[1]
    let job = null
    if (title) job = [...jobs.values()].filter((j) => j.title === title && (!project || j.project_id === project)).sort((a, b) => Math.abs(Date.parse(a.created_at) - landing.at) - Math.abs(Date.parse(b.created_at) - landing.at))[0] || [...jobs.values()].find((j) => j.title === title) || null
    if (!job && !direct) { const code = /\b([A-Z]{2,5}-\d+)\b/.exec(`${own.subject} ${landing.subject}`)?.[1]; job = (code && byCode.get(code)) || null }
    return { job, landedAt: landing.at, direct, subject: own.subject }
  }

  // ── the conflicts ───────────────────────────────────────────────────────────────────

  /** Trial merges already made, kept between runs when --cache names a file (each one takes seconds in a large repository). */
  const cache = cacheFile && fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {}
  const cached = (key, make) => { if (!(key in cache)) { cache[key] = make(); if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify(cache)) } return cache[key] }

  const chats = new Set(rows('SELECT id FROM jobs WHERE conversation_agent_id IS NOT NULL').map((j) => j.id))
  const said = rows('SELECT c.id, c.job_id, c.body, c.created_at FROM comments c WHERE c.created_at >= ? AND c.created_at <= ? AND c.deleted_at IS NULL ORDER BY c.created_at', from, until).filter((c) => jobs.has(c.job_id) && !chats.has(c.job_id) && REFUSED.test(c.body))
  const HEX = '([0-9a-f]{7,40})'
  /** The commits a comment says did not merge, each with how firmly: [commit, firm, files named, said by a proof list with no file]. */
  function refusedIn(body) {
    const out = []
    const files = (list) => String(list || '').split(',').map((f) => f.trim().replace(/[`.]+$/, '').replace(/^`/, '')).filter((f) => f && !/\s/.test(f) && /[./]/.test(f))
    for (const m of body.matchAll(new RegExp(`REFUSED: ${HEX} conflicts with main in ([^;\\n]+)`, 'g'))) out.push([m[1], true, files(m[2]), false])
    for (const m of body.matchAll(new RegExp(`(?:merging|Merging) ${HEX} into (?:\\S+ )?main (?:is not clean|conflicted)`, 'g'))) out.push([m[1], true, [], false])
    // A proof list's line, or a check that quotes it: the commit is the one the proof was run on, else the one the work is sent back from.
    if (/FAIL(?:ED)? merges_clean/.test(body)) {
      const commit = new RegExp(`--commit ${HEX}`).exec(body)?.[1] || new RegExp(`from commit ${HEX}`).exec(body)?.[1] || ''
      const named = files(/FAIL(?:ED)? merges_clean: conflicts with \w+: ([^\n`]+)/.exec(body)?.[1])
      if (commit && !out.some((o) => commit.startsWith(o[0]) || o[0].startsWith(commit))) out.push([commit, false, named, /see git merge-tree/.test(body) && !named.length])
    }
    if (!out.length && /does not merge cleanly into|botyard-send-back: \d+ merge|^CONFLICT \(/m.test(body)) {
      const commit = new RegExp(`from commit ${HEX}`).exec(body)?.[1] || new RegExp(`\\b${HEX}\\b does not merge`).exec(body)?.[1] || ''
      out.push([commit, /does not merge cleanly into|botyard-send-back: \d+ merge/.test(body), [], false])
    }
    return out
  }

  const found = new Map()   // key -> conflict
  for (const c of said) {
    const spokenOn = jobs.get(c.job_id)
    const candidates = [...(projectRepos.get(spokenOn.project_id) || []), ...allRepos]
    // A bot's own words ("the landing of d483642ca now conflicts with main in ...") name a commit less exactly: every
    // commit named beside such words is tried, and counts only when the merge made again does conflict.
    const exact = refusedIn(c.body)
    const near = c.body.split('\n').filter((l) => REFUSED.test(l) || /conflicts? with (?:current )?main/.test(l)).join('\n')
    const loose = [...new Set([...near.matchAll(/\b[0-9a-f]{7,40}\b/g)].map((m) => m[0]).filter((h) => /[a-f]/.test(h) && /\d/.test(h)))]
      .filter((h) => !exact.some((e) => e[0] && (e[0].startsWith(h) || h.startsWith(e[0])))).map((h) => [h, false, [], false, true])
    for (const [hex, firm, listed, noNames, onlyIfItConflicts] of [...exact, ...loose]) {
      let repo = null; let commit = ''
      if (hex) for (const r of candidates) { const full = fullCommit(r, hex); if (full) { repo = r; commit = full; break } }
      if (!repo) repo = (projectRepos.get(spokenOn.project_id) || [])[0] || null
      // Without a commit that is still there, only the yard's own refusal counts: a bot's words alone are not a conflict.
      if (!commit && !firm) continue
      const key = commit ? `${repo.root}\n${commit}` : `${c.job_id}\n${c.created_at.slice(0, 10)}`
      if (onlyIfItConflicts && !commit) continue
      const one = found.get(key) || { repo, commit, at: c.created_at, spokenOn: new Set(), refusals: 0, listed: new Set(), firm: false, noNames: 0, loose: Boolean(onlyIfItConflicts) }
      if (!onlyIfItConflicts) one.loose = false
      one.refusals += 1; one.spokenOn.add(spokenOn.identifier); for (const f of listed) one.listed.add(f)
      one.firm ||= firm; if (noNames) one.noNames += 1
      found.set(key, one)
    }
  }

  const conflicts = cache[`conflicts:${from}:${until}`] || []
  let nth = 0
  if (conflicts.length) found.clear()
  for (const one of found.values()) {
    if (progress) process.stderr.write(`\r${++nth} of ${found.size}`)
    const spokenOn = byCode.get([...one.spokenOn][0])
    const job = buildJobOf(one.repo, one.commit, spokenOn)
    const out = { job: job.identifier, title: job.title, project: projects.get(job.project_id) || '(no project)', repo: one.repo?.name || '', commit: one.commit.slice(0, 12), at: one.at, refusals: one.refusals, noNames: one.noNames, firm: one.firm, spokenOn: [...one.spokenOn], files: [...one.listed], others: [], verdict: one.listed.size ? 'the words name the files' : 'cannot be made again' }
    if (one.repo && one.commit) {
      const mainThen = mainAt(one.repo, one.at)
      const base = mainThen ? tryGit(one.repo.root, ['merge-base', mainThen, one.commit]) : null
      if (typeof base === 'string' && base) {
        const again = cached(`${one.repo.root}:${mainThen}:${one.commit}`, () => trialMerge(one.repo, mainThen, one.commit))
        if (again?.length) { out.files = again; out.verdict = 'conflicts when made again' }
        else if (again && one.loose) continue
        else if (again && !one.listed.size) out.verdict = 'clean when made again'
        const h = historyOf(one.repo)
        out.behind = Math.max(0, h.line.indexOf(base) - h.line.indexOf(mainThen))
        // Who changed the same files on main's side since the two parted.
        const seen = new Map()
        const log = out.files.length ? tryGit(one.repo.root, ['log', '--no-merges', '--format=%x01%H', '--name-only', `${base}..${mainThen}`, '--', ...out.files.slice(0, 60)]) : ''
        for (const part of typeof log === 'string' ? log.split('\x01').filter(Boolean) : []) {
          const [sha, ...names] = part.split('\n').map((l) => l.trim()).filter(Boolean)
          const from1 = jobOfMainCommit(one.repo, sha, job.project_id)
          const who = from1.job && from1.job.id !== job.id ? from1.job.identifier : from1.job ? '' : from1.direct ? 'straight on main' : 'unknown job'
          if (!who) continue
          const o = seen.get(who) || { who, files: new Set(), landedAt: from1.landedAt, subject: from1.subject }
          for (const f of names) if (out.files.includes(f)) o.files.add(f)
          o.landedAt = Math.min(o.landedAt, from1.landedAt); seen.set(who, o)
        }
        out.others = [...seen.values()].map((o) => ({ ...o, files: [...o.files] }))
      }
    }
    if (one.loose && out.verdict !== 'conflicts when made again') continue
    out.real = out.verdict === 'conflicts when made again' || out.verdict === 'the words name the files' || (out.verdict === 'cannot be made again' && one.firm)
    // Side by side: both jobs had a run going at the same moment, before the refusal.
    const mine = (runsOf.get(job.id) || []).filter((r) => r.from <= Date.parse(one.at))
    const space = spaceOfJob.get(job.id)
    out.startedAt = mine[0]?.from || (space ? Date.parse(space.openedAt) : null)
    for (const o of out.others) {
      const other = byCode.get(o.who)
      if (!other) continue
      const theirs = (runsOf.get(other.id) || []).filter((r) => r.from <= o.landedAt)
      let together = 0
      for (const a of mine) for (const b of theirs) together += Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from))
      o.togetherMinutes = Math.round(together / 60_000)
      o.otherStartedAt = theirs[0]?.from || null
      const myEnd = mine.at(-1)?.to || 0
      // How the two stood: ran at the same moment; or one had ended its runs and waited to land while the other built.
      o.how = together > 0 ? 'ran side by side'
        : out.startedAt && o.otherStartedAt && o.otherStartedAt < out.startedAt && o.landedAt > out.startedAt ? 'the other was built and not yet in main when this one started'
        : o.otherStartedAt && myEnd && o.otherStartedAt > myEnd ? 'this one was built and waited; the other started after'
        : 'one after the other'
      // Had this one waited for the other to land: how long, counted from its own first run.
      o.waitToLandMinutes = out.startedAt && o.landedAt > out.startedAt ? Math.round((o.landedAt - out.startedAt) / 60_000) : 0
    }
    // What it cost: runs on the job after the first refusal (the fix rounds; a check or a landing run again is on another job).
    const after = (runsOf.get(job.id) || []).filter((r) => r.from > Date.parse(one.at))
    out.runsAfter = after.length; out.hoursAfter = hours(after.reduce((n, r) => n + (r.to - r.from), 0))
    out.jobStatus = job.status
    conflicts.push(out)
  }
  if (cacheFile && !cache[`conflicts:${from}:${until}`]) { cache[`conflicts:${from}:${until}`] = conflicts; fs.writeFileSync(cacheFile, JSON.stringify(cache)) }
  return { db, rows, unpack, jobs, byCode, projects, spaces, spaceOfJob, runsOf, repoAt, allRepos, historyOf, mainAt, git, tryGit, cached, said, conflicts, hours }
}
