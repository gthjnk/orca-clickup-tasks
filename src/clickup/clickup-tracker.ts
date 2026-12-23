// T3. ClickUp API v2 adapter for the TaskTracker port. Worker-only.
// Raw DTOs live in ./dto.ts, DTO → model mapping in ./mapper.ts.
import { PluginError } from '../shared/errors'
import { commentParts } from '../shared/edit'
import type { CommentInput, DateValue, Priority, TaskCreateInput, TaskPatch, TaskSummary } from '../shared/model'
import type { TaskTracker, TaskTrackerFactory } from '../tracker/tracker'
import { createClickUpHttp, type ClickUpHttp, type FetchLike } from './http'
import {
  mapCommentPage,
  mapPerson,
  mapTimeEntryHistory,
  mapTaskDetail,
  mapTaskSummary,
  parseComments,
  mapCustomFieldModel,
  parseCreatedId,
  parseMembers,
  parseSpaceChildren,
  parseSpaces,
  parseSpaceTags,
  parseStatuses,
  parseTask,
  parseTaskPage,
  parseTimeEntry,
  parseTimeEntries,
  parseTeams,
  parseUser
} from './mapper'

const PAGE_SIZE = 100
const DEFAULT_MAX_PAGES = 5

function requireId(value: string, what: string): string {
  if (value.trim() === '') throw new PluginError('invalid_input', `${what} is required`)
  return encodeURIComponent(value)
}

