import { describe, expect, it } from 'vitest'
import { RoutineDefinition as LegacyRoutineDefinition } from './model'
import { ENTRY_ICONS, isEntryIcon } from './icons'
import { RoutineDefinition, SourceDefinition } from './pipeline'

const routine = {
  title: 'Nightly CI',
  description: 'A report on the nightly jobs.',
  schedule: { days: ['mon'], time: '09:30' },
  steps: [{ id: 'report', type: 'report' }]
}
const source = { title: 'GitHub', description: 'My PRs', period: 'day', tools: [] }

describe('the icon list', () => {
  it('has between 60 and 100 unique kebab-case names', () => {
    expect(ENTRY_ICONS.length).toBeGreaterThanOrEqual(60)
    expect(ENTRY_ICONS.length).toBeLessThanOrEqual(100)
    expect(new Set(ENTRY_ICONS).size).toBe(ENTRY_ICONS.length)
    for (const name of ENTRY_ICONS) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  it('knows its own names only', () => {
    expect(isEntryIcon('git-pull-request')).toBe(true)
    expect(isEntryIcon('not-an-icon')).toBe(false)
    expect(isEntryIcon(undefined)).toBe(false)
  })
})

describe('the icon field', () => {
  it('is optional: a file without one parses as before', () => {
    const parsed = RoutineDefinition.parse(routine)
    expect(parsed.icon).toBeUndefined()
    expect('icon' in parsed).toBe(false)
    expect(SourceDefinition.parse(source).icon).toBeUndefined()
  })

  it('reads a name from the list', () => {
    expect(RoutineDefinition.parse({ ...routine, icon: 'bug' }).icon).toBe('bug')
    expect(SourceDefinition.parse({ ...source, icon: 'database' }).icon).toBe('database')
  })

  it('keeps a name that is not on the list, so a hand edit still loads', () => {
    expect(RoutineDefinition.safeParse({ ...routine, icon: 'unicorn' }).data?.icon).toBe('unicorn')
    expect(SourceDefinition.safeParse({ ...source, icon: 'unicorn' }).data?.icon).toBe('unicorn')
  })

  it('drops a value that is not a name instead of failing the file', () => {
    for (const icon of [42, '', '  ', ['bug'], null]) {
      expect(RoutineDefinition.safeParse({ ...routine, icon }).data?.icon).toBeUndefined()
      expect(SourceDefinition.safeParse({ ...source, icon }).data?.icon).toBeUndefined()
    }
  })

  it('is in the old routine shape too, for the screens that still read it', () => {
    const legacy = LegacyRoutineDefinition.parse({
      ...routine,
      sources: [],
      output: 'report',
      icon: 'rocket'
    })
    expect(legacy.icon).toBe('rocket')
  })
})
