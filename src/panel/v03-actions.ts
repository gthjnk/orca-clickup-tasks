// Panel actions for ClickUp Tasks v0.3 (F1, F2, F3, F4, F5, F7).
// Keeps all network/validation/host logic in the worker; communicates via Result envelopes.
import { plugin, read, set, update } from 'orca'
import { fromErrorShape, messageOf, PluginError, toErrorShape, type Result } from '../shared/errors'
import { parseDateInput, parseDuration } from '../shared/edit'
import type { Priority, TaskSummary } from '../shared/model'
import { normalizeFilter, type DueFilter, type PriorityFilter, type TaskFilter, type TaskPreset, type TaskSort } from '../shared/task-filter'
import * as api from './api'
import * as s from './state'
import {
  normalizeSavedViews,
  normalizeTaskListResult,
  type BulkPatchAction,
  type CustomFieldState,
  type CustomFieldValue,
  type SavedView,
  type TaskGroupBy,
  type TaskListPageRequest,
  type TimeEntry,
  type V03Requests,
  type WorkspaceLifecycleAction
} from './v03-protocol'
import * as v from './v03-state'

type V03Name = keyof V03Requests
type V03Value<K extends V03Name> = V03Requests[K] extends { output: Result<infer T> } ? T : never
type V03Input<K extends V03Name> = V03Requests[K] extends { input: infer I } ? I : undefined

/** Calls an optional v0.3 worker endpoint using the same Result envelope convention as api.call. */
export async function v03Call<K extends V03Name>(
  name: K,
  ...input: V03Input<K> extends undefined ? [] : [V03Input<K>]
): Promise<V03Value<K>> {
  const request = plugin.request as unknown as (n: string, i?: unknown, o?: { timeoutMs?: number }) => Promise<Result<V03Value<K>>>
  let answer: Result<V03Value<K>>
  try {
    answer = await request(name, input[0], { timeoutMs: 30_000 })
  } catch (error) {
    throw new PluginError('orca_failed', messageOf(error))
  }
  if (!answer || typeof answer !== 'object' || !('ok' in answer)) {
    throw new PluginError('orca_failed', 'Unexpected response from worker.')
  }
  if (!answer.ok) throw fromErrorShape(answer.error)
  return answer.value
}

// ── F1: My Tasks pagination ────────────────────────────────────────────────

export function syncPaginationFromResult(result: Parameters<typeof normalizeTaskListResult>[0]): void {
  const info = normalizeTaskListResult(result)
  set(v.tasksPagination, {
    truncated: info.truncated === true,
    loadedPages: info.loadedPages ?? 1,
    loadedTaskCount: info.loadedTaskCount ?? info.tasks.length,
    nextPage: info.nextPage ?? null,
    ceilingReached: info.ceilingReached === true,
    ceilingMessage: info.ceilingMessage ?? null,
    loadingMore: false,
    loadMoreError: null
  })
}

let loadMoreInFlight = false
let customFieldsGeneration = 0
let timeEntriesGeneration = 0

/** Requests the next page of My Tasks exactly once under concurrent presses. */
export async function loadMoreMyTasks(): Promise<void> {
  const pageState = read(v.tasksPagination)
  if (loadMoreInFlight || pageState.loadingMore || !pageState.truncated || pageState.ceilingReached) return
  if (Date.now() < read(s.refreshBlockedUntil)) return
  loadMoreInFlight = true
  const nextPage = pageState.nextPage ?? pageState.loadedPages
  update(v.tasksPagination, (p) => ({ ...p, loadingMore: true, loadMoreError: null }))
  try {
    const req = plugin.request as unknown as (
      n: string,
      i?: TaskListPageRequest,
      o?: { timeoutMs?: number }
    ) => Promise<Result<ReturnType<typeof normalizeTaskListResult>>>
    const answer = await req('tasks.list', { refresh: false, page: nextPage }, { timeoutMs: 30_000 })
    if (!answer.ok) throw fromErrorShape(answer.error)
    const info = normalizeTaskListResult(answer.value)
    const current = read(s.tasks)
    const seen = new Set((current?.tasks ?? []).map((t) => t.id))
    const merged = current ? [...current.tasks, ...info.tasks.filter((t) => !seen.has(t.id))] : info.tasks
    set(s.tasks, { tasks: merged, fetchedAt: info.fetchedAt, stale: info.stale })
    set(v.tasksPagination, {
      truncated: info.truncated === true,
      loadedPages: info.loadedPages ?? nextPage + 1,
      loadedTaskCount: info.loadedTaskCount ?? merged.length,
      nextPage: info.nextPage ?? null,
      ceilingReached: info.ceilingReached === true,
      ceilingMessage: info.ceilingMessage ?? null,
      loadingMore: false,
      loadMoreError: null
    })
  } catch (error) {
    const shape = toErrorShape(error)
    if (shape.code === 'rate_limited') set(s.refreshBlockedUntil, Date.now() + (shape.retryAfterMs ?? 60_000))
    if (shape.code === 'auth_invalid' || shape.code === 'not_connected') void api.loadAuth()
    update(v.tasksPagination, (p) => ({ ...p, loadingMore: false, loadMoreError: shape }))
  } finally {
    loadMoreInFlight = false
  }
}

