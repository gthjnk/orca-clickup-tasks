// ClickUp task → Orca execution integration: project settings, workspace links, creation/opening,
// agent launch and live enrichment. The service depends on the OrcaHost port, not on Orca APIs.
import { messageOf, PluginError } from '../../shared/errors'
import type {
  OrcaIntegrationSettings,
  OrcaProjectChoice,
  OrcaProjectRef,
  OrcaStartResult,
  OrcaWorkspaceLink,
  OrcaWorkspaceLinkState,
  OrcaWorkspaceRow,
  TaskDetail,
  WorkspaceLifecycleAction,
  WorkspaceLifecycleActionResult,
  WorkspaceLifecycleState
} from '../../shared/model'
import { agentPromptFor, capAgentPrompt, capWorkspaceName, workspaceNameFor } from '../../shared/orca-prompt'
import type { Clock, OrcaHost, PanelPoster } from '../ports'
import type { LinkStore } from '../stores/link-store'
import type { PrefsStore } from '../stores/prefs-store'
import type { TaskService } from './task-service'

export interface OrcaServiceDeps {
  host: OrcaHost
  prefs: PrefsStore
  links: LinkStore
  tasks: TaskService
  clipboard?: { write(text: string): Promise<boolean> }
  post: PanelPoster
  clock: Clock
  redactSecrets?: (text: string) => Promise<string>
  nonce?: () => string
}

const MAX_LINK_TASKS_PER_REQUEST = 100

/** Redacts user-controlled text before bounding so truncation cannot leak a partial token. */
async function redactTaskText(task: TaskDetail, redact: (text: string) => Promise<string>): Promise<TaskDetail> {
  const names = async <T extends { name: string }>(rows: readonly T[]): Promise<T[]> =>
    Promise.all(rows.map(async (row) => ({ ...row, name: await redact(row.name) })))
  const checklists = await Promise.all(
    task.checklists.map(async (checklist) => ({
      ...checklist,
      name: await redact(checklist.name),
      items: await names(checklist.items)
    }))
  )
  return {
    ...task,
    customId: task.customId === null ? null : await redact(task.customId),
    name: await redact(task.name),
    location: await redact(task.location),
    status: { ...task.status, name: await redact(task.status.name) },
    description: await redact(task.description),
    tags: await Promise.all(task.tags.map(redact)),
    assignees: await names(task.assignees),
    watchers: await names(task.watchers),
    checklists
  }
}

function sameProject(project: OrcaProjectRef, id: string, hostId: string | null): boolean {
  return project.id === id && project.hostId === hostId
}

function rowUpdate(link: OrcaWorkspaceLink, row: OrcaWorkspaceRow | undefined): OrcaWorkspaceLink {
  if (!row) return link
  return {
    ...link,
    workspaceName: row.name || link.workspaceName,
    workspaceListId: row.id,
    branch: row.branch,
    path: row.path,
    hostId: row.hostId,
    projectId: row.projectId ?? link.projectId
  }
}

function hostRowMatches(rowHostId: string | null, wantedHostId: string | null): boolean {
  if (wantedHostId === null) return true
  // Older local rows can lack a host id; a null row must never satisfy an SSH/runtime project.
  if (rowHostId === null) return wantedHostId === 'local'
  return rowHostId === wantedHostId
}

function rowInProject(row: OrcaWorkspaceRow, project: OrcaProjectRef): boolean {
  return row.projectId === project.id && hostRowMatches(row.hostId, project.hostId)
}

function createdWorkspaceIdIn(message: string): string | null {
  const marker = 'the workspace was created: '
  const at = message.lastIndexOf(marker)
  if (at < 0) return null
  const id = message.slice(at + marker.length).trim()
  return id !== '' && id.length <= 1024 ? id : null
}

function withoutCreatedWorkspaceId(message: string): string {
  const at = message.lastIndexOf('; the workspace was created:')
  return at >= 0 ? message.slice(0, at) : message
}

