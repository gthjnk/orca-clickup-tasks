# ClickUp Tasks for Orca: architecture

Current target: Orca `>=1.4.259` (host API 1.8 workspace creation), with host API 1.10 features
used opportunistically. Release line: `v0.2.0`.

## 1. Goal and scope

A sidebar panel in Orca that lists the ClickUp tasks assigned to the connected user and browses any
List of the selected ClickUp Workspace. The detail view edits the task in place and now closes the
execution loop:

- create top-level ClickUp tasks from an open Browse List;
- start/stop the user's current ClickUp timer;
- create a linked Orca Git worktree and optionally start a configured coding agent;
- reopen linked workspaces and inspect workspace/agent state without polling.

Not in v0.2: OAuth, multiple ClickUp accounts, custom fields, manual/historical time entries, Orca
Tasks-page integration, automations, automatic ClickUp synchronization after agent completion,
workspace deletion, agent stopping, and agent resume.

## 2. Facts this design rests on

| Fact | Consequence |
|---|---|
| Workers can fetch the internet; panels cannot | All ClickUp API access is in the worker |
| ClickUp can report token/auth failures as HTTP 400 with `ECODE` | Auth classification is `ECODE`-first, not status-only |
| Handler answers are capped at 1 MiB, posts at 256 KiB / 200 per 10 s | List rows stay slim; link reads are bounded |
| Handler error codes do not reliably cross `plugin.request` | Every request answers a `Result<T>` envelope |
| Orca `workspace.create` accepts `agent` + `prompt` and sequences launch after setup | The plugin uses one integrated creation operation, never a racing separate launch |
| Orca can expose different runtime and workspace-list ids | Links store both ids after reconciliation |
| `workspace.list` and `project.list` can truncate | Truncation is surfaced; missing workspace state becomes unknown, not falsely removed |
| Panel requests time out at no more than 120 s | Workspace-start timeout is a “may still be running” warning, not a false failure |
| `agents.list(workspaceId)` needs host API 1.10 | The adapter version-gates it and older hosts show aggregate workspace state |

## 3. Shape

```
┌───────────── Panel (sandboxed, no network) ─────────────┐
│ panel.tsx (router/events) → panel/views/* ← state.ts     │
│                           panel/api.ts ─ plugin.request ─┼──┐
└──────────────────────────────────────────────────────────┘  │ JSON, typed by protocol.ts
┌───────────── Worker (Node, trusted-worker) ──────────────┐  │
│ worker.ts (composition root)                             │  │
│ worker/handlers.ts ◄─────────────────────────────────────┼──┘
│   ├─ services/auth-service.ts                            │
│   ├─ services/task-service.ts ──► tracker/tracker.ts     │
│   ├─ services/edit-service.ts                            │
│   ├─ services/time-service.ts                            │
│   └─ services/orca-service.ts ──► worker/ports.ts        │
│ worker/stores/* ──► KeyValueStore (orca.storage)         │
│ worker/orca-adapters.ts ──► Orca worker host APIs        │
│ clickup/http.ts + clickup-tracker.ts ──► api.clickup.com │
└──────────────────────────────────────────────────────────┘
```

**Dependency rule.** Arrows point inward. `shared/` depends on nothing. `tracker/` depends on
`shared/`. `clickup/` implements `tracker/`. `worker/services` depend on ports and never on
`clickup/` or `orca` directly. Only `worker.ts` and `worker/orca-adapters.ts` touch the Orca worker
API. Only `clickup/http.ts` calls `fetch`.

## 4. Folder layout

```
orca-plugin.json
src/
  protocol.ts              panel <-> worker contract (requests + panel events)
  shared/                  pure JSON/domain modules imported by panel and worker
    model.ts               domain types, including time entries and Orca links
    errors.ts              ErrorCode, PluginError, Result envelope
    edit.ts                date/duration/task-ref parsing for edits and creation
    orca-prompt.ts         bounded/redacted workspace names and agent prompts
    task-filter.ts         filters, presets, sort
    status-pick.ts         subtask checkbox status selection
    display.ts             tones, labels, due text, markdown preview
  tracker/tracker.ts       TaskTracker port
  clickup/                 ClickUp API v2 adapter (worker-only)
    http.ts                fetch, auth header, timeouts, error classification, rate limit
    dto.ts                 raw ClickUp JSON shapes
    mapper.ts              DTO → shared/model
    clickup-tracker.ts     TaskTracker over ClickUpHttp
  worker.ts                manifest main: activate() composition root
  worker/
    ports.ts               storage/secrets/poster/clock plus OrcaHost port
    orca-adapters.ts       ports over OrcaWorkerApi plus host-version gates
    handlers.ts            strict protocol validation → services → Result envelopes
    stores/                cache-store, prefs-store, link-store
    services/              auth, task cache, edit, time tracking, Orca execution
  panel.tsx                panel entry: subscriptions, event routing, screens
  panel/
    state.ts               atoms; persisted filters/screen state where appropriate
    api.ts                 typed plugin.request wrappers and error mapping
    edit.ts                inline edit actions
    settings.ts            Settings tab actions
    views/                 task lists, Browse, detail, creation form, Settings, OrcaSection
  **/*.test.ts(x)          beside the code they test
```

