import { useEffect, useId, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { HerdrBackend, type Settings, type SettingsPatch } from '@shared/settings'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { NativeSelect } from '@renderer/components/ui/native-select'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { BoardSettingsSection } from '@renderer/features/board/BoardSettingsSection'
import { errorMessage } from '@renderer/lib/errors'

const MODELS = ['opus', 'sonnet', 'haiku']

/** Text fields keep what I type; numbers are checked when I save. */
type Draft = Omit<
  Settings,
  'maxConcurrentRuns' | 'deadlineLeadMinutes' | 'workspaceFolders' | 't3Projects'
> & {
  maxConcurrentRuns: string
  deadlineLeadMinutes: string
  /** One `workspace = folder` per line. */
  workspaceFolders: string
  /** One folder per line. */
  t3Projects: string
}

function toDraft(settings: Settings): Draft {
  return {
    ...settings,
    maxConcurrentRuns: String(settings.maxConcurrentRuns),
    deadlineLeadMinutes: String(settings.deadlineLeadMinutes),
    workspaceFolders: Object.entries(settings.workspaceFolders)
      .map(([workspace, folder]) => `${workspace} = ${folder}`)
      .join('\n'),
    t3Projects: settings.t3Projects.join('\n')
  }
}

/** Lines without a `=`, or with an empty side, are left out. */
function parseWorkspaceFolders(text: string): Record<string, string> {
  const folders: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    const workspace = line.slice(0, at).trim()
    const folder = line.slice(at + 1).trim()
    if (at > 0 && workspace && folder) folders[workspace] = folder
  }
  return folders
}

/** Only the fields that differ from the saved settings. */
function changes(saved: Settings, draft: Draft): SettingsPatch {
  const next: Settings = {
    ...draft,
    terminalApp: draft.terminalApp.trim(),
    herdrWorkspace: draft.herdrWorkspace.trim(),
    maxConcurrentRuns: Number(draft.maxConcurrentRuns),
    deadlineLeadMinutes: Number(draft.deadlineLeadMinutes),
    workspaceFolders: parseWorkspaceFolders(draft.workspaceFolders),
    t3Projects: draft.t3Projects
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  }
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(next) as (keyof Settings)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(saved[key])) patch[key] = next[key]
  }
  return patch as SettingsPatch
}

