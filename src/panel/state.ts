// Panel state: atoms only (components panels have no hooks). Views read these; only api.ts and
// panel.tsx's event handlers write them. Keyed atoms survive a hot reload.
import { atom, derived, read, type TreeItem } from 'orca'
import type { PluginErrorShape } from '../shared/errors'
import {
  activeFilterCount as countFilters, EMPTY_FILTER, matchesFilter, normalizeFilter, sortTasks, type TaskFilter
} from '../shared/task-filter'
import type {
  AuthState,
  EditableField,
  OrcaIntegrationSettings,
  OrcaWorkspaceLinkState,
  Person,
  Priority,
  TimeEntryRef,
  SpaceChildren,
  SpaceRef,
  StatusOption,
  TaskComment,
  CommentCursor,
  TaskDetail,
  TaskListResult,
  TaskSummary
} from '../shared/model'

export type Screen = { name: 'list' } | { name: 'detail'; taskId: string; backTo: string | null }

/** A short message shown at the top of the current screen. */
export interface Notice {
  tone: 'success' | 'warning' | 'danger' | 'neutral'
  text: string
}

/** Persisted so a reopened panel returns to the open task (panel.tsx re-fetches it). */
export const screen = atom<Screen>('screen', { name: 'list' }, { persist: 'plugin' })
/** null until the worker first answers 'auth.state'. */
export const auth = atom<AuthState | null>('auth', null)
export const tasks = atom<TaskListResult | null>('tasks', null)
export const tasksError = atom<PluginErrorShape | null>('tasksError', null)
export const refreshing = atom<boolean>('refreshing', false)
/** Epoch ms before which Refresh stays disabled (after a rate limit). */
export const refreshBlockedUntil = atom<number>('refreshBlockedUntil', 0)
export const notice = atom<Notice | null>('notice', null)
/** Label of the action in progress ("Connecting…", "Saving…"); disables the buttons that run one. */
export const busy = atom<string | null>('busy', null)

/** My tasks filters, remembered across panel runs. Always read through `normalizeFilter` (older state lacks fields). */
export const filter = atom<TaskFilter>('filter', EMPTY_FILTER, { persist: 'plugin' })

/** Whether each tab's filter box is open. Not persisted: a reopened panel starts compact. */
export const filtersOpen = atom<{ tasks: boolean; browse: boolean }>('filtersOpen', { tasks: false, browse: false })

/** Connect screen draft. Never persisted: it holds the token until submit. */
export const tokenDraft = atom<string>('tokenDraft', '')

/** The task open in the detail screen and what it needs. */
export interface DetailState {
  taskId: string
  task: TaskDetail | null
  statuses: StatusOption[] | null
  error: PluginErrorShape | null
}
export const detail = atom<DetailState | null>('detail', null)


// ── Browse ─────────────────────────────────────────────────────────────────

export type Tab = 'tasks' | 'browse' | 'settings'
/** The list screen's active tab, remembered across panel runs. */
export const activeTab = atom<Tab>('activeTab', 'tasks', { persist: 'plugin' })

/** The List open in Browse (null: the tree shows), and whether closed tasks are included. */
export interface BrowseSelection {
  list: { id: string; name: string; breadcrumb: string } | null
  includeClosed: boolean
}
export const browseSelection = atom<BrowseSelection>('browseSelection', { list: null, includeClosed: false }, { persist: 'plugin' })

/** Open tree items (keys), kept here because Orca forgets them when the Tree unmounts. */
export const browseExpanded = atom<string[]>('browseExpanded', [], { persist: 'plugin' })

export interface BrowseTree {
  spaces: SpaceRef[] | null
  children: Record<string, SpaceChildren>
  loadingSpaces: boolean
  loadingChildren: string[]
  /** `spaceId` is set when the failed request was a Space's children. */
  error: { spaceId: string | null; shape: PluginErrorShape } | null
}
export const browseTree = atom<BrowseTree>('browseTree', {
  spaces: null,
  children: {},
  loadingSpaces: false,
  loadingChildren: [],
  error: null
})

