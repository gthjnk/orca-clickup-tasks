// Task detail composer: header, properties, description, checklists, subtasks, attachments,
// comments.
import { Button, Callout, IconButton, Link, Row, Skeleton, Stack, Text, read } from 'orca'
import * as api from '../api'
import * as s from '../state'
import { Comments } from './detail/Comments'
import { Description } from './detail/Description'
import { Header } from './detail/Header'
import { Properties } from './detail/Properties'
import { Checklists } from './detail/Checklists'
import { CustomFields } from './detail/CustomFields'
import { Subtasks } from './detail/Subtasks'
import { Attachments } from './detail/Attachments'
import { TimeEntries } from './detail/TimeEntries'
import { WorkspaceLifecycle } from './detail/WorkspaceLifecycle'
import { OrcaSection } from './detail/OrcaSection'
import type { TaskDetail } from '../../shared/model'

function Body({ task, detail }: { task: TaskDetail; detail: s.DetailState }) {
  return (
    <Stack gap="md">
      <WorkspaceLifecycle task={task} />
      <Properties task={task} detail={detail} />
      <CustomFields task={task} />
      <TimeEntries task={task} />
      <OrcaSection task={task} />
      <Description task={task} />
      <Checklists task={task} />
      <Subtasks task={task} />
      <Attachments task={task} />
      <Comments task={task} />
    </Stack>
  )
}

export function TaskDetailView() {
  const detail = read(s.detail)
  const notice = read(s.notice)
  const task = detail?.task ?? null
  const screen = read(s.screen)
  const selection = read(s.browseSelection)
  const backTo = screen.name === 'detail' ? screen.backTo : null
  const label = backTo
    ? '← Parent task'
    : read(s.activeTab) === 'browse' && selection.list
      ? `← ${selection.list.name}`
      : '← My Tasks'
  return (
    <Stack gap="md">
      <Row justify="between" align="center" wrap gap="xs">
        <Button variant="ghost" size="sm" onPress={api.back}>
          {label}
        </Button>
        <Row gap="sm" align="center" wrap>
          {task ? <Link onPress={() => void api.openInClickUp(task.url)}>Open in ClickUp</Link> : null}
          {task ? (
            <IconButton
              icon="copy"
              label="Copy task link"
              tooltip="Copy task link"
              variant="ghost"
              size="sm"
              disabled={read(s.busy) !== null}
              onPress={() => void api.copyTaskUrl(task.url)}
            />
          ) : null}
          {detail ? (
            <IconButton
              icon="refresh"
              label="Reload task"
              tooltip="Reload from ClickUp"
              variant="ghost"
              size="sm"
              disabled={read(s.detailRefreshing) || (!task && !detail.error)}
              onPress={() => void api.reloadTask()}
            />
          ) : null}
        </Row>
      </Row>
      {notice ? <Callout tone={notice.tone}>{notice.text}</Callout> : null}
      {detail?.error ? (
        <Callout tone="danger" title="Could not load task">
          <Stack gap="xs">
            <Text>{api.messageFor(detail.error)}</Text>
            <Row>
              <Button size="sm" variant="outline" onPress={() => void api.reloadTask()}>
                Retry
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : task ? (
        <>
          <Header task={task} />
          <Body task={task} detail={detail!} />
        </>
      ) : (
        <Skeleton lines={6} />
      )}
    </Stack>
  )
}
