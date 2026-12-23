// Panel actions: the only panel code that calls plugin.request or writes atoms after a reply.
// Views call these functions from onPress/onChange handlers and never talk to the worker themselves.
import { plugin, read, set, shell, update, type PluginRequests } from 'orca'
import { errorCodeOf, fromErrorShape, type ErrorCode, messageOf, PluginError, toErrorShape } from '../shared/errors'
import type { Result } from '../shared/errors'
import type { TaskDetail, TaskSearchResult, TaskSummary } from '../shared/model'
import { EMPTY_FILTER, normalizeFilter, normalizePresets, type TaskFilter, type TaskPreset } from '../shared/task-filter'
import * as s from './state'
import { clearRemoteSearch, loadCustomFields, loadTimeEntries, loadWorkspaceLifecycle, syncPaginationFromResult } from './v03-actions'

type Name = keyof PluginRequests
type Value<K extends Name> = PluginRequests[K] extends { output: Result<infer T> } ? T : never
type Input<K extends Name> = PluginRequests[K] extends { input: infer I } ? I : undefined

/** plugin.request with the Result envelope unwrapped: resolves the value or throws PluginError. */
async function requestValue<K extends Name>(name: K, input: unknown, timeoutMs: number): Promise<Value<K>> {
  const request = plugin.request as unknown as (n: string, i?: unknown, o?: { timeoutMs?: number }) => Promise<Result<Value<K>>>
  let answer: Result<Value<K>>
  try {
    answer = await request(name, input, { timeoutMs })
  } catch (error) {
    throw new PluginError(errorCodeOf(error), messageOf(error))
  }
  if (!answer.ok) throw fromErrorShape(answer.error)
  return answer.value
}

/** Ordinary ClickUp/control-plane call. Workspace creation can take longer and uses its own timeout. */
export async function call<K extends Name>(name: K, ...input: Input<K> extends undefined ? [] : [Input<K>]): Promise<Value<K>> {
  return requestValue(name, input[0], 30_000)
}

export async function callWithTimeout<K extends Name>(name: K, input: Input<K>, timeoutMs: number): Promise<Value<K>> {
  return requestValue(name, input, timeoutMs)
}

export const MESSAGES: Record<ErrorCode, string> = {
  not_connected: 'Connect ClickUp to continue.',
  auth_invalid: 'ClickUp did not accept this token. Copy it again from ClickUp → Settings → Apps → API Token (it starts with pk_).',
  rate_limited: 'ClickUp is rate limiting requests. Try again in a minute.',
  clickup_unavailable: 'Could not reach ClickUp. Check your connection and refresh.',
  not_found: 'That item no longer exists or you lost access to it.',
  invalid_input: 'That did not look right.',
  forbidden: 'Your ClickUp plan does not allow that. Locked fields stay read-only.',
  conflict: 'This task changed in ClickUp. It was reloaded; your text is kept.',
  secrets_unavailable: 'This system has no keychain, so the token cannot be stored safely. On Linux, install and unlock GNOME Keyring or KWallet, then restart Orca.',
  orca_failed: 'Orca could not finish that action.',
  timeout: 'Orca did not answer in time.'
}

/** What to show for an error: ClickUp's own wording for input errors, a fixed sentence otherwise. */
export function messageFor(error: unknown): string {
  const shape = toErrorShape(error)
  return shape.code === 'invalid_input' || shape.code === 'orca_failed' || shape.code === 'conflict' ? shape.message || MESSAGES[shape.code] : MESSAGES[shape.code]
}

async function run<T>(label: string, work: () => Promise<T>): Promise<T | undefined> {
  set(s.busy, label)
  set(s.notice, null)
  try {
    return await work()
  } catch (error) {
    const shape = toErrorShape(error)
    if (shape.code === 'auth_invalid' || shape.code === 'not_connected') void loadAuth()
    set(s.notice, { tone: 'danger', text: messageFor(error) })
    return undefined
  } finally {
    set(s.busy, null)
  }
}

