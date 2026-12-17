// Small preferences. Keys include 'prefs.teamId' (selected ClickUp Workspace), 'prefs.userId' (the
// token's user) and the atomic 'prefs.orca' execution-settings object. Worker-only.
import type { JsonValue } from 'orca'
import type { KeyValueStore } from '../ports'

export class PrefsStore {
  constructor(private readonly kv: KeyValueStore) {}

  private async str(key: string): Promise<string | null> {
    const v = await this.kv.get(key)
    return typeof v === 'string' && v !== '' ? v : null
  }

  private async setOrDelete(key: string, value: string | null): Promise<void> {
    if (value === null) await this.kv.delete(key)
    else await this.kv.set(key, value)
  }

  async teamId(): Promise<string | null> {
    return this.str('prefs.teamId')
  }
  async setTeamId(teamId: string | null): Promise<void> {
    await this.setOrDelete('prefs.teamId', teamId)
  }
  async userId(): Promise<string | null> {
    return this.str('prefs.userId')
  }
  async setUserId(userId: string | null): Promise<void> {
    await this.setOrDelete('prefs.userId', userId)
  }

  /** Execution defaults as one object: project id/host id are a pair and must not tear. */
  async orcaSettings(): Promise<OrcaStoredSettings> {
    const raw = await this.kv.get('prefs.orca')
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) return parseOrcaStored(raw as Record<string, unknown>)
    if (raw !== null) return emptyOrcaStored()
    // v0.2 development builds used three separate keys. Read them once; the next save atomically
    // writes the object and removes them.
    const [projectId, projectHostId, agent] = await Promise.all([
      this.str('prefs.orca.projectId'),
      this.str('prefs.orca.projectHostId'),
      this.str('prefs.orca.agent')
    ])
    return { projectId, projectHostId, agent, projectsByList: {} }
  }

  // Writes are serialized because plugin KV has no compare-and-swap: a project selection save and a
  // per-List mapping write must never erase one another.
  private orcaQueue: Promise<void> = Promise.resolve()

  private async mutateOrca(work: (current: OrcaStoredSettings) => OrcaStoredSettings): Promise<void> {
    const run = this.orcaQueue.then(async () => {
      const next = work(await this.orcaSettings())
      await this.kv.set('prefs.orca', {
        projectId: next.projectId,
        projectHostId: next.projectHostId,
        agent: next.agent === '' ? null : next.agent,
        projectsByList: Object.fromEntries(Object.entries(next.projectsByList).slice(-MAX_PROJECT_LIST_CHOICES)) as unknown as JsonValue
      })
      await Promise.all([
        this.kv.delete('prefs.orca.projectId'),
        this.kv.delete('prefs.orca.projectHostId'),
        this.kv.delete('prefs.orca.agent')
      ])
    })
    this.orcaQueue = run.catch(() => undefined)
    await run
  }

  /** Saves global defaults while preserving per-List project choices. */
  async setOrcaSettings(settings: { projectId: string | null; projectHostId: string | null; agent: string | null }): Promise<void> {
    await this.mutateOrca((current) => ({ ...current, ...settings }))
  }

  /** Clears a per-List override so the List follows the global default again. */
  async clearOrcaProjectForList(listId: string): Promise<void> {
    await this.mutateOrca((current) => ({
      ...current,
      projectsByList: Object.fromEntries(Object.entries(current.projectsByList).filter(([id]) => id !== listId))
    }))
  }

  /** Remembers a deliberate project choice for one ClickUp List. */
  async setOrcaProjectForList(listId: string, choice: { projectId: string; projectHostId: string | null }): Promise<void> {
    if (listId.trim() === '') return
    await this.mutateOrca((current) => ({
      ...current,
      projectsByList: { ...Object.fromEntries(Object.entries(current.projectsByList).filter(([id]) => id !== listId)), [listId]: choice }
    }))
  }
}

export interface OrcaStoredSettings {
  projectId: string | null
  projectHostId: string | null
  agent: string | null
  projectsByList: Record<string, { projectId: string; projectHostId: string | null }>
}

const MAX_PROJECT_LIST_CHOICES = 100

function emptyOrcaStored(): OrcaStoredSettings {
  return { projectId: null, projectHostId: null, agent: null, projectsByList: {} }
}

function parseOrcaStored(v: Record<string, unknown>): OrcaStoredSettings {
  const strOrNull = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null)
  const projectsByList: OrcaStoredSettings['projectsByList'] = {}
  if (typeof v.projectsByList === 'object' && v.projectsByList !== null && !Array.isArray(v.projectsByList)) {
    for (const [listId, choice] of Object.entries(v.projectsByList as Record<string, unknown>).slice(-MAX_PROJECT_LIST_CHOICES)) {
      if (listId.trim() === '' || typeof choice !== 'object' || choice === null || Array.isArray(choice)) continue
      const c = choice as Record<string, unknown>
      const projectId = strOrNull(c.projectId)
      if (projectId === null || (c.projectHostId !== null && typeof c.projectHostId !== 'string')) continue
      projectsByList[listId] = { projectId, projectHostId: typeof c.projectHostId === 'string' && c.projectHostId !== '' ? c.projectHostId : null }
    }
  }
  return {
    projectId: strOrNull(v.projectId),
    projectHostId: strOrNull(v.projectHostId),
    agent: strOrNull(v.agent),
    projectsByList
  }
}
