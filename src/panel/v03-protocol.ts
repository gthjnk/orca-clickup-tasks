// Typed v0.3 panel-to-worker API seams for F1, F2, F3, F4, F5, and F7.
// Kept separate from src/protocol.ts so UI work does not conflict with backend workers
// while the backend protocol stabilizes. Panel code calls these through v03Call(),
// never calling fetch or worker logic directly.
import type { Result } from '../shared/errors'
import type { DateValue, Person, Priority, TaskDetail, TaskListResult, TaskSummary } from '../shared/model'

// ── F1: Complete My Tasks pagination ───────────────────────────────────────

/** Extended TaskListResult with optional pagination metadata from v0.3 workers. */
export interface TaskListPageInfo extends TaskListResult {
  /** True when ClickUp indicates another page or a safety ceiling was reached. */
  truncated?: boolean
  /** Number of ClickUp pages loaded so far (1-based). */
  loadedPages?: number
  /** Total tasks accumulated across loaded pages. */
  loadedTaskCount?: number
  /** Next 0-based page index when truncated and more pages are allowed. */
  nextPage?: number | null
  /** True when the worker hit its hard safety ceiling and cannot load further. */
  ceilingReached?: boolean
  /** User-visible limit explanation when ceilingReached is true. */
  ceilingMessage?: string | null
}

/** Input accepted by `tasks.list` when requesting the next page. */
export interface TaskListPageRequest {
  refresh?: boolean
  /** Optional 0-based page index for Load more (F1). */
  page?: number
}

// ── F2: Remote task search ─────────────────────────────────────────────────

export interface RemoteSearchInput {
  query: string
  /** Preserves the currently selected Workspace; worker validates ownership. */
  teamId?: string
  /** Optional 0-based page cursor for paginated remote search. */
  page?: number
}

export interface RemoteSearchResult {
  query: string
  tasks: TaskSummary[]
  /** True when additional remote results exist beyond this page. */
  truncated?: boolean
  lastPage?: boolean
}

// ── F3: Custom-field editing and creation ──────────────────────────────────

export type CustomFieldType =
  | 'text'
  | 'short_text'
  | 'number'
  | 'currency'
  | 'drop_down'
  | 'labels'
  | 'date'
  | 'checkbox'
  | 'users'
  | 'url'
  | 'unsupported'

export interface CustomFieldOption {
  id: string
  name: string
  color?: string | null
}

/** Field schema definition for a List/Space (F3). */
export interface CustomFieldDefinition {
  id: string
  name: string
  type: CustomFieldType
  /** True when ClickUp or worker policy forbids editing this field. */
  readOnly: boolean
  /** Explanation shown when readOnly is true or type is unsupported. */
  reason?: string | null
  /** Options for drop_down / labels fields. */
  options?: CustomFieldOption[]
  /** Currency code for currency fields (e.g. "USD"). */
  currency?: string | null
}

/** Current custom-field value attached to a task. */
export type CustomFieldValue = string | number | boolean | string[] | DateValue | null

export interface CustomFieldState {
  definition: CustomFieldDefinition
  value: CustomFieldValue
  /** True when the field value references a deleted option or changed schema. */
  schemaWarning?: string | null
}

export interface SetCustomFieldInput {
  taskId: string
  fieldId: string
  value: CustomFieldValue
  expectedUpdatedAt?: number
}

// ── F4: Time-entry history and manual entries ──────────────────────────────

export interface TimeEntry {
  id: string
  taskId: string
  /** Start timestamp (epoch ms). */
  start: number
  /** Duration in milliseconds (>= 0). */
  durationMs: number
  description: string
  user: Person | null
  /** False when ClickUp plan/role forbids editing or deleting this entry. */
  editable: boolean
  deletable: boolean
}

export interface TimeEntriesInput {
  taskId: string
  /** Inclusive range bounds (epoch ms). */
  from?: number
  to?: number
  /** Optional pagination cursor/page (0-based). */
  page?: number
}

export interface TimeEntriesPage {
  taskId: string
  entries: TimeEntry[]
  page: number
  lastPage: boolean
  /** Total duration across this page or series when provided. */
  totalDurationMs?: number | null
}

export interface CreateTimeEntryInput {
  taskId: string
  /** Start timestamp (epoch ms). */
  start: number
  /** Duration in milliseconds (> 0). */
  durationMs: number
  description: string
}

export interface UpdateTimeEntryInput {
  entryId: string
  taskId: string
  start?: number
  durationMs?: number
  description?: string
}

export interface DeleteTimeEntryInput {
  entryId: string
  taskId: string
}

// ── F5: Optional Orca execution lifecycle actions ──────────────────────────

export interface WorkspaceActionCapability {
  supported: boolean
  /** Shown as explanatory disabled text when supported is false. */
  reason?: string | null
}

export interface WorkspaceLifecycleState {
  taskId: string
  /** Whether a workspace is currently linked to this task. */
  linked: boolean
  workspaceId: string | null
  workspaceName: string | null
  branch: string | null
  path: string | null
  /** Running/idle/stopped state reported by host when available. */
  agentStatus: 'running' | 'idle' | 'stopped' | 'unknown'
  capabilities: {
    open: WorkspaceActionCapability
    resume: WorkspaceActionCapability
    stop: WorkspaceActionCapability
    copyBranch: WorkspaceActionCapability
    copyPath: WorkspaceActionCapability
    forget: WorkspaceActionCapability
  }
}

