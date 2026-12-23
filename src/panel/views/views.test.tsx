// View tests: mount the real panel entry over a mock host that answers Result envelopes.
import { read } from 'orca'
import { assert, describe, hostError, mockHost, mount, test } from 'orca/testing'
import * as actions from '../api'
import * as state from '../state'
import * as panel from '../../panel'
import { checkChildren, checkComments, checkSpaces, checkTasks } from '../check-fixtures'
import type { AuthState, StatusOption, TaskDetail } from '../../shared/model'

const connected: AuthState = {
  connected: true,
  user: { id: 'u1', name: 'Linh' },
  teams: [{ id: 't1', name: 'Acme' }],
  teamId: 't1',
  secretProtection: 'os-keyring'
}
const disconnected: AuthState = { ...connected, connected: false, user: null, teams: [], teamId: null }

const detail: TaskDetail = {
  ...checkTasks[2]!,
  description: 'Move the webhook to v2.',
  checklists: [{ id: 'cl1', name: 'Steps', items: [{ id: 'ia', name: 'a', resolved: true }, { id: 'ib', name: 'b', resolved: false }] }],
  subtasks: [],
  tags: [],
  assignees: [],
  watchers: [],
  startDate: null,
  spaceId: 's1',
  timeEstimateMs: null,
  timeSpentMs: null,
  attachments: [],
  customFields: []
}
const statuses: StatusOption[] = [
  { name: 'to do', type: 'open', order: 0 },
  { name: 'in progress', type: 'custom', order: 1 },
  { name: 'review', type: 'custom', order: 2 }
]
const orcaSettings = {
  projects: [{ id: 'p1', hostId: 'local', name: 'Acme app', path: '/acme', kind: 'git' }],
  projectId: 'p1',
  projectHostId: 'local',
  agent: 'devin',
  projectByList: {},
  truncated: false
}

const ok = <T,>(value: T) => ({ ok: true, value })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function requests(extra: Record<string, unknown> = {}) {
  return {
    'auth.state': ok(connected),
    'tasks.list': ok({ tasks: checkTasks, fetchedAt: Date.now(), stale: false }),
    'tasks.get': ok(detail),
    'tasks.statuses': ok(statuses),
    'time.current': ok(null),
    'orca.links': ok({}),
    'orca.settings': ok(orcaSettings),
    ...extra
  } as never
}

const callsOf = (host: { calls: readonly { method: string; params: unknown }[] }, name: string) =>
  host.calls.filter((c) => c.method === 'plugin.request' && JSON.stringify(c.params).includes(`"${name}"`))

