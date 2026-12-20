import { describe, expect, it } from 'vitest'
import { clientIsInUse } from '../browser/webview/useMultiSessionClients'
import type { BrowserRuntimeClientState } from '../browser/webview/browserRuntimeClientState'

const state = (
  over: Partial<BrowserRuntimeClientState>,
  snapshot: Record<string, unknown> | null,
): BrowserRuntimeClientState =>
  ({ status: 'ready', snapshot, lastError: null, ...over }) as unknown as BrowserRuntimeClientState

describe('clientIsInUse', () => {
  it('treats an idle session with no messages as free', () => {
    expect(clientIsInUse(state({}, { isBusy: false, messageCount: 0 }))).toBe(false)
  })
  it('treats a busy session as in use even with no counted messages', () => {
    expect(clientIsInUse(state({}, { isBusy: true, messageCount: 0 }))).toBe(true)
  })
  it('treats a session with messages as in use', () => {
    expect(clientIsInUse(state({}, { isBusy: false, messageCount: 3 }))).toBe(true)
  })
  it('leaves a session still starting free for a folder rebind', () => {
    expect(clientIsInUse(state({ status: 'initializing' }, null))).toBe(false)
  })
  it('treats a session submitting its first prompt as in use', () => {
    expect(clientIsInUse(state({ status: 'submitting' }, { isBusy: false, messageCount: 0 }))).toBe(true)
  })
})
