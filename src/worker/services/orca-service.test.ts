import { assert, describe, test } from 'orca/testing'
import { PluginError } from '../../shared/errors'
import type { OrcaAgentStatus, OrcaProjectRef, OrcaWorkspaceRow } from '../../shared/model'
import { agentPromptFor } from '../../shared/orca-prompt'
import type { OrcaHost } from '../ports'
import { CacheStore } from '../stores/cache-store'
import { LinkStore } from '../stores/link-store'
import { PrefsStore } from '../stores/prefs-store'
import { FakeTracker, manualClock, MemorySecrets, recordingPoster } from '../testing/fakes'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { AuthService } from './auth-service'
import { OrcaService } from './orca-service'
import { TaskService } from './task-service'

const gitProject: OrcaProjectRef = { id: 'p1', hostId: 'local', name: 'Orca Plugins', path: '/repo', kind: 'git' }

class FakeOrcaHost implements OrcaHost {
  calls: { method: string; args: unknown[] }[] = []
  projects: OrcaProjectRef[] = [gitProject]
  truncated = false
  workspaces: OrcaWorkspaceRow[] = []
  workspacesTruncated = false
  agents: Record<string, OrcaAgentStatus[]> = {}
  nextWorkspace = 1
  createIdPrefix = 'w'
  rowIdPrefix = 'w'
  appendCreatedIdToCreateError = true
  fail: Partial<Record<'createWorkspace' | 'openWorkspace' | 'listProjects' | 'listWorkspaces' | 'listAgents', Error>> = {}

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args })
    const error = this.fail[method as keyof FakeOrcaHost['fail']]
    if (error) throw error
  }

  async listProjects() {
    this.record('listProjects', [])
    return { projects: this.projects, truncated: this.truncated }
  }
  async listWorkspaces() {
    this.record('listWorkspaces', [])
    return { workspaces: this.workspaces, truncated: this.workspacesTruncated, statusTruncated: false }
  }
  async createWorkspace(input: { projectId: string; hostId: string | null; name: string; agent?: string | null; prompt?: string | null }) {
    this.calls.push({ method: 'createWorkspace', args: [input] })
    const n = this.nextWorkspace++
    const workspaceId = `${this.createIdPrefix}${n}`
    const rowId = `${this.rowIdPrefix}${n}`
    this.workspaces.unshift({
      id: rowId,
      kind: 'worktree',
      name: input.name,
      projectId: input.projectId,
      path: `/repo/${workspaceId}`,
      branch: input.name.toLowerCase().replace(/\s+/g, '-'),
      hostId: input.hostId,
      status: { state: 'active', unread: false, terminalCount: 1, lastActivityAt: 2000 }
    })
    const error = this.fail.createWorkspace
    if (error) {
      throw input.agent && this.appendCreatedIdToCreateError ? new Error(`${error.message}; the workspace was created: ${rowId}`) : error
    }
    return { workspaceId, terminalId: input.agent ? 'term1' : null }
  }
  async openWorkspace(workspaceId: string) { this.record('openWorkspace', [workspaceId]) }
  async listAgents(workspaceId: string) {
    this.record('listAgents', [workspaceId])
    return this.agents[workspaceId] ?? []
  }
}

function world() {
  const kv = new MemoryKeyValueStore()
  const secrets = new MemorySecrets()
  const prefs = new PrefsStore(kv)
  const cache = new CacheStore(kv)
  const tracker = new FakeTracker()
  const { post, posts } = recordingPoster()
  const clock = manualClock()
  const auth = new AuthService({ secrets, kv, prefs, cache, post, trackerFor: () => tracker })
  const tasks = new TaskService({ auth, cache, post, clock: clock.now })
  const links = new LinkStore(kv)
  const host = new FakeOrcaHost()
  const orca = new OrcaService({ host, prefs, links, tasks, post, clock: clock.now, redactSecrets: (text) => auth.redactToken(text), nonce: () => 'test-nonce' })
  return { kv, prefs, tracker, posts, clock, auth, tasks, links, host, orca }
}