function resetTaskIntegrations(): void {
  set(s.time, null)
  set(s.orcaLinks, {})
  set(s.orcaOpening, null)
  set(s.orcaUnlinking, null)
  set(s.orcaProjectChoices, {})
  set(s.createTask, {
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
}

// ── Auth ───────────────────────────────────────────────────────────────────

export async function loadAuth(): Promise<void> {
  try {
    set(s.auth, await call('auth.state'))
  } catch (error) {
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  }
  if (read(s.activeTab) === 'settings') void loadOrcaSettings()
}

export async function connect(): Promise<void> {
  const token = read(s.tokenDraft)
  const state = await run('Connecting…', () => call('auth.connect', { token }))
  if (!state) return
  set(s.tokenDraft, '')
  set(s.auth, state)
  if (state.teamId) await loadTasks(false)
}

export async function disconnect(): Promise<void> {
  const state = await run('Disconnecting…', () => call('auth.disconnect'))
  if (!state) return
  set(s.auth, state)
  set(s.tasks, null)
  set(s.screen, { name: 'list' })
  clearRemoteSearch()
  resetBrowse()
  resetTaskIntegrations()
}

export async function selectTeam(teamId: string): Promise<void> {
  const state = await run('Switching Workspace…', () => call('auth.selectTeam', { teamId }))
  if (!state) return
  set(s.auth, state)
  set(s.tasks, null)
  resetBrowse()
  resetTaskIntegrations()
  await loadTasks(true)
  if (read(s.activeTab) === 'browse') void ensureBrowse()
}

// ── Tasks ──────────────────────────────────────────────────────────────────
// Search generations ensure a slower response for an older query cannot replace newer results.
let searchGeneration = 0
export async function searchTasks(query: string, page = 0): Promise<TaskSearchResult | undefined> {
  const generation = ++searchGeneration
  const result = await call('tasks.search', { query, page })
  return generation === searchGeneration ? result : undefined
}


/** Cached list first; refreshes once when it is stale. */
export async function loadTasks(refresh: boolean): Promise<void> {
  if (refresh && Date.now() < read(s.refreshBlockedUntil)) return
  set(s.refreshing, true)
  try {
    const result = await call('tasks.list', { refresh })
    set(s.tasks, result)
    syncPaginationFromResult(result)
    set(s.tasksError, null)
    void loadOrcaLinks(result.tasks.slice(0, 100).map((t) => t.id))
    if (result.stale && !refresh) await loadTasks(true)
  } catch (error) {
    const shape = toErrorShape(error)
    set(s.tasksError, shape)
    if (shape.code === 'rate_limited') set(s.refreshBlockedUntil, Date.now() + (shape.retryAfterMs ?? 60_000))
    if (shape.code === 'auth_invalid' || shape.code === 'not_connected') void loadAuth()
  } finally {
    set(s.refreshing, false)
  }
}

function withPreset(f: TaskFilter, id: TaskPreset): TaskFilter {
  const on = normalizePresets(f.presets)
  return { ...f, presets: normalizePresets(on.includes(id) ? on.filter((p) => p !== id) : [...on, id]) }
}

/** Changes some My tasks filter fields. */
export function patchFilter(patch: Partial<TaskFilter>): void {
  update(s.filter, (f) => normalizeFilter({ ...normalizeFilter(f), ...patch }))
}

export function togglePreset(id: TaskPreset): void {
  update(s.filter, (f) => withPreset(normalizeFilter(f), id))
}

export function clearFilters(): void {
  set(s.filter, EMPTY_FILTER)
}

/** Opens or closes a tab's filter box. */
export function toggleFiltersOpen(which: 'tasks' | 'browse'): void {
  update(s.filtersOpen, (o) => ({ ...o, [which]: !o[which] }))
}

// ── Detail ────────────────────────────────────────────────

export async function openTask(taskId: string, backTo: string | null = null, initialTask?: TaskDetail): Promise<void> {
  set(s.screen, { name: 'detail', taskId, backTo })
  set(s.notice, null)
  set(s.detail, { taskId, task: null, statuses: null, error: null })
  set(s.replies, {})
  set(s.descriptionExpanded, false)
  if (read(s.editing)?.taskId !== taskId) set(s.editing, null)
  if (read(s.picker)?.taskId !== taskId) set(s.picker, null)
  set(s.spaceTags, null)
  set(s.time, { taskId, entry: null, loading: true, error: null, action: null })
  void loadTimer(taskId)
  void loadOrcaLinks([taskId], { includeAgents: true })
  void loadOrcaSettings()
  void loadComments(taskId, false)
  void loadCustomFields(taskId)
  void loadTimeEntries(taskId, true)
  void loadWorkspaceLifecycle(taskId)
  try {
    const task = initialTask?.id === taskId ? initialTask : await call('tasks.get', { taskId })
    const statuses = await call('tasks.statuses', { listId: task.list.id })
    if (!isOpen(taskId)) return
    set(s.detail, { taskId, task, statuses, error: null })
  } catch (error) {
    update(s.detail, (d) => (d && d.taskId === taskId ? { ...d, error: toErrorShape(error) } : d))
  }
}

export function isOpen(taskId: string): boolean {
  const screen = read(s.screen)
  return screen.name === 'detail' && screen.taskId === taskId
}

/** The newest comments of a task, or the next older page. Answers for a task no longer open are dropped. */
export async function loadComments(taskId: string, older: boolean): Promise<void> {
  const before = older ? read(s.comments)?.next ?? undefined : undefined
  if (older && !before) return
  // A reload keeps the comments on screen until the fresh page arrives.
  update(s.comments, (c) =>
    c && c.taskId === taskId ? { ...c, loading: true, error: null } : { taskId, comments: [], next: null, loading: true, error: null }
  )
  try {
    const page = await call('tasks.comments', { taskId, ...(before ? { before } : {}) })
    if (!isOpen(taskId) || read(s.comments)?.taskId !== taskId) return
    update(s.comments, (c) =>
      c ? { ...c, comments: older ? [...c.comments, ...page.comments] : page.comments, next: page.next, loading: false, error: null } : c
    )
  } catch (error) {
    if (!isOpen(taskId) || read(s.comments)?.taskId !== taskId) return
    update(s.comments, (c) => (c ? { ...c, loading: false, error: toErrorShape(error) } : c))
  }
}

export function toggleDescription(): void {
  update(s.descriptionExpanded, (open) => !open)
}

/** Opens or closes a comment's thread; opening fetches its replies (fresh each time). */
export async function toggleReplies(commentId: string): Promise<void> {
  const current = read(s.replies)[commentId]
  if (current?.open) {
    update(s.replies, (all) => ({ ...all, [commentId]: { ...current, open: false } }))
    return
  }
  const taskId = read(s.comments)?.taskId
  update(s.replies, (all) => ({
    ...all,
    [commentId]: { open: true, loading: true, items: current?.items ?? null, error: null }
  }))
  try {
    const items = await call('tasks.replies', { commentId })
    if (!taskId || !isOpen(taskId)) return
    update(s.replies, (all) => (all[commentId] ? { ...all, [commentId]: { ...all[commentId]!, loading: false, items, error: null } } : all))
  } catch (error) {
    if (!taskId || !isOpen(taskId)) return
    update(s.replies, (all) =>
      all[commentId] ? { ...all, [commentId]: { ...all[commentId]!, loading: false, error: toErrorShape(error) } } : all
    )
  }
}

/** Fetches a failed thread again, keeping it open. */
export async function retryReplies(commentId: string): Promise<void> {
  update(s.replies, (all) => {
    const { [commentId]: _gone, ...rest } = all
    return rest
  })
  await toggleReplies(commentId)
}

/**
 * Re-fetches the open task, its statuses, comments and open threads, keeping what is on screen
 * (forms, expanded description) until the answers arrive.
 */
export async function reloadTask(): Promise<void> {
  const d = read(s.detail)
  const screen = read(s.screen)
  if (!d || screen.name !== 'detail' || read(s.detailRefreshing)) return
  if (!d.task) {
    await openTask(d.taskId, screen.backTo)
    return
  }
  const taskId = d.taskId
  const openThreads = Object.entries(read(s.replies)).filter(([, r]) => r.open).map(([id]) => id)
  set(s.detailRefreshing, true)
  set(s.notice, null)
  void loadTimer(taskId)
  void loadOrcaLinks([taskId], { refresh: true, includeAgents: true })
  void loadComments(taskId, false)
  void loadCustomFields(taskId)
  void loadTimeEntries(taskId, true)
  void loadWorkspaceLifecycle(taskId)
  try {
    const task = await call('tasks.get', { taskId })
    const statuses = await call('tasks.statuses', { listId: task.list.id })
    if (!isOpen(taskId)) return
    update(s.detail, (x) => (x && x.taskId === taskId ? { ...x, task, statuses, error: null } : x))
    patchRows(task)
    set(s.replies, {})
    for (const id of openThreads) void toggleReplies(id)
  } catch (error) {
    if (isOpen(taskId)) set(s.notice, { tone: 'danger', text: messageFor(error) })
  } finally {
    set(s.detailRefreshing, false)
  }
}

/** Back to the parent task when this one was opened from it, else to the list (on the tab that was active). */
export function back(): void {
  const screen = read(s.screen)
  const parent = screen.name === 'detail' ? screen.backTo : null
  if (parent) {
    void openTask(parent)
    return
  }
  set(s.screen, { name: 'list' })
  set(s.detail, null)
  set(s.comments, null)
  set(s.replies, {})
  set(s.notice, null)
}

/** Keeps the loaded My tasks and Browse rows in step with a task just fetched. */
export function patchRows(task: TaskSummary): void {
  const patch = (t: TaskSummary): TaskSummary =>
    t.id === task.id ? { ...t, status: task.status, name: task.name, priority: task.priority, dueDate: task.dueDate } : t
  update(s.browseTasks, (b) => (b && b.tasks.some((t) => t.id === task.id) ? { ...b, tasks: b.tasks.map(patch) } : b))
  update(s.tasks, (r) => (r && r.tasks.some((t) => t.id === task.id) ? { ...r, tasks: r.tasks.map(patch) } : r))
}

/** Only from a press: Orca refuses openExternal without a user gesture. */
export async function openInClickUp(url: string): Promise<void> {
  if (!/^https:\/\/app\.clickup\.com\//.test(url)) return
  await shell.openExternal(url)
}

/** Copies the open task's link; the notice says whether it worked. */
export async function copyTaskUrl(url: string): Promise<void> {
  const done = await run('Copying…', () => call('clipboard.copyTaskUrl', { url }))
  if (done) set(s.notice, { tone: 'success', text: 'Task link copied.' })
}

/** Only from a press. Opens ClickUp's token page or the token help page; any other url is ignored. */
export async function openExternalLink(url: string): Promise<void> {
  if (!url.startsWith('https://developer.clickup.com/') && url !== 'https://app.clickup.com/settings/apps') return
  await shell.openExternal(url)
}

/** Only from a press, and only for an https url of the open task's attachments. */
export async function openAttachment(id: string): Promise<void> {
  const url = read(s.detail)?.task?.attachments.find((a) => a.id === id)?.url
  if (!url || !url.startsWith('https://')) {
    set(s.notice, { tone: 'warning', text: 'That attachment has no safe link to open.' })
    return
  }
  await shell.openExternal(url)
}

// ── Time tracking and Orca execution ──────────────────────────────────────

/** Loads the running ClickUp timer when a detail opens. No polling: elapsed time is rendered by RelativeTime. */
export async function loadTimer(taskId: string): Promise<void> {
  update(s.time, (t) =>
    t?.taskId === taskId ? { ...t, loading: true, error: null } : { taskId, entry: null, loading: true, error: null, action: null }
  )
  try {
    const entry = await call('time.current')
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, entry, loading: false, error: null } : t))
  } catch (error) {
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, loading: false, error: toErrorShape(error) } : t))
  }
}