export type WorkspaceLifecycleAction = 'open' | 'resume' | 'stop' | 'copyBranch' | 'copyPath' | 'forget'

export interface WorkspaceLifecycleActionResult {
  action: WorkspaceLifecycleAction
  ok: true
  message?: string
  state?: WorkspaceLifecycleState
}

// ── F7: Saved views and bulk actions ───────────────────────────────────────

export type TaskGroupBy = 'status' | 'priority' | 'list' | 'none'

export interface SavedView {
  id: string
  name: string
  filter: {
    query: string
    listId: string
    presets: string[]
    priority: string
    due: string
    sort: string
  }
  groupBy: TaskGroupBy
  createdAt: number
}

export type BulkPatchAction =
  | { kind: 'status'; value: string }
  | { kind: 'priority'; value: Priority | null }
  | { kind: 'assignee'; mode: 'add' | 'remove'; userId: string }
  | { kind: 'watcher'; mode: 'add' | 'remove'; userId: string }
  | { kind: 'tag'; mode: 'add' | 'remove'; name: string }
  | { kind: 'dueDate'; value: DateValue | null }

export interface BulkPatchInput {
  taskIds: string[]
  action: BulkPatchAction
}

export interface BulkItemResult {
  taskId: string
  ok: boolean
  /** Present when ok is false. */
  error?: { code: string; message: string }
  /** Updated task summary when ok is true and returned by worker. */
  task?: TaskSummary
}

export interface BulkPatchResult {
  results: BulkItemResult[]
}

// ── Request map for the v0.3 UI seam ───────────────────────────────────────

export interface V03Requests {
  'tasks.search': { input: RemoteSearchInput; output: Result<RemoteSearchResult> }
  'customFields.list': { input: { taskId: string; listId?: string }; output: Result<CustomFieldState[]> }
  'customFields.set': { input: SetCustomFieldInput; output: Result<TaskDetail> }
  'time.entries': { input: TimeEntriesInput; output: Result<TimeEntriesPage> }
  'time.create': { input: CreateTimeEntryInput; output: Result<TimeEntry> }
  'time.update': { input: UpdateTimeEntryInput; output: Result<TimeEntry> }
  'time.delete': { input: DeleteTimeEntryInput; output: Result<{ ok: true }> }
  'workspace.lifecycle': { input: { taskId: string }; output: Result<WorkspaceLifecycleState> }
  'workspace.action': {
    input: { taskId: string; action: WorkspaceLifecycleAction }
    output: Result<WorkspaceLifecycleActionResult>
  }
  'tasks.bulkPatch': { input: BulkPatchInput; output: Result<BulkPatchResult> }
}

/**
 * Normalizes a v0.1/v0.3 `tasks.list` response so missing pagination fields
 * behave safely as a complete list (backwards-compatible with v0.1 workers).
 */
export function normalizeTaskListResult(result: TaskListResult): TaskListPageInfo {
  const r = result as TaskListPageInfo
  return {
    ...r,
    truncated: r.truncated === true,
    loadedPages: typeof r.loadedPages === 'number' && r.loadedPages >= 1 ? r.loadedPages : 1,
    loadedTaskCount: typeof r.loadedTaskCount === 'number' ? r.loadedTaskCount : r.tasks.length,
    nextPage: r.nextPage ?? null,
    ceilingReached: r.ceilingReached === true,
    ceilingMessage: typeof r.ceilingMessage === 'string' ? r.ceilingMessage : null
  }
}

/**
 * Validates and sanitizes persisted saved views so corrupt storage data is ignored safely.
 */
export function normalizeSavedViews(raw: unknown): SavedView[] {
  if (!Array.isArray(raw)) return []
  const out: SavedView[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const v = item as Partial<SavedView>
    if (typeof v.id !== 'string' || !v.id.trim()) continue
    if (typeof v.name !== 'string' || !v.name.trim()) continue
    if (!v.filter || typeof v.filter !== 'object') continue
    const f = v.filter as Record<string, unknown>
    const groupBy: TaskGroupBy =
      v.groupBy === 'status' || v.groupBy === 'priority' || v.groupBy === 'list' || v.groupBy === 'none'
        ? v.groupBy
        : 'status'
    out.push({
      id: v.id,
      name: v.name.trim().slice(0, 80),
      filter: {
        query: typeof f.query === 'string' ? f.query : '',
        listId: typeof f.listId === 'string' ? f.listId : '',
        presets: Array.isArray(f.presets) ? f.presets.filter((p): p is string => typeof p === 'string') : [],
        priority: typeof f.priority === 'string' ? f.priority : 'any',
        due: typeof f.due === 'string' ? f.due : 'any',
        sort: typeof f.sort === 'string' ? f.sort : 'default'
      },
      groupBy,
      createdAt: typeof v.createdAt === 'number' && Number.isFinite(v.createdAt) ? v.createdAt : 0
    })
    if (out.length >= 25) break
  }
  return out
}
