import { memo, useState } from 'react'
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  GitCommitHorizontal,
  Hammer,
  Loader2
} from 'lucide-react'
import type { OpenTarget } from '@shared/model'
import { MarkdownPreview } from '@renderer/features/blocks'
import { cn } from '@renderer/lib/utils'
import { visibleText, type ChatMessage, type ToolCall } from './chatState'

function open(target: OpenTarget): void {
  if (target.kind === 'url') window.open(target.url, '_blank')
}

function Avatar({ who }: { who: 'me' | 'builder' }): React.JSX.Element {
  return who === 'me' ? (
    <div
      aria-hidden
      className="flex size-8 items-center justify-center rounded-md bg-muted text-sm font-bold text-muted-foreground"
    >
      Me
    </div>
  ) : (
    <div
      aria-hidden
      className="flex size-8 items-center justify-center rounded-md bg-info-tint text-info"
    >
      <Hammer className="size-4" />
    </div>
  )
}

function Row({
  who,
  name,
  tag,
  children
}: {
  who: 'me' | 'builder'
  name: string
  tag?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex gap-2.5 px-4 py-2">
      <div className="shrink-0 pt-0.5">
        <Avatar who={who} />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-baseline gap-1.5">
          <span className="text-base font-bold">{name}</span>
          {tag && (
            <span className="rounded-sm bg-muted px-1 text-2xs font-medium text-muted-foreground">
              {tag}
            </span>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}

/** Tool calls collapse into one small line; click it to see each call. */
function ToolLine({ tools }: { tools: ToolCall[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const running = tools.some((t) => t.status === 'running')
  const failed = tools.filter((t) => t.status === 'error').length
  const names = [...new Set(tools.map((t) => t.name))].join(', ')
  return (
    <div className="text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-sm px-1 py-0.5 hover:bg-hover"
      >
        <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        {running && <Loader2 className="size-3 animate-spin" />}
        <span>
          {tools.length === 1 ? '1 tool call' : `${tools.length} tool calls`}: {names}
          {failed > 0 && <span className="text-error"> ({failed} failed)</span>}
        </span>
      </button>
      {open && (
        <ul className="mt-0.5 space-y-0.5 pl-5">
          {tools.map((tool) => (
            <li key={tool.id} className="flex items-center gap-1.5">
              {tool.status === 'error' ? (
                <CircleX className="size-3 text-error" />
              ) : tool.status === 'running' ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <CircleCheck className="size-3 text-success" />
              )}
              <span className="font-medium text-foreground">{tool.name}</span>
              <span className="truncate font-mono">{tool.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Drawn again only when its message changes, so a long chat stays quick. */
export const ChatMessageView = memo(function ChatMessageView({
  message
}: {
  message: ChatMessage
}): React.JSX.Element | null {
  switch (message.kind) {
    case 'user':
      return (
        <Row who="me" name="You">
          <p className="text-base whitespace-pre-wrap select-text">{message.text}</p>
        </Row>
      )
    case 'assistant': {
      const empty = message.parts.length === 0
      return (
        <Row who="builder" name="Builder" tag="APP">
          <div className="space-y-2">
            {message.parts.map((part, index) =>
              part.type === 'text' ? (
                <MarkdownPreview key={index} text={visibleText(part.text)} onOpen={open} />
              ) : (
                <ToolLine key={index} tools={part.tools} />
              )
            )}
            {message.status === 'streaming' && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                {empty ? 'Reading the catalog…' : 'Working…'}
              </p>
            )}
            {message.status === 'cancelled' && (
              <p className="text-xs text-muted-foreground">Stopped.</p>
            )}
            {message.status === 'error' && (
              <p role="alert" className="flex items-start gap-1.5 text-sm text-error">
                <CircleX className="mt-0.5 size-3.5 shrink-0" />
                <span className="whitespace-pre-wrap select-text">{message.error}</span>
              </p>
            )}
          </div>
        </Row>
      )
    }
    case 'validation':
      if (message.problems.length === 0) {
        return (
          <p className="flex items-center gap-1.5 px-4 pl-14 text-xs text-muted-foreground">
            <CircleCheck className="size-3 text-success" />
            Checked {describeChanges(message.changes)}: no problems.
          </p>
        )
      }
      return (
        <div role="alert" className="mx-4 ml-14 rounded-md bg-warning-tint px-3 py-2 text-sm">
          <p className="flex items-center gap-1.5 font-semibold text-warning">
            <CircleAlert className="size-3.5" />
            The files have problems. The builder will fix them with your next message.
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {message.problems.map((p, index) => (
              <li key={index}>
                <span className="font-mono text-xs">
                  {p.kind === 'routine' ? 'routines' : 'sources'}/{p.id}
                </span>
                : {p.message}
              </li>
            ))}
          </ul>
        </div>
      )
    case 'saved':
      return (
        <p className="flex items-center gap-1.5 px-4 pl-14 text-xs text-muted-foreground">
          <GitCommitHorizontal className="size-3.5 text-success" />
          {message.committed ? `Saved: ${message.message}` : message.message}
        </p>
      )
    case 'notice':
      return (
        <p
          role={message.level === 'error' ? 'alert' : undefined}
          className={cn(
            'px-4 pl-14 text-xs',
            message.level === 'error' ? 'text-error' : 'text-muted-foreground'
          )}
        >
          {message.text}
        </p>
      )
  }
})

function describeChanges(changes: { kind: string; id: string }[]): string {
  return changes.map((c) => `${c.kind} ${c.id}`).join(', ')
}
