import { useState } from 'react'
import type { Card, Span } from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { formatClock, taskColour } from './boardModel'

/**
 * Where a stretch of time goes: a card I have, a new card with this title,
 * off its card for good, or away (I was not at the Mac).
 */
export type TimeTarget = { cardId: string } | { title: string } | 'off' | 'away'

const MAX_SHOWN = 8

/**
 * Picks the card a stretch of my time goes on: the open cards, filtered by
 * what I type, or a new card named that. A stretch that has ended can also
 * come off its card, or be away.
 */
export function LinkTimeMenu({
  span,
  cards,
  onPick
}: {
  span: Span
  cards: Card[]
  onPick: (target: TimeTarget) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const query = text.trim().toLowerCase()
  const open = cards.filter((card) => card.column !== 'done' && card.id !== span.cardId)
  const shown = open
    .filter((card) => !query || card.title.toLowerCase().includes(query))
    .slice(0, MAX_SHOWN)
  const when = `${formatClock(span.start)}–${span.end === null ? 'now' : formatClock(span.end)}`
  const create = (): void => {
    if (text.trim()) onPick({ title: text.trim() })
  }
  return (
    <div className="space-y-2 text-sm">
      <p className="text-xs text-muted-foreground">
        Put {when} · {span.label} on a task
      </p>
      <Input
        autoFocus
        aria-label="Find a task, or name a new one"
        placeholder="Find a task, or name a new one"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          if (shown.length === 1) onPick({ cardId: shown[0].id })
          else create()
        }}
      />
      <ul aria-label="Tasks" className="max-h-56 space-y-px overflow-y-auto">
        {shown.map((card) => (
          <li key={card.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-hover"
              onClick={() => onPick({ cardId: card.id })}
            >
              <i
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: taskColour(card.colour) }}
              />
              <span className="min-w-0 flex-1 truncate">{card.title}</span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-1 text-muted-foreground">No task matches</li>}
      </ul>
      {text.trim() && (
        <Button size="xs" variant="outline" className="w-full justify-start" onClick={create}>
          New task “{text.trim()}”
        </Button>
      )}
      {span.end !== null && (
        <div className="flex gap-1.5 border-t pt-2">
          {span.cardId && (
            <Button size="xs" variant="ghost" onClick={() => onPick('off')}>
              Take it off its task
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={() => onPick('away')}>
            I was away
          </Button>
        </div>
      )}
    </div>
  )
}
