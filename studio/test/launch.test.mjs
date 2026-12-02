/** The Launch page (lib/launch.mjs, docs/launch.md): each channel read as one plain state, never shown as live unread. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { appleState, checkAll, githubState, launchPage, playState, readState, tellState } from '../server/lib/launch.mjs'

const NOW = Date.parse('2026-11-18T20:00:00Z')
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('Google Play\'s tracks read as one state: a draft waits for the owner, a rollout says its share, testing waits for the crew', () => {
  assert.equal(playState([]).state, 'Nothing uploaded yet')
  const internal = playState([{ track: 'internal', releases: [{ name: '2.0.1', versionCodes: ['17'], status: 'completed' }] }])
  assert.equal(internal.state, 'Internal testing 2.0.1 (17)')
  assert.equal(internal.waits, 'crew')
  const draft = playState([{ track: 'production', releases: [{ name: '2.0.1', versionCodes: ['17'], status: 'draft' }, { name: '2.0.0', status: 'completed' }] }])
  assert.equal(draft.state, 'Production draft 2.0.1 (17)')
  assert.equal(draft.waits, 'owner')
  const rolling = playState([{ track: 'production', releases: [{ name: '2.0.1', status: 'inProgress', userFraction: 0.2 }] }])
  assert.equal(rolling.state, 'Rolling out 2.0.1 to 20%')
  assert.match(rolling.detail, /Google does not say whether a release is in review/)
  assert.equal(playState([{ track: 'production', releases: [{ name: '2.0.0', status: 'completed' }] }]).state, 'Live 2.0.0')
  // A release named with its code says the code once.
  assert.equal(playState([{ track: 'production', releases: [{ name: '44 (1.0.0)', versionCodes: ['44'], status: 'completed' }] }]).state, 'Live 44 (1.0.0)')
  assert.equal(playState([{ track: 'production', releases: [{ name: '2.0.1', status: 'halted' }] }]).tone, 'bad')
})

test('the App Store\'s newest version reads as its review state, with the newest build beside it', () => {
  assert.equal(appleState([], []).state, 'No version yet')
  const waiting = appleState([{ versionString: '2.0.1', appStoreState: 'WAITING_FOR_REVIEW' }], [{ version: '17', processingState: 'VALID' }])
  assert.equal(waiting.state, 'Waiting for review 2.0.1')
  assert.equal(waiting.waits, 'store')
  assert.match(waiting.detail, /Newest build 17: valid/)
  assert.equal(appleState([{ versionString: '2.0.1', appStoreState: 'PENDING_DEVELOPER_RELEASE' }]).waits, 'owner')
  assert.equal(appleState([{ versionString: '2.0.1', appStoreState: 'REJECTED' }]).waits, 'crew')
})

test('a GitHub draft waits for the owner\'s yes; a published release is shown as published', () => {
  assert.equal(githubState([]).state, 'No release yet')
  const draft = githubState([{ draft: true, tag_name: 'v1.9.0' }, { draft: false, tag_name: 'v1.8.0' }])
  assert.equal(draft.state, 'Draft v1.9.0 waits for you')
  assert.equal(draft.waits, 'owner')
  assert.equal(githubState([{ draft: false, tag_name: 'v1.8.0' }]).state, 'Published v1.8.0')
})

test('a check reads every channel, says "not known" without a key, keeps what people told, and writes each change to the history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'))
  const file = path.join(dir, 'state.json')
  const plan = {
    found: true,
    products: [
      { name: 'Lamp', kind: 'app', channels: { play: { package: 'com.example.lamp' }, appstore: { bundle: 'com.example.lamp' } } },
      { name: 'Site', kind: 'web', channels: { web: { url: 'https://example.test/' }, github: { repo: 'acme/site' } } },
      { name: 'Quest', kind: 'game', channels: { steam: { missing: 'the Steam app id' }, crazygames: { told: true } } },
    ],
  }
  const fetcher = async (url) => {
    if (url === 'https://example.test/') return new Response('<html>', { status: 200 })
    if (url === 'https://example.test/version.json') return json({ version: '3.1.0' })
    if (url.startsWith('https://api.github.com/repos/acme/site/releases')) return json([{ draft: true, tag_name: 'v3.2.0' }, { draft: false, tag_name: 'v3.1.0' }])
    return json({}, 404)
  }
  const state = await checkAll({ fetcher, useGh: false, now: NOW, plan, file, keys: {} })
  // No store key: the cell is not known, and waits on the owner's key, never shown as live.
  assert.equal(state.cells['Lamp|play'].state, 'Not known: no Google Play key')
  assert.equal(state.cells['Lamp|play'].how, 'none')
  assert.equal(state.cells['Lamp|appstore'].waits, 'owner')
  assert.equal(state.cells['Site|web'].state, 'Live 3.1.0')
  assert.equal(state.cells['Site|github'].state, 'Draft v3.2.0 waits for you')
  assert.equal(state.cells['Quest|steam'].state, 'Not set up')
  assert.equal(state.cells['Quest|crazygames'].state, 'Not told yet')
  assert.equal(state.history.length, 6)
  // A channel with no API is told by a person, kept with its age, and turns amber after a week.
  tellState({ product: 'Quest', channel: 'crazygames', state: 'Basic launch, day 3', tone: 'go' }, { now: NOW, file, plan })
  assert.throws(() => tellState({ product: 'Quest', channel: 'poki', state: 'x' }, { now: NOW, file, plan }), /no such channel/)
  const again = await checkAll({ fetcher, useGh: false, now: NOW + 8 * 24 * 3600_000, plan, file, keys: {} })
  assert.equal(again.cells['Quest|crazygames'].state, 'Basic launch, day 3')
  assert.equal(again.cells['Quest|crazygames'].how, 'told')
  assert.equal(again.cells['Quest|crazygames'].tone, 'look')
  // Nothing else changed, so the history has only the telling.
  assert.equal(readState(file).history.length, 7)
  // The page: a column per channel in use, the next step and who it waits on, and the readiness list.
  const page = launchPage({ plan, state: readState(file), keys: {}, now: NOW })
  assert.deepEqual(page.channels.map((c) => c.id), ['play', 'appstore', 'web', 'github', 'steam', 'crazygames'])
  const lamp = page.rows.find((r) => r.name === 'Lamp')
  assert.equal(lamp.cells.web, null)
  assert.deepEqual(lamp.next, { channel: 'Google Play', text: 'Add the Google Play key on its row in Connectors', waits: 'you' })
  assert.ok(lamp.readiness.some((i) => i.text === 'Google Play key added' && i.state === 'yours'))
  assert.ok(lamp.readiness.some((i) => i.group === 'Payments' && i.state === 'unknown'))
  assert.equal(page.rows.find((r) => r.name === 'Site').next.waits, 'you')
})

test('the board lists what waits for you first, then a column per channel and a row per product; an unread cell has no colour of its own, an unused one is blank', async () => {
  const { launchScreen, productScreen } = await import('../src/ui/studio-launch.js')
  const data = {
    planFound: true, planFile: '~/.botyard/launch-plan.json', checkedAt: NOW,
    channels: [{ id: 'play', name: 'Google Play' }, { id: 'web', name: 'Web' }],
    rows: [{ name: 'Lamp', note: '', next: { channel: 'Google Play', text: 'Add the Google Play key on its row in Connectors', waits: 'you' },
      cells: { play: { state: 'Not known: no Google Play key', how: 'none', tone: 'wait', checkedAt: NOW, waits: 'owner', next: 'Add the Google Play key on its row in Connectors' }, web: null },
      readiness: [{ group: 'Keys', text: 'Google Play key added', state: 'yours', detail: 'Add it once on its row in Connectors' }], history: [] }],
  }
  const board = launchScreen(data)
  assert.match(board, /<th>Google Play<\/th><th>Web<\/th>/)
  // What waits for you: one line per step with the button that does it, counted from the cells.
  assert.match(board, /<h3 id="launch-yours-h">1 step waits for you<\/h3>/)
  assert.match(board, /data-act="launch-step" data-go="connectors" data-name="Lamp">Add the key</)
  // Unread: the dashed mark and muted text, never a colour of its own; the time is said once, not per cell.
  assert.match(board, /<td class="unread" data-ch="Google Play"><span class="st"><svg class="g g-none"[^]*?Not known: no Google Play key/)
  assert.equal((board.match(/Read from each channel/g) || []).length, 1)
  // A channel the product is not on is a blank cell: no dash, no words.
  assert.match(board, /<td class="empty" data-ch="Web"><\/td>/)
  assert.doesNotMatch(board, /–/)
  assert.match(board, /data-act="launch-check"/)
  // Nothing for the owner: one quiet line instead of the yellow block.
  const clear = launchScreen({ ...data, rows: [{ ...data.rows[0], cells: { play: { state: 'Live 1.0', how: 'read', tone: 'ok' }, web: null } }] })
  assert.match(clear, /Nothing waits for you\./)
  assert.doesNotMatch(clear, /launch-yours/)
  const page = productScreen(data, 'Lamp')
  assert.match(page, /<span class="mark">Yours<\/span>Google Play key added/)
  // A channel that cannot be read can be told where it stands.
  assert.match(page, /data-part="launch-tell"/)
  assert.match(launchScreen({ planFound: false, planFile: '~/x.json' }), /No launch plan yet/)
})

test('a store that refuses the key for one app says which step fixes it, and waits on the owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'))
  const plan = { found: true, products: [{ name: 'Lamp', kind: 'app', channels: { play: { package: 'com.example.lamp' } } }] }
  const fetcher = async (url) => (String(url).includes('oauth2') ? json({ access_token: 't', expires_in: 3600 }) : json({ error: { message: 'The caller does not have permission' } }, 403))
  const key = { secret: { account: { client_email: 'release-bot', private_key: (await import('node:crypto')).generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) }, packageName: '' } }
  const state = await checkAll({ fetcher, useGh: false, now: NOW, plan, file: path.join(dir, 's.json'), keys: { play: key } })
  const c = state.cells['Lamp|play']
  assert.equal(c.state, 'Not known: the key may not see this app')
  assert.equal(c.waits, 'owner')
  assert.match(c.next, /give the key's service account access to com\.example\.lamp/)
  assert.match(c.detail, /403/)
})

test('Prepare release starts one release on the release track per product, with its store ids, and refuses a second', async () => {
  const { startRelease } = await import('../server/lib/launch.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-rel-'))
  const file = path.join(dir, 's.json')
  const plan = { found: true, release: { track: 'release-app', inputs: { builder: 'Builder', writer: 'Writer', artist: 'Artist' } }, products: [
    { name: 'Lamp', project: 'Harbour', kind: 'app', channels: { play: { package: 'com.example.lamp' }, appstore: { bundle: 'com.example.lamp' } } },
    { name: 'Site', kind: 'web', channels: { web: { url: 'https://example.test/' } } },
  ] }
  const asked = []
  let status = 'working'
  const fetcher = async (url, init = {}) => {
    const p = new URL(url).pathname.replace('/api', '')
    if (init.method === 'POST') asked.push({ p, body: JSON.parse(init.body) })
    if (p === '/companies') return json([{ id: 'co', status: 'active' }])
    if (p === '/companies/co/projects') return json([{ id: 'p1', name: 'Harbour' }])
    if (p === '/companies/co/requests') return json({ id: 'r1', jobCode: 'LH-9' }, 201)
    if (p === '/requests/r1') return json({ id: 'r1', jobCode: 'LH-9', status })
    return json({}, 404)
  }
  await assert.rejects(startRelease('Nope', { plan, file, fetcher }), /not in the launch plan/)
  await assert.rejects(startRelease('Site', { plan, file, fetcher }), /Google Play or the App Store/)
  const made = await startRelease('Lamp', { plan, file, fetcher, now: NOW })
  assert.equal(made.jobCode, 'LH-9')
  assert.equal(asked[0].body.track, 'release-app')
  assert.equal(asked[0].body.projectId, 'p1')
  assert.deepEqual(asked[0].body.inputs, { builder: 'Builder', writer: 'Writer', artist: 'Artist', package: 'com.example.lamp', bundle: 'com.example.lamp' })
  assert.equal(readState(file).releases.Lamp.requestId, 'r1')
  // One release at a time: while it is on its way, another is refused; once it is done, a new one may start.
  await assert.rejects(startRelease('Lamp', { plan, file, fetcher }), /already on its way \(LH-9\)/)
  status = 'done'
  await startRelease('Lamp', { plan, file, fetcher })
  assert.equal(asked.length, 2)
})

/** A repo with a `live` tag and the commits given on top of it: [subject, body, files]. */
function repoWith(commits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worth-'))
  for (const args of [['init', '-q', dir], ['-C', dir, 'config', 'user.email', 'studio@test'], ['-C', dir, 'config', 'user.name', 'Studio']]) execFileSync('git', args)
  let n = 0
  const write = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body || `${file} ${++n}\n`) }
  const commit = (subject, body) => { execFileSync('git', ['-C', dir, 'add', '-A']); const args = ['-C', dir, 'commit', '-qm', subject]; if (body) args.push('-m', body); execFileSync('git', args) }
  write('app.json', '{"version":"1.0.0"}')
  commit('chore: 1.0 live')
  execFileSync('git', ['-C', dir, 'tag', 'live'])
  for (const [subject, body, files] of commits) { for (const f of files) write(f); commit(subject, body) }
  return dir
}