type WorkspaceListing = Awaited<ReturnType<OrcaHost['listWorkspaces']>>

export class OrcaService {
  constructor(private readonly deps: OrcaServiceDeps) {}

  private workspacesInFlight: Promise<WorkspaceListing> | null = null

  /** Concurrent panel reads share one host list; nothing is cached beyond the in-flight call. */
  private listWorkspaces(): Promise<WorkspaceListing> {
    this.workspacesInFlight ??= this.deps.host.listWorkspaces({ includeStatus: true }).finally(() => {
      this.workspacesInFlight = null
    })
    return this.workspacesInFlight
  }

  /** Visible Git projects plus the effective saved defaults. Folder projects are not valid targets. */
  async settings(): Promise<OrcaIntegrationSettings> {
    const listed = await this.deps.host.listProjects()
    const projects = listed.projects.filter((p) => p.kind === 'git' && p.path.trim() !== '' && !this.isHidden(p))
    const saved = await this.deps.prefs.orcaSettings()
    const stored = saved.projectId ? projects.find((p) => sameProject(p, saved.projectId!, saved.projectHostId)) : undefined
    const effective = stored ?? (saved.projectId === null && projects.length === 1 ? projects[0] : undefined)
    const projectByList: OrcaIntegrationSettings['projectByList'] = {}
    for (const [listId, choice] of Object.entries(saved.projectsByList)) {
      const hit = projects.find((p) => sameProject(p, choice.projectId, choice.projectHostId))
      if (hit) projectByList[listId] = { projectId: hit.id, projectHostId: hit.hostId }
    }
    return {
      projects,
      projectId: effective?.id ?? null,
      projectHostId: effective?.hostId ?? null,
      agent: saved.agent ?? '',
      projectByList,
      truncated: listed.truncated
    }
  }

  private isHidden(project: OrcaProjectRef): boolean {
    return project.hidden === true
  }

  /** Saves the default project/agent after proving the project is still a visible Git project. */
  async saveSettings(input: { projectId: string | null; projectHostId: string | null; agent: string }): Promise<OrcaIntegrationSettings> {
    const settings = await this.settings()
    if (input.projectId !== null) {
      const hit = settings.projects.find((p) => sameProject(p, input.projectId!, input.projectHostId))
      if (!hit) throw new PluginError('invalid_input', 'Choose one of the Git projects Orca lists.')
    }
    const saved = await this.deps.prefs.orcaSettings()
    const isAutoSingle =
      input.projectId !== null &&
      saved.projectId === null &&
      settings.projects.length === 1 &&
      sameProject(settings.projects[0]!, input.projectId, input.projectHostId)
    await this.deps.prefs.setOrcaSettings({
      // A single visible project is a convenience default, not a durable pin: when another project
      // appears later the person chooses deliberately instead of silently staying on the first one.
      projectId: isAutoSingle ? null : input.projectId,
      projectHostId: isAutoSingle || input.projectId === null ? null : input.projectHostId,
      agent: input.agent.trim() === '' ? null : input.agent.trim()
    })
    return this.settings()
  }

