import { memo, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Textarea } from '@renderer/components/ui/textarea'
import { cn } from '@renderer/lib/utils'
import type { BlockOfType } from './blockEdits'
import { TextDiff } from './TextDiff'
import type { BlockProps, OnOpen } from './types'

type Mode = 'preview' | 'edit' | 'changes'

const proseClasses = cn(
  'space-y-2 text-base select-text',
  '[&_h1]:text-base [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-semibold',
  '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5',
  '[&_a]:text-primary [&_a]:hover:underline',
  '[&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:bg-warning-tint [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-sm [&_:not(pre)>code]:text-warning',
  '[&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-surface [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs',
  '[&_blockquote]:border-l-2 [&_blockquote]:pl-2 [&_blockquote]:text-muted-foreground',
  '[&_table]:text-sm [&_td]:border [&_td]:px-1.5 [&_th]:border [&_th]:px-1.5 [&_th]:text-left',
  '[&_input[type=checkbox]]:mr-1.5'
)

/** Reading the markdown is the slow part, so it only happens again when the text changes. */
export const MarkdownPreview = memo(function MarkdownPreview({
  text,
  onOpen,
  className
}: {
  text: string
  onOpen?: OnOpen
  className?: string
}): React.JSX.Element {
  // Links must not navigate the app window; they go through onOpen like other "Open" buttons.
  const components: Components = {
    a: ({ href, children }) => (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault()
          if (href && onOpen && /^https?:\/\//.test(href)) onOpen({ kind: 'url', url: href })
        }}
      >
        {children}
      </a>
    )
  }
  return (
    <div className={cn(proseClasses, className)}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </Markdown>
    </div>
  )
})

export function MarkdownBlockView({
  block,
  onChange,
  readOnly,
  onOpen
}: BlockProps<BlockOfType<'markdown'>> & { onOpen?: OnOpen }): React.JSX.Element {
  const canEdit = !readOnly && block.editable
  const hasOriginal = block.original !== undefined
  const [mode, setMode] = useState<Mode>(hasOriginal ? 'changes' : 'preview')

  const modes: { id: Mode; label: string }[] = [
    { id: 'preview', label: 'Preview' },
    ...(canEdit ? [{ id: 'edit' as const, label: 'Edit' }] : []),
    ...(hasOriginal ? [{ id: 'changes' as const, label: 'Changes' }] : [])
  ]
  const current = modes.some((m) => m.id === mode) ? mode : 'preview'

  return (
    <div className="space-y-1.5">
      {modes.length > 1 && (
        <div role="tablist" className="flex gap-0.5">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={current === m.id}
              onClick={() => setMode(m.id)}
              className={cn(
                'rounded-sm px-1.5 py-px text-xs text-muted-foreground hover:bg-hover',
                current === m.id && 'bg-selected text-foreground'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
      {current === 'edit' && (
        <Textarea
          aria-label={`Edit ${block.label ?? 'text'}`}
          value={block.text}
          onChange={(e) => onChange({ ...block, text: e.target.value })}
          className="font-mono text-xs"
        />
      )}
      {current === 'changes' && <TextDiff before={block.original ?? ''} after={block.text} />}
      {current === 'preview' && <MarkdownPreview text={block.text} onOpen={onOpen} />}
    </div>
  )
}