test('a release is worth it for money, a goal, a feature or a live break, and small for everything else', async () => {
  const { sinceRange, worthRange, worthOf, worthText } = await import('../server/lib/release-worth.mjs')
  const kinds = [
    ['feat(payments): paywall with a yearly price', '', ['src/paywall/Paywall.tsx'], 'money'],
    ['feat(store): new screenshots for installs', 'goal: installs', ['store/play/6.png'], 'goal'],
    ['feat: add an evening check-in screen', '', ['src/screens/Evening.tsx'], 'feature'],
    ['fix: stop the crash when a day has no log', '', ['src/dayIndex.ts'], 'broken'],
    ['fix(ios): resolve the App Review rejection of build 34', '', ['ios/Info.plist'], 'broken'],
    ['chore: bump the font package', '', ['package.json'], ''],
    ['docs: explain the check-in flow', '', ['docs/check-in.md'], ''],
    ['perf: cache the day index', '', ['src/dayIndex.ts'], ''],
    ['refactor(store): rebuild the store folder layout', 'copy unchanged', ['store/play/listing.txt'], ''],
    ['fix: correct a typo in the copy', '', ['src/copy.ts'], ''],
    ['feat: add a new app icon', '', ['assets/icon.png'], ''],
    ['Phase 3 of 3: six localized listings', '', ['store/play/de.md'], ''],
  ]
  const dir = repoWith(kinds)
  const commits = sinceRange(dir, 'live')
  assert.equal(commits.length, kinds.length)
  assert.deepEqual(commits.map((c) => c.subject), kinds.map((k) => k[0]))
  assert.ok(commits.every((c) => /^[0-9a-f]{12}$/.test(c.sha)))
  assert.deepEqual(commits.find((c) => c.subject.startsWith('feat(payments)')).files, ['src/paywall/Paywall.tsx'])
  // Each kind on its own: the clause it belongs to, or none at all.
  for (const [subject, , , id] of kinds) {
    const one = worthRange(commits.filter((c) => c.subject === subject))
    assert.equal(one.hits[0]?.id || '', id, subject)
    assert.equal(one.worth, Boolean(id), subject)
  }
  // Together: worth it, with the first reason it read, and the small ones listed.
  const all = worthRange(commits)
  assert.equal(all.worth, true)
  assert.equal(all.reason, 'a new or changed price, paywall, trial or in-app purchase')
  assert.equal(all.hits.length, 5)
  assert.equal(all.small.length, 7)
  assert.match(worthText(all), /^Worth releasing: a new or changed price/)
  const smallOnly = worthRange(all.small.length ? commits.filter((c) => !all.hits.some((h) => h.subject === c.subject)) : [])
  assert.equal(smallOnly.worth, false)
  assert.match(worthText(smallOnly), /^Waiting: 7 small changes \(chore: bump the font package; docs: explain the check-in flow; .*\), ships with the next worthwhile release$/)
  assert.equal(worthText(worthRange([])), 'Nothing has changed since the live version')
  // Art on its own is small; a stated goal can also come from the product's own need.
  assert.equal(worthRange(commits.filter((c) => c.files.some((f) => f.endsWith('.png')))).small.length, 1)
  assert.equal(worthRange(commits.filter((c) => c.files.some((f) => f.startsWith('store/'))), { needs: 'installs' }).worth, true)
  // A product with no `since` has no verdict, and a repository that cannot be read says so.
  assert.equal(worthOf({ name: 'Lamp' }), null)
  assert.match(worthText(worthOf({ since: { folder: path.join(dir, 'nope'), range: 'live' } })), /cannot be read/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a range that is only small opens no release; a worthwhile one does, with its reason on the card', async () => {
  const { startRelease } = await import('../server/lib/launch.mjs')
  const small = [['chore: bump the font package', '', ['package.json']], ['Phase 3 of 3: six localized listings', '', ['store/play/de.md']], ['feat: add a new app icon', '', ['assets/icon.png']]]
  const worth = [['feat: add an evening check-in screen', '', ['src/screens/Evening.tsx']], ['chore: bump the font package', '', ['package.json']]]
  const products = (dir) => ([{ name: 'Lamp', project: 'Harbour', kind: 'app', since: { folder: dir, range: 'live' }, channels: { play: { package: 'com.example.lamp' }, appstore: { bundle: 'com.example.lamp' } } }])
  const asked = []
  let status = 'working'
  const fetcher = async (url, init = {}) => {
    const p = new URL(url).pathname.replace('/api', '')
    if (init.method === 'POST') asked.push({ p, body: JSON.parse(init.body) })
    if (p === '/companies') return json([{ id: 'co', status: 'active' }])
    if (p === '/companies/co/projects') return json([{ id: 'p1', name: 'Harbour' }])
    if (p === '/companies/co/requests') return json({ id: 'r1', jobCode: 'LH-9' }, 201)
    if (p === '/requests/r1') return json({ id: 'r1', jobCode: 'LH-9', status })
    return json({}, 404)
  }
  const run = async (dir, extra = {}) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-rel-')), 's.json')
    const plan = { found: true, release: { track: 'release-app', inputs: { builder: 'Builder' } }, products: products(dir) }
    asked.length = 0
    return startRelease('Lamp', { plan, file, fetcher, now: NOW, ...extra })
  }
  // Small only: no request is made at all, and the refusal says what it counted.
  const smallDir = repoWith(small)
  await assert.rejects(run(smallDir), /Lamp is not worth a release yet: Waiting: 3 small changes \(chore: bump the font package; Phase 3 of 3: six localized listings; feat: add a new app icon\), ships with the next worthwhile release/)
  assert.equal(asked.length, 0)
  // The owner asks for it anyway: it opens, and the reason says who asked.
  const anyway = await run(smallDir, { ask: 1 })
  assert.equal(anyway.jobCode, 'LH-9')
  assert.equal(asked[0].body.inputs.worth, 'the owner asked for it')
  assert.match(asked[0].body.words, /Why it is worth a release: the owner asked for it/)
  // Worth it: the release opens with the rule's reason, its hits and the state that keeps them.
  const worthDir = repoWith(worth)
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-rel-')), 's.json')
  const plan = { found: true, release: { track: 'release-app', inputs: {} }, products: products(worthDir) }
  asked.length = 0
  const made = await startRelease('Lamp', { plan, file, fetcher, now: NOW })
  assert.equal(made.jobCode, 'LH-9')
  assert.equal(asked[0].body.inputs.worth, 'a user-facing feature')
  assert.match(asked[0].body.inputs.worthCommits, /feat: add an evening check-in screen \(feature\)/)
  assert.match(asked[0].body.words, /Why it is worth a release: a user-facing feature/)
  assert.match(readState(file).worth.Lamp.text, /^Worth releasing: a user-facing feature/)
  assert.match(readState(file).releases.Lamp.why, /a user-facing feature/)
  for (const dir of [smallDir, worthDir]) fs.rmSync(dir, { recursive: true, force: true })
})

