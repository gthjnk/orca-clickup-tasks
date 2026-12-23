// Settings tab: account, cached data, about.
import { Box, Button, Callout, IconButton, Input, KeyValue, Link, Row, Select, Separator, Skeleton, Stack, Text, read } from 'orca'
import * as api from '../api'
import * as st from '../settings'
import * as s from '../state'

const TOKEN_HELP = 'https://developer.clickup.com/docs/authentication#personal-token'

function Section(props: { title: string; children: unknown }) {
  return (
    <Stack gap="sm">
      <Text weight="semibold">{props.title}</Text>
      {props.children as never}
    </Stack>
  )
}

function Account() {
  const auth = read(s.auth)
  const busy = read(s.busy)
  const teams = auth?.teams ?? []
  return (
    <Section title="Account">
      <KeyValue items={[{ label: 'Signed in as', value: auth?.user?.name ?? 'Unknown' }]} />
      <Select
        label="Workspace"
        value={auth?.teamId ?? ''}
        options={teams.map((t) => ({ value: t.id, label: t.name }))}
        disabled={busy !== null || teams.length <= 1}
        onChange={(id) => void api.selectTeam(id)}
      />
      <Row>
        <Button variant="outline" tone="danger" size="sm" disabled={busy !== null} onPress={() => void api.disconnect()}>
          Disconnect
        </Button>
      </Row>
    </Section>
  )
}

function OrcaWorkspaceSettings() {
  const state = read(s.orcaSettings)
  const draft = read(s.orcaAgentDraft)
  const data = state.data
  if (state.loading && !data) {
    return (
      <Section title="Orca workspace">
        <Skeleton lines={3} />
      </Section>
    )
  }
  const options = [
    { value: 'none', label: 'No default project' },
    ...(data?.projects ?? []).map((project) => ({
      value: s.orcaProjectKey(project.id, project.hostId),
      label: project.hostId && project.hostId !== 'local' ? `${project.name} · ${project.hostId}` : project.name
    }))
  ]
  const selected = data?.projectId ? s.orcaProjectKey(data.projectId, data.projectHostId) : 'none'
  return (
    <Section title="Orca workspace">
      {state.notice ? <Callout tone="success">{state.notice}</Callout> : null}
      {state.error ? <Callout tone="danger">{api.messageFor(state.error)}</Callout> : null}
      {data?.truncated ? (
        <Text size="xs" tone="warning">
          Orca returned a truncated project list; some projects may be missing here.
        </Text>
      ) : null}
      <Row gap="sm" align="end">
        <Box grow>
          <Select
            label="Default project for task workspaces"
            value={selected}
            placeholder={data?.projects.length ? 'Choose a Git project…' : 'No Git project visible'}
            options={options}
            disabled={state.saving || !data}
            onChange={(value) => void api.chooseOrcaProject(value)}
          />
        </Box>
        <IconButton
          icon="refresh"
          label="Refresh Orca projects"
          tooltip="Refresh projects"
          variant="ghost"
          size="sm"
          disabled={state.loading || state.saving}
          onPress={() => void api.loadOrcaSettings(true)}
        />
      </Row>
      <Input
        label="Coding agent command (optional)"
        placeholder="devin, claude, codex…"
        value={draft}
        maxLength={64}
        disabled={state.saving || !data}
        onChange={(value) => api.patchOrcaAgentDraft(value)}
        onSubmit={() => void api.saveOrcaAgent()}
      />
      <Row>
        <Button
          variant="outline"
          size="sm"
          disabled={state.saving || !data || draft.trim() === data.agent}
          onPress={() => void api.saveOrcaAgent()}
        >
          {state.saving ? 'Saving…' : 'Save agent'}
        </Button>
      </Row>
      <Text size="xs" muted>
        New workspaces are created without opening a window. The agent is optional and must be one installed command name, not shell text.
      </Text>
      <Text size="xs" muted>
        Choosing a project saves immediately; Save agent saves command changes. Projects chosen in task details are remembered per ClickUp List and override this default.
      </Text>
    </Section>
  )
}

function Data() {
  const saving = read(st.settingsSaving)
  const notice = read(st.settingsNotice)
  return (
    <Section title="Data">
      {notice ? <Callout tone="success">{notice}</Callout> : null}
      <Row>
        <Button variant="outline" size="sm" disabled={saving} onPress={() => void st.clearCache()}>
          Clear cached tasks
        </Button>
        <Button variant="outline" size="sm" disabled={saving} onPress={() => void st.copyDiagnostics()}>
          Copy redacted diagnostics
        </Button>
      </Row>
      <Text size="xs" muted>
        Your token and Workspace choice are kept.
      </Text>
      <Text size="xs" muted>
        Diagnostics stay local and contain only plugin and host health data.
      </Text>
    </Section>
  )
}

function About() {
  return (
    <Section title="About">
      <Text size="sm" muted>
        ClickUp Tasks
      </Text>
      <Link onPress={() => void api.openExternalLink(TOKEN_HELP)}>How to get a ClickUp API token</Link>
    </Section>
  )
}

export function SettingsView() {
  const error = read(st.settingsError)
  return (
    <Stack gap="md">
      {error ? <Callout tone="danger">{api.messageFor(error)}</Callout> : null}
      <Account />
      <Separator />
      <OrcaWorkspaceSettings />
      <Separator />
      <Data />
      <Separator />
      <About />
    </Stack>
  )
}
