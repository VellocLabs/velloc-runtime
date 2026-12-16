import { describe, expect, it } from 'vitest'
import { createInitialBrowserAppState } from '../browser/runtime/AgentRuntimeState'
import { applyPermissionRulesBySource } from '../permissions/seedPermissionContext'

describe('initial permission mode (F-13)', () => {
  it('a new session starts in acceptEdits', () => {
    const state = createInitialBrowserAppState()
    expect(state.permissionRules.mode).toBe('acceptEdits')
    expect(state.attachmentState?.lastPermissionMode).toBe('acceptEdits')
  })

  it('a settings defaultMode still wins over the initial mode', () => {
    const next = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, [
      { source: 'userSettings', permissions: { defaultMode: 'default' } },
    ] as never)
    expect(next.mode).toBe('default')
  })
})
