# ClickUp Tasks for Orca: product and technical spec

_Status: living document. Scope below is the implementation target for branch `feat/orca-workflows-time-tracking`._

## 1. Product analysis

The plugin already covers the read/edit loop well: personal-token connection, My Tasks, Browse,
detailed task editing, checklists, subtasks, attachments and comments. The largest product gap is
not more field editing; it is the handoff between **deciding what to do in ClickUp** and **doing it
in Orca**. A modern Orca integration should let a person:

1. capture a new ClickUp task without leaving the current review flow;
2. start and stop work time on the task they are looking at;
3. turn a task into an Orca workspace with a coding agent and a useful prompt;
4. see that workspace/agent state later, so ClickUp becomes the task source and Orca becomes the
   execution environment.

Orca host API 1.8+ now exposes the missing primitives as audited capabilities: `project.list`,
`workspace.list`, `workspace.create`, `workspace.open`, `agent.launch` and `agents.list`. ClickUp API
v2 exposes task creation and time tracking (`time_entries/current|start|stop`).

## 2. Goals for this implementation

### G1. Create task from Browse

- In an open Browse List, a **New task** action opens a compact inline composer.
- Fields in v1: name (required), Markdown description, priority, due date, assign-to-me.
- Creation uses `POST /api/v2/list/{list_id}/task` and opens the created task detail on success.
- The Browse page is refreshed so the new row appears. No custom fields in v1.

### G2. Time tracking in the task detail

- The detail shows tracked time beside the existing estimate.
- It reads the authenticated user's running timer through
  `GET /team/{team_id}/time_entries/current`.
- If no timer runs: **Start timer**. If this task's timer runs: elapsed time and **Stop timer**.
- If another task's timer runs: make that explicit and require an explicit stop first; never
  silently stop or overwrite another timer.
- Stop refreshes the task because ClickUp's `time_spent` changes.

### G3. Start a task in Orca

- A task detail has an **Orca workspace** section.
- Settings choose a default Git project and optional agent command (blank = create the workspace
  only). Projects come from `project.list`; hidden and folder projects are excluded.
- **Start in Orca** creates a workspace with `workspace.create`, stores a durable task ↔ workspace
  link in plugin storage, then launches the configured agent separately with `agent.launch` and a
  generated prompt. Separating creation and launch means an agent failure never loses the workspace.
- The generated prompt includes the task id/custom id, URL, location, status, priority, due date,
  Markdown description and open checklist items. It asks the agent to implement the task in the
  created repository workspace and report back; it does not give the agent the ClickUp token.
- Existing links show workspace name, branch, project, live workspace/agent state, elapsed status
  time where available, and an **Open workspace** action. Multiple attempts are kept newest-first.
- My Tasks and Browse rows can show a small Orca badge when a linked workspace exists.

### G4. Freshness and least privilege

- No background polling is added. Orca workspace state is read when the relevant screen loads or
  when Orca emits `workspace.removed` / `agent.status.changed` to the worker.
- New capabilities are requested only because they map directly to user-visible actions:
  `workspace:read`, `workspace:write`, `workspace:create`, `agent:read`, `agent:launch`.
- Existing constraints remain: token only in secrets, untrusted ClickUp text rendered safely,
  Result envelopes across `plugin.request`, no npm runtime dependencies.

## 3. UX principles

- Sidebar density: every action must fit Orca's components kit and remain useful at narrow width.
- Progressive disclosure: creation is an inline composer, not a modal; advanced fields stay inside
  the composer and the common path is just a name plus Enter.
- Optimistic only where safe: ClickUp writes already answer fresh details. Workspace creation is not
  optimistic because it creates real branches/worktrees.
- Explicit destructive/irreversible boundaries: starting a timer is reversible, but stopping another
  timer is never implicit. Creating a workspace is explicit and its result is visible immediately.
- Empty and error states explain the next action, not just the failure.

## 4. Architecture changes