export function createClickUpTracker(http: ClickUpHttp): TaskTracker {
  const fieldCache = new Map<string, { at: number; fields: import('../shared/model').CustomField[] }>()
  return {
    async verify() {
      return parseUser(await http.request<unknown>('GET', '/user'))
    },

    async listTeams() {
      return parseTeams(await http.request<unknown>('GET', '/team'))
    },

    async listMyTasksPage(teamId, userId, page) {
      const json = await http.request<unknown>('GET', `/team/${requireId(teamId, 'teamId')}/task`, {
        query: { assignees: [userId], include_closed: false, subtasks: true, page }
      })
      const result = parseTaskPage(json)
      return { tasks: result.tasks.map(mapTaskSummary), rawCount: result.rawCount, lastPage: result.lastPage === true || result.rawCount < PAGE_SIZE }
    },

    async searchTasks(teamId, query, page) {
      const json = await http.request<unknown>('GET', `/team/${requireId(teamId, 'teamId')}/task`, {
        query: { search: query, include_closed: true, subtasks: true, page }
      })
      const result = parseTaskPage(json)
      return { tasks: result.tasks.map(mapTaskSummary), rawCount: result.rawCount, lastPage: result.lastPage === true || result.rawCount < PAGE_SIZE }
    },

    async listMyTasks(teamId, userId, options) {
      const team = requireId(teamId, 'teamId')
      const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES
      const tasks: TaskSummary[] = []
      for (let page = 0; page < maxPages; page++) {
        const json = await http.request<unknown>('GET', `/team/${team}/task`, {
          query: {
            assignees: [userId],
            include_closed: false,
            subtasks: true,
            page
          }
        })
        const result = parseTaskPage(json)
        for (const dto of result.tasks) tasks.push(mapTaskSummary(dto))
        if (result.lastPage === true || result.rawCount < PAGE_SIZE) break
      }
      return tasks
    },

    async getTask(taskId) {
      const json = await http.request<unknown>('GET', `/task/${requireId(taskId, 'taskId')}`, {
        query: { include_markdown_description: true, include_subtasks: true }
      })
      const task = mapTaskDetail(parseTask(json))
      if (task.list.id) {
        try {
          const definitions = await this.listCustomFields(task.list.id)
          task.customFieldDefinitions = definitions
          task.editableCustomFields = (task.editableCustomFields ?? []).map((f) => ({ ...f, readOnly: definitions.find((d) => d.id === f.id)?.readOnly ?? f.readOnly }))
        } catch (error) {
          // Schema enrichment is optional. A plan or transient schema endpoint failure must not hide a task detail.
          if (error instanceof PluginError && error.code === 'auth_invalid') throw error
        }
      }
      return task
    },

    async listSpaces(teamId) {
      const json = await http.request<unknown>('GET', `/team/${requireId(teamId, 'teamId')}/space`, {
        query: { archived: false }
      })
      return parseSpaces(json)
    },

    async listSpaceChildren(spaceId) {
      const space = requireId(spaceId, 'spaceId')
      const query = { archived: false }
      const [folders, lists] = await Promise.all([
        http.request<unknown>('GET', `/space/${space}/folder`, { query }),
        http.request<unknown>('GET', `/space/${space}/list`, { query })
      ])
      return parseSpaceChildren(spaceId, folders, lists)
    },

    async listTasksInList(listId, options) {
      const json = await http.request<unknown>('GET', `/list/${requireId(listId, 'listId')}/task`, {
        query: { page: options.page, subtasks: true, include_closed: options.includeClosed }
      })
      const result = parseTaskPage(json)
      return {
        tasks: result.tasks.map(mapTaskSummary),
        lastPage: result.lastPage === true || result.rawCount < PAGE_SIZE
      }
    },

    async listComments(taskId, before) {
      const json = await http.request<unknown>('GET', `/task/${requireId(taskId, 'taskId')}/comment`, {
        query: before ? { start: before.start, start_id: before.startId } : undefined
      })
      return mapCommentPage(parseComments(json))
    },

    async listReplies(commentId) {
      const json = await http.request<unknown>('GET', `/comment/${requireId(commentId, 'commentId')}/reply`)
      return mapCommentPage(parseComments(json)).comments.sort((a, b) => a.createdAt - b.createdAt)
    },

    async listStatuses(listId) {
      return parseStatuses(await http.request<unknown>('GET', `/list/${requireId(listId, 'listId')}`))
    },

    async listCustomFields(listId) {
      const key = listId
      const cached = fieldCache.get(key)
      if (cached && Date.now() - cached.at < 60 * 60_000) return cached.fields
      const json = await http.request<unknown>('GET', `/list/${requireId(listId, 'listId')}/field`)
      const fields = Array.isArray((json as { fields?: unknown })?.fields) ? (json as { fields: unknown[] }).fields : []
      const result = fields.flatMap((raw): ReturnType<typeof mapCustomFieldModel>[] => {
        if (!raw || typeof raw !== 'object') return []
        const r = raw as Record<string, unknown>
        if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.type !== 'string') return []
        const config = r.type_config && typeof r.type_config === 'object' ? r.type_config as Record<string, unknown> : {}
        const options = Array.isArray(config.options) ? config.options.flatMap((o) => {
          if (!o || typeof o !== 'object') return []
          const x = o as Record<string, unknown>
          return [{ id: typeof x.id === 'string' ? x.id : null, name: typeof x.name === 'string' ? x.name : null, orderindex: typeof x.orderindex === 'number' ? x.orderindex : null }]
        }) : []
        const supported = ['text', 'short_text', 'number', 'currency', 'drop_down', 'labels', 'date', 'checkbox', 'people', 'url'].includes(r.type)
        return [mapCustomFieldModel({ id: r.id, name: r.name, type: r.type, options, read_only: r.read_only === true || !supported })]
      })
      fieldCache.set(key, { at: Date.now(), fields: result })
      if (fieldCache.size > 100) fieldCache.delete(fieldCache.keys().next().value as string)
      return result
    },

    async setStatus(taskId, status) {
      await http.request('PUT', `/task/${requireId(taskId, 'taskId')}`, { body: { status } })
    },

    async updateTask(taskId, patch) {
      // ClickUp exposes no transactional or batch endpoint for custom fields. Preflight every
      // path and value before the first write so malformed input cannot partially mutate a task.
      // A server/network failure after writes begin can still leave earlier fields applied.
      const encodedTaskId = requireId(taskId, 'taskId')
      const customFieldUpdates = preflightCustomFieldUpdates(patch.customFields)
      const body = patchBody(patch)
      if (Object.keys(body).length > 0) await http.request('PUT', `/task/${encodedTaskId}`, { body })
      for (const [fieldPath, wireValue] of customFieldUpdates) {
        await http.request('POST', `/task/${encodedTaskId}/field/${fieldPath}`, { body: { value: wireValue } })
      }
    },

    async addTag(taskId, name) {
      await http.request('POST', `/task/${requireId(taskId, 'taskId')}/tag/${requireId(name, 'tagName')}`)
    },

    async removeTag(taskId, name) {
      await http.request('DELETE', `/task/${requireId(taskId, 'taskId')}/tag/${requireId(name, 'tagName')}`)
    },

    async listSpaceTags(spaceId) {
      const json = await http.request<unknown>('GET', `/space/${requireId(spaceId, 'spaceId')}/tag`)
      return parseSpaceTags(json).sort((a, b) => a.localeCompare(b))
    },

    async listMembers(teamId) {
      const json = await http.request<unknown>('GET', '/team')
      return parseMembers(json, teamId).map(mapPerson)
    },

    async checklist(taskId, action) {
      switch (action.kind) {
        case 'create':
          await http.request('POST', `/task/${requireId(taskId, 'taskId')}/checklist`, { body: { name: action.name } })
          return
        case 'rename':
          await http.request('PUT', `/checklist/${requireId(action.checklistId, 'checklistId')}`, {
            body: { name: action.name }
          })
          return
        case 'delete':
          await http.request('DELETE', `/checklist/${requireId(action.checklistId, 'checklistId')}`)
          return
        case 'addItem':
          await http.request('POST', `/checklist/${requireId(action.checklistId, 'checklistId')}/checklist_item`, {
            body: { name: action.name }
          })
          return
        case 'editItem': {
          const body: { name?: string; resolved?: boolean } = {}
          if (action.name !== undefined) body.name = action.name
          if (action.resolved !== undefined) body.resolved = action.resolved
          await http.request(
            'PUT',
            `/checklist/${requireId(action.checklistId, 'checklistId')}/checklist_item/${requireId(action.itemId, 'itemId')}`,
            { body }
          )
          return
        }
        case 'deleteItem':
          await http.request(
            'DELETE',
            `/checklist/${requireId(action.checklistId, 'checklistId')}/checklist_item/${requireId(action.itemId, 'itemId')}`
          )
          return
      }
    },

    async createSubtask(listId, parentId, name) {
      const json = await http.request<unknown>('POST', `/list/${requireId(listId, 'listId')}/task`, {
        body: { name, parent: parentId }
      })
      return parseCreatedId(json)
    },

    async createTask(listId, input) {
      const json = await http.request<unknown>('POST', `/list/${requireId(listId, 'listId')}/task`, {
        body: createBody(input)
      })
      return mapTaskDetail(parseTask(json))
    },

    async getRunningTimeEntry(teamId) {
      const json = await http.request<unknown>('GET', `/team/${requireId(teamId, 'teamId')}/time_entries/current`)
      return parseTimeEntry(json)
    },

    async startTimeEntry(teamId, taskId) {
      requireId(taskId, 'taskId')
      const json = await http.request<unknown>('POST', `/team/${requireId(teamId, 'teamId')}/time_entries/start`, {
        body: { tid: taskId }
      })
      const entry = parseTimeEntry(json)
      if (entry === null) throw new PluginError('clickup_unavailable', 'ClickUp did not return the timer it started.')
      return entry
    },

    async stopTimeEntry(teamId) {
      const json = await http.request<unknown>('POST', `/team/${requireId(teamId, 'teamId')}/time_entries/stop`, { body: {} })
      const entry = parseTimeEntry(json)
      if (entry === null) throw new PluginError('not_found', 'No timer is running.')
      return entry
    },

    async listTimeEntries(teamId, taskId, options) {
      const json = await http.request<unknown>('GET', `/team/${requireId(teamId, 'teamId')}/time_entries`, {
        query: { task_id: taskId, ...(options.userId === undefined ? {} : { assignee: options.userId }), ...(options.from === undefined ? {} : { start_date: options.from }), ...(options.to === undefined ? {} : { end_date: options.to }), page: options.page }
      })
      const parsed = parseTimeEntries(json)
      return { entries: parsed.entries, page: options.page, lastPage: parsed.lastPage }
    },

    async createTimeEntry(teamId, input) {
      const json = await http.request<unknown>('POST', `/team/${requireId(teamId, 'teamId')}/time_entries/manual`, {
        body: { tid: input.taskId, start: input.start, duration: input.durationMs, description: input.description }
      })
      const entry = parseTimeEntry(json)
      if (!entry) throw new PluginError('clickup_unavailable', 'ClickUp did not return the time entry it created.')
      return mapTimeEntryHistory(entry)
    },

    async updateTimeEntry(teamId, entryId, input) {
      const body: Record<string, unknown> = { tid: input.taskId }
      if (input.start !== undefined) body.start = input.start
      if (input.durationMs !== undefined) body.duration = input.durationMs
      if (input.description !== undefined) body.description = input.description
      const json = await http.request<unknown>('PUT', `/team/${requireId(teamId, 'teamId')}/time_entries/${requireId(entryId, 'entryId')}`, { body })
      const entry = parseTimeEntry(json)
      if (!entry) throw new PluginError('clickup_unavailable', 'ClickUp did not return the time entry it updated.')
      return mapTimeEntryHistory(entry)
    },

    async deleteTimeEntry(teamId, entryId) {
      await http.request('DELETE', `/team/${requireId(teamId, 'teamId')}/time_entries/${requireId(entryId, 'entryId')}`)
    },

    async addComment(taskId, comment) {
      const id = await postComment(http, `/task/${requireId(taskId, 'taskId')}/comment`, comment)
      if (id !== null && comment.mentions.length > 0) {
        await http.request('PUT', `/comment/${requireId(id, 'commentId')}`, {
          body: { comment: commentParts(comment.text, comment.mentions) }
        })
      }
    },

    async replyComment(commentId, comment) {
      const id = await postComment(http, `/comment/${requireId(commentId, 'commentId')}/reply`, comment)
      if (id !== null && comment.mentions.length > 0) {
        await http.request('PUT', `/comment/${requireId(id, 'commentId')}`, {
          body: { comment: commentParts(comment.text, comment.mentions) }
        })
      }
    },

    async editComment(commentId, edit) {
      const body: { comment_text?: string; assignee?: number | null; resolved?: boolean } = {}
      if (edit.text !== undefined) body.comment_text = edit.text
      if (edit.assigneeId !== undefined) body.assignee = edit.assigneeId === null ? null : Number(edit.assigneeId)
      if (edit.resolved !== undefined) body.resolved = edit.resolved
      await http.request('PUT', `/comment/${requireId(commentId, 'commentId')}`, { body })
    },

    async deleteComment(commentId) {
      await http.request('DELETE', `/comment/${requireId(commentId, 'commentId')}`)
    }
  }
}

