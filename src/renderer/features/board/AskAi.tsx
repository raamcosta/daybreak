import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import type { AskProposal, AskResult } from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { Textarea } from '@renderer/components/ui/textarea'
import { errorMessage } from '@renderer/lib/errors'

export interface AskAiProps {
  onAsk: (text: string) => Promise<AskProposal>
  onApply: (id: string) => Promise<AskResult>
}

type State =
  | { phase: 'writing'; problem?: string }
  | { phase: 'asking' }
  | { phase: 'plan'; proposal: AskProposal; problem?: string }
  | { phase: 'applying'; proposal: AskProposal }

/**
 * A change I ask for in my own words. The AI answers with a plan; nothing
 * changes until I apply it, and then all of it applies or none.
 */
export function AskAi({ onAsk, onApply }: AskAiProps): React.JSX.Element {
  const [text, setText] = useState('')
  const [state, setState] = useState<State>({ phase: 'writing' })

  const ask = async (): Promise<void> => {
    if (!text.trim()) return
    setState({ phase: 'asking' })
    try {
      setState({ phase: 'plan', proposal: await onAsk(text.trim()) })
    } catch (error) {
      setState({ phase: 'writing', problem: errorMessage(error) })
    }
  }

  const apply = async (proposal: AskProposal): Promise<void> => {
    setState({ phase: 'applying', proposal })
    try {
      const result = await onApply(proposal.id)
      if (result.ok) {
        toast.success(result.applied === 1 ? 'Made 1 change' : `Made ${result.applied} changes`)
        setText('')
        setState({ phase: 'writing' })
      } else {
        setState({
          phase: 'plan',
          proposal,
          problem: `Nothing changed: this step was refused: ${result.failed}`
        })
      }
    } catch (error) {
      setState({ phase: 'plan', proposal, problem: errorMessage(error) })
    }
  }

  if (state.phase === 'plan' || state.phase === 'applying') {
    const { proposal } = state
    const problem = state.phase === 'plan' ? state.problem : undefined
    const busy = state.phase === 'applying'
    return (
      <div aria-label="The AI's plan" role="group" className="px-1.5 text-xs">
        {proposal.note && <p className="mb-1.5 text-foreground/85">{proposal.note}</p>}
        {proposal.steps.length > 0 ? (
          <ol className="mb-2 list-decimal space-y-0.5 pl-4 text-foreground/85">
            {proposal.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        ) : (
          <p className="mb-2 text-muted-foreground">Nothing to change.</p>
        )}
        {problem && (
          <p role="alert" className="mb-1.5 text-error">
            {problem}
          </p>
        )}
        <div className="flex gap-1.5">
          {proposal.steps.length > 0 && !problem && (
            <Button size="xs" disabled={busy} onClick={() => void apply(proposal)}>
              {busy ? 'Applying…' : 'Apply'}
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => setState({ phase: 'writing' })}
          >
            {proposal.steps.length > 0 && !problem ? 'Cancel' : 'Back'}
          </Button>
        </div>
      </div>
    )
  }

  const asking = state.phase === 'asking'
  return (
    <form
      className="px-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void ask()
      }}
    >
      <Textarea
        aria-label="What should change"
        rows={2}
        className="text-xs"
        placeholder="Ask for a change in your own words, like: split the analytics review into its own card"
        value={text}
        disabled={asking}
        onChange={(event) => {
          setText(event.target.value)
          if (state.phase === 'writing' && state.problem) setState({ phase: 'writing' })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void ask()
          }
        }}
      />
      {state.phase === 'writing' && state.problem && (
        <p role="alert" className="mt-1 text-xs text-error">
          {state.problem}
        </p>
      )}
      <Button type="submit" size="xs" className="mt-1.5" disabled={asking || !text.trim()}>
        <Sparkles className="size-3" />
        {asking ? 'Thinking…' : 'Ask'}
      </Button>
    </form>
  )
}
