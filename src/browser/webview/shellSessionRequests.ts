import { type RefObject, type Dispatch, type SetStateAction } from 'react'
import { noteReusedSession } from './lastChoiceLaunch'
import type { GlobalDefaultMirror } from './globalDefaultSelection'
import type { SettingsBridge } from '../runtimeClient/settingsBridgeOverConnection'
import type { TranslateFn } from './i18n/translate'
import type { BrowserLlmCatalog, BrowserLlmSelection } from '../bridge/browserBridgeProtocol'
import type { SessionListChannel } from '../runtimeClient/sessionListChannel'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { writeGlobalDefault } from './globalDefaultSelection'
import { isSelectionEnabled } from './modelCatalog'
import { randomUuid } from '@/utils/randomUuid'
import type { NexusTaskDetail } from '../bridge/protocol/ui'
import type { ForkRetarget } from '../worker/sharedWorkerProtocol'
import type { ModsPressTopbarResult } from '../runtimeProtocol/modContributions'
import type { TurnFileChange } from '../../utils/turnDiffs'

export function createShellHandleReconnectNow(
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined,
) {
  return () => {
    void runtimeConnection?.().then(
      connection => connection.reconnectNow(),
      () => {
        // No connection to hurry — the overlay only shows over a live one.
      },
    )
  }
}
export function createShellHandlePressPluginItem(
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined,
) {
  return async (sessionId: string, id: string): Promise<ModsPressTopbarResult> => {
    if (!runtimeConnection) return { ok: false, reason: 'no-session' }
    const connection = await runtimeConnection()
    return connection.request<ModsPressTopbarResult>('mods.pressTopbar', { sessionId, id })
  }
}
export function createShellPickGlobalDefaultSelection(
  globalDefaultMirror: GlobalDefaultMirror,
  settingsBridgeRef: RefObject<SettingsBridge | undefined>,
) {
  return (selection: BrowserLlmSelection) => {
    globalDefaultMirror.pick(selection, () =>
      writeGlobalDefault(settingsBridgeRef.current, selection),
    )
  }
}
/**
 * A reused empty session starts on the global default (model + effort), like a
 * freshly minted one: its runtime may have saved the selection it booted with
 * before the user's last topbar pick, and a saved selection outranks the one a
 * reopen requests.
 */
