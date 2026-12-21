import * as React from 'react'
import type { ReactElement } from 'react'

import type { SessionTabEntry } from '../../bridge/protocol/session'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import { useT } from '../i18n'
import { tabLabel } from '../panes/BrowserPaneChrome'
import { BrowserTabPictureArea } from './BrowserTabPictureArea'
import { useBrowserTabPicture } from './browserViewClient'

export type BrowserPicturePaneBodyProps = {
  /** The page's runtime connection. */
  open: (() => Promise<RuntimeConnection>) | undefined
  sessionId: string
  /** The tab the pane shows; none shows the waiting line. */
  tab: SessionTabEntry | null
}

/** The browser pane's body on a paired device (F-24): watches the shown tab while it is mounted. */
export function BrowserPicturePaneBody({ open, sessionId, tab }: BrowserPicturePaneBodyProps): ReactElement {
  const t = useT()
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null)
  const holdSize = React.useCallback((next: { width: number; height: number }) => {
    setSize(prev => prev ?? next)
  }, [])
  const target = sessionId && tab && size
    ? { sessionId, tabId: tab.id, maxWidth: size.width, maxHeight: size.height }
    : null
  const picture = useBrowserTabPicture(open, target)
  return (
    <BrowserTabPictureArea
      picture={picture}
      title={tab ? tabLabel(tab, t('pane.browser.newTab')) : ''}
      onSize={holdSize}
    />
  )
}
