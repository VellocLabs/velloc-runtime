/**
 * The UI sans font follows the host's `fontFamily` fact: the CSS font-family list Chrome's own
 * WebUI pages use for the UI locale. Without one, the stack in index.html stays. (P-2)
 */

import type { HostFacts } from '../bridge/hostFacts'

export const UI_SANS_FONT_PROPERTY = '--font-geist-sans'

type StyleTarget = { style: Pick<CSSStyleDeclaration, 'setProperty'> }

/** Applies the host's list; returns whether one was applied. */
export function applyUiFontFamily(root: StyleTarget, facts: HostFacts | undefined): boolean {
  const fontFamily = facts?.fontFamily
  if (!fontFamily) return false
  root.style.setProperty(UI_SANS_FONT_PROPERTY, fontFamily)
  return true
}

export const FALLBACK_UI_LANGUAGE = 'en'

/**
 * The page `lang` follows the host's `uiLanguage` fact, as chrome://settings' does, so Blink picks
 * the same CJK fallback font; `en` without one. Returns the language set. (P-2)
 */
export function applyUiLanguage(root: { lang: string }, facts: HostFacts | undefined): string {
  root.lang = facts?.uiLanguage ?? FALLBACK_UI_LANGUAGE
  return root.lang
}
