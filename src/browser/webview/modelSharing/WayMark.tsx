/** Contract: how two computers are connected now (F-47), as an icon whose words show on hover and on focus. */
import { CloudIcon, ZapIcon } from 'lucide-react'

import { useT } from '../i18n'
import { IconMark } from './IconMark'

export function WayMark({ way, testId }: { way: 'direct' | 'relay'; testId: string }) {
  const t = useT()
  return way === 'direct'
    ? <IconMark icon={ZapIcon} filled tone="good" text={t('settings.models.shared.wayDirect')} testId={testId} data-way={way} />
    : <IconMark icon={CloudIcon} text={t('settings.models.shared.wayRelay')} testId={testId} data-way={way} />
}
