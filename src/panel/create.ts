// Actions for the inline Browse "New task" composer. Kept apart from api.ts because creating a
// task composes several existing actions (refresh the List, then open the fresh detail).
import { read, set, update } from 'orca'
import { parseDateInput } from '../shared/edit'
import type { Priority, TaskCreateInput } from '../shared/model'
import * as api from './api'
import * as s from './state'

function blank(listId: string | null, open: boolean): s.CreateTaskState {
  return { listId, open, name: '', description: '', priority: 'none', due: '', assignToMe: true, saving: false, error: null }
}

/** Opens the composer for one Browse List; opening another List moves the draft there deliberately. */
export function openCreateTask(listId: string): void {
  update(s.createTask, (c) => (c.listId === listId && c.open ? c : blank(listId, true)))
}

export function closeCreateTask(): void {
  const current = read(s.createTask)
  set(s.createTask, blank(current.listId, false))
}

export function patchCreateTask(patch: Partial<Pick<s.CreateTaskState, 'name' | 'description' | 'priority' | 'due' | 'assignToMe'>>): void {
  update(s.createTask, (c) => ({ ...c, ...patch, error: null }))
}

/** Validates in the panel first, but the worker still strictly validates everything it writes. */
export async function submitCreateTask(): Promise<void> {
  const state = read(s.createTask)
  if (!state.open || !state.listId || state.saving) return
  const fail = (message: string) => update(s.createTask, (c) => ({ ...c, saving: false, error: message }))
  const name = state.name.trim()
  if (!name) {
    fail('Task name is required.')
    return
  }

  const due = parseDateInput(state.due, Date.now())
  if (due === 'invalid') {
    fail('Use YYYY-MM-DD, YYYY-MM-DD HH:mm, today, tomorrow, or a shift such as +3d.')
    return
  }
  const dueDate: TaskCreateInput['dueDate'] = due ?? undefined

  const userId = read(s.auth)?.user?.id
  if (state.assignToMe && !userId) {
    fail('Your ClickUp profile is not loaded; reconnect or create the task unassigned.')
    return
  }
  const input: TaskCreateInput = { name }
  const description = state.description.trim()
  if (description) input.markdownDescription = description
  if (state.priority !== 'none') input.priority = state.priority as Priority
  if (dueDate) input.dueDate = dueDate
  if (state.assignToMe && userId) input.assignees = [userId]

  update(s.createTask, (c) => ({ ...c, saving: true, error: null }))
  try {
    const created = await api.call('tasks.create', { listId: state.listId, task: input })
    set(s.createTask, blank(state.listId, false))
    void api.loadBrowsePage(true)
    void api.openTask(created.id, null, created)
  } catch (error) {
    update(s.createTask, (c) => ({ ...c, saving: false, error: api.messageFor(error) }))
  }
}