/** The loaded pages of the open List (not persisted). */
export interface BrowseTasks {
  listId: string
  includeClosed: boolean
  tasks: TaskSummary[]
  /** The page the next "Load more" fetches. */
  nextPage: number
  lastPage: boolean
  loading: boolean
  error: PluginErrorShape | null
}
export const browseTasks = atom<BrowseTasks | null>('browseTasks', null)
/**
 * Filters for the open List; kept across Lists like "Show closed", separate from My tasks. `listId`
 * is always ''. The old 'browsePresets' key is abandoned: a first read starts from EMPTY_FILTER.
 */
export const browseFilter = atom<TaskFilter>('browseFilter', EMPTY_FILTER, { persist: 'plugin' })

/** The open task's comments, loaded apart from the task. */
export interface CommentsState {
  taskId: string
  comments: TaskComment[]
  next: CommentCursor | null
  loading: boolean
  error: PluginErrorShape | null
}
export const comments = atom<CommentsState | null>('comments', null)

/** Threaded replies per comment id, for the open task. Loaded when the person opens a thread. */
export interface RepliesState {
  open: boolean
  loading: boolean
  items: TaskComment[] | null
  error: PluginErrorShape | null
}
export const replies = atom<Record<string, RepliesState>>('replies', {}, { persist: 'plugin' })

/** Whether the open task's description shows in full. Reset when another task opens. */
export const descriptionExpanded = atom<boolean>('descriptionExpanded', false)

/** True while the detail's reload button is fetching. */
export const detailRefreshing = atom<boolean>('detailRefreshing', false)


// ── Time tracking and Orca execution ──────────────────────────────────────

/** The running ClickUp timer as loaded for the open detail. `action` disables the write buttons. */
export interface TimeState {
  taskId: string
  entry: TimeEntryRef | null
  loading: boolean
  error: PluginErrorShape | null
  action: 'start' | 'stop' | null
}
export const time = atom<TimeState | null>('time', null)

/** Live Orca workspace links per task id. Presence of an entry means it was loaded (even empty). */
export interface OrcaLinkEntry {
  links: OrcaWorkspaceLinkState[]
  loading: boolean
  error: PluginErrorShape | null
  /** True once this entry was loaded through the per-workspace agents path, not only workspace.list. */
  agentsLoaded: boolean
}
export const orcaLinks = atom<Record<string, OrcaLinkEntry>>('orcaLinks', {})
export const orcaStarting = atom<boolean>('orcaStarting', false)
export const orcaOpening = atom<string | null>('orcaOpening', null)
export const orcaUnlinking = atom<string | null>('orcaUnlinking', null)
/** Explicit per-task project selections before Start, keyed by task id. Not persisted; successful starts persist per List in the worker. */
export const orcaProjectChoices = atom<Record<string, string>>('orcaProjectChoices', {})

/** Settings for the task → Orca workspace flow, loaded on demand. */
export interface OrcaSettingsState {
  data: OrcaIntegrationSettings | null
  loading: boolean
  saving: boolean
  error: PluginErrorShape | null
  notice: string | null
}
export const orcaSettings = atom<OrcaSettingsState>('orcaSettings', {
  data: null,
  loading: false,
  saving: false,
  error: null,
  notice: null
})
export const orcaAgentDraft = atom<string>('orcaAgentDraft', '')

/** Inline Browse composer for a new top-level task. Not persisted: drafts are short-lived. */
export interface CreateTaskState {
  listId: string | null
  open: boolean
  name: string
  description: string
  priority: 'none' | Priority
  due: string
  assignToMe: boolean
  saving: boolean
  error: string | null
}
export const createTask = atom<CreateTaskState>('createTask', {
  listId: null,
  open: false,
  name: '',
  description: '',
  priority: 'none',
  due: '',
  assignToMe: true,
  saving: false,
  error: null
})

// ── Detail editing (Phase 8a) ─────────────────────────────────────────────

