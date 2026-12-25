/**
 * Where Botyard keeps things: the one place a folder name comes from.
 *
 * A yard's home is `$BOTYARD_HOME`, by default `~/.botyard`:
 *
 *   studio.db, runs/, files/   the store and what runs leave behind   dataDir()
 *   repositories.json          whose git each project folder uses     lib/repositories.mjs
 *   run-logs/                  every run's log, and the timetable's    runLogs()
 *   crew/                      bots, instructions, the crew's state    crewDir()
 *   keys/                      pasted keys, readable by you alone      keysDir()
 *   config/                    paired phones, limits, the away link    configDir()
 *   projects/                  projects fetched from an address        projectsDir()
 *   tools/                     tools of your own for the Tools page    toolsDir() (yours to make)
 *   tool-runs/                 what the Tools page's runs leave        toolRunsDir()
 *
 * Every call makes the folder if it is missing. Nothing here reads what is inside one. A test gets
 * an empty yard by setting `BOTYARD_HOME` to a temp folder.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The repository's own folders: the code, never a yard's data. */
/**
 * A text with this computer's home folder written as `~`: a path a bot wrote in a question reads shorter, and the
 * owner's account name is not printed on a card.
 */
export const homeShort = (text, homeDir = os.homedir()) => (homeDir && homeDir !== path.sep ? String(text ?? '').split(homeDir + path.sep).join(`~${path.sep}`) : String(text ?? ''))

export const studioRoot = () => STUDIO
export const repoRoot = () => path.dirname(STUDIO)
export const crewScripts = () => path.join(repoRoot(), 'crew')

const userHome = (env) => env.HOME || env.USERPROFILE || os.homedir()

function made(dir, mode) {
  fs.mkdirSync(dir, { recursive: true, ...(mode ? { mode } : {}) })
  // mkdir's mode is cut by the umask and does nothing to a folder that was already there.
  if (mode && process.platform !== 'win32') { try { fs.chmodSync(dir, mode) } catch { /* not ours to change */ } }
  return dir
}

/** Where each folder is, without making anything: for a page or a test that only wants to say. */
export function places(env = process.env) {
  const chosen = (env.BOTYARD_HOME || '').trim()
  const root = path.resolve(chosen || path.join(userHome(env), '.botyard'))
  return {
    home: root,
    data: root,
    runLogs: path.join(root, 'run-logs'),
    crew: path.join(root, 'crew'),
    keys: path.join(root, 'keys'),
    config: path.join(root, 'config'),
    projects: path.join(root, 'projects'),
    tools: path.join(root, 'tools'),
    toolRuns: path.join(root, 'tool-runs'),
  }
}

export const home = (env = process.env) => made(places(env).home)
/** The store and the map's saved files sit in the home folder itself. */
export const dataDir = (env = process.env) => made(places(env).data)
export const runLogs = (env = process.env) => made(places(env).runLogs)
export const crewDir = (env = process.env) => made(places(env).crew)
/** Keys are for the owner's eyes only: the folder is closed to everyone else on the computer. */
export const keysDir = (env = process.env) => made(places(env).keys, 0o700)
/** Paired phones and the door's own token are in here: closed to everyone else as well. */
export const configDir = (env = process.env) => made(places(env).config, 0o700)
/** Where a project fetched from an address is put, when the person names no folder of their own. */
export const projectsDir = (env = process.env) => made(places(env).projects)
/** Tools of the yard's own (docs/tools.md): one folder each, the owner's to make, so it is never made here. */
export const toolsDir = (env = process.env) => places(env).tools
/** Every run the Tools page started: its record, its output and what it made. */
export const toolRunsDir = (env = process.env) => made(places(env).toolRuns)
