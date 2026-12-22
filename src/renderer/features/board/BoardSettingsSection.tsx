import { useId, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import type { BoardSettings, BoardSettingsPatch } from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { errorMessage } from '@renderer/lib/errors'
import { useBoardSnapshot } from './useBoardSnapshot'

/** Lists are one entry per line; numbers are checked when I save. */
interface Draft {
  enabled: boolean
  windowTitles: boolean
  watchedRepos: string
  privateSessionRepos: string
  journalFolder: string
  ticketPrefixes: string
  slackGroups: string
  slackToolPrefixes: string
  jiraToolPrefixes: string
  ignoreApps: string
  workApps: string
  ignoreTitlePatterns: string
  github: string
  slack: string
  jira: string
  foldSeconds: string
  focusSeconds: string
  awayMinutes: string
  chromePort: string
}

function toDraft(settings: BoardSettings): Draft {
  return {
    enabled: settings.enabled,
    windowTitles: settings.windowTitles,
    watchedRepos: settings.watchedRepos.join('\n'),
    privateSessionRepos: settings.privateSessionRepos.join('\n'),
    journalFolder: settings.journalFolder,
    ticketPrefixes: settings.ticketPrefixes.join(', '),
    slackGroups: settings.slackGroups.join(', '),
    slackToolPrefixes: settings.slackToolPrefixes.join('\n'),
    jiraToolPrefixes: settings.jiraToolPrefixes.join('\n'),
    ignoreApps: settings.ignoreApps.join('\n'),
    workApps: settings.workApps.join('\n'),
    ignoreTitlePatterns: settings.ignoreTitlePatterns.join('\n'),
    github: String(settings.pollMinutes.github),
    slack: String(settings.pollMinutes.slack),
    jira: String(settings.pollMinutes.jira),
    foldSeconds: String(settings.foldSeconds),
    focusSeconds: String(settings.focusSeconds),
    awayMinutes: String(settings.awayMinutes),
    chromePort: String(settings.chromePort)
  }
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

const NUMBERS = {
  github: { label: 'GitHub poll minutes', min: 1 },
  slack: { label: 'Slack poll minutes', min: 1 },
  jira: { label: 'Jira poll minutes', min: 1 },
  foldSeconds: { label: 'Short switch seconds', min: 0 },
  focusSeconds: { label: 'Focus seconds', min: 0 },
  awayMinutes: { label: 'Away minutes', min: 1 },
  chromePort: { label: 'Chrome port', min: 1024 }
} as const

type NumberField = keyof typeof NUMBERS

/** The changed fields, or the first problem found. */
function changes(saved: BoardSettings, draft: Draft): BoardSettingsPatch | string {
  const numbers = {} as Record<NumberField, number>
  for (const field of Object.keys(NUMBERS) as NumberField[]) {
    const value = Number(draft[field])
    if (!Number.isInteger(value) || value < NUMBERS[field].min || value > 65535) {
      return `${NUMBERS[field].label} must be a whole number of at least ${NUMBERS[field].min}.`
    }
    numbers[field] = value
  }
  const prefixes = draft.ticketPrefixes
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((prefix) => prefix.toUpperCase())
  const badPrefix = prefixes.find((prefix) => !/^[A-Z][A-Z0-9]{1,9}$/.test(prefix))
  if (badPrefix) return `"${badPrefix}" is not a ticket prefix, like ABC.`
  const groups = draft.slackGroups.split(/[\s,]+/).filter(Boolean)
  const badGroup = groups.find((group) => !/^S[A-Z0-9]+$/.test(group))
  if (badGroup) return `"${badGroup}" is not a Slack group id, like S012AB3CD.`
  const slackToolPrefixes = lines(draft.slackToolPrefixes)
  const jiraToolPrefixes = lines(draft.jiraToolPrefixes)
  const badToolPrefix = [...slackToolPrefixes, ...jiraToolPrefixes].find(
    (prefix) => !/^mcp__[\w-]+__$/.test(prefix)
  )
  if (badToolPrefix) return `"${badToolPrefix}" is not a tool name start, like mcp__atlassian__.`
  for (const pattern of lines(draft.ignoreTitlePatterns)) {
    try {
      new RegExp(pattern)
    } catch {
      return `"${pattern}" is not a valid pattern.`
    }
  }
  const next: Omit<BoardSettings, 'chromeToken' | 'paused'> = {
    enabled: draft.enabled,
    windowTitles: draft.windowTitles,
    watchedRepos: lines(draft.watchedRepos),
    privateSessionRepos: lines(draft.privateSessionRepos),
    journalFolder: draft.journalFolder.trim(),
    ticketPrefixes: [...new Set(prefixes)],
    slackGroups: [...new Set(groups)],
    slackToolPrefixes: [...new Set(slackToolPrefixes)],
    jiraToolPrefixes: [...new Set(jiraToolPrefixes)],
    ignoreApps: lines(draft.ignoreApps),
    workApps: lines(draft.workApps),
    ignoreTitlePatterns: lines(draft.ignoreTitlePatterns),
    pollMinutes: { github: numbers.github, slack: numbers.slack, jira: numbers.jira },
    foldSeconds: numbers.foldSeconds,
    focusSeconds: numbers.focusSeconds,
    awayMinutes: numbers.awayMinutes,
    chromePort: numbers.chromePort
  }
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(saved[key])) patch[key] = next[key]
  }
  return patch as BoardSettingsPatch
}