/** One field edits at a time; 8a uses EditableField values, 8b adds wider keys. Persisted so an
 *  open editor survives a panel restart; `taskId` keeps it off other tasks. */
export interface EditingState {
  taskId: string
  field: string
  /** Identifies the row inside the field in 8b (checklist/item id). */
  key?: string
  draft: string
  error: string | null
}
export const editing = atom<EditingState | null>('editing', null, { persist: 'plugin' })

/** The description editor's tab while `editing.field === 'description'`. */
export const descriptionTab = atom<'write' | 'preview'>('descriptionTab', 'write', { persist: 'plugin' })

/** The open member picker (assignees, watchers; mention and comment pickers come with 8b). */
export interface PickerState {
  taskId: string
  kind: 'assignees' | 'watchers' | 'mention' | 'replyMention' | 'commentAssignee'
  query: string
  commentId?: string
}
export const picker = atom<PickerState | null>('picker', null, { persist: 'plugin' })

/** Fields ClickUp refused with 'forbidden', per task id; their controls render disabled. */
export const locked = atom<Record<string, EditableField[]>>('locked', {}, { persist: 'plugin' })

/** Fields with a write in flight; their controls show busy and stay disabled. */
export const saving = atom<EditableField[]>('saving', [])

/** Workspace members for the people pickers; loaded on first use, cached by the worker. */
export const members = atom<Person[] | null>('members', null)
export const membersLoading = atom<boolean>('membersLoading', false)

/** The open task's Space tag names, loaded when the tags row first edits. */
export const spaceTags = atom<{ spaceId: string; tags: string[] } | null>('spaceTags', null)
export const spaceTagsLoading = atom<boolean>('spaceTagsLoading', false)

/** A two-press delete in flight ('comment:ID' style keys; used from 8b). */
export const confirm = atom<string | null>('confirm', null, { persist: 'plugin' })

/** Comment composer/reply drafts by key ('new' or 'reply:<commentId>'); cleared on success. */
export const commentDrafts = atom<Record<string, string>>('commentDrafts', {})

/** People inserted as `@Name` per draft key; dropped if their `@Name` leaves the text. */
export const commentMentions = atom<Record<string, Person[]>>('commentMentions', {})

const folderKey = (id: string) => `folder:${id}`

function countLabel(n: number | null): string | undefined {
  return n === null ? undefined : `${n} ${n === 1 ? 'task' : 'tasks'}`
}

/** Tree rows: Spaces (lazy), then each Space's Folders (with their Lists) and folderless Lists. */
export function treeItems(tree: BrowseTree): TreeItem[] {
  return (tree.spaces ?? []).map((space) => {
    const kids = tree.children[space.id]
    const item: TreeItem = { key: `space:${space.id}`, label: space.name, icon: 'layers' }
    if (!kids) return { ...item, hasChildren: true }
    return {
      ...item,
      children: [
        ...kids.folders.map(
          (f): TreeItem => ({
            key: folderKey(f.id),
            label: f.name,
            icon: 'folder',
            children: f.lists.map((l) => ({ key: `list:${l.id}`, label: l.name, icon: 'file-text', description: countLabel(l.taskCount) }))
          })
        ),
        ...kids.lists.map((l): TreeItem => ({ key: `list:${l.id}`, label: l.name, icon: 'file-text', description: countLabel(l.taskCount) }))
      ]
    }
  })
}

/** The List behind a `list:<id>` key, with its "Space › Folder" breadcrumb, from the loaded tree. */
export function findList(tree: BrowseTree, key: string): { id: string; name: string; breadcrumb: string } | null {
  if (!key.startsWith('list:')) return null
  const id = key.slice(5)
  for (const space of tree.spaces ?? []) {
    const kids = tree.children[space.id]
    if (!kids) continue
    const loose = kids.lists.find((l) => l.id === id)
    if (loose) return { id, name: loose.name, breadcrumb: space.name }
    for (const folder of kids.folders) {
      const hit = folder.lists.find((l) => l.id === id)
      if (hit) return { id, name: hit.name, breadcrumb: `${space.name} › ${folder.name}` }
    }
  }
  return null
}