export function createShellApplyDefaultToReusedSession(
  globalDefaultSelectionRef: RefObject<BrowserLlmSelection | null>,
  sharedModelCatalogRef: RefObject<BrowserLlmCatalog | null>,
  setModelSelectionForSession: (sessionId: string, selection: BrowserLlmSelection) => Promise<void>,
) {
  return (sessionId: string) => {
    const selection = globalDefaultSelectionRef.current
    // A disabled default would be refused by the runtime and leave the
    // session in an error state; the session keeps the model it has.
    if (!isSelectionEnabled(sharedModelCatalogRef.current, selection)) return
    void setModelSelectionForSession(sessionId, selection).catch(() => {})
  }
}
/** Asks whatever `target` holds whether a session's runtime is in use. */
export function createShellSessionInUse(
  target: RefObject<(sessionId: string) => boolean>,
) {
  return (sessionId: string): boolean => target.current(sessionId)
}
/** Calls whatever `target` holds when a reused session is reported. */
export function createShellForwardReusedSession(
  target: RefObject<(sessionId: string) => void>,
) {
  return (sessionId: string) => {
    noteReusedSession(sessionId)
    target.current(sessionId)
  }
}
export function createShellHandleRequestDelete(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (sessionId: string, requestId: string) => {
    sessionChannelRef.current?.request('session.delete', { sessionId, requestId })
  }
}
export function createShellHandleRequestRename(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (sessionId: string, title: string, requestId: string) => {
    sessionChannelRef.current?.request('session.rename', {
      sessionId,
      title,
      requestId,
    })
  }
}
export function createShellHandlePinThread(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (sessionId: string, pinned: boolean) => {
    sessionChannelRef.current?.request('session.pin', {
      sessionId,
      pinned,
      requestId: randomUuid(),
    })
  }
}
export function createShellHandleArchiveThread(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (sessionId: string, archived: boolean) => {
    sessionChannelRef.current?.request('session.archive', {
      sessionId,
      archived,
      requestId: randomUuid(),
    })
  }
}
export function createShellHandleRequestFork(
  ownForkRequestsRef: RefObject<Set<string>>,
  ownSideChatForksRef: RefObject<Map<string, string>>,
  sessionChannelRef: RefObject<SessionListChannel | null>,
  t: TranslateFn,
) {
  return (
    fromSessionId: string,
    cutUuid: string | undefined,
    requestId: string,
    sourceTitle?: string,
    keepCutMessage?: boolean,
    retarget?: ForkRetarget,
    sideChat?: { initialDraft?: string },
  ) => {
    ownForkRequestsRef.current.add(requestId)
    if (sideChat) ownSideChatForksRef.current.set(requestId, fromSessionId)
    sessionChannelRef.current?.request('session.fork', {
      fromSessionId,
      ...(cutUuid !== undefined ? { cutUuid } : {}),
      requestId,
      ...(retarget ? { retarget } : {}),
      ...(sideChat
        ? { sideChat: true, ...(sideChat.initialDraft ? { initialDraft: sideChat.initialDraft } : {}) }
        : {}),
      ...(keepCutMessage ? {} : { moveCutMessageToDraft: true }),
      ...(sourceTitle
        ? { title: t('session.forkTitle', { title: sourceTitle }) }
        : {}),
    })
  }
}
export function createShellHandleStopSubAgent(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (subAgentSessionId: string) => {
    sessionChannelRef.current?.request('task.stop', {
      sessionId: subAgentSessionId,
      requestId: randomUuid(),
    })
  }
}
export function createShellHandleResumeSubAgent(
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  return (subAgentSessionId: string, prompt: string) => {
    sessionChannelRef.current?.request('task.resume', {
      sessionId: subAgentSessionId,
      prompt,
      requestId: randomUuid(),
    })
  }
}
export function createShellHandleLoadSubAgentTranscript(
  sessionChannelRef: RefObject<SessionListChannel | null>,
  subAgentTranscriptWaitersRef: RefObject<Map<string, (detail: NexusTaskDetail | null) => void>>,
) {
  return (
    subAgentSessionId: string,
  ): Promise<NexusTaskDetail | null> => {
    const channel = sessionChannelRef.current
    if (!channel) return Promise.resolve(null)
    const requestId = randomUuid()
    return new Promise((resolve) => {
      const waiters = subAgentTranscriptWaitersRef.current
      // Safety net: resolve null if the worker never replies.
      const timer = window.setTimeout(() => {
        if (waiters.delete(requestId)) resolve(null)
      }, 10_000)
      // Wrap the resolver so the normal worker reply also CLEARS the safety-net
      // timer (otherwise it leaks a 10s timer + closure per detail open).
      waiters.set(requestId, (detail) => {
        window.clearTimeout(timer)
        resolve(detail)
      })
      channel.request('task.transcript', {
        sessionId: subAgentSessionId,
        requestId,
      })
    })
  }
}
export function createShellLoadAgentTurnDiffDetail(
  sessionChannelRef: RefObject<SessionListChannel | null>,
  agentTurnDiffWaitersRef: RefObject<Map<string, (files: TurnFileChange[] | null) => void>>,
) {
  return (taskId: string, turnIndex: number): Promise<TurnFileChange[] | null> => {
    const channel = sessionChannelRef.current
    if (!channel) return Promise.resolve(null)
    const requestId = randomUuid()
    return new Promise((resolve) => {
      const waiters = agentTurnDiffWaitersRef.current
      const timer = window.setTimeout(() => {
        if (waiters.delete(requestId)) resolve(null)
      }, 10_000)
      waiters.set(requestId, (files) => {
        window.clearTimeout(timer)
        resolve(files)
      })
      channel.request('task.turnDiff', { sessionId: taskId, requestId, turnIndex })
    })
  }
}
export function createShellHandleRewindFromMessage(
  pendingRewindRef: RefObject<Map<string, string>>,
  sessionChannelRef: RefObject<SessionListChannel | null>,
) {
  /** `moveCutMessageToDraft`: the copy ends before the cut prompt, which goes to its composer (Edit). */
  return (fromSessionId: string, cutUuid: string, moveCutMessageToDraft?: boolean) => {
    const requestId = randomUuid()
    pendingRewindRef.current.set(requestId, fromSessionId)
    sessionChannelRef.current?.request('session.fork', {
      fromSessionId,
      cutUuid,
      requestId,
      replacesSource: true,
      ...(moveCutMessageToDraft ? { moveCutMessageToDraft: true } : {}),
    })
  }
}
export function createShellHandlePendingQuestionsChange(
  setSessionsWithPendingQuestions: Dispatch<SetStateAction<ReadonlySet<string>>>,
) {
  return (sessionId: string, hasPending: boolean) => {
    setSessionsWithPendingQuestions(prev => {
      if (prev.has(sessionId) === hasPending) return prev
      const next = new Set(prev)
      if (hasPending) next.add(sessionId)
      else next.delete(sessionId)
      return next
    })
  }
}
