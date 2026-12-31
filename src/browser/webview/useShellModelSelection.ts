import { useMemo, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react'
import {
  createShellHandleTopbarSelectModel,
  createShellHandleSessionSelectModel,
  createShellHandleSetAutoCompactWindow,
} from './shellSettingsActions'
import {
  createShellHealActiveSessionSelection,
  createShellHandleAdoptDefaultSelection,
  createShellHandleChooseModel,
} from './shellSelectionActions'
import { followGlobalDefault, type GlobalDefaultMirror } from './globalDefaultSelection'
import { noteInvite, shownComposer, useConnectModel } from './connectModel'
import { isSelectionEnabled, isUnlisted, selectionOutside } from './modelCatalog'
import { topbarModelSelection } from './topbar/topbarModelSelection'
import { latestRoutedVia } from './routeDisplay'
import { useHostSettingsSync } from './useHostSettingsSync'
import type { useMultiSessionClients } from './useMultiSessionClients'
import type {
  BrowserBridgeTransport,
  BrowserLlmSelection,
  BrowserLlmCatalog,
} from '../bridge/browserBridgeProtocol'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import type { SettingsBridge } from '../runtimeClient/settingsBridgeOverConnection'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'
import type { CapabilityQuery } from './useCan'
import type { LocalSessionEntry } from './useSessionManager'

export interface ShellModelSelectionInputs {
  hostBridgeTransport: BrowserBridgeTransport
  settingsBridge: SettingsBridge | undefined
  runtimeCapabilities: CapabilityQuery
  terminalConnection: RuntimeConnection | null
  setBrowserDefaultSelection: Dispatch<SetStateAction<BrowserLlmSelection | null>>
  globalDefaultSelectionRef: RefObject<BrowserLlmSelection | null>
  globalDefaultMirror: GlobalDefaultMirror
  pickGlobalDefaultSelection: (selection: BrowserLlmSelection) => void
  activeSelectionRef: RefObject<BrowserLlmSelection | null | undefined>
  topbarShownSelectionRef: RefObject<BrowserLlmSelection | null | undefined>
  sessions: LocalSessionEntry[]
  activeSessionId: string
  setModelSelection: ReturnType<typeof useMultiSessionClients>['setModelSelection']
  setModelSelectionForSession: ReturnType<typeof useMultiSessionClients>['setModelSelectionForSession']
  setAutoCompactWindowForSession: ReturnType<typeof useMultiSessionClients>['setAutoCompactWindowForSession']
  activeState: BrowserRuntimeClientState
  refreshModelCatalog: ReturnType<typeof useMultiSessionClients>['refreshModelCatalog']
  refreshProjectBranch: ReturnType<typeof useMultiSessionClients>['refreshProjectBranch']
  configuredActiveCatalog: BrowserLlmCatalog | null | undefined
  setProviderOrder: Dispatch<SetStateAction<string[]>>
  adoptDefaultAfterSettingsRef: RefObject<boolean>
  closeSettings: () => void
}

/** Model selection for the topbar, composer and settings: the global default mirror, per-session picks, the post-settings heal, and the host's settings sync. */
export function useShellModelSelection({
  hostBridgeTransport, settingsBridge, runtimeCapabilities, terminalConnection,
  setBrowserDefaultSelection, globalDefaultSelectionRef, globalDefaultMirror,
  pickGlobalDefaultSelection, activeSelectionRef, topbarShownSelectionRef, sessions,
  activeSessionId, setModelSelection, setModelSelectionForSession, setAutoCompactWindowForSession,
  activeState, refreshModelCatalog, refreshProjectBranch, configuredActiveCatalog,
  setProviderOrder, adoptDefaultAfterSettingsRef, closeSettings,
}: ShellModelSelectionInputs) {
  // Topbar model pick → drive the active session's selection AND make it the
  // global default: new sessions start on it, in every window — the runtime
  // writes it to settings.json and publishes it (same path the
  // `session.applyAgentConfig` handler takes). Both writes are best-effort; a
  // failure must not break the UI.
  const handleTopbarSelectModel = useMemo(
    () => createShellHandleTopbarSelectModel(pickGlobalDefaultSelection, setModelSelection),
    [setModelSelection, pickGlobalDefaultSelection],
  )

  // Composer effort pick → THIS session only. No global default, no
  // settings.json: a new session still starts on the topbar's pick. The
  // topbar keeps showing the active session's selection, so it follows.
  // Bound to the session the pick came from — not the active one, which a
  // pick landing in the same tick as a session switch would otherwise hit.
  const handleSessionSelectModel = useMemo(
    () => createShellHandleSessionSelectModel(setModelSelectionForSession),
    [setModelSelectionForSession],
  )

  // Context popover's auto-compact handle → the session it was dragged in.
  // A failed write comes back on the snapshot (`autoCompact.saveError`).
  const handleSetAutoCompactWindow = useMemo(
    () => createShellHandleSetAutoCompactWindow(setAutoCompactWindowForSession),
    [setAutoCompactWindowForSession],
  )

  // An AUTOMATIC fallback for the active session (the send gate's
  // adopt-default, the post-settings heal below) is not a topbar pick: it
  // fixes that session and leaves the user's global default and settings.json
  // alone — unless that default is itself unusable, when new sessions would
  // keep starting on it, and the fallback replaces it too.
  const healActiveSessionSelection = useMemo(
    () => createShellHealActiveSessionSelection(configuredActiveCatalog, globalDefaultSelectionRef, handleTopbarSelectModel, setModelSelection),
    [configuredActiveCatalog, handleTopbarSelectModel, setModelSelection],
  )

  // Mirror the runtime's global default: every `agent.changed` carries it
  // (any window's pick, a remote client's, a settings write), and the boot
  // read of settings.json `agent.model` seeds it. Subscribed BEFORE the read,
  // so a change published while the read is in flight is not lost — the
  // mirror drops the seed once it has heard anything fresher, and holds
  // echoes while this page's own pick is still being written.
  useEffect(() => {
    if (!settingsBridge) return
    return followGlobalDefault(settingsBridge, globalDefaultMirror)
  }, [settingsBridge, globalDefaultMirror])

  // Send gate fallback (AssistantUiThread.onNew): the active session's pinned
  // model is stale/unavailable but the catalog still has enabled providers.
  // Adopt the catalog default AND pop the quick model picker so the user sees
  // the adopted model and can switch it before re-sending.
  const [modelPickerOpenToken, setModelPickerOpenToken] = useState(0)
  const handleAdoptDefaultSelection = useMemo(
    () => createShellHandleAdoptDefaultSelection(healActiveSessionSelection, setModelPickerOpenToken),
    [healActiveSessionSelection],
  )
  const handleChooseModel = useMemo(() => createShellHandleChooseModel(setModelPickerOpenToken), [])

  // The first usable model of this computer, however it came: the session on
  // screen takes it. A person who went to Settings to connect it is brought
  // back to their message, once the key or sign-in was accepted.
  const { returning, checking, unproven, connected, notice } = useConnectModel()
  const invitedProvider = notice !== null && notice.kind !== 'notUsed' ? notice.id : null
  const hadModelRef = useRef<boolean | null>(null)
  // `asked`: the person was connecting one, so the session is meant to take it.
  const connectedRef = useRef(connected)
  const newlyConnectedRef = useRef<string | null>(null)
  const firstProviderRef = useRef<string | null>(null)
  // Tells a provider that was removed from one whose plugin has not started yet.
  const listedRef = useRef(new Set<string>())
  const firstModelRef = useRef<'none' | 'seen' | 'asked'>('none')
  const usable = configuredActiveCatalog ? selectionOutside(configuredActiveCatalog, unproven) : null
  const usableProvider = usable?.providerId ?? null
  const hasModel = usable === null ? null : usable !== undefined
  useEffect(() => {
    // Kept past the settings, which may close before the model is listed.
    if (connected !== connectedRef.current) {
      connectedRef.current = connected
      newlyConnectedRef.current = connected?.providerId ?? null
    }
    if (hasModel === null || checking) return
    const isFirst = hasModel && hadModelRef.current === false
    hadModelRef.current = hasModel
    if (isFirst) {
      firstModelRef.current = 'seen'
      firstProviderRef.current = usableProvider
    }
    if (hasModel) {
      const isConnectedOne = newlyConnectedRef.current !== null && newlyConnectedRef.current === firstProviderRef.current
      if (isConnectedOne && firstModelRef.current === 'seen') firstModelRef.current = 'asked'
      newlyConnectedRef.current = null
    }
    if (!returning || !hasModel) return
    adoptDefaultAfterSettingsRef.current = true
    firstModelRef.current = 'asked'
    closeSettings()
    // The box is on screen again only after this render.
    requestAnimationFrame(() => shownComposer()?.focus())
  }, [hasModel, usableProvider, returning, checking, closeSettings, connected, adoptDefaultAfterSettingsRef])

  // Closing the settings page arms a one-shot pass for the active session: one
  // with no usable model takes the catalog default once the refreshed catalog
  // lands. A model chosen before gives way only to the first model the person
  // connected, or when its provider was removed. The ref stays armed across renders because the
  // post-settings catalog broadcast arrives asynchronously; it disarms on the
  // first render where the selection is valid or a default exists, taken or not.
  useEffect(() => {
    for (const { id } of configuredActiveCatalog?.providers ?? []) listedRef.current.add(id)
    if (!adoptDefaultAfterSettingsRef.current && firstModelRef.current === 'none') return
    const snapshot = activeState.snapshot
    const catalog = configuredActiveCatalog
    if (!snapshot || !catalog) return
    const chosen = snapshot.currentSelection
    if (isSelectionEnabled(catalog, snapshot.currentSelection)) {
      adoptDefaultAfterSettingsRef.current = false
      firstModelRef.current = 'none'
      return
    }
    // `createConfiguredModelCatalog` only keeps `defaultSelection` when it
    // resolves to an enabled provider+model; absent means no usable provider
    // yet — keep the pass armed and wait for the next catalog broadcast.
    const fallback = selectionOutside(catalog, unproven)
    if (!fallback) return
    const isRemoved = adoptDefaultAfterSettingsRef.current
      && isUnlisted(catalog, chosen) && listedRef.current.has(chosen?.providerId ?? '')
    adoptDefaultAfterSettingsRef.current = false
    // A chosen model stays chosen while its provider loads, is signed out or
    // is offline: the send gate says so, and shows what it changes to.
    const isAsked = firstModelRef.current === 'asked'
      || (firstModelRef.current === 'seen' && invitedProvider !== null && invitedProvider === firstProviderRef.current)
    if (!isAsked && !isRemoved && (chosen ?? globalDefaultSelectionRef.current)) return
    firstModelRef.current = 'none'
    healActiveSessionSelection(fallback)
  }, [configuredActiveCatalog, activeState.snapshot, healActiveSessionSelection, hasModel, returning, checking, unproven, connected, invitedProvider, globalDefaultSelectionRef, adoptDefaultAfterSettingsRef])

  // What came of an invite is said in the session it was answered in.
  useEffect(() => () => noteInvite(null), [activeSessionId])

  const activeSelection = activeState.snapshot?.currentSelection
  const topbarSelection = topbarModelSelection(activeState, topbarShownSelectionRef.current)
  const routeMember = useMemo(() => latestRoutedVia(activeState.transcriptMessages), [activeState.transcriptMessages])
  topbarShownSelectionRef.current = topbarSelection
  // Track the last DEFINED active selection for new-thread inheritance. Only
  // overwrite when defined: by the time createSessionInitPayload runs for a
  // New Thread, the active session has already switched to the new (empty)
  // session whose snapshot has no selection yet — overwriting with that
  // `undefined` would lose the outgoing session's pick and reset to the boot
  // default. Keeping the last defined value inherits what the user was using.
  if (activeSelection) activeSelectionRef.current = activeSelection

  useHostSettingsSync({
    hostBridgeTransport,
    sessions,
    activeSessionId,
    setModelSelection,
    setBrowserDefaultSelection,
    pickGlobalDefaultSelection,
    refreshModelCatalog,
    refreshProjectBranch,
    runtimeCapabilities,
    terminalConnection,
    settingsBridge,
    setProviderOrder,
  })
  return {
    handleTopbarSelectModel, handleSessionSelectModel, handleSetAutoCompactWindow,
    modelPickerOpenToken, handleAdoptDefaultSelection, handleChooseModel, topbarSelection, routeMember,
    handleUseDefaultModel: healActiveSessionSelection,
  }
}
