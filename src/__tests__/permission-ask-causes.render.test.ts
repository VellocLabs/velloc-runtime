// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { I18nProvider, setCatalog } from '../browser/webview/i18n'
import { ja } from '../browser/webview/i18n/messages/ja'
import { PermissionAskCauses } from '../components/assistant-ui/permission-ask-causes'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'
import { PermissionAskContext } from '../components/assistant-ui/permission-ask-context'
import type { PermissionAskCause } from '../runtime/RuntimeTypes'

vi.mock('../glic/unsavedEditsGate', () => ({ useUnsavedEditsGate: () => {} }))

afterEach(cleanup)

function renderAsk(request: Record<string, unknown>) {
  render(
    createElement(
      PermissionAskContext.Provider,
      {
        value: {
          pending: { toolCallId: 'tc-1', request: { toolName: 'Bash', suggestedRule: 'Bash', ...request } } as never,
          resolve: vi.fn(),
        },
      },
      createElement(PermissionAskFooterControl),
    ),
  )
}

const lines = () =>
  [...document.querySelectorAll('[data-slot="permission-cause"]')].map(el => [
    el.getAttribute('data-cause'),
    el.textContent,
  ])

describe('the causes an ask names', () => {
  it('lists each cause of a shell ask in order, with its values', () => {
    const causes: PermissionAskCause[] = [
      { kind: 'rule', rule: 'Bash(git push:*)', managed: false },
      { kind: 'nested-line', lines: ['bash -c "ls"'] },
      { kind: 'outside-paths', paths: ['E:\\shared\\data', 'F:\\x'] },
      { kind: 'runtime-paths', names: ['$TARGET'] },
      { kind: 'writes-after-cd' },
      { kind: 'relative-read-after-cd' },
    ]
    renderAsk({ shell: { command: 'git push' }, causes })
    expect(lines()).toEqual([
      ['rule', 'Your rule Bash(git push:*) asks for approval of this call.'],
      ['nested-line', 'It runs a nested command line that is not checked: bash -c "ls"'],
      ['outside-paths', 'It reaches outside the working folders: E:\\shared\\data, F:\\x'],
      ['runtime-paths', 'It names a path known only at run time: $TARGET'],
      ['writes-after-cd', 'It changes directory and then writes, so where the writes land cannot be checked.'],
      ['relative-read-after-cd', 'It reads a relative path after changing directory while a rule denies some reads.'],
    ])
  })

  it('says when the rule was set by the organization, on a file ask too', () => {
    renderAsk({ toolName: 'Edit', suggestedRule: 'Edit', causes: [{ kind: 'rule', rule: 'Edit', managed: true }] })
    expect(lines()).toEqual([
      ['rule', 'A rule set by your organization, Edit, asks for approval of this call.'],
    ])
  })

  it('shows markup in a value as text', () => {
    renderAsk({ shell: { command: 'x' }, causes: [{ kind: 'runtime-paths', names: ['<b>$X</b>'] }] })
    expect(document.querySelector('[data-slot="permission-cause"] b')).toBeNull()
    expect(lines()[0]![1]).toContain('<b>$X</b>')
  })

  it("joins a list with the locale's own mark", () => {
    setCatalog('ja', ja)
    render(
      createElement(
        I18nProvider,
        { locale: 'ja' },
        createElement(PermissionAskCauses, {
          causes: [{ kind: 'outside-paths', paths: ['E:\\a', 'F:\\b'] }],
        }),
      ),
    )
    expect(lines()[0]![1]).toContain('E:\\a、F:\\b')
  })

  it('shows no list for an ask with no named cause', () => {
    renderAsk({ shell: { command: 'npm test' } })
    expect(document.querySelector('[data-slot="permission-causes"]')).toBeNull()
  })
})
