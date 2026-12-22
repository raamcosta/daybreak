import { useId } from 'react'
import { cn } from '@renderer/lib/utils'
import type { BlockOfType } from './blockEdits'
import type { BlockProps } from './types'

/**
 * One row of a table (e.g. my row on a Confluence page), shown as that table:
 * the column names on top and one cell each below. Cells hold lists with line
 * breaks and indents, so they are text boxes that grow with their text.
 */
export function TableRowBlockView({
  block,
  onChange,
  readOnly
}: BlockProps<BlockOfType<'tableRow'>>): React.JSX.Element {
  const canEdit = !readOnly && block.editable
  // Two things at one gate can both have a block called "row".
  const prefix = useId()
  const setValue = (key: string, value: string): void =>
    onChange({
      ...block,
      columns: block.columns.map((c) => (c.key === key ? { ...c, value } : c))
    })
  const isChanged = (column: (typeof block.columns)[number]): boolean =>
    column.original !== undefined && column.original !== column.value

  return (
    <div className="overflow-x-auto rounded-md border">
      <table
        className="w-full table-fixed border-collapse text-sm"
        // Narrow cells wrap every few words, so many columns scroll instead.
        style={{ minWidth: `${block.columns.length * 14}rem` }}
      >
        <thead>
          <tr>
            {block.columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className="border-r bg-muted px-3 py-2 text-left font-semibold last:border-r-0"
              >
                <span className="inline-flex items-center gap-1.5">
                  {/* The cell's name: the label only, without "Changed". */}
                  <span id={headId(prefix, column.key)}>{column.label}</span>
                  {isChanged(column) && (
                    <span
                      title="Changed"
                      aria-label="Changed"
                      className="size-1.5 rounded-full bg-warning"
                    />
                  )}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {block.columns.map((column) => {
              const changed = isChanged(column)
              return (
                <td
                  key={column.key}
                  data-changed={changed}
                  className={cn(
                    'border-t border-r align-top last:border-r-0',
                    changed && 'bg-warning-tint'
                  )}
                >
                  {canEdit ? (
                    <textarea
                      aria-labelledby={headId(prefix, column.key)}
                      value={column.value}
                      onChange={(e) => setValue(column.key, e.target.value)}
                      spellCheck
                      className="block field-sizing-content min-h-24 w-full resize-none bg-transparent px-3 py-2 [tab-size:4] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
                    />
                  ) : (
                    <p
                      aria-labelledby={headId(prefix, column.key)}
                      className="min-h-10 px-3 py-2 [tab-size:4] whitespace-pre-wrap select-text"
                    >
                      {column.value}
                    </p>
                  )}
                  {changed && column.original && (
                    <p className="border-t border-dashed px-3 py-1.5 text-xs whitespace-pre-wrap text-muted-foreground">
                      Was: <span className="line-through">{column.original}</span>
                    </p>
                  )}
                </td>
              )
            })}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function headId(prefix: string, key: string): string {
  return `${prefix}-${key}`
}
