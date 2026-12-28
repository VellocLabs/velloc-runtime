import { useEffect, useMemo } from 'react'

import type { ModelSharingConnection, ModelSharingSource } from './modelSharing/useModelSharing'
import { useArrivingInvite } from './sharedProviders/arrivingInvite'

export interface ShellModelSharingInputs {
  conn: ModelSharingConnection | null | undefined
  /** This page is a remote client: sharing is the desktop's own. */
  remoteClient: boolean
  shown: boolean
  openPage: () => void
  closePage: () => void
  settingsOpen: boolean
  closeSettings: () => void
  /** Settings shows its Models page. */
  modelsOpen: boolean
  openModels: () => void
  customizeOpen: boolean
  closeCustomize: () => void
}

/** Opens the page, first closing the Settings or Customize that takes the window. */
export function createShellHandleOpenModelSharing(closeWindow: (() => void) | null, openPage: () => void) {
  return () => {
    closeWindow?.()
    openPage()
  }
}

/** Model sharing's place in the shell (F-47): its page opens over the conversation and gives way to any other. */
export function useShellModelSharing({
  conn, remoteClient, shown, openPage, closePage, settingsOpen, closeSettings, modelsOpen, openModels,
  customizeOpen, closeCustomize,
}: ShellModelSharingInputs): ModelSharingSource | null {
  const nothingToShow = !conn || remoteClient
  const arrival = useArrivingInvite({ conn: conn && !remoteClient ? conn : null, onModels: modelsOpen, openModels })
  const closeWindow = settingsOpen ? closeSettings : customizeOpen ? closeCustomize : null
  const mustClose = nothingToShow || closeWindow !== null
  useEffect(() => {
    if (mustClose) closePage()
  }, [mustClose, closePage])
  const open = useMemo(
    () => createShellHandleOpenModelSharing(closeWindow, openPage),
    [closeWindow, openPage],
  )
  return useMemo(
    () => (conn && !remoteClient ? { conn, shown, open, close: closePage, arrival } : null),
    [conn, remoteClient, shown, open, closePage, arrival],
  )
}
