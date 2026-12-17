// @vitest-environment happy-dom
/**
 * The branch chip's Switch branch submenu: lists the local branches with the
 * current one checked, filters by the search box, and a pick puts a switch
 * request in the composer instead of switching. Plus the runtime's branch list
 * read and parse.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const setText = vi.fn()
vi.mock('@assistant-ui/react', async importOriginal => ({
  ...(await importOriginal<typeof import('@assistant-ui/react')>()),
  useComposerRuntime: () => ({ setText }),
}))

import { ProjectBranchChip } from '../components/assistant-ui/project-folder-chip'
import { parseLocalBranches, readLocalBranches } from '../utils/projectBranch'

afterEach(() => {
  cleanup()
  setText.mockReset()
})

function openSwitch(branches?: string[]) {
  render(createElement(ProjectBranchChip, { branch: 'main', branches }))
  fireEvent.click(screen.getByRole('button', { name: /main/ }))
}

describe('ProjectBranchChip — Switch branch', () => {
  it('lists the branches with the current one checked', () => {
    openSwitch(['feature-a', 'main'])
    fireEvent.click(screen.getByRole('menuitem', { name: /Switch branch/ }))
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map(el => el.textContent)).toEqual(['feature-a', 'main'])
    expect(items.map(el => el.getAttribute('aria-checked'))).toEqual(['false', 'true'])
  })

  it('filters by the search box', () => {
    openSwitch(['feature-a', 'fix-b', 'main'])
    fireEvent.click(screen.getByRole('menuitem', { name: /Switch branch/ }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'FIX' } })
    expect(screen.getAllByRole('menuitemradio').map(el => el.textContent)).toEqual(['fix-b'])
  })

  it('a pick fills the composer and closes the menu', () => {
    openSwitch(['feature-a', 'main'])
    fireEvent.click(screen.getByRole('menuitem', { name: /Switch branch/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'feature-a' }))
    expect(setText).toHaveBeenCalledWith('Switch to the branch `feature-a`.')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('hovering Switch branch opens the list beside the menu, hovering Copy closes it', () => {
    openSwitch(['feature-a', 'main'])
    const mainMenu = screen.getAllByRole('menu')[0]
    fireEvent.pointerOver(screen.getByRole('menuitem', { name: /Switch branch/ }), { pointerType: 'mouse' })
    const list = screen.getByTestId('branch-switch-menu')
    expect(mainMenu.contains(list), 'the scrolling menu would clip it').toBe(false)
    fireEvent.pointerOver(screen.getByRole('menuitem', { name: /Copy branch name/ }), { pointerType: 'mouse' })
    expect(screen.queryByTestId('branch-switch-menu')).toBeNull()
  })

  it('a click after hovering keeps the list open and focuses the search box', () => {
    openSwitch(['feature-a', 'main'])
    const row = screen.getByRole('menuitem', { name: /Switch branch/ })
    fireEvent.pointerOver(row, { pointerType: 'mouse' })
    expect(screen.getByRole('searchbox')).not.toBe(document.activeElement)
    fireEvent.click(row)
    expect(screen.getByTestId('branch-switch-menu')).toBeTruthy()
    expect(screen.getByRole('searchbox')).toBe(document.activeElement)
    fireEvent.click(row)
    expect(screen.queryByTestId('branch-switch-menu')).toBeNull()
  })

  it('has no Switch branch without a branch list', () => {
    openSwitch(undefined)
    expect(screen.queryByRole('menuitem', { name: /Switch branch/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /Copy branch name/ })).toBeTruthy()
  })

})

describe('local branch list', () => {
  it('parses, de-duplicates and sorts', () => {
    expect(parseLocalBranches('main\r\nfeature/b\nfeature/b\n')).toEqual(['feature/b', 'main'])
  })

  it('skips shell notice lines around the names', () => {
    expect(parseLocalBranches('Shell cwd was reset to /work\nmain\ndev\n')).toEqual(['dev', 'main'])
  })

  it('rejects an error string', () => {
    expect(parseLocalBranches('fatal: not a git repository')).toBeUndefined()
    expect(parseLocalBranches('')).toBeUndefined()
  })

  it('falls through to the next shell and passes the folder as cwd', async () => {
    const callTool = vi.fn()
      .mockRejectedValueOnce(new Error('no such tool'))
      .mockResolvedValueOnce('dev\nmain\n')
    expect(await readLocalBranches(callTool, '/work/alpha', 's1')).toEqual(['dev', 'main'])
    expect(callTool).toHaveBeenCalledTimes(2)
    expect(callTool.mock.calls[1][0].args).toMatchObject({ cwd: '/work/alpha' })
    expect(callTool.mock.calls[1][0].args.command).toContain('refs/heads')
  })
})
