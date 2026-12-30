import { act, render, type RenderResult } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'

import { DEVICE_ACTIONS, type Account, type AccountAction, type AccountState } from '../../../browser/account/accountState'
import { AccountContext, type AccountConnection, type AccountSource } from '../../../browser/webview/account/useAccount'
import { MODEL_SHARING_TOPIC } from '../../../browser/modelShare/modelSharingState'
import { ModelSharingContext, type ModelSharingSource } from '../../../browser/webview/modelSharing/useModelSharing'
import { inEnglish } from '../../modelShare/ui/rig'

export const account: Account = {
  id: 'acc1', name: 'Mira', picture: null, identities: [{ provider: 'github', email: 'mira@example.com', login: 'mira' }],
}
export const signedOut: AccountState = { account: null, via: null, attempt: null, fullName: '', notice: null, linkFailure: null }
export const signedIn: AccountState = { account, via: 'github', attempt: null, fullName: 'Mira', notice: null, linkFailure: null }
export const waiting = (patch: Partial<NonNullable<AccountState['attempt']>> = {}): AccountState => ({
  ...signedOut, attempt: { id: 1, purpose: 'signIn', provider: 'google', openedAt: Date.now() - 60_000, finishing: false, problem: null, ...patch },
})

export function accountRig(first: AccountState, answers: Record<string, unknown> = {}, sharingOn = false, isRemote = false) {
  let state = first
  const handlers = new Set<(event: { payload: unknown }) => void>()
  const asked: Array<[string, unknown]> = []
  const conn = {
    can: (_cap: string, action: AccountAction) => !isRemote || DEVICE_ACTIONS.has(action),
    watchLinkState: () => () => {},
    subscribe: (topic: string, handler: (event: { payload: unknown }) => void) => {
      if (topic === MODEL_SHARING_TOPIC) {
        handler({ payload: { on: sharingOn, phase: 'off', sharing: null } })
        return () => {}
      }
      handlers.add(handler)
      handler({ payload: state })
      return () => handlers.delete(handler)
    },
    request: async (route: string, payload: unknown) => {
      const action = route.slice('account.'.length)
      asked.push([action, payload])
      return answers[action] ?? { ok: true }
    },
  } as unknown as AccountConnection
  const source: AccountSource = {
    conn, isRemote, openProfile: () => { asked.push(['openProfile', null]) },
    openApp: type => { asked.push(['openApp', type]) }, askNewKey: (problem, provider) => { asked.push(['askNewKey', { problem, provider }]) },
    askPause: () => { asked.push(['askPause', null]) },
    say: text => { asked.push(['say', text]) },
  }
  const sharing: ModelSharingSource = {
    conn: conn as unknown as ModelSharingSource['conn'], shown: false, open: () => { asked.push(['openSharing', null]) }, close: () => {},
  }
  return {
    conn, source, asked, answers,
    publish(next: AccountState) {
      state = next
      act(() => { for (const handler of [...handlers]) handler({ payload: next }) })
    },
    async show(element: ReactElement): Promise<RenderResult> {
      let shown!: RenderResult
      await act(async () => { shown = render(inEnglish(createElement(
        ModelSharingContext.Provider, { value: sharing }, createElement(AccountContext.Provider, { value: source }, element),
      ))) })
      return shown
    },
  }
}
