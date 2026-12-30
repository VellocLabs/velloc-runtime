import { useMemo, useEffect, useState, useRef, type Dispatch, type SetStateAction } from 'react'
import {
  createShellHandleSettingsNavigate,
  createShellHandleOpenNexusSettings,
  createShellHandleOpenCustomize,
  createShellHandleCloseCustomize,
  createShellHandleOpenThemeStore,
  createShellInterceptMarketplaceAdd,
  createShellCloseSettings,
  type RouterAppSource,
  createShellHandleOpenProviderSettings,
  createShellHandleDragRegionsChange,
} from './shellSettingsActions'
import { endConnect } from './connectModel'
import { cliOfTemplateType } from '../../prompting/templateCatalog'
import { sessionDisplayTitle } from './SessionRows'
import { useThemeAcrossSwitch, useShellTheme } from './shellTheme'
import { createProviderAppOpener } from './apps/providerSettingsApp'
import type { SettingsSectionId } from './settings/SettingsScreen'
import type { DrivenDesktop } from './remote/hostIdentity'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import type { BrowserBridgeTransport, BrowserLlmCatalog } from '../bridge/browserBridgeProtocol'
import type { SettingsBridge } from '../runtimeClient/settingsBridgeOverConnection'
import type { AppPressPort } from './apps/appPress'
import type { TranslateFn } from './i18n/translate'
import type { CapabilityQuery } from './useCan'
import type { LocalSessionEntry } from './useSessionManager'
import type { ModUiContextValue } from '../../components/assistant-ui/mod-ui-context'

export interface ShellSettingsScreensInputs {
  remoteHost: DrivenDesktop | undefined
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined
  settingsBridge: SettingsBridge | undefined
  hostBridgeTransport: BrowserBridgeTransport
  t: TranslateFn
  runtimeCapabilities: CapabilityQuery
  sessions: LocalSessionEntry[]
  activeSessionId: string
  runningSessionIds: ReadonlySet<string>
  setCustomizeOpen: Dispatch<SetStateAction<boolean>>
  customizeOpen: boolean
  orderedActiveCatalog: BrowserLlmCatalog | null | undefined
  setSettingsSection: Dispatch<SetStateAction<SettingsSectionId | null>>
  settingsSection: SettingsSectionId | null
  handleOpenApp: (type: string) => string
  handleAppSignIn: (urls: readonly string[]) => void
  appPressPort: AppPressPort
  setProviderSettingsRequest: Dispatch<SetStateAction<{ providerId: string; seq: number; } | null>>
  setPluginSettingsRequest: Dispatch<SetStateAction<{ plugin: string; seq: number; } | null>>
  setMcpSettingsRequest: Dispatch<SetStateAction<{ server: string; seq: number; } | null>>
  shellModUi: ModUiContextValue
}