  /**
   * Enriches stored links for the requested task ids with workspace.list plus per-workspace agents.
   * No ClickUp call and no polling: this runs only when a panel asks or an Orca event arrives.
   */
  async links(taskIds: readonly string[], includeAgents = false): Promise<Record<string, OrcaWorkspaceLinkState[]>> {
    const unique = [...new Set(taskIds.filter((id) => id !== ''))].slice(0, MAX_LINK_TASKS_PER_REQUEST)
    const all = await this.deps.links.all()
    const wanted = unique.map((id) => [id, all[id] ?? []] as const).filter(([, links]) => links.length > 0)
    if (wanted.length === 0) return {}

    const listing = await this.listWorkspaces()
    const allRows = listing.workspaces
    const rows = new Map(allRows.map((w) => [w.id, w]))
    const directlyLinkedRows = new Set<string>()
    for (const links of Object.values(all)) {
      for (const link of links) {
        if (link.workspaceListId && rows.has(link.workspaceListId)) directlyLinkedRows.add(link.workspaceListId)
        if (rows.has(link.workspaceId)) directlyLinkedRows.add(link.workspaceId)
      }
    }
    const rowFor = (link: OrcaWorkspaceLink) => {
      const direct = (link.workspaceListId ? rows.get(link.workspaceListId) : undefined) ?? rows.get(link.workspaceId)
      if (direct) return direct
      const named = allRows.filter(
        (row) =>
          !directlyLinkedRows.has(row.id) &&
          row.name === link.workspaceName &&
          row.projectId === link.projectId &&
          hostRowMatches(row.hostId, link.projectHostId)
      )
      return named.length === 1 ? named[0] : undefined
    }
    const out: Record<string, OrcaWorkspaceLinkState[]> = {}
    for (const [taskId, links] of wanted) {
      out[taskId] = await Promise.all(links.map((link) => this.enrich(link, rowFor(link), includeAgents, !listing.truncated)))
    }
    return out
  }

  private async enrich(link: OrcaWorkspaceLink, row: OrcaWorkspaceRow | undefined, includeAgents: boolean, existenceKnown: boolean): Promise<OrcaWorkspaceLinkState> {
    const updated = rowUpdate(link, row)
    if (row) {
      const patch: Partial<Pick<OrcaWorkspaceLink, 'workspaceListId' | 'workspaceName' | 'branch' | 'path' | 'hostId' | 'projectId'>> = {}
      for (const key of ['workspaceListId', 'workspaceName', 'branch', 'path', 'hostId', 'projectId'] as const) {
        if (updated[key] !== link[key]) Object.assign(patch, { [key]: updated[key] })
      }
      if (Object.keys(patch).length > 0) await this.deps.links.patch(link.taskId, link.workspaceId, patch)
    }
    let agents: OrcaWorkspaceLinkState['agents'] = []
    if (row && includeAgents) {
      try {
        agents = (await this.deps.host.listAgents(updated.workspaceListId ?? link.workspaceId)) ?? []
      } catch {
        // workspace.list already carries aggregate state. A remote host that cannot list agents yet
        // must not make the whole task detail fail.
        agents = []
      }
    }
    return {
      ...updated,
      exists: row !== undefined ? true : existenceKnown ? false : null,
      workspaceState: row?.status?.state ?? null,
      agents
    }
  }

  private async workspaceRows(): Promise<OrcaWorkspaceRow[] | null> {
    try {
      // Creation snapshots must be fresh calls, never a panel list already in flight: sharing one
      // could make the "before" or "after" snapshot describe the wrong side of workspace.create.
      const listed = await this.deps.host.listWorkspaces()
      // A partial snapshot is not a safe before/after diff or name-fallback source.
      return listed.truncated ? null : listed.workspaces
    } catch {
      return null
    }
  }

  private createdRow(rows: readonly OrcaWorkspaceRow[], workspaceId: string, project: OrcaProjectRef, workspaceName: string): OrcaWorkspaceRow | undefined {
    const direct = rows.find((row) => row.id === workspaceId)
    if (direct) return direct
    const named = rows.filter((row) => rowInProject(row, project) && row.name === workspaceName)
    return named.length === 1 ? named[0] : undefined
  }

  /** Orca names the workspace when an integrated agent launch fails after creating it; snapshot diffing is the fallback. */
  private async recoverCreatedWorkspace(
    project: OrcaProjectRef,
    workspaceName: string,
    beforeIds: ReadonlySet<string> | null,
    message: string
  ): Promise<{ workspaceId: string; row?: OrcaWorkspaceRow } | null> {
    const rows = await this.workspaceRows()
    const markerId = createdWorkspaceIdIn(message)
    if (markerId) {
      const row = rows?.find((r) => r.id === markerId)
      return { workspaceId: markerId, ...(row ? { row } : {}) }
    }
    if (!rows || beforeIds === null) return null
    const fresh = rows.filter((row) => rowInProject(row, project) && !beforeIds.has(row.id))
    const named = fresh.filter((row) => row.name === workspaceName)
    const row = named.length === 1 ? named[0] : fresh.length === 1 ? fresh[0] : undefined
    return row ? { workspaceId: row.id, row } : null
  }

