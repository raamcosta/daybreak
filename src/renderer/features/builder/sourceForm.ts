import { SourceDefinition } from '@shared/pipeline'
import { kebab } from './routineForm'

/** The source form as plain data. */
export interface SourceForm {
  isNew: boolean
  id: string
  /** A new source's id follows its title until I change it. */
  idFollowsTitle: boolean
  title: string
  description: string
  /** Empty: the default icon. A name not on the list is kept as it is. */
  icon: string
  reuse: SourceDefinition['reuse']
  kind: SourceDefinition['kind']
  /** Empty: the source model from Settings. */
  model: string
  /** Comma-separated read tools. */
  tools: string
  ask: string
}

export function newSourceForm(): SourceForm {
  return {
    isNew: true,
    id: '',
    idFollowsTitle: true,
    title: '',
    description: '',
    icon: '',
    reuse: 'period',
    kind: 'prompt',
    model: '',
    tools: '',
    ask: ''
  }
}

export function sourceFormFrom(id: string, definition: SourceDefinition): SourceForm {
  return {
    isNew: false,
    id,
    idFollowsTitle: false,
    title: definition.title,
    description: definition.description,
    icon: definition.icon ?? '',
    reuse: definition.reuse,
    kind: definition.kind,
    model: definition.model ?? '',
    tools: definition.tools.join(', '),
    ask: definition.ask ?? ''
  }
}

/** Sets the title, and the id with it while the id follows the title. */
export function withTitle(form: SourceForm, title: string): SourceForm {
  const follows = form.isNew && form.idFollowsTitle
  return { ...form, title, ...(follows ? { id: kebab(title).replace(/-+$/, '') } : {}) }
}

export function toSourceDefinition(form: SourceForm): SourceDefinition {
  const prompt = form.kind === 'prompt'
  return {
    title: form.title.trim(),
    description: form.description.trim(),
    icon: form.icon.trim() || undefined,
    reuse: form.reuse,
    kind: form.kind,
    // run.sh doesn't use Claude, so a model and tools would mean nothing.
    model: prompt ? form.model.trim() || undefined : undefined,
    tools: prompt ? splitList(form.tools) : [],
    ask: form.ask.trim() || undefined
  }
}

function splitList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

/** What must be fixed before the form can be saved, in plain words. */
export function sourceFormProblems(form: SourceForm, takenIds: ReadonlySet<string>): string[] {
  const problems: string[] = []
  if (!form.title.trim()) problems.push('Give the source a title.')
  if (!form.description.trim()) problems.push('Say in one line what data the source collects.')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(form.id)) {
    problems.push('The source id must be kebab-case, e.g. "slack-mentions".')
  } else if (form.isNew && takenIds.has(form.id)) {
    problems.push(`A source with the id "${form.id}" already exists.`)
  }
  const parsed = SourceDefinition.safeParse(toSourceDefinition(form))
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(
        issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message
      )
    }
  }
  return problems
}
