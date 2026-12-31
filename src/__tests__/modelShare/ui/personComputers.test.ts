// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { PersonView, SharerView } from '../../../browser/modelShare/sharer/sharerView'
import { ModelSharingScreen } from '../../../browser/webview/modelSharing/ModelSharingScreen'
import { DAY, DOLLAR, NOW, computer, fakeConnection, person, share, sharing, show, view } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

const system = (os: string) => ({ system: { os, arch: 'x86_64', version: '1.155.4.86' }, country: null, ip: null })
const windows = computer({ id: 'w', info: system('Windows NT 10.0.26200'), lastUsedAt: NOW - 60, fingerprint: 'abcdefghijklmnopqrstuvwxyz', way: 'direct', using: true })
const linux = computer({ id: 'l', info: system('Ubuntu 24.04'), lastUsedAt: NOW - 3_600, redeemedAt: NOW - DAY })
const mia = (patch: Partial<PersonView> = {}) => person({ name: 'Mia', user: 'q7Kd2VxR9mTf4LbYc1Hs8w', computers: [windows, linux], usedToday: DOLLAR, ...patch })

async function open(roster: PersonView[], patch: Partial<SharerView> = {}, answers: Record<string, unknown> = {}) {
  const conn = fakeConnection(sharing({ sharing: view({ roster, ...patch }) }), answers)
  await show(createElement(ModelSharingScreen, {
    source: { conn, shown: true, open: () => {}, close: () => {} }, transport: {} as never, onOpenSettings: () => {},
  }))
  return { conn, changes: () => conn.asked.filter(([action]) => !['listModels', 'usage', 'markSeen', 'copyText'].includes(action)) }
}
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })
const text = (id: string) => screen.getByTestId(id).textContent ?? ''
const about = async () => {
  await press('model-sharing-edit-p1')
  await press('model-sharing-person-more')
}
const fromMenu = async (menu: string, action: string) => {
  fireEvent.pointerDown(screen.getByTestId(menu), { button: 0, ctrlKey: false })
  const found = await screen.findByTestId(`${menu}-${action}`)
  await act(async () => { fireEvent.click(found) })
}

describe('the list', () => {
  it('names the systems of a person with several computers, and says nothing of half', async () => {
    await open([mia()])
    expect(text('model-sharing-person-p1')).toContain('2 computers: Windows 11, Ubuntu 24.04')
    expect(text('model-sharing-person-p1')).not.toContain('not signed in')
  })

  it('only counts them when one did not tell its system', async () => {
    await open([mia({ computers: [windows, computer({ id: 'l' })] })])
    expect(text('model-sharing-person-p1')).toMatch(/2 computers(?!:)/)
  })

  it('marks who is not signed in, unless they have an amount of their own', async () => {
    await open([person({ user: null }), person({ id: 'p2', name: 'Kim', user: null, ownAllowance: DOLLAR })])
    expect(text('model-sharing-person-p1')).toContain('not signed in, half')
    expect(text('model-sharing-person-p2')).not.toContain('not signed in')
  })

  it('offers a new invite in the menu of a person only while they have one computer', async () => {
    await open([mia()])
    fireEvent.pointerDown(screen.getByTestId('model-sharing-menu-p1'), { button: 0, ctrlKey: false })
    await screen.findByTestId('model-sharing-menu-p1-pause')
    expect(screen.queryByTestId('model-sharing-menu-p1-again')).toBeNull()
  })
})

describe('more information', () => {
  it('has one block for each computer, and the id of the person', async () => {
    await open([mia()])
    await about()
    expect(text('model-sharing-about-who')).toContain('User IDq7Kd2V\u2026Hs8w')
    expect(screen.getByTitle('q7Kd2VxR9mTf4LbYc1Hs8w')).toBeTruthy()
    expect(text('model-sharing-about-w')).toMatch(/^Windows 11.*Direct.*1\.155\.4\.86.*Key fingerprintabcdef\u2026wxyz/)
    expect(text('model-sharing-about-l')).toMatch(/^Ubuntu 24\.04/)
    expect(screen.queryByTestId('model-sharing-about-device')).toBeNull()
  })

  it('says who is not signed in, with half as the amount of the link', async () => {
    await open([person({ user: null, dailyAllowance: 1.5 * DOLLAR })])
    await about()
    expect(text('model-sharing-about-who')).toContain('User IDNot signed in')
    expect(text('model-sharing-person-allowance')).toContain('$1.50')
    expect(text('model-sharing-person-dialog')).toContain('A fixed amount is not halved.')
  })

  it.each([
    ['pause', { paused: false }, { id: 'l', paused: true }], ['resume', { paused: true }, { id: 'l', paused: false }],
  ])('can %s one computer at once', async (action, patch, sent) => {
    const { changes } = await open([mia({ computers: [windows, { ...linux, ...patch }] })])
    await about()
    await fromMenu('model-sharing-computer-menu-l', action)
    expect(changes()).toEqual([['pauseComputer', sent]])
    expect(text('model-sharing-about-l').includes('Paused')).toBe(patch.paused)
  })

  it('offers no pause of a computer that left and is invited again', async () => {
    await open([mia({ computers: [windows, { ...linux, standing: 'invited', endedAt: NOW - DAY, invite: { id: 'i2', useBy: NOW + DAY } }] })])
    await about()
    fireEvent.pointerDown(screen.getByTestId('model-sharing-computer-menu-l'), { button: 0, ctrlKey: false })
    await screen.findByTestId('model-sharing-computer-menu-l-remove')
    expect(screen.queryByTestId('model-sharing-computer-menu-l-pause')).toBeNull()
  })

  it('says of each computer that is over why, and offers no pause', async () => {
    const left = { standing: 'left' as const, endedAt: NOW - DAY }
    await open([mia({ ...left, computers: [{ ...windows, ...left, using: false, way: null }, { ...linux, ...left }] })])
    await press('model-sharing-ended-s1')
    await about()
    expect(text('model-sharing-about-l')).toContain('Left')
    expect(text('model-sharing-about-l')).not.toContain('Invite was not used')
    fireEvent.pointerDown(screen.getByTestId('model-sharing-computer-menu-l'), { button: 0, ctrlKey: false })
    await screen.findByTestId('model-sharing-computer-menu-l-remove')
    expect(screen.queryByTestId('model-sharing-computer-menu-l-pause')).toBeNull()
  })

  it('deletes one computer only after a yes, and leaves the dialog of the person open', async () => {
    const { changes } = await open([mia()])
    await about()
    await fromMenu('model-sharing-computer-menu-l', 'remove')
    expect(document.body.textContent).toContain('Delete Ubuntu 24.04 \u00b7 x64 of Mia?')
    expect(changes()).toEqual([])
    await press('model-sharing-remove-computer-dialog-confirm')
    expect(changes()).toEqual([['removeComputer', { id: 'l' }]])
    await waitFor(() => expect(document.body.textContent).not.toContain('of Mia?'))
    expect(screen.getByTestId('model-sharing-person-dialog')).toBeTruthy()
  })

  it('sends a new invite for that computer alone', async () => {
    const { changes } = await open([mia()], { shares: [share()] }, { inviteAgain: { ok: true, inviteId: 'i9', useBy: NOW + DAY, link: 'https://share.test/#x' } })
    await about()
    await fromMenu('model-sharing-computer-menu-l', 'again')
    await press('model-sharing-reinvite-create')
    expect(changes()).toEqual([['inviteAgain', { id: 'l' }]])
  })
})
