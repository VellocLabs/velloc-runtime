import { BotMessageSquare } from 'lucide-react'
import type { FC } from 'react'
import { useT } from './i18n'

/**
 * The mark after a session row's title while the session has replies this
 * client has not seen (F-17): a bot-message icon in the title's colour, spoken
 * as the unread count; the picture is the same for any count.
 */
export const UnreadReplyIcon: FC<{ count: number }> = ({ count }) => {
  const t = useT()
  return (
    <BotMessageSquare
      role="img"
      aria-label={t('sidebar.unreadCount', { count })}
      data-slot="session-row-unread"
      data-count={count}
      className="nexus-unread-reply size-4 shrink-0"
    />
  )
}
