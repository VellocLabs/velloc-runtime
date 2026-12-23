/**
 * Said in place of the share link while only this computer can connect (F-24),
 * which is how voice switches remote access on: letting other devices in is a
 * second step, confirmed with the same warning as switching it on.
 */
import * as React from 'react'

import { Button } from '@/components/ui/button'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import { useT } from '../i18n'

export function LocalOnlyNote({
  connection,
  canSetAccess,
}: {
  connection: Pick<RuntimeConnection, 'request'>
  canSetAccess: boolean
}) {
  const t = useT()
  const [asking, setAsking] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const allow = () => {
    setAsking(false)
    setFailed(false)
    // An enable that names no address listens on every network.
    connection.request('remote.setAccess', { enabled: true }).catch(() => setFailed(true))
  }
  return (
    <div className="flex flex-col items-start gap-2 px-2 py-1" data-testid="remote-local-only">
      <p className="text-muted-foreground text-sm">{t('remote.localOnly.note')}</p>
      {asking ? (
        <div
          role="group"
          aria-label={t('settings.remoteAccess.confirmEnableTitle')}
          data-testid="remote-local-only-confirm"
          className="flex flex-col gap-2 rounded-md bg-muted/60 p-2"
        >
          <p className="text-xs text-muted-foreground">{t('settings.remoteAccess.confirmEnableBody')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAsking(false)}>
              {t('settings.remoteAccess.cancel')}
            </Button>
            <Button type="button" size="sm" autoFocus data-testid="remote-local-only-confirm-button" onClick={allow}>
              {t('remote.localOnly.allow')}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="remote-local-only-allow"
          disabled={!canSetAccess}
          onClick={() => setAsking(true)}
        >
          {t('remote.localOnly.allow')}
        </Button>
      )}
      {failed ? (
        <p role="status" className="text-xs text-destructive">
          {t('topbar.remoteConnect.toggleFailed')}
        </p>
      ) : null}
    </div>
  )
}
