import type { FC } from 'react'
import { useT } from './i18n'

export const UNREAD_NEW_ICON_URL = `${import.meta.env.BASE_URL}unread-new.svg`

/**
 * The mark after a session row's title while the session has replies this
 * client has not seen (F-17). Spoken as the unread count; the picture is the
 * same for any count and keeps its own colours.
 */
export const UnreadNewIcon: FC<{ count: number }> = ({ count }) => {
  const t = useT()
  return (
    <img
      src={UNREAD_NEW_ICON_URL}
      alt={t('sidebar.unreadCount', { count })}
      data-slot="session-row-unread"
      data-count={count}
      draggable={false}
      className="-ms-1 mt-0.5 size-4 shrink-0 self-start select-none"
    />
  )
}
