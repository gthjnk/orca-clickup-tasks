// Custom fields section (F3): renders editable ClickUp fields per type, read-only/unsupported
// explanations, schema warnings, and per-field forbidden locking.
import { Badge, Box, Button, Checkbox, Collapsible, IconButton, Input, Row, Select, Skeleton, Stack, Text, read } from 'orca'
import type { TaskDetail } from '../../../shared/model'
import type { CustomFieldState, CustomFieldValue } from '../../v03-protocol'
import * as v3 from '../../v03-actions'
import * as vs from '../../v03-state'
import { SectionTitle } from './shared'

function formatFieldValue(field: CustomFieldState): string {
  const { value, definition } = field
  if (value === null || value === undefined || value === '') return 'None'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') {
    return definition.type === 'currency' && definition.currency ? `${definition.currency} ${value}` : String(value)
  }
  if (Array.isArray(value)) {
    if (definition.type === 'labels' && definition.options) {
      return value
        .map((id) => definition.options?.find((o) => o.id === id)?.name ?? id)
        .join(', ')
    }
    return value.join(', ') || 'None'
  }
  if (typeof value === 'object' && 'at' in value) {
    return new Date(value.at).toISOString().slice(0, 10)
  }
  if (definition.type === 'drop_down' && definition.options) {
    return definition.options.find((o) => o.id === value)?.name ?? String(value)
  }
  return String(value)
}

function CustomFieldRow({ taskId, field }: { taskId: string; field: CustomFieldState }) {
  const cf = read(vs.customFieldsState)
  const { definition } = field
  const locked = v3.isCustomFieldLocked(taskId, definition.id)
  const busy = cf?.savingFieldIds.includes(definition.id) === true
  const readOnly = definition.readOnly || definition.type === 'unsupported' || locked
  const editingThis = cf?.editingFieldId === definition.id
  const disabledReason = locked
    ? 'Locked after permission error.'
    : definition.reason ?? (definition.type === 'unsupported' ? 'Unsupported field type in v0.3.' : 'Read-only field.')

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" wrap gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text size="sm" muted>
            {definition.name}
          </Text>
          {readOnly ? <Badge tone="neutral">Read-only</Badge> : null}
        </Row>
        <Row gap="xs" align="center" wrap justify="end">
          {definition.type === 'checkbox' && !readOnly ? (
            <Checkbox
              label={definition.name}
              checked={field.value === true}
              disabled={busy}
              onChange={(checked) => void v3.saveCustomField(taskId, definition.id, checked)}
            />
          ) : definition.type === 'drop_down' && !readOnly && (definition.options?.length ?? 0) > 0 ? (
            <Select
              label={definition.name}
              labelHidden
              value={typeof field.value === 'string' ? field.value : '__none'}
              options={[
                { value: '__none', label: 'None' },
                ...(definition.options ?? []).map((opt) => ({ value: opt.id, label: opt.name }))
              ]}
              disabled={busy}
              onChange={(val) => {
                const next: CustomFieldValue = val === '__none' ? null : val
                void v3.saveCustomField(taskId, definition.id, next)
              }}
            />
          ) : editingThis ? null : (
            <>
              <Text size="sm">{formatFieldValue(field)}</Text>
              {!readOnly ? (
                <IconButton
                  icon="edit"
                  label={`Edit ${definition.name}`}
                  tooltip={`Edit ${definition.name}`}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onPress={() => v3.startCustomFieldEdit(field)}
                />
              ) : null}
            </>
          )}
        </Row>
      </Row>
      {readOnly ? (
        <Text size="xs" muted>
          {disabledReason}
        </Text>
      ) : null}
      {field.schemaWarning ? (
        <Text size="xs" tone="warning">
          {field.schemaWarning}
        </Text>
      ) : null}
      {editingThis && cf ? (
        <Stack gap="xs">
          <Input
            label={definition.name}
            labelHidden
            placeholder={
              definition.type === 'date'
                ? '2026-08-01 or tomorrow'
                : definition.type === 'url'
                  ? 'https://example.com'
                  : definition.type === 'labels'
                    ? 'Comma-separated label IDs or names'
                    : definition.type === 'users'
                      ? 'Comma-separated user IDs'
                      : `Enter ${definition.name}`
            }
            value={cf.draft}
            invalid={cf.draftError !== null}
            disabled={busy}
            onChange={v3.patchCustomFieldDraft}
            onSubmit={() => v3.commitCustomFieldDraft(taskId, field)}
          />
          {cf.draftError ? (
            <Text size="xs" tone="danger">
              {cf.draftError}
            </Text>
          ) : null}
          <Row gap="xs" wrap>
            <Button size="sm" icon="check" disabled={busy} onPress={() => v3.commitCustomFieldDraft(taskId, field)}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onPress={v3.cancelCustomFieldEdit}>
              Cancel
            </Button>
          </Row>
        </Stack>
      ) : null}
    </Stack>
  )
}

export function CustomFields({ task }: { task: TaskDetail }) {
  const cf = read(vs.customFieldsState)
  const hasTyped = cf && cf.taskId === task.id && cf.items.length > 0
  const hasLegacy = task.customFields.length > 0
  const isLoading = cf?.taskId === task.id && cf.loading
  const count = hasTyped ? cf.items.length : task.customFields.length

  if (!isLoading && !hasTyped && !hasLegacy && !cf?.error) return null

  return (
    <Box border radius="md" padding="md" background="muted">
      <Collapsible defaultOpen title={`Custom fields · ${count}`}>
        <Stack gap="sm">
          <Row justify="between" align="center" wrap gap="xs">
            <SectionTitle>Custom fields</SectionTitle>
            {cf?.taskId === task.id ? (
              <Button size="sm" variant="ghost" disabled={cf.loading} onPress={() => void v3.loadCustomFields(task.id, task.list.id)}>
                Refresh
              </Button>
            ) : null}
          </Row>
          {isLoading ? <Skeleton lines={2} /> : null}
          {hasTyped ? (
            <Stack gap="sm">
              {cf.items.map((field) => (
                <CustomFieldRow key={field.definition.id} taskId={task.id} field={field} />
              ))}
            </Stack>
          ) : null}
          {!hasTyped && !isLoading && hasLegacy ? (
            <Stack gap="xs">
              {task.customFields.map((item) => (
                <Row key={`${item.name}:${item.value}`} justify="between" align="center" wrap gap="xs">
                  <Text size="sm" muted>
                    {item.name}
                  </Text>
                  <Text size="sm">{item.value}</Text>
                </Row>
              ))}
              <Text size="xs" muted>
                Read-only preview. Custom-field editing enables once the worker schema endpoint is available.
              </Text>
            </Stack>
          ) : null}
        </Stack>
      </Collapsible>
    </Box>
  )
}
