// Settings tab tests: the real panel over a mock host that answers Result envelopes.
import { assert, describe, mockHost, mount, test } from 'orca/testing'
import * as panel from '../../panel'
import { checkTasks } from '../check-fixtures'
import type { AuthState } from '../../shared/model'

const connected: AuthState = {
  connected: true,
  user: { id: 'u1', name: 'Linh' },
  teams: [{ id: 't1', name: 'Acme' }],
  teamId: 't1',
  secretProtection: 'os-keyring'
}
const orcaSettings = {
  projects: [
    { id: 'p1', hostId: 'local', name: 'Acme app', path: '/acme', kind: 'git' },
    { id: 'p2', hostId: 'ssh:devbox', name: 'Api service', path: '/api', kind: 'git' }
  ],
  projectId: 'p1',
  projectHostId: 'local',
  agent: 'devin',
  projectByList: {},
  truncated: false
}

const ok = <T,>(value: T) => ({ ok: true, value })

function requests(extra: Record<string, unknown> = {}) {
  return {
    'auth.state': ok(connected),
    'tasks.list': ok({ tasks: checkTasks, fetchedAt: Date.now(), stale: false }),
    'orca.settings': ok(orcaSettings),
    ...extra
  } as never
}

const callsOf = (host: { calls: readonly { method: string; params: unknown }[] }, name: string) =>
  host.calls.filter((c) => c.method === 'plugin.request' && JSON.stringify(c.params).includes(`"${name}"`))

async function openSettings(host: ReturnType<typeof mockHost>) {
  const view = await mount(panel, { host })
  await view.select({ label: 'Task source' } as never, 'settings')
  return view
}

describe('settings tab', () => {
  test('renders account, data and about', async () => {
    const host = mockHost({ requests: requests() })
    const view = await openSettings(host)
    const text = JSON.stringify(view.tree())
    for (const t of ['Account', 'Orca workspace', 'Default project for task workspaces', 'Data', 'About', 'Signed in as', 'Linh', 'Clear cached tasks', 'How to get a ClickUp API token']) {
      assert.ok(text.includes(t), `missing ${t}`)
    }
    for (const t of ['Start defaults', 'Default agent', 'Notifications']) assert.ok(!text.includes(t), `unexpected ${t}`)
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('Disconnect calls auth.disconnect', async () => {
    const host = mockHost({ requests: requests({ 'auth.disconnect': ok({ ...connected, connected: false, user: null, teams: [], teamId: null }) }) })
    const view = await openSettings(host)
    await view.press({ text: 'Disconnect' } as never)
    assert.equal(callsOf(host, 'auth.disconnect').length, 1)
  })

  test('Clear cached tasks calls cache.clear then tasks.list', async () => {
    const host = mockHost({ requests: requests({ 'cache.clear': ok({ ok: true }) }) })
    const view = await openSettings(host)
    const before = callsOf(host, 'tasks.list').length
    await view.press({ text: 'Clear cached tasks' } as never)
    assert.equal(callsOf(host, 'cache.clear').length, 1)
    assert.ok(callsOf(host, 'tasks.list').length > before)
    assert.ok(JSON.stringify(view.tree()).includes('Cache cleared'))
  })


  test('choosing a Git project saves the project + host pair immediately', async () => {
    let saved: unknown = null
    const unconfigured = { ...orcaSettings, projectId: null, projectHostId: null, agent: '' }
    const host = mockHost({
      requests: requests({
        'orca.settings': ok(unconfigured),
        'orca.saveSettings': (input: unknown) => {
          saved = input
          const typed = input as { projectId: string; projectHostId: string; agent: string }
          return ok({ ...unconfigured, projectId: typed.projectId, projectHostId: typed.projectHostId, agent: typed.agent })
        }
      })
    })
    const view = await openSettings(host)
    const key = JSON.stringify(['p2', 'ssh:devbox'])
    await view.select({ label: 'Default project for task workspaces' } as never, key)
    assert.ok(JSON.stringify(saved).includes('"projectId":"p2"'), JSON.stringify(saved))
    assert.ok(JSON.stringify(saved).includes('"projectHostId":"ssh:devbox"'), JSON.stringify(saved))
    assert.ok(JSON.stringify(view.tree()).includes('Orca task settings saved'))
    assert.deepEqual([...view.errors], [])
  })

  test('choosing a project neither publishes nor erases an unfinished agent edit', async () => {
    let saved: unknown = null
    const host = mockHost({
      requests: requests({
        'orca.saveSettings': (input: unknown) => {
          saved = input
          const typed = input as { projectId: string; projectHostId: string; agent: string }
          return ok({ ...orcaSettings, projectId: typed.projectId, projectHostId: typed.projectHostId, agent: typed.agent })
        }
      })
    })
    const view = await openSettings(host)
    await view.type({ label: 'Coding agent command (optional)' } as never, 'claude', { replace: true })
    await view.select({ label: 'Default project for task workspaces' } as never, JSON.stringify(['p2', 'ssh:devbox']))
    assert.ok(JSON.stringify(saved).includes('"agent":"devin"'), JSON.stringify(saved))
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('"value":"claude"'), text)
  })

  test('the agent command edits locally and saves only from Save agent', async () => {
    const host = mockHost({
      requests: requests({
        'orca.saveSettings': (input: { projectId: string; projectHostId: string; agent: string }) => ok({ ...orcaSettings, agent: input.agent })
      })
    })
    const view = await openSettings(host)
    await view.type({ label: 'Coding agent command (optional)' } as never, 'claude', { replace: true })
    assert.equal(callsOf(host, 'orca.saveSettings').length, 0)
    await view.press({ text: 'Save agent' } as never)
    const sent = JSON.stringify(callsOf(host, 'orca.saveSettings')[0])
    assert.ok(sent.includes('"agent":"claude"'), sent)
    assert.ok(sent.includes('"projectId":"p1"'), sent)
    assert.deepEqual([...view.errors], [])
  })
})
