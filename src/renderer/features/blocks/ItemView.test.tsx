import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Proposal } from '@shared/model'
import { sampleProposal } from './fixtures'
import { ItemView } from './ItemView'

function Item({ initial }: { initial: Proposal }): React.JSX.Element {
  const [proposal, setProposal] = useState(initial)
  return (
    <>
      <ItemView
        proposal={proposal}
        routineTitle="PRs without a ticket"
        createdAt="2026-11-05T08:30:00Z"
        onChange={setProposal}
        onOpen={() => {}}
      />
      <output data-testid="description">
        {proposal.blocks[0]?.type === 'markdown' ? proposal.blocks[0].text : ''}
      </output>
    </>
  )
}

describe('ItemView', () => {
  it('shows the item like a bot message', () => {
    render(<Item initial={sampleProposal()} />)
    const item = screen.getByRole('article', { name: 'PR #12 has no Jira ticket' })
    expect(within(item).getByText('PRs without a ticket')).toBeInTheDocument()
    expect(within(item).getByText('ROUTINE')).toBeInTheDocument()
    expect(within(item).getByLabelText('Warning')).toBeInTheDocument()
    expect(within(item).getByText('Create a ticket and rename the PR.')).toBeInTheDocument()
  })

  it('passes block edits up', () => {
    render(<Item initial={sampleProposal()} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit Ticket description'), {
      target: { value: 'Edited description' }
    })
    expect(screen.getByTestId('description')).toHaveTextContent('Edited description')
  })

  it('is read-only for reports', () => {
    render(<Item initial={{ ...sampleProposal(), kind: 'report', actions: [] }} />)
    expect(screen.queryByRole('tab', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Review PRs' })).toBeDisabled()
  })
})
