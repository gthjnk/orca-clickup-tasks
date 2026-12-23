// Narrow interfaces over the Orca worker API, so services and stores are unit-testable with plain
// fakes and never touch `orca` directly. src/worker/orca-adapters.ts implements them over OrcaWorkerApi.
import type { JsonValue } from 'orca'
import type { OrcaAgentStatus, OrcaProjectRef, OrcaWorkspaceRow } from '../shared/model'

/** The plugin's private JSON store (orca.storage). */
export interface KeyValueStore {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
  delete(key: string): Promise<void>
}

/** The plugin's encrypted secrets (orca.secrets). */
export interface SecretStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  /** 'unavailable': the OS has no keyring and `set` would fail. */
  protection(): Promise<'os-keyring' | 'unavailable'>
}

/** Pushes an event to every open panel (orca.panels.post). Typed by src/protocol.ts. */
export type PanelPoster = <E extends keyof import('orca').PluginPanelEvents>(
  event: E,
  payload: import('orca').PluginPanelEvents[E]
) => void

/** Injected clock, so time-based logic is testable. */
export type Clock = () => number

/** The OS clipboard. `write` answers false when no clipboard command worked. */
export interface Clipboard {
  write(text: string): Promise<boolean>
}

/** Orca's own project/workspace/agent APIs, narrowed to what this plugin uses. */
export interface OrcaHost {
  /** Git and folder projects visible in Orca, across reachable hosts. */
  listProjects(): Promise<{ projects: OrcaProjectRef[]; truncated: boolean }>
  /** Workspaces with their aggregate agent status when the host provides it. */
  listWorkspaces(options?: { includeStatus?: boolean }): Promise<{ workspaces: OrcaWorkspaceRow[]; truncated: boolean; statusTruncated: boolean }>
  /** Creates a Git worktree workspace, optionally with its agent sequenced after project setup. */
  createWorkspace(input: {
    projectId: string
    hostId: string | null
    name: string
    agent?: string | null
    prompt?: string | null
  }): Promise<{ workspaceId: string; terminalId?: string | null }>
  /** Shows a workspace in Orca. */
  openWorkspace(workspaceId: string): Promise<void>
  /** Agents of one workspace, or null when this Orca is too old to scope agents.list by workspace. */
  listAgents(workspaceId: string): Promise<OrcaAgentStatus[] | null>
  resumeAgent?(workspaceId: string): Promise<void>
  stopAgent?(workspaceId: string): Promise<void>
  supportsLifecycle?(): { resume: boolean; stop: boolean }
}
