// Time-entry history and manual entry composer (F4): paginated, no polling, explicit
// validation, per-entry edit/delete permissions, and entry-scoped error messages.
import { Badge, Box, Button, Callout, Collapsible, Input, Row, Separator, Skeleton, Stack, Text, read } from 'orca'
import { formatDuration } from '../../../shared/display'
import type { TaskDetail } from '../../../shared/model'
import * as api from '../../api'
import * as v3 from '../../v03-actions'
import * as vs from '../../v03-state'

function formatEntryDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 16).replace('T', ' ')
}

export function TimeEntries({ task }: { task: TaskDetail }) {
  const state = read(vs.timeEntriesState)
  const forTask = state?.taskId === task.id ? state : null
  const count = forTask?.entries.length ?? 0

  return (
    <Box border radius="md" padding="md" background="muted">
      <Collapsible defaultOpen={false} title={`Time entries · ${count}`}>
        <Stack gap="sm">
          <Row justify="between" align="center" wrap gap="xs">
            <Button size="sm" variant="outline" icon="add" onPress={v3.openNewTimeEntry}>
              Add entry
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={forTask?.loading === true}
              onPress={() => void v3.loadTimeEntries(task.id, true)}
            >
              {forTask?.loading ? 'Loading…' : 'Refresh'}
            </Button>
          </Row>

          {forTask ? (
            <Row gap="xs" wrap align="center">
              <Box grow>
                <Input
                  label="From date"
                  labelHidden
                  placeholder="From (e.g. 2026-08-01)"
                  value={forTask.from}
                  onChange={(val) => v3.patchTimeRange({ from: val })}
                />
              </Box>
              <Box grow>
                <Input
                  label="To date"
                  labelHidden
                  placeholder="To (e.g. today)"
                  value={forTask.to}
                  onChange={(val) => v3.patchTimeRange({ to: val })}
                />
              </Box>
              <Button size="sm" variant="ghost" onPress={() => void v3.loadTimeEntries(task.id, true)}>
                Apply
              </Button>
            </Row>
          ) : null}

          {forTask?.draftError && !forTask.composerOpen ? (
            <Text size="xs" tone="danger">
              {forTask.draftError}
            </Text>
          ) : null}

          {forTask?.mutationError ? (
            <Callout
              tone={forTask.mutationError.code === 'forbidden' ? 'warning' : 'danger'}
              title={
                forTask.mutationError.code === 'forbidden'
                  ? 'Plan restriction'
                  : forTask.mutationError.code === 'auth_invalid'
                    ? 'Authentication required'
                    : 'Time entry error'
              }
            >
              <Text size="xs">{forTask.mutationError.message}</Text>
            </Callout>
          ) : null}

          {forTask?.composerOpen ? (
            <Box border radius="md" padding="sm" gap="xs">
              <Text size="xs" weight="semibold">
                {forTask.editingEntryId ? `Edit entry ${forTask.editingEntryId}` : 'New manual entry'}
              </Text>
              <Input
                label="Entry start"
                labelHidden
                placeholder="Start (e.g. today or 2026-08-01 09:00)"
                value={forTask.draftStart}
                onChange={(val) => v3.patchTimeEntryDraft({ draftStart: val })}
              />
              <Input
                label="Entry duration"
                labelHidden
                placeholder="Duration (e.g. 45m or 1h 30m)"
                value={forTask.draftDuration}
                onChange={(val) => v3.patchTimeEntryDraft({ draftDuration: val })}
              />
              <Input
                label="Entry description"
                labelHidden
                placeholder="Description (optional)"
                value={forTask.draftDescription}
                onChange={(val) => v3.patchTimeEntryDraft({ draftDescription: val })}
              />
              {forTask.draftError ? (
                <Text size="xs" tone="danger">
                  {forTask.draftError}
                </Text>
              ) : null}
              <Row gap="xs" wrap>
                <Button size="sm" icon="check" onPress={() => void v3.saveTimeEntry(task.id)}>
                  {forTask.editingEntryId ? 'Save entry' : 'Add manual entry'}
                </Button>
                <Button size="sm" variant="ghost" onPress={v3.closeTimeEntryComposer}>
                  Cancel
                </Button>
              </Row>
            </Box>
          ) : null}

          {forTask?.loading && forTask.entries.length === 0 ? <Skeleton lines={2} /> : null}

          {forTask?.error && forTask.entries.length === 0 ? (
            <Callout tone={forTask.error.code === 'forbidden' ? 'warning' : 'danger'} title="Could not load time entries">
              <Stack gap="xs">
                <Text size="xs">
                  {forTask.error.code === 'forbidden'
                    ? 'Your ClickUp plan restricts time-entry history.'
                    : api.messageFor(forTask.error)}
                </Text>
                <Row>
                  <Button size="sm" variant="outline" onPress={() => void v3.loadTimeEntries(task.id, true)}>
                    Retry
                  </Button>
                </Row>
              </Stack>
            </Callout>
          ) : null}

          {forTask && !forTask.loading && !forTask.error && forTask.entries.length === 0 ? (
            <Text size="xs" muted>
              No time entries in this range.
            </Text>
          ) : null}

          {forTask && forTask.entries.length > 0 ? (
            <Stack gap="xs">
              {forTask.entries.map((entry) => {
                const busy = forTask.savingEntryIds.includes(entry.id)
                const confirming = forTask.confirmDeleteId === entry.id
                return (
                  <Box key={entry.id} gap="xs">
                    <Row justify="between" align="center" wrap gap="xs">
                      <Stack gap="none">
                        <Row gap="xs" align="center" wrap>
                          <Badge>{formatDuration(entry.durationMs) ?? '0m'}</Badge>
                          <Text size="xs" muted>
                            {formatEntryDate(entry.start)}
                          </Text>
                        </Row>
                        <Text size="xs">{entry.description || 'No description'}</Text>
                      </Stack>
                      <Row gap="xs" wrap>
                        {entry.editable ? (
                          <Button size="sm" variant="ghost" disabled={busy} onPress={() => v3.startEditTimeEntry(entry)}>
                            Edit
                          </Button>
                        ) : null}
                        {entry.deletable ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            tone={confirming ? 'danger' : undefined}
                            disabled={busy}
                            onPress={() => void v3.pressDeleteTimeEntry(task.id, entry.id)}
                          >
                            {confirming ? 'Sure?' : 'Delete'}
                          </Button>
                        ) : null}
                      </Row>
                    </Row>
                    <Separator />
                  </Box>
                )
              })}
              {!forTask.lastPage ? (
                <Row>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={forTask.loading}
                    onPress={() => void v3.loadTimeEntries(task.id, false)}
                  >
                    {forTask.loading ? 'Loading…' : 'Load more entries'}
                  </Button>
                </Row>
              ) : null}
            </Stack>
          ) : null}
        </Stack>
      </Collapsible>
    </Box>
  )
}
