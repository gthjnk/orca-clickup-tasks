// Maps each protocol request to a service call and every outcome to a Result envelope.
// Validation of panel input happens here; services trust their typed arguments.
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { PluginError, toErrorShape, type Result } from '../shared/errors'
import type {
  ChecklistAction,
  CommentCursor,
  CommentInput,
  DateValue,
  Person,
  Priority,
  TaskCreateInput,
  TaskPatch
} from '../shared/model'
import type { Clipboard, PanelPoster } from './ports'
import type { AuthService } from './services/auth-service'
import type { OrcaService } from './services/orca-service'
import type { TimeService } from './services/time-service'
import type { EditService } from './services/edit-service'
import { toSummary, type TaskService } from './services/task-service'
import type { DiagnosticsService } from './services/diagnostics-service'

export interface Services {
  auth: AuthService
  tasks: TaskService
  edit: EditService
  time: TimeService
  orca: OrcaService
  clipboard: Clipboard
  /** Current time, for the 'tasks.changed' that follows cache.clear. */
  clock: () => number
  post: PanelPoster
  log: (message: string) => void
  diagnostics: DiagnosticsService
}

/**
 * Runs a handler body and folds any throw into `{ ok: false }`; unexpected errors are logged.
 * A refused token outside auth.connect means it was revoked: `onAuthInvalid` forgets it.
 */
