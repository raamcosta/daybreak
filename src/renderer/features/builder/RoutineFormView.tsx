import { useState } from 'react'
import { ArrowDown, ArrowUp, Combine, Split } from 'lucide-react'
import type { SourceEntry } from '@shared/builder'
import type { Weekday } from '@shared/model'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { NativeSelect } from '@renderer/components/ui/native-select'
import { Textarea } from '@renderer/components/ui/textarea'
import { CheckBox, Field, FormSidebar, MonthDayPicker } from './formFields'
import { IconPicker } from './IconPicker'
import {
  MONTH_DAYS,
  WEEKDAYS,
  addStep,
  allSteps,
  canGroup,
  earlierSteps,
  joinWithNext,
  kebab,
  moveEntry,
  moveInGroup,
  removeStep,
  splitGroup,
  toggle,
  updateReport,
  updateStep,
  type FormEntry,
  type RoutineForm,
  type ScheduleKind,
  type StepType
} from './routineForm'
import { ModelSelect, StepCard } from './StepCard'
import { StepGraph } from './StepGraph'

const DAY_NAMES: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun'
}

export interface RoutineFormViewProps {
  form: RoutineForm
  sources: SourceEntry[]
  problems: string[]
  busy: boolean
  /** "Saved", or what went wrong on the last submit. */
  status?: string
  onChange: (form: RoutineForm) => void
  onSubmit: (askClaude: boolean) => void
}

/** The routine form, with the problems and the submit buttons next to it. */
export function RoutineFormView(props: RoutineFormViewProps): React.JSX.Element {
  const { form, onChange, problems } = props
  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1 space-y-4 overflow-y-auto p-4">
        <RoutineFields form={form} onChange={onChange} />
        <StepsSection {...props} />
      </div>

      <FormSidebar
        problems={problems}
        busy={props.busy}
        status={props.status}
        hint="When a step is new, its Ask changed or its file is missing, Save opens a chat with the AI to write it."
        onSubmit={props.onSubmit}
      />
    </div>
  )
}

/**
 * The steps as a graph on the left, and the fields of the one I clicked on
 * the right. One step at a time keeps long routines easy to read.
 */
function StepsSection(props: RoutineFormViewProps): React.JSX.Element {
  const { form, onChange } = props
  const [picked, setPicked] = useState<string>()
  const keys = [...form.entries.flatMap((e) => e.steps.map((s) => s.key)), form.report.key]
  // A removed step, or a form loaded again from its file, falls back to the first step.
  const selected = picked && keys.includes(picked) ? picked : keys[0]
  const index = form.entries.findIndex((e) => e.steps.some((s) => s.key === selected))

  const add = (type: StepType, at: number): void => {
    const next = addStep(form, type, at)
    onChange(next)
    setPicked(next.entries[at]?.steps[0]?.key)
  }

  return (
    <section aria-label="Steps" className="space-y-2">
      <h2 className="text-sm font-bold">Steps</h2>
      <div className="flex items-start gap-4">
        <div className="w-64 shrink-0 rounded-lg border bg-surface p-3">
          <StepGraph
            form={form}
            sources={props.sources}
            selected={selected}
            onSelect={setPicked}
            onAdd={(at, type) => add(type, at)}
          />
        </div>
        <div className="min-w-0 flex-1">
          {index === -1 ? (
            <ReportCard form={form} onChange={onChange} />
          ) : (
            <EntryView {...props} entry={form.entries[index]} index={index} selected={selected} />
          )}
        </div>
      </div>
    </section>
  )
}