/** App settings, saved in the routines folder. Every change applies right away. */
export function SettingsScreen(): React.JSX.Element {
  const [saved, setSaved] = useState<Settings>()
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [routinesFolder, setRoutinesFolder] = useState<string>()

  useEffect(() => {
    window.daybreak.invoke('settings:get').then(
      (settings) => {
        setSaved(settings)
        setDraft(toDraft(settings))
      },
      (e: unknown) => setError(errorMessage(e))
    )
    window.daybreak.invoke('routines:folder').then(setRoutinesFolder, () => {})
  }, [])

  const patch = saved && draft ? changes(saved, draft) : {}
  const dirty = Object.keys(patch).length > 0
  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void =>
    setDraft((current) => current && { ...current, [key]: value })

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(undefined)
    try {
      const next = await window.daybreak.invoke('settings:update', patch)
      setSaved(next)
      setDraft(toDraft(next))
      toast.success('Settings saved')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label="Settings" className="h-full overflow-y-auto">
      <form
        className="max-w-xl space-y-5 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <p className="text-sm text-muted-foreground">
          Saved in <code className="font-mono text-xs">.daybreak/settings.json</code> in the
          routines folder. Changes apply right away.
        </p>
        {!draft && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
        {draft && (
          <>
            <Group title="Runs">
              <Field
                label="Runs at a time"
                note="How many AI runs go at once. More finishes sooner but uses the limit faster."
              >
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={1}
                    max={8}
                    className="w-20"
                    value={draft.maxConcurrentRuns}
                    onChange={(e) => set('maxConcurrentRuns', e.target.value)}
                  />
                )}
              </Field>
              <Field label="Source model" note="For sources whose source.md names no model.">
                {(id) => (
                  <ModelSelect
                    id={id}
                    value={draft.sourceModel}
                    onChange={(v) => set('sourceModel', v)}
                  />
                )}
              </Field>
              <Field
                label="Plan model"
                note="For plan, execute and retro runs of routines whose routine.md names no model."
              >
                {(id) => (
                  <ModelSelect
                    id={id}
                    value={draft.planModel}
                    onChange={(v) => set('planModel', v)}
                  />
                )}
              </Field>
              <Field label="Deadline notice" note="Minutes before an item's deadline to notify me.">
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={0}
                    max={240}
                    className="w-20"
                    value={draft.deadlineLeadMinutes}
                    onChange={(e) => set('deadlineLeadMinutes', e.target.value)}
                  />
                )}
              </Field>
            </Group>
            <Group title="Terminal">
              <Field label="Terminal app" note='The app "Open in terminal" brings to the front.'>
                {(id) => (
                  <Input
                    id={id}
                    className="w-48"
                    value={draft.terminalApp}
                    onChange={(e) => set('terminalApp', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Which herdr"
                note="The herdr that Daybreak opens tabs in and listens to."
              >
                {(id) => (
                  <NativeSelect
                    id={id}
                    className="w-36"
                    value={draft.herdrBackend}
                    onChange={(e) => set('herdrBackend', HerdrBackend.parse(e.target.value))}
                  >
                    <option value="tui">herdr TUI</option>
                    <option value="app">Herdr app</option>
                  </NativeSelect>
                )}
              </Field>
              <Field
                label="herdr workspace"
                note="For the builder, and for routines whose routine.md names no workspace."
              >
                {(id) => (
                  <Input
                    id={id}
                    className="w-48"
                    value={draft.herdrWorkspace}
                    onChange={(e) => set('herdrWorkspace', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Workspace folders"
                note="One per line, e.g. app = ~/code/my-app. New tabs in that workspace open there, and the AI can use the folder."
              >
                {(id) => (
                  <Textarea
                    id={id}
                    rows={3}
                    className="font-mono text-xs"
                    placeholder="app = ~/code/my-app"
                    value={draft.workspaceFolders}
                    onChange={(e) => set('workspaceFolders', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="T3 projects"
                note="Folders T3 Code owns, one per line. The Board shows their threads, and new Claude work there starts as a T3 thread. Routines still open in herdr."
              >
                {(id) => (
                  <Textarea
                    id={id}
                    rows={2}
                    className="font-mono text-xs"
                    placeholder="~/code/my-app"
                    value={draft.t3Projects}
                    onChange={(e) => set('t3Projects', e.target.value)}
                  />
                )}
              </Field>
            </Group>
            <Group title="App">
              {routinesFolder && (
                <Field
                  label="Routines folder"
                  note="Routines, sources, their data and these settings. It is a git repo: saving a routine commits it."
                >
                  {(id) => (
                    <div className="flex items-center gap-2">
                      <code id={id} className="truncate font-mono text-xs">
                        {routinesFolder}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void window.daybreak
                            .invoke('shell:openPath', routinesFolder)
                            .catch((e: unknown) => toast.error(errorMessage(e)))
                        }
                      >
                        Show routines folder
                      </Button>
                    </div>
                  )}
                </Field>
              )}
              <Field
                label="Open at login"
                note="Start Daybreak when I log in to the Mac. Only the installed app can do this."
              >
                {(id) => (
                  <Switch
                    id={id}
                    checked={draft.openAtLogin}
                    onCheckedChange={(checked) => set('openAtLogin', checked)}
                  />
                )}
              </Field>
            </Group>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        {draft && (
          <div className="flex gap-1.5">
            <Button type="submit" size="sm" disabled={!dirty || saving}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!dirty || saving}
              onClick={() => saved && setDraft(toDraft(saved))}
            >
              Undo changes
            </Button>
          </div>
        )}
      </form>
      <BoardSettingsSection />
    </section>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }): React.JSX.Element {
  return (
    <fieldset className="space-y-3 rounded-lg border px-3 pt-1 pb-3">
      <legend className="px-1 text-xs font-medium text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  )
}

function Field({
  label,
  note,
  children
}: {
  label: string
  note: string
  children: (id: string) => ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <div className="grid grid-cols-[9rem_1fr] items-start gap-x-3">
      <label htmlFor={id} className="pt-1 text-sm font-medium">
        {label}
      </label>
      <div className="space-y-1">
        {children(id)}
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
    </div>
  )
}

function ModelSelect({
  id,
  value,
  onChange
}: {
  id: string
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const options = MODELS.includes(value) ? MODELS : [value, ...MODELS]
  return (
    <NativeSelect id={id} className="w-36" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((model) => (
        <option key={model} value={model}>
          {model}
        </option>
      ))}
    </NativeSelect>
  )
}
