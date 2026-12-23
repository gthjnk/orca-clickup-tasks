import type { Clipboard, Clock } from '../ports'
import type { CacheStore } from '../stores/cache-store'
import { PluginError } from '../../shared/errors'

export interface DiagnosticTiming {
  count: number
  totalMs: number
  maxMs: number
}

export interface DiagnosticBundle {
  pluginVersion: string
  host: { apiMajor: number; apiMinor: number; featureFlags: Record<string, boolean> }
  cache: { ageMs: number | null }
  recentErrorCodes: string[]
  requestTimings: Record<string, DiagnosticTiming>
}

/** In-memory, opt-in diagnostics. It deliberately has no fetch, secrets, or task data access. */
export class DiagnosticsService {
  private readonly timings = new Map<string, DiagnosticTiming>()
  private readonly errors: string[] = []

  constructor(
    private readonly cache: CacheStore,
    private readonly clock: Clock,
    private readonly host: { apiMajor: number; apiMinor: number; featureFlags: Record<string, boolean> },
    private readonly pluginVersion: string,
    private readonly clipboard: Clipboard
  ) {}

  record(name: string, elapsedMs: number, errorCode?: string): void {
    const prior = this.timings.get(name) ?? { count: 0, totalMs: 0, maxMs: 0 }
    this.timings.set(name, {
      count: prior.count + 1,
      totalMs: prior.totalMs + Math.max(0, Math.round(elapsedMs)),
      maxMs: Math.max(prior.maxMs, Math.max(0, Math.round(elapsedMs)))
    })
    if (errorCode) {
      this.errors.push(errorCode)
      if (this.errors.length > 20) this.errors.shift()
    }
  }

  async bundle(): Promise<DiagnosticBundle> {
    const fetchedAt = await this.cache.latestFetchedAt()
    return {
      pluginVersion: this.pluginVersion,
      host: { apiMajor: this.host.apiMajor, apiMinor: this.host.apiMinor, featureFlags: { ...this.host.featureFlags } },
      cache: { ageMs: fetchedAt === null ? null : Math.max(0, this.clock() - fetchedAt) },
      recentErrorCodes: [...this.errors],
      requestTimings: Object.fromEntries([...this.timings].map(([name, timing]) => [name, { ...timing }]))
    }
  }

  async copy(): Promise<{ ok: true }> {
    const text = JSON.stringify(await this.bundle())
    if (!(await this.clipboard.write(text))) throw new PluginError('orca_failed', 'Could not reach the system clipboard.')
    return { ok: true }
  }
}