/** Starts this task's timer. The worker does the authoritative singleton check and may answer conflict. */
export async function startTimer(taskId: string): Promise<void> {
  const current = read(s.time)
  if (current?.action) return
  update(s.time, (t) =>
    t?.taskId === taskId ? { ...t, action: 'start' as const, error: null } : { taskId, entry: null, loading: false, error: null, action: 'start' as const }
  )
  try {
    const entry = await call('time.start', { taskId })
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, entry, action: null, error: null } : t))
    set(s.notice, { tone: 'success', text: 'ClickUp timer started.' })
  } catch (error) {
    const shape = toErrorShape(error)
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, action: null, error: shape } : t))
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  }
}

/** Stops whichever timer is running. Starting on another task afterwards is then a deliberate second press. */
export async function stopTimer(): Promise<void> {
  const state = read(s.time)
  if (!state || state.action) return
  const taskId = state.taskId
  update(s.time, (t) => (t?.taskId === taskId ? { ...t, action: 'stop' as const, error: null } : t))
  try {
    await call('time.stop')
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, entry: null, action: null, error: null } : t))
    set(s.notice, { tone: 'success', text: 'ClickUp timer stopped.' })
    void reloadTask()
  } catch (error) {
    const shape = toErrorShape(error)
    update(s.time, (t) => (t?.taskId === taskId ? { ...t, action: null, error: shape } : t))
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  }
}