const PRIORITY_WIRE: Record<Priority, number> = { urgent: 1, high: 2, normal: 3, low: 4 }

function dateBody(key: 'due' | 'start', value: DateValue | null): Record<string, unknown> {
  return value === null
    ? { [`${key}_date`]: null }
    : { [`${key}_date`]: value.at, [`${key}_date_time`]: value.hasTime }
}

/** The PUT /task/{id} body for a patch; only the patch's own keys are sent. */
export function patchBody(patch: TaskPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (patch.name !== undefined) body.name = patch.name
  if (patch.markdownDescription !== undefined) {
    // '' clears: ClickUp only blanks a description through the plain field.
    if (patch.markdownDescription === '') body.description = ' '
    else body.markdown_content = patch.markdownDescription
  }
  if (patch.status !== undefined) body.status = patch.status
  if (patch.priority !== undefined) body.priority = patch.priority === null ? null : PRIORITY_WIRE[patch.priority]
  if (patch.dueDate !== undefined) Object.assign(body, dateBody('due', patch.dueDate))
  if (patch.startDate !== undefined) Object.assign(body, dateBody('start', patch.startDate))
  if (patch.timeEstimateMs !== undefined) body.time_estimate = patch.timeEstimateMs
  if (patch.assignees !== undefined) {
    body.assignees = { add: patch.assignees.add.map(Number), rem: patch.assignees.remove.map(Number) }
  }
  if (patch.watchers !== undefined) {
    body.watchers = { add: patch.watchers.add.map(Number), rem: patch.watchers.remove.map(Number) }
  }
  if (patch.parentId !== undefined) body.parent = patch.parentId
  delete (body as Record<string, unknown>).customFields
  return body
}