// ── F2: Remote task search ─────────────────────────────────────────────────

let remoteSearchRun = 0
let remoteSearchTimer: ReturnType<typeof setTimeout> | null = null

export function setRemoteSearchQuery(query: string): void {
  update(v.remoteSearch, (r) => ({ ...r, query }))
  if (remoteSearchTimer) {
    clearTimeout(remoteSearchTimer)
    remoteSearchTimer = null
  }
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    clearRemoteSearch()
    return
  }
  if (trimmed.length < 2) {
    update(v.remoteSearch, (r) => ({ ...r, loading: false, error: null }))
    return
  }
  remoteSearchTimer = setTimeout(() => {
    remoteSearchTimer = null
    void runRemoteSearch(trimmed)
  }, 300)
}

export function clearRemoteSearch(): void {
  remoteSearchRun++
  if (remoteSearchTimer) {
    clearTimeout(remoteSearchTimer)
    remoteSearchTimer = null
  }
  set(v.remoteSearch, { query: '', appliedQuery: '', tasks: [], truncated: false, loading: false, error: null })
}

export async function runRemoteSearch(explicitQuery?: string): Promise<void> {
  const query = (explicitQuery ?? read(v.remoteSearch).query).trim()
  if (query.length < 2) return
  if (remoteSearchTimer) {
    clearTimeout(remoteSearchTimer)
    remoteSearchTimer = null
  }
  const run = ++remoteSearchRun
  const teamId = read(s.auth)?.teamId ?? undefined
  update(v.remoteSearch, (r) => ({ ...r, query, loading: true, error: null }))
  try {
    const res = await v03Call('tasks.search', { query, ...(teamId ? { teamId } : {}) })
    if (run !== remoteSearchRun) return
    update(v.remoteSearch, (r) => ({
      ...r,
      appliedQuery: res.query || query,
      tasks: res.tasks,
      truncated: res.truncated === true || res.lastPage === false,
      loading: false,
      error: null
    }))
  } catch (error) {
    if (run !== remoteSearchRun) return
    const shape = toErrorShape(error)
    if (shape.code === 'auth_invalid' || shape.code === 'not_connected') void api.loadAuth()
    update(v.remoteSearch, (r) => ({ ...r, loading: false, error: shape }))
  }
}

// ── F3: Custom fields ──────────────────────────────────────────────────────

export async function loadCustomFields(taskId: string, listId?: string): Promise<void> {
  const generation = ++customFieldsGeneration
  set(v.customFieldsState, {
    taskId,
    items: [],
    loading: true,
    error: null,
    savingFieldIds: [],
    editingFieldId: null,
    draft: '',
    draftError: null
  })
  try {
    const items = await v03Call('customFields.list', { taskId, ...(listId ? { listId } : {}) })
    if (generation !== customFieldsGeneration || !api.isOpen(taskId) || read(v.customFieldsState)?.taskId !== taskId) return
    update(v.customFieldsState, (cf) => (cf && cf.taskId === taskId ? { ...cf, items, loading: false, error: null } : cf))
  } catch (error) {
    if (generation !== customFieldsGeneration || !api.isOpen(taskId) || read(v.customFieldsState)?.taskId !== taskId) return
    update(v.customFieldsState, (cf) => (cf && cf.taskId === taskId ? { ...cf, loading: false, error: toErrorShape(error) } : cf))
  }
}

export function isCustomFieldLocked(taskId: string, fieldId: string): boolean {
  return (read(v.lockedCustomFields)[taskId] ?? []).includes(fieldId)
}

