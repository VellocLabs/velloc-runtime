/**
 * The switch that turns model sharing on or off, in Settings and on the
 * sharing screen (F-47). The first time on, it says what sharing means and
 * waits for a yes; off while someone's reply runs, it asks too.
 */
import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'

import type { ModelSharingState } from '../../modelShare/modelSharingState'
import { useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { DIALOG_CLASS, Fold } from './parts'
import { useSharingAct, useSharingLinkUp, type ModelSharingConnection } from './useModelSharing'

/** What sharing means for the person who shares; the screen shows all of it too. */
export const MEANING_KEYS: readonly MessageKey[] = ['modelSharing.howAccount', 'modelSharing.howReach', 'modelSharing.howRunning']
export const MORE_MEANING_KEYS: readonly MessageKey[] = [
  'modelSharing.howRateLimits', 'modelSharing.howContent', 'modelSharing.howDirect', 'modelSharing.howRelay',
]

export function SharingSwitch({
  state,
  conn,
  label,
  describedBy,
  testId,
  onTurnedOn,
}: {
  state: ModelSharingState
  conn: ModelSharingConnection
  label: string
  describedBy?: string
  testId: string
  onTurnedOn?: () => void
}) {
  const t = useT()
  const linkUp = useSharingLinkUp(conn)
  const { act, busy, failed } = useSharingAct(conn)
  const [asking, setAsking] = useState<'on' | 'off' | null>(null)
  /** How many had a reply in progress when the question came up. */
  const [people, setPeople] = useState(0)
  const switchRef = useRef<HTMLButtonElement>(null)
  const errorId = useId()
  // Turned on or off elsewhere: there is nothing left to ask.
  useEffect(() => setAsking(null), [state.on])

  const turn = async (on: boolean): Promise<void> => {
    setAsking(null)
    const done = await act('setOn', on ? { on, noticeRead: true } : { on })
    if (done && on) onTurnedOn?.()
  }
  const press = (on: boolean): void => {
    const replying = state.sharing?.using.replying ?? 0
    setPeople(replying)
    if (on && !state.noticeRead) setAsking('on')
    else if (!on && replying > 0) setAsking('off')
    else void turn(on)
  }
  const cancel = (
    <Button variant="outline" size="sm" autoFocus onClick={() => setAsking(null)} data-testid="model-sharing-cancel">
      {t('modelSharing.cancel')}
    </Button>
  )
  return (
    <>
      <Switch
        ref={switchRef}
        checked={state.on}
        disabled={!linkUp || busy}
        onCheckedChange={press}
        aria-label={label}
        aria-describedby={failed ? errorId : describedBy}
        title={linkUp ? undefined : t('settings.models.sharing.unavailable')}
        data-testid={testId}
      />
      {failed ? (
        <span id={errorId} role="alert" className="text-destructive text-xs">
          {t('modelSharing.actionFailed')}
        </span>
      ) : null}
      <Dialog open={asking !== null} onOpenChange={open => (open ? undefined : setAsking(null))}>
        <DialogContent
          {...(asking === 'on' ? { 'aria-describedby': undefined, className: DIALOG_CLASS } : {})}
          data-testid={`model-sharing-confirm-${asking ?? 'none'}`}
          onCloseAutoFocus={event => {
            event.preventDefault()
            switchRef.current?.focus()
          }}
        >
          {asking === 'on' ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('modelSharing.confirmEnableTitle')}</DialogTitle>
              </DialogHeader>
              <ul className="flex list-disc flex-col gap-1.5 ps-[18px] text-sm">
                {MEANING_KEYS.map(key => (
                  <li key={key}>{t(key)}</li>
                ))}
              </ul>
              <Fold title={t('modelSharing.learnMore')} testId="model-sharing-learn-more">
                <ul className="flex list-disc flex-col gap-1.5 ps-[18px] text-muted-foreground text-xs">
                  {MORE_MEANING_KEYS.map(key => <li key={key}>{t(key)}</li>)}
                </ul>
              </Fold>
              <p className="font-semibold text-sm">{t('modelSharing.confirmEnableNote')}</p>
              <DialogFooter>
                {cancel}
                <Button size="sm" onClick={() => void turn(true)} data-testid="model-sharing-confirm">
                  {t('modelSharing.confirmEnableButton')}
                </Button>
              </DialogFooter>
            </>
          ) : asking === 'off' ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('modelSharing.disableConfirmTitle')}</DialogTitle>
                <DialogDescription>
                  {people === 1 ? t('modelSharing.disableConfirmBodyOne') : t('modelSharing.disableConfirmBody', { count: people })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                {cancel}
                <Button size="sm" variant="destructive" onClick={() => void turn(false)} data-testid="model-sharing-confirm">
                  {t('modelSharing.disableConfirmButton')}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
