// @vitest-environment happy-dom
/**
 * The project-folder chip menu, gated by capability: "Show in Explorer" (`ui.revealProjectFolder`) and "Open
 * folder…" (`ui.pickProjectFolder`) are `full`. A client that may use the known folders keeps "Open folder…",
 * which says to use the desktop; an observer gets neither. Grants come from the real scope tables (`advertsForScope`).
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { ScopeMode } from '../browser/runtimeProtocol'
import { addRecentFolder } from '../browser/webview/recentFoldersStorage'
import {
  RuntimeCapabilitiesContext,
  type CapabilityQuery,
} from '../browser/webview/useCan'
import {
  WorkspaceStore,
  resetWorkspaceStoreForTests,
} from '../browser/webview/workspaceStore'
import {
  CurrentProjectFolderChip,
  ProjectFolderProvider,
  type ProjectFolderControls,
} from '../components/assistant-ui/thread'
import { advertsForScope, queryFor } from './_helpers/capabilityQuery'

const CURRENT = '/work/alpha'
const RECENT = '/work/beta'

beforeEach(() => {
  // A fresh, unattached workspace store (no runtime, no storage) holding one
  // recent folder besides the current one, so the switcher has something to
  // list under every grant.
  resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
  addRecentFolder(RECENT)
})

afterEach(() => {
  cleanup()
  resetWorkspaceStoreForTests()
})

function controls(): ProjectFolderControls {
  return {
    templateType: 'agent',
    canPick: true,
    projectRoot: CURRENT,
    needsProjectFolder: false,
    locked: false,
    onSelectFolder: vi.fn(),
    onOpenFolder: vi.fn(),
    onRevealFolder: vi.fn(),
  }
}

/** Render the chip and open its menu; returns the menu element. */
function openMenu(capabilities?: CapabilityQuery, value = controls()): HTMLElement {
  const chip = createElement(
    ProjectFolderProvider,
    { value },
    createElement(CurrentProjectFolderChip),
  )
  render(
    capabilities
      ? createElement(RuntimeCapabilitiesContext.Provider, { value: capabilities }, chip)
      : chip,
  )
  fireEvent.click(screen.getByRole('button', { name: /alpha/ }))
  return screen.getByRole('menu')
}

function itemLabels(menu: HTMLElement): string[] {
  return Array.from(
    menu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'),
  ).map(el => el.textContent ?? '')
}

describe('CurrentProjectFolderChip — host-machine items follow the grant', () => {
  it.each([
    ['with no capability provider (the desktop tree)', undefined],
    ['for a full grant', queryFor(advertsForScope('full'))],
  ])('lists Open folder first %s', (_label, capabilities) => {
    const menu = openMenu(capabilities)
    expect(itemLabels(menu)).toEqual(['Open folder…', 'alpha', 'beta', 'Folders'])
  })

  it.each<ScopeMode>(['manager', 'control'])(
    'for a %s grant Open folder says to use the desktop and opens no picker',
    mode => {
      const value = controls()
      const menu = openMenu(queryFor(advertsForScope(mode)), value)
      expect(itemLabels(menu)).toEqual(['Open folder…', 'alpha', 'beta', 'Folders'])
      fireEvent.click(screen.getByRole('menuitem', { name: 'Open folder…' }))
      expect(screen.getByTestId('desktop-folder-notice').textContent).toContain('pick it from your folders here')
      expect(screen.queryByRole('menu')).toBeNull()
      expect(value.onOpenFolder).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
      expect(screen.queryByTestId('desktop-folder-notice')).toBeNull()
    },
  )

  it('is left out for an observe grant, which keeps the folders', () => {
    const menu = openMenu(queryFor(advertsForScope('observe')))
    expect(itemLabels(menu)).toEqual(['alpha', 'beta', 'Folders'])
  })

  it('is left out for a grant limited to some sessions', () => {
    const limited = { ...queryFor(advertsForScope('control')), allSessions: () => false }
    expect(itemLabels(openMenu(limited))).not.toContain('Open folder…')
  })

  it('the search field filters the folders by name or path', () => {
    addRecentFolder('/work/gamma')
    const menu = openMenu()
    const search = screen.getByRole('searchbox', { name: 'Search folders' })
    expect(menu.contains(search), 'the field sits outside the menu role').toBe(false)
    fireEvent.change(search, { target: { value: 'gam' } })
    expect(itemLabels(menu)).toEqual(['gamma'])
    fireEvent.change(search, { target: { value: '/work/' } })
    expect(itemLabels(menu)).toEqual(['gamma', 'beta', 'alpha'])
    fireEvent.change(search, { target: { value: 'nothing' } })
    expect(menu.textContent).toBe('No matches')
  })

  it('shows a folder the index gains while its menu is open', () => {
    const menu = openMenu()
    expect(itemLabels(menu)).not.toContain('gamma')

    act(() => {
      addRecentFolder('/work/gamma')
    })

    expect(itemLabels(menu)).toContain('gamma')
  })
})
