// Wiring: the real activate(orca) over Orca's mock host. Service behaviour is tested beside each service.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const CAPABILITIES = ['secrets:own', 'storage:own', 'workspace:read', 'workspace:write', 'workspace:create', 'agent:read', 'agent:launch']

test('answers Result envelopes: disconnected state and a typed error', async () => {
  const host = mockHost({ capabilities: CAPABILITIES, results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })

  const state = await worker.request('auth.state')
  assert.deepEqual(state, {
    ok: true,
    value: { connected: false, user: null, teams: [], teamId: null, secretProtection: 'os-keyring' }
  })

  const list = await worker.request('tasks.list', {})
  assert.equal(list.ok, false)
  assert.equal(list.ok === false && list.error.code, 'not_connected')

  const bad = await worker.request('auth.connect', { token: '' })
  assert.equal(bad.ok === false && bad.error.code, 'invalid_input')

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('Browse and comment requests validate their input before needing a connection', async () => {
  const host = mockHost({ capabilities: CAPABILITIES, results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })
  const code = (r: unknown) => (r as { ok: boolean; error?: { code: string } }).error?.code

  assert.equal(code(await worker.request('browse.tasks', { listId: 'L1', page: -1, includeClosed: false })), 'invalid_input')
  assert.equal(code(await worker.request('browse.tasks', { listId: '', page: 0, includeClosed: false })), 'invalid_input')
  assert.equal(code(await worker.request('browse.children', { spaceId: '' })), 'invalid_input')
  assert.equal(
    code(await worker.request('tasks.comments', { taskId: 't', before: { start: 'x', startId: 'c' } as never })),
    'invalid_input'
  )
  assert.equal(code(await worker.request('browse.spaces', {})), 'not_connected')
  assert.equal(code(await worker.request('tasks.comments', { taskId: 't' })), 'not_connected')
  await worker.deactivate()
})

test('clipboard.copyTaskUrl copies only ClickUp task links', async () => {
  const host = mockHost({ capabilities: CAPABILITIES })
  const worker = await mountWorker(main, { host })
  for (const url of ['', 'https://evil.test/x', 'http://app.clickup.com/t/1', 'https://app.clickup.com/t/1 rm -rf']) {
    const refused = await worker.request('clipboard.copyTaskUrl', { url })
    assert.equal(refused.ok === false && refused.error.code, 'invalid_input')
  }
  await worker.deactivate()
})

test('cache.clear answers ok without a connection', async () => {
  const host = mockHost({ capabilities: CAPABILITIES, results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })
  const cleared = await worker.request('cache.clear')
  assert.deepEqual(cleared, { ok: true, value: { ok: true } })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('new task, timer and Orca requests validate input before side effects', async () => {
  const host = mockHost({ capabilities: CAPABILITIES, results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })
  const code = (r: unknown) => (r as { ok: boolean; error?: { code: string } }).error?.code

  assert.equal(code(await worker.request('tasks.create', { listId: 'L1', task: { name: 'x', extra: true } as never })), 'invalid_input')
  assert.equal(code(await worker.request('tasks.create', { listId: 'L1', task: { name: 'x' } })), 'not_connected')
  assert.equal(code(await worker.request('time.start', { taskId: '' })), 'invalid_input')
  assert.equal(code(await worker.request('time.current')), 'not_connected')
  assert.equal(code(await worker.request('time.stop')), 'not_connected')
  assert.equal(code(await worker.request('orca.links', { taskIds: [''] })), 'invalid_input')
  assert.equal(code(await worker.request('orca.start', { taskId: '' })), 'invalid_input')
  assert.equal(code(await worker.request('orca.open', { workspaceId: '' })), 'invalid_input')
  assert.equal(code(await worker.request('orca.unlink', { workspaceId: '' })), 'invalid_input')
  assert.equal(
    code(await worker.request('orca.saveSettings', { projectId: 'p', projectHostId: null, agent: 'devin\nevil' })),
    'invalid_input'
  )
  await worker.deactivate()
})

test('Orca settings/links/open use the host APIs with manifest capabilities', async () => {
  const link = {
    taskId: 't1',
    workspaceId: 'w1',
    projectId: 'p1',
    projectHostId: 'local',
    projectName: 'Acme app',
    workspaceName: 'ENG-1 Task',
    branch: 'eng-1-task',
    path: '/acme/w1',
    hostId: 'local',
    agent: 'devin',
    terminalId: 'term1',
    createdAt: 100
  }
  const host = mockHost({
    capabilities: CAPABILITIES,
    results: {
      'project.list': {
        projects: [
          { id: 'p1', hostId: 'local', name: 'Acme app', path: '/acme', kind: 'git' },
          { id: 'p2', hostId: 'local', name: 'Folder notes', path: '/notes', kind: 'folder' },
          { id: 'p3', hostId: 'local', name: 'Hidden', path: '/hidden', kind: 'git', hidden: true }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          { id: 'w1', kind: 'worktree', name: 'ENG-1 Task', projectId: 'p1', path: '/acme/w1', branch: 'eng-1-task', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 200 } }
        ],
        truncated: false
      },
      'agents.list': { agents: [{ terminalId: 'term1', title: 'Devin', agent: 'devin', state: 'working', stateStartedAt: 150 }] },
      'workspace.open': { opened: true }
    },
    storage: { 'orca.links': { t1: [link] } }
  })
  const worker = await mountWorker(main, { host })

  const settings = await worker.request('orca.settings')
  assert.equal(settings.ok, true)
  if (settings.ok) {
    assert.deepEqual(settings.value.projects.map((p) => p.id), ['p1'])
    assert.equal(settings.value.projectId, 'p1')
  }

  const listMode = await worker.request('orca.links', { taskIds: ['t1'] })
  assert.equal(listMode.ok, true)
  if (listMode.ok) {
    assert.equal(listMode.value.t1?.[0]?.workspaceState, 'working')
    assert.deepEqual(listMode.value.t1?.[0]?.agents, [])
  }
  assert.equal(host.calls.filter((c) => c.method === 'agents.list').length, 0)

  const links = await worker.request('orca.links', { taskIds: ['t1'], includeAgents: true })
  assert.equal(links.ok, true)
  if (links.ok) {
    const enriched = links.value.t1?.[0]
    assert.equal(enriched?.exists, true)
    assert.equal(enriched?.workspaceState, 'working')
    assert.equal(enriched?.agents[0]?.state, 'working')
  }

  const opened = await worker.request('orca.open', { workspaceId: 'w1' })
  assert.deepEqual(opened, { ok: true, value: { ok: true } })
  assert.equal(host.calls.filter((c) => c.method === 'workspace.open').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
