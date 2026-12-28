import { describe, expect, it } from 'vitest'

import type { ModelSharingState } from '../../../browser/modelShare/modelSharingState'
import type { SharerAttention, SharerView } from '../../../browser/modelShare/sharer/sharerView'
import { createTranslate } from '../../../browser/webview/i18n/translate'
import { sharingButtonLook, sharingStatus } from '../../../browser/webview/modelSharing/sharingStatus'
import { sharing, view } from './rig'

const t = createTranslate('en')
const status = (patch: Partial<SharerView>, state: Partial<ModelSharingState> = {}) =>
  sharingStatus(sharing({ sharing: view(patch), ...state }), t, 'en')

const RELAY: SharerAttention = { kind: 'relay' }
const WAITS: SharerAttention = { kind: 'awaiting', id: 'p2', name: 'Mia' }
const TOTAL: SharerAttention = { kind: 'limits', cumulative: true, daily: true }
const DAILY: SharerAttention = { kind: 'limits', cumulative: false, daily: true }
const REFUSES: SharerAttention = { kind: 'provider', id: 'acme', label: 'Acme' }
const SERVING = { people: 1, only: { name: 'Dana', modelName: 'Acme Large' } }

describe('the status line', () => {
  it('says the most pressing thing first', () => {
    const everything = { attention: [RELAY, WAITS, TOTAL, REFUSES], using: SERVING, relay: 'unreachable' as const }
    expect(status(everything).kind).toBe('relay')
    expect(status({ ...everything, relay: 'online', attention: [WAITS, TOTAL, REFUSES] }).kind).toBe('awaiting')
    expect(status({ ...everything, relay: 'online', attention: [TOTAL, REFUSES] }).kind).toBe('totalReached')
    expect(status({ attention: [DAILY, REFUSES], using: SERVING }).kind).toBe('dailyReached')
    expect(status({ attention: [REFUSES], using: SERVING }).kind).toBe('provider')
    expect(status({ using: SERVING, models: 0 }).kind).toBe('serving')
    expect(status({ models: 0, people: { count: 0, unusedPlaces: 0 } }).kind).toBe('noModels')
    expect(status({ people: { count: 0, unusedPlaces: 0 } }).kind).toBe('noPeople')
    expect(status({}).kind).toBe('idle')
  })

  it('says off, failed and not connected yet before anything else', () => {
    expect(status({ using: SERVING }, { on: false }).kind).toBe('off')
    expect(status({ attention: [WAITS] }, { phase: 'failed' })).toMatchObject({ kind: 'failed', tone: 'error' })
    expect(sharingStatus(sharing({ phase: 'starting', sharing: null }), t, 'en').kind).toBe('starting')
    expect(status({ relay: 'connecting' }).kind).toBe('starting')
  })

  it('names one person and counts several', () => {
    expect(status({ using: SERVING }).text).toBe('Dana is using Acme Large now.')
    expect(status({ using: { people: 2, only: null } }).text).toBe('2 people are using your models now.')
    expect(status({ attention: [WAITS] }).text).toBe('Mia is waiting for your OK.')
    expect(status({ attention: [WAITS, { ...WAITS, id: 'p3' }] }).text).toBe('2 people are waiting for your OK.')
  })

  it('is not read out again for the same person', () => {
    const other = { people: 1, only: { name: 'Dana', modelName: 'Acme Small' } }
    expect(status({ using: other }).spoken).toBe(status({ using: SERVING }).spoken)
    expect(status({ attention: [WAITS] }).spoken).not.toBe(status({ attention: [{ ...WAITS, id: 'p3' }] }).spoken)
  })
})

describe('the button in the top bar', () => {
  const look = (patch: Partial<SharerView>, state: Partial<ModelSharingState> = {}, shown = false) =>
    sharingButtonLook(sharing({ sharing: view(patch), ...state }), shown, t, 'en')

  it('is there while sharing is on, or while the screen is open', () => {
    expect(sharingButtonLook(null, true, t, 'en')).toBeNull()
    expect(look({}, { on: false })).toBeNull()
    expect(look({ attention: [] }, { on: false }, true)).toEqual({ text: 'Model sharing is off.', badge: 0, busy: false })
    expect(look({})).toMatchObject({ badge: 0, busy: false })
  })

  it('counts what waits and shows that someone is served', () => {
    expect(look({ attention: [WAITS], using: SERVING })).toEqual({ text: 'Mia is waiting for your OK.', badge: 1, busy: true })
    expect(look({ attention: [WAITS, DAILY, REFUSES] })).toMatchObject({ text: 'Needs attention: 3', badge: 3 })
  })
})
