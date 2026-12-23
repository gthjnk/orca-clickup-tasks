// The only module (besides worker.ts) that touches the Orca worker API: implements the ports.
import type { OrcaWorkerApi } from 'orca/worker'
import type { KeyValueStore, OrcaHost, PanelPoster, SecretStore } from './ports'

export function keyValueStore(orca: OrcaWorkerApi): KeyValueStore {
  return {
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value),
    delete: (key) => orca.storage.delete(key)
  }
}

export function secretStore(orca: OrcaWorkerApi): SecretStore {
  return {
    get: (key) => orca.secrets.get(key),
    set: (key, value) => orca.secrets.set(key, value),
    delete: (key) => orca.secrets.delete(key),
    protection: async () => (await orca.host.call('secrets.protection', {})).status
  }
}

export function panelPoster(orca: OrcaWorkerApi): PanelPoster {
  return (event, payload) => orca.panels.post(event, payload)
}

/** Orca project/workspace/agent host APIs. Host errors intentionally propagate as orca_failed. */
export function orcaHost(orca: OrcaWorkerApi): OrcaHost {
  return {
    async listProjects() {
      const result = await orca.host.call('project.list', {})
      return {
        projects: result.projects.map((p) => ({ id: p.id, hostId: p.hostId, name: p.name, path: p.path, kind: p.kind, ...(p.hidden === true ? { hidden: true } : {}) })),
        truncated: result.truncated
      }
    },

    async listWorkspaces(options) {
      const result = await orca.host.call('workspace.list', options?.includeStatus === true ? { includeStatus: true } : undefined)
      return {
        workspaces: result.workspaces.map((w) => ({
          id: w.id,
          kind: w.kind,
          name: w.name,
          projectId: w.projectId ?? null,
          path: w.path,
          branch: w.branch,
          hostId: w.hostId,
          status: w.status
            ? {
                state: w.status.state,
                unread: w.status.unread,
                terminalCount: w.status.terminalCount,
                lastActivityAt: w.status.lastActivityAt
              }
            : null
        })),
        truncated: result.truncated,
        statusTruncated: result.statusTruncated === true
      }
    },

    async createWorkspace(input) {
      const result = await orca.host.call('workspace.create', {
        projectId: input.projectId,
        ...(input.hostId !== null ? { hostId: input.hostId } : {}),
        name: input.name,
        ...(input.agent ? { agent: input.agent, ...(input.prompt ? { prompt: input.prompt } : {}) } : {}),
        open: false
      })
      return { workspaceId: result.workspaceId, terminalId: result.terminalId ?? null }
    },

    async openWorkspace(workspaceId) {
      await orca.host.call('workspace.open', { workspaceId })
    },

    async listAgents(workspaceId) {
      // The workspaceId parameter arrived in host API 1.10. On older hosts omitting it would read
      // the focused workspace instead, which is worse than showing no per-agent detail.
      if (orca.api.major === 1 && orca.api.minor < 10) return null
      const result = await orca.host.call('agents.list', { workspaceId })
      return result.agents.map((a) => ({
        terminalId: a.terminalId,
        title: a.title,
        agent: a.agent,
        state: a.state,
        stateStartedAt: a.stateStartedAt
      }))
    },
    supportsLifecycle() {
      // Orca Host API 1.10 exposes per-workspace agent reads, but no stable stop/resume mutation methods.
      return { resume: false, stop: false }
    }
  }
}