export function startCustomFieldEdit(field: CustomFieldState): void {
  const initial =
    field.value === null
      ? ''
      : typeof field.value === 'object' && field.value !== null && !Array.isArray(field.value) && 'at' in field.value
        ? new Date(field.value.at).toISOString().slice(0, 10)
        : Array.isArray(field.value)
          ? field.value.join(', ')
          : String(field.value)
  update(v.customFieldsState, (cf) =>
    cf ? { ...cf, editingFieldId: field.definition.id, draft: initial, draftError: null } : cf
  )
}

export function patchCustomFieldDraft(draft: string): void {
  update(v.customFieldsState, (cf) => (cf ? { ...cf, draft, draftError: null } : cf))
}

export function cancelCustomFieldEdit(): void {
  update(v.customFieldsState, (cf) => (cf ? { ...cf, editingFieldId: null, draft: '', draftError: null } : cf))
}

export async function saveCustomField(taskId: string, fieldId: string, value: CustomFieldValue): Promise<void> {
  const cf = read(v.customFieldsState)
  if (!cf || cf.taskId !== taskId) return
  if (isCustomFieldLocked(taskId, fieldId) || cf.savingFieldIds.includes(fieldId)) return
  const snapshot = read(s.detail)?.task
  update(v.customFieldsState, (x) =>
    x && x.taskId === taskId ? { ...x, savingFieldIds: [...x.savingFieldIds, fieldId], draftError: null } : x
  )
  try {
    const fresh = await v03Call('customFields.set', {
      taskId,
      fieldId,
      value,
      ...(snapshot ? { expectedUpdatedAt: snapshot.updatedAt } : {})
    })
    if (!api.isOpen(taskId)) return
    update(s.detail, (d) => (d && d.taskId === taskId ? { ...d, task: fresh, error: null } : d))
    api.patchRows(fresh)
    update(v.customFieldsState, (x) => {
      if (!x || x.taskId !== taskId) return x
      return {
        ...x,
        items: x.items.map((it) => (it.definition.id === fieldId ? { ...it, value } : it)),
        savingFieldIds: x.savingFieldIds.filter((id) => id !== fieldId),
        editingFieldId: x.editingFieldId === fieldId ? null : x.editingFieldId,
        draft: x.editingFieldId === fieldId ? '' : x.draft,
        draftError: null
      }
    })
  } catch (error) {
    if (!api.isOpen(taskId)) return
    const shape = toErrorShape(error)
    if (shape.code === 'forbidden') {
      update(v.lockedCustomFields, (all) => {
        const cur = all[taskId] ?? []
        return cur.includes(fieldId) ? all : { ...all, [taskId]: [...cur, fieldId] }
      })
      update(v.customFieldsState, (x) =>
        x && x.taskId === taskId
          ? {
              ...x,
              savingFieldIds: x.savingFieldIds.filter((id) => id !== fieldId),
              editingFieldId: x.editingFieldId === fieldId ? null : x.editingFieldId
            }
          : x
      )
      set(s.notice, { tone: 'warning', text: 'No permission to edit this custom field. Only that field is locked.' })
      return
    }
    update(v.customFieldsState, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            savingFieldIds: x.savingFieldIds.filter((id) => id !== fieldId),
            draftError: api.messageFor(error)
          }
        : x
    )
  }
}

export function commitCustomFieldDraft(taskId: string, field: CustomFieldState): void {
  const raw = (read(v.customFieldsState)?.draft ?? '').trim()
  const type = field.definition.type
  if (type === 'number' || type === 'currency') {
    if (raw === '') {
      void saveCustomField(taskId, field.definition.id, null)
      return
    }
    const n = Number(raw)
    if (!Number.isFinite(n)) {
      update(v.customFieldsState, (cf) => (cf ? { ...cf, draftError: 'Enter a valid number.' } : cf))
      return
    }
    void saveCustomField(taskId, field.definition.id, n)
    return
  }
  if (type === 'date') {
    const parsed = parseDateInput(raw, Date.now())
    if (parsed === 'invalid') {
      update(v.customFieldsState, (cf) => (cf ? { ...cf, draftError: 'Try 2026-08-01, today, tomorrow or +7d.' } : cf))
      return
    }
    void saveCustomField(taskId, field.definition.id, parsed)
    return
  }
  if (type === 'url') {
    if (raw !== '' && !/^https?:\/\//i.test(raw)) {
      update(v.customFieldsState, (cf) => (cf ? { ...cf, draftError: 'Enter an http(s) URL.' } : cf))
      return
    }
    void saveCustomField(taskId, field.definition.id, raw === '' ? null : raw)
    return
  }
  if (type === 'labels') {
    const vals = raw === '' ? [] : raw.split(',').map((s) => s.trim()).filter(Boolean)
    void saveCustomField(taskId, field.definition.id, vals)
    return
  }
  if (type === 'users') {
    const ids = raw === '' ? [] : raw.split(',').map((s) => s.trim()).filter(Boolean)
    void saveCustomField(taskId, field.definition.id, ids)
    return
  }
  void saveCustomField(taskId, field.definition.id, raw === '' ? null : raw)
}