function RoutineFields({
  form,
  onChange
}: {
  form: RoutineForm
  onChange: (form: RoutineForm) => void
}): React.JSX.Element {
  const set = (patch: Partial<RoutineForm>): void => onChange({ ...form, ...patch })
  return (
    <section aria-label="Routine" className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Title">
          {(id) => (
            <div className="flex gap-1.5">
              <IconPicker kind="routine" value={form.icon} onChange={(icon) => set({ icon })} />
              <Input
                id={id}
                value={form.title}
                onChange={(event) =>
                  set({
                    title: event.target.value,
                    ...(form.isNew && form.idFollowsTitle
                      ? { id: kebab(event.target.value).replace(/-+$/, '') }
                      : {})
                  })
                }
              />
            </div>
          )}
        </Field>
        <Field
          label="Routine id"
          hint={form.isNew ? 'The folder name. It cannot change later.' : undefined}
        >
          {(id) => (
            <Input
              id={id}
              className="font-mono"
              readOnly={!form.isNew}
              value={form.id}
              onChange={(event) => set({ id: kebab(event.target.value), idFollowsTitle: false })}
            />
          )}
        </Field>
      </div>
      <Field label="Description">
        {(id) => (
          <Textarea
            id={id}
            className="min-h-12"
            placeholder="What the routine does, in one or two lines."
            value={form.description}
            onChange={(event) => set({ description: event.target.value })}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Repeats">
          {(id) => (
            <NativeSelect
              id={id}
              className="w-32"
              value={form.schedule}
              onChange={(event) => set({ schedule: event.target.value as ScheduleKind })}
            >
              <option value="daily">Daily</option>
              <option value="workdays">Workdays</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </NativeSelect>
          )}
        </Field>
        {form.schedule === 'weekly' && (
          <fieldset className="flex gap-2 pb-1">
            <legend className="sr-only">Days</legend>
            {WEEKDAYS.map((day) => (
              <CheckBox
                key={day}
                label={DAY_NAMES[day]}
                checked={form.days.includes(day)}
                onChange={(on) => set({ days: toggle(form.days, day, on) })}
              />
            ))}
          </fieldset>
        )}
        <Field label="Time">
          {(id) => (
            <Input
              id={id}
              type="time"
              className="w-28"
              value={form.time}
              onChange={(event) => set({ time: event.target.value })}
            />
          )}
        </Field>
      </div>
      {form.schedule === 'monthly' && (
        <MonthDayPicker
          days={MONTH_DAYS}
          selected={form.monthDays}
          onChange={(day, on) => set({ monthDays: toggle(form.monthDays, day, on) })}
          hint="A month without a day you pick (like the 31st in April) runs on its last day instead."
        />
      )}
      <div className="grid grid-cols-4 gap-3">
        <Field label="Default model">
          {(id) => (
            <ModelSelect
              id={id}
              value={form.model}
              empty="From Settings"
              onChange={(model) => set({ model })}
            />
          )}
        </Field>
        <Field label="herdr workspace">
          {(id) => (
            <Input
              id={id}
              placeholder="From Settings"
              value={form.herdrWorkspace}
              onChange={(event) => set({ herdrWorkspace: event.target.value })}
            />
          )}
        </Field>
        <Field label="herdr tab">
          {(id) => (
            <Input
              id={id}
              placeholder="A new tab"
              value={form.herdrTab}
              onChange={(event) => set({ herdrTab: event.target.value })}
            />
          )}
        </Field>
        <Field label="Retro">
          {(id) => (
            <NativeSelect
              id={id}
              className="w-full"
              value={form.retro}
              onChange={(event) => set({ retro: event.target.value as RoutineForm['retro'] })}
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="off">Off</option>
            </NativeSelect>
          )}
        </Field>
      </div>
      <div className="flex items-end gap-4">
        <Field label="Days this routine covers">
          {(id) => (
            <NativeSelect
              id={id}
              className="w-72"
              value={form.covers}
              onChange={(event) => set({ covers: event.target.value as RoutineForm['covers'] })}
            >
              <option value="dayBefore">The day before each run</option>
              <option value="sinceApproved">Every day since my last approved run</option>
            </NativeSelect>
          )}
        </Field>
        <CheckBox
          label="Skip weekends"
          detail="Saturday and Sunday are never covered."
          checked={form.skipWeekends}
          onChange={(skipWeekends) => set({ skipWeekends })}
        />
      </div>
      {form.covers === 'sinceApproved' && (
        <p className="text-xs text-muted-foreground">
          A run covers every day after the last run I approved, up to yesterday (at most 14 days). A
          new run replaces older runs that still wait at their first gate.
        </p>
      )}
      <CheckBox
        label="Paused"
        detail="A paused routine does not run."
        checked={form.paused}
        onChange={(paused) => set({ paused })}
      />
    </section>
  )
}

/** The selected step's card, inside its group's controls when it runs with others. */
function EntryView({
  form,
  entry,
  index,
  selected,
  sources,
  onChange
}: RoutineFormViewProps & {
  entry: FormEntry
  index: number
  selected: string
}): React.JSX.Element {
  const earlier = earlierSteps(form, entry.key)
  const next = form.entries[index + 1]
  const canJoin = next !== undefined && canGroup(entry) && canGroup(next)
  const group = entry.steps.length > 1
  const joinButton = canJoin && (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Run ${entry.steps.at(-1)?.id || 'this step'} at the same time as the next step`}
      title="Run at the same time as the next step"
      onClick={() => onChange(joinWithNext(form, entry.key))}
    >
      <Combine />
    </Button>
  )

  const cards = entry.steps.map((step, stepIndex) =>
    step.key !== selected ? null : (
      <StepCard
        key={step.key}
        step={step}
        number={group ? `${index + 1}${'abcdefghij'[stepIndex] ?? ''}` : `${index + 1}`}
        earlier={earlier}
        sources={sources}
        inGroup={group}
        canMoveUp={group ? stepIndex > 0 : index > 0}
        canMoveDown={group ? stepIndex < entry.steps.length - 1 : index < form.entries.length - 1}
        onChange={(patch) => onChange(updateStep(form, step.key, patch))}
        onMove={(by) =>
          onChange(group ? moveInGroup(form, step.key, by) : moveEntry(form, entry.key, by))
        }
        onRemove={() => onChange(removeStep(form, step.key))}
        actions={group ? undefined : joinButton}
      />
    )
  )
  if (!group) return <>{cards}</>

  return (
    <section
      aria-label={`Parallel group ${index + 1}`}
      className="space-y-2 rounded-lg border border-dashed border-info/50 p-2"
    >
      <header className="flex items-center gap-1.5 px-1">
        <span className="text-xs font-semibold text-info">These steps run at the same time</span>
        <div className="ml-auto flex items-center gap-0.5">
          {joinButton}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Move the group up"
            disabled={index === 0}
            onClick={() => onChange(moveEntry(form, entry.key, -1))}
          >
            <ArrowUp />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Move the group down"
            disabled={index === form.entries.length - 1}
            onClick={() => onChange(moveEntry(form, entry.key, 1))}
          >
            <ArrowDown />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onChange(splitGroup(form, entry.key))}>
            <Split />
            Split the group
          </Button>
        </div>
      </header>
      {cards}
    </section>
  )
}

function ReportCard({
  form,
  onChange
}: {
  form: RoutineForm
  onChange: (form: RoutineForm) => void
}): React.JSX.Element {
  const steps = allSteps(form)
  return (
    <section aria-label="Report step" className="space-y-2 rounded-lg border bg-card p-3">
      <header className="flex items-center gap-2">
        <span className="w-6 text-xs font-semibold text-muted-foreground tabular-nums">
          {form.entries.length + 1}
        </span>
        <span className="font-mono text-sm">{form.report.id}</span>
        <span className="text-xs text-muted-foreground">
          Report. Always last: it sums up the run and lists what changed.
        </span>
      </header>
      <Field label="Focus">
        {(id) => (
          <Textarea
            id={id}
            className="min-h-12"
            placeholder="What should the summary put first?"
            value={form.report.focus}
            onChange={(event) => onChange(updateReport(form, { focus: event.target.value }))}
          />
        )}
      </Field>
      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-muted-foreground">Show in full</legend>
        {steps.length === 0 ? (
          <p className="text-xs text-muted-foreground">No steps yet.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {steps.map((step) => (
              <CheckBox
                key={step.key}
                label={step.id || 'new step'}
                checked={form.report.show.includes(step.key)}
                onChange={(on) =>
                  onChange(updateReport(form, { show: toggle(form.report.show, step.key, on) }))
                }
              />
            ))}
          </div>
        )}
      </fieldset>
    </section>
  )
}