/** The Settings and Customize screens: opening and closing them, their deep links and requests, and the theme the shell shows. */
export function useShellSettingsScreens({
  remoteHost, runtimeConnection, settingsBridge, hostBridgeTransport, t, runtimeCapabilities,
  sessions, activeSessionId, runningSessionIds, setCustomizeOpen, customizeOpen,
  orderedActiveCatalog, setSettingsSection, settingsSection, handleOpenApp, handleAppSignIn,
  appPressPort, setProviderSettingsRequest, setPluginSettingsRequest, setMcpSettingsRequest,
  shellModUi,
}: ShellSettingsScreensInputs) {
  const handleSettingsNavigate = useMemo(
    () => createShellHandleSettingsNavigate(setPluginSettingsRequest, setMcpSettingsRequest, setSettingsSection),
    [],
  )

  const handleOpenNexusSettings = useMemo(
    () => createShellHandleOpenNexusSettings(setProviderSettingsRequest, setPluginSettingsRequest, setMcpSettingsRequest, setSettingsSection),
    [],
  )
  // Whichever way Settings was left, nobody waits there for a model any more.
  useEffect(() => {
    if (settingsSection === null) endConnect()
  }, [settingsSection])
  // Settings and Customize never show together: opening Settings (also
  // from a Customize row) closes Customize.
  useEffect(() => {
    if (settingsSection !== null) setCustomizeOpen(false)
  }, [settingsSection])
  const handleOpenCustomize = useMemo(
    () => createShellHandleOpenCustomize(setSettingsSection, setCustomizeOpen),
    [],
  )
  const handleCloseCustomize = useMemo(
    () => createShellHandleCloseCustomize(setCustomizeOpen),
    [],
  )
  // `/plugin marketplace add <repo>` typed in a composer opens Customize's
  // Add a marketplace dialog on that repo instead of reaching the session.
  const [marketplaceAddRequest, setMarketplaceAddRequest] = useState<{ source: string; seq: number } | null>(null)
  // The theme menu's More themes opens Customize on its theme directory.
  const [customizeThemesRequest, setCustomizeThemesRequest] = useState<{ seq: number } | null>(null)
  const handleOpenThemeStore = useMemo(
    () => createShellHandleOpenThemeStore(setCustomizeThemesRequest, handleOpenCustomize),
    [handleOpenCustomize],
  )
  useEffect(() => {
    if (customizeOpen) return
    setMarketplaceAddRequest(null)
    setCustomizeThemesRequest(null)
  }, [customizeOpen])
  // The session a theme look is applied to: the one the window shows, unless a CLI runs it.
  const shownSession = useMemo(
    () => sessions.find(s => s.sessionId === activeSessionId),
    [sessions, activeSessionId],
  )
  const shownIsCli = cliOfTemplateType(shownSession?.templateType) !== undefined
  const themeTarget = useMemo(() => {
    const shown = shownSession
    if (!shown || shownIsCli) return null
    return { sessionId: shown.sessionId, title: sessionDisplayTitle(shown, t), busy: runningSessionIds.has(shown.sessionId) }
  }, [shownSession, shownIsCli, runningSessionIds, t])
  const themeStanding = useMemo(
    () => (!shellModUi.isLoaded ? undefined : shellModUi.theme ? { plugin: shellModUi.theme.plugin } : null),
    [shellModUi.isLoaded, shellModUi.theme],
  )
  const customizeShown = remoteHost === undefined
    && runtimeCapabilities.can('customizePage', 'show')
  // The active session's theme paints the whole window: its tokens and backdrop sit on the shell.
  // Across a switch the previous one stays until the new session's is known.
  // A session not listed yet (just created) holds too; only a CLI's never does.
  const themeModUi = useThemeAcrossSwitch(activeSessionId ?? undefined, shellModUi, !shownIsCli)
  const shellTheme = useShellTheme({
    runtimeConnection,
    theme: themeModUi.theme,
    capabilities: runtimeCapabilities,
    isRemoteHost: remoteHost !== undefined,
    settingsBridge,
    openThemeStore: handleOpenThemeStore,
    themeTarget,
  })
  const interceptComposerText = useMemo(
    () => createShellInterceptMarketplaceAdd(customizeShown, setMarketplaceAddRequest, handleOpenCustomize),
    [customizeShown, handleOpenCustomize],
  )
  // Every way out of Settings arms the adopt-default pass (see the effect by
  // handleAdoptDefaultSelection): a session that had no usable model must take
  // the now-available default.
  const adoptDefaultAfterSettingsRef = useRef(false)
  const closeSettings = useMemo(
    () =>
      createShellCloseSettings(
        setProviderSettingsRequest,
        setPluginSettingsRequest,
        setMcpSettingsRequest,
        setSettingsSection,
        adoptDefaultAfterSettingsRef,
      ),
    [],
  )
  const providerAppPort = runtimeCapabilities.can('mods', 'appPress') ? appPressPort : undefined
  const providerAppSignIn = runtimeCapabilities.can('mcpAuth', 'signIn') ? handleAppSignIn : undefined
  const providerAppOpener = useMemo(
    () =>
      runtimeConnection
        ? createProviderAppOpener({ port: providerAppPort, openApp: handleOpenApp, signIn: providerAppSignIn, closeSettings })
        : undefined,
    [runtimeConnection, providerAppPort, handleOpenApp, providerAppSignIn, closeSettings],
  )
  const routerAppsRef = useRef<RouterAppSource>({ providers: undefined, open: undefined })
  routerAppsRef.current = { providers: orderedActiveCatalog?.providers, open: providerAppOpener }
  const handleOpenProviderSettings = useMemo(
    () => createShellHandleOpenProviderSettings(setProviderSettingsRequest, setSettingsSection, routerAppsRef),
    [],
  )
  // One host drag map at a time: the topbar's, or the settings header's while
  // settings replaces the topbar.
  const handleDragRegionsChange = useMemo(
    () => createShellHandleDragRegionsChange(hostBridgeTransport),
    [hostBridgeTransport],
  )

  // Deep-link receiver: the thin Lit panel no longer hosts settings,
  // so it forwards the C++ `ui.openNexusSettings` deep-link (e.g. a rejected
  // tool's `?settings=<section>` link) as a window postMessage to this guest
  // webview. Open the matching React section.
  useEffect(() => {
    // 'appearance' and 'system' used to name their own pages; both folded
    // into 'general', so a legacy deep-link naming either must not strand the
    // user on a page that no longer exists — it lands on 'general'.
    const VALID = new Set<string>([
      'general', 'models', 'mcp', 'features', 'plugins', 'remoteAccess', 'about',
    ])
    const onMessage = (event: MessageEvent) => {
      // Only the host panel (embedder) legitimately forwards this, via
      // `webview.contentWindow.postMessage` — so `event.source` is never the
      // guest's own window. Reject self-posted messages (the main in-page
      // injection vector); the `VALID` section allowlist below bounds the rest
      // to "open a known settings section". Full origin-pinning is impractical:
      // the embedder origin varies (chrome:// in the real host vs the dev mock).
      if (event.source === window) return
      const data = event.data as { type?: unknown; section?: unknown } | null
      if (!data || data.type !== 'nexus-settings-deep-link') return
      const raw = typeof data.section === 'string' ? data.section : ''
      const section = VALID.has(raw)
        ? (raw as SettingsSectionId)
        : raw === 'appearance' || raw === 'system'
          ? 'general'
          : 'models'
      setSettingsSection(section)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  return {
    handleSettingsNavigate, handleOpenNexusSettings, handleOpenCustomize, handleCloseCustomize,
    marketplaceAddRequest, customizeThemesRequest, themeTarget, themeStanding, themeModUi,
    shellTheme, interceptComposerText, adoptDefaultAfterSettingsRef, closeSettings,
    providerAppOpener, handleOpenProviderSettings, handleDragRegionsChange,
  }
}
