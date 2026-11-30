// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import {
  ComposerModePicker,
  PermissionModeProvider,
} from '../components/assistant-ui/thread'
import { permissionStateKnown } from '../permissions/sessionModes'
import { threadContentKey } from '../browser/webview/assistantUiAdapter'

/**
 * The composer's permission-mode pill opens its menu only once a snapshot
 * carries the session's permission state (F-13).
 */

afterEach(() => {
  cleanup()
})

function picker(known: boolean | undefined, bypassDisabled: boolean, setMode = vi.fn()) {
  return createElement(
    PermissionModeProvider,
    { value: { mode: 'default', isActive: true, setMode, bypassDisabled, known } },
    createElement(ComposerModePicker),
  )
}

const pill = (c: HTMLElement) =>
  c.querySelector('.aui-composer-mode-pill') as HTMLButtonElement
const rows = (c: HTMLElement) =>
  [...c.querySelectorAll('.aui-composer-mode-menu [role="menuitemradio"]')]

describe('mode picker before the permission state is known', () => {
  it('keeps the pill disabled and opens no menu', () => {
    const { container } = render(picker(false, false))
    expect(pill(container).disabled).toBe(true)
    fireEvent.click(pill(container))
    expect(container.querySelector('.aui-composer-mode-menu')).toBeNull()
  })

  it('does not cycle the mode with Ctrl+Shift+M', () => {
    const setMode = vi.fn()
    render(picker(false, false, setMode))
    fireEvent.keyDown(document, { key: 'M', ctrlKey: true, shiftKey: true })
    expect(setMode).not.toHaveBeenCalled()
  })

  it('opens with the settled row set once known', () => {
    const { container, rerender } = render(picker(false, false))
    rerender(picker(true, true))
    fireEvent.click(pill(container))
    const labels = rows(container).map(r => r.textContent ?? '')
    expect(labels).toHaveLength(3)
    expect(labels.some(l => l.includes('Bypass'))).toBe(false)
  })

  it('closes an open menu when the state becomes unknown again', () => {
    const { container, rerender } = render(picker(true, false))
    fireEvent.click(pill(container))
    expect(rows(container)).toHaveLength(4)
    rerender(picker(false, false))
    expect(container.querySelector('.aui-composer-mode-menu')).toBeNull()
    rerender(picker(true, false))
    expect(container.querySelector('.aui-composer-mode-menu')).toBeNull()
  })

  it('treats an absent flag as known', () => {
    const { container } = render(picker(undefined, false))
    expect(pill(container).disabled).toBe(false)
  })
})

describe('permissionStateKnown', () => {
  it('is false without a snapshot', () => {
    expect(permissionStateKnown(null)).toBe(false)
    expect(permissionStateKnown(undefined)).toBe(false)
  })

  it('is false for a provisional snapshot without the restored mode', () => {
    expect(permissionStateKnown({ initialized: false })).toBe(false)
  })

  it('is true for a provisional snapshot that carries the mode', () => {
    expect(permissionStateKnown({ initialized: false, currentPermissionMode: 'default' })).toBe(true)
  })

  it('is true for an initialized snapshot', () => {
    expect(permissionStateKnown({ initialized: true })).toBe(true)
  })
})

describe('threadContentKey', () => {
  it('keeps the mounted session id until the first snapshot names it', () => {
    expect(threadContentKey(undefined, 's-1')).toBe('s-1')
    expect(threadContentKey('s-1', 's-1')).toBe('s-1')
  })

  it('follows the snapshot when it names another session', () => {
    expect(threadContentKey('s-2', 's-1')).toBe('s-2')
  })

  it('falls back to a placeholder with neither id', () => {
    expect(threadContentKey(undefined, undefined)).toBe('pending')
  })
})

describe('AssistantUiThread wiring (source)', () => {
  const src = readFileSync(
    join(__dirname, '..', 'browser', 'webview', 'AssistantUiThread.tsx'),
    'utf8',
  )

  it('keys the thread content with threadContentKey', () => {
    expect(src).toMatch(
      /<ToolCallDetailProvider\s+key=\{threadContentKey\(\s*state\.snapshot\?\.sessionId,\s*threadSessionId,?\s*\)\}/,
    )
  })

  it('passes known from permissionStateKnown to the mode picker', () => {
    expect(src).toMatch(
      /<PermissionModeProvider\s+value=\{[\s\S]{0,600}?known:\s*permissionStateKnown\(state\.snapshot\)/,
    )
  })
})
