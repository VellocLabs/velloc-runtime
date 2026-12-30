import { describe, expect, it } from 'vitest'

import type { ModelSharingState } from '../../../browser/modelShare/modelSharingState'
import type { SharerAttention, SharerView } from '../../../browser/modelShare/sharer/sharerView'
import { createTranslate } from '../../../browser/webview/i18n/translate'
import { sharingButtonLook, sharingStatus } from '../../../browser/webview/modelSharing/sharingStatus'
import { share, sharing, view } from './rig'

const t = createTranslate('en')
const status = (patch: Partial<SharerView>, state: Partial<ModelSharingState> = {}) =>
  sharingStatus(sharing({ sharing: view(patch), ...state }), t)

const RELAY: SharerAttention = { kind: 'relay' }
const LIMIT: SharerAttention = { kind: 'limit', id: 's1', label: 'Friends' }
const REFUSES: SharerAttention = { kind: 'provider', id: 'acme', label: 'Acme' }
const SERVING = { people: 1, replying: 1, only: { name: 'Dana', modelName: 'Acme Large' } }

describe('the status line', () => {
  it('says the most pressing thing first', () => {
    const everything = { attention: [RELAY, LIMIT, REFUSES], using: SERVING, relay: 'unreachable' as const }
    expect(status(everything).kind).toBe('relay')
    expect(status({ attention: [LIMIT, REFUSES], using: SERVING })).toMatchObject({ kind: 'limit', share: 's1', text: expect.stringContaining('Friends') })
    expect(status({ attention: [REFUSES], using: SERVING }).kind).toBe('provider')
    expect(status({ using: SERVING, shares: [] }).kind).toBe('serving')
    expect(status({ shares: [] }).kind).toBe('noShares')
    expect(status({ shares: [share({ paused: true })] }).kind).toBe('allPaused')
    expect(status({ shares: [share({ paused: true }), share({ id: 's2' })] }).kind).toBe('idle')
  })

  it('says first what stands in the way of sharing at all', () => {
    for (const state of [{ on: false }, { phase: 'failed' as const }]) {
      expect(status({}, { ...state, problem: 'other_key', sharing: null })).toMatchObject({ kind: 'problem', tone: 'error', spoken: 'problem:other_key' })
    }
  })

  it('says off, failed and not connected yet before anything else', () => {
    expect(status({ using: SERVING }, { on: false }).kind).toBe('off')
    expect(status({ attention: [LIMIT] }, { phase: 'failed' })).toMatchObject({ kind: 'failed', tone: 'error' })
    expect(sharingStatus(sharing({ phase: 'starting', sharing: null }), t).kind).toBe('starting')
    expect(status({ relay: 'connecting' }).kind).toBe('starting')
  })

  it('names one person and counts several', () => {
    expect(status({ using: SERVING }).text).toBe('Dana is using Acme Large now.')
    expect(status({ using: { ...SERVING, only: { name: 'Dana', modelName: null } } }).text).toBe('Dana is using your models now.')
    expect(status({ using: { people: 2, replying: 2, only: null } }).text).toBe('2 people are using your models now.')
  })

  it('is not read out again for the same person', () => {
    const other = { people: 1, replying: 1, only: { name: 'Dana', modelName: 'Acme Small' } }
    expect(status({ using: other }).spoken).toBe(status({ using: SERVING }).spoken)
    expect(status({ attention: [LIMIT] }).spoken).not.toBe(status({ using: SERVING }).spoken)
  })
})

describe('the button in the top bar', () => {
  const look = (patch: Partial<SharerView>, state: Partial<ModelSharingState> = {}, shown = false) =>
    sharingButtonLook(sharing({ sharing: view(patch), ...state }), shown, t)

  it('is there while sharing is on, or while the screen is open', () => {
    expect(sharingButtonLook(null, true, t)).toBeNull()
    expect(look({}, { on: false })).toBeNull()
    expect(look({ attention: [] }, { on: false }, true)).toEqual({ text: 'Model sharing is off.', badge: null })
    expect(look({})).toMatchObject({ badge: null })
  })

  it('counts what needs the person, and else the people using the models', () => {
    expect(look({ using: SERVING })).toEqual({ text: 'Dana is using Acme Large now.', badge: { kind: 'using', count: 1 } })
    expect(look({ attention: [LIMIT], using: SERVING })).toMatchObject({ badge: { kind: 'attention', count: 1 } })
    expect(look({ attention: [RELAY, LIMIT, REFUSES] })).toMatchObject({ text: 'Needs attention: 3', badge: { kind: 'attention', count: 3 } })
  })
})