let nextOrcaLinksRun = 1
const orcaLinksRunByTask = new Map<string, number>()

/**
 * Loads stored task ↔ Orca workspace links. An absent map value means no link, not "unknown"; links
 * never load in the background and the read is skipped entirely when there is nothing stored.
 */
export async function loadOrcaLinks(taskIds: string[], options: { refresh?: boolean; includeAgents?: boolean } = {}): Promise<void> {
  const wanted = [...new Set(taskIds.filter((id) => id !== ''))].slice(0, 100)
  const wantsAgents = options.includeAgents === true
  const current = read(s.orcaLinks)
  const missing = wanted.filter((id) => options.refresh === true || current[id] === undefined || (wantsAgents && !current[id]!.agentsLoaded))
  if (missing.length === 0) return
  const run = nextOrcaLinksRun++
  for (const id of missing) orcaLinksRunByTask.set(id, run)
  const currentRun = (id: string) => orcaLinksRunByTask.get(id) === run
  update(s.orcaLinks, (all) => {
    const next = { ...all }
    for (const id of missing) {
      next[id] = { links: next[id]?.links ?? [], loading: true, error: null, agentsLoaded: next[id]?.agentsLoaded ?? false }
    }
    return next
  })
  try {
    const result = await call('orca.links', { taskIds: missing, includeAgents: wantsAgents })
    update(s.orcaLinks, (all) => {
      const next = { ...all }
      for (const id of missing) {
        if (!currentRun(id)) continue
        const previous = next[id]
        const incoming = result[id] ?? []
        const links = wantsAgents
          ? incoming
          : incoming.map((link) => {
              const before = previous?.links.find((l) => l.workspaceId === link.workspaceId)
              return before && before.agents.length > 0 ? { ...link, agents: before.agents } : link
            })
        next[id] = { links, loading: false, error: null, agentsLoaded: wantsAgents }
      }
      return next
    })
  } catch (error) {
    update(s.orcaLinks, (all) => {
      const next = { ...all }
      for (const id of missing) {
        if (!currentRun(id)) continue
        next[id] = { links: next[id]?.links ?? [], loading: false, error: toErrorShape(error), agentsLoaded: next[id]?.agentsLoaded ?? false }
      }
      return next
    })
  }
}

