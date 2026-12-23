import { assert, describe, test } from 'orca/testing'
import { PluginError } from '../../shared/errors'
import { CacheStore } from '../stores/cache-store'
import { PrefsStore } from '../stores/prefs-store'
import { FakeTracker, manualClock, MemorySecrets, recordingPoster } from '../testing/fakes'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { AuthService } from './auth-service'
import { TaskService } from './task-service'
import { TimeService } from './time-service'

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
  const time = new TimeService({ auth })
  return { tracker, auth, tasks, time }
}

async function rejects(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (e: unknown) => e instanceof PluginError && e.code === code)
}

describe('TimeService', () => {
  test('manual entry validation rejects invalid duration before ClickUp', async () => {
    const w = world()
    await w.auth.connect('pk_1')
    await assert.rejects(w.time.create({ taskId: 't1', start: 1, durationMs: 0, description: '' }), (e: unknown) => e instanceof PluginError && e.code === 'invalid_input')
    assert.equal(w.tracker.count('createTimeEntry'), 0)
  })

  test('manual entries map through the tracker and delete is explicit', async () => {
    const w = world()
    await w.auth.connect('pk_1')
    const entry = await w.time.create({ taskId: 't1', start: 1, durationMs: 1000, description: 'retro' })
    assert.equal(entry.id, 'manual1')
    await w.time.delete('manual1', 't1')
    assert.equal(w.tracker.count('deleteTimeEntry'), 1)
  })
  test('current requires a session and concurrent reads share one ClickUp call', async () => {
    await rejects(world().time.current(), 'not_connected')
    const w = world()
    await w.auth.connect('pk')
    w.tracker.runningTimeEntry = { id: 'time1', taskId: 't1', taskName: 'Task', startedAt: 100, durationMs: -5, description: null }
    const [a, b] = await Promise.all([w.time.current(), w.time.current()])
    assert.equal(a?.id, 'time1')
    assert.equal(b?.taskId, 't1')
    assert.equal(w.tracker.count('getRunningTimeEntry'), 1)
  })

  test('start re-checks the singleton and refuses any running timer as conflict', async () => {
    const w = world()
    await w.auth.connect('pk')
    w.tracker.runningTimeEntry = { id: 'time1', taskId: 'other', taskName: 'Other task', startedAt: 100, durationMs: -5, description: null }
    await rejects(w.time.start('t1'), 'conflict')
    assert.equal(w.tracker.count('startTimeEntry'), 0)
  })

  test('simultaneous starts are serialized: the second sees the first timer and does not overwrite it', async () => {
    const w = world()
    await w.auth.connect('pk')
    const [first, second] = await Promise.allSettled([w.time.start('t1'), w.time.start('t2')])
    assert.equal(first.status, 'fulfilled')
    assert.equal(second.status, 'rejected')
    assert.equal(w.tracker.count('startTimeEntry'), 1)
  })

  test('start with no running timer reaches ClickUp; stop answers the completed entry', async () => {
    const w = world()
    await w.auth.connect('pk')
    const started = await w.time.start('t1')
    assert.equal(started.taskId, 't1')
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'startTimeEntry')?.args, ['t1', 't1'])
    const stopped = await w.time.stop()
    assert.equal(stopped.durationMs, 60_000)
  })
})
