// Inline top-level task composer for a Browse List. Worker validation remains authoritative; the
// form only makes the common fields fast and keeps the draft visible on a failed create.
import { read } from 'orca'
import { Box, Button, Checkbox, Input, Row, Select, Stack, Text, Textarea } from 'orca'
import { closeCreateTask, openCreateTask, patchCreateTask, submitCreateTask } from '../create'
import * as s from '../state'

const PRIORITY_OPTIONS = [
  { value: 'none', label: 'No priority' },
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' }
]

export function NewTaskButton({ listId, compact }: { listId: string; compact?: boolean }) {
  const form = read(s.createTask)
  return (
    <Button
      icon="add"
      size="sm"
      variant={compact ? 'ghost' : 'outline'}
      disabled={form.saving}
      onPress={() => (form.open && form.listId === listId ? closeCreateTask() : openCreateTask(listId))}
    >
      New task
    </Button>
  )
}

export function CreateTaskForm({ listId }: { listId: string }) {
  const form = read(s.createTask)
  if (!form.open || form.listId !== listId) return null
  return (
    <Box border radius="md" padding="md" background="card">
      <Stack gap="sm">
        <Text weight="semibold">New task in this List</Text>
        <Input
          label="Task name"
          labelHidden
          placeholder="Task name"
          value={form.name}
          maxLength={500}
          disabled={form.saving}
          invalid={form.error !== null && form.name.trim() === ''}
          onChange={(value) => patchCreateTask({ name: value })}
          onSubmit={() => void submitCreateTask()}
        />
        <Textarea
          label="Description (Markdown)"
          labelHidden
          placeholder="Description (Markdown, optional)"
          rows={3}
          maxLength={10_000}
          value={form.description}
          disabled={form.saving}
          onChange={(value) => patchCreateTask({ description: value })}
          onSubmit={() => void submitCreateTask()}
        />
        <Row gap="sm" wrap align="end">
          <Box grow minWidth={140}>
            <Select
              label="Priority"
              labelHidden
              value={form.priority}
              options={PRIORITY_OPTIONS}
              disabled={form.saving}
              onChange={(value) => patchCreateTask({ priority: value as s.CreateTaskState['priority'] })}
            />
          </Box>
          <Box grow minWidth={170}>
            <Input
              label="Due date"
              labelHidden
              placeholder="Due: tomorrow, +3d, YYYY-MM-DD…"
              value={form.due}
              disabled={form.saving}
              onChange={(value) => patchCreateTask({ due: value })}
              onSubmit={() => void submitCreateTask()}
            />
          </Box>
        </Row>
        <Checkbox
          label="Assign to me"
          checked={form.assignToMe}
          disabled={form.saving}
          onChange={(checked) => patchCreateTask({ assignToMe: checked })}
        />
        {form.error ? <Text tone="danger" size="sm">{form.error}</Text> : null}
        <Row gap="sm" justify="end">
          <Button variant="ghost" size="sm" disabled={form.saving} onPress={() => closeCreateTask()}>
            Cancel
          </Button>
          <Button variant="solid" size="sm" disabled={form.saving || form.name.trim() === ''} onPress={() => void submitCreateTask()}>
            {form.saving ? 'Creating…' : 'Create task'}
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}
