/** Contract: says that an opened invite link cannot be shown here, and why (F-47). */
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { useT } from '../i18n'
import type { InviteArrival } from './arrivingInvite'

export function InviteTroubleDialog({ arrival: { trouble, retry, dismiss } }: { arrival: InviteArrival }) {
  const t = useT()
  if (!trouble) return null
  const needsBeta = trouble === 'needsBeta'
  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent data-testid="shared-link-trouble" data-trouble={trouble}>
        <DialogHeader>
          <DialogTitle>{t(needsBeta ? 'settings.models.shared.linkNeedsBetaTitle' : 'settings.models.shared.linkUnavailableTitle')}</DialogTitle>
          <DialogDescription>
            {t(needsBeta ? 'settings.models.shared.linkNeedsBetaBody' : 'settings.models.shared.linkUnavailableBody')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {needsBeta ? null : (
            <Button variant="outline" size="sm" onClick={retry} data-testid="shared-link-retry">
              {t('thread.tryAgain')}
            </Button>
          )}
          <Button size="sm" autoFocus onClick={dismiss} data-testid="shared-link-close">
            {t('settings.models.shared.linkClose')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
