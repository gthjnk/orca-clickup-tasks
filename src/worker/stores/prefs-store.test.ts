import { assert, describe, test } from 'orca/testing'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { PrefsStore } from './prefs-store'

describe('PrefsStore', () => {
  test('teamId and userId round trip; null clears', async () => {
    const kv = new MemoryKeyValueStore()
    const p = new PrefsStore(kv)
    assert.equal(await p.teamId(), null)
    assert.equal(await p.userId(), null)
    await p.setTeamId('t1')
    await p.setUserId('u1')
    assert.equal(await p.teamId(), 't1')
    assert.equal(await p.userId(), 'u1')
    await p.setTeamId(null)
    await p.setUserId(null)
    assert.equal(await p.teamId(), null)
    assert.deepEqual(kv.snapshot(), {})
  })

  test('Orca execution settings round trip as one object and migrate legacy split keys', async () => {
    const kv = new MemoryKeyValueStore()
    const p = new PrefsStore(kv)
    await kv.set('prefs.orca.projectId', 'p1')
    await kv.set('prefs.orca.projectHostId', 'local')
    await kv.set('prefs.orca.agent', 'devin')
    assert.deepEqual(await p.orcaSettings(), { projectId: 'p1', projectHostId: 'local', agent: 'devin', projectsByList: {} })

    await p.setOrcaSettings({ projectId: 'p2', projectHostId: 'ssh:builder', agent: 'claude' })
    assert.deepEqual(await p.orcaSettings(), { projectId: 'p2', projectHostId: 'ssh:builder', agent: 'claude', projectsByList: {} })
    assert.equal(kv.snapshot()['prefs.orca.projectId'], undefined)
    assert.equal(kv.snapshot()['prefs.orca.projectHostId'], undefined)
    assert.equal(kv.snapshot()['prefs.orca.agent'], undefined)
  })

  test('per-List project choices survive global saves and concurrent writes', async () => {
    const p = new PrefsStore(new MemoryKeyValueStore())
    await Promise.all([
      p.setOrcaSettings({ projectId: 'p1', projectHostId: 'local', agent: 'devin' }),
      p.setOrcaProjectForList('L1', { projectId: 'p2', projectHostId: 'ssh:builder' })
    ])
    await p.setOrcaSettings({ projectId: 'p3', projectHostId: 'local', agent: 'claude' })
    const settings = await p.orcaSettings()
    assert.equal(settings.projectId, 'p3')
    assert.deepEqual(settings.projectsByList.L1, { projectId: 'p2', projectHostId: 'ssh:builder' })
  })

  test('corrupt values read as empty and never throw', async () => {
    const kv = new MemoryKeyValueStore()
    const p = new PrefsStore(kv)
    await kv.set('prefs.teamId', 5)
    await kv.set('prefs.userId', ['x'])
    assert.equal(await p.teamId(), null)
    assert.equal(await p.userId(), null)
  })
})
