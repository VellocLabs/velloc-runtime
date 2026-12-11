/**
 * What had focus in a session's view, and the caret in it (F-43): the `focus` part of the session's
 * view. An element that can be remembered carries `data-view-focus="<name>"`; a text input or
 * textarea with the attribute keeps its selection, and any other element can keep one through an
 * adapter (`setFocusAdapter`). Only the shown element of that name is ever focused again.
 */
import { pathCompareKey } from '../../../utils/runtimePaths'
import type { CaretMemory, FocusMemory } from './sessionViewRecord'
import { isFocusTargetName } from './sessionViewRecord'

export const FOCUS_TARGET_ATTRIBUTE = 'data-view-focus'

/** The composer's name: the default focus of a session with nothing remembered. */
export const COMPOSER_FOCUS_TARGET = 'composer'

export type FocusAdapter = {
  getCaret(): CaretMemory | null
  /** Focus the element with this caret (clamped to its content), or with its own when null. */
  focus(caret: CaretMemory | null): void
}

const adapters = new WeakMap<Element, FocusAdapter>()

/** Give a non-text element a caret; `null` removes it. */
export function setFocusAdapter(element: Element, adapter: FocusAdapter | null): void {
  if (adapter) adapters.set(element, adapter)
  else adapters.delete(element)
}

function isTextControl(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && ['text', 'search', 'url', 'email', ''].includes(element.type))
}

/**
 * Whether a saved caret belongs to the file now focused. A caret that names no file
 * (an older record) or a view that knows none is unknown, so it applies.
 */
export function caretAppliesToFile(caret: CaretMemory, file: string | undefined): boolean {
  if (file === undefined || caret.file === undefined) return true
  return pathCompareKey(caret.file) === pathCompareKey(file)
}

/** The remembered target holding `element`, or null when it is in none. */
export function focusTargetOf(element: Element | null): HTMLElement | null {
  const target = element?.closest<HTMLElement>(`[${FOCUS_TARGET_ATTRIBUTE}]`) ?? null
  return target && isFocusTargetName(target.getAttribute(FOCUS_TARGET_ATTRIBUTE)) ? target : null
}

/** What `element` (the focused one) would be remembered as; null when it is in no target. */
export function readFocusMemory(element: Element | null): FocusMemory | null {
  const target = focusTargetOf(element)
  if (!target) return null
  const name = target.getAttribute(FOCUS_TARGET_ATTRIBUTE) as string
  const adapter = adapters.get(target)
  if (adapter) {
    const caret = adapter.getCaret()
    return caret ? { target: name, caret } : { target: name }
  }
  if (isTextControl(target) && target.selectionStart !== null && target.selectionEnd !== null) {
    const caret: CaretMemory = { start: target.selectionStart, end: target.selectionEnd }
    if (target.selectionDirection === 'backward') caret.backward = true
    return { target: name, caret }
  }
  return { target: name }
}

function isShown(element: HTMLElement): boolean {
  return element.isConnected && element.getClientRects().length > 0
}

/** The shown element named `name` inside `scope`, or null. */
export function findFocusTarget(scope: ParentNode, name: string): HTMLElement | null {
  if (!isFocusTargetName(name)) return null
  for (const element of scope.querySelectorAll<HTMLElement>(`[${FOCUS_TARGET_ATTRIBUTE}="${name}"]`)) {
    if (isShown(element)) return element
  }
  return null
}

const FOCUSABLE = 'textarea, input, select, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/**
 * Focus `memory`'s element inside `scope` and put its caret back (clamped to the text now there).
 * With `waitForText`, a text control whose text is still shorter than the caret (a draft not yet
 * put back) counts as not ready. Returns false when no such element is ready or it would not take
 * focus.
 */
export function applyFocusMemory(
  scope: ParentNode,
  memory: FocusMemory,
  options: { waitForText?: boolean } = {},
): boolean {
  const target = findFocusTarget(scope, memory.target)
  if (!target) return false
  if (options.waitForText && memory.caret && isTextControl(target) && target.value.length < memory.caret.end) {
    return false
  }
  const adapter = adapters.get(target)
  if (adapter) {
    adapter.focus(memory.caret ?? null)
  } else if (isTextControl(target)) {
    target.focus({ preventScroll: true })
    if (memory.caret) {
      const length = target.value.length
      target.setSelectionRange(
        Math.min(memory.caret.start, length),
        Math.min(memory.caret.end, length),
        memory.caret.backward ? 'backward' : 'forward',
      )
    }
  } else {
    const focusable = target.matches(FOCUSABLE) ? target : target.querySelector<HTMLElement>(FOCUSABLE)
    focusable?.focus({ preventScroll: true })
  }
  const active = target.ownerDocument.activeElement
  return active !== null && target.contains(active)
}
