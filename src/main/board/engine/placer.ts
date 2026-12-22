import {
  BoardChanges,
  parseKey,
  type Card,
  type HerdrPaneInfo,
  type HerdrPlaceAnswer
} from '@shared/board'
import type { BoardStore } from '../store'
import { displayKey } from './reasonerContext'
import { shorten } from './text'

/** Only when I click before a background run picked a spot: then speed matters most. */
export const PLACER_MODEL = 'haiku'
/** Cards a background run is asked to place, so the prompt stays small. */
export const MAX_PLACED_PER_RUN = 15

/**
 * Where a new Claude pane for a card opens: beside the panes of `tabId`, or
 * in a new tab of the workspace when it is null.
 */
export interface HerdrPlace {
  workspaceId: string
  tabId: string | null
  cwd: string
}

export interface PlacerDeps {
  store: BoardStore
  panes(): HerdrPaneInfo[]
  /** One quick run; its answer's text. Throws when it fails. */
  run(prompt: string, model: string): Promise<string>
}

/**
 * Where a new Claude session for each open card would go in herdr. The
 * background runs pick spots for cards that wait for one, so the button opens
 * at once; a card still without one gets a quick run of its own on click.
 */
export class Placer {
  private readonly places = new Map<string, HerdrPlace>()

  constructor(private readonly deps: PlacerDeps) {}

  /** The card's spot if it still fits the panes open now. */
  placeOf(cardId: string): HerdrPlace | null {
    const place = this.places.get(cardId)
    return place && fits(place, this.deps.panes()) ? place : null
  }

  /** Open cards with no Claude session open in herdr and no spot yet. */
  waiting(): Card[] {
    const panes = this.deps.panes()
    if (panes.length === 0) return []
    return this.deps.store
      .openCards()
      .filter((card) => !card.isAsk && !openSession(card, panes) && !this.placeOf(card.id))
  }

  /**
   * The part of a background run's prompt that asks it to place the waiting
   * cards it knows (`refs`: ref → card id); null when none wait.
   */
  request(refs: Map<string, string>): string | null {
    const byId = new Map([...refs].map(([ref, id]) => [id, ref]))
    const cards = this.waiting()
      .flatMap((card): [string, Card][] => {
        const ref = byId.get(card.id)
        return ref ? [[ref, card]] : []
      })
      .slice(0, MAX_PLACED_PER_RUN)
    if (cards.length === 0) return null
    return `${placeSection(this.deps.store, cards, this.deps.panes())}
In your answer, give "places" too, one per card to place:
{"changes": [...], "places": [{"card": "c1", "workspace": "<workspace id>", "tab": "<tab id>" or null, "cwd": "<folder>"}]}
`
  }

  /** Keeps the spots that fit what is open now; `cards` maps the answer's refs to card ids. */
  accept(answers: HerdrPlaceAnswer[], cards: Map<string, string>): void {
    const panes = this.deps.panes()
    for (const answer of answers) {
      const cardId = cards.get(answer.card)
      const place = { workspaceId: answer.workspace, tabId: answer.tab, cwd: answer.cwd }
      if (cardId && fits(place, panes)) this.places.set(cardId, place)
    }
  }

  /** The card's spot, picked now when it has none. */
  async placeNow(card: Card): Promise<HerdrPlace> {
    const known = this.placeOf(card.id)
    if (known) return known
    const panes = this.deps.panes()
    if (panes.length === 0) throw new Error('herdr has no panes open')
    const prompt = `${placeSection(this.deps.store, [['c1', card]], panes)}
Answer with JSON only: {"changes": [], "places": [{"card": "c1", "workspace": "<workspace id>", "tab": "<tab id>" or null, "cwd": "<folder>"}]}
`
    const text = await this.deps.run(prompt, PLACER_MODEL)
    this.accept(placesIn(text), new Map([['c1', card.id]]))
    const place = this.placeOf(card.id)
    if (!place) throw new Error('The AI could not pick a place in herdr for this card')
    return place
  }
}

