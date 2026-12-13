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
const noteFor = (side: 'allow' | 'deny') =>
  document.querySelector(`[data-slot="permission-feedback"][data-note-for="${side}"]`) as HTMLInputElement | null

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
    expect(noteFor('deny')!.value).toBe('')
    expect(noteFor('allow')!.value).toBe('Ignore the snapshot')
    fireEvent.change(noteFor('deny')!, { target: { value: 'Use pnpm instead' } })
    fireEvent.click(slot('permission-deny')!)
    expect(resolve).toHaveBeenCalledWith('deny', 'Use pnpm instead')
  })

  it('sends the allow note with Allow once after the deny note was opened', () => {
    const resolve = renderShell({})
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    fireEvent.change(noteFor('allow')!, { target: { value: 'Then run lint' } })
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    fireEvent.click(slot('permission-allow-once')!)
    expect(resolve).toHaveBeenCalledWith('allow-once', 'Then run lint')
  })

  it('sends a typed allow note after focus moved to another control', () => {
    const resolve = renderShell({})
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    fireEvent.change(noteFor('allow')!, { target: { value: 'Then run lint' } })
    fireEvent.blur(noteFor('allow')!)
    fireEvent.click(slot('permission-allow-once')!)
    expect(resolve).toHaveBeenCalledWith('allow-once', 'Then run lint')
  })

  it('takes the action with its note on Enter in the note', () => {
    const resolve = renderShell({})
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    fireEvent.change(noteFor('deny')!, { target: { value: 'Use pnpm instead' } })
    fireEvent.keyDown(noteFor('deny')!, { key: 'Enter' })
    expect(resolve).toHaveBeenCalledWith('deny', 'Use pnpm instead')
    cleanup()
    const again = renderShell({})
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    fireEvent.keyDown(noteFor('allow')!, { key: 'Enter' })
    expect(again).toHaveBeenCalledWith('allow-once', undefined)
  })

  it('lets Tab leave a note through its action instead of reopening it', () => {
    renderShell({})
    const deny = slot('permission-deny')!
    expect(fireEvent.keyDown(deny, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(noteFor('deny'))
    // Forward: focus is back on Deny and the key keeps its default, moving on.
    expect(fireEvent.keyDown(noteFor('deny')!, { key: 'Tab' })).toBe(true)
    expect(document.activeElement).toBe(deny)
    // Backward from a note lands on its action and goes no further.
    fireEvent.keyDown(deny, { key: 'Tab' })
    expect(fireEvent.keyDown(noteFor('deny')!, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(deny)
  })

  it('keeps a note out of the tab order, so Shift+Tab from an action leaves the ask', () => {
    renderShell({})
    fireEvent.keyDown(slot('permission-allow-once')!, { key: 'Tab' })
    expect(noteFor('allow')!.tabIndex).toBe(-1)
  })

  it('focuses an open note again on Tab from its action', () => {
    renderShell({})
    const allow = slot('permission-allow-once')!
    fireEvent.keyDown(allow, { key: 'Tab' })
    fireEvent.change(noteFor('allow')!, { target: { value: 'Then run lint' } })
    allow.focus()
    fireEvent.keyDown(allow, { key: 'Tab' })
    expect(document.activeElement).toBe(noteFor('allow'))
  })

  it('ignores Esc and Enter while an input method is composing', () => {
    const resolve = renderShell({})
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    const composingKey = { isComposing: true, keyCode: 229 }
    fireEvent.keyDown(noteFor('deny')!, { key: 'Escape', ...composingKey })
    fireEvent.keyDown(noteFor('deny')!, { key: 'Enter', ...composingKey })
    fireEvent.keyDown(slot('permission-allow-rule')!, { key: 'Enter', ...composingKey })
    expect(resolve).not.toHaveBeenCalled()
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

  it('keeps the focus on the same action when the next ask replaces this one', () => {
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
    const first = slot('permission-allow-once')!
    first.focus()
    rerender(tree('tc-2'))
    expect(slot('permission-allow-once')).not.toBe(first)
    expect(document.activeElement).toBe(slot('permission-allow-once'))
    // Focus held by a note is not carried over.
    fireEvent.keyDown(slot('permission-deny')!, { key: 'Tab' })
    rerender(tree('tc-3'))
    expect(document.activeElement).toBe(document.body)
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
