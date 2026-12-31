// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import { ModelSharingScreen } from '../../../browser/webview/modelSharing/ModelSharingScreen'
import { fakeConnection, person, sharing, show, view } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

/** The steps of a spacing class an element must carry. */
const steps = (element: Element, name: string): number => {
  const found = element.getAttribute('class')!.split(/\s+/).find(one => one.startsWith(`${name}-`))
  const count = Number(found?.slice(name.length + 1))
  expect(count, name).toBeGreaterThan(0)
  return count
}

// Nothing is laid out here, so the classes that place the two are added up.
it('keeps the end of a title clear of the X', async () => {
  const conn = fakeConnection(sharing({ sharing: view({ roster: [person({ name: '长'.repeat(40) })] }) }))
  await show(createElement(ModelSharingScreen, {
    source: { conn, shown: true, open: () => {}, close: () => {} }, transport: {} as never, onOpenSettings: () => {},
  }))
  await act(async () => { fireEvent.click(screen.getByTestId('model-sharing-edit-p1')) })
  const dialog = screen.getByTestId('model-sharing-person-dialog')
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(steps(dialog, 'p') + steps(dialog, '[&_[data-slot=dialog-title]]:pe')).toBeGreaterThan(steps(x, 'right') + steps(x, 'size'))
})
