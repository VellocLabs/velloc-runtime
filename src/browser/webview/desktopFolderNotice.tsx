/**
 * What a "choose a folder" control does on this connection. The host's folder picker opens on the
 * desktop's own screen (`ui.pickProjectFolder`, `full`), so a remote client keeps the control and
 * gets a dialog that says where to add the folder. (F-24)
 */
import { useCallback, useState, type ReactElement } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog'

import { useT } from './i18n'
import { useCapabilities, type CapabilityQuery } from './useCan'

/**
 * `pick`: the control opens the host's picker. `explain`: it says to use the desktop. `none`: it is
 * not shown, because a folder added on the desktop could not be used from this connection either.
 */
export type FolderPickerAccess = 'pick' | 'explain' | 'none'

export function folderPickerAccess(query: CapabilityQuery): FolderPickerAccess {
  if (query.can('ui', 'pickProjectFolder')) return 'pick'
  const canUseKnownFolders = query.can('workspace', 'addRecentFolder') && (query.allSessions?.() ?? true)
  return canUseKnownFolders ? 'explain' : 'none'
}

/** `open`: a folder to work in. `add`: one more folder for a session or an environment. */
export type FolderNoticeKind = 'open' | 'add'

const BODY_KEYS = {
  open: 'projectFolder.onDesktop.openBody',
  add: 'projectFolder.onDesktop.addBody',
} as const

export type DesktopFolderNotice = {
  access: FolderPickerAccess
  explain: (kind: FolderNoticeKind) => void
  /** Render it beside the control, outside any menu that closes on the click. */
  notice: ReactElement | null
}

export function useDesktopFolderNotice(): DesktopFolderNotice {
  const access = folderPickerAccess(useCapabilities())
  const [kind, setKind] = useState<FolderNoticeKind | null>(null)
  const close = useCallback(() => setKind(null), [])
  return {
    access,
    explain: setKind,
    notice: kind ? <DesktopFolderDialog kind={kind} onClose={close} /> : null,
  }
}

function DesktopFolderDialog({ kind, onClose }: { kind: FolderNoticeKind; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        data-testid="desktop-folder-notice"
        // The dialog below listens on `window` and would discard its session on the same press.
        onEscapeKeyDown={event => event.stopPropagation()}
      >
        <DialogTitle className="pe-6">{t('projectFolder.onDesktop.title')}</DialogTitle>
        <DialogDescription>{t(BODY_KEYS[kind])}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" size="sm">{t('projectFolder.onDesktop.done')}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
