import { createElement, type ReactElement } from 'react'
import { act, render, type RenderResult } from '@testing-library/react'

import type { ModelSharingState } from '../../../browser/modelShare/modelSharingState'
import type { InviteView, PersonView, SharerView } from '../../../browser/modelShare/sharer/sharerView'
import { I18nProvider } from '../../../browser/webview/i18n'
import type { ModelSharingConnection } from '../../../browser/webview/modelSharing/useModelSharing'

/** Real time, since the screens read the clock themselves. */
export const NOW = Math.floor(Date.now() / 1000)
export const DAY = 86_400
/** One dollar in the unit limits are kept in. */
export const DOLLAR = 10_000

export const person = (patch: Partial<PersonView> = {}): PersonView => ({
  id: 'p1', name: 'Dana', nameTyped: false, isNew: false, group: null, standing: 'active', paused: false, using: false,
  tier: 'regular', dailyAllowance: 3 * DOLLAR, usedToday: 0, lastUsedAt: 0, joinedAt: NOW - 2 * DAY, redeemedAt: NOW - 2 * DAY,
  sharingEnds: NOW + 30 * DAY, endedAt: 0, invite: null, ...patch,
})

export const invite = (patch: Partial<InviteView> = {}): InviteView => ({
  id: 'i1', label: 'Kim', places: 1, used: 0, useBy: NOW + 5 * DAY, open: true, tier: 'regular', dailyAllowance: 3 * DOLLAR,
  sharingEnds: NOW + 30 * DAY, ...patch,
})

export const view = (patch: Partial<SharerView> = {}): SharerView => ({
  relay: 'online',
  using: { people: 0, only: null },
  attention: [],
  rules: {
    sharerName: 'Sam', effortCapped: true, totalDailyLimit: 10 * DOLLAR, cumulativeLimit: 50 * DOLLAR, peopleLimit: 5, spotCount: 5,
  },
  today: { used: 0, resetsAt: NOW + 3_600 },
  cumulative: { used: 0, since: 0 },
  models: 1,
  people: { count: 1, unusedPlaces: 0 },
  spotsInUse: 0,
  direct: false,
  roster: [person()],
  invites: [],
  ...patch,
})

export const sharing = (patch: Partial<ModelSharingState> = {}): ModelSharingState => ({
  on: true, phase: 'running', noticeRead: true, sharing: view(), ...patch,
})

export type FakeConnection = ModelSharingConnection & {
  /** Every request, in order: the action's name and what it was sent. */
  asked: Array<[action: string, payload: unknown]>
  answers: Record<string, unknown>
  publish(state: ModelSharingState): void
  /** The link to the runtime went down or came back. */
  link(status: 'ready' | 'reconnecting'): void
}

/** A runtime that publishes `state` and answers each action from `answers`, else `{ ok: true }`; an Error is thrown. */
export function fakeConnection(state: ModelSharingState | null, answers: Record<string, unknown> = {}, granted = true): FakeConnection {
  let current = state
  const handlers = new Set<(event: { payload: unknown }) => void>()
  const watchers = new Set<() => void>()
  const asked: FakeConnection['asked'] = []
  const conn = {
    asked,
    answers: { listModels: { models: [], medianPrice: null }, usage: { rows: [] }, ...answers } as Record<string, unknown>,
    state: { status: 'ready' },
    can: () => granted,
    watchLinkState: (watcher: () => void) => {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    subscribe: (_topic: string, handler: (event: { payload: unknown }) => void) => {
      handlers.add(handler)
      if (current) handler({ payload: current })
      return () => handlers.delete(handler)
    },
    request: async (route: string, payload: unknown) => {
      const action = route.replace('modelSharing.', '')
      asked.push([action, payload])
      const answer = conn.answers[action] ?? { ok: true }
      if (answer instanceof Error) throw answer
      return answer
    },
    link(status: 'ready' | 'reconnecting') {
      conn.state = { status }
      act(() => { for (const watcher of [...watchers]) watcher() })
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
