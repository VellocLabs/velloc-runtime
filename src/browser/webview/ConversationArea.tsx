import { useContext, type ReactNode } from 'react'

import { SessionAreaVisibleContext } from './sessionAreaVisibility'

/**
 * The conversation's place beside the sidebar. A page that covers it hides it without unmounting it, and
 * only what is inside is told that it is off screen: the sidebar still shows. `contents` keeps the child a
 * flex child of the session area.
 */
export function ConversationArea({ covered, children }: { covered: boolean; children: ReactNode }) {
  const areaVisible = useContext(SessionAreaVisibleContext)
  return (
    <SessionAreaVisibleContext.Provider value={areaVisible && !covered}>
      <div className={covered ? 'hidden' : 'contents'}>{children}</div>
    </SessionAreaVisibleContext.Provider>
  )
}
