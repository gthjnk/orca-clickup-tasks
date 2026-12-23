// v0.3 My Tasks controls: F1 partial-results & Load more, F2 remote search results,
// F7 saved views and bulk-action confirmation + per-item failure presentation.
import { Badge, Box, Button, Callout, Input, List, Row, Select, Separator, Stack, Text, read } from 'orca'
import * as api from '../api'
import * as s from '../state'
import type { TaskSummary } from '../../shared/model'
import { normalizeSavedViews, type BulkPatchAction, type TaskGroupBy } from '../v03-protocol'
import * as v3 from '../v03-actions'
import * as vs from '../v03-state'
import { TaskRow } from './TaskRow'

const GROUP_OPTIONS: { value: TaskGroupBy; label: string }[] = [
  { value: 'status', label: 'Group: Status' },
  { value: 'priority', label: 'Group: Priority' },
  { value: 'list', label: 'Group: List' },
  { value: 'none', label: 'Group: None' }
]

const BULK_ACTION_OPTIONS: { value: BulkPatchAction['kind']; label: string }[] = [
  { value: 'status', label: 'Status' },
  { value: 'priority', label: 'Priority' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'watcher', label: 'Watcher' },
  { value: 'tag', label: 'Tag' },
  { value: 'dueDate', label: 'Due date' }
]

const BULK_PRIORITY_OPTIONS = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' },
  { value: 'none', label: 'No priority' }
]

const MODE_OPTIONS = [
  { value: 'add', label: 'Add' },
  { value: 'remove', label: 'Remove' }
]

