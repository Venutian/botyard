/**
 * Saving a project's goal (work.mjs saveGoal) through a fake engine: a field the form does not send is kept (the phone's
 * form has no ship date: a save there once blanked SHIP BY), and a change of care alone touches only the CARE mark.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { saveGoal } from '../server/lib/work.mjs'

const PID = '11111111-2222-4333-8444-555555555555'

function engine(description) {
  const seen = { patches: [], said: [] }
  const project = { id: PID, companyId: 'co', name: 'Site', description, status: 'in_progress' }
  const fetcher = async (url, { method = 'GET', body } = {}) => {
    const path = url.replace(/^.*?\/api/, '')
    const json = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
    const sent = body ? JSON.parse(body) : null
    if (path === '/companies') return json([{ id: 'co', status: 'active' }])
    if (path === `/projects/${PID}` && method === 'GET') return json(project)
    if (path === `/projects/${PID}` && method === 'PATCH') { seen.patches.push(sent.description); project.description = sent.description; return json(project) }
    if (path === '/companies/co/agents') return json([{ id: 'lead', name: 'Lead', role: 'ceo', status: 'idle' }])
    if (path === '/companies/co/chats/lead') return json({ id: 'chat' })
    if (path === '/issues/chat/comments') { seen.said.push(sent.body); return json({}) }
    return { ok: false, status: 404, text: async () => '{"error":"no"}' }
  }
  return { seen, options: { fetcher, retired: [] } }
}

test('a goal saved from a form with no ship date keeps the SHIP BY it had', async () => {
  // Arrange
  const { seen, options } = engine('Site. GOAL (Lead, 1 Dec 2026): fast. DONE WHEN: Lighthouse 90. SHIP BY: 2026-12-27')
  // Act: the phone's form sends these five and no shipBy
  const done = await saveGoal(PID, { about: 'Site.', goal: 'fast.', doneWhen: 'Lighthouse 95.', first: '', parked: '', tell: false }, { ...options, tell: false })
  // Assert
  assert.equal(done.changed, true)
  assert.match(seen.patches[0], /SHIP BY: 2026-12-27/)
  assert.equal(done.goal.shipBy, '2026-12-27')
  assert.match(seen.patches[0], /^Site\. GOAL \(Lead, 1 Dec 2026\): fast\./, 'the goal was not changed, so who set it stays')
})

test('setting only the care changes only its mark, and the lead is told what it means', async () => {
  // Arrange
  const was = 'Site. GOAL: fast. DONE WHEN: Lighthouse 90\nMONEY: none\nOPEN NOW: nothing'
  const { seen, options } = engine(was)
  // Act
  const done = await saveGoal(PID, { care: 'watch' }, { ...options, tell: true })
  // Assert
  assert.equal(seen.patches[0], `${was}\nCARE: watch`)
  assert.deepEqual([done.goal.careOf.level, done.goal.careOf.set, done.goal.careOf.every], ['watch', true, 7])
  assert.match(seen.said[0], /^Site is now at care level watch\. It is done: plan nothing for it/)
  assert.match(seen.said[0], /<!-- ngen-script: studio goal form -->/) // release-check: allow
  // The same level again changes nothing.
  const again = await saveGoal(PID, { care: 'watch' }, { ...options, tell: true })
  assert.equal(again.changed, false)
  assert.equal(seen.patches.length, 1)
})