export async function refreshOrcaLinks(taskId: string): Promise<void> {
  const detailOpen = isOpen(taskId)
  await loadOrcaLinks([taskId], { refresh: true, includeAgents: detailOpen })
}

/** Remembers a project selection in the open detail until Start makes it the per-List choice. */
export function chooseTaskOrcaProject(taskId: string, selectValue: string): void {
  update(s.orcaProjectChoices, (all) => ({ ...all, [taskId]: selectValue }))
}

/** Creates an Orca workspace for the open ClickUp task and starts the configured agent when set. */
export async function startOrca(taskId: string): Promise<void> {
  if (read(s.orcaStarting)) return
  set(s.orcaStarting, true)
  set(s.notice, null)
  try {
    const overrideKey = read(s.orcaProjectChoices)[taskId]
    const override = overrideKey ? s.parseOrcaProjectKey(overrideKey) : null
    // Do not drop a stale choice here: the worker validates it against fresh projects, so a
    // removed project becomes an explicit error instead of silently starting in the fallback.
    const validOverride = override?.projectId ? override : null
    const input = validOverride?.projectId
      ? { taskId, projectId: validOverride.projectId, projectHostId: validOverride.projectHostId }
      : { taskId }
    const result = await callWithTimeout('orca.start', input, 120_000)
    update(s.orcaLinks, (all) => {
      const existing = all[taskId]?.links ?? []
      return {
        ...all,
        [taskId]: {
          links: [result.link, ...existing.filter((l) => l.workspaceId !== result.link.workspaceId)],
          loading: false,
          error: null,
          agentsLoaded: false
        }
      }
    })
    void loadOrcaLinks([taskId], { refresh: true, includeAgents: true })
    // The worker has now persisted/cleared the per-List choice. Refresh that authoritative state,
    // then drop the temporary detail override so a default-following choice really follows it.
    void loadOrcaSettings(true).then(() => {
      update(s.orcaProjectChoices, (all) => {
        const next = { ...all }
        delete next[taskId]
        return next
      })
    })
    if (result.agentWarning) {
      set(s.notice, { tone: 'warning', text: `Workspace created, but the agent did not start: ${result.agentWarning}` })
    } else {
      set(s.notice, {
        tone: 'success',
        text: result.agentStarted ? 'Orca workspace created and agent started.' : 'Orca workspace created.'
      })
    }
  } catch (error) {
    const shape = toErrorShape(error)
    set(s.notice, {
      tone: shape.code === 'timeout' ? 'warning' : 'danger',
      text:
        shape.code === 'timeout'
          ? 'Orca is taking longer than two minutes. If creation is still running in the background, the workspace appears here when it finishes.'
          : messageFor(error)
    })
  } finally {
    set(s.orcaStarting, false)
  }
}

