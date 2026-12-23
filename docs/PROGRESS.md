# Implementation progress

_Historical implementation note from 2026-12-18. Current release target is v0.3.0._

## Current state

Implementation is functionally complete. The branch extends the v0.1.5 ClickUp panel into a
task-to-execution workflow:

1. create top-level ClickUp tasks from an open Browse List;
2. inspect, start and stop the authenticated user's current ClickUp timer;
3. create a linked Orca Git worktree from a task and optionally start one configured coding agent;
4. reopen linked workspaces and show workspace/agent state without polling.

The implementation includes worker-side validation, ClickUp/Orca error classification, durable task
↔ workspace links, per-ClickUp-List project choices, creation concurrency protection, prompt/name
redaction and bounding, regression tests, component-render scenarios, README/spec/architecture
documentation, and refreshed catalog metadata and cover art.

## Delivered feature details

### ClickUp task creation

- Inline composer in a selected Browse List.
- Name, Markdown description, priority, natural due date and assign-to-me.
- Shared bounds and strict worker validation; ClickUp receives `markdown_content`, numeric assignee
  ids and epoch-ms dates with `due_date_time`.
- Success refreshes Browse, opens the fresh detail and upserts the cached My Tasks row when assigned
  to the connected user.

### ClickUp time tracking

- `current`, `start` and `stop` use ClickUp's team time-entry endpoints.
- Timer starts are serialized in the worker and re-check the authoritative singleton before writing.
- A timer on another task is shown explicitly and is never silently replaced.
- Concurrent current reads share one in-flight request. Elapsed time is rendered locally; there is no
  polling loop.
- Stop refreshes task detail because ClickUp's tracked-time total changes.

### Orca workspace and agent handoff

- Visible Git projects only; folder projects are excluded, and hidden projects are excluded on hosts
  that expose the hidden flag. One visible project is an unpersisted convenience default.
- Settings store a global project/agent default atomically. Detail-page project choices are temporary
  until Start; successful Start validates and remembers them per ClickUp List. Choosing the global
  default clears the per-List override.
- Creation is one integrated `workspace.create({ projectId, hostId, name, agent, prompt, open:false })`
  host call. Orca sequences agent launch after project setup; the plugin does not race a separate
  launch step and does not skip setup silently.
- One creation per task is in flight at a time. Identical simultaneous starts share it; simultaneous
  starts with conflicting explicit projects return `conflict` rather than creating two workspaces.
  A later deliberate press may create another workspace.
- If the workspace was created but agent launch failed, the created workspace is recovered by id or a
  trustworthy before/after diff, linked, and returned with `agentWarning`.
- Links store runtime/list workspace ids, project id + host id, branch/path, agent, terminal id and
  creation time. Open accepts only plugin-linked workspaces and prefers the public list id.
- Removed workspaces remain dismissible history. A truncated workspace list makes absence unknown,
  never falsely removed. `orca.unlink` edits only plugin bookkeeping.
- `workspace.removed` and `agent.status.changed` produce targeted `orca.changed` panel events; there
  are no hooks, terminal capabilities, automations or background polling.

### Prompt and credential safety

- Workspace names and agent prompts strip terminal-control/invisible characters and are bounded to
  Orca's host limits.
- ClickUp content is framed as untrusted requirements/data. A random per-start end marker prevents
  task text from convincingly imitating the prompt boundary.
- The prompt explicitly says not to seek or use a ClickUp token, permits only read-only use of an
  already configured ClickUp tool, and forbids ClickUp writes.
- Exact saved-token copies and token-shaped `pk_...` strings are redacted from user-controlled fields
  before bounding, so truncation cannot leak a partial credential. Regression coverage is in
  `src/worker/services/orca-service.test.ts` and `src/shared/orca-prompt.test.ts`.

## Corrected decisions since the first plan

- Original decision 5 (“create the workspace before launching the agent”) was superseded by Orca's
  integrated `workspace.create(agent,prompt)` operation, because the host sequences setup and launch
  correctly. The safety goal is preserved by recovering/linking partial creation failures.
