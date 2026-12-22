import { Input } from '@renderer/components/ui/input'
import { Textarea } from '@renderer/components/ui/textarea'
import type { BlockOfType } from './blockEdits'
import type { BlockProps } from './types'

type FormField = BlockOfType<'form'>['fields'][number]

const selectClasses =
  'h-7 w-full rounded-md border border-input bg-transparent px-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-input/30'

function FieldInput({
  id,
  field,
  onValue
}: {
  id: string
  field: FormField
  onValue: (value: string) => void
}): React.JSX.Element {
  switch (field.kind) {
    case 'textarea':
      return (
        <Textarea
          id={id}
          value={field.value}
          onChange={(e) => onValue(e.target.value)}
          className="min-h-12"
        />
      )
    case 'select': {
      const options = field.options ?? []
      return (
        <select
          id={id}
          value={field.value}
          onChange={(e) => onValue(e.target.value)}
          className={selectClasses}
        >
          {!options.includes(field.value) && <option value={field.value}>{field.value}</option>}
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )
    }
    case 'text':
      return <Input id={id} value={field.value} onChange={(e) => onValue(e.target.value)} />
  }
}

export function FormBlockView({
  block,
  onChange,
  readOnly
}: BlockProps<BlockOfType<'form'>>): React.JSX.Element {
  const setValue = (key: string, value: string): void =>
    onChange({
      ...block,
      fields: block.fields.map((f) => (f.key === key ? { ...f, value } : f))
    })

  return (
    <div className="grid grid-cols-[minmax(6rem,auto)_1fr] items-baseline gap-x-3 gap-y-1.5">
      {block.fields.map((field) => {
        const id = `field-${block.id}-${field.key}`
        return (
          <div key={field.key} className="contents">
            <label htmlFor={id} className="text-sm text-muted-foreground">
              {field.label}
            </label>
            {readOnly ? (
              <p id={id} className="text-sm whitespace-pre-wrap select-text">
                {field.value}
              </p>
            ) : (
              <FieldInput id={id} field={field} onValue={(v) => setValue(field.key, v)} />
            )}
          </div>
        )
      })}
    </div>
  )
}
