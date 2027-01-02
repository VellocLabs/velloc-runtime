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

  it('names one who waits for approval and counts several, after what stops everyone', () => {
    const one = { kind: 'waiting' as const, people: 1, name: 'Kim' }
    expect(status({ attention: [one] })).toMatchObject({ kind: 'waiting', tone: 'warning', text: 'Kim is waiting for your approval.' })
    expect(status({ attention: [{ ...one, people: 2 }] }).text).toBe('2 people are waiting for your approval.')
    expect(status({ attention: [LIMIT, one] }).kind).toBe('limit')
  })

  it('says first what stands in the way of sharing at all', () => {
    expect(status({}, { phase: 'failed', problem: 'state_unreadable', sharing: null })).toMatchObject({ kind: 'problem', tone: 'error', spoken: 'problem:state_unreadable' })
  })

  it('says off, failed and not connected yet before anything else', () => {
    expect(status({ using: SERVING }, { on: false, problem: 'state_unreadable' }).kind).toBe('off')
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
  const look = (patch: Partial<SharerView>, state: Partial<ModelSharingState> = {}) =>
    sharingButtonLook(sharing({ sharing: view(patch), ...state }), t)

  it('is there only while sharing is on', () => {
    expect(sharingButtonLook(null, t)).toBeNull()
    expect(look({}, { on: false })).toBeNull()
    expect(look({})).toMatchObject({ badge: null })
  })

  it('counts what needs the person, and else the people using the models', () => {
    expect(look({ using: SERVING })).toEqual({ text: 'Dana is using Acme Large now.', badge: { kind: 'using', count: 1 } })
    expect(look({ attention: [LIMIT], using: SERVING })).toMatchObject({ badge: { kind: 'attention', count: 1 } })
    expect(look({ attention: [RELAY, LIMIT, REFUSES] })).toMatchObject({ text: 'Needs attention: 3', badge: { kind: 'attention', count: 3 } })
    const waiting = { kind: 'waiting' as const, people: 3, name: 'Kim' }
    expect(look({ attention: [waiting] })).toEqual({ text: '3 people are waiting for your approval.', badge: { kind: 'attention', count: 3 } })
    expect(look({ attention: [LIMIT, waiting] })).toEqual({ text: 'Needs attention: 4', badge: { kind: 'attention', count: 4 } })
  })
})
