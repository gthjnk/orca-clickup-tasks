# ClickUp Tasks for Orca

A ClickUp integration for [Orca](https://orca.dev): your ClickUp tasks in Orca's sidebar, with task editing, time tracking, and a direct handoff into Orca workspaces and coding agents.

![ClickUp Tasks panel in Orca's sidebar](assets/cover.png)

## Features

- A sidebar panel listing the ClickUp tasks assigned to you, grouped by status, with priority and due date. Large lists expose partial results and Load more instead of silently stopping.
- Filters and presets (search, List, priority, due, created today, no time estimate) and sorting by due date, priority or last update.
- **Browse** any Space › Folder › List of your ClickUp Workspace, with “Show closed” and paging.
- **Create** a top-level task in the open Browse List: name, Markdown description, priority, due date and assign-to-me.
- A full task view: properties, description, checklists, subtasks, attachments and comments.
- Edit the task in place: title, status, priority, assignees, watchers, start/due date, time estimate, tags, parent, and the description (Markdown with preview). Each change saves to ClickUp right away.
- Checklists, subtasks and comments: add, check off, rename, delete, reply, @mention, assign and resolve.
- **ClickUp time tracking** in the task detail: see the running timer, start it for this task, or stop it. A timer already running on another task is shown explicitly and is never silently replaced.
- **Start in Orca** from a task: create a linked Git worktree in a chosen Orca project and optionally start a configured coding agent with a bounded, credential-free task prompt.
- Open linked Orca workspaces later and see workspace/agent state in the task detail and as compact badges in task lists. Removed workspaces remain as dismissible history; dismissing one changes only plugin bookkeeping. State refreshes when you open or refresh a screen and when Orca emits workspace/agent events; nothing polls in the background.

## Install

```sh
orca plugin install gthjnk/orca-clickup-tasks --json
# or pin a version tag
orca plugin install gthjnk/orca-clickup-tasks@v0.3.0 --json
```

The plugin runs code, so the first install exits with `approval_required` and prints an `--approve` fingerprint. Review the [permissions](#permissions) below, then re-run the same command with `--approve <fingerprint>`.

Update with `orca plugin update --all` and remove with `orca plugin uninstall <plugin-key>`.

Requires Orca `>=1.4.259`. Workspace creation needs the workspace host API added in that line; per-workspace agent rows use host API 1.10 (Orca 1.4.260) when available and degrade to aggregate workspace state on older supported hosts.

## Connect ClickUp

1. Open the **ClickUp Tasks** panel in Orca and press **Open ClickUp settings ↗** (or go to ClickUp → avatar → **Settings** → **Apps**).
2. Under **API Token**, press **Generate** (first time only) or **Copy**. The token starts with `pk_`.
3. Paste it into the panel and press **Connect**.
4. If you belong to more than one ClickUp Workspace, pick one.

## Start a task in Orca

1. Open **Settings → Orca workspace** in the plugin.
2. Choose a visible Git project as the default target. Folder projects are never offered; hidden projects are excluded when Orca exposes that flag. If exactly one visible Git project exists, it is the automatic target without becoming a pinned default. When a task offers multiple projects, choosing a different one in the task detail is remembered for that ClickUp List and overrides the default; choosing the default project there again removes that override.
3. Optionally enter an agent command such as `devin`, `claude` or `codex`. Leave it blank to create only the workspace.
4. Open a ClickUp task and press **Start in Orca**.

Orca creates the worktree and, when an agent is configured, starts it only after the project's setup step, in one host operation. The plugin stores a local task ↔ workspace link, so the task detail can reopen that workspace and show its state later. Pressing the action again can deliberately create another workspace; simultaneous presses of the same action share one creation, while a conflicting simultaneous project choice is refused instead of creating two workspaces at once.

The generated agent prompt contains the task id/custom id, URL, location, status, priority, dates, assignees, watchers, tags, Markdown description and open checklist items, bounded to Orca's host prompt limit. It uses a random per-start end marker for untrusted task content. It does **not** contain the ClickUp token; it permits only read-only use of an already configured ClickUp tool and forbids ClickUp writes. Token-shaped `pk_...` text is redacted and terminal-control/invisible characters are stripped before the task text becomes a workspace name or prompt.

Workspace creation can take longer than Orca's two-minute panel answer limit when a project setup script is slow. In that case the panel says so instead of reporting a definite failure; if creation finishes, the stored link appears through the normal workspace-change refresh.

## Permissions

Orca shows these when you approve the plugin. Nothing beyond this list is requested, and the plugin contributes no hooks. The plugin uses Orca's `trusted-worker` execution model: its worker is a separate Node.js process running as your user on the Orca host, while the capabilities below govern what it may do inside Orca.

| Capability | Why |
|---|---|
| `secrets:own` | Store your ClickUp token in the OS keychain. |
| `storage:own` | Cache ClickUp data, remember preferences/settings, and keep local task ↔ workspace links. |
| `workspace:read` | List visible Git projects, reconcile linked workspaces, and read workspace state. |
| `workspace:write` | Open a workspace already linked by this plugin. The capability is broad in Orca; the plugin does not rename or hide anything. |
| `workspace:create` | Create the Git worktree for a task; Orca runs the project's setup according to the project settings. |
| `agent:read` | Read agent state for linked workspaces and receive agent status events. |
| `agent:launch` | Start the configured agent in the newly created workspace. |

## Privacy & security

- Your token is kept in the OS keychain via Orca's secrets store. It is never logged, never written to plugin storage, and never kept in the panel after you submit it.
- Only the trusted worker reaches the network, and it uses it for `api.clickup.com`. There is no telemetry.
- ClickUp changes only when you change something. Text edits re-read the task and refuse with a conflict if someone else changed it first.
- ClickUp task content is sent to the coding agent only when you explicitly press **Start in Orca** with an agent configured. The prompt is bounded and credential-redacted, but you should treat task text as content the chosen agent can read.
- Local workspace links are kept if you disconnect ClickUp, because they describe work already created on this machine. Cached ClickUp task/profile data is cleared on disconnect or Workspace/account change.
- External links open only from a user press and are restricted to HTTPS links supplied by ClickUp task/attachment data.

## Limitations

- Personal API token, not OAuth; one ClickUp account/Workspace selection at a time.
- Custom-field editing for supported ClickUp field types, with read-only handling for unsupported or restricted fields.
- Time tracking includes the current timer, paginated history, manual entries, and supported edit/delete actions.
- No automatic ClickUp status/comment synchronization when an agent finishes, no Orca automations, and no polling.
- Orca Tasks-page integration is still unavailable upstream (`contributes.taskSources` is reserved; see [stablyai/orca#26281](https://github.com/stablyai/orca/issues/26281)).
- The plugin does not delete workspaces. Agent stop/resume controls appear only when the Orca host exposes supported mutation APIs.
- ClickUp allows about 100 requests a minute. Safe GETs use bounded retry/backoff, while mutations are never retried automatically.

## Development

```sh
orca plugin test .
npx -y -p typescript@5.9.3 tsc -p . --noEmit
orca plugin check . --json
orca plugin validate . --json
orca plugin dev watch .
```

Design and structure: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Product/specification history: [docs/SPEC.md](docs/SPEC.md).

## License

MIT
