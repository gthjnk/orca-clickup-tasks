// ClickUp time tracking use cases. No polling: the panel asks when a detail opens or after a write.
import { PluginError } from '../../shared/errors'
import type { TimeEntryRef } from '../../shared/model'
import type { AuthService } from './auth-service'

export interface TimeServiceDeps {
  auth: AuthService
}

export class TimeService {
  private inFlightCurrent: Promise<TimeEntryRef | null> | null = null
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
    this.inFlightCurrent ??= this.readCurrent().finally(() => {
      this.inFlightCurrent = null
    })
    return this.inFlightCurrent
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

  private async readCurrent(): Promise<TimeEntryRef | null> {
    const { tracker, teamId } = await this.deps.auth.session()
    return tracker.getRunningTimeEntry(teamId)
  }
}
