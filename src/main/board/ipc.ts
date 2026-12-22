import {
  AddCardRequest,
  AnalyticsRequest,
  ApplyAskRequest,
  AskRequest,
  BoardDay,
  BoardSettingsPatch,
  CardRef,
  CloseTopicRequest,
  MergeTopicRequest,
  CreateTopicRequest,
  InspectRequest,
  LabelCardRequest,
  LabelTimeRequest,
  LinkRequest,
  LinkTimeRequest,
  SpanRef,
  OpenInHerdrRequest,
  OpenNewClaudeRequest,
  MoveCardRequest,
  PastDayRequest,
  PlaceCardRequest,
  RefreshRequest,
  RenameCardRequest,
  RenameTopicRequest,
  SetCardTopicRequest,
  UsageRequest
} from '@shared/board'
import { handle, type IpcMainLike } from '../ipc'
import type { BoardActions } from './actions'

/** Registers every `board:` channel. Requests come from the page, so each is checked first. */
export function registerBoardIpc(ipcMain: IpcMainLike, actions: BoardActions): void {
  handle(ipcMain, 'board:getSnapshot', (date) => actions.snapshot(BoardDay.parse(date)))
  handle(ipcMain, 'board:pastDay', (request) => actions.pastDay(PastDayRequest.parse(request)))
  handle(ipcMain, 'board:moveCard', (request) => actions.moveCard(MoveCardRequest.parse(request)))
  handle(ipcMain, 'board:placeCard', (request) =>
    actions.placeCard(PlaceCardRequest.parse(request))
  )
  handle(ipcMain, 'board:renameCard', (request) =>
    actions.renameCard(RenameCardRequest.parse(request))
  )
  handle(ipcMain, 'board:linkCard', (request) => actions.linkCard(LinkRequest.parse(request)))
  handle(ipcMain, 'board:unlinkCard', (request) => actions.unlinkCard(LinkRequest.parse(request)))
  handle(ipcMain, 'board:linkTime', (request) => actions.linkTime(LinkTimeRequest.parse(request)))
  handle(ipcMain, 'board:unlinkTime', (request) => actions.unlinkTime(SpanRef.parse(request)))
  handle(ipcMain, 'board:markAway', (request) => actions.markAway(SpanRef.parse(request)))
  handle(ipcMain, 'board:openInHerdr', (request) =>
    actions.openInHerdr(OpenInHerdrRequest.parse(request))
  )
  handle(ipcMain, 'board:openNewClaude', (request) =>
    actions.openNewClaude(OpenNewClaudeRequest.parse(request))
  )
  handle(ipcMain, 'board:labelCard', (request) =>
    actions.labelCard(LabelCardRequest.parse(request))
  )
  handle(ipcMain, 'board:markDone', (request) => actions.markDone(CardRef.parse(request).cardId))
  handle(ipcMain, 'board:sendToBottom', (request) =>
    actions.sendToBottom(CardRef.parse(request).cardId)
  )
  handle(ipcMain, 'board:keepAsk', (request) => actions.keepAsk(CardRef.parse(request).cardId))
  handle(ipcMain, 'board:dismissAsk', (request) =>
    actions.dismissAsk(CardRef.parse(request).cardId)
  )
  handle(ipcMain, 'board:addCard', (request) => actions.addCard(AddCardRequest.parse(request)))
  handle(ipcMain, 'board:createTopic', (request) =>
    actions.createTopic(CreateTopicRequest.parse(request))
  )
  handle(ipcMain, 'board:renameTopic', (request) =>
    actions.renameTopic(RenameTopicRequest.parse(request))
  )
  handle(ipcMain, 'board:closeTopic', (request) =>
    actions.closeTopic(CloseTopicRequest.parse(request))
  )
  handle(ipcMain, 'board:ask', (request) => actions.ask(AskRequest.parse(request)))
  handle(ipcMain, 'board:applyAsk', (request) => actions.applyAsk(ApplyAskRequest.parse(request)))
  handle(ipcMain, 'board:mergeTopic', (request) =>
    actions.mergeTopic(MergeTopicRequest.parse(request))
  )
  handle(ipcMain, 'board:setCardTopic', (request) =>
    actions.setCardTopic(SetCardTopicRequest.parse(request))
  )
  handle(ipcMain, 'board:setSettings', (patch) =>
    actions.setSettings(BoardSettingsPatch.parse(patch))
  )
  handle(ipcMain, 'board:pause', () => {
    actions.setSettings({ paused: true })
  })
  handle(ipcMain, 'board:resume', () => {
    actions.setSettings({ paused: false })
  })
  handle(ipcMain, 'board:refresh', (request) => {
    actions.refresh(RefreshRequest.parse(request).force)
  })
  handle(ipcMain, 'board:inspect', (request) =>
    actions.inspect(InspectRequest.parse(request).limit)
  )
  handle(ipcMain, 'board:labelTime', (request) =>
    actions.labelTime(LabelTimeRequest.parse(request))
  )
  handle(ipcMain, 'board:usage', (request) => actions.usage(UsageRequest.parse(request)))
  handle(ipcMain, 'board:analytics', (request) =>
    actions.analytics(AnalyticsRequest.parse(request))
  )
  handle(ipcMain, 'board:openInspector', () => actions.openInspector())
}