describe('panel views', () => {
  test('connect: types a token and calls auth.connect', async () => {
    const host = mockHost({ requests: requests({ 'auth.state': ok(disconnected), 'auth.connect': ok(connected) }) })
    const view = await mount(panel, { host })
    assert.ok(view.summary().join('\n').includes('Connect ClickUp'))
    await view.type({ label: 'Personal API token' } as never, 'pk_abc')
    await view.press({ text: 'Connect' } as never)
    assert.equal(callsOf(host, 'auth.connect').length, 1)
    assert.ok(JSON.stringify(callsOf(host, 'auth.connect')[0]).includes('pk_abc'))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('connect: auth_invalid shows the message', async () => {
    const host = mockHost({
      requests: requests({
        'auth.state': ok(disconnected),
        'auth.connect': { ok: false, error: { code: 'auth_invalid', message: 'x' } }
      })
    })
    const view = await mount(panel, { host })
    await view.type({ label: 'Personal API token' } as never, 'bad')
    await view.press({ text: 'Connect' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Could not connect'))
    assert.ok(text.includes('ClickUp did not accept this token'))
    // 'bad' does not start with pk_, so the inline hint shows too.
    assert.ok(text.includes('ClickUp personal tokens start with pk_'))
  })

  test('connect: numbered steps, and the settings link opens ClickUp only from a press', async () => {
    const host = mockHost({ requests: requests({ 'auth.state': ok(disconnected) }) })
    const view = await mount(panel, { host })
    const text = JSON.stringify(view.tree())
    for (const s of ['Open the Apps page of your ClickUp settings', 'Under API Token', 'Paste it below and press Connect']) {
      assert.ok(text.includes(s), `missing ${s}`)
    }
    assert.ok(!text.includes('Read-only until you press Start'))
    assert.ok(!text.includes('ClickUp personal tokens start with pk_'))
    await view.press({ text: 'Open ClickUp settings ↗' } as never)
    const opened = host.calls.filter((c) => c.method === 'shell.openExternal')
    assert.equal(opened.length, 1)
    assert.ok(JSON.stringify(opened[0]).includes('https://app.clickup.com/settings/apps'))
    assert.deepEqual([...view.errors], [])
  })

  test('list: groups, filters by search', async () => {
    const host = mockHost({ requests: requests() })
    const view = await mount(panel, { host })
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('In progress · 2'))
    assert.ok(text.includes('To do · 3'))
    assert.ok(!text.includes('IN PROGRESS'), 'group titles are not uppercased')
    assert.ok(text.includes('6 open tasks assigned to you'))
    await view.type({ label: 'Search tasks' } as never, 'csv')
    const after = JSON.stringify(view.tree())
    assert.ok(after.includes('Add CSV export'))
    assert.ok(!after.includes('Dark mode'))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('list: the Filters button toggles the box', async () => {
    const host = mockHost({ requests: requests() })
    const view = await mount(panel, { host })
    assert.equal(view.find({ text: 'Quick filters' } as never), null)
    await view.press({ text: 'Filters' } as never)
    assert.ok(view.find({ text: 'Quick filters' } as never))
    assert.ok(view.find({ text: 'Created today' } as never))
    await view.press({ text: 'Done' } as never)
    assert.equal(view.find({ text: 'Quick filters' } as never), null)
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('list: presets and Priority narrow the list, Clear all restores it', async () => {
    const host = mockHost({ requests: requests() })
    const view = await mount(panel, { host })
    await view.press({ text: 'Filters' } as never)
    await view.press({ text: 'No time estimate' } as never)
    const narrowed = JSON.stringify(view.tree())
    assert.ok(narrowed.includes('Fix login redirect loop'))
    assert.ok(!narrowed.includes('Rate-limit public search API'))
    assert.ok(narrowed.includes('Filters · 1'))
    assert.ok(narrowed.includes('3 of 6 open tasks assigned to you'))
    await view.select({ label: 'Priority' } as never, 'urgent')
    const both = JSON.stringify(view.tree())
    assert.ok(both.includes('Filters · 2'))
    assert.ok(both.includes('1 of 6 open tasks assigned to you'))
    assert.ok(!both.includes('Migrate billing webhooks'))
    await view.press({ text: 'Clear all' } as never)
    const cleared = JSON.stringify(view.tree())
    assert.ok(cleared.includes('Rate-limit public search API'))
    assert.ok(cleared.includes('6 open tasks assigned to you'))
    assert.ok(!cleared.includes('Filters · '))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('list: closed with filters on shows a summary line; Clear resets', async () => {
    const host = mockHost({ requests: requests() })
    const view = await mount(panel, { host })
    await view.press({ text: 'Filters' } as never)
    await view.select({ label: 'Priority' } as never, 'urgent')
    await view.press({ text: 'No time estimate' } as never)
    await view.press({ text: 'Done' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Urgent · No time estimate'))
    assert.equal(view.find({ text: 'Quick filters' } as never), null)
    await view.press({ text: 'Clear' } as never)
    const cleared = JSON.stringify(view.tree())
    assert.ok(!cleared.includes('Urgent · No time estimate'))
    assert.ok(cleared.includes('6 open tasks assigned to you'))
    assert.deepEqual([...view.errors], [])
  })

  test('list: search still narrows by text', async () => {
    const host = mockHost({ requests: requests() })
    const view = await mount(panel, { host })
    await view.type({ label: 'Search tasks' } as never, 'csv')
    const after = JSON.stringify(view.tree())
    assert.ok(after.includes('Add CSV export'))
    assert.ok(!after.includes('Dark mode'))
  })

  test('tabs: switching to Browse loads the Spaces once and remembers the tab', async () => {
    const host = mockHost({ requests: requests({ 'browse.spaces': ok(checkSpaces) }) })
    const view = await mount(panel, { host })
    assert.equal(callsOf(host, 'browse.spaces').length, 0)
    await view.select({ label: 'Task source' } as never, 'browse')
    assert.equal(callsOf(host, 'browse.spaces').length, 1)
    assert.ok(view.summary().join('\n').includes('"Browse" selected'))
    assert.equal(view.persisted.plugin.activeTab, 'browse')
    await view.select({ label: 'Task source' } as never, 'tasks')
    await view.select({ label: 'Task source' } as never, 'browse')
    assert.equal(callsOf(host, 'browse.spaces').length, 1)
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('tree: a Space loads its children on the first expand only', async () => {
    const host = mockHost({ requests: requests({ 'browse.spaces': ok(checkSpaces), 'browse.children': ok(checkChildren) }) })
    const view = await mount(panel, { host })
    await view.select({ label: 'Task source' } as never, 'browse')
    const tree = { label: 'Spaces, Folders and Lists' } as never
    await view.expand(tree, 'space:sp1')
    assert.equal(callsOf(host, 'browse.children').length, 1)
    assert.ok(JSON.stringify(callsOf(host, 'browse.children')[0]).includes('"spaceId":"sp1"'))
    assert.ok(JSON.stringify(view.tree()).includes('Sprint 42'))
    await view.collapse(tree, 'space:sp1')
    await view.expand(tree, 'space:sp1')
    assert.equal(callsOf(host, 'browse.children').length, 1)
    assert.deepEqual([...view.errors], [])
  })

  test('tree: pressing a Space or Folder row opens and closes it, like its arrow', async () => {
    const host = mockHost({ requests: requests({ 'browse.spaces': ok(checkSpaces), 'browse.children': ok(checkChildren) }) })
    const view = await mount(panel, { host })
    await view.select({ label: 'Task source' } as never, 'browse')
    const tree = { label: 'Spaces, Folders and Lists' } as never
    await view.selectItem(tree, 'space:sp1')
    assert.equal(callsOf(host, 'browse.children').length, 1)
    assert.deepEqual(view.persisted.plugin.browseExpanded, ['space:sp1'])
    await view.selectItem(tree, 'folder:f1')
    assert.deepEqual(view.persisted.plugin.browseExpanded, ['space:sp1', 'folder:f1'])
    await view.selectItem(tree, 'folder:f1')
    await view.selectItem(tree, 'space:sp1')
    assert.deepEqual(view.persisted.plugin.browseExpanded, [])
    assert.equal(callsOf(host, 'browse.tasks').length, 0)
    assert.deepEqual([...view.errors], [])
  })

  test('detail: the copy button sends the task link to the worker and confirms', async () => {
    const host = mockHost({ requests: requests({ 'clipboard.copyTaskUrl': ok({ ok: true }) }) })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    await view.press({ label: 'Copy task link' } as never)
    const calls = callsOf(host, 'clipboard.copyTaskUrl')
    assert.equal(calls.length, 1)
    assert.ok(JSON.stringify(calls[0]).includes(detail.url))
    assert.ok(JSON.stringify(view.tree()).includes('Task link copied.'))
    assert.deepEqual([...view.errors], [])
  })

  test('browse list: opens from the tree and back returns to the tree', async () => {
    const page = (n: number, ids: string[], lastPage: boolean) =>
      ok({ listId: 'L-web', page: n, lastPage, tasks: checkTasks.filter((t) => ids.includes(t.id)) })
    const host = mockHost({
      requests: requests({
        'browse.spaces': ok(checkSpaces),
        'browse.children': ok(checkChildren),
        'browse.tasks': page(0, ['86c0p1f'], false)
      })
    })
    const view = await mount(panel, { host })
    await view.select({ label: 'Task source' } as never, 'browse')
    const tree = { label: 'Spaces, Folders and Lists' } as never
    await view.expand(tree, 'space:sp1')
    await view.expand(tree, 'folder:f1')
    await view.selectItem(tree, 'list:L-web')
    assert.ok(JSON.stringify(callsOf(host, 'browse.tasks')[0]).includes('"page":0'))
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Web App › Sprints'))
    assert.ok(view.find({ type: 'ListItem', label: 'Fix login redirect loop on Safari' } as never))
    assert.equal(view.find({ type: 'ListItem', label: 'Add CSV export to reports' } as never), null)
    assert.equal((view.persisted.plugin.browseSelection as { list: { id: string } }).list.id, 'L-web')
    await view.press({ text: '← All lists' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Spaces, Folders and Lists'))
    assert.deepEqual([...view.errors], [])
  })

  test('browse list: Load more fetches the next page and then disappears', async () => {
    let calls = 0
    const host = mockHost({
      requests: requests({
        'browse.tasks': () => {
          calls++
          return calls === 1
            ? ok({ listId: 'L-web', page: 0, lastPage: false, tasks: [checkTasks[0]] })
            : ok({ listId: 'L-web', page: 1, lastPage: true, tasks: [checkTasks[3]] })
        }
      })
    })
    const view = await mount(panel, {
      host,
      persisted: { plugin: { activeTab: 'browse', browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App' }, includeClosed: false } } }
    })
    assert.ok(JSON.stringify(view.tree()).includes('Load more'))
    await view.press({ text: 'Load more' } as never)
    const sent = callsOf(host, 'browse.tasks')
    assert.equal(sent.length, 2)
    assert.ok(JSON.stringify(sent[1]).includes('"page":1'))
    assert.ok(view.find({ type: 'ListItem', label: 'Add CSV export to reports' } as never))
    assert.equal(view.find({ text: 'Load more' } as never), null)
    await view.press({ text: 'Filters' } as never)
    await view.toggle({ label: 'Show closed' } as never)
    assert.ok(JSON.stringify(callsOf(host, 'browse.tasks')[2]).includes('"includeClosed":true'))
    assert.deepEqual([...view.errors], [])
  })

  test('browse list: rows have no location, filters narrow, My tasks filter is untouched', async () => {
    const host = mockHost({ requests: requests({ 'browse.tasks': ok({ listId: 'L-web', page: 0, lastPage: true, tasks: [checkTasks[0], checkTasks[3], checkTasks[4]] }) }) })
    const view = await mount(panel, {
      host,
      persisted: { plugin: { activeTab: 'browse', browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App' }, includeClosed: false } } }
    })
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('3 tasks loaded'))
    // The tabs mount both panels, so look at the Browse rows only: they are not those of My tasks (6 rows).
    assert.equal(text.split('Web App › Sprint 42').length - 1, 3, 'only My tasks rows show the location')
    assert.equal(text.split('API › Backlog').length - 1, 3, 'only My tasks rows show the location')
    assert.ok(!text.includes('IN PROGRESS'))
    await view.press({ text: 'Filters' } as never)
    await view.press({ text: 'No time estimate' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Fix login redirect loop'))
    assert.equal(view.find({ type: 'ListItem', label: 'Add CSV export to reports' } as never), null)
    assert.ok(text.includes('Filters · 1'))
    assert.ok(text.includes('1 of 3 tasks loaded'))
    assert.deepEqual((view.persisted.plugin.browseFilter as { presets: string[] }).presets, ['no-estimate'])
    const mine = view.persisted.plugin.filter
    assert.ok(mine === undefined || (mine as { presets: string[] }).presets.length === 0, 'My tasks filter is separate')
    await view.press({ text: 'Clear all' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(view.find({ type: 'ListItem', label: 'Add CSV export to reports' } as never))
    assert.ok(text.includes('3 tasks loaded'))
    assert.deepEqual((view.persisted.plugin.browseFilter as { presets: string[] }).presets, [])
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('browse list: Show closed lives in the filter box, counts as a filter, and Clear all turns it off', async () => {
    const host = mockHost({ requests: requests({ 'browse.tasks': ok({ listId: 'L-web', page: 0, lastPage: true, tasks: [checkTasks[0]] }) }) })
    const view = await mount(panel, {
      host,
      persisted: { plugin: { activeTab: 'browse', browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App' }, includeClosed: false } } }
    })
    assert.equal(view.find({ label: 'Show closed' } as never), null)
    await view.press({ text: 'Filters' } as never)
    await view.toggle({ label: 'Show closed' } as never)
    assert.ok(JSON.stringify(callsOf(host, 'browse.tasks')[1]).includes('"includeClosed":true'))
    assert.ok(JSON.stringify(view.tree()).includes('Filters · 1'))
    await view.press({ text: 'Clear all' } as never)
    assert.ok(JSON.stringify(callsOf(host, 'browse.tasks')[2]).includes('"includeClosed":false'))
    assert.ok(!JSON.stringify(view.tree()).includes('Filters · '))
    assert.deepEqual([...view.errors], [])
  })

  test('attachments: https opens, anything else is refused', async () => {
    const rich: TaskDetail = {
      ...detail,
      attachments: [
        { id: 'a1', title: 'flow.png', url: 'https://t1.clickup.com/a1', extension: 'png', size: 1258291, createdAt: null },
        { id: 'a2', title: 'old.txt', url: 'http://t1.clickup.com/a2', extension: 'txt', size: 10, createdAt: null }
      ]
    }
    const host = mockHost({ requests: requests({ 'tasks.get': ok(rich) }) })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('PNG · 1.2 MB'))
    const opened = () => host.calls.filter((c) => c.method === 'shell.openExternal')
    await view.press({ type: 'ListItem', label: 'old.txt' } as never)
    assert.equal(opened().length, 0)
    await view.press({ type: 'ListItem', label: 'flow.png' } as never)
    assert.equal(opened().length, 1)
    assert.ok(JSON.stringify(opened()[0]).includes('https://t1.clickup.com/a1'))
  })

  test('detail: comments load beside the task; subtask back returns to the parent', async () => {
    const parent: TaskDetail = { ...detail, subtasks: [{ id: 'st1', name: 'Child task', status: { name: 'to do', type: 'open' } }] }
    const child: TaskDetail = { ...detail, id: 'st1', name: 'Child task', parentId: detail.id }
    const host = mockHost({
      requests: requests({
        'tasks.get': (input: { taskId: string }) => ok(input.taskId === 'st1' ? child : parent),
        'tasks.comments': ok({ comments: checkComments, next: null })
      })
    })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Comments · 3') && text.includes('← My Tasks') && text.includes('Assignees'))
    await view.press({ label: 'Open Child task' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('← Parent task'))
    await view.press({ text: '← Parent task' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Move the webhook to v2.') && text.includes('← My Tasks'))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('detail: a thread opens with its replies; reload refetches task and comments, keeping the thread open', async () => {
    let gets = 0
    const host = mockHost({
      requests: requests({
        'tasks.get': () => {
          gets++
          return ok(gets === 1 ? detail : { ...detail, name: 'Renamed in ClickUp' })
        },
        'tasks.comments': ok({ comments: checkComments, next: null }),
        'tasks.replies': ok([
          { id: 'r1', author: { id: 'u2', name: 'Sam Reyes', initials: 'SR' }, text: 'Yes until Friday.', createdAt: Date.now() - 60_000, replyCount: 0 }
        ])
      })
    })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    await view.toggle({ type: 'Collapsible', label: /^Comments/ } as never)
    await view.press({ text: '2 replies' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Yes until Friday.') && text.includes('Hide replies'))
    assert.ok(JSON.stringify(callsOf(host, 'tasks.replies')[0]).includes('"commentId":"c2"'))
    await view.press({ label: 'Reload task' } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Renamed in ClickUp'))
    assert.ok(text.includes('Yes until Friday.'), 'the open thread is fetched again and stays open')
    assert.equal(callsOf(host, 'tasks.comments').length, 2)
    assert.equal(callsOf(host, 'tasks.replies').length, 2)
    assert.deepEqual([...view.errors], [])
  })

  test('detail: a long description opens collapsed with Show more, and expands in one block', async () => {
    const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ${'lorem ipsum dolor '.repeat(8)}`).join('\n\n')
    const host = mockHost({ requests: requests({ 'tasks.get': ok({ ...detail, description: long }) }) })
    const view = await mount(panel, { host })
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Paragraph 0') && !text.includes('Paragraph 11'))
    assert.ok(/Show more · \d+ more words/.test(text))
    await view.press({ text: /^Show more/ } as never)
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Paragraph 11') && text.includes('Show less'))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('a failed first auth.state shows Retry instead of an endless spinner', async () => {
    let calls = 0
    const host = mockHost({
      requests: requests({
        'auth.state': () => {
          calls++
          return calls === 1 ? { ok: false, error: { code: 'orca_failed', message: 'Worker restarting' } } : ok(connected)
        }
      })
    })
    const view = await mount(panel, { host })
    assert.ok(JSON.stringify(view.tree()).includes('Worker restarting'))
    await view.press({ text: 'Retry' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('My tasks'))
  })

})

describe('task editing (8a)', () => {
  const openDetail = async (view: { press: (t: never) => Promise<void> }) => {
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
  }

  test('title edit sends tasks.patch with expectedUpdatedAt and swaps in the answer', async () => {
    const renamed = { ...detail, name: 'Renamed from the panel', updatedAt: 77 }
    const host = mockHost({
      requests: requests({
        'tasks.patch': (input: { patch: { name: string } }) => ok({ ...renamed, name: input.patch.name }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ label: 'Edit name' } as never)
    await view.type({ label: 'Name' } as never, 'Renamed from the panel', { replace: true })
    await view.press({ text: 'Save' } as never)
    const patch = JSON.stringify(callsOf(host, 'tasks.patch')[0])
    assert.ok(patch.includes('"name":"Renamed from the panel"'), patch)
    assert.ok(patch.includes('"expectedUpdatedAt"'), patch)
    assert.ok(JSON.stringify(view.tree()).includes('Renamed from the panel'))
    assert.deepEqual([...view.errors], [])
  })

  test('a forbidden answer locks the field and keeps it read-only', async () => {
    const host = mockHost({
      requests: requests({
        'tasks.patch': () => ({ ok: false, error: { code: 'forbidden', message: 'plan' } }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ label: 'Edit name' } as never)
    await view.type({ label: 'Name' } as never, 'nope', { replace: true })
    await view.press({ text: 'Save' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('No permission in ClickUp'), text)
    assert.deepEqual([...view.errors], [])
  })

  test('a conflict reloads the task and keeps the draft open', async () => {
    let gets = 0
    const host = mockHost({
      requests: requests({
        'tasks.patch': () => ({ ok: false, error: { code: 'conflict', message: 'changed' } }),
        'tasks.get': () => {
          gets++
          return ok(gets === 1 ? detail : { ...detail, name: 'Changed elsewhere', updatedAt: 99 })
        },
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ label: 'Edit name' } as never)
    await view.type({ label: 'Name' } as never, 'my draft', { replace: true })
    await view.press({ text: 'Save' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('changed in ClickUp'), text)
    assert.ok(text.includes('"value":"my draft"') || text.includes('my draft'), 'the draft is kept')
    assert.equal(gets, 2, 'the task reloaded')
    assert.deepEqual([...view.errors], [])
  })

  test('the assignee picker lists members and toggling sends an add/remove patch', async () => {
    const host = mockHost({
      requests: requests({
        'workspace.members': ok([{ id: 'u2', name: 'Sam Reyes', initials: 'SR' }, { id: 'u3', name: 'Bo Li', initials: 'BL' }]),
        'tasks.patch': (input: { patch: { assignees?: { add: string[] } } }) =>
          ok({ ...detail, assignees: input.patch.assignees ? [{ id: 'u2', name: 'Sam Reyes', initials: 'SR' }] : [] }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Add' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('Sam Reyes') && text.includes('Bo Li'), text)
    await view.press({ type: 'ListItem', label: 'Sam Reyes' } as never)
    const patch = JSON.stringify(callsOf(host, 'tasks.patch')[0])
    assert.ok(patch.includes('"assignees"') && patch.includes('"u2"'), patch)
    assert.deepEqual([...view.errors], [])
  })

  test('description Edit opens the Write tab and Preview renders the markdown', async () => {
    const host = mockHost({
      requests: requests({ 'tasks.comments': ok({ comments: [], next: null }) })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Edit' } as never)
    let text = JSON.stringify(view.tree())
    assert.ok(text.includes('"value":"write"'), text)
    assert.ok(text.includes('Move the webhook to v2.'))
    await view.select({ label: 'Description editor' } as never, 'preview')
    text = JSON.stringify(view.tree())
    assert.ok(text.includes('Move the webhook'), text)
    await view.press({ text: 'Cancel' } as never)
    assert.deepEqual([...view.errors], [])
  })

  test('a bad date shows the hint error and sends nothing', async () => {
    const host = mockHost({
      requests: requests({ 'tasks.comments': ok({ comments: [], next: null }) })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ label: 'Edit Due' } as never)
    await view.type({ label: 'Due' } as never, 'friday', { replace: true })
    await view.press({ text: 'Save' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Try 2026-08-01'), text)
    assert.equal(callsOf(host, 'tasks.patch').length, 0)
    assert.deepEqual([...view.errors], [])
  })
})

describe('task editing (8b)', () => {
  const openDetail = async (view: { press: (t: never) => Promise<void> }) => {
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
  }
  const withChecklists: TaskDetail = {
    ...detail,
    checklists: [{ id: 'cl1', name: 'Steps', items: [{ id: 'i1', name: 'one', resolved: false }, { id: 'i2', name: 'two', resolved: true }] }]
  }
  const withSubtasks: TaskDetail = {
    ...detail,
    subtasks: [{ id: 'st1', name: 'Child task', status: { name: 'to do', type: 'open' } }]
  }
  const own: TaskDetail['checklists'] = []

  test('a status Select change sends a plain write; name sends expectedUpdatedAt', async () => {
    const host = mockHost({
      requests: requests({ 'tasks.patch': (input: { patch: { status?: string } }) => ok({ ...detail, status: { name: input.patch.status ?? 'to do', type: 'open' } }), 'tasks.comments': ok({ comments: [], next: null }) })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.select({ label: 'Status' } as never, 'in progress')
    let patch = JSON.stringify(callsOf(host, 'tasks.patch')[0])
    assert.ok(patch.includes('"status":"in progress"'), patch)
    assert.ok(!patch.includes('expectedUpdatedAt'), 'no expectedUpdatedAt on a status write: ' + patch)
    await view.press({ label: 'Edit name' } as never)
    await view.type({ label: 'Name' } as never, 'x', { replace: true })
    await view.press({ text: 'Save' } as never)
    patch = JSON.stringify(callsOf(host, 'tasks.patch')[1])
    assert.ok(patch.includes('expectedUpdatedAt'), patch)
    assert.deepEqual([...view.errors], [])
  })

  test('checklist: item toggle sends editItem resolved; add item and delete-confirm reach the worker', async () => {
    const host = mockHost({
      requests: requests({
        'tasks.get': ok(withChecklists),
        'tasks.checklist': () => ok(withChecklists),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.toggle({ type: 'Checkbox', label: 'one' } as never)
    let call = JSON.stringify(callsOf(host, 'tasks.checklist')[0])
    assert.ok(call.includes('"editItem"') && call.includes('"resolved":true'), call)
    // Add item: open the input and press Enter.
    await view.press({ text: 'Add item' } as never)
    await view.submit({ label: 'New item' } as never)
    // submit with empty draft does nothing; type first.
    await view.type({ label: 'New item' } as never, 'three', { submit: true })
    call = JSON.stringify(callsOf(host, 'tasks.checklist')[1])
    assert.ok(call.includes('"addItem"') && call.includes('"three"'), call)
    // Two-press delete on the checklist.
    await view.press({ text: 'Delete' } as never)
    assert.equal(callsOf(host, 'tasks.checklist').length, 2, 'first press only arms')
    await view.press({ text: 'Sure?' } as never)
    call = JSON.stringify(callsOf(host, 'tasks.checklist')[2])
    assert.ok(call.includes('"delete"') && call.includes('"cl1"'), call)
    assert.deepEqual([...view.errors], [])
  })

  test('subtask toggle patches the SUBTASK with answerTaskId of the parent', async () => {
    const host = mockHost({
      requests: requests({
        'tasks.get': ok(withSubtasks),
        'tasks.statuses': ok([...statuses, { name: 'shipped', type: 'done', order: 3 }]),
        'tasks.patch': () => ok(withSubtasks),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.toggle({ type: 'Checkbox', label: /Child task/ } as never)
    const patch = JSON.stringify(callsOf(host, 'tasks.patch')[0])
    assert.ok(patch.includes('"taskId":"st1"'), patch)
    assert.ok(patch.includes('"answerTaskId"'), patch)
    assert.ok(patch.includes('"status":"shipped"'), patch)
    assert.deepEqual([...view.errors], [])
  })

  test('add subtask sends tasks.createSubtask and swaps in the answer', async () => {
    const withNew: TaskDetail = { ...withSubtasks, subtasks: [...withSubtasks.subtasks, { id: 'st2', name: 'a child', status: { name: 'to do', type: 'open' } }] }
    const host = mockHost({
      requests: requests({
        'tasks.get': ok(withSubtasks),
        'tasks.createSubtask': () => ok(withNew),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Add subtask' } as never)
    await view.type({ label: 'New subtask' } as never, 'a child', { submit: true })
    const call = JSON.stringify(callsOf(host, 'tasks.createSubtask')[0])
    assert.ok(call.includes('"name":"a child"'), call)
    assert.deepEqual([...view.errors], [])
  })

  const comment = (id: string, author: string | null, text: string, extra: Record<string, unknown> = {}) => ({
    id, author: author ? { id: author, name: 'N', initials: 'N' } : null, text,
    assignee: null, resolved: false, createdAt: 1, replyCount: 0, ...extra
  })

  test('comment composer sends mentions; a deleted @Name drops the mention', async () => {
    const host = mockHost({
      requests: requests({
        'workspace.members': ok([{ id: 'u2', name: 'Sam Reyes', initials: 'SR' }]),
        'comments.create': ok({}),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.toggle({ type: 'Collapsible', label: /^Comments/ } as never)
    await view.press({ text: 'Mention' } as never)
    await view.press({ type: 'ListItem', label: 'Sam Reyes' } as never)
    let call = JSON.stringify(callsOf(host, 'comments.create'))
    // Draft now reads '@Sam Reyes '; add text and send.
    await view.type({ label: 'Write a comment' } as never, ' heads-up', {})
    await view.press({ text: 'Send' } as never)
    call = JSON.stringify(callsOf(host, 'comments.create')[0])
    assert.ok(call.includes('"u2"'), 'mention person sent: ' + call)
    // Second comment: mention then remove the @Name text before sending.
    await view.press({ text: 'Mention' } as never)
    await view.press({ type: 'ListItem', label: 'Sam Reyes' } as never)
    await view.type({ label: 'Write a comment' } as never, 'gone', { replace: true })
    await view.press({ text: 'Send' } as never)
    call = JSON.stringify(callsOf(host, 'comments.create')[1])
    assert.ok(!call.includes('"u2"'), 'deleted mention is dropped: ' + call)
    assert.deepEqual([...view.errors], [])
  })

  test('reply sends comments.reply; edit shows only on own comments; resolve sends assigneeId', async () => {
    const mine = comment('c1', 'u1', 'my comment', { assignee: { id: 'u1', name: 'N', initials: 'N' } })
    const theirs = comment('c2', 'u9', 'their comment')
    const host = mockHost({
      requests: requests({
        'tasks.comments': ok({ comments: [mine, theirs], next: null }),
        'tasks.replies': ok([]),
        'comments.reply': ok({}),
        'comments.edit': ok({})
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.toggle({ type: 'Collapsible', label: /^Comments/ } as never)
    let text = JSON.stringify(view.tree())
    // 'Edit' renders for the description button plus the own comment; 'Delete' only for the own comment.
    const edits = text.match(/"children":\["Edit"\]/g) ?? []
    const deletes = text.match(/"children":\["Delete"\]/g) ?? []
    assert.ok(edits.length === 2, `Edit count ${edits.length}`)
    assert.ok(deletes.length === 2, 'Delete = checklist + own comment only: ' + deletes.length)
    // Resolve on the assigned comment sends the assignee.
    await view.press({ text: 'Resolve' } as never)
        const edit = JSON.stringify(callsOf(host, 'comments.edit')[0])
    assert.ok(edit.includes('"resolved":true') && edit.includes('"assigneeId":"u1"'), edit)
    // Reply on own comment opens the thread; type + send.
    await view.press({ text: 'Reply' } as never)
    await view.type({ label: 'Write a reply' } as never, 'a reply')
    await view.press({ text: 'Send reply' } as never)
    const reply = JSON.stringify(callsOf(host, 'comments.reply')[0])
    assert.ok(reply.includes('"commentId":"c1"'), reply)
    assert.deepEqual([...view.errors], [])
  })

  test('a forbidden comment write locks the section', async () => {
    const host = mockHost({
      requests: requests({
        'tasks.comments': ok({ comments: [], next: null }),
        'comments.create': () => ({ ok: false, error: { code: 'forbidden', message: 'plan' } })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.toggle({ type: 'Collapsible', label: /^Comments/ } as never)
    await view.type({ label: 'Write a comment' } as never, 'hi')
    await view.press({ text: 'Send' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('No permission in ClickUp'), text)
    assert.deepEqual([...view.errors], [])
  })
})

describe('time tracking, task creation and Orca execution', () => {
  const openDetail = async (view: { press: (t: never) => Promise<void> }) => {
    await view.press({ type: 'ListItem', label: 'Migrate billing webhooks to v2' } as never)
  }
  const runningHere = {
    id: 'time1',
    taskId: detail.id,
    taskName: detail.name,
    startedAt: Date.now() - 65_000,
    durationMs: -65_000,
    description: null
  }
  const orcaLink = {
    taskId: detail.id,
    workspaceId: 'w1',
    projectId: 'p1',
    projectHostId: 'local',
    projectName: 'Acme app',
    workspaceName: 'ENG-142 Migrate billing webhooks',
    branch: 'eng-142-migrate-billing-webhooks',
    path: '/acme/w1',
    hostId: 'local',
    agent: 'devin',
    terminalId: 'term1',
    createdAt: Date.now() - 120_000,
    exists: true,
    workspaceState: 'working',
    agents: [{ terminalId: 'term1', title: 'Devin', agent: 'devin', state: 'working', stateStartedAt: Date.now() - 60_000 }]
  }

  test('browse composer validates, creates a top-level task and opens it', async () => {
    const created = { ...detail, id: 'created1', name: 'Write rollout plan' }
    const host = mockHost({
      requests: requests({
        'browse.tasks': ok({ listId: 'L-web', page: 0, lastPage: true, tasks: [checkTasks[0]] }),
        'tasks.create': ok(created),
        'tasks.get': ok(created),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, {
      host,
      persisted: { plugin: { activeTab: 'browse', browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App' }, includeClosed: false } } }
    })
    await view.press({ text: 'New task' } as never)
    assert.ok(JSON.stringify(view.tree()).includes('New task in this List'))
    assert.equal(callsOf(host, 'tasks.create').length, 0, 'the disabled empty form sends nothing')
    await view.type({ label: 'Task name' } as never, 'Write rollout plan')
    await view.type({ label: 'Description (Markdown)' } as never, '## Rollout\n\n- one')
    await view.select({ label: 'Priority' } as never, 'high')
    await view.type({ label: 'Due date' } as never, 'tomorrow')
    await view.press({ text: 'Create task' } as never)
    const sent = JSON.stringify(callsOf(host, 'tasks.create')[0])
    assert.ok(sent.includes('"listId":"L-web"'), sent)
    assert.ok(sent.includes('"name":"Write rollout plan"'), sent)
    assert.ok(sent.includes('"priority":"high"'), sent)
    assert.ok(sent.includes('"assignees":["u1"]'), sent)
    assert.ok(JSON.stringify(view.tree()).includes('Write rollout plan'))
    assert.deepEqual([...view.errors], [])
    assert.deepEqual([...view.warnings], [])
  })

  test('timer starts on this task and stops again', async () => {
    let current: unknown = null
    const host = mockHost({
      requests: requests({
        'time.current': () => ok(current),
        'time.start': () => {
          current = runningHere
          return ok(runningHere)
        },
        'time.stop': () => {
          current = null
          return ok({ ...runningHere, durationMs: 65_000 })
        },
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    assert.ok(view.find({ text: 'Start timer' } as never), JSON.stringify(view.tree()))
    await view.press({ text: 'Start timer' } as never)
    assert.equal(callsOf(host, 'time.start').length, 1)
    assert.ok(JSON.stringify(view.tree()).includes('Stop timer'))
    await view.press({ text: 'Stop timer' } as never)
    assert.equal(callsOf(host, 'time.stop').length, 1)
    assert.deepEqual([...view.errors], [])
  })

  test('a timer start conflict keeps the worker\'s task-specific explanation', async () => {
    const host = mockHost({
      requests: requests({
        'time.current': ok(null),
        'time.start': () => ({ ok: false, error: { code: 'conflict', message: 'A ClickUp timer is already running on “Other task”. Stop it before starting one here.' } }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Start timer' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('A ClickUp timer is already running on “Other task”'), text)
    assert.equal(text.includes('This task changed in ClickUp'), false, text)
  })

  test('a timer elsewhere is explicit: the row warns and only Stop is offered first', async () => {
    const elsewhere = { ...runningHere, taskId: 'other', taskName: 'Other task' }
    const host = mockHost({
      requests: requests({
        'time.current': ok(elsewhere),
        'time.start': () => ({ ok: false, error: { code: 'conflict', message: 'A ClickUp timer is already running on “Other task”.' } }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Stop other timer'), text)
    assert.ok(text.includes('ClickUp allows one running timer'), text)
    assert.ok(text.includes('Elsewhere'), text)
    assert.equal(view.find({ text: 'Start timer' } as never), null)
  })

  test('an Orca start answer timeout is a still-running warning rather than a false failure', async () => {
    const host = mockHost({
      requests: requests({
        'orca.start': () => {
          throw hostError('timeout', 'The worker did not answer in time.')
        },
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Start devin in Orca' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('still running in the background'), text)
    assert.equal(text.includes('Orca could not finish that action'), false, text)
  })

  test('linked Orca workspaces render live agent state and Open calls orca.open', async () => {
    const host = mockHost({
      requests: requests({
        'orca.links': ok({ [detail.id]: [orcaLink] }),
        'orca.open': ok({ ok: true }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Orca workspaces'), text)
    assert.ok(text.includes('ENG-142 Migrate billing webhooks'), text)
    assert.ok(text.includes('working'), text)
    const linkRequests = callsOf(host, 'orca.links').map((call) => JSON.stringify(call))
    assert.ok(linkRequests.some((call) => call.includes('"includeAgents":true')), linkRequests.join('\n'))
    await view.press({ text: 'Open' } as never)
    assert.equal(callsOf(host, 'orca.open').length, 1)
    assert.ok(JSON.stringify(callsOf(host, 'orca.open')[0]).includes('"workspaceId":"w1"'))
    assert.deepEqual([...view.errors], [])
  })

  test('Start in Orca sends orca.start and inserts the returned workspace link', async () => {
    let started = false
    const host = mockHost({
      requests: requests({
        'orca.start': () => {
          started = true
          return ok({ link: orcaLink, agentStarted: true, agentWarning: null })
        },
        'orca.links': () => ok(started ? { [detail.id]: [orcaLink] } : {}),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Start devin in Orca' } as never)
    assert.equal(callsOf(host, 'orca.start').length, 1)
    assert.ok(JSON.stringify(callsOf(host, 'orca.start')[0]).includes(`"taskId":"${detail.id}"`))
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Orca workspace created and agent started'), text)
    assert.ok(text.includes('Target: Acme app · agent devin'), text)
    assert.ok(text.includes('ENG-142 Migrate billing webhooks'), text)
    assert.deepEqual([...view.errors], [])
  })

  test('multiple Orca projects offer a per-List choice and Start sends the explicit project pair', async () => {
    const second = { id: 'p2', hostId: 'local', name: 'Billing API', path: '/billing', kind: 'git' }
    const multiSettings = { ...orcaSettings, projects: [orcaSettings.projects[0], second] }
    const host = mockHost({
      requests: requests({
        'orca.settings': ok(multiSettings),
        'orca.start': ok({ link: { ...orcaLink, projectId: 'p2', projectName: 'Billing API' }, agentStarted: true, agentWarning: null }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    const before = JSON.stringify(view.tree())
    assert.ok(before.includes('Project for this List'), before)
    await view.select({ label: 'Project for this List' } as never, state.orcaProjectKey('p2', 'local'))
    await view.press({ text: 'Start devin in Orca' } as never)
    const sent = JSON.stringify(callsOf(host, 'orca.start')[0])
    assert.ok(sent.includes('"projectId":"p2"'), sent)
    assert.ok(sent.includes('"projectHostId":"local"'), sent)
    assert.deepEqual([...view.errors], [])
  })

  test('with several projects but no default the detail itself can choose one before Start', async () => {
    const second = { id: 'p2', hostId: 'local', name: 'Billing API', path: '/billing', kind: 'git' }
    const noDefaultSettings = { ...orcaSettings, projects: [orcaSettings.projects[0], second], projectId: null, projectHostId: null }
    const host = mockHost({
      requests: requests({
        'orca.settings': ok(noDefaultSettings),
        'orca.start': ok({ link: { ...orcaLink, projectId: 'p2', projectName: 'Billing API' }, agentStarted: true, agentWarning: null }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    assert.equal(view.find({ text: 'Start devin in Orca' } as never), null)
    assert.ok(JSON.stringify(view.tree()).includes('Project for this List'))
    await view.select({ label: 'Project for this List' } as never, state.orcaProjectKey('p2', 'local'))
    assert.ok(view.find({ text: 'Start devin in Orca' } as never), JSON.stringify(view.tree()))
    await view.press({ text: 'Start devin in Orca' } as never)
    const sent = JSON.stringify(callsOf(host, 'orca.start')[0])
    assert.ok(sent.includes('"projectId":"p2"'), sent)
  })

  test('a remembered per-List project is preselected without sending an explicit override', async () => {
    const second = { id: 'p2', hostId: 'local', name: 'Billing API', path: '/billing', kind: 'git' }
    const rememberedSettings = {
      ...orcaSettings,
      projects: [orcaSettings.projects[0], second],
      projectByList: { 'L-api': { projectId: 'p2', projectHostId: 'local' } }
    }
    const host = mockHost({
      requests: requests({
        'orca.settings': ok(rememberedSettings),
        'orca.start': ok({ link: orcaLink, agentStarted: true, agentWarning: null }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    const text = JSON.stringify(view.tree())
    const encodedChoice = JSON.stringify(state.orcaProjectKey('p2', 'local')).slice(1, -1)
    assert.ok(text.includes(encodedChoice), text)
    await view.press({ text: 'Start devin in Orca' } as never)
    const sent = JSON.stringify(callsOf(host, 'orca.start')[0])
    assert.ok(!sent.includes('"projectId"'), sent)
  })

  test('a stale Orca links response cannot overwrite a newer refresh', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    let raceCalls = 0
    const host = mockHost({
      requests: requests({
        'orca.links': (input: { taskIds: string[] }) => {
          if (!input.taskIds.includes('race-task')) return ok({})
          raceCalls++
          return raceCalls === 1 ? first.promise : second.promise
        }
      })
    })
    await mount(panel, { host })
    const stale = actions.loadOrcaLinks(['race-task'])
    const fresh = actions.loadOrcaLinks(['race-task'], { refresh: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(raceCalls, 2)
    second.resolve(ok({ 'race-task': [orcaLink] }))
    await fresh
    first.resolve(ok({}))
    await stale
    const entry = read(state.orcaLinks)['race-task']
    assert.equal(entry?.loading, false)
    assert.equal(entry?.links.length, 1)
    assert.equal(entry?.links[0]?.workspaceId, 'w1')
  })

  test('an aggregate links reload keeps agent rows but marks them stale for the next detail open', async () => {
    let enrichedCalls = 0
    const host = mockHost({
      requests: requests({
        'orca.links': (input: { taskIds: string[]; includeAgents?: boolean }) => {
          if (!input.taskIds.includes('race-task')) return ok({})
          if (input.includeAgents === true) {
            enrichedCalls++
            return ok({ 'race-task': [orcaLink] })
          }
          return ok({ 'race-task': [{ ...orcaLink, agents: [] }] })
        }
      })
    })
    await mount(panel, { host })
    await actions.loadOrcaLinks(['race-task'], { includeAgents: true })
    assert.equal(read(state.orcaLinks)['race-task']?.agentsLoaded, true)
    assert.equal(read(state.orcaLinks)['race-task']?.links[0]?.agents.length, 1)

    await actions.loadOrcaLinks(['race-task'], { refresh: true })
    assert.equal(read(state.orcaLinks)['race-task']?.links[0]?.agents.length, 1)
    assert.equal(read(state.orcaLinks)['race-task']?.agentsLoaded, false)

    await actions.loadOrcaLinks(['race-task'], { includeAgents: true })
    assert.equal(enrichedCalls, 2)
    assert.equal(read(state.orcaLinks)['race-task']?.agentsLoaded, true)
  })

  test('without a configured Git project the section explains setup and can open Settings', async () => {
    const host = mockHost({
      requests: requests({
        'orca.settings': ok({ ...orcaSettings, projectId: null, projectHostId: null }),
        'tasks.comments': ok({ comments: [], next: null })
      })
    })
    const view = await mount(panel, { host })
    await openDetail(view)
    await view.press({ text: 'Open settings' } as never)
    const text = JSON.stringify(view.tree())
    assert.ok(text.includes('Orca workspace'), text)
    assert.ok(text.includes('Default project for task workspaces'), text)
    assert.ok(text.includes('No default project'), text)
    assert.deepEqual([...view.errors], [])
  })
})
