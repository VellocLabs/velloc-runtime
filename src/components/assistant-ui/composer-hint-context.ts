import { createContext, useContext } from 'react'

/**
 * One session's composer hint as the page reads it (F-46): the line published
 * on `hint/<sessionId>`, or null when the session offers none.
 */
export const ComposerHintContext = createContext<string | null>(null)

export function useComposerHintContext(): string | null {
  return useContext(ComposerHintContext)
}

/**
 * The hint the composer offers right now. It gives way to a running turn, to
 * a question waiting for an answer, to a mod's own suggestion and to anything
 * already in the box.
 */
export function composerHintOffered(input: {
  hint: string | null
  isRunning: boolean
  isBlocked: boolean
  modSuggestion: string | null
  modVirtualText: object | null
}): string | null {
  if (input.hint === null || input.hint.trim() === '') return null
  if (input.isRunning || input.isBlocked) return null
  if (input.modSuggestion !== null || input.modVirtualText !== null) return null
  return input.hint
}

/** Whether `key` on a box holding `text` takes the offered hint. */
export function takesComposerHint(key: string, text: string, offered: string | null): offered is string {
  return offered !== null && text === '' && (key === 'Tab' || key === 'ArrowRight')
}
