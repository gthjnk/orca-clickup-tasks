// Tests for ClickUp Tasks v0.3 UI/UX: F1, F2, F3, F4, F5, and F7.
import { assert, describe, mockHost, mount, test } from 'orca/testing'
import * as panel from '../../panel'
import { checkTasks } from '../check-fixtures'
import { normalizeSavedViews, normalizeTaskListResult } from '../v03-protocol'
import type { AuthState, StatusOption, TaskDetail } from '../../shared/model'

const connected: AuthState = {
  connected: true,
  user: { id: 'u1', name: 'Linh' },
  teams: [{ id: 't1', name: 'Acme' }],
  teamId: 't1',
  secretProtection: 'os-keyring'
}

const detail: TaskDetail = {
  ...checkTasks[2]!,
  description: 'Move the webhook to v2.',
  checklists: [],
  subtasks: [],
  tags: [],
  assignees: [],
  watchers: [],
  startDate: null,
  spaceId: 's1',
  timeEstimateMs: null,
  timeSpentMs: null,
  attachments: [],
  customFields: [{ name: 'Environment', value: 'Production' }]
}

const statuses: StatusOption[] = [
  { name: 'to do', type: 'open', order: 0 },
  { name: 'in progress', type: 'custom', order: 1 }
]

const ok = <T,>(value: T) => ({ ok: true, value })

function baseRequests(extra: Record<string, unknown> = {}) {
  return {
    'auth.state': ok(connected),
    'tasks.list': ok({ tasks: checkTasks, fetchedAt: Date.now(), stale: false }),
    'tasks.get': ok(detail),
    'tasks.statuses': ok(statuses),
    'tasks.comments': ok({ comments: [], next: null }),
    ...extra
  } as never
}

const callsOf = (host: { calls: readonly { method: string; params: unknown }[] }, name: string) =>
  host.calls.filter((c) => c.method === 'plugin.request' && JSON.stringify(c.params).includes(`"${name}"`))

describe('v0.3 protocol helpers', () => {
  test('normalizeTaskListResult preserves optional pagination fields and defaults safely', () => {
    const legacy = normalizeTaskListResult({ tasks: checkTasks, fetchedAt: 100, stale: false })
    assert.equal(legacy.truncated, false)
    assert.equal(legacy.loadedPages, 1)
    assert.equal(legacy.loadedTaskCount, checkTasks.length)
    assert.equal(legacy.ceilingReached, false)

    const paged = normalizeTaskListResult({
      tasks: checkTasks,
      fetchedAt: 100,
      stale: false,
      truncated: true,
      loadedPages: 5,
      loadedTaskCount: 500,
      nextPage: 5,
      ceilingReached: true,
      ceilingMessage: 'Hard limit reached'
    } as never)
    assert.equal(paged.truncated, true)
    assert.equal(paged.loadedPages, 5)
    assert.equal(paged.loadedTaskCount, 500)
    assert.equal(paged.nextPage, 5)
    assert.equal(paged.ceilingReached, true)
    assert.equal(paged.ceilingMessage, 'Hard limit reached')
  })

  test('normalizeSavedViews ignores corrupt entries and bounds length', () => {
    const out = normalizeSavedViews([
      null,
      'bad',
      { id: '', name: 'No id', filter: {} },
      { id: 'v1', name: 'Urgent', filter: { query: 'api', presets: ['no-estimate', 42], priority: 'urgent' }, groupBy: 'priority', createdAt: 1 },
      { id: 'v2', name: 'Weird group', filter: {}, groupBy: 'invalid' }
    ])
    assert.equal(out.length, 2)
    assert.equal(out[0]?.groupBy, 'priority')
    assert.deepEqual(out[0]?.filter.presets, ['no-estimate'])
    assert.equal(out[1]?.groupBy, 'status')
    assert.deepEqual(normalizeSavedViews('not-an-array'), [])
  })
})

