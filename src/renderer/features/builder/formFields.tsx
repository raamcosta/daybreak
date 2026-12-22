import { useId } from 'react'
import { CircleAlert, CircleCheck, MessageSquareText, Save } from 'lucide-react'
import { PaneDivider } from '@renderer/components/shell/PaneDivider'
import { Button } from '@renderer/components/ui/button'
import { usePaneWidth, type PaneSize } from '@renderer/lib/usePaneWidth'
import { cn } from '@renderer/lib/utils'

const FORM_SIDEBAR_SIZE: PaneSize = {
  key: 'builder-form-sidebar',
  defaultWidth: 288,
  min: 240,
  max: 480,
  keep: 360,
  edge: 'left'
}

/** A label above its control. The control gets the label through `htmlFor`. */
export function Field({
  label,
  hint,
  className,
  children
}: {
  label: string
  hint?: string
  className?: string
  children: (id: string) => React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <div className={cn('space-y-1', className)}>
      <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-2xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function CheckBox({
  label,
  checked,
  onChange,
  detail
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  detail?: string
}): React.JSX.Element {
  return (
    <label className="flex items-start gap-1.5 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 size-3.5 shrink-0 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {detail && <span className="block text-2xs text-muted-foreground">{detail}</span>}
      </span>
    </label>
  )
}

/** Days of the month as a grid of toggles, like a calendar page. */
export function MonthDayPicker({
  days,
  selected,
  onChange,
  hint
}: {
  days: number[]
  selected: number[]
  onChange: (day: number, on: boolean) => void
  hint: string
}): React.JSX.Element {
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-medium text-muted-foreground">Days of the month</legend>
      <div className="grid w-fit grid-cols-7 gap-1">
        {days.map((day) => {
          const on = selected.includes(day)
          return (
            <button
              key={day}
              type="button"
              aria-pressed={on}
              aria-label={`Day ${day}`}
              className={cn(
                'h-7 w-8 rounded-sm border text-xs tabular-nums transition-colors',
                on
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-transparent text-foreground hover:bg-accent'
              )}
              onClick={() => onChange(day, !on)}
            >
              {day}
            </button>
          )
        })}
      </div>
      <p className="text-2xs text-muted-foreground">{hint}</p>
    </fieldset>
  )
}

/** One of a few options, each with a line that says what it means. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: { value: T; label: string; detail: string }[]
  onChange: (value: T) => void
}): React.JSX.Element {
  const name = useId()
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-medium text-muted-foreground">{label}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex items-start gap-1.5 text-sm">
          <input
            type="radio"
            name={name}
            className="mt-0.5 size-3.5 shrink-0 accent-primary"
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>
            {option.label}
            <span className="block text-2xs text-muted-foreground">{option.detail}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/** Next to a builder form: its problems, Save, "Ask the AI anyway" and the last outcome. */
export function FormSidebar({
  problems,
  busy,
  status,
  hint,
  onSubmit
}: {
  problems: string[]
  busy: boolean
  /** "Saved", or what went wrong on the last submit. */
  status?: string
  /** When Save opens a chat, in one or two lines. */
  hint: string
  onSubmit: (askClaude: boolean) => void
}): React.JSX.Element {
  const blocked = problems.length > 0 || busy
  const { pane, divider } = usePaneWidth(FORM_SIDEBAR_SIZE)
  return (
    <>
      <PaneDivider divider={divider} label="Resize the form sidebar" />
      <aside {...pane} className="shrink-0 space-y-3 overflow-y-auto p-4">
        <section aria-label="Problems" className="space-y-1.5">
          {problems.length === 0 ? (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <CircleCheck className="size-3.5 text-success" />
              No problems.
            </p>
          ) : (
            <>
              <p className="flex items-center gap-1.5 text-sm font-semibold text-warning">
                <CircleAlert className="size-3.5" />
                Fix these first
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">
                {problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </>
          )}
        </section>
        <div className="flex flex-col gap-1.5">
          <Button disabled={blocked} onClick={() => onSubmit(false)}>
            <Save />
            Save
          </Button>
          <Button variant="outline" disabled={blocked} onClick={() => onSubmit(true)}>
            <MessageSquareText />
            Ask Claude anyway
          </Button>
          <p className="text-2xs text-muted-foreground">{hint}</p>
        </div>
        {status && (
          <p role="status" className="text-sm font-medium text-success">
            {status}
          </p>
        )}
      </aside>
    </>
  )
}