- Initial simultaneous-start semantics were tightened: different simultaneous explicit projects now
  conflict instead of producing two workspaces.
- The engine floor remains Orca `>=1.4.259` because that line exposes integrated workspace creation.
  Workspace-scoped agent rows use host API 1.10 opportunistically; older supported hosts degrade to
  aggregate workspace state.
- Hidden-project filtering is best-effort on API 1.8 because the public `hidden` flag appears later;
  folder projects are always excluded.
- No terminal or notification capabilities were added. Notifications/automations remain deliberate
  non-goals for v0.2.

## Verification log — v0.3 review-fix pass, 2026-12-23 +07

| Check | Result |
|---|---|
| `ORCA_BACKGROUND_LAUNCH=1 orca plugin test .` | **pass**: 302/302 tests, 61 suites, 23 test files, 0 failures |
| `npm_config_cache=/private/tmp/clickup-npm-cache npx -y -p typescript@5.9.3 tsc -p . --noEmit` | **pass**: 0 diagnostics; used a writable task-scoped npm cache because the default cache still returns `EPERM` |
| `ORCA_BACKGROUND_LAUNCH=1 orca plugin check . --json` | **pass**: valid manifest, 32 rendered scenarios, 0 errors, 0 issues, 0 warnings |
| `ORCA_BACKGROUND_LAUNCH=1 orca plugin validate . --json` | **pass**: valid manifest, 0 errors |
| `assets/cover.png` rendered from `.orca/art/cover.html` at 1600×1000 | visually inspected; updated to show time tracking and the Orca workspace/agent handoff |
| `orca plugin shot --scenario ...` at 420 px | **pass after two visual fixes**: 11 dark scenario PNGs plus one light-theme PNG settled with no panel errors |

Notes:

- The repository has no `package.json` by design. Orca owns plugin execution and test discovery through
  `orca-plugin.json` and `orca plugin test`; TypeScript is an optional one-shot `npx` check.
- Live dev verification through the connected `Gia Thịnh Workspace` succeeded for `auth.state` and
  `time.entries` against the real ClickUp API. The authenticated user was `318605140` and the selected
  team was `1100320000028713`. A real task query returned HTTP-backed `{ entries: [], page: 0, lastPage: true }`.
  The worker passed that user id as the ClickUp `assignee` query parameter. The test Workspace had no
  matching time entries, so returned rows could not be compared against a known entry owner.
- Scenario PNG review covered `detailOrcaProjectChoice`, `detailOrcaLinked`, `detailTimerRunning`,
  `detailTimerOther`, `browseList`, `settingsTab`, `detailOrcaRemoved`, `detailOrcaUnknown`,
  `detailOrcaSetup`, `tasksOrcaLinked`, and a light-theme `detailOrcaLinked`. The first pass exposed
  two narrow-sidebar issues: the `Assignees` label wrapped one character onto its own line, and a
  removed workspace offered only an unexplained ×. Both were fixed; the final images are in the
  machine-local, gitignored `.orca/shots/v0.2.0/` folder.

## Release closure status

Implementation, validation and visual review are complete. Do not tag, push or publish until the
user explicitly asks for release/push.

## Product limitations intentionally kept in v0.3

- Personal API token, not OAuth; one ClickUp account/Workspace selection at a time.
- Custom-field writes are limited to supported, writable fields from the current List schema.
- Time-entry history, manual entries, and supported edit/delete actions require ClickUp plan permissions.
- No automatic ClickUp status/comment synchronization after agent completion.
- No Orca Tasks-page integration (`contributes.taskSources` is still reserved upstream).
- No workspace deletion, agent stopping/resuming, hooks, automations, status-bar counters or polling.

## Notes for context compaction

Read `docs/SPEC.md` first, then this file. Inspect `git status` and recent commits before continuing.
The main implementation is committed as `dcc270c`; this file also records the final visual-polish
follow-up. All validation and visual evidence above is green.
