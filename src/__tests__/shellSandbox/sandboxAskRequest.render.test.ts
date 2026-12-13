// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, renderHook } from '@testing-library/react'

vi.mock('../../glic/unsavedEditsGate', () => ({ useUnsavedEditsGate: () => {} }))

import { PermissionAskFooterControl } from '../../components/assistant-ui/permission-ask-footer-control'
import { PermissionAskContext } from '../../components/assistant-ui/permission-ask-context'
import { sandboxOverrideOf } from '../../browser/webview/shellSandbox/shellSandboxView'
import { useThreadApprovalContexts } from '../../browser/webview/useThreadApprovalContexts'
import type { PendingApproval } from '../../runtime/RuntimeTypes'

afterEach(cleanup)

function pendingRequest(permissionResult: Record<string, unknown>) {
  const ask: PendingApproval = {
    assistantMessage: {} as PendingApproval['assistantMessage'],
    toolName: 'PowerShell',
    description: 'Write the report',
    input: { command: 'Set-Content C:\\out\\r.txt x' },
    approvalCallId: 'call-1',
    permissionResult: {
      behavior: 'ask',
      message: 'Permission required',
      suggestedRule: 'PowerShell(Set-Content:*)',
      ...permissionResult,
    } as PendingApproval['permissionResult'],
    askedAtMs: 0,
  }
  const { result } = renderHook(() =>
    useThreadApprovalContexts({
      state: {} as never,
      queuedPlanConfirm: undefined,
      queuedEnterPlanConfirm: undefined,
      queuedPermissionConfirm: ask,
      submitToolResult: undefined as never,
      setPermissionMode: undefined as never,
      resolveToolUseConfirm: undefined as never,
      clearPlanApproval: undefined as never,
      rejectPlanApproval: undefined as never,
      onOpenPlanPanel: undefined as never,
    }),
  )
  return result.current.permissionAskValue.pending?.request
}

describe('the pending ask the footer reads', () => {
  it('carries the escalation details of a sandbox override ask', () => {
    const request = pendingRequest({
      reason: 'sandboxOverride',
      sandbox: { unconfinedReason: 'The report belongs in C:\\out.', deniedLine: 'Access to the path is denied.' },
    })
    expect(sandboxOverrideOf(request)).toEqual({
      unconfinedReason: 'The report belongs in C:\\out.',
      deniedLine: 'Access to the path is denied.',
    })
  })

  it('carries none for any other ask', () => {
    const request = pendingRequest({ reason: 'outside-workspace', directory: 'C:\\out' })
    expect(request && 'sandbox' in request).toBe(false)
    expect(sandboxOverrideOf(request)).toBeNull()
  })
})

describe('the escalation ask on a client that gets no details', () => {
  const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLElement | null

  it('still says the command would run outside the sandbox, and shows no reason of its own', () => {
    render(
      createElement(
        PermissionAskContext.Provider,
        {
          value: {
            pending: { toolCallId: 'tc-1', request: { toolName: 'PowerShell', reason: 'sandboxOverride' } } as never,
            resolve: vi.fn(),
          },
        },
        createElement(PermissionAskFooterControl),
      ),
    )
    expect(slot('permission-banner')?.textContent).toContain('Run PowerShell outside the sandbox?')
    expect(slot('sandbox-override-effect')?.textContent).toContain('runs without the sandbox')
    expect(slot('sandbox-override-reason')).toBeNull()
    expect(slot('sandbox-override-denied')).toBeNull()
  })
})
