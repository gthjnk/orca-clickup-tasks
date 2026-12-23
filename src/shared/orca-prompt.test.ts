import { assert, describe, test } from 'orca/testing'
import type { TaskDetail } from './model'
import { agentPromptFor, capAgentPrompt, workspaceNameFor } from './orca-prompt'

function task(patch: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: '86c1x2a',
    customId: 'ENG-142',
    name: 'Migrate billing webhooks to v2',
    status: { name: 'in progress', type: 'custom' },
    priority: 'high',
    dueDate: new Date(2026, 7, 1, 4, 0, 0, 0).getTime(),
    url: 'https://app.clickup.com/t/86c1x2a',
    list: { id: 'L1', name: 'Sprint 42' },
    location: 'Engineering › Web App › Sprint 42',
    parentId: null,
    updatedAt: 1000,
    createdAt: 900,
    timeEstimateMs: null,
    description: '## Goal\n\nMove billing webhooks to v2.',
    checklists: [
      {
        id: 'cl1',
        name: 'Ship steps',
        items: [
          { id: 'i1', name: 'Migrate endpoint handlers', resolved: false },
          { id: 'i2', name: 'Already done', resolved: true }
        ]
      }
    ],
    subtasks: [],
    tags: [],
    assignees: [],
    watchers: [],
    startDate: null,
    spaceId: 'sp1',
    timeSpentMs: null,
    attachments: [],
    customFields: [],
    ...patch
  }
}

describe('Orca task prompt', () => {
  test('workspace names prefer the custom id and stay bounded', () => {
    assert.equal(workspaceNameFor(task()), 'ENG-142 Migrate billing webhooks to v2')
    const long = workspaceNameFor(task({ name: 'x'.repeat(200) }))
    assert.ok(long.length <= 80, String(long.length))
    assert.ok(long.startsWith('ENG-142'))
  })

  test('the prompt carries task facts and open checklist items, never credentials', () => {
    const prompt = agentPromptFor(task({ description: 'Use the existing webhook tester as test data only.' }), 'test-nonce')
    assert.ok(prompt.includes('ENG-142 (86c1x2a)'))
    assert.ok(prompt.includes('https://app.clickup.com/t/86c1x2a'))
    assert.ok(prompt.includes('Assignees: none'))
    assert.ok(prompt.includes('Tags: none'))
    assert.ok(/Due: 2026-08-01 \(date only, [^)]+\)/.test(prompt), prompt)
    assert.ok(prompt.includes('- [ ] Ship steps: Migrate endpoint handlers'))
    assert.ok(!prompt.includes('Already done'))
    assert.ok(prompt.includes('Use the existing webhook tester as test data only.'), 'task text itself is requirements/data')
    assert.ok(prompt.includes('Do not ask for or look for a ClickUp token'))
    assert.ok(prompt.includes('## End of ClickUp task content test-nonce'))
    assert.ok(prompt.length <= 4096, String(prompt.length))
  })

  test('terminal control and invisible characters are stripped from untrusted task text', () => {
    const prompt = agentPromptFor(
      task({
        name: 'Migrate \u001b[31mwebhooks\u200b',
        description: 'Normal text\u0000\n\u001b]8;;https://evil.example\u0007link',
        checklists: [{ id: 'cl', name: 'Ship\u202e', items: [{ id: 'i', name: 'Run\u0007 tests', resolved: false }] }]
      }),
      'test-nonce'
    )
    assert.equal(prompt.includes('\u001b'), false)
    assert.equal(prompt.includes('\u0000'), false)
    assert.equal(prompt.includes('\u0007'), false)
    assert.equal(prompt.includes('\u200b'), false)
    assert.equal(prompt.includes('\u202e'), false)
    assert.equal(prompt.includes('https://evil.example'), false)
    assert.ok(prompt.includes('Migrate webhooks'))
    assert.equal(workspaceNameFor(task({ name: 'A\u001b[2Kwiped' })).includes('\u001b'), false)
  })

  test('credential-redaction expansion preserves the trusted operating instructions', () => {
    const original = agentPromptFor(task({ description: 'x'.repeat(3900) }), 'test-nonce')
    const expanded = capAgentPrompt(original.replaceAll('x'.repeat(100), `pk_${'t'.repeat(100)}`))
    assert.ok(expanded.length <= 4096, String(expanded.length))
    assert.ok(expanded.includes('## End of ClickUp task content'))
    assert.ok(expanded.includes('Work autonomously'))
  })

  test('huge facts, descriptions and checklists still fit the host prompt limit', () => {
    const huge = task({
      name: `Long ${'title '.repeat(200)}`,
      location: `Space ${'deeply nested '.repeat(100)}`,
      description: `Start\n\n${'lorem ipsum dolor sit amet '.repeat(500)}`,
      checklists: [
        {
          id: 'cl1',
          name: `Checklist ${'long '.repeat(50)}`,
          items: Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, name: `item ${i} ${'x'.repeat(200)}`, resolved: false }))
        }
      ]
    })
    const prompt = agentPromptFor(huge, 'test-nonce')
    assert.ok(prompt.length <= 4096, String(prompt.length))
    assert.ok(prompt.includes('truncated in the prompt'))
    assert.ok(prompt.includes('Work autonomously'), 'the operating instructions survive truncation')
  })
})