export async function respond<T>(
  log: (m: string) => void,
  name: string,
  work: () => Promise<T>,
  onAuthInvalid?: () => Promise<void>,
  diagnostics?: DiagnosticsService,
  clock: () => number = Date.now
): Promise<Result<T>> {
  const started = clock()
  try {
    const value = await work()
    diagnostics?.record(name, clock() - started)
    return { ok: true, value }
  } catch (error) {
    if (!(error instanceof PluginError)) log(`${name} failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    const shape = toErrorShape(error)
    diagnostics?.record(name, clock() - started, shape.code)
    if (shape.code === 'auth_invalid' && name !== 'auth.connect' && onAuthInvalid) {
      await onAuthInvalid().catch((e: unknown) => log(`invalidate failed: ${String(e)}`))
    }
    return { ok: false, error: shape }
  }
}

function requirePage(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1000) {
    throw new PluginError('invalid_input', 'Bad page number.')
  }
  return value
}

/** A comment cursor from the panel, or undefined; a malformed one is refused, not ignored. */
function optionalCursor(value: unknown): CommentCursor | undefined {
  if (value === undefined || value === null) return undefined
  const v = value as { start?: unknown; startId?: unknown }
  if (typeof v.start !== 'number' || !Number.isFinite(v.start) || typeof v.startId !== 'string' || !v.startId) {
    throw new PluginError('invalid_input', 'Bad comment cursor.')
  }
  return { start: v.start, startId: v.startId }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PluginError('invalid_input', `Missing ${field}.`)
  }
  return value
}

// ── Phase 8a: task editing input validation ───────────────────────────────

const MAX_NAME = 1024
const MAX_DESCRIPTION = 16_000
const MAX_MENTIONS = 20
const PRIORITIES: readonly string[] = ['urgent', 'high', 'normal', 'low']

function requireName(value: unknown, field: string): string {
  const name = requireString(value, field).trim()
  if (name.length > MAX_NAME) throw new PluginError('invalid_input', `${field} is longer than ${MAX_NAME} characters.`)
  return name
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new PluginError('invalid_input', `${field} must be text.`)
  if (value.length > max) throw new PluginError('invalid_input', `${field} is longer than ${max} characters.`)
  return value
}

function optionalDate(value: unknown, field: string): DateValue | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  const v = value as { at?: unknown; hasTime?: unknown }
  if (typeof v?.at !== 'number' || !Number.isFinite(v.at) || typeof v.hasTime !== 'boolean') {
    throw new PluginError('invalid_input', `${field} must be { at, hasTime } or null.`)
  }
  return { at: v.at, hasTime: v.hasTime }
}

function optionalEstimate(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new PluginError('invalid_input', 'The estimate must be whole milliseconds, 0 or more.')
  }
  return value
}

function idList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new PluginError('invalid_input', `${field} must be a list of ids.`)
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') throw new PluginError('invalid_input', `${field} must be a list of ids.`)
    ids.push(item)
  }
  return ids
}

function memberDelta(value: unknown, field: string): { add: string[]; remove: string[] } | undefined {
  if (value === undefined) return undefined
  const v = value as { add?: unknown; remove?: unknown }
  if (typeof v !== 'object' || v === null) throw new PluginError('invalid_input', `${field} must be { add, remove }.`)
  return { add: idList(v.add, `${field}.add`), remove: idList(v.remove, `${field}.remove`) }
}

function customFieldValues(value: unknown): Record<string, string | number | boolean | null | string[] | DateValue> | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new PluginError('invalid_input', 'customFields must be an object.')
  const out: Record<string, string | number | boolean | null | string[] | DateValue> = {}
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!id.trim()) throw new PluginError('invalid_input', 'Custom field id is required.')
    if (raw === null || typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') out[id] = raw
    else if (Array.isArray(raw) && raw.every((v) => typeof v === 'string')) out[id] = raw
    else if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const date = raw as { at?: unknown; hasTime?: unknown }
      if (typeof date.at !== 'number' || !Number.isFinite(date.at) || typeof date.hasTime !== 'boolean') throw new PluginError('invalid_input', `Invalid value for custom field ${id}.`)
      out[id] = { at: date.at, hasTime: date.hasTime }
    } else throw new PluginError('invalid_input', `Invalid value for custom field ${id}.`)
  }
  return out
}

/** A TaskPatch from the panel, strictly validated; an unknown key refuses the whole patch. */
export function parseTaskPatch(value: unknown): TaskPatch {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'Patch must be an object.')
  }
  const v = value as Record<string, unknown>
  const patch: TaskPatch = {}
  for (const key of Object.keys(v)) {
    switch (key) {
      case 'name':
        patch.name = requireName(v.name, 'Name')
        break
      case 'markdownDescription':
        patch.markdownDescription = optionalText(v.markdownDescription, 'Description', MAX_DESCRIPTION)
        break
      case 'status':
        patch.status = requireString(v.status, 'Status')
        break
      case 'priority':
        if (v.priority !== null && (typeof v.priority !== 'string' || !PRIORITIES.includes(v.priority))) {
          throw new PluginError('invalid_input', 'Bad priority.')
        }
        patch.priority = v.priority as Priority | null
        break
      case 'dueDate':
        patch.dueDate = optionalDate(v.dueDate, 'Due date')
        break
      case 'startDate':
        patch.startDate = optionalDate(v.startDate, 'Start date')
        break
      case 'timeEstimateMs':
        patch.timeEstimateMs = optionalEstimate(v.timeEstimateMs)
        break
      case 'assignees':
        patch.assignees = memberDelta(v.assignees, 'Assignees')
        break
      case 'watchers':
        patch.watchers = memberDelta(v.watchers, 'Watchers')
        break
      case 'parentId':
        patch.parentId = requireString(v.parentId, 'Parent')
        break
      case 'customFields':
        patch.customFields = customFieldValues(v.customFields)
        break
      default:
        throw new PluginError('invalid_input', `Unknown patch key "${key}".`)
    }
  }
  return patch
}

/** A ChecklistAction from the panel, strictly validated. */
export function parseChecklistAction(value: unknown): ChecklistAction {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'Checklist action must be an object.')
  }
  const v = value as Record<string, unknown>
  switch (v.kind) {
    case 'create':
      return { kind: 'create', name: requireName(v.name, 'Checklist name') }
    case 'rename':
      return { kind: 'rename', checklistId: requireString(v.checklistId, 'checklistId'), name: requireName(v.name, 'Checklist name') }
    case 'delete':
      return { kind: 'delete', checklistId: requireString(v.checklistId, 'checklistId') }
    case 'addItem':
      return { kind: 'addItem', checklistId: requireString(v.checklistId, 'checklistId'), name: requireName(v.name, 'Item name') }
    case 'editItem': {
      const action: Extract<ChecklistAction, { kind: 'editItem' }> = {
        kind: 'editItem',
        checklistId: requireString(v.checklistId, 'checklistId'),
        itemId: requireString(v.itemId, 'itemId')
      }
      if (v.name !== undefined) action.name = requireName(v.name, 'Item name')
      if (v.resolved !== undefined) {
        if (typeof v.resolved !== 'boolean') throw new PluginError('invalid_input', 'resolved must be true or false.')
        action.resolved = v.resolved
      }
      if (action.name === undefined && action.resolved === undefined) {
        throw new PluginError('invalid_input', 'Nothing to change on that item.')
      }
      return action
    }
    case 'deleteItem':
      return { kind: 'deleteItem', checklistId: requireString(v.checklistId, 'checklistId'), itemId: requireString(v.itemId, 'itemId') }
    default:
      throw new PluginError('invalid_input', 'Unknown checklist action.')
  }
}

function parsePerson(value: unknown): Person {
  const v = value as { id?: unknown; name?: unknown; initials?: unknown }
  if (typeof v?.id !== 'string' || v.id.trim() === '' || typeof v.name !== 'string' || v.name === '') {
    throw new PluginError('invalid_input', 'Bad mention.')
  }
  return { id: v.id, name: v.name, initials: typeof v.initials === 'string' ? v.initials : '' }
}

/** A CommentInput from the panel: text 1–16 000 chars, at most 20 mentions. */
export function parseCommentInput(value: unknown): CommentInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'Comment must be an object.')
  }
  const v = value as Record<string, unknown>
  const text = typeof v.text === 'string' ? v.text : ''
  if (text.trim() === '') throw new PluginError('invalid_input', 'Missing comment text.')
  if (text.length > MAX_DESCRIPTION) throw new PluginError('invalid_input', `Comment is longer than ${MAX_DESCRIPTION} characters.`)
  if (!Array.isArray(v.mentions)) throw new PluginError('invalid_input', 'mentions must be a list.')
  if (v.mentions.length > MAX_MENTIONS) throw new PluginError('invalid_input', `At most ${MAX_MENTIONS} mentions per comment.`)
  return { text, mentions: v.mentions.map(parsePerson) }
}

/** A task-creation payload from the panel, strictly validated; unknown keys refuse the whole write. */
export function parseTaskCreateInput(value: unknown): TaskCreateInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'New task must be an object.')
  }
  const v = value as Record<string, unknown>
  const input: TaskCreateInput = { name: requireName(v.name, 'Task name') }
  for (const key of Object.keys(v)) {
    switch (key) {
      case 'name':
        break
      case 'markdownDescription':
        input.markdownDescription = optionalText(v.markdownDescription, 'Description', MAX_DESCRIPTION)
        break
      case 'priority':
        if (v.priority !== undefined && v.priority !== null && (typeof v.priority !== 'string' || !PRIORITIES.includes(v.priority))) {
          throw new PluginError('invalid_input', 'Bad priority.')
        }
        if (v.priority !== undefined) input.priority = v.priority as Priority | null
        break
      case 'dueDate':
        input.dueDate = optionalDate(v.dueDate, 'Due date')
        break
      case 'assignees': {
        if (v.assignees === undefined) break
        const ids = idList(v.assignees, 'Assignees')
        if (ids.length > 20 || ids.some((id) => !/^(0|[1-9]\d*)$/.test(id) || !Number.isSafeInteger(Number(id)))) {
          throw new PluginError('invalid_input', 'Assignees must be ClickUp member ids.')
        }
        input.assignees = ids
        break
      }
      case 'customFields':
        input.customFields = customFieldValues(v.customFields)
        break
      default:
        throw new PluginError('invalid_input', `Unknown new-task key "${key}".`)
    }
  }
  return input
}

/** A bounded list of task ids for link enrichment. */
function parseTaskIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new PluginError('invalid_input', 'taskIds must be a list.')
  if (value.length > 100) throw new PluginError('invalid_input', 'At most 100 task ids.')
  const ids = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') throw new PluginError('invalid_input', 'taskIds must be task ids.')
    ids.add(item)
  }
  return [...ids]
}

/** Start input: an optional explicit project/host pair for this task's List. Unknown keys are refused. */
function parseOrcaStartInput(value: unknown): { taskId: string; projectChoice?: { projectId: string; projectHostId: string | null } } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'Orca start input must be an object.')
  }
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) {
    if (!['taskId', 'projectId', 'projectHostId'].includes(key)) throw new PluginError('invalid_input', `Unknown Orca start key "${key}".`)
  }
  const taskId = requireString(v.taskId, 'taskId')
  if (v.projectId === undefined) {
    if (v.projectHostId !== undefined) throw new PluginError('invalid_input', 'projectHostId requires projectId.')
    return { taskId }
  }
  if (typeof v.projectId !== 'string' || v.projectId.trim() === '') throw new PluginError('invalid_input', 'projectId must be an id.')
  if (v.projectHostId !== null && typeof v.projectHostId !== 'string') throw new PluginError('invalid_input', 'projectHostId must be an id or null.')
  return { taskId, projectChoice: { projectId: v.projectId, projectHostId: v.projectHostId ?? null } }
}

/** Orca execution settings: agent is a command name, not shell text; newlines are never valid. */
export function parseOrcaSettingsInput(value: unknown): { projectId: string | null; projectHostId: string | null; agent: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PluginError('invalid_input', 'Orca settings must be an object.')
  }
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) {
    if (!['projectId', 'projectHostId', 'agent'].includes(key)) throw new PluginError('invalid_input', `Unknown Orca settings key "${key}".`)
  }
  const nullableId = (x: unknown, field: string): string | null => {
    if (x === null) return null
    if (typeof x !== 'string' || x.trim() === '') throw new PluginError('invalid_input', `${field} must be an id or null.`)
    return x
  }
  const agent = typeof v.agent === 'string' ? v.agent.trim() : ''
  if (typeof v.agent !== 'string' || agent.length > 64 || (agent !== '' && !/^[a-z0-9][a-z0-9._-]*$/.test(agent))) {
    throw new PluginError('invalid_input', 'Agent must be one command name such as devin, claude or codex.')
  }
  return {
    projectId: nullableId(v.projectId, 'projectId'),
    projectHostId: nullableId(v.projectHostId, 'projectHostId'),
    agent
  }
}

function optionalEpochMs(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PluginError('invalid_input', `${field} must be epoch ms.`)
  return value
}

function requiredEpochMs(value: unknown, field: string): number {
  const parsed = optionalEpochMs(value, field)
  if (parsed === undefined) throw new PluginError('invalid_input', `Missing ${field}.`)
  return parsed
}

function requiredDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw new PluginError('invalid_input', 'Duration must be positive whole milliseconds.')
  return value
}

function requiredDescription(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4000) throw new PluginError('invalid_input', 'Description must be text up to 4000 characters.')
  return value
}

function rejectUnknown(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new PluginError('invalid_input', `${label} must be an object.`)
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) if (!allowed.includes(key)) throw new PluginError('invalid_input', `Unknown ${label} key "${key}".`)
  return record
}

function customFieldState(task: import('../shared/model').TaskDetail): unknown[] {
  const definitions = task.customFieldDefinitions ?? task.editableCustomFields ?? []
  const values = new Map((task.editableCustomFields ?? []).map((field) => [field.id, field]))
  return definitions.map((field) => ({
    definition: {
      id: field.id,
      name: field.name,
      type: field.type === 'people' ? 'users' : ['text', 'short_text', 'number', 'currency', 'drop_down', 'labels', 'date', 'checkbox', 'url'].includes(field.type) ? field.type : 'unsupported',
      readOnly: field.readOnly,
      reason: field.readOnly ? 'This field is read-only or unsupported.' : null,
      options: field.options
    },
    value: values.get(field.id)?.value ?? null,
    schemaWarning: null
  }))
}

function parseBulkAction(value: unknown): { kind: string; value?: unknown; mode?: unknown; userId?: unknown; name?: unknown } {
  const v = rejectUnknown(value, ['kind', 'value', 'mode', 'userId', 'name'], 'bulk action')
  if (typeof v.kind !== 'string' || !['status', 'priority', 'assignee', 'watcher', 'tag', 'dueDate'].includes(v.kind)) throw new PluginError('invalid_input', 'Unknown bulk action.')
  if (v.kind === 'status' && typeof v.value !== 'string') throw new PluginError('invalid_input', 'Bulk status must be text.')
  if (v.kind === 'priority' && v.value !== null && (typeof v.value !== 'string' || !PRIORITIES.includes(v.value))) throw new PluginError('invalid_input', 'Bad bulk priority.')
  if ((v.kind === 'assignee' || v.kind === 'watcher') && (v.mode !== 'add' && v.mode !== 'remove' || typeof v.userId !== 'string' || v.userId.trim() === '')) throw new PluginError('invalid_input', 'Bulk member action is malformed.')
  if (v.kind === 'tag' && (v.mode !== 'add' && v.mode !== 'remove' || typeof v.name !== 'string' || v.name.trim() === '')) throw new PluginError('invalid_input', 'Bulk tag action is malformed.')
  if (v.kind === 'dueDate') v.value = optionalDate(v.value, 'Due date') ?? null
  return {
    kind: v.kind,
    ...(v.value === undefined ? {} : { value: v.value }),
    ...(v.mode === undefined ? {} : { mode: v.mode }),
    ...(v.userId === undefined ? {} : { userId: v.userId }),
    ...(v.name === undefined ? {} : { name: v.name })
  }
}

export function registerHandlers(orca: OrcaWorkerApi, s: Services): void {
  const r = <T>(name: string, work: () => Promise<T>) => respond(s.log, name, work, () => s.auth.invalidate(), s.diagnostics, s.clock)
  const handle = orca.panels.handle.bind(orca.panels)

  handle('auth.state', () => r('auth.state', () => s.auth.state()))
  handle('auth.connect', (input) => r('auth.connect', () => s.auth.connect(requireString(input?.token, 'token'))))
  handle('auth.disconnect', () => r('auth.disconnect', () => s.auth.disconnect()))
  handle('auth.selectTeam', (input) =>
    r('auth.selectTeam', () => s.auth.selectTeam(requireString(input?.teamId, 'teamId')))
  )

  handle('tasks.list', (input) => r('tasks.list', () => s.tasks.list(input?.refresh === true, typeof input?.page === 'number' ? input.page : 0, input?.append === true)))
  handle('tasks.search', (input) => r('tasks.search', () => s.tasks.search(requireString(input?.query, 'query'), typeof input?.page === 'number' ? input.page : 0)))
  handle('tasks.get', (input) => r('tasks.get', () => s.tasks.get(requireString(input?.taskId, 'taskId'))))
  handle('tasks.comments', (input) =>
    r('tasks.comments', () => s.tasks.comments(requireString(input?.taskId, 'taskId'), optionalCursor(input?.before)))
  )
  handle('tasks.replies', (input) =>
    r('tasks.replies', () => s.tasks.replies(requireString(input?.commentId, 'commentId')))
  )
  handle('browse.spaces', (input) => r('browse.spaces', () => s.tasks.spaces(input?.refresh === true)))
  handle('browse.children', (input) =>
    r('browse.children', () => s.tasks.children(requireString(input?.spaceId, 'spaceId'), input?.refresh === true))
  )
  handle('browse.tasks', (input) =>
    r('browse.tasks', () =>
      s.tasks.listTasks(requireString(input?.listId, 'listId'), requirePage(input?.page), input?.includeClosed === true)
    )
  )
  handle('tasks.statuses', (input) =>
    r('tasks.statuses', () => s.tasks.statuses(requireString(input?.listId, 'listId')))
  )
  handle('tasks.update', (input) =>
    r('tasks.update', async () => {
      const taskId = requireString(input?.taskId, 'taskId')
      await s.tasks.update({
        taskId,
        ...(typeof input?.status === 'string' && input.status ? { status: input.status } : {}),
        ...(typeof input?.comment === 'string' ? { comment: input.comment } : {})
      })
      return { ok: true as const }
    })
  )

  handle('tasks.create', (input) =>
    r('tasks.create', () =>
      s.edit.createTask(requireString(input?.listId, 'listId'), parseTaskCreateInput(input?.task))
    )
  )

  handle('customFields.list', (input) => r('customFields.list', async () => {
    const task = await s.tasks.get(requireString(input?.taskId, 'taskId'))
    return customFieldState(task)
  }))
  handle('customFields.set', (input) => r('customFields.set', async () => {
    const v = rejectUnknown(input, ['taskId', 'fieldId', 'value', 'expectedUpdatedAt'], 'custom field')
    const taskId = requireString(v.taskId, 'taskId')
    const fieldId = requireString(v.fieldId, 'fieldId')
    const values = customFieldValues({ [fieldId]: v.value })
    return s.edit.patch(taskId, { customFields: values }, { expectedUpdatedAt: optionalEpochMs(v.expectedUpdatedAt, 'expectedUpdatedAt') })
  }))
  handle('tasks.bulkPatch', (input) => r('tasks.bulkPatch', async () => {
    const v = rejectUnknown(input, ['taskIds', 'action'], 'bulk patch')
    const ids = [...new Set(idList(v.taskIds, 'taskIds'))]
    if (ids.length === 0 || ids.length > 100) throw new PluginError('invalid_input', 'Select between 1 and 100 tasks.')
    const action = parseBulkAction(v.action)
    const results: unknown[] = []
    for (const taskId of ids) {
      try {
        let task
        if (action.kind === 'tag') {
          task = await s.edit.tag(taskId, action.name as string, action.mode as 'add' | 'remove')
        } else if (action.kind === 'assignee' || action.kind === 'watcher') {
          const key = action.kind === 'assignee' ? 'assignees' : 'watchers'
          task = await s.edit.patch(taskId, { [key]: { add: action.mode === 'add' ? [action.userId as string] : [], remove: action.mode === 'remove' ? [action.userId as string] : [] } })
        } else if (action.kind === 'status') task = await s.edit.patch(taskId, { status: action.value as string })
        else if (action.kind === 'priority') task = await s.edit.patch(taskId, { priority: action.value as import('../shared/model').Priority | null })
        else task = await s.edit.patch(taskId, { dueDate: action.value as import('../shared/model').DateValue | null })
        results.push({ taskId, ok: true, task: toSummary(task) })
      } catch (error) {
        const shape = toErrorShape(error)
        results.push({ taskId, ok: false, error: { code: shape.code, message: shape.message } })
      }
    }
    return { results }
  }))

  handle('time.current', () => r('time.current', () => s.time.current()))
  handle('time.start', (input) => r('time.start', () => s.time.start(requireString(input?.taskId, 'taskId'))))
  handle('time.stop', () => r('time.stop', () => s.time.stop()))
  handle('time.entries', (input) => r('time.entries', () => { const v = rejectUnknown(input, ['taskId', 'from', 'to', 'page'], 'time.entries'); return s.time.entries(requireString(v.taskId, 'taskId'), {
    ...(v.from === undefined ? {} : { from: optionalEpochMs(v.from, 'from') }),
    ...(v.to === undefined ? {} : { to: optionalEpochMs(v.to, 'to') }),
    ...(v.page === undefined ? {} : { page: requirePage(v.page) })
  }) }))
  handle('time.create', (input) => r('time.create', () => { const v = rejectUnknown(input, ['taskId', 'start', 'durationMs', 'description'], 'time.create'); return s.time.create({
    taskId: requireString(v.taskId, 'taskId'), start: requiredEpochMs(v.start, 'start'), durationMs: requiredDuration(v.durationMs), description: requiredDescription(v.description)
  }) }))
  handle('time.update', (input) => r('time.update', () => { const v = rejectUnknown(input, ['entryId', 'taskId', 'start', 'durationMs', 'description'], 'time.update'); return s.time.update(requireString(v.entryId, 'entryId'), {
    taskId: requireString(v.taskId, 'taskId'), ...(v.start === undefined ? {} : { start: optionalEpochMs(v.start, 'start') }), ...(v.durationMs === undefined ? {} : { durationMs: requiredDuration(v.durationMs) }), ...(v.description === undefined ? {} : { description: requiredDescription(v.description) })
  }) }))
  handle('time.delete', (input) => r('time.delete', () => { const v = rejectUnknown(input, ['entryId', 'taskId'], 'time.delete'); return s.time.delete(requireString(v.entryId, 'entryId'), requireString(v.taskId, 'taskId')) }))

  handle('orca.settings', () => r('orca.settings', () => s.orca.settings()))
  handle('orca.saveSettings', (input) => r('orca.saveSettings', () => s.orca.saveSettings(parseOrcaSettingsInput(input))))
  handle('orca.links', (input) =>
    r('orca.links', () => {
      if (input?.includeAgents !== undefined && typeof input.includeAgents !== 'boolean') {
        throw new PluginError('invalid_input', 'includeAgents must be true or false.')
      }
      return s.orca.links(parseTaskIds(input?.taskIds), input?.includeAgents === true)
    })
  )
  handle('orca.start', (input) =>
    r('orca.start', () => {
      const parsed = parseOrcaStartInput(input)
      return s.orca.start(parsed.taskId, parsed.projectChoice)
    })
  )
  handle('orca.open', (input) => r('orca.open', () => s.orca.open(requireString(input?.workspaceId, 'workspaceId'))))
  handle('orca.unlink', (input) => r('orca.unlink', () => s.orca.unlink(requireString(input?.workspaceId, 'workspaceId'))))
  handle('workspace.lifecycle', (input) => r('workspace.lifecycle', () => s.orca.lifecycle(requireString(input?.taskId, 'taskId'))))
  handle('workspace.action', (input) => r('workspace.action', () => {
    const taskId = requireString(input?.taskId, 'taskId')
    const action = input?.action
    if (!['open', 'resume', 'stop', 'copyBranch', 'copyPath', 'forget'].includes(action)) throw new PluginError('invalid_input', 'Unknown workspace action.')
    return s.orca.action(taskId, action as 'open' | 'resume' | 'stop' | 'copyBranch' | 'copyPath' | 'forget')
  }))

  handle('tasks.patch', (input) =>
    r('tasks.patch', () =>
      s.edit.patch(requireString(input?.taskId, 'taskId'), parseTaskPatch(input?.patch), {
        expectedUpdatedAt: optionalEpochMs(input?.expectedUpdatedAt, 'expectedUpdatedAt'),
        answerTaskId:
          typeof input?.answerTaskId === 'string' && input.answerTaskId !== '' ? input.answerTaskId : undefined
      })
    )
  )
  handle('tasks.tag', (input) =>
    r('tasks.tag', () => {
      const action = input?.action
      if (action !== 'add' && action !== 'remove') throw new PluginError('invalid_input', 'Bad tag action.')
      return s.edit.tag(requireString(input?.taskId, 'taskId'), requireName(input?.name, 'Tag name'), action)
    })
  )
  handle('tasks.checklist', (input) =>
    r('tasks.checklist', () =>
      s.edit.checklist(requireString(input?.taskId, 'taskId'), parseChecklistAction(input?.action))
    )
  )
  handle('tasks.createSubtask', (input) =>
    r('tasks.createSubtask', () =>
      s.edit.createSubtask(requireString(input?.taskId, 'taskId'), requireName(input?.name, 'Subtask name'))
    )
  )
  handle('workspace.members', (input) => r('workspace.members', () => s.edit.members(input?.refresh === true)))
  handle('tasks.spaceTags', (input) =>
    r('tasks.spaceTags', () => s.edit.spaceTags(requireString(input?.spaceId, 'spaceId'), input?.refresh === true))
  )

  handle('comments.create', (input) =>
    r('comments.create', () =>
      s.edit.addComment(requireString(input?.taskId, 'taskId'), parseCommentInput(input?.comment))
    )
  )
  handle('comments.reply', (input) =>
    r('comments.reply', () =>
      s.edit.replyComment(requireString(input?.commentId, 'commentId'), parseCommentInput(input?.comment))
    )
  )
  handle('comments.edit', (input) =>
    r('comments.edit', () => {
      const commentId = requireString(input?.commentId, 'commentId')
      const edit: { text?: string; assigneeId?: string | null; resolved?: boolean } = {}
      if (input?.text !== undefined) {
        const text = optionalText(input.text, 'Comment', MAX_DESCRIPTION)
        if (text === undefined || text.trim() === '') throw new PluginError('invalid_input', 'Comment text must not be empty.')
        edit.text = text
      }
      if (input?.assigneeId !== undefined) {
        if (input.assigneeId !== null && typeof input.assigneeId !== 'string') {
          throw new PluginError('invalid_input', 'assigneeId must be an id or null.')
        }
        edit.assigneeId = input.assigneeId
      }
      if (input?.resolved !== undefined) {
        if (typeof input.resolved !== 'boolean') throw new PluginError('invalid_input', 'resolved must be true or false.')
        edit.resolved = input.resolved
      }
      return s.edit.editComment(commentId, edit)
    })
  )
  handle('comments.delete', (input) =>
    r('comments.delete', () => s.edit.deleteComment(requireString(input?.commentId, 'commentId')))
  )

  handle('clipboard.copyTaskUrl', (input) =>
    r('clipboard.copyTaskUrl', async () => {
      const url = requireString(input?.url, 'url')
      // Only task links: the panel never sends anything else, and the worker copies nothing else.
      if (!/^https:\/\/app\.clickup\.com\/\S+$/.test(url) || url.length > 2048) {
        throw new PluginError('invalid_input', 'Not a ClickUp task link.')
      }
      if (!(await s.clipboard.write(url))) throw new PluginError('orca_failed', 'Could not reach the system clipboard.')
      return { ok: true as const }
    })
  )
  handle('cache.clear', () =>
    r('cache.clear', async () => {
      await s.tasks.clearCaches()
      s.post('tasks.changed', { fetchedAt: s.clock() })
      return { ok: true as const }
    })
  )
  handle('diagnostics.bundle', () => r('diagnostics.bundle', () => s.diagnostics.bundle()))
  handle('diagnostics.copy', () => r('diagnostics.copy', () => s.diagnostics.copy()))
}

export type { JsonValue }