## 5. Data and state

| Data | Owner | Store | Key |
|---|---|---|---|
| ClickUp token | AuthService | secrets (OS keyring) | `clickup.token` |
| User id, selected Workspace | PrefsStore | storage | `prefs.userId`, `prefs.teamId` |
| My tasks (slim) | CacheStore | storage | `cache.tasks` |
| List statuses | CacheStore | storage | `cache.statuses` |
| Spaces / Space children | CacheStore | storage | `cache.spaces`, `cache.children` |
| Orca project + agent defaults and per-List project choices | PrefsStore | storage | `prefs.orca` (one atomic object) |
| Task ↔ workspace links | LinkStore | storage | `orca.links` |
| UI screen, filters, drafts | panel | atoms | keyed atoms; selected filters persist |

The worker restarts on save and when idle, so durable facts live in storage. The panel never reads
worker storage keys directly; it asks the worker, keeping one owner per key.

**Caching and rate limits.** My Tasks is served from cache, marked stale after five minutes, and
explicitly refreshed. Statuses, Spaces and Space children cache for one hour. `tasks.get`, Browse
pages, comments and timer state go to their authoritative source on explicit screen loads/refreshes.
Reads dedupe concurrent identical calls. Nothing polls in the background.

**Orca execution prefs.** `prefs.orca` is one atomic object containing global defaults plus a bounded
per-ClickUp-List project map. Writes are serialized; changing the global default preserves List choices.
Choosing the current global default in a task detail clears that List's override so it follows future
default changes; stale choices pointing at hidden/missing projects are ignored when settings are read.

**Link storage.** `orca.links` is a record of task id to newest-first links, at most five per task
and 100 tasks. Link writes are serialized because add/update operations are read-modify-write.
Links intentionally survive ClickUp disconnect: they describe local work already created. ClickUp
cache/profile data is cleared on disconnect or user/Workspace change.

## 6. Main flows

### Connect and auth invalidation

The panel calls `auth.connect({token})`. AuthService checks OS-keyring protection, verifies the
token and teams, saves the token only after verification, stores user/team prefs, and posts
`auth.changed`. When another request gets `auth_invalid`, the worker invalidates the saved session
and posts `auth.changed`, returning the panel to Connect.

### My Tasks and Browse

The list is cache-first with explicit refresh. Browse loads Spaces lazily, then Space children, then
pages of List tasks. The composer in a selected List calls `tasks.create`; the worker validates the
payload and posts to ClickUp. The panel then refreshes the Browse page and opens the fresh detail;
the worker upserts the cached My Tasks row when the new task is assigned to the connected user.

### Detail editing and comments

Each control writes one field and answers a fresh `TaskDetail`. Text fields include
`expectedUpdatedAt`; the worker re-reads first and returns `conflict` without writing if the task
changed. `forbidden` locks that field read-only. Comments/page cursors and attachments follow the
existing authenticated ClickUp flows.

### Time tracking

`time.current` dedupes concurrent reads. `time.start` is serialized with other timer writes in the
worker, re-reads the authoritative running entry, and refuses with `conflict` if any timer exists.
`time.stop` stops the user's current entry. After stop, the task detail is refreshed because
`time_spent` changed. Elapsed display is derived from `startedAt`; there is no timer polling loop.

### Start in Orca

1. `orca.settings` lists visible non-empty Git projects, excluding folder projects and excluding
   hidden projects on hosts that expose the hidden flag, and exposes the saved/effective project plus agent.
2. `orca.start` validates the task id and optional explicit project/host pair, resolves per-List then
   global project settings, reuses the already loaded task detail when possible, builds a bounded/redacted workspace name and prompt, snapshots the
   project's workspace ids when an agent is requested, and calls one host `workspace.create`.
3. Successful creation is reconciled against a fresh workspace list. The durable link stores the
   creation id plus the public list id when they differ, project/host identity, branch/path, agent
   and terminal id.