// ── F4: Time-entry history and manual entries ──────────────────────────────

function parseDateBound(raw: string): number | undefined | 'invalid' {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const parsed = parseDateInput(trimmed, Date.now())
  if (parsed === 'invalid' || parsed === null) return 'invalid'
  return parsed.at
}

export async function loadTimeEntries(taskId: string, reset = true): Promise<void> {
  const generation = ++timeEntriesGeneration
  const existing = read(v.timeEntriesState)
  const fromRaw = existing?.taskId === taskId ? existing.from : ''
  const toRaw = existing?.taskId === taskId ? existing.to : ''
  const from = parseDateBound(fromRaw)
  const to = parseDateBound(toRaw)
  if (from === 'invalid' || to === 'invalid') {
    update(v.timeEntriesState, (t) =>
      t && t.taskId === taskId ? { ...t, draftError: 'Date filter must look like 2026-08-01, today or +7d.' } : t
    )
    return
  }
  if (from !== undefined && to !== undefined && from > to) {
    update(v.timeEntriesState, (t) =>
      t && t.taskId === taskId ? { ...t, draftError: 'Start date must be on or before end date.' } : t
    )
    return
  }
  const page = reset || !existing || existing.taskId !== taskId ? 0 : existing.page + 1
  if (!reset && existing && existing.taskId === taskId && (existing.loading || existing.lastPage)) return
  set(v.timeEntriesState, {
    taskId,
    entries: reset || !existing || existing.taskId !== taskId ? [] : existing.entries,
    page,
    lastPage: reset ? false : existing?.lastPage ?? false,
    totalDurationMs: reset ? null : existing?.totalDurationMs ?? null,
    from: fromRaw,
    to: toRaw,
    loading: true,
    error: null,
    mutationError: null,
    savingEntryIds: existing?.taskId === taskId ? existing.savingEntryIds : [],
    composerOpen: existing?.taskId === taskId ? existing.composerOpen : false,
    editingEntryId: existing?.taskId === taskId ? existing.editingEntryId : null,
    draftStart: existing?.taskId === taskId ? existing.draftStart : '',
    draftDuration: existing?.taskId === taskId ? existing.draftDuration : '',
    draftDescription: existing?.taskId === taskId ? existing.draftDescription : '',
    draftError: null,
    confirmDeleteId: null
  })
  try {
    const res = await v03Call('time.entries', {
      taskId,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      page
    })
    if (generation !== timeEntriesGeneration || !api.isOpen(taskId) || read(v.timeEntriesState)?.taskId !== taskId) return
    update(v.timeEntriesState, (t) => {
      if (!t || t.taskId !== taskId) return t
      const seen = new Set(reset ? [] : t.entries.map((e) => e.id))
      const entries = reset ? res.entries : [...t.entries, ...res.entries.filter((e) => !seen.has(e.id))]
      return {
        ...t,
        entries,
        page: res.page,
        lastPage: res.lastPage,
        totalDurationMs: res.totalDurationMs ?? t.totalDurationMs,
        loading: false,
        error: null
      }
    })
  } catch (error) {
    if (generation !== timeEntriesGeneration || !api.isOpen(taskId) || read(v.timeEntriesState)?.taskId !== taskId) return
    update(v.timeEntriesState, (t) => (t && t.taskId === taskId ? { ...t, loading: false, error: toErrorShape(error) } : t))
  }
}

export function patchTimeRange(patch: { from?: string; to?: string }): void {
  update(v.timeEntriesState, (t) => (t ? { ...t, ...patch, draftError: null } : t))
}

export function openNewTimeEntry(): void {
  update(v.timeEntriesState, (t) =>
    t
      ? {
          ...t,
          composerOpen: true,
          editingEntryId: null,
          draftStart: 'today',
          draftDuration: '',
          draftDescription: '',
          draftError: null,
          mutationError: null
        }
      : t
  )
}