  private readonly starting = new Map<string, { choiceKey: string; promise: Promise<OrcaStartResult> }>()

  /** One creation per task at a time: double presses share it, while a different project conflicts. */
  async start(taskId: string, projectChoice?: OrcaProjectChoice): Promise<OrcaStartResult> {
    if (!taskId) throw new PluginError('invalid_input', 'No task id.')
    const choiceKey = `${projectChoice?.projectId ?? ''}\0${projectChoice?.projectHostId ?? ''}`
    const existing = this.starting.get(taskId)
    if (existing) {
      if (existing.choiceKey === choiceKey) return existing.promise
      throw new PluginError('conflict', 'Orca is already creating a workspace for this task. Wait for it to finish, then start another deliberately.')
    }
    const entry = { choiceKey, promise: null as unknown as Promise<OrcaStartResult> }
    const promise = this.startInner(taskId, projectChoice).finally(() => {
      if (this.starting.get(taskId) === entry) this.starting.delete(taskId)
    })
    entry.promise = promise
    this.starting.set(taskId, entry)
    return promise
  }

  /**
   * Creates the workspace and, when configured, its agent in one host operation. Orca sequences the
   * agent after the project's setup script; if that launch fails after creation, the workspace is
   * recovered and linked anyway instead of being lost.
   */
  private async startInner(taskId: string, projectChoice?: OrcaProjectChoice): Promise<OrcaStartResult> {
    const [settings, task] = await Promise.all([this.settings(), this.deps.tasks.get(taskId, { reuse: true })])
    const explicit = projectChoice
      ? settings.projects.find((p) => sameProject(p, projectChoice.projectId, projectChoice.projectHostId))
      : undefined
    if (projectChoice && !explicit) throw new PluginError('invalid_input', 'Choose one of the Git projects Orca lists.')
    const rememberedChoice = settings.projectByList[task.list.id]
    const remembered = rememberedChoice
      ? settings.projects.find((p) => sameProject(p, rememberedChoice.projectId, rememberedChoice.projectHostId))
      : undefined
    const fallback = settings.projectId
      ? settings.projects.find((p) => sameProject(p, settings.projectId!, settings.projectHostId))
      : undefined
    const project = explicit ?? remembered ?? fallback
    if (!project) {
      throw new PluginError('invalid_input', 'Choose an Orca Git project in Settings → Orca workspace before starting a task.')
    }
    if (explicit) {
      const followsDefault = settings.projectId !== null && sameProject(project, settings.projectId, settings.projectHostId)
      if (followsDefault) await this.deps.prefs.clearOrcaProjectForList(task.list.id)
      else await this.deps.prefs.setOrcaProjectForList(task.list.id, { projectId: project.id, projectHostId: project.hostId })
    }

    const redact = this.deps.redactSecrets ?? ((text: string) => Promise.resolve(text))
    const safeTask = await redactTaskText(task, redact)
    const workspaceName = capWorkspaceName(await redact(workspaceNameFor(safeTask)))
    const agent = settings.agent.trim() === '' ? null : settings.agent.trim()
    const nonce = (this.deps.nonce ?? (() => crypto.randomUUID()))()
    const prompt = agent ? capAgentPrompt(await redact(agentPromptFor(safeTask, nonce))) : null

    const beforeRows = agent ? await this.workspaceRows() : null
    const beforeIds = new Set((beforeRows ?? []).filter((row) => rowInProject(row, project)).map((row) => row.id))
    let created: { workspaceId: string; terminalId?: string | null }
    let createdRow: OrcaWorkspaceRow | undefined
    let agentWarning: string | null = null
    try {
      created = await this.deps.host.createWorkspace({ projectId: project.id, hostId: project.hostId, name: workspaceName, agent, prompt })
    } catch (error) {
      const warning = messageOf(error)
      if (warning.includes('setup script needs a decision')) {
        throw new PluginError(
          'invalid_input',
          "This project's setup script needs a decision in Orca. Review the project's setup approval or create a workspace there once, then start the task again."
        )
      }
      const recovered = agent ? await this.recoverCreatedWorkspace(project, workspaceName, beforeRows === null ? null : beforeIds, warning) : null
      if (!recovered) throw error
      created = { workspaceId: recovered.workspaceId, terminalId: null }
      createdRow = recovered.row
      agentWarning = withoutCreatedWorkspaceId(warning)
    }

    // workspace.create answers the id workspace.list uses on current Orca. Reconcile anyway: the
    // row carries branch/path/status, and the fallback covers older or remote host id forms.
    if (!createdRow) {
      const rows = await this.workspaceRows()
      createdRow = rows ? this.createdRow(rows, created.workspaceId, project, workspaceName) : undefined
    }

    const terminalId = created.terminalId ?? null
    if (agent && terminalId === null && agentWarning === null) agentWarning = 'Orca did not return the agent terminal.'
    const link: OrcaWorkspaceLink = {
      taskId,
      workspaceId: created.workspaceId,
      ...(createdRow && createdRow.id !== created.workspaceId ? { workspaceListId: createdRow.id } : {}),
      projectId: project.id,
      projectHostId: project.hostId,
      projectName: project.name,
      workspaceName,
      branch: createdRow?.branch ?? null,
      path: createdRow?.path ?? null,
      hostId: project.hostId,
      agent,
      terminalId,
      createdAt: this.deps.clock()
    }
    await this.deps.links.add(link)

    // workspace.list can lag creation for a moment. For the direct answer the workspace certainly
    // exists; the next explicit/event-driven links read will reconcile branch/path/status.
    const state: OrcaWorkspaceLinkState = { ...link, exists: true, workspaceState: createdRow?.status?.state ?? null, agents: [] }
    this.deps.post('orca.changed', { taskId })
    return { link: state, agentStarted: agent !== null && terminalId !== null, agentWarning }
  }

