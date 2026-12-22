import { Search, X } from 'lucide-react'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'

export interface SidebarFind {
  value: string
  onChange: (value: string) => void
}

/** The "Find…" field. It sits in the sidebar, or in the title row while the sidebar is collapsed. */
export function FindField({
  find,
  className
}: {
  find: SidebarFind
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        placeholder="Find…"
        aria-label="Find"
        className="pr-7 pl-7 [&::-webkit-search-cancel-button]:hidden"
        value={find.value}
        onChange={(e) => find.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') find.onChange('')
        }}
      />
      {find.value && (
        <button
          type="button"
          aria-label="Clear find"
          onClick={() => find.onChange('')}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  )
}
