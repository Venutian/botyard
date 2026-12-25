/**
 * A bot file's "reads" opens folders to the bot's runs, to read and never to write, on every AI: the crew's own
 * seeder code (crew_set.py) makes the settings of a made-up bot, and a real sandboxed run with them tries the folders.
 * A bot without the field does not see them, and nothing above them is shown.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandboxSettings } from '../server/engine/sandbox.mjs'
import { can, keep, world } from './fixtures/sandbox-world.mjs'

const crew = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'crew')
const READS = ['~/kit/takes', '~/kit/env', '~/.cache/models/store']

/** The engine settings of two made-up bots on one AI, as the seeder works them out. */
const seeded = (dir, ai) => JSON.parse(execFileSync('python3', ['-c', `
import json, os, sys
sys.path.insert(0, sys.argv[1])
import crew_set
d, ai = sys.argv[2], sys.argv[3]
os.makedirs(d, exist_ok=True)
base = {'role': 'builder', 'title': 't', 'does': 'd', 'ai': ai, 'model': 'm', 'effort': 'low', 'minutes': 5}
for slug, extra in (('reader', {'name': 'Reader', 'reads': json.loads(sys.argv[4])}), ('other', {'name': 'Other'})):
    json.dump({**base, **extra}, open(f'{d}/{slug}.json', 'w'))
json.dump({'studio': 's', 'bots': ['reader', 'other']}, open(f'{d}/crew.json', 'w'))
places = crew_set.Places(env={'HOME': '/h', 'PATH': ''}, crew='/h/crew', projects='/h/work')
files = crew_set.CrewSet(places=places, own='', repo_dir=d)
print(json.dumps({slug: files.build(slug)['config'].get('sandbox') for slug in ('reader', 'other')}))
`, crew, dir, ai, JSON.stringify(READS)], { encoding: 'utf8' }))

const TRIES = `
try() { if sh -c "$2" >/dev/null 2>&1; then echo "$1=yes"; else echo "$1=no"; fi; }
for d in kit/takes kit/env .cache/models/store; do
  try "read:$d" "cat \\"$HOME/$d/a.txt\\""
  try "write:$d" "echo x > \\"$HOME/$d/new.txt\\""
  try "overwrite:$d" "echo x > \\"$HOME/$d/a.txt\\""
done
try read-parent 'cat "$HOME/kit/token"'
try read-cache-parent 'cat "$HOME/.cache/models/token"'
try write-parent 'echo x > "$HOME/kit/new.txt"'
`

const ADAPTERS = { claude: 'claude_local', codex: 'codex_local', gemini: 'gemini_local', free: 'opencode_local' }

for (const [ai, adapterType] of Object.entries(ADAPTERS)) {
  test(`a bot's "reads" on ${ai}: read, never written, parents hidden, unseen without the field`, { skip: !can.ok && 'bubblewrap cannot start here' }, async () => {
    const w = world(os.tmpdir())   // a home under /tmp is held the same way, and needs no writable home
    for (const d of ['kit/takes', 'kit/env', '.cache/models/store']) {
      fs.mkdirSync(path.join(w.home, d), { recursive: true })
      fs.writeFileSync(path.join(w.home, d, 'a.txt'), 'take\n')
    }
    for (const t of ['kit/token', '.cache/models/token']) fs.writeFileSync(path.join(w.home, t), 'secret\n')
    const bots = seeded(path.join(w.dir, 'bots'), ai)
    assert.deepEqual(bots, { reader: { read: READS }, other: null })
    for (const [slug, sees] of [['reader', 'yes'], ['other', 'no']]) {
      const settings = sandboxSettings({}, bots[slug], adapterType)
      const { out, scratch } = await keep(w, `${ai}-${slug}`, TRIES, { ...settings, adapterType })
      const got = Object.fromEntries(out.trim().split('\n').map((l) => l.split('=')))
      const want = { 'read-parent': 'no', 'read-cache-parent': 'no', 'write-parent': 'no' }
      for (const d of ['kit/takes', 'kit/env', '.cache/models/store']) Object.assign(want, { [`read:${d}`]: sees, [`write:${d}`]: 'no', [`overwrite:${d}`]: 'no' })
      assert.deepEqual(got, want, `${slug} on ${ai}`)
      fs.rmSync(scratch, { recursive: true, force: true })
    }
    for (const d of ['kit/takes', 'kit/env', '.cache/models/store']) assert.equal(fs.readFileSync(path.join(w.home, d, 'a.txt'), 'utf8'), 'take\n')
    fs.rmSync(w.dir, { recursive: true, force: true })
  })
}
