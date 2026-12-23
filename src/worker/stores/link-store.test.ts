import { assert, describe, test } from 'orca/testing'
import type { OrcaWorkspaceLink } from '../../shared/model'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { LinkStore } from './link-store'

function link(n: number, taskId = 't1'): OrcaWorkspaceLink {
  return {
    taskId,
    workspaceId: `w${n}`,
    projectId: 'p1',
    projectHostId: 'local',
    projectName: 'Project',
    workspaceName: `Workspace ${n}`,
    branch: `w${n}`,
    path: `/repo/w${n}`,
    hostId: 'local',
    agent: 'devin',
    terminalId: null,
    createdAt: n
  }
}

describe('LinkStore', () => {
  test('adds newest-first, patches the terminal, bounds history and checks membership', async () => {
    const kv = new MemoryKeyValueStore()
    const store = new LinkStore(kv)
    for (const n of [1, 2, 3, 4, 5, 6]) await store.add(link(n))
    const links = await store.forTask('t1')
    assert.equal(links.length, 5)
    assert.equal(links[0]?.workspaceId, 'w6')
    assert.equal(links.some((l) => l.workspaceId === 'w1'), false)
    await store.patch('t1', 'w6', { terminalId: 'term6' })
    assert.equal((await store.forTask('t1'))[0]?.terminalId, 'term6')
    assert.equal((await store.findWorkspace('w6'))?.workspaceId, 'w6')
    assert.equal(await store.findWorkspace('w1'), undefined)
  })

  test('removes a workspace by either stored id form without touching other links', async () => {
    const store = new LinkStore(new MemoryKeyValueStore())
    const linked = { ...link(1), workspaceListId: 'list-w1' }
    await store.add(linked)
    await store.add(link(2))
    assert.deepEqual(await store.removeWorkspace('missing'), [])
    assert.deepEqual(await store.removeWorkspace('list-w1'), ['t1'])
    assert.deepEqual((await store.forTask('t1')).map((l) => l.workspaceId), ['w2'])
    assert.equal((await store.findWorkspace('w2'))?.workspaceId, 'w2')
  })

  test('concurrent adds on different tasks are serialized rather than overwriting each other', async () => {
    const store = new LinkStore(new MemoryKeyValueStore())
    await Promise.all([store.add(link(1, 't1')), store.add(link(2, 't2'))])
    assert.equal((await store.forTask('t1'))[0]?.workspaceId, 'w1')
    assert.equal((await store.forTask('t2'))[0]?.workspaceId, 'w2')
  })

  test('corrupt values read as empty and never throw', async () => {
    const kv = new MemoryKeyValueStore()
    await kv.set('orca.links', { t1: [{ workspaceId: 'w' }], t2: 'bad' })
    const store = new LinkStore(kv)
    assert.deepEqual(await store.all(), {})
    assert.deepEqual(await store.forTask('t1'), [])
  })
})
