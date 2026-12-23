// Optional Orca execution lifecycle controls (F5): Open, Resume, Stop agent,
// Copy branch, Copy path, and Forget link. Never deletes a workspace.
import { Badge, Box, Button, Callout, Collapsible, Row, Skeleton, Stack, Text, read } from 'orca'
import type { TaskDetail } from '../../../shared/model'
import type { WorkspaceLifecycleAction } from '../../v03-protocol'
import * as api from '../../api'
import * as v3 from '../../v03-actions'
import * as vs from '../../v03-state'

const ACTION_LABELS: { action: WorkspaceLifecycleAction; label: string; confirmLabel?: string }[] = [
  { action: 'open', label: 'Open' },
  { action: 'resume', label: 'Resume' },
  { action: 'stop', label: 'Stop agent', confirmLabel: 'Confirm stop' },
  { action: 'copyBranch', label: 'Copy branch' },
  { action: 'copyPath', label: 'Copy path' },
  { action: 'forget', label: 'Forget link', confirmLabel: 'Confirm forget' }
]

export function WorkspaceLifecycle({ task }: { task: TaskDetail }) {
  const wl = read(vs.workspaceLifecycle)
  const forTask = wl?.taskId === task.id ? wl : null
  const data = forTask?.data ?? null

  if (!forTask) return null

  return (
    <Box border radius="md" padding="md" background="muted">
      <Collapsible defaultOpen={data?.linked === true} title="Orca workspace">
        <Stack gap="sm">
          {forTask.loading && !data ? <Skeleton lines={2} /> : null}
          {forTask.error && !data ? (
            <Callout tone="neutral" title="Workspace actions unavailable">
              <Stack gap="xs">
                <Text size="xs">{api.messageFor(forTask.error)}</Text>
                <Row>
                  <Button size="sm" variant="outline" onPress={() => void v3.loadWorkspaceLifecycle(task.id)}>
                    Retry
                  </Button>
                </Row>
              </Stack>
            </Callout>
          ) : null}
          {forTask.notice ? <Callout tone={forTask.notice.tone}>{forTask.notice.text}</Callout> : null}
          {data && !data.linked ? (
            <Text size="xs" muted>
              No Orca workspace is linked to this task yet.
            </Text>
          ) : null}
          {data && data.linked ? (
            <Stack gap="sm">
              <Row gap="xs" wrap align="center" justify="between">
                <Text size="sm" weight="medium">
                  {data.workspaceName ?? data.workspaceId ?? 'Linked workspace'}
                </Text>
                <Badge tone={data.agentStatus === 'running' ? 'success' : 'neutral'}>{data.agentStatus}</Badge>
              </Row>
              {data.branch ? (
                <Text size="xs" muted>
                  {`Branch: ${data.branch}`}
                </Text>
              ) : null}
              <Row gap="xs" wrap>
                {ACTION_LABELS.map(({ action, label, confirmLabel }) => {
                  const cap = data.capabilities[action]
                  const inFlight = forTask.inFlightAction === action
                  const anyInFlight = forTask.inFlightAction !== null
                  const confirming = forTask.confirmAction === action
                  const disabled = !cap.supported || anyInFlight
                  return (
                    <Button
                      key={action}
                      size="sm"
                      variant={confirming ? 'solid' : 'outline'}
                      tone={action === 'stop' || action === 'forget' ? 'danger' : undefined}
                      tooltip={!cap.supported ? cap.reason ?? 'Not supported by this Orca host.' : undefined}
                      disabled={disabled}
                      onPress={() => void v3.runWorkspaceLifecycleAction(task.id, action)}
                    >
                      {inFlight ? 'Working…' : confirming ? confirmLabel ?? label : label}
                    </Button>
                  )
                })}
              </Row>
              {forTask.confirmAction ? (
                <Row gap="xs" wrap align="center">
                  <Text size="xs" muted>
                    {forTask.confirmAction === 'forget'
                      ? 'Forget link removes only plugin bookkeeping; the workspace is never deleted.'
                      : 'Press Confirm stop to stop the running agent.'}
                  </Text>
                  <Button size="sm" variant="ghost" onPress={v3.cancelLifecycleConfirm}>
                    Cancel
                  </Button>
                </Row>
              ) : null}
              {Object.entries(data.capabilities)
                .filter(([, cap]) => !cap.supported && cap.reason)
                .map(([key, cap]) => (
                  <Text key={key} size="xs" muted>
                    {`${key}: ${cap.reason}`}
                  </Text>
                ))}
            </Stack>
          ) : null}
        </Stack>
      </Collapsible>
    </Box>
  )
}
