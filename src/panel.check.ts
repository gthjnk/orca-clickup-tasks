// `orca plugin check` renders the panel once per scenario with the real worker on a mock host.
// Seeds are what the worker reads from storage and secrets; no scenario reaches ClickUp.
import { defineCheck } from 'orca/testing'
import type { JsonValue } from 'orca'
import { checkChildren, checkComments, checkDetail, checkPage, checkSpaces, checkStatuses, checkTasks } from './panel/check-fixtures'

/** Plain JSON copy: storage seeds are JsonValue, the model types have no index signature. */
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue
const tasksJson = json(checkTasks)
const now = Date.now()

const orcaSettingsJson = json({
  projects: [{ id: 'p1', hostId: 'local', name: 'Acme app', path: '/acme', kind: 'git' }],
  projectId: 'p1',
  projectHostId: 'local',
  agent: 'devin',
  projectByList: {},
  truncated: false
})

const runningTimerJson = json({
  id: 'time1',
  taskId: checkDetail.id,
  taskName: checkDetail.name,
  startedAt: now - 47 * 60_000,
  durationMs: -47 * 60_000,
  description: null
})

const orcaStoredLinkJson = json({
  taskId: checkDetail.id,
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
  createdAt: now - 2 * 60 * 60_000
})

const orcaLinkJson = json({
  ...JSON.parse(JSON.stringify(orcaStoredLinkJson)),
  exists: true,
  workspaceState: 'working',
  agents: [{ terminalId: 'term1', title: 'Devin', agent: 'devin', state: 'working', stateStartedAt: now - 12 * 60_000 }]
})

/** Detail views load these integrations beside the task. They are worker answers here so checks never reach ClickUp. */
const detailIntegrationRequests = {
  'time.current': { ok: true, value: null },
  'orca.links': { ok: true, value: {} },
  'orca.settings': { ok: true, value: orcaSettingsJson }
}

const connected = {
  results: { 'secrets.protection': { status: 'os-keyring' } },
  secrets: { 'clickup.token': 'pk_check' },
  storage: {
    'auth.profile': { user: { id: 'u1', name: 'Linh N.' }, teams: [{ id: 't1', name: 'Acme Engineering' }] },
    'prefs.userId': 'u1',
    'prefs.teamId': 't1'
  }
}

