// Composition root: builds the object graph over the Orca worker API and wires the panel requests.
// Everything below this file depends on ports, so it is the one place to swap an implementation.
import type { OrcaWorkerApi } from 'orca/worker'
import { clickUpTrackerFactory } from './clickup/clickup-tracker'
import { systemClipboard } from './worker/clipboard'
import { registerHandlers } from './worker/handlers'
import { keyValueStore, orcaHost, panelPoster, secretStore } from './worker/orca-adapters'
import { AuthService } from './worker/services/auth-service'
import { EditService } from './worker/services/edit-service'
import { OrcaService } from './worker/services/orca-service'
import { TimeService } from './worker/services/time-service'
import { TaskService } from './worker/services/task-service'
import { CacheStore } from './worker/stores/cache-store'
import { LinkStore } from './worker/stores/link-store'
import { PrefsStore } from './worker/stores/prefs-store'
import { DiagnosticsService } from './worker/services/diagnostics-service'
import './protocol'

export default function activate(orca: OrcaWorkerApi): void {
  const kv = keyValueStore(orca)
  const post = panelPoster(orca)
  const clock = () => Date.now()

  const prefs = new PrefsStore(kv)
  const cache = new CacheStore(kv)
  const links = new LinkStore(kv)
  const clipboard = systemClipboard()
  const diagnostics = new DiagnosticsService(
    cache,
    clock,
    {
      apiMajor: orca.api.major,
      apiMinor: orca.api.minor,
      featureFlags: {
        workspaceRead: true,
        workspaceWrite: true,
        workspaceCreate: true,
        agentRead: orca.api.major > 1 || (orca.api.major === 1 && orca.api.minor >= 10),
        agentLaunch: true
      }
    },
    '0.3.0',
    clipboard
  )

  const auth = new AuthService({
    secrets: secretStore(orca),
    kv,
    prefs,
    cache,
    trackerFor: clickUpTrackerFactory((url, init) => fetch(url, init)),
    post
  })
  const tasks = new TaskService({ auth, cache, post, clock })
  const edit = new EditService({ auth, tasks, cache, post, clock })
  const time = new TimeService({ auth })
  const orcaService = new OrcaService({
    host: orcaHost(orca),
    prefs,
    links,
    tasks,
    clipboard,
    post,
    clock,
    redactSecrets: (text) => auth.redactToken(text),
    nonce: () => crypto.randomUUID()
  })

  const note = (ids: (string | null | undefined)[]) =>
    void orcaService.noteOrcaEvent(ids).catch((e: unknown) => orca.log(`orca event refresh failed: ${String(e)}`))
  orca.events.on('workspace.removed', (event) => note([event.workspaceId, event.workspaceListId]))
  orca.events.on('agent.status.changed', (event) => note([event.workspaceId, event.workspaceListId]))

  registerHandlers(orca, {
    auth,
    tasks,
    edit,
    time,
    orca: orcaService,
    clipboard,
    clock,
    post,
    log: (m) => orca.log(m),
    diagnostics
  })
}
