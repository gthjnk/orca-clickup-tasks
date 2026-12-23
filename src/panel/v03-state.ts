// Panel state atoms for ClickUp Tasks v0.3 (F1, F2, F3, F4, F5, F7).
// Separated from src/panel/state.ts to keep diffs minimal and avoid merge conflicts.
import { atom } from 'orca'
import type { PluginErrorShape } from '../shared/errors'
import type { TaskSummary } from '../shared/model'
import type {
  BulkItemResult,
  BulkPatchAction,
  CustomFieldState,
  SavedView,
  TaskGroupBy,
  TimeEntry,
  WorkspaceLifecycleAction,
  WorkspaceLifecycleState
} from './v03-protocol'

// ── F1: My Tasks pagination state ──────────────────────────────────────────

export interface TasksPaginationState {
  truncated: boolean
  loadedPages: number
  loadedTaskCount: number
  nextPage: number | null
  ceilingReached: boolean
  ceilingMessage: string | null
  loadingMore: boolean
  loadMoreError: PluginErrorShape | null
}

export const tasksPagination = atom<TasksPaginationState>('tasksPagination', {
  truncated: false,
  loadedPages: 1,
  loadedTaskCount: 0,
  nextPage: null,
  ceilingReached: false,
  ceilingMessage: null,
  loadingMore: false,
  loadMoreError: null
})

// ── F2: Remote task search state ───────────────────────────────────────────

export interface RemoteSearchState {
  query: string
  /** Last query whose results are currently displayed. */
  appliedQuery: string
  tasks: TaskSummary[]
  truncated: boolean
  loading: boolean
  error: PluginErrorShape | null
}

export const remoteSearch = atom<RemoteSearchState>('remoteSearch', {
  query: '',
  appliedQuery: '',
  tasks: [],
  truncated: false,
  loading: false,
  error: null
})

// ── F3: Custom fields state (per open task) ────────────────────────────────

export interface CustomFieldsState {
  taskId: string
  items: CustomFieldState[]
  loading: boolean
  error: PluginErrorShape | null
  /** fieldIds with a write currently in flight. */
  savingFieldIds: string[]
  /** fieldIds locked read-only after a 'forbidden' response (per task). */
  editingFieldId: string | null
  draft: string
  draftError: string | null
}

export const customFieldsState = atom<CustomFieldsState | null>('customFieldsState', null)

/** Per-task locked custom field ids (persisted so forbidden locks survive restarts). */
export const lockedCustomFields = atom<Record<string, string[]>>('lockedCustomFields', {}, { persist: 'plugin' })

// ── F4: Time-entry history state (per open task) ───────────────────────────

export interface TimeEntriesState {
  taskId: string
  entries: TimeEntry[]
  page: number
  lastPage: boolean
  totalDurationMs: number | null
  from: string
  to: string
  loading: boolean
  error: PluginErrorShape | null
  /** Active mutation error tied to a specific entry id (or null for create). */
  mutationError: { entryId: string | null; code: string; message: string } | null
  /** Entry ids with a mutation currently in flight. */
  savingEntryIds: string[]
  /** Whether the manual entry composer is open. */
  composerOpen: boolean
  /** Entry id currently being edited inline (null when adding new). */
  editingEntryId: string | null
  draftStart: string
  draftDuration: string
  draftDescription: string
  draftError: string | null
  /** Entry id armed for two-press delete confirmation. */
  confirmDeleteId: string | null
}

export const timeEntriesState = atom<TimeEntriesState | null>('timeEntriesState', null)

// ── F5: Orca execution lifecycle state (per open task) ─────────────────────

export interface WorkspaceLifecycleUiState {
  taskId: string
  data: WorkspaceLifecycleState | null
  loading: boolean
  error: PluginErrorShape | null
  inFlightAction: WorkspaceLifecycleAction | null
  confirmAction: 'stop' | 'forget' | null
  notice: { tone: 'success' | 'warning' | 'danger' | 'neutral'; text: string } | null
}

export const workspaceLifecycle = atom<WorkspaceLifecycleUiState | null>('workspaceLifecycle', null)

// ── F7: Saved views, grouping, and bulk actions ────────────────────────────

/** Persisted locally via plugin storage; always read through normalizeSavedViews(). */
export const savedViews = atom<SavedView[]>('savedViews', [], { persist: 'plugin' })
export const savedViewNameDraft = atom<string>('savedViewNameDraft', '')
export const savedViewsOpen = atom<boolean>('savedViewsOpen', false)
export const taskGroupBy = atom<TaskGroupBy>('taskGroupBy', 'status', { persist: 'plugin' })

export interface BulkState {
  active: boolean
  selectedIds: string[]
  actionKind: BulkPatchAction['kind']
  statusValue: string
  priorityValue: string
  userIdValue: string
  memberMode: 'add' | 'remove'
  tagValue: string
  tagMode: 'add' | 'remove'
  dueValue: string
  /** True when the confirmation bar is visible before sending the mutation. */
  confirming: boolean
  running: boolean
  results: BulkItemResult[] | null
  lastAction: BulkPatchAction | null
  error: string | null
}

export const bulkState = atom<BulkState>('bulkState', {
  active: false,
  selectedIds: [],
  actionKind: 'status',
  statusValue: '',
  priorityValue: 'normal',
  userIdValue: '',
  memberMode: 'add',
  tagValue: '',
  tagMode: 'add',
  dueValue: '',
  confirming: false,
  running: false,
  results: null,
  lastAction: null,
  error: null
})
