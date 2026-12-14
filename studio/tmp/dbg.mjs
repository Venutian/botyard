import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { readAll } from '../server/lib/heavy.mjs'
import { inDetachedScope } from '../server/engine/leftovers.mjs'
const p = spawn('sleep', ['30'], { env: { ...process.env, BOTYARD_RUN_ID: 'x1' }, stdio: 'ignore' })
await new Promise((r) => setTimeout(r, 200))
const got = readAll().get(p.pid)
console.log('READ', !!got, got?.env?.BOTYARD_RUN_ID, inDetachedScope(p.pid), fs.readFileSync(`/proc/${p.pid}/cgroup`, 'utf8').trim(), '|', fs.readFileSync('/proc/self/cgroup','utf8').trim())
p.kill('SIGKILL')
