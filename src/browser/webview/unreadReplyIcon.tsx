import type { FC } from 'react'
import { useT } from './i18n'

const BUBBLE_PATH =
  'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719'
const DOT_XS = [8, 12, 16] as const

/**
 * The mark after a session row's title while the session has replies this
 * client has not seen (F-17): a speech bubble in the title's colour that
 * squeezes and bounces its three dots each time it appears or the count
 * changes, then keeps its dots breathing. Spoken as the unread count; the
 * picture is the same for any count.
 */
export const UnreadReplyIcon: FC<{ count: number }> = ({ count }) => {
  const t = useT()
  return (
    <svg
      // Re-keyed by count so the motion replays when a reply arrives.
      key={count}
      role="img"
      aria-label={t('sidebar.unreadCount', { count })}
      data-slot="session-row-unread"
      data-count={count}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="nexus-unread-reply size-3.5 shrink-0"
    >
      <g className="nexus-unread-reply-bubble">
        <path d={BUBBLE_PATH} />
        {DOT_XS.map((x) => (
          <path key={x} className="nexus-unread-reply-dot" d={`M${x} 12h.01`} />
        ))}
      </g>
    </svg>
  )
}