/** F1: Explicit partial-results banner and Load more action. */
export function PartialResultsBanner() {
  const page = read(vs.tasksPagination)
  const blocked = Date.now() < read(s.refreshBlockedUntil)
  if (!page.truncated && !page.loadMoreError) return null
  return (
    <Stack gap="xs">
      {page.truncated ? (
        <Callout tone="warning" title={page.ceilingReached ? 'Partial list (safety limit reached)' : 'Partial results'}>
          <Stack gap="xs">
            <Text size="xs">
              {page.ceilingReached
                ? page.ceilingMessage ?? `Showing ${page.loadedTaskCount} tasks across ${page.loadedPages} pages. Refresh after narrowing in ClickUp to see more.`
                : `Showing ${page.loadedTaskCount} tasks across ${page.loadedPages} ${page.loadedPages === 1 ? 'page' : 'pages'}. More tasks are available in ClickUp.`}
            </Text>
            {!page.ceilingReached ? (
              <Row gap="xs" wrap align="center">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page.loadingMore || blocked}
                  onPress={() => void v3.loadMoreMyTasks()}
                >
                  {page.loadingMore ? 'Loading more…' : 'Load more'}
                </Button>
                {blocked ? (
                  <Text size="xs" muted>
                    Rate limited — retry shortly.
                  </Text>
                ) : null}
              </Row>
            ) : null}
          </Stack>
        </Callout>
      ) : null}
      {page.loadMoreError ? (
        <Callout tone="danger" title="Could not load next page">
          <Stack gap="xs">
            <Text size="xs">{api.messageFor(page.loadMoreError)}</Text>
            <Row>
              <Button size="sm" variant="outline" disabled={page.loadingMore || blocked} onPress={() => void v3.loadMoreMyTasks()}>
                Retry load more
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

/** F2: Remote ClickUp search distinct from local list filtering. */
export function RemoteSearchPanel() {
  const rs = read(vs.remoteSearch)
  const trimmed = rs.query.trim()
  return (
    <Box border radius="md" padding="sm" background="muted" gap="xs">
      <Row gap="xs" wrap align="center">
        <Box grow>
          <Input
            label="Search ClickUp remotely"
            labelHidden
            type="search"
            placeholder="Search ClickUp (name, custom ID, or ID)"
            value={rs.query}
            onChange={v3.setRemoteSearchQuery}
            onSubmit={(val) => void v3.runRemoteSearch(val)}
          />
        </Box>
        <Button
          size="sm"
          variant="outline"
          disabled={rs.loading || trimmed.length < 2}
          onPress={() => void v3.runRemoteSearch()}
        >
          {rs.loading ? 'Searching…' : 'Search ClickUp'}
        </Button>
        {rs.appliedQuery || rs.query ? (
          <Button size="sm" variant="ghost" onPress={v3.clearRemoteSearch}>
            Clear
          </Button>
        ) : null}
      </Row>
      {trimmed.length === 1 ? (
        <Text size="xs" muted>
          Type at least 2 characters to search ClickUp beyond cached tasks.
        </Text>
      ) : null}
      {rs.error ? (
        <Callout tone="warning" title="Remote search failed">
          <Stack gap="xs">
            <Text size="xs">{api.messageFor(rs.error)} Local tasks below are unchanged.</Text>
            <Row>
              <Button size="sm" variant="outline" disabled={rs.loading} onPress={() => void v3.runRemoteSearch()}>
                Retry search
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {rs.appliedQuery && !rs.loading ? (
        <Stack gap="xs">
          <Row justify="between" align="center" wrap gap="xs">
            <Text size="xs" weight="medium">
              {`Remote results for “${rs.appliedQuery}” (${rs.tasks.length}${rs.truncated ? '+' : ''})`}
            </Text>
            <Badge tone="neutral">Remote</Badge>
          </Row>
          {rs.tasks.length === 0 ? (
            <Text size="xs" muted>
              No matching tasks found in this Workspace.
            </Text>
          ) : (
            <List label="Remote search results">
              {rs.tasks.map((t) => (
                <TaskRow key={`remote:${t.id}`} task={t} />
              ))}
            </List>
          )}
        </Stack>
      ) : null}
    </Box>
  )
}

/** F7: Saved views + grouping bar. */
export function SavedViewsBar() {
  const open = read(vs.savedViewsOpen)
  const draft = read(vs.savedViewNameDraft)
  const groupBy = read(vs.taskGroupBy)
  const views = normalizeSavedViews(read(vs.savedViews))
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap align="center" justify="between">
        <Row gap="xs" wrap align="center">
          <Button size="sm" variant={open ? 'solid' : 'outline'} onPress={v3.toggleSavedViewsOpen}>
            {views.length > 0 ? `Views · ${views.length}` : 'Views'}
          </Button>
          <Button size="sm" variant={read(vs.bulkState).active ? 'solid' : 'outline'} onPress={v3.toggleBulkMode}>
            {read(vs.bulkState).active ? 'Done selecting' : 'Bulk select'}
          </Button>
        </Row>
        <Select
          label="Group tasks by"
          labelHidden
          value={groupBy}
          options={GROUP_OPTIONS}
          onChange={(val) => v3.setGroupBy(val as TaskGroupBy)}
        />
      </Row>
      {open ? (
        <Box border radius="md" padding="sm" background="muted" gap="sm">
          <Row gap="xs" wrap align="center">
            <Box grow>
              <Input
                label="Saved view name"
                labelHidden
                placeholder="Save current view as…"
                value={draft}
                maxLength={80}
                onChange={v3.setSavedViewNameDraft}
                onSubmit={() => v3.saveCurrentView()}
              />
            </Box>
            <Button size="sm" disabled={!draft.trim()} onPress={v3.saveCurrentView}>
              Save view
            </Button>
          </Row>
          {views.length === 0 ? (
            <Text size="xs" muted>
              No saved views yet. Save your active filters, sort, grouping, and List.
            </Text>
          ) : (
            <Stack gap="xs">
              {views.map((view) => (
                <Row key={view.id} justify="between" align="center" wrap gap="xs">
                  <Button size="sm" variant="ghost" onPress={() => v3.applySavedView(view.id)}>
                    {view.name}
                  </Button>
                  <Row gap="xs" align="center">
                    <Text size="xs" muted>
                      {`${view.groupBy} · ${view.filter.sort}`}
                    </Text>
                    <Button
                      size="sm"
                      variant="ghost"
                      tone="danger"
                      onPress={() => v3.deleteSavedView(view.id)}
                    >
                      {`Delete ${view.name}`}
                    </Button>
                  </Row>
                </Row>
              ))}
            </Stack>
          )}
        </Box>
      ) : null}
    </Stack>
  )
}

/** F7: Bulk action toolbar, explicit confirmation step, and per-item failure presentation. */
export function BulkActionBar({ visibleTasks }: { visibleTasks: readonly TaskSummary[] }) {
  const b = read(vs.bulkState)
  if (!b.active) return null
  const failed = b.results?.filter((r) => !r.ok) ?? []
  const succeeded = b.results?.filter((r) => r.ok) ?? []
  const taskName = (id: string) => visibleTasks.find((t) => t.id === id)?.name ?? id

  return (
    <Box border radius="md" padding="sm" background="muted" gap="sm">
      <Row justify="between" align="center" wrap gap="xs">
        <Text size="xs" weight="semibold">
          {`${b.selectedIds.length} selected`}
        </Text>
        <Row gap="xs" wrap>
          <Button size="sm" variant="ghost" onPress={() => v3.selectAllVisibleTasks(visibleTasks)}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" disabled={b.selectedIds.length === 0} onPress={v3.clearBulkSelection}>
            Clear
          </Button>
        </Row>
      </Row>
      <Row gap="xs" wrap align="center">
        <Select
          label="Bulk action"
          labelHidden
          value={b.actionKind}
          options={BULK_ACTION_OPTIONS}
          onChange={(val) => v3.patchBulkState({ actionKind: val as BulkPatchAction['kind'] })}
        />
        {b.actionKind === 'status' ? (
          <Box grow>
            <Input
              label="Bulk status value"
              labelHidden
              placeholder="Status name"
              value={b.statusValue}
              onChange={(val) => v3.patchBulkState({ statusValue: val })}
            />
          </Box>
        ) : null}
        {b.actionKind === 'priority' ? (
          <Select
            label="Bulk priority value"
            labelHidden
            value={b.priorityValue}
            options={BULK_PRIORITY_OPTIONS}
            onChange={(val) => v3.patchBulkState({ priorityValue: val })}
          />
        ) : null}
        {b.actionKind === 'assignee' || b.actionKind === 'watcher' ? (
          <Row gap="xs" wrap align="center">
            <Select
              label="Bulk member mode"
              labelHidden
              value={b.memberMode}
              options={MODE_OPTIONS}
              onChange={(val) => v3.patchBulkState({ memberMode: val as 'add' | 'remove' })}
            />
            <Input
              label="Bulk user ID"
              labelHidden
              placeholder="User ID"
              value={b.userIdValue}
              onChange={(val) => v3.patchBulkState({ userIdValue: val })}
            />
          </Row>
        ) : null}
        {b.actionKind === 'tag' ? (
          <Row gap="xs" wrap align="center">
            <Select
              label="Bulk tag mode"
              labelHidden
              value={b.tagMode}
              options={MODE_OPTIONS}
              onChange={(val) => v3.patchBulkState({ tagMode: val as 'add' | 'remove' })}
            />
            <Input
              label="Bulk tag name"
              labelHidden
              placeholder="Tag name"
              value={b.tagValue}
              onChange={(val) => v3.patchBulkState({ tagValue: val })}
            />
          </Row>
        ) : null}
        {b.actionKind === 'dueDate' ? (
          <Box grow>
            <Input
              label="Bulk due date"
              labelHidden
              placeholder="2026-08-01, tomorrow, or empty to clear"
              value={b.dueValue}
              onChange={(val) => v3.patchBulkState({ dueValue: val })}
            />
          </Box>
        ) : null}
      </Row>
      {b.error ? (
        <Text size="xs" tone="danger">
          {b.error}
        </Text>
      ) : null}
      {b.confirming ? (
        <Callout tone="warning" title={`Confirm bulk ${b.actionKind} update`}>
          <Stack gap="xs">
            <Text size="xs">
              {`This will apply “${b.actionKind}” to ${b.selectedIds.length} ${b.selectedIds.length === 1 ? 'task' : 'tasks'} in ClickUp.`}
            </Text>
            <Row gap="xs" wrap>
              <Button size="sm" tone="accent" disabled={b.running} onPress={() => void v3.executeBulkAction()}>
                {b.running ? 'Applying…' : 'Confirm bulk action'}
              </Button>
              <Button size="sm" variant="ghost" disabled={b.running} onPress={v3.cancelBulkConfirm}>
                Cancel
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : (
        <Row gap="xs" wrap>
          <Button size="sm" disabled={b.running || b.selectedIds.length === 0} onPress={v3.requestBulkConfirm}>
            {b.running ? 'Applying…' : 'Apply to selected'}
          </Button>
        </Row>
      )}
      {b.results ? (
        <>
          <Separator />
          <Stack gap="xs">
            <Text size="xs" weight="medium">
              {`${succeeded.length} succeeded · ${failed.length} failed`}
            </Text>
            {failed.length > 0 ? (
              <Stack gap="xs">
                {failed.map((item) => (
                  <Row key={item.taskId} justify="between" align="center" wrap gap="xs">
                    <Text size="xs" tone="danger">
                      {`${taskName(item.taskId)}: ${item.error?.message ?? 'Failed'}`}
                    </Text>
                  </Row>
                ))}
                <Row>
                  <Button size="sm" variant="outline" disabled={b.running} onPress={() => void v3.retryFailedBulkItems()}>
                    {`Retry ${failed.length} failed`}
                  </Button>
                </Row>
              </Stack>
            ) : null}
          </Stack>
        </>
      ) : null}
    </Box>
  )
}
