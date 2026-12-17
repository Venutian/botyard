// The map's Studio class gets its methods from studio.js and from parts copied onto it with Object.assign
// (studio-shape-acts.js, studio-tracks.js and others). A part's method with the same name as one of the class's
// own, or of another part, silently takes its place: a key pasted on a card once went to Setup's key route that
// way, because both were called `_saveKey`. This test fails on any name defined twice.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const ui = new URL('../src/ui/', import.meta.url)
const source = fs.readFileSync(new URL('studio.js', ui), 'utf8')

/** The class's own methods: each starts a line two spaces in, between `class Studio` and its closing brace. */
function ownMethods() {
  const body = source.slice(source.indexOf('\nexport class Studio'), source.indexOf('\n}\n', source.indexOf('\nexport class Studio')))
  const names = [...body.matchAll(/^ {2}(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?\*?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)].map((m) => m[1])
  return names.filter((n) => !['if', 'for', 'while', 'switch', 'catch', 'function'].includes(n))
}

/** Each part copied onto the class, in the order studio.js copies them: [factory name, the file it comes from]. */
function parts() {
  const from = Object.fromEntries([...source.matchAll(/^import \{([^}]+)\} from '\.\/([\w-]+\.js)'/gm)]
    .flatMap(([, names, file]) => names.split(',').map((n) => [n.trim(), file])))
  return [...source.matchAll(/^Object\.assign\(Studio\.prototype, (\w+)\(/gm)].map(([, fn]) => [fn, from[fn]])
}

test('the class has its own methods and its parts to check', () => {
  const own = ownMethods()
  assert.ok(own.length > 100, `read ${own.length} of the class's own methods`)
  for (const name of ['openJob', '_saveCardKey', '_later', '_bringBack', 'constructor']) assert.ok(own.includes(name), name)
  assert.ok(parts().length >= 7, 'every Object.assign part is found')
  for (const [fn, file] of parts()) assert.ok(file, `${fn} is imported from a file`)
})

test('no method is defined twice across the class and the parts copied onto it', async () => {
  const where = new Map()
  const clashes = []
  const add = (name, place) => {
    if (where.has(name)) clashes.push(`${name}: ${where.get(name)} and ${place}`)
    else where.set(name, place)
  }
  for (const name of new Set(ownMethods())) add(name, 'studio.js')
  for (const [fn, file] of parts()) {
    const made = (await import(new URL(file, ui)))[fn]({ call() {}, STAGE: {} })
    for (const name of Object.keys(made)) add(name, file)
  }
  assert.deepEqual(clashes, [], 'one of each pair takes the other\'s place: rename one')
})