// ── Orca settings helpers ────────────────────────────────────────────────

/** Select values cannot be objects; encode the project id + host id pair as JSON. */
export function orcaProjectKey(projectId: string, hostId: string | null): string {
  return JSON.stringify([projectId, hostId])
}

export function parseOrcaProjectKey(value: string): { projectId: string | null; projectHostId: string | null } {
  if (value === '' || value === 'none') return { projectId: null, projectHostId: null }
  try {
    const parsed = JSON.parse(value) as unknown
    if (Array.isArray(parsed) && typeof parsed[0] === 'string' && (parsed[1] === null || typeof parsed[1] === 'string')) {
      return { projectId: parsed[0], projectHostId: parsed[1] }
    }
  } catch {
    // fall through to no selection
  }
  return { projectId: null, projectHostId: null }
}

// ── Derived ────────────────────────────────────────────────────────────────

export interface TaskGroup {
  status: string
  type: TaskSummary['status']['type']
  tasks: TaskSummary[]
}

const RANK: Record<TaskSummary['status']['type'], number> = { custom: 0, open: 1, done: 2, closed: 3 }

/** Tasks passing the filter (search, List, presets, priority, due), grouped by status in workflow order (custom → open → done/closed); each group sorted by `f.sort`. */
export function groupTasks(tasks: readonly TaskSummary[], f: TaskFilter, now: number): TaskGroup[] {
  const groups = new Map<string, TaskGroup>()
  for (const t of tasks) {
    if (!matchesFilter(t, f, now)) continue
    const key = t.status.name.toLowerCase()
    const group = groups.get(key) ?? { status: t.status.name, type: t.status.type, tasks: [] }
    group.tasks.push(t)
    groups.set(key, group)
  }
  for (const g of groups.values()) g.tasks = sortTasks(g.tasks, f.sort)
  return [...groups.values()].sort((a, b) => RANK[a.type] - RANK[b.type] || a.status.localeCompare(b.status))
}

/** The normalized My tasks filter. */
export const tasksFilter = derived<TaskFilter>(() => normalizeFilter(read(filter)))

/** The normalized Browse filter (its List is the screen, so `listId` is ignored). */
export const browseFilterValue = derived<TaskFilter>(() => ({ ...normalizeFilter(read(browseFilter)), listId: '' }))

/** My tasks after the filters, grouped by status. */
export const groupedTasks = derived<TaskGroup[]>(() => {
  const result = read(tasks)
  return result ? groupTasks(result.tasks, read(tasksFilter), Date.now()) : []
})

/** How many filters are on in My tasks. */
export const activeFilterCount = derived<number>(() => countFilters(read(tasksFilter)))

/** Tasks that pass the filters (the "X" of "X of Y open tasks"). */
export const filteredCount = derived<number>(() => read(groupedTasks).reduce((n, g) => n + g.tasks.length, 0))

/** The loaded Browse tasks after the filters, grouped by status. */
export const browseGroups = derived<TaskGroup[]>(() => {
  const page = read(browseTasks)
  return page ? groupTasks(page.tasks, read(browseFilterValue), Date.now()) : []
})

/** Browse filters on, including "Show closed" (it changes what is fetched, so it counts). */
export const browseActiveFilterCount = derived<number>(() => countFilters(read(browseFilterValue)) + (read(browseSelection).includeClosed ? 1 : 0))

/** Loaded Browse tasks that pass the filters (the "X" of "X of Y tasks loaded"). */
export const browseFilteredCount = derived<number>(() => read(browseGroups).reduce((n, g) => n + g.tasks.length, 0))

/** The Lists present in the loaded tasks, for the filter Select. */
export const listOptions = derived(() => {
  const seen = new Map<string, string>()
  for (const t of read(tasks)?.tasks ?? []) seen.set(t.list.id, t.location)
  return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
})