export async function openOrcaWorkspace(workspaceId: string): Promise<void> {
  if (read(s.orcaOpening) !== null) return
  set(s.orcaOpening, workspaceId)
  try {
    await call('orca.open', { workspaceId })
  } catch (error) {
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  } finally {
    set(s.orcaOpening, null)
  }
}

/** Removes a removed-workspace history card. This changes only plugin bookkeeping, never the workspace. */
export async function unlinkOrcaWorkspace(taskId: string, workspaceId: string): Promise<void> {
  if (read(s.orcaUnlinking) !== null) return
  set(s.orcaUnlinking, workspaceId)
  try {
    await call('orca.unlink', { workspaceId })
    update(s.orcaLinks, (all) => {
      const entry = all[taskId]
      if (!entry) return all
      return {
        ...all,
        [taskId]: {
          ...entry,
          links: entry.links.filter((link) => link.workspaceId !== workspaceId && link.workspaceListId !== workspaceId)
        }
      }
    })
  } catch (error) {
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  } finally {
    set(s.orcaUnlinking, null)
  }
}

/** Orca Git project/agent defaults. Loaded once and refreshed explicitly from Settings or task start failures. */
export async function loadOrcaSettings(force = false): Promise<void> {
  const state = read(s.orcaSettings)
  if (state.loading || (!force && state.data)) return
  update(s.orcaSettings, (x) => ({ ...x, loading: true, error: null }))
  try {
    const before = read(s.orcaSettings).data
    const draftBefore = read(s.orcaAgentDraft)
    const data = await call('orca.settings')
    update(s.orcaSettings, (x) => ({ ...x, data, loading: false, error: null }))
    if (before === null || draftBefore.trim() === (before.agent ?? '')) set(s.orcaAgentDraft, data.agent)
  } catch (error) {
    update(s.orcaSettings, (x) => ({ ...x, loading: false, error: toErrorShape(error) }))
  }
}

