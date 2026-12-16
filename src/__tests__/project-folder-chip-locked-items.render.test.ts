// @vitest-environment happy-dom
/**
 * The started session's folder menu: "Open repository on GitHub" appears only with the folder's GitHub page
 * and opens the repository page; "Open in terminal pane" appears with a terminal-pane handler and opens it.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  WorkspaceStore,
  resetWorkspaceStoreForTests,
} from '../browser/webview/workspaceStore'
import {
  CurrentProjectFolderChip,
  ProjectFolderProvider,
  type ProjectFolderControls,
} from '../components/assistant-ui/thread'

beforeEach(() => resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined)))
afterEach(() => {
  cleanup()
  resetWorkspaceStoreForTests()
})

function lockedControls(extra: Partial<ProjectFolderControls>): ProjectFolderControls {
  return {
    templateType: 'code',
    canPick: true,
    projectRoot: '/work/alpha',
    needsProjectFolder: false,
    locked: true,
    onSelectFolder: vi.fn(),
    onRevealFolder: vi.fn(),
    ...extra,
  }
}

function openMenu(value: ProjectFolderControls): HTMLElement {
  render(createElement(ProjectFolderProvider, { value }, createElement(CurrentProjectFolderChip)))
  fireEvent.click(screen.getByRole('button', { name: /alpha/ }))
  return screen.getByRole('menu')
}

const labels = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll('[role="menuitem"]')).map(el => el.textContent ?? '')

describe('CurrentProjectFolderChip — repository and terminal items', () => {
  it('lists both items in order and opens the GitHub page', () => {
    const onOpenExternalUrl = vi.fn()
    const onOpenTerminalPane = vi.fn()
    const menu = openMenu(lockedControls({
      repositoryUrl: 'https://github.com/acme/widgets',
      onOpenExternalUrl,
      onOpenTerminalPane,
    }))
    expect(labels(menu)).toEqual([
      'Show in Explorer',
      'Open repository on GitHub',
      'Copy path',
      'Open in terminal pane',
    ])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open repository on GitHub' }))
    expect(onOpenExternalUrl).toHaveBeenCalledWith('https://github.com/acme/widgets')
  })

  it('opens the terminal pane', () => {
    const onOpenTerminalPane = vi.fn()
    openMenu(lockedControls({ onOpenTerminalPane }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in terminal pane' }))
    expect(onOpenTerminalPane).toHaveBeenCalledTimes(1)
  })

  it('hides the repository item without a GitHub page', () => {
    const menu = openMenu(lockedControls({ onOpenExternalUrl: vi.fn() }))
    expect(labels(menu)).toEqual(['Show in Explorer', 'Copy path'])
  })
})
