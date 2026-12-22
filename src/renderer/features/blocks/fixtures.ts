import { Proposal } from '@shared/model'

export function sampleProposal(): Proposal {
  return Proposal.parse({
    id: 'pr-ticket',
    kind: 'proposal',
    title: 'PR #12 has no Jira ticket',
    summary: 'Create a ticket and rename the PR.',
    status: 'warning',
    blocks: [
      {
        id: 'description',
        label: 'Ticket description',
        type: 'markdown',
        text: 'Fix the login bug.\n',
        original: 'Old text.\n'
      },
      {
        id: 'fields',
        label: 'Ticket fields',
        type: 'form',
        fields: [
          { key: 'summary', label: 'Summary', kind: 'text', value: 'Fix login' },
          { key: 'type', label: 'Type', kind: 'select', value: 'Task', options: ['Task', 'Bug'] }
        ]
      },
      {
        id: 'row',
        label: 'My row',
        type: 'tableRow',
        columns: [
          { key: 'progress', label: 'Progress', value: 'Shipped X', original: 'Nothing' },
          { key: 'problems', label: 'Problems', value: 'None', original: 'None' }
        ]
      },
      {
        id: 'todo',
        label: 'Goals',
        type: 'checklist',
        items: [{ id: 'a', label: 'Review PRs', checked: false }]
      },
      {
        id: 'links',
        type: 'links',
        links: [{ label: 'Open PR', target: { kind: 'url', url: 'https://example.com/pr/12' } }]
      }
    ],
    actions: [
      {
        id: 'create-ticket',
        title: 'Create Jira ticket',
        target: 'ABC project',
        tool: 'mcp__atlassian__createJiraIssue',
        contentFrom: ['description', 'fields'],
        params: { project: 'ABC' }
      },
      {
        id: 'rename-pr',
        title: 'Rename PR',
        target: 'PR #12',
        tool: 'Bash(gh pr edit:*)',
        contentFrom: ['row']
      }
    ]
  })
}
