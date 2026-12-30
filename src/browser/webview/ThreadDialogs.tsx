
import { FolderIcon, XIcon } from 'lucide-react'

import { Suspense, lazy, useCallback, useEffect, useState } from 'react'

import { useDesktopFolderNotice } from './desktopFolderNotice'
import { useT } from './i18n'
import { useKnownProjectFolders, type KnownProjectFolder } from './knownProjectFolders'

import { Button } from '@/components/ui/button'
import { useUnsavedEditsGate } from '@/glic/unsavedEditsGate'
import { useCan } from './useCan'
import { useSessionAreaVisible } from './sessionAreaVisibility'

// Static import on purpose: a lazy() Thread suspends on cold load for its chunk and its
// markdown chunk (P-2).
import { Thread } from '@/components/assistant-ui/thread'

/**
 * "Open a project folder" modal for an action that cannot go on without a folder: moving a
 * chat into a Code session, starting a CLI session. Cancel (X / Escape) drops the action;
 * backdrop clicks are inert. "Open folder" follows `canOpenFolder`; on a remote client it
 * explains (F-24).
 */
export type ProjectFolderDialogProps = {
  onOpenFolder: () => void | Promise<void>
  /** Bind one of `knownFolders` directly. Without it the list is not offered. */
  onSelectFolder?: (path: string) => void
  knownFolders?: readonly KnownProjectFolder[]
  /** Is "Open folder" offered? Default: yes. */
  canOpenFolder?: boolean
  onCancel: () => void
  /** The close button's label. */
  cancelLabel: string
}

/**
 * {@link ProjectFolderDialog} fed from the page's workspace mirror (the known
 * folders) and the connection's grant (the picker, or the notice that the
 * folder is opened on the desktop). Mount it only while it is shown.
 */
export function WorkspaceProjectFolderDialog(
  props: Omit<ProjectFolderDialogProps, 'knownFolders' | 'canOpenFolder'>,
) {
  const knownFolders = useKnownProjectFolders()
  const { access, explain, notice } = useDesktopFolderNotice()
  return (
    <>
      <ProjectFolderDialog
        {...props}
        onOpenFolder={access === 'explain' ? () => explain('open') : props.onOpenFolder}
        knownFolders={knownFolders}
        canOpenFolder={access !== 'none'}
      />
      {notice}
    </>
  )
}

export function ProjectFolderDialog({
  onOpenFolder,
  onSelectFolder,
  knownFolders = [],
  canOpenFolder = true,
  onCancel,
  cancelLabel,
}: ProjectFolderDialogProps) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  // Hand-rolled modal, not the shared Dialog (which holds the gate itself): a reload under it would
  // drop the user mid-choice, so it holds the background updater's reload
  // while shown (glic/unsavedEditsGate.ts).
  useUnsavedEditsGate(true)

  const handleOpen = useCallback(async () => {
    setBusy(true)
    try {
      await onOpenFolder()
    } finally {
      // After a cancel or a failure the button works again.
      setBusy(false)
    }
  }, [onOpenFolder])

  // Suppressed while a folder pick is in flight.
  const handleCancel = useCallback(() => {
    if (busy) return
    onCancel()
  }, [busy, onCancel])

  // The shell keeps the session area, and this dialog, mounted under Settings:
  // an Escape pressed there is not a cancel.
  const sessionAreaVisible = useSessionAreaVisible()
  useEffect(() => {
    if (!sessionAreaVisible) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleCancel, sessionAreaVisible])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-folder-dialog-title"
    >
      <div className="relative w-full max-w-md rounded-2xl border bg-background p-6 shadow-2xl">
        <button
          type="button"
          onClick={handleCancel}
          disabled={busy}
          aria-label={cancelLabel}
          className="aui-project-folder-dialog-close absolute end-3 top-3 flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-highlight hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
        <div className="flex flex-col items-center gap-4 text-center">
          <span
            aria-hidden="true"
            className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/20"
          >
            <FolderIcon className="size-6" />
          </span>
          <div className="flex flex-col gap-1.5">
            <h2
              id="project-folder-dialog-title"
              className="text-lg font-semibold text-foreground"
            >
              {t('projectFolder.title')}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t('projectFolder.description')}
            </p>
          </div>
        </div>
        {onSelectFolder && knownFolders.length > 0 && (
          <div
            role="group"
            aria-label={t('projectFolder.knownFolders')}
            className="aui-project-folder-dialog-known mt-5 flex flex-col gap-0.5"
          >
            <div className="px-2.5 pb-1 text-muted-foreground text-xs select-none">
              {t('projectFolder.knownFolders')}
            </div>
            {knownFolders.map(folder => (
              <button
                key={folder.path}
                type="button"
                title={folder.path}
                data-path={folder.path}
                onClick={() => onSelectFolder(folder.path)}
                disabled={busy}
                className="aui-project-folder-dialog-known-item flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight disabled:pointer-events-none disabled:opacity-40"
              >
                <FolderIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                <span className="truncate">{folder.name}</span>
              </button>
            ))}
          </div>
        )}
        {canOpenFolder ? (
          <div className="mt-6 flex justify-center">
            <Button
              className="aui-project-folder-dialog-open"
              onClick={handleOpen}
              disabled={busy}
            >
              {busy ? t('projectFolder.binding') : t('projectFolder.open')}
            </Button>
          </div>
        ) : (
          (!onSelectFolder || knownFolders.length === 0) && (
            <p className="aui-project-folder-dialog-none mt-6 text-center text-sm text-muted-foreground">
              {t('projectFolder.noKnownFolders')}
            </p>
          )
        )}
      </div>
    </div>
  )
}