```
panel/views/CreateTaskForm.tsx      Browse inline composer
panel/views/detail/OrcaSection.tsx  Start/open Orca workspace UI
panel/time.ts                       Timer actions/state helpers
worker/services/time-service.ts     ClickUp timer use cases
worker/services/orca-service.ts     Orca projects/workspaces/agents use cases
worker/stores/link-store.ts         Durable task ↔ Orca workspace links
worker/orca-adapters.ts             Adds the host-port implementation for Orca host APIs
clickup/*                           Adds createTask + time-entry endpoints and DTO narrowing
```

Dependency rules stay as documented in `docs/ARCHITECTURE.md`: services depend on ports, ClickUp
mapping is isolated in `clickup/`, and only adapters/composition root touch `orca/worker`.

## 5. Data model additions

```ts
export interface TaskCreateInput {
  listId: string
  name: string
  markdownDescription?: string
  priority?: Priority | null
  dueDate?: DateValue | null
  assignToMe?: boolean
}

export interface TimeEntryRef {
  id: string
  taskId: string | null
  taskName: string | null
  startedAt: number
  durationMs: number
  description: string | null
}

export interface OrcaProjectRef {
  id: string
  hostId: string | null
  name: string
  path: string
  kind: 'git' | 'folder'
}

export interface OrcaWorkspaceLink {
  taskId: string
  workspaceId: string
  projectId: string
  projectHostId: string | null
  projectName: string
  workspaceName: string
  branch: string | null
  path: string | null
  hostId: string | null
  agent: string | null
  terminalId: string | null
  createdAt: number
}

export interface OrcaWorkspaceLinkState extends OrcaWorkspaceLink {
  exists: boolean
  workspaceState: 'working' | 'permission' | 'done' | 'active' | 'inactive' | null
  agents: { agent: string | null; title: string | null; state: 'working' | 'blocked' | 'waiting' | 'done'; stateStartedAt: number }[]
}
```

Storage keys:

| Key | Owner | Contents |
|---|---|---|
| `prefs.orca.projectId` / `prefs.orca.projectHostId` / `prefs.orca.agent` | PrefsStore | default execution target |
| `orca.links` | LinkStore | record of task id → newest-first workspace links (bounded) |

## 6. Protocol additions

- `tasks.create` → creates a top-level task in a List and answers its fresh `TaskDetail`.
- `time.current` / `time.start` / `time.stop` → timer state and writes.
- `orca.settings` / `orca.saveSettings` → list projects and save the default execution target.
- `orca.links` → enrich stored links for task ids with live workspace/agent state.
- `orca.start` → create workspace, store link, optionally launch configured agent.
- `orca.open` → open a linked workspace.
- Panel event `orca.changed` → links changed or a relevant workspace/agent event arrived.

## 7. Error handling and edge cases

- ClickUp returns `400` for some auth/token cases; keep existing `ECODE` classification.
- Time tracking may be plan-gated or refuse taskless entries: surface `forbidden` without logging
  out or locking unrelated fields.
- A running timer is a singleton per user. `time.start` re-checks and answers `conflict` if one
  appeared since the panel loaded.
- `workspace.create` is only offered for Git projects. Folder projects are shown disabled/absent.
- Agent launch is best-effort after workspace creation: the workspace link is stored first, and the
  result reports a launch warning rather than pretending the whole operation failed.
- A missing workspace is not deleted from storage: show it as removed so the history remains
  understandable, and disable Open.
- Host calls are capability-checked by Orca. Tests use the same capabilities as the manifest.

## 8. Non-goals for this branch

- OAuth (still needs a token-exchange server); multiple ClickUp accounts.
- ClickUp custom-field editing/create-time custom fields.
- Time-entry history editing or manual time-entry creation.
- Orca Tasks page integration (`contributes.taskSources` remains upstream/reserved).
- Status-bar counters or scheduled automations. These are plausible later but would add polling or
  broad automation permissions; this branch intentionally avoids both.
- Deleting workspaces or stopping agents from the plugin.

## 9. Verification plan

- `orca plugin test .`
- `npx -y -p typescript@5.9.3 tsc -p . --noEmit`
- `orca plugin check . --json`
- `orca plugin validate . --json`
- Add unit tests for ClickUp request bodies/mappers, services, stores, handlers validation, panel
  flows and check scenarios for the new UI.
