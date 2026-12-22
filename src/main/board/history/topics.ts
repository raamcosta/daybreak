import type { DecisionChange, TopicDecisionOp } from '@shared/board'
import { Goals } from '../engine/goals'
import {
  passesLocks,
  type BoardStore,
  type ChangeBy,
  type ChangeResult,
  type TopicResult
} from '../store'

type TopicChange = Extract<DecisionChange, { op: TopicDecisionOp }>

/**
 * Applies a change to a topic itself, by me or Claude. The live Board, the
 * reasoner and a replay all come here, so a replayed day ends up with the
 * same topics under the same ids.
 */
export function applyTopicChange(
  store: BoardStore,
  topicId: string,
  change: TopicChange,
  by: ChangeBy
): TopicResult {
  switch (change.op) {
    case 'topicCreate': {
      const existing = store.getTopic(topicId)
      if (existing) return { ok: true, topic: existing }
      return { ok: true, topic: store.createTopic({ id: topicId, name: change.name }, by) }
    }
    case 'topicRename':
      return store.renameTopic(topicId, change.name, by)
    case 'topicClose':
      return store.setTopicClosed(topicId, true, by)
    case 'topicReopen':
      return store.setTopicClosed(topicId, false, by)
  }
}

/**
 * A journal goal's own card becomes a topic: the goal maps to the topic from
 * now on, and the card leaves the board. Only a goal's own card can, and
 * Claude can't do it to a card I locked anything of.
 */
export function goalCardToTopic(
  store: BoardStore,
  cardId: string,
  topicId: string,
  by: ChangeBy
): ChangeResult {
  const card = store.getCard(cardId)
  if (!card || !store.getTopic(topicId)) return { ok: false, refused: 'missing' }
  const locked = Object.values(card.locks).some(Boolean)
  if (!passesLocks(by) && locked) return { ok: false, refused: 'locked' }
  if (!Goals.goalBecameTopic(store, cardId, topicId)) return { ok: false, refused: 'missing' }
  return store.dismissCard(cardId, { ...by, fact: true })
}
