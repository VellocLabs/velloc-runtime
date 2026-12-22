import { useSessionModUi } from './mods/useSessionModUi'
import { useSessionProposals } from './proposalsView'
import { useSessionTurnBoard } from './turnBoardView'
import { useSessionComposerHint } from './composerHintView'
import { useSessionChapters } from './chaptersView'
import { useCan } from './useCan'
import { useMemo } from 'react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The session's mod UI, proposal cards, turn board, composer hint and chapter marks feeds. */
export function useThreadSessionFeeds({
  state,
  readOnly,
  threadSessionId,
  runtimeConnection,
  onOpenPluginSettings,
  modPanesDocked,
  sessionCardsDocked,
  sessionCardsPopoverOpen,
  onSessionCardsPopoverClose,
}: {
  state: AssistantUiThreadProps['state']
  readOnly: boolean
  threadSessionId: AssistantUiThreadProps['threadSessionId']
  runtimeConnection: AssistantUiThreadProps['runtimeConnection']
  onOpenPluginSettings: AssistantUiThreadProps['onOpenPluginSettings']
  modPanesDocked: AssistantUiThreadProps['modPanesDocked']
  sessionCardsDocked: AssistantUiThreadProps['sessionCardsDocked']
  sessionCardsPopoverOpen: AssistantUiThreadProps['sessionCardsPopoverOpen']
  onSessionCardsPopoverClose: AssistantUiThreadProps['onSessionCardsPopoverClose']
}) {
  // The mods' UI for THIS session (F-25): `mods/ui/<sessionId>`'s lines and
  // panes, who each plugin is (`mods/state`, for the card on its icon above
  // the prompt), and the icon's jump to the Plugins page.
  const canListMods = useCan('mods', 'list')
  const modSessionId = state.snapshot?.sessionId
  // The session's child-session proposal cards (F-36).
  const canAnswerProposals = useCan('proposals', 'start') && !readOnly
  const sessionProposals = useSessionProposals(runtimeConnection, modSessionId, canAnswerProposals)
  // The session's step list and closing box (F-41); a read-only thread shows them without replies.
  const sessionTurnBoard = useSessionTurnBoard(runtimeConnection, modSessionId, !readOnly)
  // The session's suggested next message for the empty composer (F-46).
  const sessionComposerHint = useSessionComposerHint(runtimeConnection, modSessionId, !readOnly)
  // The session's chapter marks (F-37); a read-only thread shows them too.
  const canMarkChapters = useCan('chapters', 'mark') && !readOnly
  const sessionChapters = useSessionChapters(
    runtimeConnection,
    modSessionId ?? threadSessionId,
    canMarkChapters,
  )
  const modUi = useSessionModUi(runtimeConnection, modSessionId, {
    canListMods,
    onOpenPluginSettings,
    panesDocked: modPanesDocked,
  })
  const sessionCardsPopover = useMemo(
    () => ({
      docked: !!sessionCardsDocked,
      open: !!sessionCardsPopoverOpen,
      onClose: onSessionCardsPopoverClose ?? (() => {}),
    }),
    [sessionCardsDocked, sessionCardsPopoverOpen, onSessionCardsPopoverClose],
  )
  return {
    modSessionId,
    sessionProposals,
    sessionTurnBoard,
    sessionComposerHint,
    sessionChapters,
    modUi,
    sessionCardsPopover,
  }
}
