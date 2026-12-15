// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'

vi.mock('../../glic/unsavedEditsGate', () => ({ useUnsavedEditsGate: () => {} }))

import { PermissionAskFooterControl } from '../../components/assistant-ui/permission-ask-footer-control'
import { PermissionAskContext, type ApprovalPick } from '../../components/assistant-ui/permission-ask-context'
import { guardOverrideOf } from '../../browser/webview/shellGuard/GuardOverrideDetails'
import { useThreadApprovalContexts } from '../../browser/webview/useThreadApprovalContexts'
import type { PendingApproval } from '../../runtime/RuntimeTypes'

afterEach(cleanup)

const GUARD = { unconfinedReason: 'npm keeps its prefix there.', refused: ['C:\\tools\\npm\\etc\\npmrc'], folder: 'C:\\tools\\npm\\etc' }

function contexts(guard: Record<string, unknown> = GUARD) {
  const resolved: unknown[] = []
  const ask: PendingApproval = {
    assistantMessage: {} as PendingApproval['assistantMessage'],
    toolName: 'PowerShell',
    input: { command: 'npm config set prefix C:\\tools\\npm' },
    approvalCallId: 'call-1',
    permissionResult: { behavior: 'ask', reason: 'guardOverride', allowRulesOffered: false, guard } as PendingApproval['permissionResult'],
    askedAtMs: 0,
  } as unknown as PendingApproval
  const { result } = renderHook(() =>
    useThreadApprovalContexts({
      state: {} as never,
      queuedPlanConfirm: undefined,
      queuedEnterPlanConfirm: undefined,
      queuedPermissionConfirm: ask,
      submitToolResult: undefined as never,
      setPermissionMode: undefined as never,
      resolveToolUseConfirm: (async (params: unknown) => void resolved.push(params)) as never,
      clearPlanApproval: undefined as never,
      rejectPlanApproval: undefined as never,
      onOpenPlanPanel: undefined as never,
    }),
  )
  return { value: result.current.permissionAskValue, resolved }
}

describe('the write guard ask (F-45 G27)', () => {
  it('shows the refused path, the folder and the model’s reason, with three choices and deny', () => {
    const { value } = contexts()
    expect(guardOverrideOf(value.pending?.request)).toEqual(GUARD)
    const view = render(createElement(PermissionAskContext.Provider, { value }, createElement(PermissionAskFooterControl)))
    const banner = view.container.querySelector('[data-slot="permission-banner"]')!
    expect(banner.getAttribute('data-reason')).toBe('guardOverride')
    expect(banner.textContent).toContain('without the write guard')
    expect(view.container.querySelector('[data-slot="guard-override-refused"]')!.textContent).toBe('C:\\tools\\npm\\etc\\npmrc')
    expect(view.container.querySelector('[data-slot="guard-override-reason"]')!.textContent).toBe('npm keeps its prefix there.')
    for (const slot of ['permission-allow-once', 'permission-allow-guard-folder', 'permission-allow-guard-folder-always', 'permission-deny']) {
      expect(view.container.querySelector(`[data-slot="${slot}"]`), slot).not.toBeNull()
    }
    expect(view.container.querySelector('[data-slot="permission-allow-always"]')).toBeNull()
  })

  it('offers no folder choice when there is no folder to allow', () => {
    const { value } = contexts({ unconfinedReason: 'x' })
    const view = render(createElement(PermissionAskContext.Provider, { value }, createElement(PermissionAskFooterControl)))
    expect(view.container.querySelector('[data-slot="permission-allow-guard-folder"]')).toBeNull()
    expect(view.container.querySelector('[data-slot="permission-allow-once"]')).not.toBeNull()
  })

  it.each([
    ['allow-guard-folder', 'session'],
    ['allow-guard-folder-always', 'userSettings'],
  ])('%s adds the folder to the %s', async (pick, destination) => {
    const { value, resolved } = contexts()
    await value.resolve!(pick as ApprovalPick)
    expect(resolved[0]).toMatchObject({
      behavior: 'allow',
      ruleEdits: [{ type: 'addGuardFolders', folders: ['C:\\tools\\npm\\etc'], destination }],
    })
  })

  it('run once and deny add nothing', async () => {
    for (const pick of ['allow-once', 'deny'] as const) {
      const { value, resolved } = contexts()
      await value.resolve!(pick)
      expect(resolved[0]).not.toHaveProperty('ruleEdits', expect.anything())
    }
  })

  it('the folder button reaches the resolver', () => {
    const picks: string[] = []
    const { value } = contexts()
    const view = render(
      createElement(
        PermissionAskContext.Provider,
        { value: { ...value, resolve: (pick: ApprovalPick) => void picks.push(pick) } },
        createElement(PermissionAskFooterControl),
      ),
    )
    fireEvent.click(view.container.querySelector('[data-slot="permission-allow-guard-folder"]')!)
    expect(picks).toEqual(['allow-guard-folder'])
  })
})