export function startEditTimeEntry(entry: TimeEntry): void {
  const startText = new Date(entry.start).toISOString().slice(0, 16).replace('T', ' ')
  const mins = Math.max(0, Math.round(entry.durationMs / 60_000))
  update(v.timeEntriesState, (t) =>
    t
      ? {
          ...t,
          composerOpen: true,
          editingEntryId: entry.id,
          draftStart: startText,
          draftDuration: `${mins}m`,
          draftDescription: entry.description,
          draftError: null,
          mutationError: null
        }
      : t
  )
}

export function closeTimeEntryComposer(): void {
  update(v.timeEntriesState, (t) =>
    t ? { ...t, composerOpen: false, editingEntryId: null, draftError: null } : t
  )
}

export function patchTimeEntryDraft(patch: { draftStart?: string; draftDuration?: string; draftDescription?: string }): void {
  update(v.timeEntriesState, (t) => (t ? { ...t, ...patch, draftError: null } : t))
}

export async function saveTimeEntry(taskId: string): Promise<void> {
  const t = read(v.timeEntriesState)
  if (!t || t.taskId !== taskId) return
  const parsedStart = parseDateInput(t.draftStart, Date.now())
  if (parsedStart === 'invalid' || parsedStart === null) {
    update(v.timeEntriesState, (x) => (x ? { ...x, draftError: 'Enter a start date such as today or 2026-08-01 09:00.' } : x))
    return
  }
  const durationMs = parseDuration(t.draftDuration)
  if (durationMs === 'invalid' || durationMs === null || durationMs <= 0) {
    update(v.timeEntriesState, (x) => (x ? { ...x, draftError: 'Duration must be positive (e.g. 45m or 1h 30m).' } : x))
    return
  }
  const entryId = t.editingEntryId
  const key = entryId ?? '__new__'
  if (t.savingEntryIds.includes(key)) return
  update(v.timeEntriesState, (x) =>
    x ? { ...x, savingEntryIds: [...x.savingEntryIds, key], draftError: null, mutationError: null } : x
  )
  try {
    if (entryId) {
      const updated = await v03Call('time.update', {
        entryId,
        taskId,
        start: parsedStart.at,
        durationMs,
        description: t.draftDescription.trim()
      })
      if (!api.isOpen(taskId)) return
      update(v.timeEntriesState, (x) =>
        x && x.taskId === taskId
          ? {
              ...x,
              entries: x.entries.map((e) => (e.id === entryId ? updated : e)),
              savingEntryIds: x.savingEntryIds.filter((id) => id !== key),
              composerOpen: false,
              editingEntryId: null,
              draftError: null
            }
          : x
      )
    } else {
      const created = await v03Call('time.create', {
        taskId,
        start: parsedStart.at,
        durationMs,
        description: t.draftDescription.trim()
      })
      if (!api.isOpen(taskId)) return
      update(v.timeEntriesState, (x) =>
        x && x.taskId === taskId
          ? {
              ...x,
              entries: [created, ...x.entries],
              savingEntryIds: x.savingEntryIds.filter((id) => id !== key),
              composerOpen: false,
              editingEntryId: null,
              draftError: null
            }
          : x
      )
    }
  } catch (error) {
    if (!api.isOpen(taskId)) return
    const shape = toErrorShape(error)
    const msg =
      shape.code === 'forbidden'
        ? `Plan restriction on ${entryId ? `entry ${entryId}` : 'manual entry'}: ClickUp does not allow this change.`
        : shape.code === 'auth_invalid'
          ? 'Authentication failed. Reconnect your ClickUp token.'
          : `${entryId ? `Entry ${entryId}: ` : ''}${api.messageFor(error)}`
    update(v.timeEntriesState, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            savingEntryIds: x.savingEntryIds.filter((id) => id !== key),
            mutationError: { entryId, code: shape.code, message: msg }
          }
        : x
    )
  }
}

