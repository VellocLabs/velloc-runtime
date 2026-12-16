import { describe, expect, it } from 'vitest'
import { createInitialBrowserAppState } from '../browser/runtime/AgentRuntimeState'
import { applyPermissionRulesBySource } from '../permissions/seedPermissionContext'
import { withRestoredPermissionMode } from '../permissions/sessionModes'

describe('initial permission mode (F-13)', () => {
  it('a new session starts in acceptEdits', () => {
    const state = createInitialBrowserAppState()
    expect(state.permissionRules.mode).toBe('acceptEdits')
    expect(state.attachmentState.lastPermissionMode).toBe('acceptEdits')
  })

  it('a settings defaultMode still wins over the initial mode', () => {
    const next = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, [
      { source: 'userSettings', permissions: { defaultMode: 'default' } },
    ] as never)
    expect(next.mode).toBe('default')
  })

  it('a restored plan session leaves plan for default, not the initial mode', () => {
    const rules = withRestoredPermissionMode(createInitialBrowserAppState().permissionRules, 'plan')
    expect(rules.mode).toBe('plan')
    expect(rules.modeBeforePlan).toBe('default')
  })

  it('restoring a mode other than plan keeps the ordinary switch', () => {
    const rules = withRestoredPermissionMode(createInitialBrowserAppState().permissionRules, 'default')
    expect(rules.mode).toBe('default')
    expect(rules.modeBeforePlan).toBeUndefined()
  })
})