function placesIn(text: string): HerdrPlaceAnswer[] {
  try {
    const parsed = BoardChanges.safeParse(
      JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
    )
    return parsed.success ? parsed.data.places : []
  } catch {
    return []
  }
}

/** Whether one of the card's Claude or herdr links has Claude open in herdr now. */
export function openSession(card: Card, panes: HerdrPaneInfo[]): boolean {
  return card.links.some((key) => {
    const parsed = parseKey(key)
    if (parsed?.kind === 'claude-session')
      return panes.some((pane) => pane.agentSessionId === parsed.value)
    if (parsed?.kind === 'herdr-pane')
      return panes.some((pane) => pane.paneId === parsed.value && pane.agent === 'claude')
    return false
  })
}

/** The workspace and tab are open, and the folder is one already used in that workspace. */
function fits(place: HerdrPlace, panes: HerdrPaneInfo[]): boolean {
  const inWorkspace = panes.filter((pane) => pane.workspaceId === place.workspaceId)
  return (
    (place.tabId === null || inWorkspace.some((pane) => pane.tabId === place.tabId)) &&
    inWorkspace.some((pane) => pane.cwd === place.cwd)
  )
}

/** What a run needs to place `cards` (ref and card): the herdr layout and how to choose. */
export function placeSection(
  store: BoardStore,
  cards: [string, Card][],
  panes: HerdrPaneInfo[]
): string {
  const topics = new Map(
    store
      .topicsById(cards.flatMap(([, card]) => (card.topicId ? [card.topicId] : [])))
      .map((topic) => [topic.id, topic.name])
  )
  const list = cards.map(([ref, card]) => {
    const topic = card.topicId ? topics.get(card.topicId) : undefined
    const links = card.links
      .filter((key) => !key.startsWith('claude-session:') && !key.startsWith('herdr-pane:'))
      .slice(0, 8)
      .map((key) => shorten(displayKey(key), 90))
    return [
      `${ref} ${JSON.stringify(card.title)}`,
      topic ? ` topic "${topic}"` : '',
      links.length > 0 ? ` links: ${links.join(', ')}` : ''
    ].join('')
  })
  return `## Where a new Claude session would go
I can open a new Claude Code session for a card of my work board in my terminal (herdr: workspaces hold tabs,
tabs hold panes). For each card below, pick where it should open, in "places".
My workspaces are grouped by theme, and many share one repo folder, so go by what the
workspace and tab names say the work is about, then by the folder and branch.
- Pick the workspace whose theme fits the card best.
- Give "tab" only when the card is clearly the same work as that tab (same ticket, PR, branch
  or task): the session opens beside it. Otherwise "tab": null opens a new tab.
- "cwd" must be one of the folders listed in that workspace: the repo the card is about,
  or the workspace's usual folder.

herdr now:
${layoutLines(panes).join('\n')}

Cards to place:
${list.join('\n')}
`
}

function layoutLines(panes: HerdrPaneInfo[]): string[] {
  const workspaces = new Map<string, HerdrPaneInfo[]>()
  for (const pane of panes) {
    workspaces.set(pane.workspaceId, [...(workspaces.get(pane.workspaceId) ?? []), pane])
  }
  return [...workspaces].flatMap(([id, inside]) => {
    const tabs = new Map<string, HerdrPaneInfo[]>()
    for (const pane of inside) tabs.set(pane.tabId, [...(tabs.get(pane.tabId) ?? []), pane])
    return [
      `workspace ${id} ${JSON.stringify(inside[0].workspaceLabel ?? '')}`,
      ...[...tabs].map(([tabId, tabPanes]) => {
        const what = tabPanes.map((pane) =>
          [
            pane.cwd ? `folder ${pane.cwd}` : null,
            pane.branch ? `branch ${pane.branch}` : null,
            pane.paneLabel ? `pane "${pane.paneLabel}"` : null,
            pane.title ? `title "${shorten(pane.title, 60)}"` : null
          ]
            .filter(Boolean)
            .join(', ')
        )
        return `  tab ${tabId} ${JSON.stringify(tabPanes[0].tabLabel ?? '')}: ${what.join(' | ')}`
      })
    ]
  })
}
