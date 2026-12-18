import { describe, expect, it, vi } from 'vitest'
import { assembleSessionTurnDependencies, type SessionTurnDependenciesInput } from '../browser/runtime/sessionTurnDependencies'

// A session turn's diagnostics (turn-end hooks, the composer hint (F-46)) reach the session's trace.

function depsWith(traceLogger: ((entry: unknown) => void) | undefined) {
  return assembleSessionTurnDependencies({
    resolvedOptions: { sessionId: 's-1', traceLogger },
    runtimeConfig: {},
    autoCompactWindows: {},
    conversationStore: {},
    appSurface: undefined,
    takeModFaults: () => [],
  } as unknown as SessionTurnDependenciesInput)
}

describe('session turn logEvent', () => {
  it('writes each event to the trace with the session id', () => {
    const traceLogger = vi.fn()
    depsWith(traceLogger).logEvent('nexus_composer_hint_skipped', { reason: 'cold_cache' })
    expect(traceLogger).toHaveBeenCalledWith({
      level: 'info',
      data: {
        trace: 'NexusTrace',
        scope: 'TurnEvent',
        event: 'nexus_composer_hint_skipped',
        sessionId: 's-1',
        reason: 'cold_cache',
      },
    })
  })

  it('keeps the envelope keys when metadata carries the same names', () => {
    const traceLogger = vi.fn()
    depsWith(traceLogger).logEvent('nexus_composer_hint_skipped', {
      trace: 'other',
      scope: 'other',
      event: 'other',
      sessionId: 'other',
      reason: 'cold_cache',
    })
    expect(traceLogger).toHaveBeenCalledWith({
      level: 'info',
      data: {
        reason: 'cold_cache',
        trace: 'NexusTrace',
        scope: 'TurnEvent',
        event: 'nexus_composer_hint_skipped',
        sessionId: 's-1',
      },
    })
  })

  it('is quiet without a trace', () => {
    expect(() => depsWith(undefined).logEvent('nexus_composer_hint_skipped', {})).not.toThrow()
  })
})