describe('F1: My Tasks partial results and Load more', () => {
  test('shows partial-results callout and loads next page once under double press', async () => {
    let listCalls = 0
    const extraTask = { ...checkTasks[0]!, id: '86c9999', name: 'Page 2 task' }
    const host = mockHost({
      requests: baseRequests({
        'tasks.list': () => {
          listCalls++
          if (listCalls === 1) {
            return ok({
              tasks: checkTasks,
              fetchedAt: Date.now(),
              stale: false,
              truncated: true,
              loadedPages: 5,
              loadedTaskCount: 6,
              nextPage: 5
            })
          }
          return ok({
            tasks: [extraTask],
            fetchedAt: Date.now(),
            stale: false,
            truncated: false,
            loadedPages: 6,
            loadedTaskCount: 7,
            nextPage: null
          })
        }
      })
    })
    const view = await mount(panel, { host })
    const initial = JSON.stringify(view.tree())
    assert.ok(initial.includes('Partial results'))
    assert.ok(initial.includes('Load more'))
    await view.press({ text: 'Load more' } as never)
    const after = JSON.stringify(view.tree())
    assert.ok(after.includes('Page 2 task'))
    assert.ok(!after.includes('Partial results'))
    assert.equal(listCalls, 2)
  })

  test('safety ceiling hides Load more and shows limit explanation', async () => {
    const host = mockHost({
      requests: baseRequests({
        'tasks.list': ok({
          tasks: checkTasks,
          fetchedAt: Date.now(),
          stale: false,
          truncated: true,
          loadedPages: 10,
          loadedTaskCount: 1000,
          ceilingReached: true,
          ceilingMessage: 'Maximum of 10 pages reached.'
        })
      })
    })
    const view = await mount(panel, { host })
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('safety limit reached'))
    assert.ok(text.includes('Maximum of 10 pages reached.'))
    assert.equal(view.find({ text: 'Load more' } as never), null)
  })
})