async function saveOrcaSettings(
  projectId: string | null,
  projectHostId: string | null,
  agent: string,
  options: { preserveAgentDraft?: boolean } = {}
): Promise<void> {
  if (read(s.orcaSettings).saving) return
  const draftBeforeSave = read(s.orcaAgentDraft)
  update(s.orcaSettings, (x) => ({ ...x, saving: true, error: null, notice: null }))
  try {
    const data = await call('orca.saveSettings', { projectId, projectHostId, agent })
    update(s.orcaSettings, (x) => ({ ...x, data, saving: false, error: null, notice: 'Orca task settings saved.' }))
    set(s.orcaAgentDraft, options.preserveAgentDraft === true ? draftBeforeSave : data.agent)
  } catch (error) {
    update(s.orcaSettings, (x) => ({ ...x, saving: false, error: toErrorShape(error) }))
    set(s.notice, { tone: 'danger', text: messageFor(error) })
  }
}

export async function chooseOrcaProject(selectValue: string): Promise<void> {
  const chosen = s.parseOrcaProjectKey(selectValue)
  // Choosing a project is a complete setting change by itself. It must not silently publish an
  // unfinished agent edit, and the answer must not erase that edit either.
  const savedAgent = read(s.orcaSettings).data?.agent ?? ''
  await saveOrcaSettings(chosen.projectId, chosen.projectHostId, savedAgent, { preserveAgentDraft: true })
}

export function patchOrcaAgentDraft(value: string): void {
  set(s.orcaAgentDraft, value)
}

export async function saveOrcaAgent(): Promise<void> {
  const data = read(s.orcaSettings).data
  await saveOrcaSettings(data?.projectId ?? null, data?.projectHostId ?? null, read(s.orcaAgentDraft).trim())
}

/** Sends the user from a task-detail setup warning to the Orca section in Settings. */
export function openOrcaSettings(): void {
  set(s.screen, { name: 'list' })
  setTab('settings')
  void loadOrcaSettings(true)
}

// ── Browse ─────────────────────────────────────────────────────────────────

let browseRun = 0
let listRun = 0

export function resetBrowse(): void {
  browseRun++
  listRun++
  set(s.browseTree, { spaces: null, children: {}, loadingSpaces: false, loadingChildren: [], error: null })
  set(s.browseSelection, { list: null, includeClosed: false })
  set(s.browseExpanded, [])
  set(s.browseTasks, null)
}

export function setTab(tab: s.Tab): void {
  set(s.activeTab, tab)
  if (tab === 'browse') void ensureBrowse()
  if (tab === 'settings') void loadOrcaSettings()
}

/** Loads what the Browse tab shows when it has not loaded yet. */
export async function ensureBrowse(): Promise<void> {
  const { list, includeClosed } = read(s.browseSelection)
  if (list) {
    const page = read(s.browseTasks)
    if (!page || page.listId !== list.id || page.includeClosed !== includeClosed) await loadBrowsePage(true)
    return
  }
  if (!read(s.browseTree).spaces && !read(s.browseTree).loadingSpaces) await loadSpaces(false)
}

export async function loadSpaces(refresh: boolean): Promise<void> {
  const run = browseRun
  update(s.browseTree, (b) => ({ ...b, loadingSpaces: true, error: null }))
  try {
    const spaces = await call('browse.spaces', { refresh })
    if (run !== browseRun) return
    update(s.browseTree, (b) => ({ ...b, spaces, loadingSpaces: false }))
    // Spaces left open from the last run need their children again.
    for (const key of read(s.browseExpanded)) {
      if (key.startsWith('space:')) void loadChildren(key.slice(6), refresh)
    }
  } catch (error) {
    if (run !== browseRun) return
    update(s.browseTree, (b) => ({ ...b, loadingSpaces: false, error: { spaceId: null, shape: toErrorShape(error) } }))
  }
}

/** Fetches a Space's Folders and Lists once; later expands reuse what is loaded. */
export async function loadChildren(spaceId: string, refresh = false): Promise<void> {
  const tree = read(s.browseTree)
  if (tree.loadingChildren.includes(spaceId) || (!refresh && tree.children[spaceId])) return
  const run = browseRun
  update(s.browseTree, (b) => ({ ...b, loadingChildren: [...b.loadingChildren, spaceId], error: null }))
  try {
    const children = await call('browse.children', { spaceId, ...(refresh ? { refresh } : {}) })
    if (run !== browseRun) return
    update(s.browseTree, (b) => ({
      ...b,
      children: { ...b.children, [spaceId]: children },
      loadingChildren: b.loadingChildren.filter((id) => id !== spaceId)
    }))
  } catch (error) {
    if (run !== browseRun) return
    update(s.browseTree, (b) => ({
      ...b,
      loadingChildren: b.loadingChildren.filter((id) => id !== spaceId),
      error: { spaceId, shape: toErrorShape(error) }
    }))
  }
}

