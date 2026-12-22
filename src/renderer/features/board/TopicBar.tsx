import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import type { BoardSnapshot, Topic } from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import { taskColour } from './boardModel'
import { MENU_ITEM } from './parts'

export interface TopicBarProps {
  snapshot: BoardSnapshot
  /** The topic the board shows only, or null for all cards. */
  shown: Topic | null
  onShow: (topicId: string | null) => void
  onRename: (topic: Topic, name: string) => Promise<boolean>
  /** Closes the topic, or opens it again. */
  onClose: (topic: Topic, closed: boolean) => void
  /** Moves all of `topic`'s cards into `into`, and closes `topic`. */
  onMerge: (topic: Topic, into: Topic) => void
  readOnly: boolean
}

/**
 * The open topics, to show only one of them on the board. With one shown, it
 * can be renamed or closed here.
 */
export function TopicBar({
  snapshot,
  shown,
  onShow,
  onRename,
  onClose,
  onMerge,
  readOnly
}: TopicBarProps): React.JSX.Element | null {
  const open = snapshot.topics.filter((topic) => topic.closedAt === null)
  const list = shown && !open.some((topic) => topic.id === shown.id) ? [...open, shown] : open
  const [renaming, setRenaming] = useState(false)
  if (list.length === 0) return null
  const count = shown ? snapshot.cards.filter((card) => card.topicId === shown.id).length : 0

  return (
    <div
      role="group"
      aria-label="Topics"
      className="flex flex-wrap items-center gap-1.5 border-b px-4 py-1.5 text-xs"
    >
      <span className="text-muted-foreground">Topics</span>
      {list.map((topic) => (
        <button
          key={topic.id}
          type="button"
          aria-pressed={shown?.id === topic.id}
          title={shown?.id === topic.id ? 'Show all cards' : `Show only "${topic.name}"`}
          onClick={() => {
            setRenaming(false)
            onShow(shown?.id === topic.id ? null : topic.id)
          }}
          className={cn(
            'inline-flex max-w-56 items-center gap-1 rounded-sm px-1.5 leading-5 text-foreground/80 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
            shown?.id === topic.id && 'bg-selected font-medium text-foreground'
          )}
        >
          <i
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ background: taskColour(topic.colour) }}
          />
          <span className="truncate">{topic.name}</span>
        </button>
      ))}
      {shown && (
        <>
          <span className="ml-auto text-muted-foreground">
            {count === 1 ? '1 card' : `${count} cards`}
            {shown.closedAt !== null && ' · closed'}
          </span>
          {!readOnly && renaming && (
            <RenameField
              topic={shown}
              onCancel={() => setRenaming(false)}
              onSave={async (name) => {
                if (await onRename(shown, name)) setRenaming(false)
              }}
            />
          )}
          {!readOnly && !renaming && (
            <Button size="xs" variant="ghost" onClick={() => setRenaming(true)}>
              Rename
            </Button>
          )}
          {!readOnly && shown.closedAt === null && (
            <MergeMenu
              others={open.filter((topic) => topic.id !== shown.id)}
              onMerge={(into) => {
                onShow(into.id)
                onMerge(shown, into)
              }}
            />
          )}
          {!readOnly && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onClose(shown, shown.closedAt === null)}
            >
              {shown.closedAt === null ? 'Close topic' : 'Open again'}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => onShow(null)}>
            Show all
          </Button>
        </>
      )}
    </div>
  )
}

function MergeMenu({
  others,
  onMerge
}: {
  /** The other open topics. */
  others: Topic[]
  onMerge: (into: Topic) => void
}): React.JSX.Element | null {
  if (others.length === 0) return null
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button size="xs" variant="ghost">
          Merge into
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-44 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          <DropdownMenu.Label className="px-2 py-1 text-xs text-muted-foreground">
            Its cards move there, older ones too, and this topic closes
          </DropdownMenu.Label>
          {others.map((each) => (
            <DropdownMenu.Item key={each.id} className={MENU_ITEM} onSelect={() => onMerge(each)}>
              <i
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: taskColour(each.colour) }}
              />
              {each.name}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function RenameField({
  topic,
  onSave,
  onCancel
}: {
  topic: Topic
  onSave: (name: string) => void | Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const [name, setName] = useState(topic.name)
  return (
    <form
      className="flex gap-1"
      onSubmit={(event) => {
        event.preventDefault()
        const next = name.trim()
        if (next && next !== topic.name) void onSave(next)
        else onCancel()
      }}
    >
      <Input
        autoFocus
        aria-label="Topic name"
        className="h-6 w-48 text-xs"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      />
      <Button type="submit" size="xs">
        Save
      </Button>
    </form>
  )
}
