import { diffLines } from 'diff'
import { cn } from '@renderer/lib/utils'

interface DiffLine {
  kind: 'added' | 'removed' | 'same'
  text: string
}

function toLines(before: string, after: string): DiffLine[] {
  const lines: DiffLine[] = []
  for (const change of diffLines(before, after)) {
    const kind = change.added ? 'added' : change.removed ? 'removed' : 'same'
    const parts = change.value.replace(/\n$/, '').split('\n')
    for (const text of parts) lines.push({ kind, text })
  }
  return lines
}

const marks = { added: '+', removed: '-', same: ' ' } as const

export function TextDiff({ before, after }: { before: string; after: string }): React.JSX.Element {
  const lines = toLines(before, after)
  return (
    <pre
      aria-label="Changes"
      className="overflow-x-auto rounded-md border bg-surface py-1 font-mono text-xs select-text"
    >
      {lines.map((line, i) => (
        <div
          key={i}
          data-diff={line.kind}
          className={cn(
            'flex px-2 whitespace-pre-wrap',
            line.kind === 'added' && 'bg-success-tint',
            line.kind === 'removed' && 'bg-error-tint text-muted-foreground'
          )}
        >
          <span
            aria-hidden
            className={cn(
              'w-4 shrink-0 select-none',
              line.kind === 'added' && 'text-success',
              line.kind === 'removed' && 'text-error'
            )}
          >
            {marks[line.kind]}
          </span>
          <span className="min-w-0">{line.text || ' '}</span>
        </div>
      ))}
    </pre>
  )
}
