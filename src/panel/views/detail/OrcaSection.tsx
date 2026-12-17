// The task-detail execution surface: create an Orca worktree for the ClickUp task, start the
// configured coding agent there, and follow existing workspaces without any background polling.
import { read } from 'orca'
import { Badge, Box, Button, Callout, IconButton, RelativeTime, Row, Select, Skeleton, Stack, Text } from 'orca'
import type { Tone } from 'orca'
import type { OrcaAgentStatus, OrcaWorkspaceLinkState, TaskDetail } from '../../../shared/model'
import * as api from '../../api'
import * as s from '../../state'

function agentPresentation(agent: OrcaAgentStatus): { label: string; tone: Tone } {
  switch (agent.state) {
    case 'working':
      return { label: 'working', tone: 'accent' }
    case 'waiting':
      return { label: 'waiting for input', tone: 'warning' }
    case 'blocked':
      return { label: 'blocked', tone: 'danger' }
    case 'done':
      return { label: 'done', tone: 'success' }
  }
}

function linkPresentation(link: OrcaWorkspaceLinkState): { label: string; tone: Tone } {
  if (link.exists === null) return { label: 'state unknown', tone: 'neutral' }
  if (!link.exists) return { label: 'removed', tone: 'neutral' }
  const agent = representativeAgent(link)
  if (agent) return agentPresentation(agent)
  if (link.workspaceState === null) return { label: 'state unknown', tone: 'neutral' }
  switch (link.workspaceState) {
    case 'working':
      return { label: 'working', tone: 'accent' }
    case 'permission':
      return { label: 'needs attention', tone: 'warning' }
    case 'done':
      return { label: 'done', tone: 'success' }
    case 'inactive':
      return { label: 'inactive', tone: 'neutral' }
    case 'active':
      return { label: 'active', tone: 'neutral' }
  }
}

function representativeAgent(link: OrcaWorkspaceLinkState): OrcaAgentStatus | undefined {
  const agents = [...link.agents].sort((a, b) => b.stateStartedAt - a.stateStartedAt)
  return agents.find((a) => a.state === 'working') ?? agents.find((a) => a.state === 'blocked') ?? agents.find((a) => a.state === 'waiting') ?? agents[0]
}

function LinkCard({ taskId, link }: { taskId: string; link: OrcaWorkspaceLinkState }) {
  const opening = read(s.orcaOpening)
  const unlinking = read(s.orcaUnlinking)
  const presentation = linkPresentation(link)
  const agent = representativeAgent(link)
  return (
    <Box border radius="md" padding="sm">
      <Row gap="sm" align="center" justify="between" wrap>
        <Box grow minWidth={180}>
          <Stack gap="xs">
          <Row gap="sm" align="center" wrap>
            <Text weight="semibold" truncate>
              {link.workspaceName}
            </Text>
            <Badge tone={presentation.tone}>{presentation.label}</Badge>
          </Row>
          <Text size="xs" muted truncate>
            {`${link.projectName}${link.branch ? ` · ${link.branch}` : ''}`}
          </Text>
          {agent ? (
            <Row gap="xs" align="center">
              <Text size="xs" muted>
                {`${agent.title ?? agent.agent ?? 'Agent'} · ${agentPresentation(agent).label}`}
              </Text>
              <RelativeTime at={agent.stateStartedAt} muted />
            </Row>
          ) : null}
          </Stack>
        </Box>
        <Row gap="xs" align="center">
          {link.exists === false ? (
            <IconButton
              icon="close"
              label="Dismiss removed workspace"
              tooltip="Dismiss"
              size="sm"
              variant="ghost"
              disabled={unlinking !== null}
              onPress={() => void api.unlinkOrcaWorkspace(taskId, link.workspaceId)}
            />
          ) : null}
          {link.exists !== false ? (
            <Button
              size="sm"
              variant="outline"
              icon="open-external"
              disabled={opening !== null}
              onPress={() => void api.openOrcaWorkspace(link.workspaceId)}
            >
              {opening === link.workspaceId ? 'Opening…' : 'Open'}
            </Button>
          ) : null}
        </Row>
      </Row>
    </Box>
  )
}

