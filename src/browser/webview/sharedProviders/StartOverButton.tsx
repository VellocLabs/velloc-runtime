/** Contract: the way on for who uses shared models and can open none of them on this computer again (F-47). */
import { useState } from 'react'

import { Button } from '@/components/ui/button'

import { useT } from '../i18n'
import { StartOverSharedDialog } from '../modelSharing/PersonDialogs'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'

/** Asks first. `onDone`: it was done, and the shared providers of this computer are gone. */
export function StartOverButton({ conn, onDone }: { conn: ModelSharingConnection; onDone?: () => void }) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  const close = (): void => setAsking(false)
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setAsking(true)} data-testid="shared-start-over">
        {t('modelSharing.startOver.open')}
      </Button>
      {asking ? (
        <StartOverSharedDialog
          conn={conn}
          onClose={close}
          onDone={() => {
            close()
            onDone?.()
          }}
        />
      ) : null}
    </>
  )
}
