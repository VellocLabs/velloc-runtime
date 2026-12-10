// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import {
  ComposerModePicker,
  PermissionModeProvider,
} from '../components/assistant-ui/thread'
import { pickerModes } from '../permissions/sessionModes'

/** Each permission-mode menu row carries a title and a one-line description (F-13). */

afterEach(() => {
  cleanup()
})

function open(bypassDisabled: boolean) {
  const { container } = render(
    createElement(
      PermissionModeProvider,
      {
        value: { mode: 'plan', isActive: true, setMode: vi.fn(), bypassDisabled, known: true },
      },
      createElement(ComposerModePicker),
    ),
  )
  fireEvent.click(container.querySelector('.aui-composer-mode-pill') as HTMLElement)
  return container.querySelector('[role="menu"]') as HTMLElement
}

const rows = (menu: HTMLElement) => [...menu.querySelectorAll('[role="menuitemradio"]')]
const part = (row: Element, cls: string) => row.querySelector(cls)?.textContent?.trim() ?? ''

describe('permission-mode menu descriptions', () => {
  it.each([false, true])('gives every offered mode a distinct description (bypassDisabled=%s)', bypassDisabled => {
    const menu = open(bypassDisabled)
    const items = rows(menu)
    expect(items).toHaveLength(pickerModes(bypassDisabled).length)
    const descs = items.map(r => part(r, '.aui-composer-mode-desc'))
    for (const d of descs) expect(d).not.toBe('')
    expect(new Set(descs).size).toBe(descs.length)
    for (const r of items) {
      expect(part(r, '.aui-composer-mode-title')).not.toBe('')
      expect(part(r, '.aui-composer-mode-desc')).not.toBe(part(r, '.aui-composer-mode-title'))
    }
  })

  it('names the menu by its heading', () => {
    const menu = open(false)
    const id = menu.getAttribute('aria-labelledby')
    expect(id).toBeTruthy()
    const heading = menu.ownerDocument.getElementById(id as string)
    expect(heading?.textContent?.trim()).not.toBe('')
    expect(heading?.getAttribute('role')).not.toBe('menuitemradio')
  })

  it('checks only the current mode', () => {
    const menu = open(false)
    const checked = rows(menu).map(r => r.getAttribute('aria-checked') === 'true')
    expect(checked.filter(Boolean)).toHaveLength(1)
    expect(checked[pickerModes(false).indexOf('plan')]).toBe(true)
  })
})
