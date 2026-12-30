/**
 * What a session still needs before its messages can go out, as the thread
 * shows it under the composer (F-17): first a model, then, for a session that
 * works in one, a folder. The steps guide a person who has neither a model nor
 * a project folder; anyone else is told what is missing by a refused send alone.
 */
import { createContext, useCallback, useEffect, useMemo, useState } from 'react'

import { useUnsavedEditsGate } from '../../glic/unsavedEditsGate'
import { basenameRuntimePath } from '../../utils/runtimePaths'
import type { AgentRuntimeWorkerSnapshot } from '../worker/workerProtocol'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'
import { modelStanding } from './composerSendGate'
import { requestConnect, type ConnectWay } from './connectModel'
import { countUsedSessions, offersSuggestions, stepsShown, useGettingStarted, useStepsAsked } from './gettingStarted'
import { useHasProjectFolder } from './knownProjectFolders'
import { newFolderMaker, type NewFolderMaker } from './newFolderMaker'
import { useCapabilities } from './useCan'

export type SessionSetupStep = 'model' | 'folder'

export type ModelSetupStep = {
  /** The provider connected since this thread asked for one. Null while none is usable. */
  connected: string | null
  /** Opens the settings on one way to connect a model. Absent → not offered on this client. */
  connect?: (way: ConnectWay | null, providerId?: string) => void
}

/** The folder step of one session. Contract: every action is bound to that session, never to the one on screen. */
export type FolderSetupStep = {
  /** The session is a Code session, which the row names. */
  isCode: boolean
  /** The name of the folder the session works in. Null while it has none. */
  bound: string | null
  /** The choice being made: the buttons are held, or the last folder could not be used. */
  choice: 'none' | 'busy' | 'failed'
  /** Opens the host's folder dialog; resolves true when a folder was bound. Absent → not offered. */
  pick?: () => Promise<boolean>
  /** Binds a folder the runtime knows, or one just made; resolves true when it was. Absent → neither is offered. */
  select?: (path: string) => Promise<boolean>
  /** Makes a new folder, for `select` to bind. Absent → not offered. */
  maker?: NewFolderMaker
  /** Goes to a Chat session with `draft` in its composer. Absent → not offered. */
  chatInstead?: (draft: string) => void
}

export type SessionSetup = {
  /**
   * `steps`: the person is guided and something is missing. `collapsed`: the
   * same, put away in one line. `done`: the steps the person asked for, with
   * nothing missing. `notice`: not guided, and a send was refused. `ready`:
   * nothing is missing, and this person is new enough to be offered suggestions.
   */
  view: 'steps' | 'collapsed' | 'done' | 'notice' | 'ready'
  /** The session has messages already: a model it had went away. */
  started: boolean
  model: ModelSetupStep
  folder?: FolderSetupStep
  /** The step the last refused send lacked, while it still does; `count` rises with every refusal. */
  refused: { step: SessionSetupStep; count: number } | null
  hide: () => void
  show: () => void
  /** Shows the steps now, whatever is remembered. */
  reveal: () => void
}

export const SessionSetupContext = createContext<SessionSetup | null>(null)

type SetupSnapshot = Pick<
  AgentRuntimeWorkerSnapshot,
  'sessionId' | 'needsProjectFolder' | 'messageCount' | 'projectRoot' | 'modelCatalog' | 'modelCatalogLoadEnded' | 'currentSelection'
>

/**
 * The session a thread's setup is about, or null: the one its own snapshot
 * describes. A thread drawn from another session's state asks for nothing.
 */
export function setupSession(
  snapshot: Pick<SetupSnapshot, 'sessionId'> | null | undefined,
  /** The session the thread is mounted for; absent in a single-thread embed. */
  threadSessionId?: string,
): string | null {
  const sessionId = snapshot?.sessionId
  if (!sessionId || (threadSessionId !== undefined && threadSessionId !== sessionId)) return null
  return sessionId
}

/**
 * The sessions that show the steps, and why: the person was `new`, or `asked`
 * for them. Kept for the page's life, so that connecting a model, or a thread
 * mounted again, does not take the other step away.
 */
const guided = new Map<string, 'new' | 'asked'>()

/** Test seam. */
export function resetGuidedSessionsForTest(): void {
  guided.clear()
  stepsShown()
}

const warn = (what: string) => (error: unknown) => console.warn(what, error)

