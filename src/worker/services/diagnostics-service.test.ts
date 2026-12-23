import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CacheStore } from '../stores/cache-store'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { DiagnosticsService } from './diagnostics-service'

test('diagnostics bundle is redacted by construction and records only typed health data', async () => {
  const kv = new MemoryKeyValueStore()
  const cache = new CacheStore(kv)
  const clipboard = { write: async (_text: string) => true }
  const diagnostics = new DiagnosticsService(
    cache,
    () => 2_000,
    { apiMajor: 1, apiMinor: 10, featureFlags: { workspaceRead: true } },
    '0.2.0',
    clipboard
  )
  diagnostics.record('tasks.list', 12, 'clickup_unavailable')
  diagnostics.record('tasks.list', 3)
  const bundle = await diagnostics.bundle()
  const text = JSON.stringify(bundle)
  assert.deepEqual(bundle.requestTimings['tasks.list'], { count: 2, totalMs: 15, maxMs: 12 })
  assert.deepEqual(bundle.recentErrorCodes, ['clickup_unavailable'])
  assert.ok(!text.includes('pk_secret'))
  assert.ok(!text.includes('task description'))
  assert.ok(!text.includes('workspace-name'))
  assert.ok(!text.includes('https://'))
})

