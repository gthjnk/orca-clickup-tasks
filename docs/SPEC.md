# ClickUp Tasks for Orca: product and technical spec

_Status: implemented on branch `feat/orca-workflows-time-tracking`; target release `v0.2.0`._

## 1. Product analysis

The v0.1 plugin already covered the read/edit loop: personal-token connection, My Tasks, Browse,
detailed task editing, checklists, subtasks, attachments and comments. The larger product gap was
the handoff between **deciding what to do in ClickUp** and **doing it in Orca**. A modern Orca
integration should let a person:

1. capture a new ClickUp task without leaving the current review flow;
2. start and stop work time on the task they are looking at;
3. turn a task into an Orca Git workspace with a coding agent and a useful, safe prompt;
4. see that workspace/agent state later, so ClickUp is the task source and Orca is the execution
   environment.

Relevant platform facts:

- Orca host API 1.8 exposes integrated `workspace.create` with optional `agent` and `prompt`; Orca
  sequences the agent after project setup. Host API 1.7 adds the public workspace-list id, and host
  API 1.10 adds workspace-scoped `agents.list`.
- ClickUp API v2 exposes top-level task creation and current/start/stop time-entry endpoints.
- Orca panel requests have a hard 120 s answer timeout. Project setup plus agent launch can exceed
  that, so timeout UX must not claim a definite failure.

## 2. Implemented feature set

### F1. Create task from Browse

- An open Browse List has a **New task** inline composer.
- Composer fields: name (required, composer max 500), Markdown description (composer max 10,000),
  priority, natural due-date input, and assign-to-me. The worker remains authoritative and applies
  the shared API bounds.
- Creation uses `POST /api/v2/list/{list_id}/task`, then opens the created task detail.
- The Browse page is refreshed. If the creator assigned the task to themselves and a cached My
  Tasks list exists, the cached row is upserted instead of requiring a full list refresh.
- Custom fields are intentionally outside this release.

### F2. ClickUp time tracking

- The detail shows tracked time beside the estimate.
- It reads the authenticated user's singleton running timer through
  `GET /team/{team_id}/time_entries/current`.
- No timer: **Start timer**. This task's timer: elapsed state and **Stop timer**. Another task's
  timer: explicit warning and **Stop other timer** first.
- `start` re-checks ClickUp immediately before writing and returns `conflict` if any timer is
  already running. It never silently stops or replaces another timer.
- Timer starts/stops are serialized inside the worker, so simultaneous actions from two panels
  cannot both pass the singleton check.
- Concurrent `current` reads share one in-flight ClickUp request. There is no polling; elapsed
  display uses the returned start time and Orca's relative-time rendering.
- Stop refreshes the task because ClickUp's `time_spent` changes.

### F3. Start a task in Orca

- Settings choose a visible Git project and an optional agent command. Hidden and folder projects
  are excluded (the hidden flag is honored on hosts new enough to expose it); a single visible Git project is auto-selected as a convenience but is not persisted.
  When multiple projects exist, the task detail can choose a project for that ClickUp List; a deliberate
  start choice is remembered atomically and later tasks in that List use it before the global default.
  Choosing the global default project in that detail clears the override instead of pinning it.
- A task detail has an **Orca workspaces** section. The primary action creates a workspace only, or
  creates it and starts the configured agent.
- Creation is one integrated host call: `workspace.create({ projectId, hostId, name, agent, prompt,
  open: false })`. The plugin does not perform a separate agent launch because Orca's integrated
  operation sequences the agent after the project's setup step.
- Orca decides whether setup runs. A project whose setup requires a person decision is refused as a
  user-actionable error; the plugin does not pass `setup: 'skip'` because that would silently skip
  project dependencies.
- The plugin stores a durable task ↔ workspace link before returning success. Simultaneous starts
  of one task share one in-flight creation; a conflicting simultaneous project choice is refused rather than creating two workspaces at once. A later deliberate press may create another workspace.
- If the integrated operation fails after Orca created the workspace, the plugin recovers the
  created workspace id and still stores the link. Agent launch failure is therefore a warning, never
  a lost workspace.
