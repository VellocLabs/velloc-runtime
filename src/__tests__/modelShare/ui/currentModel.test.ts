import { describe, expect, it } from 'vitest'

import type { BrowserLlmCatalog } from '../../../browser/bridge/protocol/nexus_llm'
import { activeModelKey } from '../../../browser/webview/activeModel'

const model = (id: string, more: object = {}) => ({ id, enabled: true, ...more })
const catalog = {
  providers: [{
    id: 'acme', enabled: true,
    models: [model('acme-2'), model('acme-latest', { entry: { kind: 'latest', resolvedId: 'acme-3' } }), model('acme-off', { enabled: false })],
  }],
} as unknown as BrowserLlmCatalog
const key = (modelId: string, providerId = 'acme') => activeModelKey(catalog, { providerId, modelId })

describe('the model a new invite link starts with', () => {
  it('is the one that answers now, also for a row that follows a model line', () => {
    expect(key('acme-2')).toEqual({ providerId: 'acme', modelId: 'acme-2' })
    expect(key('acme-latest')).toEqual({ providerId: 'acme', modelId: 'acme-3' })
  })

  it('is none when nothing usable is chosen', () => {
    expect([key('acme-off'), key('gone'), key('acme-2', 'other'), activeModelKey(catalog, undefined), activeModelKey(null, null)]).toEqual([null, null, null, null, null])
  })
})
