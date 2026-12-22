import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import type { SourceEntry } from '@shared/builder'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { NativeSelect } from '@renderer/components/ui/native-select'
import { Textarea } from '@renderer/components/ui/textarea'
import { CheckBox, Field } from './formFields'
import { MODELS, kebab, toggle, type FormStep, type StepType } from './routineForm'

const TYPE_NAMES: Record<StepType, string> = {
  source: 'Source',
  agent: 'Agent',
  script: 'Script',
  human: 'Human approve'
}

export interface StepCardProps {
  step: FormStep
  number: string
  /** Steps that run before this one, which it may read. */
  earlier: FormStep[]
  sources: SourceEntry[]
  inGroup: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onChange: (patch: Partial<FormStep>) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  /** Extra buttons in the header, e.g. "Run with the next step". */
  actions?: React.ReactNode
}

/** One step of the form: its name, type, the fields of that type, its inputs and its Ask. */
export function StepCard(props: StepCardProps): React.JSX.Element {
  const { step, onChange } = props
  const name = step.id || 'new step'
  return (
    <section aria-label={`Step ${name}`} className="space-y-2 rounded-lg border bg-card p-3">
      <header className="flex items-center gap-2">
        <span className="w-6 shrink-0 text-xs font-semibold text-muted-foreground tabular-nums">
          {props.number}
        </span>
        <Input
          aria-label="Short name"
          className="w-40 font-mono"
          placeholder="short-name"
          value={step.id}
          onChange={(event) => onChange({ id: kebab(event.target.value) })}
        />
        <NativeSelect
          aria-label="Type"
          className="w-36"
          value={step.type}
          onChange={(event) => onChange({ type: event.target.value as StepType })}
        >
          {(Object.keys(TYPE_NAMES) as StepType[])
            .filter((type) => !(props.inGroup && type === 'human'))
            .map((type) => (
              <option key={type} value={type}>
                {TYPE_NAMES[type]}
              </option>
            ))}
        </NativeSelect>
        <div className="ml-auto flex items-center gap-0.5">
          {props.actions}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Move ${name} up`}
            disabled={!props.canMoveUp}
            onClick={() => props.onMove(-1)}
          >
            <ArrowUp />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Move ${name} down`}
            disabled={!props.canMoveDown}
            onClick={() => props.onMove(1)}
          >
            <ArrowDown />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${name}`}
            onClick={props.onRemove}
          >
            <Trash2 />
          </Button>
        </div>
      </header>

      <TypeFields {...props} />

      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-muted-foreground">Reads</legend>
        {props.earlier.length === 0 ? (
          <p className="text-xs text-muted-foreground">No earlier steps.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {props.earlier.map((other) => (
              <CheckBox
                key={other.key}
                label={other.id || 'new step'}
                checked={step.inputs.includes(other.key)}
                onChange={(on) => onChange({ inputs: toggle(step.inputs, other.key, on) })}
              />
            ))}
          </div>
        )}
      </fieldset>

      <Field label="Ask">
        {(id) => (
          <Textarea
            id={id}
            className="min-h-12"
            placeholder="What do you want from this step?"
            value={step.ask}
            onChange={(event) => onChange({ ask: event.target.value })}
          />
        )}
      </Field>
    </section>
  )
}

function TypeFields({ step, sources, onChange }: StepCardProps): React.JSX.Element | null {
  switch (step.type) {
    case 'source':
      return (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-muted-foreground">Sources</legend>
          {sources.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No sources yet. Make one on the Sources tab.
            </p>
          )}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {sources.map((source) => (
              <CheckBox
                key={source.id}
                label={source.definition.title}
                detail={source.definition.description}
                checked={step.sources.includes(source.id)}
                onChange={(on) => onChange({ sources: toggle(step.sources, source.id, on) })}
              />
            ))}
          </div>
        </fieldset>
      )
    case 'agent':
      return (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <Field label="Prompt file">
              {(id) => (
                <Input
                  id={id}
                  className="font-mono"
                  value={step.prompt}
                  onChange={(event) => onChange({ prompt: event.target.value })}
                />
              )}
            </Field>
            <Field label="Model">
              {(id) => (
                <ModelSelect
                  id={id}
                  value={step.model}
                  empty="The routine's model"
                  onChange={(model) => onChange({ model })}
                />
              )}
            </Field>
            <Field label="Mode">
              {(id) => (
                <NativeSelect
                  id={id}
                  className="w-full"
                  value={step.mode}
                  onChange={(event) => onChange({ mode: event.target.value as FormStep['mode'] })}
                >
                  <option value="headless">Headless</option>
                  <option value="interactive">Interactive, in a herdr tab</option>
                </NativeSelect>
              )}
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <CheckBox
              label="Can write"
              detail="Off: it can only read. On: it gets every tool."
              checked={step.write}
              onChange={(write) => onChange({ write })}
            />
            {step.mode === 'interactive' && (
              <CheckBox
                label="Use Chrome"
                detail="The session gets Claude in Chrome."
                checked={step.browser}
                onChange={(browser) => onChange({ browser })}
              />
            )}
          </div>
          {!step.write && (
            <Field label="Extra read tools" hint="Comma-separated, e.g. mcp__jira__search">
              {(id) => (
                <Input
                  id={id}
                  className="font-mono"
                  value={step.tools}
                  onChange={(event) => onChange({ tools: event.target.value })}
                />
              )}
            </Field>
          )}
        </div>
      )
    case 'script':
      return (
        <div className="flex items-end gap-4">
          <Field label="Script file" className="w-56">
            {(id) => (
              <Input
                id={id}
                className="font-mono"
                value={step.run}
                onChange={(event) => onChange({ run: event.target.value })}
              />
            )}
          </Field>
          <CheckBox
            label="Can write"
            detail="Tells the report that it may change things."
            checked={step.write}
            onChange={(write) => onChange({ write })}
          />
        </div>
      )
    case 'human':
      return (
        <p className="text-xs text-muted-foreground">
          The run waits here. You approve what the step before wrote, and the next steps get only
          what you approved.
        </p>
      )
  }
}

export function ModelSelect({
  id,
  value,
  empty,
  onChange
}: {
  id: string
  value: string
  empty: string
  onChange: (model: string) => void
}): React.JSX.Element {
  const options = value && !MODELS.includes(value) ? [...MODELS, value] : MODELS
  return (
    <NativeSelect
      id={id}
      className="w-full"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{empty}</option>
      {options.map((model) => (
        <option key={model} value={model}>
          {model}
        </option>
      ))}
    </NativeSelect>
  )
}