/** The Board's part of Settings. Saved in the Board's own database. */
export function BoardSettingsSection(): React.JSX.Element {
  const { snapshot, error, api } = useBoardSnapshot()
  const saved = snapshot?.health.state === 'error' ? undefined : snapshot?.settings

  return (
    <section aria-label="Board settings" className="max-w-xl space-y-3 px-4 pb-6">
      <h2 className="text-base font-semibold">Board</h2>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {snapshot?.health.state === 'error' && (
        <p role="alert" className="text-sm text-error">
          {snapshot.health.message ?? 'The Board could not start.'}
        </p>
      )}
      {!snapshot && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {saved && (
        <BoardSettingsForm
          // New saved settings (from here or anywhere) start a fresh draft; pausing is not one.
          key={JSON.stringify({ ...saved, paused: false })}
          saved={saved}
          save={(patch) => api.setSettings(patch)}
        />
      )}
    </section>
  )
}

function BoardSettingsForm({
  saved,
  save
}: {
  saved: BoardSettings
  save: (patch: BoardSettingsPatch) => Promise<BoardSettings>
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => toDraft(saved))
  const [problem, setProblem] = useState<string>()
  const [saving, setSaving] = useState(false)
  const result = changes(saved, draft)
  const dirty = typeof result === 'string' || Object.keys(result).length > 0
  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((current) => ({ ...current, [key]: value }))
    setProblem(undefined)
  }

  const send = async (patch: BoardSettingsPatch, done: string): Promise<void> => {
    setSaving(true)
    try {
      await save(patch)
      toast.success(done)
    } catch (cause) {
      setProblem(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (typeof result === 'string') setProblem(result)
        else void send(result, 'Board settings saved')
      }}
    >
      <Group title="Tracking">
        <Field
          label="Board"
          note="Watch my apps, branches, agents and asks, and keep the Board up to date."
        >
          {(id) => (
            <Switch
              id={id}
              checked={draft.enabled}
              onCheckedChange={(checked) => set('enabled', checked)}
            />
          )}
        </Field>
        <Field
          label="Window titles"
          note="Read the title of the window in front, to know the file or page I'm on. macOS asks for the Accessibility permission the first time: allow Daybreak in System Settings, Privacy & Security, Accessibility."
        >
          {(id) => (
            <Switch
              id={id}
              checked={draft.windowTitles}
              onCheckedChange={(checked) => set('windowTitles', checked)}
            />
          )}
        </Field>
        <Field
          label="Watched repos"
          note="One folder per line. The Board also finds repos by itself, from herdr and window titles."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              className="font-mono text-xs"
              placeholder="~/code/my-app"
              value={draft.watchedRepos}
              onChange={(event) => set('watchedRepos', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Private session repos"
          note="One folder per line. For Claude Code sessions working here, the Board's AI only sees the repo's name: no title, no messages, no branch or files."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              className="font-mono text-xs"
              placeholder="~/code/side-project"
              value={draft.privateSessionRepos}
              onChange={(event) => set('privateSessionRepos', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Journal folder"
          note="The folder of your daily notes in Markdown, as <Month>/<DD-MM-YY>.md. The bullets under # Daily Goals in today's note become cards in Today. Leave it empty if you don't keep a journal."
        >
          {(id) => (
            <Input
              id={id}
              className="font-mono text-xs"
              placeholder="~/Notes/Dailies"
              value={draft.journalFolder}
              onChange={(event) => set('journalFolder', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Ticket prefixes"
          note="Jira project keys, like ABC in ABC-123. Only these become ticket links, so text like UTF-8 doesn't. The Board also learns the ones of your Jira issues and branches."
        >
          {(id) => (
            <Input
              id={id}
              className="font-mono text-xs"
              placeholder="ABC, XYZ"
              value={draft.ticketPrefixes}
              onChange={(event) => set('ticketPrefixes', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Slack groups"
          note="Ids of the Slack groups you're in, like S012AB3CD, so a mention of your team can become a task. Slack shows a group mention as <@S…> in a message's raw text."
        >
          {(id) => (
            <Input
              id={id}
              className="font-mono text-xs"
              placeholder="S012AB3CD"
              value={draft.slackGroups}
              onChange={(event) => set('slackGroups', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Slack tools"
          note="One per line: the start of the Slack tool names in Claude Code (mcp__<server>__). The defaults cover the Slack plugin and the claude.ai connector."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              className="font-mono text-xs"
              value={draft.slackToolPrefixes}
              onChange={(event) => set('slackToolPrefixes', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Jira tools"
          note="One per line: the start of the Atlassian tool names in Claude Code (mcp__<server>__). The defaults cover a server added as atlassian, the Atlassian plugin and the claude.ai connector."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              className="font-mono text-xs"
              value={draft.jiraToolPrefixes}
              onChange={(event) => set('jiraToolPrefixes', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Work apps"
          note="One app id per line, e.g. com.tinyspeck.slackmacgap. Time in them that isn't on a task counts as work, not on a task. herdr always counts."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={4}
              className="font-mono text-xs"
              value={draft.workApps}
              onChange={(event) => set('workApps', event.target.value)}
            />
          )}
        </Field>
      </Group>

      <Group title="Privacy">
        <Field
          label="Ignored apps"
          note="One app id per line, e.g. com.apple.MobileSMS. Their time shows as Private, with no titles, and never reaches the AI."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={4}
              className="font-mono text-xs"
              value={draft.ignoreApps}
              onChange={(event) => set('ignoreApps', event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Ignored titles"
          note="One pattern per line. Window and tab titles that match show as Private."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              className="font-mono text-xs"
              placeholder="bank|salary"
              value={draft.ignoreTitlePatterns}
              onChange={(event) => set('ignoreTitlePatterns', event.target.value)}
            />
          )}
        </Field>
      </Group>

      <Group title="Timing">
        <Field label="Checks" note="How often to check each, in minutes, while I'm at the Mac.">
          {(id) => (
            <div className="flex flex-wrap gap-3">
              <NumberInput
                id={id}
                label="GitHub"
                value={draft.github}
                min={1}
                onChange={(v) => set('github', v)}
              />
              <NumberInput
                label="Slack"
                value={draft.slack}
                min={1}
                onChange={(v) => set('slack', v)}
              />
              <NumberInput
                label="Jira"
                value={draft.jira}
                min={1}
                onChange={(v) => set('jira', v)}
              />
            </div>
          )}
        </Field>
        <Field
          label="Short switch"
          note="Seconds. A switch shorter than this joins the time around it, so a quick look at Slack doesn't split a task."
        >
          {(id) => (
            <NumberInput
              id={id}
              value={draft.foldSeconds}
              min={0}
              onChange={(v) => set('foldSeconds', v)}
            />
          )}
        </Field>
        <Field label="Focus after" note="Seconds on something new before its card becomes Focused.">
          {(id) => (
            <NumberInput
              id={id}
              value={draft.focusSeconds}
              min={0}
              onChange={(v) => set('focusSeconds', v)}
            />
          )}
        </Field>
        <Field label="Away after" note="Minutes with no keyboard or mouse before I count as away.">
          {(id) => (
            <NumberInput
              id={id}
              value={draft.awayMinutes}
              min={1}
              onChange={(v) => set('awayMinutes', v)}
            />
          )}
        </Field>
      </Group>

      <ChromeGroup
        token={saved.chromeToken}
        port={draft.chromePort}
        onPort={(value) => set('chromePort', value)}
      />

      {problem && (
        <p role="alert" className="text-sm text-error">
          {problem}
        </p>
      )}
      <div className="flex gap-1.5">
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          Save Board settings
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!dirty || saving}
          onClick={() => {
            setDraft(toDraft(saved))
            setProblem(undefined)
          }}
        >
          Undo Board changes
        </Button>
      </div>
    </form>
  )
}

function ChromeGroup({
  token,
  port,
  onPort
}: {
  token: string
  port: string
  onPort: (value: string) => void
}): React.JSX.Element {
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(token)
      toast.success('Token copied')
    } catch (cause) {
      toast.error('Could not copy the token', { description: errorMessage(cause) })
    }
  }
  return (
    <Group title="Chrome">
      <Field
        label="Chrome token"
        note="The extension sends it with each tab change, so only it can talk to Daybreak."
      >
        {(id) =>
          token ? (
            <div className="flex gap-1.5">
              <Input id={id} readOnly className="font-mono text-xs" value={token} />
              <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
                <Copy />
                Copy
              </Button>
            </div>
          ) : (
            <p id={id} className="pt-1 text-sm text-muted-foreground">
              Daybreak makes the token the first time the Chrome input starts.
            </p>
          )
        }
      </Field>
      <Field
        label="Chrome port"
        note="Where Daybreak listens for the extension, on this Mac only. Change it in the extension too."
      >
        {(id) => <NumberInput id={id} value={port} min={1024} onChange={onPort} />}
      </Field>
      <div className="space-y-1 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">Load the extension</p>
        <ol className="list-decimal space-y-0.5 pl-4">
          <li>In Chrome, open chrome://extensions and turn on Developer mode.</li>
          <li>Click Load unpacked and pick the extensions/chrome folder of Daybreak.</li>
          <li>
            Open the extension&apos;s options, paste the token above, and click Save and test.
          </li>
        </ol>
        <p>Incognito windows are never sent.</p>
      </div>
    </Group>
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

function NumberInput({
  id,
  label,
  value,
  min,
  onChange
}: {
  id?: string
  label?: string
  value: string
  min: number
  onChange: (value: string) => void
}): React.JSX.Element {
  const ownId = useId()
  const input = (
    <Input
      id={id ?? ownId}
      type="number"
      min={min}
      className="w-20"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
  if (!label) return input
  return (
    <span className="flex items-center gap-1.5 text-sm">
      <label htmlFor={id ?? ownId}>{label}</label>
      {input}
    </span>
  )
}
