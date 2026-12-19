/**
 * The product names of the desktop browsers the share link can open in as an
 * app window (F-24). Proper nouns, the same in every language: the sentence
 * around a name comes from the message catalog.
 */
import type { AppWindowBrowser } from '../../bridge/protocol/appWindow'

export const APP_BROWSER_NAMES: Record<AppWindowBrowser, string> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
}