export function OrcaSection({ task }: { task: TaskDetail }) {
  const entry = read(s.orcaLinks)[task.id]
  const starting = read(s.orcaStarting)
  const settingsState = read(s.orcaSettings)
  const settings = settingsState.data
  const links = entry?.links ?? []
  const projectFor = (choice: { projectId: string; projectHostId: string | null } | undefined) =>
    choice ? settings?.projects.find((p) => p.id === choice.projectId && p.hostId === choice.projectHostId) : undefined
  const overrideKey = read(s.orcaProjectChoices)[task.id]
  const overrideChoice = overrideKey ? s.parseOrcaProjectKey(overrideKey) : null
  const overrideProject = overrideChoice?.projectId ? projectFor({ projectId: overrideChoice.projectId, projectHostId: overrideChoice.projectHostId }) : undefined
  const rememberedProject = projectFor((settings?.projectByList ?? {})[task.list.id])
  const defaultProject = projectFor(settings?.projectId ? { projectId: settings.projectId, projectHostId: settings.projectHostId } : undefined)
  const project = overrideProject ?? rememberedProject ?? defaultProject
  const configured = project != null
  const multipleProjects = (settings?.projects.length ?? 0) > 1
  const selectedKey = project ? s.orcaProjectKey(project.id, project.hostId) : ''
  const agentText = settings?.agent ? `agent ${settings.agent}` : 'no agent'
  const startLabel = settings?.agent ? `Start ${settings.agent} in Orca` : 'Create Orca workspace'
  const againLabel = settings?.agent ? 'Start another in Orca' : 'Create another workspace'

  return (
    <Box border radius="md" padding="md" background="card">
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text weight="semibold">Orca workspaces</Text>
          <IconButton
            icon="refresh"
            label="Refresh Orca workspace state"
            size="sm"
            variant="ghost"
            disabled={entry?.loading === true}
            onPress={() => void api.refreshOrcaLinks(task.id)}
          />
        </Row>
        <Text size="xs" muted>
          Create an isolated worktree with this task's context. Choose a project here or set defaults in Settings.
        </Text>
        {multipleProjects && settings ? (
          <Stack gap="xs">
            <Select
              label="Project for this List"
              value={selectedKey}
              placeholder="Choose a project…"
              options={settings.projects.map((choice) => ({
                value: s.orcaProjectKey(choice.id, choice.hostId),
                label: choice.hostId && choice.hostId !== 'local' ? `${choice.name} · ${choice.hostId}` : choice.name
              }))}
              disabled={starting || settingsState.loading}
              onChange={(value) => api.chooseTaskOrcaProject(task.id, value)}
            />
            <Text size="xs" muted>
              A different project is remembered for this List when you start; choosing the default follows it again.
            </Text>
          </Stack>
        ) : null}
        {configured ? (
          <Button
            variant="solid"
            size="sm"
            icon="rocket"
            disabled={starting || settingsState.loading || settingsState.data === null}
            onPress={() => void api.startOrca(task.id)}
          >
            {starting ? 'Creating workspace…' : links.length > 0 ? againLabel : startLabel}
          </Button>
        ) : null}
        {configured && project && !multipleProjects ? (
          <Text size="xs" muted>
            {`Target: ${project.name} · ${agentText}`}
          </Text>
        ) : null}
        {settings?.truncated ? (
          <Text size="xs" tone="warning">
            Orca returned a truncated project list; some projects may be missing from Settings.
          </Text>
        ) : null}
        {settingsState.error ? (
          <Callout tone="warning" title="Orca settings unavailable">
            <Stack gap="sm">
              <Text>{api.messageFor(settingsState.error)}</Text>
              <Row>
                <Button size="sm" onPress={() => void api.loadOrcaSettings(true)}>
                  Retry
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : settings && !configured ? (
          <Row gap="sm" align="center" wrap>
            <Text size="sm" tone="warning">
              {settings.projects.length === 0
                ? 'No Git projects are visible in Orca. Open a Git project first.'
                : settings.projects.length > 1
                  ? 'Choose a project above, or set a default in Settings.'
                  : 'Choose the Git project in Settings before starting this task.'}
            </Text>
            <Button size="sm" variant="outline" icon="settings" onPress={() => api.openOrcaSettings()}>
              Open settings
            </Button>
          </Row>
        ) : null}
        {links.some((link) => link.exists === null) ? (
          <Text size="xs" tone="warning">
            Orca's workspace list is truncated, so the state of some linked workspaces is unknown.
          </Text>
        ) : null}
        {entry?.loading && links.length === 0 ? <Skeleton lines={2} /> : null}
        {entry?.error ? (
          <Callout tone="warning" title="Could not refresh workspace state">
            <Stack gap="sm">
              <Text>{api.messageFor(entry.error)}</Text>
              <Row>
                <Button size="sm" onPress={() => void api.refreshOrcaLinks(task.id)}>
                  Retry
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : null}
        {links.length === 0 && entry && !entry.loading && !entry.error ? (
          <Text size="sm" muted>
            No linked workspaces yet.
          </Text>
        ) : null}
        {links.slice(0, 3).map((link) => (
          <LinkCard key={link.workspaceId} taskId={task.id} link={link} />
        ))}
        {links.length > 3 ? (
          <Text size="xs" muted>
            {`${links.length - 3} older ${links.length - 3 === 1 ? 'workspace' : 'workspaces'} not shown.`}
          </Text>
        ) : null}
      </Stack>
    </Box>
  )
}
