import { createElement, type ReactElement } from 'react'
import { act, render, type RenderResult } from '@testing-library/react'

import type { ModelSharingState } from '../../../browser/modelShare/modelSharingState'
import { SHARED_PROVIDERS_INVITE_TOPIC, SHARED_PROVIDERS_TOPIC, type SharedProvidersState, type SharedProviderView } from '../../../browser/modelShare/consumer/sharedProvidersState'
import type { ComputerView, PersonView, SharerView, ShareView } from '../../../browser/modelShare/sharer/sharerView'
import { I18nProvider } from '../../../browser/webview/i18n'
import type { ModelSharingConnection } from '../../../browser/webview/modelSharing/useModelSharing'

/** Real time, since the screens read the clock themselves. */
export const NOW = Math.floor(Date.now() / 1000)
export const DAY = 86_400
/** One dollar in the unit limits are kept in. */
export const DOLLAR = 10_000

export const computer = (patch: Partial<ComputerView> = {}): ComputerView => ({
  id: 'p1', info: { system: null, country: null, ip: null }, infoTakenBack: false, standing: 'active', paused: false, using: false, way: null,
  lastUsedAt: 0, redeemedAt: NOW - 2 * DAY, endedAt: 0, invite: null, fingerprint: null, ...patch,
})

/** Somebody signed in with one computer, which is as the person is. */
export const person = (patch: Partial<PersonView> = {}): PersonView => {
  const one = personAlone(patch)
  const { id, info, infoTakenBack, standing, using, way, lastUsedAt, endedAt, invite } = one
  return { ...one, computers: patch.computers ?? [computer({ id, info, infoTakenBack, standing, using, way, lastUsedAt, endedAt, invite })] }
}
const personAlone = (patch: Partial<PersonView>): PersonView => ({
  id: 'p1', user: 'u1', computers: [], name: 'Dana', nameTyped: false, ownName: null, info: { system: null, country: null, ip: null }, infoTakenBack: false, billLost: false, sameComputer: [], isNew: false, share: 's1', standing: 'active', paused: false, awaiting: false, using: false, way: null,
  dailyAllowance: 3 * DOLLAR, ownAllowance: null, extraToday: 0, budget: null, total: 0, usedToday: 0, speed: null, lastUsedAt: 0, joinedAt: NOW - 2 * DAY,
  endedAt: 0, invite: null, ...patch,
})

export const share = (patch: Partial<ShareView> = {}): ShareView => ({
  id: 's1', label: 'Friends', places: 3, used: 1, total: 0, tier: 'regular', dailyAllowance: 3 * DOLLAR, period: 'day',
  sharingEnds: NOW + 30 * DAY, useBy: NOW + 5 * DAY, asks: [], effortCapped: true, windowLimit: 400_000, totalLimit: 50 * DOLLAR, spotCount: 8, paused: false, approval: false,
  link: 'open', linkKnownTo: null, people: 3, ended: false, limitReached: false, spent: { used: 0, since: 0 }, usable: 1,
  models: [{ providerId: 'acme', modelId: 'acme-large-2031', highestTier: null }], ...patch,
})

export const view = (patch: Partial<SharerView> = {}): SharerView => ({
  relay: 'online',
  using: { people: 0, replying: 0, only: null },
  attention: [],
  sharerName: 'Sam',
  direct: false,
  roster: [person()],
  shares: [share()],
  ...patch,
})

export const sharing = (patch: Partial<ModelSharingState> = {}): ModelSharingState => ({
  on: true, phase: 'running', problem: null, noticeRead: true, resumed: [], sharing: view(), ...patch,
})

