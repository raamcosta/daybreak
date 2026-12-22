import { Checkbox } from '@renderer/components/ui/checkbox'
import { cn } from '@renderer/lib/utils'
import type { BlockOfType } from './blockEdits'
import type { BlockProps } from './types'

export function ChecklistBlockView({
  block,
  onChange,
  readOnly
}: BlockProps<BlockOfType<'checklist'>>): React.JSX.Element {
  const setChecked = (id: string, checked: boolean): void =>
    onChange({
      ...block,
      items: block.items.map((i) => (i.id === id ? { ...i, checked } : i))
    })

  return (
    <ul className="space-y-1">
      {block.items.map((item) => {
        const id = `check-${block.id}-${item.id}`
        return (
          <li key={item.id} className="flex items-start gap-2">
            <Checkbox
              id={id}
              checked={item.checked}
              disabled={readOnly}
              onCheckedChange={(c) => setChecked(item.id, c === true)}
              className="mt-0.5"
            />
            <div className="min-w-0">
              <label
                htmlFor={id}
                className={cn('text-sm', item.checked && 'text-muted-foreground line-through')}
              >
                {item.label}
              </label>
              {item.detail && <p className="text-xs text-muted-foreground">{item.detail}</p>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
