// A task row and the status-grouped lists that My tasks and Browse both draw.
import { Badge, Collapsible, List, ListItem, Row, Stack, Text, read } from 'orca'
import * as api from '../api'
import * as s from '../state'
import type { TaskGroup } from '../state'
import { dueLabel, priorityLabel, priorityTone } from '../../shared/display'
import type { TaskSummary } from '../../shared/model'

export function TaskRow({ task, showLocation = true }: { task: TaskSummary; showLocation?: boolean }) {
  const priority = priorityLabel(task.priority)
  const due = dueLabel(task.dueDate, Date.now())
  const links = read(s.orcaLinks)[task.id]?.links ?? []
  const linked = links.some((link) => link.exists !== false)
  const agentBusy = links.some((link) => link.exists === true && link.workspaceState === 'working')
  return (
    <ListItem title={task.name} onPress={() => void api.openTask(task.id)}>
      <Row wrap gap="xs" align="center">
        {priority ? <Badge tone={priorityTone(task.priority)}>{priority}</Badge> : null}
        {due ? <Badge tone={due.tone}>{due.label}</Badge> : null}
        {linked ? <Badge tone={agentBusy ? 'accent' : 'neutral'}>Orca</Badge> : null}
        {showLocation ? (
          <Text size="xs" muted>
            {task.location}
          </Text>
        ) : null}
      </Row>
    </ListItem>
  )
}

/** ClickUp statuses are often lowercase ("in development"): capitalise the first letter only. */
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function TaskGroups({ groups, showLocation = true }: { groups: readonly TaskGroup[]; showLocation?: boolean }) {
  return (
    <Stack gap="sm">
      {groups.map((g) => (
        <Collapsible key={g.status} defaultOpen title={`${sentenceCase(g.status)} · ${g.tasks.length}`}>
          <List label={g.status}>
            {g.tasks.map((t) => (
              <TaskRow key={t.id} task={t} showLocation={showLocation} />
            ))}
          </List>
        </Collapsible>
      ))}
    </Stack>
  )
}
