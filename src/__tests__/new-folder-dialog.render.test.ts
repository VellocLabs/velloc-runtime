// @vitest-environment happy-dom
/** The dialog that makes a new project folder (F-17). */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { NewFolderDialog } from '../components/assistant-ui/new-folder-dialog'

afterEach(cleanup)

it('says that no folder can be made while no place is known, until one is picked', async () => {
  const make = vi.fn(async () => ({ path: '/work/app' }))
  render(createElement(NewFolderDialog, {
    maker: { place: async () => null, pickPlace: async () => '/work', make }, onMade: vi.fn(), onClose: vi.fn(),
  }))
  const problem = await screen.findByTestId('new-folder-problem')
  expect(problem.textContent).toContain('could not be created')
  fireEvent.change(screen.getByTestId('new-folder-name'), { target: { value: 'app' } })
  expect(screen.queryByTestId('new-folder-problem'), 'a name does not help').not.toBeNull()
  fireEvent.click(screen.getByTestId('new-folder-change'))
  await vi.waitFor(() => expect(screen.queryByTestId('new-folder-problem')).toBeNull())
  fireEvent.click(screen.getByTestId('new-folder-create'))
  await vi.waitFor(() => expect(make).toHaveBeenCalledWith('/work', 'app'))
})