export function toggleTreeItem(key: string, expanded: boolean): void {
  update(s.browseExpanded, (open) => (expanded ? [...open.filter((k) => k !== key), key] : open.filter((k) => k !== key)))
  if (expanded && key.startsWith('space:')) void loadChildren(key.slice(6))
}

/** A press on a row: a List opens; a Space or Folder opens or closes, like its arrow. */
export function selectTreeItem(key: string): void {
  const list = s.findList(read(s.browseTree), key)
  if (list) {
    void openList(list)
    return
  }
  if (key.startsWith('space:') || key.startsWith('folder:')) toggleTreeItem(key, !read(s.browseExpanded).includes(key))
}

export async function openList(list: { id: string; name: string; breadcrumb: string }): Promise<void> {
  set(s.browseSelection, { list, includeClosed: read(s.browseSelection).includeClosed })
  await loadBrowsePage(true)
}

export function closeList(): void {
  listRun++
  update(s.browseSelection, (b) => ({ ...b, list: null }))
  set(s.browseTasks, null)
  void ensureBrowse()
}

export function setIncludeClosed(includeClosed: boolean): void {
  update(s.browseSelection, (b) => ({ ...b, includeClosed }))
  void loadBrowsePage(true)
}

/** Changes some Browse filter fields (the List is the screen, so `listId` stays empty). */
export function patchBrowseFilter(patch: Partial<TaskFilter>): void {
  update(s.browseFilter, (f) => ({ ...normalizeFilter({ ...normalizeFilter(f), ...patch }), listId: '' }))
}

export function toggleBrowsePreset(id: TaskPreset): void {
  update(s.browseFilter, (f) => withPreset(normalizeFilter(f), id))
}

/** Resets every Browse filter and turns "Show closed" off (which refetches); the open List stays. */
export function clearBrowseFilters(): void {
  set(s.browseFilter, EMPTY_FILTER)
  if (read(s.browseSelection).includeClosed) setIncludeClosed(false)
}

/** Page 0 replaces what is loaded; later pages append. */
export async function loadBrowsePage(reset: boolean): Promise<void> {
  const { list, includeClosed } = read(s.browseSelection)
  if (!list) return
  const current = read(s.browseTasks)
  if (!reset && (!current || current.loading || current.lastPage || current.listId !== list.id)) return
  const run = ++listRun
  const page = reset ? 0 : current!.nextPage
  update(s.browseTasks, (b) =>
    reset || !b
      ? { listId: list.id, includeClosed, tasks: [], nextPage: 0, lastPage: false, loading: true, error: null }
      : { ...b, loading: true, error: null }
  )
  try {
    const result = await call('browse.tasks', { listId: list.id, page, includeClosed })
    if (run !== listRun) return
    void loadOrcaLinks(result.tasks.slice(0, 100).map((t) => t.id))
    update(s.browseTasks, (b) => {
      if (!b || b.listId !== list.id) return b
      const known = new Set(reset ? [] : b.tasks.map((t) => t.id))
      const fresh = result.tasks.filter((t) => !known.has(t.id))
      return { ...b, tasks: reset ? fresh : [...b.tasks, ...fresh], nextPage: page + 1, lastPage: result.lastPage, loading: false }
    })
  } catch (error) {
    if (run !== listRun) return
    update(s.browseTasks, (b) => (b ? { ...b, loading: false, error: toErrorShape(error) } : b))
  }
}

/** The header Refresh: the active tab's data. */
export async function refreshActive(): Promise<void> {
  if (read(s.activeTab) === 'tasks') return loadTasks(true)
  if (read(s.browseSelection).list) return loadBrowsePage(true)
  update(s.browseTree, (b) => ({ ...b, children: {} }))
  await loadSpaces(true)
}

