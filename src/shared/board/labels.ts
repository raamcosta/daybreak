import { z } from 'zod'

/**
 * What kind of work a card is, so time can be summed per kind. One label per
 * card: then every minute counts once. Change the list here; ids are stored,
 * so rename a label's name freely but keep its id.
 */
export const CARD_LABELS = [
  'development',
  'code-review',
  'meeting',
  'discussion',
  'support',
  'planning',
  'docs',
  'learning',
  'tooling',
  'admin'
] as const

export const CardLabel = z.enum(CARD_LABELS)
export type CardLabel = z.infer<typeof CardLabel>

export const LABEL_NAMES: Record<CardLabel, string> = {
  development: 'Development',
  'code-review': 'Code review',
  meeting: 'Meeting',
  discussion: 'Discussion',
  support: 'Support',
  planning: 'Planning',
  docs: 'Docs',
  learning: 'Learning',
  tooling: 'Tooling',
  admin: 'Admin'
}

/** For the reasoner's prompt: what each label is for. */
export const LABEL_MEANINGS: Record<CardLabel, string> = {
  development:
    'building or changing code: my own branches, PRs, tickets and agents, and debugging my own work',
  'code-review': "reviewing someone else's pull request",
  meeting: 'a call or meeting, in Teams or from the calendar',
  discussion: 'talking it through in Slack or chat, answering questions and asks',
  support:
    'helping someone else: troubleshooting their problem, answering support questions, release or support duty',
  planning: 'tickets, estimates, roadmaps, design sketches, deciding what to do',
  docs: 'writing or updating documentation, release notes, guides',
  learning: 'reading, researching, courses, exploring something new',
  tooling:
    'making my own way of working better, not the work itself: Daybreak, my scripts, terminal, herdr and Claude setup, automations',
  admin: 'accounts, settings, email, forms, chores that are none of the above'
}

/**
 * Time under one label. `unlabelled`: on a card with no label yet. `work-no-card`:
 * not linked to a card, but in a work app. `no-card`: not linked, and in nothing known as work.
 */
export const LabelTimeKey = z.union([CardLabel, z.enum(['unlabelled', 'work-no-card', 'no-card'])])
export type LabelTimeKey = z.infer<typeof LabelTimeKey>
export const LabelTime = z.object({ label: LabelTimeKey, ms: z.number() })
export type LabelTime = z.infer<typeof LabelTime>