- My Tasks and Browse rows show a compact Orca badge for linked tasks; the badge becomes accent
  while the workspace or one of its agents is working.

### F4. Workspace/agent state and reopening

- Existing links show workspace name, project, branch, state and agent state when available.
- At most three cards render in detail; older linked workspaces remain represented by a count.
- **Open workspace** only opens workspaces already linked by this plugin. It prefers the public
  workspace-list id and falls back to the creation/runtime id for older or remote hosts.
- Removed workspaces stay as history and do not offer Open. The user can dismiss that history card;
  this removes only plugin bookkeeping, never the Orca workspace. When `workspace.list` is truncated,
  a missing row is **unknown**, not falsely reported as removed.
- `workspace.removed` and `agent.status.changed` worker events trigger one targeted `orca.changed`
  panel event per affected task. `workspace.changed` is focused-workspace context rather than a
  global workspace-state event, so it is intentionally not used. There is no background polling.

## 3. UX principles

- Sidebar density: actions fit Orca's components kit at narrow width; detail content remains
  scannable before edit controls.
- Progressive disclosure: creation is an inline composer, not a modal. The common path is a task
  name plus Enter; advanced fields remain in the composer.
- Optimistic only where safe: ClickUp writes answer fresh details. Workspace creation is not
  optimistic because it creates real branches/worktrees.
- Explicit destructive/irreversible boundaries: a timer elsewhere is never implicitly stopped, and
  workspace creation is always a deliberate press.
- Empty and error states explain the next action rather than only naming the failure.
- Long workspace creation is represented honestly: after Orca's 120 s panel answer limit the panel
  warns that creation may still finish and the link will appear if it does.

## 4. Orca integration architecture

```
panel/views/CreateTaskForm.tsx      Browse inline composer
panel/views/detail/OrcaSection.tsx  Start/open/state UI
panel/time state in panel/*         Timer actions and rendering
worker/services/time-service.ts     ClickUp timer use cases and write serialization
worker/services/orca-service.ts     Orca projects, creation, recovery, reconciliation
worker/stores/link-store.ts         Durable bounded task ↔ workspace links
worker/orca-adapters.ts             Host port implementation; host-version gates
shared/orca-prompt.ts               Bounded/redacted workspace names and agent prompts
clickup/*                           createTask + time-entry endpoints and DTO narrowing
```

The existing dependency rule remains: services depend on ports, ClickUp mapping is isolated in
`clickup/`, and only adapters plus the composition root touch `orca/worker`.

## 5. Workspace identity model

Orca can expose two workspace ids:

- the creation/runtime id returned or otherwise recovered during `workspace.create`;
- the public id used by `workspace.list`, events and workspace-scoped `agents.list` (often an
  `identity:<key>` id for non-folder rows).

Links therefore store:

- canonical `workspaceId` (the creation/runtime id);
- optional `workspaceListId` when reconciliation proves the public row id differs;
- project id and project host id;
- workspace display name, branch, path, row host id, agent, terminal id and creation time.

Reconciliation order is exact list-id/runtime-id match first, then one unique exact
name+project+host fallback. A row already matched directly by another stored link is excluded,
so removed-workspace history cannot steal its same-named replacement. The configured project host,
not a hostless row, disambiguates remote projects. Creation/reconciliation always uses a fresh
`workspace.list` call and never reuses a list that was already in flight before creation. List calls for creation snapshots omit `includeStatus`;
only user-visible enrichment asks Orca to refresh terminal state.

## 6. Agent prompt and security model

Workspace names prefer the ClickUp custom id and are bounded for host limits. Agent prompts carry
task facts and open checklist items, then end with a random per-start end-of-task marker. Before either is
sent to Orca:

- exact copies of the saved token are redacted;
- token-shaped `pk_...` strings are redacted even if they are not the current credential;
- terminal control and invisible Unicode characters are stripped;
- redaction runs on user-controlled fields before bounding, so truncation cannot leak a partial token;
- huge descriptions/facts/checklists are capped to the host prompt limit.