describe('F2: Remote task search', () => {
  test('ignores 1-char queries, shows remote results distinctly, and keeps local list on error', async () => {
    let fail = false
    const remoteTask = { ...checkTasks[0]!, id: 'rem-1', name: 'Remote billing fix', customId: 'ENG-42' }
    const host = mockHost({
      requests: baseRequests({
        'tasks.search': () => {
          if (fail) return { ok: false, error: { code: 'clickup_unavailable', message: 'Down' } }
          return ok({ query: 'ENG-42', tasks: [remoteTask], truncated: false })
        }
      })
    })
    const view = await mount(panel, { host })
    await view.type({ label: 'Search ClickUp remotely' } as never, 'a', { replace: true })
    assert.ok(JSON.stringify(view.tree()).includes('Type at least 2 characters'))
    assert.equal(callsOf(host, 'tasks.search').length, 0)

    await view.type({ label: 'Search ClickUp remotely' } as never, 'ENG-42', { replace: true, submit: true })
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Remote results for'))
    assert.ok(text.includes('Remote billing fix'))
    assert.ok(text.includes('ENG-42'))

    fail = true
    await view.press({ text: 'Search ClickUp' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Remote search failed'))
    assert.ok(text.includes('Local tasks below are unchanged'))
    assert.ok(text.includes('Fix login redirect loop on Safari'))
  })
})

describe('F3: Custom fields', () => {
  test('renders editable/read-only fields, schema warning, and locks only forbidden field', async () => {
    const host = mockHost({
      requests: baseRequests({
        'customFields.list': ok([
          {
            definition: { id: 'cf-1', name: 'Flag', type: 'checkbox', readOnly: false },
            value: false
          },
          {
            definition: { id: 'cf-2', name: 'Stage', type: 'drop_down', readOnly: false, options: [{ id: 'opt1', name: 'Beta' }] },
            value: 'opt1',
            schemaWarning: 'Previous option was deleted in ClickUp.'
          },
          {
            definition: { id: 'cf-3', name: 'Formula', type: 'unsupported', readOnly: true, reason: 'Formula fields are computed.' },
            value: '42'
          }
        ]),
        'customFields.set': () => ({ ok: false, error: { code: 'forbidden', message: 'no access' } })
      })
    })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Previous option was deleted in ClickUp.'))
    assert.ok(text.includes('Formula fields are computed.'))
    await view.toggle({ type: 'Checkbox', label: 'Flag' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Only that field is locked'))
    assert.ok(text.includes('Locked after permission error.'))
  })
})

describe('F4: Time entries', () => {
  test('validates manual entry duration and distinguishes plan restriction errors', async () => {
    const host = mockHost({
      requests: baseRequests({
        'time.entries': ok({
          taskId: detail.id,
          entries: [
            {
              id: 'te-1',
              taskId: detail.id,
              start: Date.now() - 3_600_000,
              durationMs: 1_800_000,
              description: 'Initial debug',
              user: { id: 'u1', name: 'Linh', initials: 'LN' },
              editable: true,
              deletable: true
            }
          ],
          page: 0,
          lastPage: true
        }),
        'time.create': () => ({ ok: false, error: { code: 'forbidden', message: 'plan' } })
      })
    })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    await view.toggle({ type: 'Collapsible', label: /^Time entries/ } as never)
    assert.ok(JSON.stringify(view.tree()).includes('Initial debug'))
    await view.press({ text: 'Add entry' } as never)
    await view.type({ label: 'Entry duration' } as never, '-5m', { replace: true })
    await view.press({ text: 'Add manual entry' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('Duration must be positive'))
    assert.equal(callsOf(host, 'time.create').length, 0)

    await view.type({ label: 'Entry duration' } as never, '30m', { replace: true })
    await view.press({ text: 'Add manual entry' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('Plan restriction'))
  })
})

describe('F5: Workspace lifecycle actions', () => {
  test('renders supported/unsupported actions, requires confirm for stop/forget, never Delete workspace', async () => {
    const host = mockHost({
      requests: baseRequests({
        'workspace.lifecycle': ok({
          taskId: detail.id,
          linked: true,
          workspaceId: 'ws-1',
          workspaceName: 'billing-v2',
          branch: 'feat/billing-v2',
          path: '/tmp/ws',
          agentStatus: 'running',
          capabilities: {
            open: { supported: true },
            resume: { supported: true },
            stop: { supported: true },
            copyBranch: { supported: true },
            copyPath: { supported: false, reason: 'Host API unavailable.' },
            forget: { supported: true }
          }
        }),
        'workspace.action': ok({ action: 'forget', ok: true, message: 'Link removed.' })
      })
    })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('billing-v2'))
    assert.ok(text.includes('Host API unavailable.'))
    assert.ok(!text.includes('Delete workspace'))

    await view.press({ text: 'Forget link' } as never)
    assert.equal(callsOf(host, 'workspace.action').length, 0, 'first press only arms confirm')
    assert.ok(JSON.stringify(view.tree()).includes('Confirm forget'))
    await view.press({ text: 'Confirm forget' } as never)
    assert.equal(callsOf(host, 'workspace.action').length, 1)
    assert.ok(JSON.stringify(view.tree()).includes('Link removed.'))
  })
})

describe('F7: Saved views and bulk actions', () => {
  test('saves and applies a view and ignores corrupt persisted views', async () => {
    const host = mockHost({ requests: baseRequests() })
    const view = await mount(panel, {
      host,
      persisted: { plugin: { savedViews: ['corrupt', { id: '', name: '' }] } }
    })
    await view.press({ text: 'Views' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('No saved views yet'))
    await view.type({ label: 'Saved view name' } as never, 'Daily triage', { replace: true })
    await view.press({ text: 'Save view' } as never)
    assert.deepEqual([...view.errors], [], 'unexpected errors after Save view')
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Daily triage'), 'missing Daily triage')
    assert.ok(text.includes('Views · 1'), 'missing Views · 1')
  })

  test('bulk actions require confirmation and display per-item failure with retry', async () => {
    let calls = 0
    const host = mockHost({
      requests: baseRequests({
        'tasks.bulkPatch': () => {
          calls++
          if (calls === 1) {
            return ok({
              results: [
                { taskId: checkTasks[0]!.id, ok: true },
                { taskId: checkTasks[1]!.id, ok: false, error: { code: 'forbidden', message: 'Status locked' } }
              ]
            })
          }
          return ok({ results: [{ taskId: checkTasks[1]!.id, ok: true }] })
        }
      })
    })
    const view = await mount(panel, { host })
    await view.press({ text: 'Bulk select' } as never)
    assert.deepEqual([...view.errors], [], 'unexpected errors after Bulk select')
    assert.ok(view.find({ text: 'Select all' } as never), 'after Bulk select: ' + JSON.stringify(view.summary()))
    await view.press({ text: 'Select all' } as never)
    await view.type({ label: 'Bulk status value' } as never, 'review', { replace: true })
    await view.press({ text: 'Apply to selected' } as never)
    assert.equal(calls, 0, 'must confirm before sending bulk mutation')
    assert.ok(JSON.stringify(view.tree()).includes('Confirm bulk status update'))
    await view.press({ text: 'Confirm bulk action' } as never)
    const after = JSON.stringify(view.tree())
    assert.equal(calls, 1)
    assert.ok(after.includes('1 succeeded · 1 failed'))
    assert.ok(after.includes('Status locked'))
    await view.press({ text: 'Retry 1 failed' } as never)
    assert.equal(calls, 2)
    assert.ok(JSON.stringify(view.tree()).includes('1 succeeded · 0 failed'))
  })
})