export default defineCheck({
  disconnected: { results: { 'secrets.protection': { status: 'os-keyring' } } },
  noKeychain: { results: { 'secrets.protection': { status: 'unavailable' } } },
  tasks: {
    ...connected,
    storage: { ...connected.storage, 'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: tasksJson } }
  },
  // My tasks with a preset and a priority on, as restored from the persisted filter. `filtersOpen` is not
  // persisted, so a check cannot open the box: this renders the closed summary line and the active
  // Filters button; the open box is covered by views.test.tsx.
  filtersOpen: {
    ...connected,
    persisted: { plugin: { filter: { query: '', listId: '', presets: ['no-estimate'], priority: 'high', due: 'any', sort: 'default' } } },
    storage: { ...connected.storage, 'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: tasksJson } }
  },
  // My tasks badges a linked Orca workspace from the aggregate workspace state; no per-agent fan-out.
  tasksOrcaLinked: {
    ...connected,
    results: {
      ...connected.results,
      'workspace.list': {
        workspaces: [
          { id: 'w1', kind: 'worktree', name: 'ENG-142 Migrate billing webhooks', projectId: 'p1', path: '/acme/w1', branch: 'eng-142-migrate-billing-webhooks', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: now } }
        ],
        truncated: false
      }
    },
    storage: {
      ...connected.storage,
      'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: tasksJson },
      'orca.links': { [checkDetail.id]: [orcaStoredLinkJson] }
    }
  },
  emptyTasks: {
    ...connected,
    storage: { ...connected.storage, 'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: [] } }
  },
  // Spaces and one Space's children come from the worker cache; the Space is open from the last run.
  browseTree: {
    ...connected,
    persisted: { plugin: { activeTab: 'browse', browseExpanded: ['space:sp1', 'folder:f1'] } },
    storage: {
      ...connected.storage,
      'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: tasksJson },
      'cache.spaces': { teamId: 't1', fetchedAt: now, spaces: json(checkSpaces) },
      'cache.children': { sp1: { fetchedAt: now, children: json(checkChildren) } }
    }
  },
  // A List's tasks always come from ClickUp, so this scenario answers browse.tasks itself.
  browseList: {
    ...connected,
    persisted: {
      plugin: {
        activeTab: 'browse',
        browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App › Sprints' }, includeClosed: false }
      }
    },
    requests: {
      'browse.tasks': { ok: true, value: json(checkPage) },
      'tasks.list': { ok: true, value: { tasks: json(checkTasks), fetchedAt: now, stale: false } }
    } as never
  },
  // Browse with filters on, as restored from the persisted atom.
  browseFiltersOpen: {
    ...connected,
    persisted: {
      plugin: {
        activeTab: 'browse',
        browseSelection: { list: { id: 'L-web', name: 'Sprint 42', breadcrumb: 'Web App › Sprints' }, includeClosed: false },
        browseFilter: { query: '', listId: '', presets: ['no-estimate'], priority: 'high', due: 'any', sort: 'due' }
      }
    },
    requests: {
      'browse.tasks': { ok: true, value: json(checkPage) },
      'tasks.list': { ok: true, value: { tasks: json(checkTasks), fetchedAt: now, stale: false } }
    } as never
  },
  settingsTab: {
    ...connected,
    persisted: { plugin: { activeTab: 'settings' } },
    requests: {
      'orca.settings': { ok: true, value: orcaSettingsJson },
      'tasks.list': { ok: true, value: { tasks: json(checkTasks), fetchedAt: now, stale: false } }
    } as never
  },
  // 8a: title mid-edit (persisted editing state for the open task).
  detailEditingTitle: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'name', draft: 'Rename the webhooks migration', error: null }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8a: description editor on the Write tab (toolbar + Textarea).
  detailDescriptionWrite: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'description', draft: '## Plan\n\n- one\n- **two**', error: null },
        descriptionTab: 'write'
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8a: the same editor on the Preview tab (Markdown of the draft).
  detailDescriptionPreview: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'description', draft: '## Plan\n\n- one\n- **two**', error: null },
        descriptionTab: 'preview'
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8a: assignee picker open over cached Workspace members.
  detailAssigneePicker: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        picker: { taskId: checkDetail.id, kind: 'assignees', query: 'sa' }
      }
    },
    storage: {
      ...connected.storage,
      'cache.members': { teamId: 't1', fetchedAt: now, members: json([{ id: 'u1', name: 'Linh Nguyen', initials: 'LN' }, { id: 'u2', name: 'Sam Reyes', initials: 'SR' }]) }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8a: fields ClickUp refused stay read-only ("No permission in ClickUp").
  detailLockedField: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        locked: { [checkDetail.id]: ['priority', 'dueDate'] }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8a: a date input that failed to parse shows its error line.
  detailDateInvalid: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'dueDate', draft: 'friday', error: 'Try 2026-08-01, today, tomorrow, +7d or +2w.' }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: [], next: null } }
    } as never
  },
  // 8b: renaming a checklist inline.
  detailChecklistRename: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'checklistName', key: 'cl1', draft: 'Ship steps', error: null }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // 8b: the comment composer with the mention picker open over cached members.
  detailCommentMention: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        picker: { taskId: checkDetail.id, kind: 'mention', query: '' }
      }
    },
    storage: {
      ...connected.storage,
      'cache.members': { teamId: 't1', fetchedAt: now, members: json([{ id: 'u1', name: 'Linh Nguyen', initials: 'LN' }, { id: 'u2', name: 'Sam Reyes', initials: 'SR' }]) }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // 8b: an open thread with the inline reply composer under it.
  detailReplyComposer: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        replies: { c2: { open: true, loading: false, items: json([checkComments[0]!]), error: null } }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // 8b: editing one's own comment (author id = the signed-in user u1).
  detailCommentEdit: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        editing: { taskId: checkDetail.id, field: 'commentEdit', key: 'c2', draft: 'Can we keep v1 alive until Friday, please?', error: null }
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // 8b: a delete button after its first press ("Sure?").
  detailDeleteConfirm: {
    ...connected,
    persisted: {
      plugin: {
        screen: { name: 'detail', taskId: checkDetail.id, backTo: null },
        confirm: 'comment:c2'
      }
    },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // A running ClickUp timer on this task: elapsed time renders locally without polling.
  detailTimerRunning: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'time.current': { ok: true, value: runningTimerJson },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // ClickUp allows one running timer; when it belongs elsewhere this task offers no silent switch.
  detailTimerOther: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'time.current': { ok: true, value: json({ ...JSON.parse(JSON.stringify(runningTimerJson)), taskId: 'other-task', taskName: 'Customer escalation' }) },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // A task already linked to an Orca worktree with a working agent.
  detailOrcaLinked: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'orca.links': { ok: true, value: { [checkDetail.id]: [orcaLinkJson] } },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // A linked worktree deleted in Orca remains visible as removed history instead of disappearing.
  detailOrcaRemoved: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'orca.links': { ok: true, value: { [checkDetail.id]: [json({ ...JSON.parse(JSON.stringify(orcaLinkJson)), exists: false, workspaceState: null, agents: [] })] } },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // A truncated workspace list cannot prove absence; the link stays openable but honestly unknown.
  detailOrcaUnknown: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'orca.links': { ok: true, value: { [checkDetail.id]: [json({ ...JSON.parse(JSON.stringify(orcaLinkJson)), exists: null, workspaceState: null, agents: [] })] } },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // Multiple Git projects: the detail offers a project choice and preselects the one remembered for this List.
  detailOrcaProjectChoice: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'orca.settings': {
        ok: true,
        value: json({
          ...JSON.parse(JSON.stringify(orcaSettingsJson)),
          projects: [
            { id: 'p1', hostId: 'local', name: 'Acme app', path: '/acme', kind: 'git' },
            { id: 'p2', hostId: 'local', name: 'Billing API', path: '/billing', kind: 'git' }
          ],
          projectByList: { 'L-api': { projectId: 'p2', projectHostId: 'local' } }
        })
      },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  // First-run execution setup: no Git project chosen yet.
  detailOrcaSetup: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'orca.settings': { ok: true, value: json({ ...JSON.parse(JSON.stringify(orcaSettingsJson)), projectId: null, projectHostId: null }) },
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } }
    } as never
  },
  richDetail: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      ...detailIntegrationRequests,
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: { start: 1, startId: 'c3' } } }
    } as never
  },
  // v0.3 F1: partial results state with Load more action.
  partialTasks: {
    ...connected,
    requests: {
      'tasks.list': {
        ok: true,
        value: {
          tasks: tasksJson,
          fetchedAt: now,
          stale: false,
          truncated: true,
          loadedPages: 5,
          loadedTaskCount: 6,
          nextPage: 5
        }
      }
    } as never
  },
  // v0.3 F7: saved views restored from plugin storage.
  savedViews: {
    ...connected,
    persisted: {
      plugin: {
        savedViewsOpen: true,
        taskGroupBy: 'priority',
        savedViews: [
          {
            id: 'v1',
            name: 'High priority focus',
            filter: { query: '', listId: '', presets: [], priority: 'high', due: 'any', sort: 'due' },
            groupBy: 'priority',
            createdAt: now
          }
        ]
      }
    },
    storage: { ...connected.storage, 'cache.tasks': { teamId: 't1', fetchedAt: now, tasks: tasksJson } }
  },
  // v0.3 F3/F4/F5: detail view with custom fields, time entries, and workspace lifecycle.
  v03Detail: {
    ...connected,
    persisted: { plugin: { screen: { name: 'detail', taskId: checkDetail.id, backTo: null } } },
    requests: {
      'tasks.get': { ok: true, value: json(checkDetail) },
      'tasks.statuses': { ok: true, value: json(checkStatuses) },
      'tasks.comments': { ok: true, value: { comments: json(checkComments), next: null } },
      'customFields.list': {
        ok: true,
        value: json([
          { definition: { id: 'cf1', name: 'Feature flag', type: 'checkbox', readOnly: false }, value: true },
          { definition: { id: 'cf2', name: 'Computed score', type: 'unsupported', readOnly: true, reason: 'Formula field.' }, value: '9' }
        ])
      },
      'time.entries': {
        ok: true,
        value: json({ taskId: checkDetail.id, entries: [], page: 0, lastPage: true })
      },
      'workspace.lifecycle': {
        ok: true,
        value: json({
          taskId: checkDetail.id,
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
        })
      }
    } as never
  }
})
