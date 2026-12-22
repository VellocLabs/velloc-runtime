import { useRef, useState, useReducer, useMemo } from 'react'
import { useSidebarCollapsed } from '../sidebarCollapsedPref'
import { stepRightPanelPresence, initialRightPanelPresence } from './rightPanelPresence'
import {
  createShellHandleToggleSidebar,
  createShellSessionAreaRef,
  readSavedSidebarWidth,
  createShellHandleSidebarResize,
  createShellHandleSidebarResizeStart,
  createShellHandleSidebarResizeEnd,
} from '../shellSidebarActions'
import { readViewportWidth } from './computeLayout'

/** The sidebar's form and width, the right panel's presence, and the measured session area the shell's layout is resolved against (F-9). */
export function useShellSidebarFrame() {
  // The person's sidebar choice (expanded / icon rail), global across
  // sessions and windows. The drawn form comes from `resolveShellLayout`: a
  // narrow session area hides the sidebar without touching this choice, and
  // the topbar toggle then opens the peek drawer instead (F-9).
  const sidebarCollapsed = useSidebarCollapsed()
  const sidebarCollapsedRef = useRef(sidebarCollapsed)
  sidebarCollapsedRef.current = sidebarCollapsed
  const [sidebarPeek, setSidebarPeek] = useState(false)
  const sidebarHiddenRef = useRef(false)
  const sidebarRailRef = useRef(false)
  // How the open side region is presented beyond its docked form (F-9): an
  // agent-opened float, a settled float's held width. Each writer reports
  // its event.
  const [rightPanelPresence, presentRightPanel] = useReducer(
    stepRightPanelPresence,
    undefined,
    initialRightPanelPresence,
  )
  const rightPanelPresenceRef = useRef(rightPanelPresence)
  rightPanelPresenceRef.current = rightPanelPresence
  const handleToggleSidebar = useMemo(
    () => createShellHandleToggleSidebar(sidebarHiddenRef, setSidebarPeek, sidebarCollapsedRef),
    [],
  )
  // The session area's width, which the whole shell layout follows. A hidden
  // area (Settings open) reports 0 and is ignored: the last width stands.
  const [sessionAreaWidth, setSessionAreaWidth] = useState(readViewportWidth)
  const sessionAreaObserverRef = useRef<ResizeObserver | null>(null)
  const sessionAreaRef = useMemo(
    () => createShellSessionAreaRef(sessionAreaObserverRef, setSessionAreaWidth),
    [],
  )

  // Draggable sidebar width. Lives at shell scope so the splitter
  // (rendered between the lifted Sidebar and the conversation section)
  // and the Sidebar itself read the same value. Persisted on drag-end
  // and on every keyboard step; pointermove updates state without
  // hitting localStorage so a fast drag doesn't thrash storage.
  const [sidebarWidth, setSidebarWidth] = useState(() => readSavedSidebarWidth())
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  // Mirrors `isResizingSidebar` for the resize callback. The callback
  // closes over its deps once per change; using state in the closure
  // would mean keyboard ArrowLeft/Right (which fires without a prior
  // resize-start) sees `isResizingSidebar=false` and persists every
  // step — fine — while pointermove during a drag sees `true` and
  // skips persistence. A ref keeps both reads synchronous without an
  // extra dep on the callback.
  const isResizingSidebarRef = useRef(false)
  isResizingSidebarRef.current = isResizingSidebar

  const handleSidebarResize = useMemo(
    () => createShellHandleSidebarResize(setSidebarWidth, isResizingSidebarRef),
    [],
  )
  const handleSidebarResizeStart = useMemo(
    () => createShellHandleSidebarResizeStart(setIsResizingSidebar),
    [],
  )
  const handleSidebarResizeEnd = useMemo(
    () => createShellHandleSidebarResizeEnd(setIsResizingSidebar, sidebarWidth),
    [sidebarWidth],
  )
  return {
    sidebarCollapsed, sidebarPeek, setSidebarPeek, sidebarHiddenRef, sidebarRailRef,
    rightPanelPresence, presentRightPanel, handleToggleSidebar, sessionAreaWidth, sessionAreaRef,
    sidebarWidth, isResizingSidebar, handleSidebarResize, handleSidebarResizeStart,
    handleSidebarResizeEnd,
  }
}
