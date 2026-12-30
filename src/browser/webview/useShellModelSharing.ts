import { useEffect, useMemo, useState } from 'react'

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

/** The dialog that adds what another person shares; closing it lets go of the invite it showed. */
export function createShellAddingShared(open: boolean, setOpen: (open: boolean) => void, letInviteGo: () => void, leavePage: () => void) {
  return {
    open,
    start: () => setOpen(true),
    end: () => {
      setOpen(false)
      letInviteGo()
    },
    leavePage,
  }
}

/** Model sharing's place in the shell (F-47): its page opens over the conversation and gives way to any other. */
export function useShellModelSharing({
  conn, remoteClient, shown, openPage, closePage, settingsOpen, closeSettings, customizeOpen, closeCustomize,
}: ShellModelSharingInputs): ModelSharingSource | null {
  const nothingToShow = !conn || remoteClient
  const arrival = useArrivingInvite(conn && !remoteClient ? conn : null)
  const [addOpen, setAddOpen] = useState(false)
  const { close: letGo } = arrival
  const closeWindow = settingsOpen ? closeSettings : customizeOpen ? closeCustomize : null
  const leavePage = closeWindow ?? closePage
  const adding = useMemo(() => createShellAddingShared(addOpen, setAddOpen, letGo, leavePage), [addOpen, letGo, leavePage])
  const mustClose = nothingToShow || closeWindow !== null
  useEffect(() => {
    if (mustClose) closePage()
  }, [mustClose, closePage])
  const open = useMemo(
    () => createShellHandleOpenModelSharing(closeWindow, openPage),
    [closeWindow, openPage],
  )
  return useMemo(
    () => (conn && !remoteClient ? { conn, shown, open, close: closePage, arrival, adding } : null),
    [conn, remoteClient, shown, open, closePage, arrival, adding],
  )
}