  /** Opens only a workspace this plugin linked, never an arbitrary id a panel sends. */
  async open(workspaceId: string): Promise<{ ok: true }> {
    if (!workspaceId) throw new PluginError('invalid_input', 'No workspace id.')
    const link = await this.deps.links.findWorkspace(workspaceId)
    if (!link) throw new PluginError('invalid_input', 'That workspace is not linked to a ClickUp task.')
    const preferred = link.workspaceListId ?? link.workspaceId
    try {
      await this.deps.host.openWorkspace(preferred)
    } catch (error) {
      // workspace.open predates the list-id scheme. Current Orca selectors accept both forms, but
      // on an older/remote host fall back to the id workspace.create itself answered.
      if (preferred === link.workspaceId) throw error
      await this.deps.host.openWorkspace(link.workspaceId)
    }
    return { ok: true as const }
  }

  /** Removes plugin bookkeeping for a linked workspace; the Orca workspace itself is never touched. */
  async unlink(workspaceId: string): Promise<{ ok: true }> {
    if (!workspaceId) throw new PluginError('invalid_input', 'No workspace id.')
    if (!(await this.deps.links.findWorkspace(workspaceId))) {
      throw new PluginError('invalid_input', 'That workspace is not linked to a ClickUp task.')
    }
    const taskIds = await this.deps.links.removeWorkspace(workspaceId)
    for (const taskId of taskIds) this.deps.post('orca.changed', { taskId })
    return { ok: true as const }
  }

