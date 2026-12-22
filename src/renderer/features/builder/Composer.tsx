import { useState } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'

export interface ComposerProps {
  busy: boolean
  disabled?: boolean
  onSend: (text: string) => void
  onStop: () => void
}

/** Enter sends, Shift+Enter adds a new line. While the builder answers, the button stops it. */
export function Composer({ busy, disabled, onSend, onStop }: ComposerProps): React.JSX.Element {
  const [text, setText] = useState('')
  const canSend = !busy && !disabled && text.trim() !== ''

  const send = (): void => {
    if (!canSend) return
    onSend(text.trim())
    setText('')
  }

  return (
    <div className="rounded-lg border bg-card focus-within:border-ring">
      <textarea
        aria-label="Message the builder"
        placeholder={
          busy ? 'The builder is answering…' : 'Answer the questions, e.g. "1 yes, 2 use B"'
        }
        value={text}
        rows={2}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
        className="block max-h-60 min-h-12 w-full resize-none bg-transparent px-3 pt-2 text-base outline-none [field-sizing:content] placeholder:text-muted-foreground"
      />
      <div className="flex items-center justify-between px-2 pb-2">
        <span className="text-2xs text-muted-foreground">
          Enter to send, Shift+Enter for a new line
        </span>
        {busy ? (
          <Button size="icon-sm" variant="secondary" aria-label="Stop" onClick={onStop}>
            <Square />
          </Button>
        ) : (
          <Button size="icon-sm" aria-label="Send" disabled={!canSend} onClick={send}>
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  )
}
