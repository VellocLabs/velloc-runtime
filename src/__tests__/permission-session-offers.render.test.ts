// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, renderHook } from '@testing-library/react'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'
import {
  PermissionAskContext,
  type PermissionAskContextValue,
} from '../components/assistant-ui/permission-ask-context'
import { useThreadApprovalContexts } from '../browser/webview/useThreadApprovalContexts'
import type { PendingApproval, ToolUseConfirmResolution } from '../runtime/RuntimeTypes'

/** The ask control's session offers: a folder and the accept-edits mode (F-13 5-10-3). */
function renderAsk(value: PermissionAskContextValue) {
  render(createElement(PermissionAskContext.Provider, { value }, createElement(PermissionAskFooterControl)))
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement | null

afterEach(() => cleanup())

describe('the ask control', () => {
  it('shows Accept edits for this session only when the ask offers it, and answers with accept-edits', () => {
    const resolve = vi.fn()
    renderAsk({ pending: { toolCallId: 'tc', request: { toolName: 'Write', suggestedRule: 'Write' } }, resolve })
    expect(slot('permission-accept-edits')).toBeNull()
    cleanup()
    renderAsk({
      pending: { toolCallId: 'tc', request: { toolName: 'Write', suggestedRule: 'Write' } },
      canAcceptEdits: true,
      resolve,
    })
    expect(slot('permission-accept-edits')?.textContent).toBe('Accept edits for this session')
    slot('permission-accept-edits')!.click()
    expect(resolve).toHaveBeenCalledWith('accept-edits', undefined)
  })

  it('names the folder offer as lasting for this session', () => {
    renderAsk({
      pending: { toolCallId: 'tc', request: { toolName: 'Write', suggestedRule: 'Write', reason: 'outside-workspace', directory: 'E:\\data' } },
      canAllowFolder: true,
      resolve: vi.fn(),
    })
    expect(slot('permission-allow-folder')?.textContent).toBe('Allow this folder for this session')
  })
})

function askOf(permissionResult: Partial<PendingApproval['permissionResult']>): PendingApproval {
  return {
    assistantMessage: {} as PendingApproval['assistantMessage'],
    toolName: 'Write',
    description: 'Write',
    input: { file_path: 'E:\\data\\a.txt', content: 'x' },
    approvalCallId: 'call-1',
    permissionResult: { behavior: 'ask', message: 'Permission required', ...permissionResult } as PendingApproval['permissionResult'],
    askedAtMs: 0,
  }
}

function askValue(ask: PendingApproval, resolveToolUseConfirm: (r: ToolUseConfirmResolution) => Promise<void>) {
  const { result } = renderHook(() =>
    useThreadApprovalContexts({
      state: {} as never,
      queuedPlanConfirm: undefined,
      queuedEnterPlanConfirm: undefined,
      queuedPermissionConfirm: ask,
      submitToolResult: undefined as never,
      setPermissionMode: undefined as never,
      resolveToolUseConfirm: resolveToolUseConfirm as never,
      clearPlanApproval: undefined as never,
      rejectPlanApproval: undefined as never,
      onOpenPlanPanel: undefined as never,
    }),
  )
  return result.current.permissionAskValue
}

describe('the answers to the session offers', () => {
  it('Allow this folder adds the folder for this session and allows the call', async () => {
    const confirm = vi.fn(async (_r: ToolUseConfirmResolution) => {})
    const value = askValue(askOf({ reason: 'outside-workspace', directory: 'E:\\data' }), confirm)
    expect(value.canAllowFolder).toBe(true)
    await value.resolve!('allow-folder')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      behavior: 'allow',
      ruleEdits: [{ type: 'addDirectories', directories: ['E:\\data'], destination: 'session' }],
    }))
  })

  it('Accept edits switches the mode for this session and allows the call', async () => {
    const confirm = vi.fn(async (_r: ToolUseConfirmResolution) => {})
    const value = askValue(askOf({ suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] }), confirm)
    expect(value.canAcceptEdits).toBe(true)
    await value.resolve!('accept-edits')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      behavior: 'allow',
      ruleEdits: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    }))
  })

  it('an ask with no mode suggestion offers no mode switch', () => {
    const value = askValue(askOf({ suggestions: [{ type: 'addDirectories', directories: ['E:\\data'] }] }), vi.fn())
    expect(value.canAcceptEdits).toBe(false)
  })

  it('an ask that offers no rule offers neither Always allow nor reading the folder', () => {
    const none = askValue(askOf({ reason: 'outside-read', directory: 'E:\\data', allowRulesOffered: false }), vi.fn())
    expect(none.canAlwaysAllow).toBe(false)
    expect(none.canAllowReadFolder).toBe(false)
    const offered = askValue(askOf({ reason: 'outside-read', directory: 'E:\\data', suggestedRule: 'Bash(cat:*)' }), vi.fn())
    expect(offered.canAlwaysAllow).toBe(true)
    expect(offered.canAllowReadFolder).toBe(true)
  })

  it('an ask that names no rule offers no Always allow, never the whole tool, but may offer reading the folder', () => {
    const unnamed = askValue(askOf({ reason: 'outside-read', directory: 'E:\\data' }), vi.fn())
    expect(unnamed.canAlwaysAllow).toBe(false)
    expect(unnamed.canAllowReadFolder).toBe(true)
  })
})