  async lifecycle(taskId: string): Promise<WorkspaceLifecycleState> {
    if (!taskId) throw new PluginError('invalid_input', 'No task id.')
    const states = await this.links([taskId], true)
    const link = (states[taskId] ?? []).find((row) => row.exists !== false)
    const host = this.deps.host.supportsLifecycle?.() ?? { resume: false, stop: false }
    return {
      taskId,
      links: states[taskId] ?? [],
      supported: {
        resume: host.resume,
        stop: host.stop,
        open: link !== undefined,
        copyBranch: link?.branch != null,
        copyPath: link?.path != null,
        forget: link !== undefined
      }
    }
  }

  private readonly lifecycleActions = new Map<string, Promise<WorkspaceLifecycleActionResult>>()

  async action(taskId: string, action: WorkspaceLifecycleAction): Promise<WorkspaceLifecycleActionResult> {
    if (!taskId) throw new PluginError('invalid_input', 'No task id.')
    const key = `${taskId}\0${action}`
    const existing = this.lifecycleActions.get(key)
    if (existing) return existing
    const run = this.actionInner(taskId, action).finally(() => {
      if (this.lifecycleActions.get(key) === run) this.lifecycleActions.delete(key)
    })
    this.lifecycleActions.set(key, run)
    return run
  }

  private async actionInner(taskId: string, action: WorkspaceLifecycleAction): Promise<WorkspaceLifecycleActionResult> {
    const state = await this.lifecycle(taskId)
    const link = state.links.find((row) => row.exists !== false)
    if (!link && action !== 'forget') throw new PluginError('not_found', 'No active linked workspace for this task.')
    const id = link?.workspaceListId ?? link?.workspaceId
    if (action === 'open') {
      await this.open(id!)
    } else if (action === 'resume') {
      if (!state.supported.resume) throw new PluginError('invalid_input', 'This Orca host cannot resume agents.')
      if (link?.agents.some((agent) => agent.state === 'working')) return { ok: true, state }
      if (!this.deps.host.resumeAgent) throw new PluginError('invalid_input', 'This Orca host cannot resume agents.')
      await this.deps.host.resumeAgent(id!)
    } else if (action === 'stop') {
      if (!state.supported.stop) throw new PluginError('invalid_input', 'This Orca host cannot stop agents.')
      if (link && link.agents.length > 0 && !link.agents.some((agent) => agent.state === 'working')) return { ok: true, state }
      if (!this.deps.host.stopAgent) throw new PluginError('invalid_input', 'This Orca host cannot stop agents.')
      await this.deps.host.stopAgent(id!)
    } else if (action === 'copyBranch') {
      if (!link?.branch) throw new PluginError('not_found', 'No branch is available for this workspace.')
      if (!this.deps.clipboard || !(await this.deps.clipboard.write(link.branch))) throw new PluginError('orca_failed', 'Could not copy the branch.')
    } else if (action === 'copyPath') {
      if (!link?.path) throw new PluginError('not_found', 'No path is available for this workspace.')
      if (!this.deps.clipboard || !(await this.deps.clipboard.write(link.path))) throw new PluginError('orca_failed', 'Could not copy the path.')
    } else if (action === 'forget') {
      if (link) await this.unlink(link.workspaceId)
    }
    return { ok: true, state: await this.lifecycle(taskId) }
  }

  /** Orca workspace/agent event hook: if it names a linked workspace, ask open panels to refresh. */
  async noteOrcaEvent(workspaceIds: readonly (string | null | undefined)[]): Promise<void> {
    const ids = new Set(workspaceIds.filter((id): id is string => typeof id === 'string' && id !== ''))
    if (ids.size === 0) return
    const all = await this.deps.links.all()
    const touched = new Set<string>()
    for (const [taskId, links] of Object.entries(all)) {
      if (links.some((l) => ids.has(l.workspaceId) || (l.workspaceListId != null && ids.has(l.workspaceListId)))) touched.add(taskId)
    }
    for (const taskId of touched) this.deps.post('orca.changed', { taskId })
  }
}
