// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'

vi.mock('../glic/unsavedEditsGate', () => ({ useUnsavedEditsGate: () => {} }))
import {
  PermissionAskContext,
  type PermissionAskContextValue,
} from '../components/assistant-ui/permission-ask-context'
import { useThreadApprovalContexts } from '../browser/webview/useThreadApprovalContexts'
import type { PendingApproval } from '../runtime/RuntimeTypes'
import type { RuleEdit } from '../permissions/ruleUpdates'

afterEach(cleanup)

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLElement | null

function renderShell(
  request: Record<string, unknown>,
  value: Partial<PermissionAskContextValue> = {},
) {
  const resolve = vi.fn()
  render(
    createElement(
      PermissionAskContext.Provider,
      {
        value: {
          pending: {
            toolCallId: 'tc-1',
            request: {
              toolName: 'Bash',
              summary: 'npm test',
              suggestedRule: 'Bash(npm test:*)',
              suggestedRules: ['Bash(npm test:*)'],
              shell: { command: 'npm test', description: 'Run the test suite' },
              ...request,
            },
          } as never,
          resolve,
          ...value,
        },
      },
      createElement(PermissionAskFooterControl),
    ),
  )
  return resolve
}

describe('a shell ask', () => {
  it('shows the command and what it does, with its own actions', () => {
    renderShell({}, { canAcceptEdits: true })
    expect(slot('permission-command')?.textContent).toBe('npm test')
    expect(slot('permission-description')?.textContent).toBe('Run the test suite')
    expect(slot('permission-allow-once')).not.toBeNull()
    expect(slot('permission-deny')).not.toBeNull()
    expect(slot('permission-accept-edits')).toBeNull()
  })

  it('keeps the session folder grant an outside-workspace or outside-read ask carries', () => {
    renderShell({}, { canAllowFolder: true })
    expect(slot('permission-allow-folder')?.textContent).toBe('Allow this folder for this session')
    cleanup()
    renderShell({}, { canAllowReadFolder: true })
    expect(slot('permission-allow-read-folder')?.textContent).toBe('Allow reading this folder')
  })

  it('orders its own actions allow once, don\'t ask, deny', () => {
    renderShell({})
    const slots = [...document.querySelectorAll('[data-slot="permission-banner"] button')].map(
      b => b.getAttribute('data-slot'),
    )
    expect(slots).toEqual(['permission-allow-once', 'permission-allow-always', 'permission-deny'])
  })

  it('pre-fills the editable prefix with the rule and keeps the edited text on allow', () => {
    const resolve = renderShell({})
    const input = slot('permission-allow-rule') as HTMLInputElement
    expect(input.value).toBe('npm test:*')
    fireEvent.change(input, { target: { value: 'npm test -- --watch:*' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(resolve).toHaveBeenCalledWith('allow-always', undefined, 'npm test -- --watch:*')
  })

  it('names every command an apply-all choice saves', () => {
    const resolve = renderShell({
      suggestedRule: 'Bash(git add:*)',
      suggestedRules: ['Bash(git add:*)', 'Bash(git commit:*)'],
    })
    expect(slot('permission-allow-always')?.textContent).toBe('Always allow git add *, git commit *')
    ;(slot('permission-allow-always') as HTMLButtonElement).click()
    expect(resolve).toHaveBeenCalledWith('allow-always', undefined)
  })

  it('offers no don\'t-ask choice when no kept rule would settle it', () => {
    renderShell({}, { canAlwaysAllow: false })
    expect(slot('permission-allow-always')).toBeNull()
    expect(slot('permission-allow-rule')).toBeNull()
  })

  it('keeps a note per action, and sends only the note of the action taken', () => {
    const resolve = renderShell({})
    expect(slot('permission-feedback')).toBeNull()
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    fireEvent.change(slot('permission-feedback')!, { target: { value: 'Ignore the snapshot' } })
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    expect((slot('permission-feedback') as HTMLInputElement).value).toBe('')
    fireEvent.change(slot('permission-feedback')!, { target: { value: 'Use pnpm instead' } })
    fireEvent.click(slot('permission-deny')!)
    expect(resolve).toHaveBeenCalledWith('deny', 'Use pnpm instead')
  })

  it('sends no note on Esc even with one typed', () => {
    const resolve = renderShell({})
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    fireEvent.change(slot('permission-feedback')!, { target: { value: 'wait' } })
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Escape' })
    expect(resolve).toHaveBeenCalledWith('deny', undefined)
  })

  it('resets the edited rule and notes for a new ask', () => {
    const tree = (toolCallId: string) =>
      createElement(
        PermissionAskContext.Provider,
        {
          value: {
            pending: {
              toolCallId,
              request: {
                toolName: 'Bash',
                summary: 'npm test',
                suggestedRule: 'Bash(npm test:*)',
                suggestedRules: ['Bash(npm test:*)'],
                shell: { command: 'npm test' },
              },
            } as never,
            resolve: vi.fn(),
          },
        },
        createElement(PermissionAskFooterControl),
      )
    const { rerender } = render(tree('tc-1'))
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    fireEvent.change(slot('permission-feedback')!, { target: { value: 'note for the first ask' } })
    fireEvent.change(slot('permission-allow-rule')!, { target: { value: 'npm run:*' } })
    rerender(tree('tc-2'))
    expect(slot('permission-feedback')).toBeNull()
    expect((slot('permission-allow-rule') as HTMLInputElement).value).toBe('npm test:*')
  })

  it('collapses an empty note when focus leaves it', () => {
    renderShell({})
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    fireEvent.blur(slot('permission-feedback')!)
    expect(slot('permission-feedback')).toBeNull()
  })
})

describe('a non-shell ask', () => {
  it('keeps the session offers and the always-visible feedback field', () => {
    render(
      createElement(
        PermissionAskContext.Provider,
        {
          value: {
            pending: {
              toolCallId: 'tc-2',
              request: { toolName: 'Write', summary: 'E:\\data', suggestedRule: 'Write' },
            } as never,
            resolve: vi.fn(),
            canAcceptEdits: true,
          },
        },
        createElement(PermissionAskFooterControl),
      ),
    )
    expect(slot('permission-accept-edits')).not.toBeNull()
    expect(slot('permission-feedback')).not.toBeNull()
    expect(slot('permission-command')).toBeNull()
  })
})

describe('saving a shell ask\'s edited rule', () => {
  type Resolution = { behavior: string; ruleEdits?: RuleEdit[] }

  function askValue(rules: string[], confirm: (r: Resolution) => Promise<void>) {
    const ask: PendingApproval = {
      assistantMessage: {} as PendingApproval['assistantMessage'],
      toolName: 'Bash',
      description: 'Run the tests',
      input: { command: 'npm test', description: 'Run the tests' },
      approvalCallId: 'call-1',
      permissionResult: {
        behavior: 'ask',
        message: 'Permission required',
        suggestedRule: rules[0],
        suggestedRules: rules,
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
        resolveToolUseConfirm: confirm as never,
        clearPlanApproval: undefined as never,
        rejectPlanApproval: undefined as never,
        onOpenPlanPanel: undefined as never,
      }),
    )
    return result.current.permissionAskValue
  }

  it('keeps the edited prefix as the rule, in local settings', async () => {
    const confirm = vi.fn(async (_r: Resolution) => {})
    const value = askValue(['Bash(npm test:*)'], confirm)
    await value.resolve!('allow-always', undefined, 'npm test -- --watch:*')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      behavior: 'allow',
      ruleEdits: [
        {
          type: 'addRules',
          behavior: 'allow',
          rules: ['Bash(npm test -- --watch:*)'],
          destination: 'localSettings',
        },
      ],
    }))
  })

  it('keeps no rule when the edited prefix is empty', async () => {
    const confirm = vi.fn(async (_r: Resolution) => {})
    const value = askValue(['Bash(npm test:*)'], confirm)
    await value.resolve!('allow-always', undefined, '   ')
    const [resolution] = confirm.mock.calls[0]!
    expect(resolution.behavior).toBe('allow')
    expect(resolution.ruleEdits).toBeUndefined()
  })

  it('saves every suggested rule when none was edited', async () => {
    const confirm = vi.fn(async (_r: Resolution) => {})
    const rules = ['Bash(git add:*)', 'Bash(git commit:*)']
    const value = askValue(rules, confirm)
    await value.resolve!('allow-always')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      ruleEdits: [
        { type: 'addRules', behavior: 'allow', rules, destination: 'localSettings' },
      ],
    }))
  })
})
