// A task row and the status-grouped lists that My tasks and Browse both draw.
import { Badge, Button, Checkbox, Collapsible, List, ListItem, Row, Stack, Text } from 'orca'
import * as api from '../api'
import type { TaskGroup } from '../state'
import { dueLabel, priorityLabel, priorityTone } from '../../shared/display'
import type { TaskSummary } from '../../shared/model'

export function TaskRow({
  task,
  showLocation = true,
  selectable = false,
  selected = false,
  onToggleSelect
}: {
  task: TaskSummary
  showLocation?: boolean
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (taskId: string) => void
}) {
  const priority = priorityLabel(task.priority)
  const due = dueLabel(task.dueDate, Date.now())
  const item = (
    <ListItem title={task.name} onPress={() => void api.openTask(task.id)}>
      <Row wrap gap="xs" align="center">
        {priority ? <Badge tone={priorityTone(task.priority)}>{priority}</Badge> : null}
        {due ? <Badge tone={due.tone}>{due.label}</Badge> : null}
        {task.customId ? <Badge>{task.customId}</Badge> : null}
        {showLocation ? (
          <Text size="xs" muted>
            {task.location}
          </Text>
        ) : null}
      </Row>
    </ListItem>
  )
  if (!selectable) return item
  return (
    <Row gap="xs" align="center" wrap>
      <Checkbox
        label={`Select ${task.name}`}
        checked={selected}
        onChange={() => onToggleSelect?.(task.id)}
      />
      <Button size="sm" variant="ghost" onPress={() => void api.openTask(task.id)}>
        {task.name}
      </Button>
      {priority ? <Badge tone={priorityTone(task.priority)}>{priority}</Badge> : null}
      {due ? <Badge tone={due.tone}>{due.label}</Badge> : null}
      {task.customId ? <Badge>{task.customId}</Badge> : null}
    </Row>
  )
}

/** ClickUp statuses are often lowercase ("in development"): capitalise the first letter only. */
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function TaskGroups({
  groups,
  showLocation = true,
  selectable = false,
  selectedIds = [],
  onToggleSelect
}: {
  groups: readonly TaskGroup[]
  showLocation?: boolean
  selectable?: boolean
  selectedIds?: readonly string[]
  onToggleSelect?: (taskId: string) => void
}) {
  return (
    <Stack gap="sm">
      {groups.map((g) => (
        <Collapsible key={g.status} defaultOpen title={`${sentenceCase(g.status)} · ${g.tasks.length}`}>
          {selectable ? (
            <Stack gap="xs">
              {g.tasks.map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  showLocation={showLocation}
                  selectable={selectable}
                  selected={selectedIds.includes(t.id)}
                  onToggleSelect={onToggleSelect}
                />
              ))}
            </Stack>
          ) : (
            <List label={g.status}>
              {g.tasks.map((t) => (
                <TaskRow key={t.id} task={t} showLocation={showLocation} />
              ))}
            </List>
          )}
        </Collapsible>
      ))}
    </Stack>
  )
}