/** A thread's setup steps, and how its composer reports a send refused for one. */
export function useSessionSetup({
  snapshot, threadSessionId, sessions, isClosed, isForeground, canAdoptDefault, openSettings, runtimeConnection, pickFolder,
  onOpenProjectFolder, onSelectProjectFolder, onChatInstead,
}: Pick<
  AssistantUiThreadProps,
  | 'threadSessionId' | 'sessions' | 'openSettings' | 'runtimeConnection' | 'pickFolder'
  | 'onOpenProjectFolder' | 'onSelectProjectFolder' | 'onChatInstead'
> & {
  snapshot: SetupSnapshot | null | undefined
  /** Read-only or archived: the session takes no message, so it needs nothing. */
  isClosed: boolean
  /** The session is the one on screen. */
  isForeground: boolean
  /** A send may move the session to a model that is still usable. */
  canAdoptDefault: boolean
}): { setup: SessionSetup | null; refuseSend: (step: SessionSetupStep) => void } {
  const { values, setHidden } = useGettingStarted()
  const capabilities = useCapabilities()
  const [refused, setRefused] = useState<SessionSetup['refused']>(null)
  const [revealed, setRevealed] = useState(false)
  const refuseSend = useCallback((step: SessionSetupStep) => {
    setRefused(last => ({ step, count: (last?.count ?? 0) + 1 }))
    setRevealed(true)
  }, [])
  // Kept here, not in the row: a session that re-opens in the chosen folder has no snapshot for a
  // moment, and the row is gone meanwhile.
  const [choice, setChoice] = useState<FolderSetupStep['choice']>('none')
  // A reload under the host's dialog would drop the folder being picked.
  useUnsavedEditsGate(choice === 'busy')
  const choose = useCallback(async (bind: () => Promise<boolean | void> | void): Promise<boolean> => {
    setChoice('busy')
    let bound: boolean | void = false
    try {
      bound = await bind()
    } catch (error) {
      console.warn('Failed to use the chosen folder:', error)
    }
    setChoice(bound === false ? 'failed' : 'none')
    return bound === true
  }, [])

  const sessionId = isClosed ? null : setupSession(snapshot, threadSessionId)
  const started = (snapshot?.messageCount ?? 0) > 0
  const templateType = sessions?.find(session => session.sessionId === sessionId)?.templateType
  const standing = useMemo(
    () => (sessionId && snapshot ? modelStanding(snapshot, canAdoptDefault) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionId, snapshot?.modelCatalog, snapshot?.modelCatalogLoadEnded, snapshot?.currentSelection, canAdoptDefault],
  )
  const modelMissing = standing?.kind === 'provider-missing'
  const connectedId = standing?.kind === 'adopt-default' ? standing.selection.providerId : snapshot?.currentSelection?.providerId
  const connected = modelMissing
    ? null
    : snapshot?.modelCatalog?.providers.find(provider => provider.id === connectedId)?.label ?? connectedId ?? null

  const canBind = !!onOpenProjectFolder || !!onSelectProjectFolder
  const folderMissing = !!snapshot?.needsProjectFolder && !started && canBind
  const projectRoot = snapshot?.projectRoot
  const boundFolder = !folderMissing && templateType === 'code' && projectRoot ? basenameRuntimePath(projectRoot) || projectRoot : null
  const usedSessions = countUsedSessions(sessions)

  // Nothing is drawn before it is known what is missing and what the person put away.
  const isKnown = !!sessionId && values !== null && standing !== null && standing.kind !== 'awaiting-catalog'
  const hasProjectFolder = useHasProjectFolder(sessions)
  const isAsked = useStepsAsked() && isForeground && !started
  const guide = !sessionId || !isKnown ? undefined
    : isAsked ? 'asked'
      : guided.get(sessionId) ?? (modelMissing && hasProjectFolder === false ? 'new' : undefined)
  const isMissing = modelMissing || folderMissing
  const isOver = guide === 'new' ? !isMissing : started
  useEffect(() => {
    if (!sessionId || !guide) return
    if (isOver) guided.delete(sessionId)
    else guided.set(sessionId, guide)
    if (isAsked) stepsShown()
  }, [sessionId, guide, isOver, isAsked])

  const model = useMemo<ModelSetupStep>(() => {
    return {
      connected,
      ...(openSettings && capabilities.can('providers', 'list')
        ? {
            connect: (way: ConnectWay | null, providerId?: string) => {
              requestConnect(way, providerId)
              openSettings('models').catch(warn('Failed to open settings:'))
            },
          }
        : {}),
    }
  }, [connected, openSettings, capabilities])

  const folder = useMemo<FolderSetupStep | undefined>(() => {
    if (!sessionId || started || (!folderMissing && !boundFolder)) return undefined
    return {
      isCode: templateType === 'code',
      bound: boundFolder,
      choice,
      ...(onOpenProjectFolder ? { pick: () => choose(() => onOpenProjectFolder(sessionId)) } : {}),
      ...(onSelectProjectFolder ? { select: (path: string) => choose(() => onSelectProjectFolder(sessionId, path)) } : {}),
      ...(onSelectProjectFolder && runtimeConnection && capabilities.can('workspace', 'createFolder')
        ? { maker: newFolderMaker(runtimeConnection, capabilities.can('ui', 'pickProjectFolder') ? pickFolder : undefined) }
        : {}),
      ...(onChatInstead
        ? {
            chatInstead: (draft: string) => {
              setRefused(null)
              setChoice('none')
              onChatInstead(draft)
            },
          }
        : {}),
    }
  }, [
    sessionId, started, folderMissing, boundFolder, templateType, choice, choose, runtimeConnection, pickFolder,
    capabilities, onOpenProjectFolder, onSelectProjectFolder, onChatInstead,
  ])

  const hidden = !!values?.hidden && !revealed
  const isRefused = refused !== null && (refused.step === 'model' ? modelMissing : folderMissing)
  const view = !sessionId
    ? null
    : isMissing
      ? guide ? (hidden ? 'collapsed' : 'steps') : isRefused ? 'notice' : null
      : !isKnown || started
        ? null
        : guide === 'asked' && !hidden ? 'done' : offersSuggestions(values, usedSessions) ? 'ready' : null
  const setup = useMemo<SessionSetup | null>(() => {
    if (!view) return null
    return {
      view,
      started,
      model,
      ...(folder ? { folder } : {}),
      refused: isRefused ? refused : null,
      hide: () => {
        setRevealed(false)
        setRefused(null)
        setHidden(true).catch(warn('Could not remember that the steps are hidden:'))
      },
      show: () => {
        setRevealed(true)
        setHidden(false).catch(warn('Could not remember that the steps are shown:'))
      },
      reveal: () => setRevealed(true),
    }
  }, [view, started, model, folder, refused, isRefused, setHidden])
  return { setup, refuseSend }
}