4. If creation fails before a workspace exists, the request fails normally. If it fails after the
   workspace exists (classically an agent-launch failure), the adapter/service recovers the created
   id and stores the link (a truncated workspace-list snapshot is never trusted for the fallback diff);
   the answer carries `agentWarning` instead of losing the workspace.
5. A setup-decision refusal is mapped to user-actionable `invalid_input` and deliberately does not
   link a partial/ambiguous workspace.

Simultaneous starts of one task share one in-flight creation; a conflicting simultaneous project
choice is refused rather than creating two workspaces at once. `orca.open` accepts only a workspace
id already present in the plugin's link store; it prefers `workspaceListId`, falling back to the
creation id for older/remote hosts. `orca.unlink` removes only the stored association; it never calls a
workspace mutation.

### State refresh and events

`orca.links` enriches stored links when a list/detail explicitly loads or refreshes. Detail reads
can opt into per-agent state; aggregate list rows do not fan out into per-agent calls. The worker
subscribes to manifest events `workspace.removed` and `agent.status.changed`; events matching either
stored workspace id form post one targeted `orca.changed`. Name-based reconciliation never borrows a
row already direct-linked to another workspace, so same-named replacement workspaces cannot absorb
removed history. The panel then refreshes only affected link state. No timer or workspace polling exists.

## 7. Security

- The ClickUp token lives only in secrets. It is never logged, written to storage, or retained in a
  panel atom after submit.
- Before task text becomes a workspace name or agent prompt, exact token copies and token-shaped
  `pk_...` strings are redacted from user-controlled fields, even if they are not the current credential.
  Because redaction happens before bounding, truncation cannot leak a partial token.
- Prompts and names strip terminal-control/invisible characters and are bounded. The prompt ends
  with a random per-start end marker and frames ClickUp content as data/requirements, not
  instructions about credentials or the environment.
- Task content reaches a coding agent only after an explicit **Start in Orca** press with an agent
  configured.
- External links open only from user presses and only for HTTPS ClickUp/attachment URLs supplied by
  task data.
- Handler validation is authoritative and strict: unknown keys and malformed writes are rejected in
  the worker.
- Capabilities map to user-visible features. `workspace:write` is broad but is used only to open
  plugin-linked workspaces; there are no hooks and no terminal write access.

## 8. Performance and host compatibility

- `workspace.list` creation snapshots omit `includeStatus`; only user-visible enrichment asks Orca
  to refresh terminal/workspace state.
- Concurrent panel link reads share one in-flight list call, but creation/reconciliation always
  takes a fresh post-creation list.
- Agent detail is requested only for open detail views or explicit refreshes, not for every row in
  a 100-task list.
- Host API 1.10's workspace-scoped `agents.list` is version-gated. Older hosts avoid the invalid
  call and use aggregate workspace state.
- The integrated create call can outlive the panel's 120 s answer limit. The panel explains that
  creation may still finish; if it does, the durable link/event path brings it into view.

## 9. Extension points

- **Another tracker**: implement `TaskTracker` in a new adapter and swap the factory in `worker.ts`.
- **Orca task sources** (when upstream support ships): expose TaskService through that contribution
  point without moving ClickUp code into UI.
- **Automations/status sync**: possible later, but should be designed around explicit user consent
  and event-driven Orca primitives rather than polling ClickUp or writing task status silently.

## 10. Testing

- `orca plugin test .` runs the Node test suites under `src/`.
- Pure modules (`shared/`, `clickup/mapper.ts`): input → output tests, including prompt redaction
  and bounding.
- `clickup/http.ts` and `clickup-tracker.ts`: fake `FetchLike` with recorded requests and canned
  responses.
- Stores/services: in-memory ports; concurrency and persistence invariants are covered where silent
  corruption would be costly.
- Worker wiring: `mountWorker` + `mockHost` with the manifest capabilities.
- Panel: `mount` + mock worker responses; `src/panel.check.ts` supplies render scenarios for
  `orca plugin check`.
- Type-check: `npx -y -p typescript@5.9.3 tsc -p . --noEmit`.

## 11. Conventions

- TypeScript strict, ES modules, relative imports with no extension, no npm runtime dependencies.
- Services throw `PluginError` with an `ErrorCode`; `handlers.ts` converts every outcome to
  `Result<T>` so nothing throws raw across `plugin.request`.
- No `any`. Narrow unknown ClickUp JSON in `clickup/mapper.ts`; host JSON at adapter boundaries.
- Comments say why, not what. Modules start with a one-line role header.
