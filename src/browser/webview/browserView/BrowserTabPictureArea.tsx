import * as React from 'react'
import type { ReactElement } from 'react'

import { useT } from '../i18n'
import type { BrowserTabPicture } from './browserViewClient'

export type BrowserTabPictureAreaProps = {
  picture: BrowserTabPicture
  /** The tab's title, for the picture's alternative text. */
  title: string
  /** The area's measured size in CSS pixels, reported at once and then after resizes settle. */
  onSize?: (size: { width: number; height: number }) => void
}

const SIZE_SETTLE_MS = 200

/**
 * The browser pane's body on a paired device (F-24): the latest picture of the watched tab, scaled
 * to fit, or a line saying why there is none. Look only: nothing here reaches the page.
 */
export function BrowserTabPictureArea({ picture, title, onSize }: BrowserTabPictureAreaProps): ReactElement {
  const t = useT()
  const areaRef = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    const area = areaRef.current
    if (!area || !onSize) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let last = ''
    const measure = (): void => {
      const rect = area.getBoundingClientRect()
      const width = Math.round(rect.width)
      const height = Math.round(rect.height)
      if (width <= 0 || height <= 0) return
      const key = `${width}x${height}`
      if (key === last) return
      last = key
      onSize({ width, height })
    }
    const report = (immediate: boolean): void => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (immediate) {
        measure()
        return
      }
      timer = setTimeout(() => {
        timer = null
        measure()
      }, SIZE_SETTLE_MS)
    }
    report(true)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => report(false))
    observer.observe(area)
    return () => {
      observer.disconnect()
      if (timer !== null) clearTimeout(timer)
    }
  }, [onSize])
  if (picture.kind === 'frame') {
    return (
      <div
        ref={areaRef}
        data-testid="browser-view-area"
        className="flex min-h-0 flex-1 items-center justify-center bg-muted/20"
      >
        <img
          data-testid="browser-view-picture"
          data-seq={picture.frame.seq}
          alt={t('browserView.pictureAlt', { title })}
          src={`data:${picture.frame.mime};base64,${picture.frame.data}`}
          draggable={false}
          className="max-h-full max-w-full select-none object-contain"
        />
      </div>
    )
  }
  return (
    <div
      ref={areaRef}
      data-testid="browser-view-area"
      className="flex min-h-0 flex-1 items-center justify-center bg-muted/20 px-4 text-center"
    >
      <p data-testid="browser-view-status" data-kind={statusKind(picture)} className="text-[13px] text-muted-foreground">
        {t(statusKey(picture))}
      </p>
    </div>
  )
}

type StatusKey =
  | 'browserView.waiting'
  | 'browserView.tabClosed'
  | 'browserView.turnedOff'
  | 'browserView.unavailable'
  | 'browserView.tooMany'

function statusKey(picture: Exclude<BrowserTabPicture, { kind: 'frame' }>): StatusKey {
  if (picture.kind === 'waiting') return 'browserView.waiting'
  if (picture.kind === 'ended') {
    if (picture.reason === 'tab_closed') return 'browserView.tabClosed'
    if (picture.reason === 'disabled') return 'browserView.turnedOff'
    return 'browserView.unavailable'
  }
  if (picture.reason === 'disabled') return 'browserView.turnedOff'
  if (picture.reason === 'not_found') return 'browserView.tabClosed'
  if (picture.reason === 'limit') return 'browserView.tooMany'
  return 'browserView.unavailable'
}

function statusKind(picture: Exclude<BrowserTabPicture, { kind: 'frame' }>): string {
  return picture.kind === 'waiting' ? 'waiting' : `${picture.kind}:${picture.reason}`
}