export async function pressDeleteTimeEntry(taskId: string, entryId: string): Promise<void> {
  const t = read(v.timeEntriesState)
  if (!t || t.taskId !== taskId) return
  if (t.confirmDeleteId !== entryId) {
    update(v.timeEntriesState, (x) => (x && x.taskId === taskId ? { ...x, confirmDeleteId: entryId, mutationError: null } : x))
    return
  }
  if (t.savingEntryIds.includes(entryId)) return
  update(v.timeEntriesState, (x) =>
    x && x.taskId === taskId ? { ...x, savingEntryIds: [...x.savingEntryIds, entryId], confirmDeleteId: null } : x
  )
  try {
    await v03Call('time.delete', { entryId, taskId })
    if (!api.isOpen(taskId)) return
    update(v.timeEntriesState, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            entries: x.entries.filter((e) => e.id !== entryId),
            savingEntryIds: x.savingEntryIds.filter((id) => id !== entryId),
            mutationError: null
          }
        : x
    )
  } catch (error) {
    if (!api.isOpen(taskId)) return
    const shape = toErrorShape(error)
    const msg =
      shape.code === 'forbidden'
        ? `Plan restriction on entry ${entryId}: ClickUp does not allow deleting this entry.`
        : `Entry ${entryId}: ${api.messageFor(error)}`
    update(v.timeEntriesState, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            savingEntryIds: x.savingEntryIds.filter((id) => id !== entryId),
            mutationError: { entryId, code: shape.code, message: msg }
          }
        : x
    )
  }
}

// ── F5: Orca execution lifecycle actions ───────────────────────────────────

// Backend lifecycle state is link-oriented. Normalize it to the compact UI shape.
function normalizeWorkspaceLifecycle(raw: unknown): import('./v03-protocol').WorkspaceLifecycleState {
  const state = raw as { taskId?: unknown; links?: unknown; supported?: Record<string, unknown>; linked?: unknown; capabilities?: unknown }
  if (typeof state.linked === 'boolean' && state.capabilities && typeof state.capabilities === 'object') return raw as import('./v03-protocol').WorkspaceLifecycleState
  const links = Array.isArray(state.links) ? state.links as Array<Record<string, unknown>> : []
  const link = links.find((item) => item.exists !== false) ?? null
  const agents = Array.isArray(link?.agents) ? link?.agents as Array<Record<string, unknown>> : []
  const working = agents.some((agent) => agent.state === 'working') || link?.workspaceState === 'working'
  const status = working ? 'running' : link ? (link.workspaceState === 'done' || link.workspaceState === 'inactive' ? 'stopped' : 'idle') : 'unknown'
  const supported = state.supported ?? {}
  const cap = (key: string, reason: string) => ({ supported: supported[key] === true, reason: supported[key] === true ? null : reason })
  return {
    taskId: typeof state.taskId === 'string' ? state.taskId : '',
    linked: link !== null,
    workspaceId: typeof link?.workspaceId === 'string' ? link.workspaceId : null,
    workspaceName: typeof link?.workspaceName === 'string' ? link.workspaceName : null,
    branch: typeof link?.branch === 'string' ? link.branch : null,
    path: typeof link?.path === 'string' ? link.path : null,
    agentStatus: status,
    capabilities: {
      open: cap('open', 'Open is unavailable.'),
      resume: cap('resume', 'This Orca host cannot resume agents.'),
      stop: cap('stop', 'This Orca host cannot stop agents.'),
      copyBranch: cap('copyBranch', 'No branch is available.'),
      copyPath: cap('copyPath', 'No workspace path is available.'),
      forget: cap('forget', 'Forget is unavailable.')
    }
  }
}

export async function loadWorkspaceLifecycle(taskId: string): Promise<void> {
  set(v.workspaceLifecycle, {
    taskId,
    data: null,
    loading: true,
    error: null,
    inFlightAction: null,
    confirmAction: null,
    notice: null
  })
  try {
    const data = normalizeWorkspaceLifecycle(await v03Call('workspace.lifecycle', { taskId }))
    if (!api.isOpen(taskId) || read(v.workspaceLifecycle)?.taskId !== taskId) return
    update(v.workspaceLifecycle, (wl) => (wl && wl.taskId === taskId ? { ...wl, data, loading: false, error: null } : wl))
  } catch (error) {
    if (!api.isOpen(taskId) || read(v.workspaceLifecycle)?.taskId !== taskId) return
    update(v.workspaceLifecycle, (wl) =>
      wl && wl.taskId === taskId ? { ...wl, loading: false, error: toErrorShape(error) } : wl
    )
  }
}

export function cancelLifecycleConfirm(): void {
  update(v.workspaceLifecycle, (wl) => (wl ? { ...wl, confirmAction: null } : wl))
}

/**
 * Triggers an explicit, user-initiated workspace lifecycle action.
 * Double presses are ignored while an action is in flight; stop/forget require two presses.
 */
