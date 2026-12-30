// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, expect, it } from 'vitest'

import { forgetHostFactsForTesting, rememberHostFacts } from '../../../browser/bridge/hostFacts'
import { firstName, useNameDraft, usePreferredName, useProposedName } from '../../../browser/webview/modelSharing/proposedName'
import { SettingsBridgeContext, type NexusSettingsBridge } from '../../../browser/webview/nexusSettingsBridge'

afterEach(() => {
  cleanup()
  forgetHostFactsForTesting()
})

it.each<[Array<string | null | undefined>, string]>([
  [['Ada', 'Ada Lovelace'], 'Ada'],
  [[' ', null, undefined, ' ada77 '], 'ada77'],
  [['\u202Eada', 'Ada'], 'Ada'],
  [['x'.repeat(50)], 'x'.repeat(40)],
  [[], ''],
])('proposes the first name that can be shown: %j', (names, name) => {
  expect(firstName(names)).toBe(name)
})

/** The draft of a name field, with the profile's answer to come. */
function drafting(given?: string, useProposal = useProposedName) {
  rememberHostFacts({ home: 'C:\\Users\\ada77' })
  let answer: (values: { callName: string | null; fullName: string | null }) => void = () => {}
  const bridge = {
    request: () => new Promise(resolve => { answer = values => resolve({ values }) }),
  } as unknown as NexusSettingsBridge
  const { result } = renderHook(() => useNameDraft(useProposal(), given), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(SettingsBridgeContext.Provider, { value: bridge }, children),
  })
  return {
    name: () => result.current[0],
    type: (name: string) => act(() => result.current[1](name)),
    leave: () => act(() => result.current[2]()),
    profile: (callName: string | null, fullName: string | null) => act(async () => answer({ callName, fullName })),
  }
}

it('starts with the account on this computer before the profile is read, and keeps it when the profile has no name', async () => {
  const field = drafting()
  expect(field.name()).toBe('ada77')
  await field.profile(null, ' ')
  expect(field.name()).toBe('ada77')
})

it('takes the name of the profile, but never over what was typed', async () => {
  const field = drafting()
  await field.profile(null, 'Ada Lovelace')
  expect(field.name()).toBe('Ada Lovelace')
  const typed = drafting()
  typed.type('Countess')
  await typed.profile('Ada', null)
  expect(typed.name()).toBe('Countess')
})

it('proposes the Full name when the profile also says how to call the person', async () => {
  const field = drafting()
  await field.profile('Ada', 'Ada Lovelace')
  expect(field.name()).toBe('Ada Lovelace')
})

it('proposes only how to call the person where that name is asked for', async () => {
  const field = drafting(undefined, usePreferredName)
  await field.profile('Ada', 'Ada Lovelace')
  expect(field.name()).toBe('Ada')
})

it('fills an emptied field again once it is left, also one that started with a saved name', () => {
  const field = drafting('Sam')
  expect(field.name()).toBe('Sam')
  field.type('')
  expect(field.name()).toBe('')
  field.leave()
  expect(field.name()).toBe('ada77')
})
