import { type SessionRail } from '@/components/assistant-ui/session-rail-context'
import { useMemo } from 'react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The session rail's value: its Environment card and the context breakdown. */
export function useSessionRailValue({
  state,
  loadContextPanel,
  openSettings,
  runtimeConnection,
  pickFolder,
}: {
  state: AssistantUiThreadProps['state']
  loadContextPanel: AssistantUiThreadProps['loadContextPanel']
  openSettings: AssistantUiThreadProps['openSettings']
  runtimeConnection: AssistantUiThreadProps['runtimeConnection']
  pickFolder: AssistantUiThreadProps['pickFolder']
}) {
  // The rail's Environment card (F-9) and the composer popover's context breakdown (F-3), shown once the first message is sent.
  const railSessionId = state.snapshot?.sessionId ?? null
  const railMessageCount = state.snapshot?.messageCount ?? 0
  const sessionRail = useMemo<SessionRail>(() => ({
    sessionId: railSessionId,
    started: railMessageCount > 0,
    projectRoot: state.snapshot?.projectRoot,
    branch: state.snapshot?.projectBranch,
    refreshKey: `${railMessageCount}|${state.status}`,
    loadContextPanel: loadContextPanel && railSessionId ? () => loadContextPanel(railSessionId) : undefined,
    openSettings: openSettings ? section => void openSettings(section).catch(() => {}) : undefined,
    runtimeConnection,
    pickFolder,
  }), [
    railSessionId,
    railMessageCount,
    state.snapshot?.projectRoot,
    state.snapshot?.projectBranch,
    state.status,
    loadContextPanel,
    openSettings,
    runtimeConnection,
    pickFolder,
  ])
  return {
    railSessionId,
    sessionRail,
  }
}