export async function runWorkspaceLifecycleAction(taskId: string, action: WorkspaceLifecycleAction): Promise<void> {
  const wl = read(v.workspaceLifecycle)
  if (!wl || wl.taskId !== taskId || !wl.data) return
  if (wl.inFlightAction !== null) return
  const cap = wl.data.capabilities[action]
  if (!cap.supported) return
  if ((action === 'stop' || action === 'forget') && wl.confirmAction !== action) {
    update(v.workspaceLifecycle, (x) => (x && x.taskId === taskId ? { ...x, confirmAction: action, notice: null } : x))
    return
  }
  update(v.workspaceLifecycle, (x) =>
    x && x.taskId === taskId ? { ...x, inFlightAction: action, confirmAction: null, notice: null } : x
  )
  try {
    const res = await v03Call('workspace.action', { taskId, action })
    if (!api.isOpen(taskId)) return
    const normalized = res.state ? normalizeWorkspaceLifecycle(res.state) : null
    update(v.workspaceLifecycle, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            data: normalized ?? (action === 'forget' && x.data ? { ...x.data, linked: false, workspaceId: null, workspaceName: null } : x.data),
            inFlightAction: null,
            notice: { tone: 'success' as const, text: res.message ?? `Action "${action}" finished.` }
          }
        : x
    )
  } catch (error) {
    if (!api.isOpen(taskId)) return
    update(v.workspaceLifecycle, (x) =>
      x && x.taskId === taskId
        ? {
            ...x,
            inFlightAction: null,
            notice: { tone: 'danger' as const, text: api.messageFor(error) }
          }
        : x
    )
  }
}

// ── F7: Saved views and grouping ───────────────────────────────────────────

export function getSavedViews(): SavedView[] {
  return normalizeSavedViews(read(v.savedViews))
}

export function toggleSavedViewsOpen(): void {
  update(v.savedViewsOpen, (open) => !open)
}

export function setSavedViewNameDraft(name: string): void {
  set(v.savedViewNameDraft, name)
}

export function setGroupBy(groupBy: TaskGroupBy): void {
  set(v.taskGroupBy, groupBy)
}

