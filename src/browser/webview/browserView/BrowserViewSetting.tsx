import * as React from 'react'

import { Switch } from '@/components/ui/switch'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import {
  BROWSER_VIEW_CONFIG_TOPIC,
  type BrowserViewConfig,
} from '../../../browserView/browserViewProtocol'
import { useT } from '../i18n'
import { browserViewConfigOf } from './browserViewClient'

export type BrowserViewSettingProps = {
  conn: Pick<RuntimeConnection, 'request' | 'subscribe'>
  /** Renders the setting's frame: its group title and description around the switch. */
  frame: (title: string, description: string, body: React.ReactNode) => React.ReactNode
}

/**
 * The desktop's switch for showing its browser tabs on paired devices (F-24). Absent on a host that
 * cannot stream; the published `browserView/config` is the truth, so a refused write leaves the
 * switch where it was.
 */
export function BrowserViewSetting({ conn, frame }: BrowserViewSettingProps): React.ReactNode {
  const t = useT()
  const [config, setConfig] = React.useState<BrowserViewConfig | null>(null)
  React.useEffect(() => {
    let unsubscribe: (() => void) | null = null
    try {
      unsubscribe = conn.subscribe<unknown>(BROWSER_VIEW_CONFIG_TOPIC, event => {
        const next = browserViewConfigOf(event.payload)
        if (next) setConfig(next)
      })
    } catch {
      // A runtime without the capability has no such topic.
    }
    return () => unsubscribe?.()
  }, [conn])

  if (!config?.supported) return null
  return frame(
    t('settings.remoteAccess.browserViewTitle'),
    t('settings.remoteAccess.browserViewDescription'),
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <p className="text-sm">{t('settings.remoteAccess.browserViewToggle')}</p>
      <Switch
        checked={config.enabled}
        onCheckedChange={next => {
          void conn.request('browserView.setEnabled', { enabled: next }).catch(() => undefined)
        }}
        data-testid="remote-access-browser-view-toggle"
        aria-label={t('settings.remoteAccess.browserViewToggle')}
      />
    </div>,
  )
}
