/** What a working bot is doing now, in plain words (lib/now.mjs). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { nowOf, shortPath, toolWords } from '../server/lib/now.mjs'

test('a path loses its worktree or home front', () => {
  assert.equal(shortPath('/home/v/nGen/app/.botyard/worktrees/NGE-1-fix/src/page.tsx'), 'src/page.tsx')
  assert.equal(shortPath('/home/v/nGen/app/src/ui/page.tsx'), 'src/ui/page.tsx')
  assert.equal(shortPath('page.tsx'), 'page.tsx')
})

test('each tool use reads as a plain step', () => {
  assert.equal(toolWords('bash', 'cd /home/v/app && npm test'), 'Running npm test')
  assert.equal(toolWords('Edit', '/x/worktrees/a/src/a.ts'), 'Editing src/a.ts')
  assert.equal(toolWords('read', '/x/worktrees/a/README.md'), 'Reading README.md')
  assert.equal(toolWords('grep', 'TODO'), 'Searching for TODO')
  assert.equal(toolWords('webfetch', 'https://x'), 'Reading a web page')
})

test('a run says its last step and the files it changed, each once, the latest five', () => {
  const items = [
    { kind: 'tool', name: 'edit', summary: '/x/worktrees/a/src/a.ts' },
    { kind: 'tool', name: 'write', summary: '/x/worktrees/a/src/b.ts' },
    { kind: 'tool', name: 'edit', summary: '/x/worktrees/a/src/a.ts' },
    { kind: 'tool', name: 'bash', summary: 'npm test' },
  ]
  assert.deepEqual(nowOf(items), { doing: 'Running npm test', files: ['src/a.ts', 'src/b.ts'], steps: 4 })
  assert.equal(nowOf([]).doing, 'Starting')
  assert.equal(nowOf([{ kind: 'thinking', text: '…' }]).doing, 'Thinking')
})
