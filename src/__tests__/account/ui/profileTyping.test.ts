// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import { SettingsBridgeContext, type NexusSettingsBridge } from '../../../browser/webview/nexusSettingsBridge'
import { GeneralSection } from '../../../browser/webview/settings/sections/GeneralSection'
import { accountRig, signedIn } from './rig'

afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

it('keeps what is being typed when the account brings another name', async () => {
  __setUiChannelForTest('beta')
  const values = { fullName: 'Mira', callName: 'Mira', workRole: '' }
  const bridge = { request: vi.fn(async () => ({ values: { ...values }, source: 'file' })), subscribeEvents: () => () => {} } as unknown as NexusSettingsBridge
  const transport = { request: async () => ({ ok: true, result: {} }), subscribeEvents: () => () => {} } as unknown as BrowserBridgeTransport
  const rig = accountRig(signedIn)
  await rig.show(createElement(SettingsBridgeContext.Provider, { value: bridge }, createElement(GeneralSection, { transport })))
  const field = (id: string) => screen.getByTestId<HTMLInputElement>(id)
  await waitFor(() => expect(field('profile-full-name').value).toBe('Mira'))
  const other = screen.getAllByRole<HTMLInputElement>('textbox').find(one => one !== field('profile-full-name') && one.value === 'Mira')!
  await act(async () => { fireEvent.change(field('profile-full-name'), { target: { value: 'Mira Ch' } }) })
  Object.assign(values, { fullName: 'Juno Park', callName: 'Juno' })
  rig.publish({ ...signedIn, fullName: 'Juno Park' })
  await waitFor(() => expect(other.value).toBe('Juno'))
  expect(field('profile-full-name').value).toBe('Mira Ch')
})