/** The POST /list/{id}/task body for the Browse composer; unset optional fields are omitted. */
export function createBody(input: TaskCreateInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: input.name }
  if (input.markdownDescription !== undefined && input.markdownDescription.trim() !== '') {
    body.markdown_content = input.markdownDescription
  }
  if (input.priority !== undefined && input.priority !== null) body.priority = PRIORITY_WIRE[input.priority]
  if (input.dueDate !== undefined && input.dueDate !== null) Object.assign(body, dateBody('due', input.dueDate))
  if (input.assignees !== undefined && input.assignees.length > 0) body.assignees = input.assignees.map(Number)
  if (input.customFields !== undefined && Object.keys(input.customFields).length > 0) {
    body.custom_fields = Object.entries(input.customFields).map(([id, value]) => ({ id, value: customFieldWireValue(value) }))
  }
  return body
}


function customFieldWireValue(value: unknown): unknown {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const date = value as { at?: unknown; hasTime?: unknown }
    if (typeof date.at === 'number' && typeof date.hasTime === 'boolean') return date.at
  }
  return value
}

/**
 * Validates all custom-field writes before updateTask sends its first request.
 * ClickUp has no transaction for the per-field POST endpoint, so this is the strongest
 * atomicity available for local validation failures.
 */
function preflightCustomFieldUpdates(customFields: TaskPatch['customFields']): [string, unknown][] {
  if (!customFields) return []
  const updates: [string, unknown][] = []
  for (const [fieldId, value] of Object.entries(customFields)) {
    const fieldPath = requireId(fieldId, 'fieldId')
    const wireValue = customFieldWireValue(value)
    try {
      const encoded = JSON.stringify({ value: wireValue })
      if (encoded === undefined) throw new Error('undefined value')
    } catch {
      throw new PluginError('invalid_input', `Invalid value for custom field "${fieldId}".`)
    }
    if (typeof wireValue === 'number' && !Number.isFinite(wireValue)) {
      throw new PluginError('invalid_input', `Invalid value for custom field "${fieldId}".`)
    }
    updates.push([fieldPath, wireValue])
  }
  return updates
}

/** POSTs a comment or reply; answers the new comment's id, or null when ClickUp hid it. */
async function postComment(http: ClickUpHttp, path: string, comment: CommentInput): Promise<string | null> {
  const json = await http.request<unknown>('POST', path, {
    body: { comment_text: comment.text, notify_all: false }
  })
  return parseCreatedId(json)
}

/** What the worker's composition root uses: one tracker per token. */
export function clickUpTrackerFactory(fetchImpl: FetchLike): TaskTrackerFactory {
  return (token) => createClickUpTracker(createClickUpHttp({ token, fetch: fetchImpl }))
}
