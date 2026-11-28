// Inline A2UI card, rendered where a surface is mentioned in the conversation
// (an `<a2ui>` block, or an `a2ui_*` tool call in an older session) (F-1). The surface itself renders in the side
// pane; the card names it and opens the pane on it. The latest mention of a
// surface reads "Open in panel"; an earlier one says the surface was updated.
// Both are disabled in a session the shell does not show (a side chat).

import { CornerDownRightIcon, LayoutPanelLeftIcon } from 'lucide-react'
import { useA2uiPresentationOptional } from './A2uiPresentationContext'
import { useT } from '../i18n'

export function A2uiInlineSurface({
  surfaceId,
  mentionKey,
}: {
  surfaceId?: string
  mentionKey: string
}) {
  // A tool UI can render in a Suspense fallback before the lazy host mounts the
  // provider: render nothing until it exists.
  const presentation = useA2uiPresentationOptional()
  const t = useT()
  if (!presentation || !surfaceId) return null
  const {
    latestMentionBySurface,
    deletedSurfaceIds,
    selectedSurfaceId,
    paneShown,
    paneAvailable,
    openSurface,
  } = presentation

  if (deletedSurfaceIds.has(surfaceId)) return null

  const isLatest = latestMentionBySurface.get(surfaceId) === mentionKey

  if (!isLatest) {
    return (
      <button
        type="button"
        data-slot="a2ui-breadcrumb"
        data-surface-id={surfaceId}
        disabled={!paneAvailable}
        onClick={() => openSurface(surfaceId)}
        className="my-2 inline-flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
      >
        <CornerDownRightIcon className="size-3.5" />
        {t('a2ui.moved', { id: surfaceId })}
      </button>
    )
  }

  const selected = paneShown && selectedSurfaceId === surfaceId
  return (
    <div
      data-slot="a2ui-card"
      data-surface-id={surfaceId}
      className="my-2 flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-2"
    >
      <LayoutPanelLeftIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{surfaceId}</span>
      {selected && (
        <span className="shrink-0 text-xs text-muted-foreground">{t('a2ui.shownInPanel')}</span>
      )}
      <button
        type="button"
        data-slot="a2ui-open-in-panel"
        disabled={!paneAvailable}
        onClick={() => openSurface(surfaceId)}
        className="shrink-0 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground hover:surface-highlight hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
      >
        {t('a2ui.openInPanel')}
      </button>
    </div>
  )
}
