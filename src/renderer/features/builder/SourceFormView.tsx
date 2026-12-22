import { Input } from '@renderer/components/ui/input'
import { Textarea } from '@renderer/components/ui/textarea'
import { Choice, Field, FormSidebar } from './formFields'
import { IconPicker } from './IconPicker'
import { kebab } from './routineForm'
import { withTitle, type SourceForm } from './sourceForm'
import { ModelSelect } from './StepCard'

export interface SourceFormViewProps {
  form: SourceForm
  problems: string[]
  busy: boolean
  /** "Saved", or what went wrong on the last submit. */
  status?: string
  onChange: (form: SourceForm) => void
  onSubmit: (askClaude: boolean) => void
}

/** The source form, with the problems and the submit buttons next to it. */
export function SourceFormView(props: SourceFormViewProps): React.JSX.Element {
  const { form, onChange } = props
  const set = (patch: Partial<SourceForm>): void => onChange({ ...form, ...patch })
  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="Source" className="min-w-0 flex-1 space-y-3 overflow-y-auto p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Title">
            {(id) => (
              <div className="flex gap-1.5">
                <IconPicker kind="source" value={form.icon} onChange={(icon) => set({ icon })} />
                <Input
                  id={id}
                  value={form.title}
                  onChange={(event) => onChange(withTitle(form, event.target.value))}
                />
              </div>
            )}
          </Field>
          <Field
            label="Source id"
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
              placeholder="What data it collects, in one line. Routines pick sources by this."
              value={form.description}
              onChange={(event) => set({ description: event.target.value })}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Choice
            label="What it collects"
            value={form.reuse}
            options={[
              {
                value: 'period',
                label: 'One day',
                detail: 'Collects the day a routine asks for. Saved, and every routine reuses it.'
              },
              {
                value: 'never',
                label: 'What is true now',
                detail: 'Runs again on every routine run, for things like open PRs.'
              }
            ]}
            onChange={(value) => set({ reuse: value })}
          />
          <Choice
            label="Kind"
            value={form.kind}
            options={[
              { value: 'prompt', label: 'Prompt', detail: 'The AI collects the data.' },
              { value: 'script', label: 'Script', detail: 'run.sh prints the data.' }
            ]}
            onChange={(value) => set({ kind: value })}
          />
        </div>
        {form.kind === 'prompt' && (
          <div className="grid grid-cols-3 gap-3">
            <Field label="Model">
              {(id) => (
                <ModelSelect
                  id={id}
                  value={form.model}
                  empty="From Settings"
                  onChange={(model) => set({ model })}
                />
              )}
            </Field>
            <Field
              label="Read tools"
              className="col-span-2"
              hint="MCP tool names, comma-separated, e.g. mcp__slack__search. A * at the end matches a prefix."
            >
              {(id) => (
                <Input
                  id={id}
                  className="font-mono"
                  value={form.tools}
                  onChange={(event) => set({ tools: event.target.value })}
                />
              )}
            </Field>
          </div>
        )}
        <Field label="Ask">
          {(id) => (
            <Textarea
              id={id}
              className="min-h-20"
              placeholder="What data should this source collect?"
              value={form.ask}
              onChange={(event) => set({ ask: event.target.value })}
            />
          )}
        </Field>
      </section>
      <FormSidebar
        problems={props.problems}
        busy={props.busy}
        status={props.status}
        hint={
          form.kind === 'prompt'
            ? 'When the source is new, its Ask or kind changed, or its prompt is empty, Save opens a chat with the AI to write it.'
            : 'When the source is new, its Ask or kind changed, or run.sh is missing, Save opens a chat with the AI to write it.'
        }
        onSubmit={props.onSubmit}
      />
    </div>
  )
}
