import { useEffect, useMemo, useRef } from 'react'
import { hasA2uiBlockInRecentRows, hasA2uiContent } from './a2ui/hasA2uiSurface'
import { useAppBoard } from './apps/appSurfaceView'
import { setAwaitingApp as setA2uiAwaitingApp } from './a2ui/a2uiPaneBus'
import { hasGenerativeToolParts } from './generativeToolParts'
import type { useThreadTranscriptMessages } from './useThreadTranscriptMessages'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** Whether the thread loads the generative tool UIs and the A2UI surface host, and the session's app board. */
export function useThreadSurfaceLoading({
  state,
  messages,
  runtimeConnection,
  activeTemplateType,
}: {
  state: AssistantUiThreadProps['state']
  messages: ReturnType<typeof useThreadTranscriptMessages>
  runtimeConnection: AssistantUiThreadProps['runtimeConnection']
  activeTemplateType: string | undefined
}) {
  const shouldLoadGenerativeToolUIs = useMemo(
    () => hasGenerativeToolParts(messages),
    [messages],
  )
  // A block the model is writing loads the host too, so its surface draws as it
  // streams; once loaded the host stays for the session (it owns the surfaces).
  const a2uiLoadedRef = useRef<{ sessionId: string | undefined; loaded: boolean }>({ sessionId: undefined, loaded: false })
  if (a2uiLoadedRef.current.sessionId !== state.snapshot?.sessionId) {
    a2uiLoadedRef.current = { sessionId: state.snapshot?.sessionId, loaded: false }
  }
  const a2uiInTranscript = useMemo(
    () => hasA2uiContent(state.transcriptMessages),
    [state.transcriptMessages],
  )
  const appBoard = useAppBoard(runtimeConnection, state.snapshot?.sessionId, activeTemplateType)
  const awaitingAppSessionId = appBoard !== undefined && appBoard.state === null && !appBoard.readPage ? state.snapshot?.sessionId : undefined
  useEffect(() => {
    if (awaitingAppSessionId === undefined) return
    setA2uiAwaitingApp(awaitingAppSessionId, true)
    return () => setA2uiAwaitingApp(awaitingAppSessionId, false)
  }, [awaitingAppSessionId])
  const shouldLoadA2uiSurfaces =
    a2uiLoadedRef.current.loaded ||
    appBoard !== undefined ||
    a2uiInTranscript ||
    hasA2uiBlockInRecentRows(messages as readonly { role?: unknown; content?: unknown }[])
  a2uiLoadedRef.current.loaded = shouldLoadA2uiSurfaces
  return {
    shouldLoadGenerativeToolUIs,
    appBoard,
    shouldLoadA2uiSurfaces,
  }
}