async function rejects(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (e: unknown) => e instanceof PluginError && e.code === code)
}

describe('OrcaService settings', () => {
  test('lists only visible Git projects and auto-selects the single one', async () => {
    const w = world()
    w.host.projects = [
      gitProject,
      { id: 'p2', hostId: 'local', name: 'Notes', path: '/notes', kind: 'folder' },
      { id: 'p3', hostId: 'local', name: 'Old', path: '/old', kind: 'git', hidden: true }
    ]
    const settings = await w.orca.settings()
    assert.deepEqual(settings.projects.map((p) => p.id), ['p1'])
    assert.equal(settings.projectId, 'p1')
    assert.equal(settings.agent, '')
  })

  test('saveSettings validates the project and stores the agent', async () => {
    const w = world()
    const settings = await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: ' devin ' })
    assert.equal(settings.projectId, 'p1')
    assert.equal(settings.agent, 'devin')
    assert.equal((await w.prefs.orcaSettings()).agent, 'devin')
    assert.equal((await w.prefs.orcaSettings()).projectId, null, 'the single visible project stays an unpersisted convenience default')
    await rejects(w.orca.saveSettings({ projectId: 'missing', projectHostId: 'local', agent: '' }), 'invalid_input')
  })
})

describe('OrcaService start/open/links', () => {
  test('start creates the workspace with its agent and task context in one sequenced operation', async () => {
    const w = world()
    await w.auth.connect('pk_secret')
    w.tracker.detail = { ...w.tracker.detail, customId: 'ENG-142', description: 'Never paste pk_secret into a ticket.' }
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    const result = await w.orca.start('86c1x2a')
    assert.equal(result.agentStarted, true)
    assert.equal(result.link.workspaceId, 'w1')
    assert.equal(result.link.terminalId, 'term1')
    const create = w.host.calls.find((c) => c.method === 'createWorkspace')?.args[0] as Record<string, unknown>
    assert.equal(create.projectId, 'p1')
    assert.equal(create.hostId, 'local')
    assert.equal(create.name, 'ENG-142 Migrate billing webhooks to v2')
    assert.equal(create.agent, 'devin')
    const prompt = String(create.prompt)
    assert.ok(prompt.includes('Migrate billing webhooks to v2'))
    assert.ok(prompt.includes('https://app.clickup.com/t/86c1x2a'))
    assert.ok(!prompt.includes('pk_secret'))
    assert.ok(prompt.includes('[redacted ClickUp token]'))
    assert.equal((await w.links.forTask('86c1x2a'))[0]?.terminalId, 'term1')
    assert.equal(w.posts.at(-1)?.event, 'orca.changed')
  })

  test('token-shaped text is redacted even when it is not the current credential', async () => {
    const w = world()
    await w.auth.connect('pk_currenttoken')
    const redacted = await w.auth.redactToken('old token pk_oldtoken123 and ordinary pk text')
    assert.ok(!redacted.includes('pk_oldtoken123'))
    assert.ok(redacted.includes('ordinary pk text'))
  })

  test('the exact ClickUp token is redacted even when task text puts it in the workspace name', async () => {
    const w = world()
    await w.auth.connect('pk_secret')
    w.tracker.detail = { ...w.tracker.detail, name: 'Rotate pk_secret carefully' }
    await w.prefs.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    const result = await w.orca.start('86c1x2a')
    const create = w.host.calls.find((c) => c.method === 'createWorkspace')?.args[0] as Record<string, unknown>
    assert.equal(String(create.name).includes('pk_secret'), false)
    assert.ok(String(create.name).includes('[redacted ClickUp token]'))
    assert.equal(result.link.workspaceName.includes('pk_secret'), false)
  })

  test('redaction happens before prompt truncation so a token fragment cannot leak', async () => {
    const w = world()
    const token = 'pk_1234567890abcdef'
    await w.auth.connect(token)
    let padding = -1
    for (let pad = 1800; pad < 4300; pad++) {
      const detail = { ...w.tracker.detail, description: `${'x'.repeat(pad)}${token}${' trailing'.repeat(10)}` }
      const unredacted = agentPromptFor(detail, 'test-nonce')
      const fragment = unredacted.match(/pk_[A-Za-z0-9_-]*/)?.[0]
      if (fragment && fragment !== token && fragment.length < 9) {
        padding = pad
        break
      }
    }
    assert.ok(padding >= 0, 'the fixture should put the token across the unredacted truncation boundary')

    w.tracker.detail = { ...w.tracker.detail, description: `${'x'.repeat(padding)}${token}${' trailing'.repeat(10)}` }
    await w.prefs.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    await w.orca.start('86c1x2a')
    const create = w.host.calls.find((c) => c.method === 'createWorkspace')?.args[0] as Record<string, unknown>
    const prompt = String(create.prompt)
    assert.equal(prompt.includes('pk_'), false)
    assert.ok(prompt.length <= 4096)
  })

  test('an explicit project is remembered for the task List and reused by later starts', async () => {
    const w = world()
    const second = { ...gitProject, id: 'p2', name: 'Billing API' }
    w.host.projects = [gitProject, second]
    await w.auth.connect('pk')
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })

    await w.orca.start('86c1x2a', { projectId: 'p2', projectHostId: 'local' })
    let creates = w.host.calls.filter((c) => c.method === 'createWorkspace').map((c) => c.args[0] as Record<string, unknown>)
    assert.equal(creates[0]?.projectId, 'p2')
    assert.deepEqual((await w.prefs.orcaSettings()).projectsByList.L1, { projectId: 'p2', projectHostId: 'local' })
    assert.deepEqual((await w.orca.settings()).projectByList.L1, { projectId: 'p2', projectHostId: 'local' })

    await w.orca.start('86c1x2a')
    creates = w.host.calls.filter((c) => c.method === 'createWorkspace').map((c) => c.args[0] as Record<string, unknown>)
    assert.equal(creates[1]?.projectId, 'p2')

    await w.orca.start('86c1x2a', { projectId: 'p1', projectHostId: 'local' })
    assert.equal((await w.prefs.orcaSettings()).projectsByList.L1, undefined)
  })

  test('an unknown explicit project fails before any workspace is created', async () => {
    const w = world()
    await w.auth.connect('pk')
    await rejects(w.orca.start('86c1x2a', { projectId: 'missing', projectHostId: 'local' }), 'invalid_input')
    assert.equal(w.host.calls.some((c) => c.method === 'createWorkspace'), false)
  })

  test('two simultaneous starts of one task share one workspace creation', async () => {
    const w = world()
    await w.auth.connect('pk')
    const [first, second] = await Promise.all([w.orca.start('86c1x2a'), w.orca.start('86c1x2a')])
    assert.equal(first.link.workspaceId, second.link.workspaceId)
    assert.equal(w.host.calls.filter((c) => c.method === 'createWorkspace').length, 1)
    assert.equal((await w.links.forTask('86c1x2a')).length, 1)
  })

  test('simultaneous starts with different explicit projects conflict instead of creating two workspaces', async () => {
    const w = world()
    w.host.projects = [gitProject, { ...gitProject, id: 'p2', name: 'Billing API' }]
    await w.auth.connect('pk')
    const [first, second] = await Promise.allSettled([
      w.orca.start('86c1x2a', { projectId: 'p1', projectHostId: 'local' }),
      w.orca.start('86c1x2a', { projectId: 'p2', projectHostId: 'local' })
    ])
    assert.equal(first.status, 'fulfilled')
    assert.equal(second.status, 'rejected')
    if (second.status === 'rejected') assert.equal((second.reason as PluginError).code, 'conflict')
    assert.equal(w.host.calls.filter((c) => c.method === 'createWorkspace').length, 1)
  })

  test('agent launch failure is a warning, never a lost workspace link', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'missing-agent' })
    w.host.fail.createWorkspace = new Error('agent CLI not found')
    const result = await w.orca.start('86c1x2a')
    assert.equal(result.agentStarted, false)
    assert.equal(result.agentWarning, 'agent CLI not found')
    assert.equal((await w.links.forTask('86c1x2a')).length, 1)
  })

  test('agent failure recovery also uses the before/after workspace diff when no id is named', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'missing-agent' })
    w.host.appendCreatedIdToCreateError = false
    w.host.fail.createWorkspace = new Error('agent CLI not found')
    const result = await w.orca.start('86c1x2a')
    assert.equal(result.agentStarted, false)
    assert.equal(result.agentWarning, 'agent CLI not found')
    assert.equal(result.link.workspaceId, 'w1')
    assert.equal(result.link.path, '/repo/w1')
  })

  test('a truncated workspace list is never trusted for launch-failure recovery by diff', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'missing-agent' })
    w.host.appendCreatedIdToCreateError = false
    w.host.workspacesTruncated = true
    w.host.fail.createWorkspace = new Error('agent CLI not found')
    await assert.rejects(w.orca.start('86c1x2a'), (e: unknown) => e instanceof Error && e.message === 'agent CLI not found')
    assert.equal((await w.links.forTask('86c1x2a')).length, 0)
  })

  test('a setup decision refusal is explained without linking a partial workspace', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.orca.saveSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    w.host.appendCreatedIdToCreateError = false
    w.host.fail.createWorkspace = new Error("this project's setup script needs a decision; pass setup: 'skip' or create it in Orca")
    await rejects(w.orca.start('86c1x2a'), 'invalid_input')
    assert.equal((await w.links.forTask('86c1x2a')).length, 0)
  })

  test('start without a usable project is invalid_input before any workspace is created', async () => {
    const w = world()
    await w.auth.connect('pk')
    w.host.projects = [gitProject, { ...gitProject, id: 'p2', name: 'Second' }]
    await rejects(w.orca.start('86c1x2a'), 'invalid_input')
    assert.equal(w.host.calls.some((c) => c.method === 'createWorkspace'), false)
  })

  test('distinct runtime and workspace-list ids are reconciled before launch and enrichment', async () => {
    const w = world()
    await w.auth.connect('pk')
    w.host.createIdPrefix = 'runtime-w'
    w.host.rowIdPrefix = 'list-w'
    await w.prefs.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    const result = await w.orca.start('86c1x2a')
    assert.equal(result.link.workspaceId, 'runtime-w1')
    assert.equal(result.link.workspaceListId, 'list-w1')
    assert.equal(result.link.branch, '86c1x2a-migrate-billing-webhooks-to-v2')
    const create = w.host.calls.find((c) => c.method === 'createWorkspace')?.args[0] as Record<string, unknown>
    assert.equal(create.agent, 'devin')
    await w.orca.open('runtime-w1')
    assert.equal(w.host.calls.find((c) => c.method === 'openWorkspace')?.args[0], 'list-w1')
    const enriched = await w.orca.links(['86c1x2a'])
    assert.equal(enriched['86c1x2a']![0]?.exists, true)
    await w.orca.noteOrcaEvent(['list-w1'])
    assert.equal(w.posts.filter((p) => p.event === 'orca.changed').length >= 2, true)
  })

  test('enrichment persists a reconciled workspace-list id when creation-time listing lagged', async () => {
    const w = world()
    await w.auth.connect('pk')
    w.host.createIdPrefix = 'runtime-w'
    w.host.rowIdPrefix = 'list-w'
    const result = await w.orca.start('86c1x2a')
    const stored = (await w.links.forTask('86c1x2a'))[0]!
    const lagged = { ...stored, branch: null, path: null }
    delete lagged.workspaceListId
    await w.kv.set('orca.links', { '86c1x2a': [JSON.parse(JSON.stringify(lagged))] })
    assert.equal(result.link.workspaceListId, 'list-w1')

    const enriched = await w.orca.links(['86c1x2a'], true)
    assert.equal(enriched['86c1x2a']![0]?.exists, true)
    assert.equal(w.host.calls.find((c) => c.method === 'listAgents')?.args[0], 'list-w1')
    const persisted = (await w.links.forTask('86c1x2a'))[0]!
    assert.equal(persisted.workspaceListId, 'list-w1')
    assert.equal(persisted.branch, '86c1x2a-migrate-billing-webhooks-to-v2')
  })

  test('agent failure recovery never diffs without a successful before snapshot', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.prefs.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    const existingName = '86c1x2a Migrate billing webhooks to v2'
    w.host.workspaces = [
      { id: 'preexisting-w', kind: 'worktree', name: existingName, projectId: 'p1', path: '/repo/preexisting-w', branch: 'old', hostId: 'local', status: null }
    ]
    const originalList = w.host.listWorkspaces.bind(w.host)
    let listCalls = 0
    w.host.listWorkspaces = async () => {
      listCalls++
      if (listCalls === 1) throw new Error('workspace list unavailable')
      return originalList()
    }
    w.host.createWorkspace = async (input) => {
      w.host.calls.push({ method: 'createWorkspace', args: [input] })
      throw new Error('agent binary missing')
    }

    await assert.rejects(w.orca.start('86c1x2a'), (e: unknown) => e instanceof Error && e.message === 'agent binary missing')
    assert.deepEqual(await w.links.forTask('86c1x2a'), [])
  })

  test('creation reconciliation never reuses a panel workspace list already in flight', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.links.add({
      taskId: '86c1x2a',
      workspaceId: 'old-w',
      projectId: 'p1',
      projectHostId: 'local',
      projectName: 'Orca Plugins',
      workspaceName: 'old workspace',
      branch: null,
      path: null,
      hostId: 'local',
      agent: null,
      terminalId: null,
      createdAt: 1
    })
    await w.prefs.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' })
    const original = w.host.listWorkspaces.bind(w.host)
    let listCalls = 0
    w.host.listWorkspaces = async () => {
      listCalls++
      if (listCalls === 1) await new Promise((resolve) => setTimeout(resolve, 25))
      return original()
    }
    const enrichment = w.orca.links(['86c1x2a'])
    await Promise.all([enrichment, w.orca.start('86c1x2a')])
    assert.equal(listCalls, 3)
  })

  test('name fallback never matches a hostless local row to a remote project link', async () => {
    const w = world()
    await w.links.add({
      taskId: '86c1x2a',
      workspaceId: 'remote-w',
      projectId: 'p1',
      projectHostId: 'ssh:builder',
      projectName: 'Orca Plugins',
      workspaceName: 'ENG-142 Migrate billing webhooks to v2',
      branch: null,
      path: null,
      hostId: 'ssh:builder',
      agent: null,
      terminalId: null,
      createdAt: 1
    })
    w.host.workspaces = [
      { id: 'local-w', kind: 'worktree', name: 'ENG-142 Migrate billing webhooks to v2', projectId: 'p1', path: '/repo/local-w', branch: 'local', hostId: null, status: null }
    ]
    const enriched = await w.orca.links(['86c1x2a'])
    assert.equal(enriched['86c1x2a']![0]?.exists, false)
    assert.equal(enriched['86c1x2a']![0]?.workspaceListId ?? null, null)
  })

  test('a removed workspace never steals its same-named replacement during enrichment', async () => {
    const w = world()
    await w.auth.connect('pk')
    const first = await w.orca.start('86c1x2a')
    w.host.workspaces = []
    const second = await w.orca.start('86c1x2a')

    const enriched = await w.orca.links(['86c1x2a'])
    const states = enriched['86c1x2a']!
    const old = states.find((l) => l.workspaceId === first.link.workspaceId)!
    const replacement = states.find((l) => l.workspaceId === second.link.workspaceId)!
    assert.equal(replacement.exists, true)
    assert.equal(old.exists, false)
    assert.equal(old.workspaceListId ?? null, null)
    assert.equal(old.workspaceState, null)
  })

  test('a truncated workspace list makes missing-link state unknown rather than falsely removed', async () => {
    const w = world()
    await w.auth.connect('pk')
    const result = await w.orca.start('86c1x2a')
    w.host.workspaces = []
    w.host.workspacesTruncated = true
    const enriched = await w.orca.links(['86c1x2a'])
    assert.equal(enriched['86c1x2a']![0]?.workspaceId, result.link.workspaceId)
    assert.equal(enriched['86c1x2a']![0]?.exists, null)
  })

  test('links enrich live workspace and agent state; removed workspaces stay visible', async () => {
    const w = world()
    await w.auth.connect('pk')
    const result = await w.orca.start('86c1x2a')
    w.host.agents[result.link.workspaceId] = [
      { terminalId: 'term1', title: 'Devin', agent: 'devin', state: 'working', stateStartedAt: 1500 }
    ]
    const agentCallsBefore = w.host.calls.filter((c) => c.method === 'listAgents').length
    const listMode = await w.orca.links(['86c1x2a'])
    assert.equal(listMode['86c1x2a']![0]?.workspaceState, 'active')
    assert.deepEqual(listMode['86c1x2a']![0]?.agents, [])
    assert.equal(w.host.calls.filter((c) => c.method === 'listAgents').length, agentCallsBefore)
    const enriched = await w.orca.links(['86c1x2a'], true)
    const link = enriched['86c1x2a']![0]!
    assert.equal(link.exists, true)
    assert.equal(link.workspaceState, 'active')
    assert.equal(link.agents[0]?.state, 'working')
    w.host.workspaces = []
    const missing = await w.orca.links(['86c1x2a'])
    assert.equal(missing['86c1x2a']![0]?.exists, false)
  })

  test('open is limited to linked workspaces', async () => {
    const w = world()
    await w.auth.connect('pk')
    const result = await w.orca.start('86c1x2a')
    assert.deepEqual(await w.orca.open(result.link.workspaceId), { ok: true })
    assert.deepEqual(w.host.calls.find((c) => c.method === 'openWorkspace')?.args, [result.link.workspaceId])
    await rejects(w.orca.open('not-linked'), 'invalid_input')
  })

  test('unlink removes only plugin bookkeeping and notifies the affected task', async () => {
    const w = world()
    await w.auth.connect('pk')
    const result = await w.orca.start('86c1x2a')
    const openCalls = w.host.calls.filter((c) => c.method === 'openWorkspace').length
    const before = w.posts.filter((p) => p.event === 'orca.changed').length
    assert.deepEqual(await w.orca.unlink(result.link.workspaceId), { ok: true })
    assert.deepEqual(await w.links.forTask('86c1x2a'), [])
    assert.equal(w.posts.filter((p) => p.event === 'orca.changed').length, before + 1)
    assert.equal(w.host.calls.filter((c) => c.method === 'openWorkspace').length, openCalls)
    await rejects(w.orca.unlink(result.link.workspaceId), 'invalid_input')
  })

  test('noteOrcaEvent posts once for each task whose link the event names', async () => {
    const w = world()
    await w.auth.connect('pk')
    const result = await w.orca.start('86c1x2a')
    const before = w.posts.filter((p) => p.event === 'orca.changed').length
    await w.orca.noteOrcaEvent(['unrelated'])
    assert.equal(w.posts.filter((p) => p.event === 'orca.changed').length, before)
    await w.orca.noteOrcaEvent([result.link.workspaceId])
    assert.equal(w.posts.filter((p) => p.event === 'orca.changed').length, before + 1)
  })
})
