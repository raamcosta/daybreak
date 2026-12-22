import { parseBranchKey, parseKey, placeName, type Card, type LinkInfo } from '@shared/board'
import type { BoardStore } from './store'

/**
 * What a new Claude session for the card starts with in its input: the card
 * and everything linked to it, for me to add what I want done and send.
 */
export function cardDraft(store: BoardStore, card: Card, infos: LinkInfo[]): string {
  const info = new Map(infos.map((each) => [each.key, each]))
  const topic = card.topicId ? store.topicsById([card.topicId])[0]?.name : undefined
  const links = card.links.flatMap((key) => {
    const line = linkLine(key, info.get(key))
    return line ? [`- ${line}`] : []
  })
  return [
    `About my Daybreak board card "${card.title}"`,
    `- Where: ${placeName(card.column, card.lane)}${topic ? `, topic "${topic}"` : ''}${card.label ? `, ${card.label}` : ''}`,
    ...(links.length > 0 ? ['', 'Linked to it:', ...links] : []),
    '',
    ''
  ].join('\n')
}

function linkLine(key: string, info: LinkInfo | undefined): string | null {
  const parsed = parseKey(key)
  if (!parsed) return null
  const about = [info?.title, info?.state].filter(Boolean).join(', ')
  const tail = about ? ` (${about})` : ''
  switch (parsed.kind) {
    case 'pr':
      return `PR ${parsed.value}${tail}`
    case 'ticket':
      return `Jira ${parsed.value}${info?.url ? ` ${info.url}` : ''}${tail}`
    case 'slack': {
      const quote = info?.quote
      const said = quote ? `: ${quote.author} wrote "${quote.text.split('\n')[0]}"` : ''
      return `Slack ${parsed.value}${info?.title ? ` in ${info.title}` : ''}${said}`
    }
    case 'branch': {
      const branch = parseBranchKey(key)
      return branch ? `Branch ${branch.branch} in ${branch.repoPath}` : null
    }
    case 'claude-session':
      return `Earlier Claude session ${parsed.value}${info?.title ? ` ("${info.title}")` : ''}`
    case 'meeting':
      return `Meeting ${parsed.value}`
    case 'url':
      return parsed.value
    default:
      return null
  }
}
