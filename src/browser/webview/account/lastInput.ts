/**
 * Contract: whether the person last used the keyboard to move about, for focus
 * that code gives (a panel that opens, a dialog that closes). The browser alone
 * cannot tell: back from another window it frames a control that was reached by mouse.
 */
import { useSyncExternalStore } from 'react'

const KEYS = new Set(['Tab', 'Enter', ' ', 'Escape', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

let byKeys = false
const watchers = new Set<() => void>()

function note(next: boolean): void {
  if (next === byKeys) return
  byKeys = next
  for (const watcher of watchers) watcher()
}
const onKey = (event: KeyboardEvent): void => { if (KEYS.has(event.key)) note(true) }
const onPointer = (): void => note(false)

function watch(watcher: () => void): () => void {
  if (watchers.size === 0) {
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
  }
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
    if (watchers.size > 0) return
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('pointerdown', onPointer, true)
  }
}

export const useByKeys = (): boolean => useSyncExternalStore(watch, () => byKeys)

/** For a container: its controls have no focus frame while the mouse is used. A text field keeps its own. */
export const NO_FRAME = '[&_:focus-visible:not(input)]:outline-none! focus-visible:outline-none!'
