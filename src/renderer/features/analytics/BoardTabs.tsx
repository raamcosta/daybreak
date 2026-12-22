import { cn } from '@renderer/lib/utils'

export type BoardTab = 'board' | 'analytics'

const TABS: { id: BoardTab; name: string }[] = [
  { id: 'board', name: 'Day' },
  { id: 'analytics', name: 'Analytics' }
]

/** Switches the Board screen between the cards and the Analytics tab. */
export function BoardTabs({
  tab,
  onChange
}: {
  tab: BoardTab
  onChange: (tab: BoardTab) => void
}): React.JSX.Element {
  return (
    <div role="tablist" aria-label="Board views" className="flex gap-3 border-b px-4">
      {TABS.map((each) => (
        <button
          key={each.id}
          type="button"
          role="tab"
          aria-selected={tab === each.id}
          onClick={() => onChange(each.id)}
          className={cn(
            '-mb-px border-b-2 border-transparent py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground',
            tab === each.id && 'border-primary text-foreground'
          )}
        >
          {each.name}
        </button>
      ))}
    </div>
  )
}