test('the page keeps each product\'s verdict and the board shows whether it waits or is worth it', async () => {
  const { checkAll, launchPage, worthsOf } = await import('../server/lib/launch.mjs')
  const { launchScreen, productScreen } = await import('../src/ui/studio-launch.js')
  const dir = repoWith([['chore: bump the font package', '', ['package.json']], ['Phase 3 of 3: six localized listings', '', ['store/play/de.md']]])
  const plan = { found: true, release: { track: 'release-app', inputs: {} }, products: [{ name: 'Lamp', kind: 'app', since: { folder: dir, range: 'live' }, channels: { play: { package: 'com.example.lamp' } } }] }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-w-')), 's.json')
  const state = await checkAll({ fetcher: async () => json({}, 404), useGh: false, now: NOW, plan, file, keys: {} })
  assert.equal(state.worth.Lamp.worth, false)
  assert.match(state.worth.Lamp.text, /^Waiting: 2 small changes \(chore: bump the font package; Phase 3 of 3: six localized listings\), ships with the next worthwhile release$/)
  assert.deepEqual(Object.keys(worthsOf(plan)), ['Lamp'])
  const page = launchPage({ plan, state, keys: {}, now: NOW })
  const lamp = { ...page.rows.find((r) => r.name === 'Lamp'), cells: { play: { state: 'Live 1.0', how: 'read', tone: 'ok' } }, next: null, readiness: [], history: [] }
  assert.equal(lamp.worth.worth, false)
  // The board: the waiting line, and the button that is the owner asking for a release anyway.
  const board = launchScreen({ planFound: true, channels: [{ id: 'play', name: 'Google Play' }], rows: [lamp] }, { now: NOW })
  assert.match(board, /Waiting: 2 small changes \(chore: bump the font package; Phase 3 of 3: six localized listings\), ships with the next worthwhile release/)
  assert.match(board, /data-act="launch-release" data-name="Lamp" data-ask="1"[^>]*>Release it anyway</)
  assert.doesNotMatch(board, /Prepare release/)
  // Worth it: the reason, and the plain Prepare release button.
  const yes = { ...lamp, worth: { worth: true, text: 'Worth releasing: a user-facing feature', reason: 'a user-facing feature' } }
  const shown = launchScreen({ planFound: true, channels: [{ id: 'play', name: 'Google Play' }], rows: [yes] }, { now: NOW })
  assert.match(shown, /Worth releasing: a user-facing feature/)
  assert.match(shown, /data-act="launch-release" data-name="Lamp" title="The crew builds it/)
  assert.doesNotMatch(shown, /Release it anyway/)
  // The product's own page says the same thing.
  assert.match(productScreen(page, 'Lamp'), /Waiting: 2 small changes \(chore: bump the font package; Phase 3 of 3: six localized listings\), ships with the next worthwhile release/)
  // A product the plan says nowhere to read from says nothing.
  const none = launchScreen({ planFound: true, channels: [{ id: 'play', name: 'Google Play' }], rows: [{ ...lamp, worth: null }] }, { now: NOW })
  assert.doesNotMatch(none, /Waiting:/)
  fs.rmSync(dir, { recursive: true, force: true })
})
