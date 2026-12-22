import { useState } from 'react'
import { ENTRY_ICONS, isEntryIcon } from '@shared/icons'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { Button } from '@renderer/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { cn } from '@renderer/lib/utils'

/** The icon button next to the title, with a grid of every icon to pick from. */
export function IconPicker({
  kind,
  value,
  onChange
}: {
  kind: 'routine' | 'source'
  /** Empty: the default icon. */
  value: string
  onChange: (icon: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const current = value
    ? isEntryIcon(value)
      ? value
      : `${value} (unknown, shows the default)`
    : 'Default'
  const pick = (icon: string): void => {
    onChange(icon)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className="shrink-0"
          aria-label={`Icon: ${current}`}
          title={`Icon: ${current}`}
        >
          <EntryIcon kind={kind} name={value} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <div role="listbox" aria-label="Icons" className="grid grid-cols-10 gap-0.5">
          <IconChoice
            label="Default"
            selected={!value}
            onPick={() => pick('')}
            className="col-span-2 w-auto px-1.5 text-xs"
          >
            Default
          </IconChoice>
          {ENTRY_ICONS.map((name) => (
            <IconChoice key={name} label={name} selected={value === name} onPick={() => pick(name)}>
              <EntryIcon kind={kind} name={name} className="size-4" />
            </IconChoice>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function IconChoice({
  label,
  selected,
  onPick,
  className,
  children
}: {
  label: string
  selected: boolean
  onPick: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="option"
      aria-label={label}
      aria-selected={selected}
      title={label}
      onClick={onPick}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        selected && 'bg-selected text-foreground ring-1 ring-primary',
        className
      )}
    >
      {children}
    </button>
  )
}