export const SHARED_ID = 'shared.0a1b2c3d4e5f'
export const sharedProvider = (patch: Partial<SharedProviderView> = {}): SharedProviderView => ({
  id: SHARED_ID, sharerName: 'Sam', status: 'online', checking: false, checkedAt: NOW * 1000, onlineAt: NOW * 1000, redeemBy: null,
  severalPlaces: false, autoRunAccepted: false, direct: true, way: 'relay', told: [], forgetting: false, billDispute: null,
  allowance: { tier: 'regular', isBudget: false, perDay: 3 * DOLLAR, usedPercent: 38, resetsAt: NOW + 3_600, sharingEnds: NOW + 30 * DAY },
  models: [{ row: 'r1', displayName: 'Acme Large', contextLength: 200_000, effortCapped: false }], ...patch,
})

export type FakeConnection = ModelSharingConnection & {
  /** Every request, in order: the action's name and what it was sent. */
  asked: Array<[action: string, payload: unknown]>
  answers: Record<string, unknown>
  /** How long each request was willing to wait, in the order of `asked`. */
  waits: Array<number | undefined>
  publish(state: ModelSharingState): void
  /** What other people share with this person. */
  publishShared(...providers: SharedProviderView[]): void
  /** An invite link was opened (or, with null, taken). */
  publishWaiting(waiting: string | null): void
  /** The link to the runtime went down or came back. */
  link(status: 'ready' | 'reconnecting'): void
}

/** A runtime that publishes `state` and answers each action from `answers`, else `{ ok: true }`; an Error is thrown. */
export function fakeConnection(state: ModelSharingState | null, answers: Record<string, unknown> = {}, granted = true): FakeConnection {
  let current = state
  let shared: SharedProvidersState = { providers: [] }
  const handlers = new Set<(event: { payload: unknown }) => void>()
  const sharedHandlers = new Set<(event: { payload: unknown }) => void>()
  let waiting: string | null = null
  const inviteHandlers = new Set<(event: { payload: unknown }) => void>()
  const watchers = new Set<() => void>()
  const asked: FakeConnection['asked'] = []
  const waits: FakeConnection['waits'] = []
  const conn = {
    asked,
    waits,
    answers: { listModels: { models: [] }, usage: { rows: [] }, ...answers } as Record<string, unknown>,
    state: { status: 'ready' },
    can: () => granted,
    watchLinkState: (watcher: () => void) => {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    subscribe: (topic: string, handler: (event: { payload: unknown }) => void) => {
      if (topic === SHARED_PROVIDERS_TOPIC) {
        sharedHandlers.add(handler)
        handler({ payload: shared })
        return () => sharedHandlers.delete(handler)
      }
      if (topic === SHARED_PROVIDERS_INVITE_TOPIC) {
        inviteHandlers.add(handler)
        handler({ payload: { waiting } })
        return () => inviteHandlers.delete(handler)
      }
      handlers.add(handler)
      if (current) handler({ payload: current })
      return () => handlers.delete(handler)
    },
    request: async (route: string, payload: unknown, options?: { timeoutMs?: number }) => {
      const action = route.slice(route.indexOf('.') + 1)
      asked.push([action, payload])
      waits.push(options?.timeoutMs)
      const answer = conn.answers[action] ?? { ok: true }
      if (answer instanceof Error) throw answer
      return answer
    },
    link(status: 'ready' | 'reconnecting') {
      conn.state = { status }
      act(() => { for (const watcher of [...watchers]) watcher() })
    },
    publishWaiting(next: string | null) {
      waiting = next
      act(() => { for (const handler of [...inviteHandlers]) handler({ payload: { waiting } }) })
    },
    publishShared(...providers: SharedProviderView[]) {
      shared = { providers }
      act(() => { for (const handler of [...sharedHandlers]) handler({ payload: shared }) })
    },
    publish(next: ModelSharingState) {
      current = next
      act(() => { for (const handler of [...handlers]) handler({ payload: next }) })
    },
  }
  return conn as unknown as FakeConnection
}

export const inEnglish = (element: ReactElement): ReactElement => createElement(I18nProvider, { locale: 'en', children: element })

/** Renders and lets the first requests be answered. */
export async function show(element: ReactElement): Promise<RenderResult> {
  let shown!: RenderResult
  await act(async () => { shown = render(inEnglish(element)) })
  return shown
}
