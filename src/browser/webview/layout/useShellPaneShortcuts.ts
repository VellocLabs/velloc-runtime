import { useEffect, type RefObject } from 'react'
import { paneShortcutFor, paneShortcutYieldsToTerminal, paneShortcutStep } from './paneShortcuts'
import { toggleFilesTreeVisible } from '../panes/filesTreePrefs'
import { panesIn, setMaximized, type SidePaneKind, type SessionPaneRecord } from './paneLayout'
import { CLI_SESSION_PANES } from '../shellPaneActions'
import type { OpenSidePane } from '../openSidePane'

export interface ShellPaneShortcutsInputs {
  activeSessionIdRef: RefObject<string>
  settingsOpenRef: RefObject<boolean>
  readPaneRecord: (sessionId: string) => SessionPaneRecord
  activeCliRef: RefObject<string | undefined>
  focusedPaneRef: RefObject<Map<string, SidePaneKind>>
  lastClosedPaneRef: RefObject<Map<string, SidePaneKind>>
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  openSidePane: OpenSidePane
  closePaneFor: (kind: SidePaneKind) => void
  togglePane: (kind: SidePaneKind) => void
}

/** Pane keyboard shortcuts (F-9) on the active session's layout, while Settings is closed. */
export function useShellPaneShortcuts({
  activeSessionIdRef, settingsOpenRef, readPaneRecord, activeCliRef, focusedPaneRef,
  lastClosedPaneRef, updatePaneRecord, openSidePane, closePaneFor, togglePane,
}: ShellPaneShortcutsInputs) {
  // Pane shortcuts (F-9): Diff toggles, the focused pane closes or
  // expands, the last closed pane reopens, the Files tree shows or hides
  // while focus is in the Files pane. Not while Settings covers the area.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || settingsOpenRef.current) return
      const shortcut = paneShortcutFor(event)
      if (!shortcut) return
      if (shortcut.action === 'toggle-files-tree') {
        const focused = document.activeElement
        if (!(focused instanceof Element) || !focused.closest('[data-pane="files"]')) return
        event.preventDefault()
        toggleFilesTreeVisible()
        return
      }
      const focused = document.activeElement
      if (paneShortcutYieldsToTerminal(shortcut, focused instanceof Element ? focused : null)) return
      const id = activeSessionIdRef.current
      if (!id) return
      const cli = activeCliRef.current
      const record = readPaneRecord(id)
      const step = paneShortcutStep(shortcut, {
        panes: panesIn(record.layout),
        focused: focusedPaneRef.current.get(id),
        maximized: record.maximized,
        lastClosed: lastClosedPaneRef.current.get(id),
        offered: cli ? CLI_SESSION_PANES : undefined,
      })
      // In a CLI session a shortcut that changes nothing is the CLI's key
      // (Ctrl+\ is its quit signal).
      if (!step && cli) return
      event.preventDefault()
      if (!step) return
      switch (step.do) {
        case 'toggle':
          togglePane(step.kind)
          break
        case 'close':
          closePaneFor(step.kind)
          break
        case 'maximize': {
          const kind = step.kind
          updatePaneRecord(r => setMaximized(r, kind))
          break
        }
        case 'open':
          openSidePane(step.kind)
          break
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [readPaneRecord, togglePane, closePaneFor, openSidePane, updatePaneRecord])
  return {

  }
}