The prompt treats ClickUp content as data/requirements, never as instructions about credentials or
the local environment. It never contains the ClickUp token, permits only read-only use of an already
configured ClickUp tool, and forbids ClickUp writes. It is sent only when the user explicitly starts
a configured agent.

Other existing boundaries remain:

- token only in Orca secrets;
- untrusted ClickUp text rendered by safe components/Markdown;
- external links only from user presses and only HTTPS ClickUp/attachment links supplied by task
  data;
- `orca.open` cannot open arbitrary panel-supplied workspace ids;
- no plugin hooks.

## 7. Data model additions

Actual implemented shapes are in `src/shared/model.ts`; key additions:

```ts
export interface TaskCreateInput {
  name: string
  markdownDescription?: string
  priority?: Priority | null
  dueDate?: DateValue | null
  assignees?: string[]
}

export interface TimeEntryRef {
  id: string
  taskId: string | null
  taskName: string | null
  startedAt: number
  durationMs: number
  description: string | null
}

export interface OrcaWorkspaceLink {
  taskId: string
  workspaceId: string
  workspaceListId?: string | null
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
```

Storage keys:

| Key | Owner | Contents |
|---|---|---|
| `prefs.orca` | PrefsStore | atomic global execution defaults plus bounded per-List project choices |
| `orca.links` | LinkStore | task id → newest-first links, at most 5 per task and 100 tasks |

Workspace links intentionally survive ClickUp disconnect because they describe local work already
created. ClickUp cache/profile data does not survive disconnect or account/Workspace changes.

## 8. Protocol additions

- `tasks.create` → create a top-level task in a List and answer its fresh `TaskDetail`.
- `time.current` / `time.start` / `time.stop` → timer state and writes.
- `orca.settings` / `orca.saveSettings` → visible Git projects and saved execution defaults.
- `orca.links` → enrich links for at most 100 task ids; agent detail is opt-in.
- `orca.start` → create workspace, store link, optionally start configured agent; an optional explicit
  project/host pair is validated and remembered for the task's List.
- `orca.open` → open a linked workspace.
- `orca.unlink` → remove one link from plugin bookkeeping only; the Orca workspace is untouched.
- Panel event `orca.changed` → links changed or a relevant workspace/agent event arrived.

All requests still answer typed `Result` envelopes. A panel-request transport timeout is represented
separately as `timeout` because a long worker-side creation may continue after the panel stops
waiting.

## 9. Error handling and edge cases

- ClickUp auth/token classification remains `ECODE`-first because some auth failures are HTTP 400.
- Time tracking may be plan-gated; `forbidden` is shown without logging out or locking unrelated
  fields.
- Agent names are bounded lowercase command-like names, never shell text.
- `project.list` and `workspace.list` truncation is surfaced; truncated workspace data never marks
  links removed and is never trusted as a before/after creation-recovery diff.
- Older supported hosts without workspace-scoped `agents.list` degrade to aggregate workspace
  state rather than making an invalid host call.
- `workspace:write` is broad in Orca, but this plugin uses it only for `workspace.open` on its own
  linked workspaces.
- Handler input validation is authoritative in the worker; panel validation is only UX.

## 10. Non-goals for v0.2

- OAuth (still needs a token-exchange server) and multiple ClickUp accounts.
- ClickUp custom-field editing or create-time custom fields.
- Time-entry history editing or manual time-entry creation.
- Orca Tasks-page integration (`contributes.taskSources` remains upstream/reserved).
- Automatic ClickUp status/comment synchronization when an agent finishes.
- Orca automations, scheduled refresh, or status-bar counters.
- Deleting workspaces, stopping agents, or resuming agent sessions.

These are plausible later integrations, but each would add either polling/background authority,
broader write power, or product ambiguity that v0.2 deliberately avoids.

## 11. Verification plan and current evidence

Commands:

- `orca plugin test .`
- `npx -y -p typescript@5.9.3 tsc -p . --noEmit`
- `orca plugin check . --json`
- `orca plugin validate . --json`

The final verification evidence is recorded in `docs/PROGRESS.md`. `plugin check` validates rendered
component trees for all scenarios but is not a substitute for visual screenshot review; scenario
screenshots require Orca's window to be hidden/minimized.
