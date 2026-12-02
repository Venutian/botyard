/** Where a tap on the home-screen widget or on an ntfy push lands (src/openLink.ts). */
import assert from 'node:assert/strict'
import { openPlace } from '../src/openLink.ts'

assert.deepEqual(openPlace('botyard://open/tray'), { tab: 'home', route: { name: 'tray' } })
assert.deepEqual(openPlace('botyard://open/jobs'), { tab: 'home', route: { name: 'jobs', pile: 'inhand' } })
assert.deepEqual(openPlace('botyard://open/spend'), { tab: 'home', route: { name: 'models' } })
assert.deepEqual(openPlace('botyard://open/pace'), { tab: 'home' })
assert.deepEqual(openPlace('botyard://open/home/'), { tab: 'home' })
for (const no of [null, '', 'botyard://connect?host=x', 'botyard://open/nowhere', 'https://open/tray', 'botyard://open/tray/../x']) assert.equal(openPlace(no), null, String(no))

console.log('open link tests pass')