export function saveCurrentView(): void {
  const name = read(v.savedViewNameDraft).trim()
  if (!name) return
  const f = normalizeFilter(read(s.filter))
  const groupBy = read(v.taskGroupBy)
  const existing = getSavedViews()
  const next: SavedView = {
    id: `view_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.slice(0, 80),
    filter: {
      query: f.query,
      listId: f.listId,
      presets: [...f.presets],
      priority: f.priority,
      due: f.due,
      sort: f.sort
    },
    groupBy,
    createdAt: Date.now()
  }
  set(v.savedViews, [next, ...existing].slice(0, 25))
  set(v.savedViewNameDraft, '')
}

export function applySavedView(viewId: string): void {
  const target = getSavedViews().find((item) => item.id === viewId)
  if (!target) return
  const filter: TaskFilter = normalizeFilter({
    query: target.filter.query,
    listId: target.filter.listId,
    presets: target.filter.presets as TaskPreset[],
    priority: target.filter.priority as PriorityFilter,
    due: target.filter.due as DueFilter,
    sort: target.filter.sort as TaskSort
  })
  set(s.filter, filter)
  set(v.taskGroupBy, target.groupBy)
}

export function deleteSavedView(viewId: string): void {
  set(
    v.savedViews,
    getSavedViews().filter((item) => item.id !== viewId)
  )
}

// ── F7: Bulk actions ───────────────────────────────────────────────────────

export function toggleBulkMode(): void {
  update(v.bulkState, (b) =>
    b.active
      ? { ...b, active: false, selectedIds: [], confirming: false, results: null, error: null }
      : { ...b, active: true, selectedIds: [], confirming: false, results: null, error: null }
  )
}

export function toggleBulkTaskSelection(taskId: string): void {
  update(v.bulkState, (b) => {
    const selected = b.selectedIds.includes(taskId)
      ? b.selectedIds.filter((id) => id !== taskId)
      : [...b.selectedIds, taskId]
    return { ...b, selectedIds: selected, confirming: false, error: null }
  })
}

export function selectAllVisibleTasks(tasks: readonly TaskSummary[]): void {
  update(v.bulkState, (b) => ({
    ...b,
    selectedIds: tasks.map((t) => t.id),
    confirming: false,
    error: null
  }))
}

export function clearBulkSelection(): void {
  update(v.bulkState, (b) => ({ ...b, selectedIds: [], confirming: false, results: null, error: null }))
}

export function patchBulkState(patch: Partial<v.BulkState>): void {
  update(v.bulkState, (b) => ({ ...b, ...patch, confirming: patch.confirming ?? false, error: null }))
}

function buildBulkAction(b: v.BulkState): BulkPatchAction | string {
  switch (b.actionKind) {
    case 'status':
      return b.statusValue.trim() ? { kind: 'status', value: b.statusValue.trim() } : 'Enter a status name.'
    case 'priority':
      return {
        kind: 'priority',
        value: b.priorityValue === 'none' ? null : (b.priorityValue as Priority)
      }
    case 'assignee':
      return b.userIdValue.trim()
        ? { kind: 'assignee', mode: b.memberMode, userId: b.userIdValue.trim() }
        : 'Enter an assignee user id.'
    case 'watcher':
      return b.userIdValue.trim()
        ? { kind: 'watcher', mode: b.memberMode, userId: b.userIdValue.trim() }
        : 'Enter a watcher user id.'
    case 'tag':
      return b.tagValue.trim() ? { kind: 'tag', mode: b.tagMode, name: b.tagValue.trim() } : 'Enter a tag name.'
    case 'dueDate': {
      const parsed = parseDateInput(b.dueValue, Date.now())
      if (parsed === 'invalid') return 'Try 2026-08-01, today, tomorrow or +7d (empty clears).'
      return { kind: 'dueDate', value: parsed }
    }
  }
}

export function requestBulkConfirm(): void {
  const b = read(v.bulkState)
  if (b.selectedIds.length === 0) {
    update(v.bulkState, (x) => ({ ...x, error: 'Select at least one task.' }))
    return
  }
  const built = buildBulkAction(b)
  if (typeof built === 'string') {
    update(v.bulkState, (x) => ({ ...x, error: built }))
    return
  }
  update(v.bulkState, (x) => ({ ...x, confirming: true, error: null }))
}

export function cancelBulkConfirm(): void {
  update(v.bulkState, (x) => ({ ...x, confirming: false }))
}

export async function executeBulkAction(taskIdsOverride?: string[], actionOverride?: BulkPatchAction): Promise<void> {
  const b = read(v.bulkState)
  if (b.running) return
  const taskIds = taskIdsOverride ?? b.selectedIds
  const action = actionOverride ?? buildBulkAction(b)
  if (taskIds.length === 0 || typeof action === 'string') {
    update(v.bulkState, (x) => ({ ...x, error: typeof action === 'string' ? action : 'Select at least one task.', confirming: false }))
    return
  }
  update(v.bulkState, (x) => ({ ...x, running: true, confirming: false, error: null, lastAction: action }))
  try {
    const res = await v03Call('tasks.bulkPatch', { taskIds, action })
    for (const item of res.results) {
      if (item.ok && item.task) api.patchRows(item.task)
    }
    update(v.bulkState, (x) => ({ ...x, running: false, results: res.results }))
  } catch (error) {
    update(v.bulkState, (x) => ({ ...x, running: false, error: api.messageFor(error) }))
  }
}

export async function retryFailedBulkItems(): Promise<void> {
  const b = read(v.bulkState)
  if (!b.results || !b.lastAction) return
  const failedIds = b.results.filter((r) => !r.ok).map((r) => r.taskId)
  if (failedIds.length === 0) return
  await executeBulkAction(failedIds, b.lastAction)
}

/** Grouping helper for F7 saved views. */
export function groupTasksByMode(
  tasks: readonly TaskSummary[],
  filter: TaskFilter,
  groupBy: TaskGroupBy,
  now: number
): s.TaskGroup[] {
  if (groupBy === 'status') return s.groupTasks(tasks, filter, now)
  const base = s.groupTasks(tasks, filter, now).flatMap((g) => g.tasks)
  if (groupBy === 'none') {
    return base.length > 0 ? [{ status: 'All tasks', type: 'open', tasks: base }] : []
  }
  const map = new Map<string, s.TaskGroup>()
  for (const t of base) {
    const key =
      groupBy === 'priority'
        ? (t.priority ?? 'No priority')
        : t.location || t.list.name
    const existing = map.get(key) ?? { status: key, type: t.status.type, tasks: [] }
    existing.tasks.push(t)
    map.set(key, existing)
  }
  if (groupBy === 'priority') {
    const order = ['urgent', 'high', 'normal', 'low', 'No priority']
    return [...map.values()].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
  }
  return [...map.values()].sort((a, b) => a.status.localeCompare(b.status))
}
