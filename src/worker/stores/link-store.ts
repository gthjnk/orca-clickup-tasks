// Durable ClickUp task ↔ Orca workspace links. Kept deliberately small and append-only:
// a removed workspace stays as history, marked missing when enriched.
// Worker-only.
import type { JsonValue } from 'orca'
import type { OrcaWorkspaceLink } from '../../shared/model'
import type { KeyValueStore } from '../ports'

const LINKS_KEY = 'orca.links'
const MAX_LINKS_PER_TASK = 5
const MAX_TASKS = 100

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function strOrNull(v: unknown): v is string | null {
  return v === null || typeof v === 'string'
}

function isLink(v: unknown): v is OrcaWorkspaceLink {
  return (
    isRecord(v) &&
    typeof v.taskId === 'string' &&
    typeof v.workspaceId === 'string' &&
    (v.workspaceListId === undefined || strOrNull(v.workspaceListId)) &&
    typeof v.projectId === 'string' &&
    strOrNull(v.projectHostId) &&
    typeof v.projectName === 'string' &&
    typeof v.workspaceName === 'string' &&
    strOrNull(v.branch) &&
    strOrNull(v.path) &&
    strOrNull(v.hostId) &&
    strOrNull(v.agent) &&
    strOrNull(v.terminalId) &&
    typeof v.createdAt === 'number' &&
    Number.isFinite(v.createdAt)
  )
}

type LinkMap = Record<string, OrcaWorkspaceLink[]>

export class LinkStore {
  constructor(private readonly kv: KeyValueStore) {}

  // KeyValueStore has no compare-and-swap. Serialize read-modify-write operations in this worker so
  // two workspaces started at once cannot overwrite each other's links.
  private queue: Promise<void> = Promise.resolve()

  private async mutate(work: (map: LinkMap) => void | Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      const map = await this.read()
      await work(map)
      await this.write(map)
    })
    this.queue = run.catch(() => undefined)
    await run
  }

  /** Corrupt or future data reads as empty; links are recoverable metadata, not worth breaking the panel. */
  private async read(): Promise<LinkMap> {
    const raw = await this.kv.get(LINKS_KEY)
    if (!isRecord(raw)) return {}
    const out: LinkMap = {}
    for (const [taskId, value] of Object.entries(raw)) {
      if (!Array.isArray(value)) continue
      const links = (value as unknown[]).filter(isLink).slice(0, MAX_LINKS_PER_TASK)
      if (links.length > 0) out[taskId] = links
    }
    return out
  }

  private async write(map: LinkMap): Promise<void> {
    const entries = Object.entries(map)
      .filter(([, links]) => links.length > 0)
      .sort((a, b) => (b[1][0]?.createdAt ?? 0) - (a[1][0]?.createdAt ?? 0))
      .slice(0, MAX_TASKS)
    await this.kv.set(LINKS_KEY, Object.fromEntries(entries) as unknown as JsonValue)
  }

  async all(): Promise<LinkMap> {
    return this.read()
  }

  async forTask(taskId: string): Promise<OrcaWorkspaceLink[]> {
    return (await this.read())[taskId] ?? []
  }

  /** Adds newest-first and bounds history per task and overall. */
  async add(link: OrcaWorkspaceLink): Promise<void> {
    await this.mutate((map) => {
      const existing = map[link.taskId] ?? []
      map[link.taskId] = [link, ...existing.filter((l) => l.workspaceId !== link.workspaceId)].slice(0, MAX_LINKS_PER_TASK)
    })
  }

  /** Patches mutable host-derived fields of one stored link while preserving its history position. */
  async patch(taskId: string, workspaceId: string, patch: Partial<Pick<OrcaWorkspaceLink, 'terminalId' | 'agent' | 'workspaceListId' | 'workspaceName' | 'branch' | 'path' | 'hostId' | 'projectId'>>): Promise<void> {
    await this.mutate((map) => {
      const links = map[taskId]
      if (!links) return
      map[taskId] = links.map((link) => (link.workspaceId === workspaceId ? { ...link, ...patch } : link))
    })
  }

  /** Removes one linked workspace wherever either id form matches; answers the affected task ids. */
  async removeWorkspace(workspaceId: string): Promise<string[]> {
    const affected: string[] = []
    await this.mutate((map) => {
      for (const [taskId, links] of Object.entries(map)) {
        const kept = links.filter((l) => l.workspaceId !== workspaceId && l.workspaceListId !== workspaceId)
        if (kept.length === links.length) continue
        affected.push(taskId)
        if (kept.length === 0) delete map[taskId]
        else map[taskId] = kept
      }
    })
    return affected
  }

  /** The stored link for either id form, or undefined; used before opening arbitrary workspaces. */
  async findWorkspace(workspaceId: string): Promise<OrcaWorkspaceLink | undefined> {
    for (const links of Object.values(await this.read())) {
      const hit = links.find((l) => l.workspaceId === workspaceId || l.workspaceListId === workspaceId)
      if (hit) return hit
    }
    return undefined
  }
}
