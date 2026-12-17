// Panel entry: subscribes to worker events once, then routes between screens by atoms.
// Screens live in ./panel/views; actions in ./panel/api; state in ./panel/state.
import { Button, Callout, plugin, read, Row, set, Spinner, Stack, Text, type PanelContext } from 'orca'
import * as api from './panel/api'
import * as s from './panel/state'
import { ConnectView } from './panel/views/ConnectView'
import { TaskDetailView } from './panel/views/TaskDetailView'
import { TaskListView } from './panel/views/TaskListView'
import './protocol'

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('auth.changed', (state) => set(s.auth, state)),
    plugin.on('tasks.changed', () => void api.loadTasks(false)),
    plugin.on('orca.changed', ({ taskId }) => void api.refreshOrcaLinks(taskId))
  )
  void boot()
}

/** Loads auth, then whatever screen the panel was left on. Run again from the Retry button. */
async function boot(): Promise<void> {
  set(s.notice, null)
  await api.loadAuth()
  const state = read(s.auth)
  if (!state?.connected || !state.teamId) return
  void api.loadTasks(false)
  const screen = read(s.screen)
  if (screen.name === 'detail') void api.openTask(screen.taskId, screen.backTo)
  else if (read(s.activeTab) === 'browse') void api.ensureBrowse()
}

export default function Panel() {
  const state = read(s.auth)
  if (!state) {
    // The first auth.state failed (often: the worker was restarting). Without this the spinner never ends.
    const notice = read(s.notice)
    if (notice) {
      return (
        <Callout tone="danger" title="Could not reach the ClickUp Tasks worker">
          <Stack gap="sm">
            <Text>{notice.text}</Text>
            <Row>
              <Button size="sm" onPress={() => void boot()}>
                Retry
              </Button>
            </Row>
          </Stack>
        </Callout>
      )
    }
    return (
      <Stack align="center">
        <Spinner label="Loading ClickUp Tasks" />
      </Stack>
    )
  }
  if (!state.connected || !state.teamId) return <ConnectView />
  const screen = read(s.screen)
  if (screen.name === 'detail') return <TaskDetailView />
  return <TaskListView />
}

