/**
 * The shell sandbox's catalog lookups (F-44): the maps are plain objects, so an id
 * that names an Object.prototype member must not resolve to an inherited function.
 */
import { describe, expect, it } from 'vitest'
import type { MessageKey } from '../browser/webview/i18n/messages/en'
import type { TranslateFn } from '../browser/webview/i18n/translate'
import {
  failureText,
  gapText,
  isLimitGap,
  limitGapText,
  unavailableText,
} from '../browser/webview/shellSandbox/shellSandboxView'

const t = ((key: MessageKey) => key) as TranslateFn

const BACKEND = { unavailableReason: 'toString' } as unknown as Parameters<typeof unavailableText>[1]

describe('shell sandbox catalog lookups', () => {
  it('finds a known gap and its limit', () => {
    expect(gapText(t, 'hard-links')).toBe('shellSandbox.gap.hardLinks')
    expect(isLimitGap('edited-permissions-close-workspace')).toBe(true)
    expect(limitGapText(t, 'edited-permissions-close-workspace')).toBe(
      'shellSandbox.gap.editedPermissionsCloseWorkspace',
    )
  })

  it('never resolves an inherited Object.prototype member', () => {
    for (const id of ['toString', 'constructor', '__proto__']) {
      expect(isLimitGap(id)).toBe(false)
      expect(gapText(t, id)).toBe('shellSandbox.gap.unknown')
      expect(limitGapText(t, id)).toBe('shellSandbox.gap.unknown')
      expect(failureText(t, id)).toBe('shellSandbox.failure.other')
      expect(unavailableText(t, BACKEND)).toBe('shellSandbox.unavailable.unknown')
    }
  })
})
