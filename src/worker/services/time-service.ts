// ClickUp time tracking use cases. No polling: the panel asks when a detail opens or after a write.
import { PluginError } from '../../shared/errors'
import type { TimeEntriesPage, TimeEntryHistory, TimeEntryRef } from '../../shared/model'
import type { AuthService } from './auth-service'

export interface TimeServiceDeps {
  auth: AuthService
}

export class TimeService {
  private inFlightCurrent: { tracker: Awaited<ReturnType<AuthService['tracker']>>; teamId: string; promise: Promise<TimeEntryRef | null> } | null = null
  private writes: Promise<void> = Promise.resolve()

  constructor(private readonly deps: TimeServiceDeps) {}

  /** Starts/stops are serialized worker-wide: two panels must not both pass the singleton check. */
  private enqueueWrite<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work)
    this.writes = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** The authenticated user's running timer, or null. Concurrent panel reads share one ClickUp call. */
  async current(): Promise<TimeEntryRef | null> {
    const { tracker, teamId } = await this.deps.auth.session()
    const inFlight = this.inFlightCurrent
    if (inFlight && inFlight.tracker === tracker && inFlight.teamId === teamId) return inFlight.promise
    const promise = tracker.getRunningTimeEntry(teamId).finally(() => {
      if (this.inFlightCurrent?.promise === promise) this.inFlightCurrent = null
    })
    this.inFlightCurrent = { tracker, teamId, promise }
    return promise
  }

  /**
   * Starts a timer after re-checking the singleton. ClickUp's behavior for starting over another
   * timer has varied by client/plan, so this plugin never relies on it: a running timer is a conflict.
   */
  async start(taskId: string): Promise<TimeEntryRef> {
    if (!taskId) throw new PluginError('invalid_input', 'No task id.')
    return this.enqueueWrite(async () => {
      const { tracker, teamId } = await this.deps.auth.session()
      const running = await tracker.getRunningTimeEntry(teamId)
      if (running) {
        const where = running.taskName ? ` on “${running.taskName}”` : running.taskId ? ' on another task' : ''
        throw new PluginError('conflict', `A ClickUp timer is already running${where}. Stop it before starting one here.`)
      }
      return tracker.startTimeEntry(teamId, taskId)
    })
  }

  /** Stops whatever timer is running for the authenticated user and answers the completed entry. */
  async stop(): Promise<TimeEntryRef> {
    return this.enqueueWrite(async () => {
      const { tracker, teamId } = await this.deps.auth.session()
      return tracker.stopTimeEntry(teamId)
    })
  }

  async entries(taskId: string, options: { from?: number; to?: number; page?: number } = {}): Promise<TimeEntriesPage> {
    if (!taskId) throw new PluginError('invalid_input', 'No task id.')
    if (options.from !== undefined && (!Number.isFinite(options.from) || options.from < 0)) throw new PluginError('invalid_input', 'from must be epoch milliseconds.')
    if (options.to !== undefined && (!Number.isFinite(options.to) || options.to < 0)) throw new PluginError('invalid_input', 'to must be epoch milliseconds.')
    if (options.from !== undefined && options.to !== undefined && options.from > options.to) throw new PluginError('invalid_input', 'from must be before to.')
    const page = options.page ?? 0
    if (!Number.isInteger(page) || page < 0 || page > 1000) throw new PluginError('invalid_input', 'Bad time-entry page.')
    return this.deps.auth.session().then(({ tracker, teamId, userId }) => tracker.listTimeEntries(teamId, taskId, { ...options, page, userId }))
  }

  async create(input: { taskId: string; start: number; durationMs: number; description: string }): Promise<TimeEntryHistory> {
    validateEntry(input.taskId, input.start, input.durationMs, input.description)
    const { tracker, teamId } = await this.deps.auth.session()
    return tracker.createTimeEntry(teamId, input)
  }

  async update(entryId: string, input: { taskId: string; start?: number; durationMs?: number; description?: string }): Promise<TimeEntryHistory> {
    if (!entryId) throw new PluginError('invalid_input', 'No time-entry id.')
    if (!input.taskId) throw new PluginError('invalid_input', 'No task id.')
    if (input.start !== undefined && (!Number.isFinite(input.start) || input.start < 0)) throw new PluginError('invalid_input', 'Start must be epoch milliseconds.')
    if (input.durationMs !== undefined && (!Number.isInteger(input.durationMs) || input.durationMs <= 0)) throw new PluginError('invalid_input', 'Duration must be positive whole milliseconds.')
    if (input.description !== undefined && input.description.length > 4000) throw new PluginError('invalid_input', 'Description is too long.')
    const { tracker, teamId } = await this.deps.auth.session()
    return tracker.updateTimeEntry(teamId, entryId, input)
  }

  async delete(entryId: string, taskId: string): Promise<{ ok: true }> {
    if (!entryId || !taskId) throw new PluginError('invalid_input', 'Time-entry and task ids are required.')
    const { tracker, teamId } = await this.deps.auth.session()
    await tracker.deleteTimeEntry(teamId, entryId)
    return { ok: true }
  }

}

function validateEntry(taskId: string, start: number, durationMs: number, description: string): void {
  if (!taskId) throw new PluginError('invalid_input', 'No task id.')
  if (!Number.isFinite(start) || start < 0) throw new PluginError('invalid_input', 'Start must be epoch milliseconds.')
  if (!Number.isInteger(durationMs) || durationMs <= 0) throw new PluginError('invalid_input', 'Duration must be positive whole milliseconds.')
  if (typeof description !== 'string' || description.length > 4000) throw new PluginError('invalid_input', 'Description is too long.')
}
