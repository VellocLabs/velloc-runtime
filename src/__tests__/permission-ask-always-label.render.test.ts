// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'
import { PermissionAskContext } from '../components/assistant-ui/permission-ask-context'

afterEach(cleanup)

function renderAsk(request: Record<string, unknown>, canAlwaysAllow?: boolean) {
  const pending = { toolCallId: 'tc-1', request: { summary: 'x', ...request } }
  render(
    createElement(
      PermissionAskContext.Provider,
      { value: { pending: pending as never, resolve: async () => {}, ...(canAlwaysAllow === undefined ? {} : { canAlwaysAllow }) } },
      createElement(PermissionAskFooterControl),
    ),
  )
}

function alwaysButton(): HTMLElement {
  return document.querySelector('[data-slot="permission-allow-always"]') as HTMLElement
}

describe('the always-allow button of a permission ask', () => {
  it('names the shell prefix it grants', () => {
    renderAsk({ toolName: 'Bash', suggestedRule: 'Bash(npm run:*)' })
    expect(alwaysButton().textContent).toBe('Always allow npm run *')
  })

  it('names every rule of a line, an exact rule as its command', () => {
    renderAsk({ toolName: 'PowerShell', suggestedRule: 'PowerShell(git add:*)', suggestedRules: ['PowerShell(git add:*)', 'PowerShell(.\\x.ps1)'] })
    expect(alwaysButton().textContent).toBe('Always allow git add *, .\\x.ps1')
  })

  it('keeps "Always allow" for a rule that is not a shell content rule, or none', () => {
    renderAsk({ toolName: 'WebFetch', suggestedRule: 'WebFetch(domain:a.com)' })
    expect(alwaysButton().textContent).toBe('Always allow')
    cleanup()
    renderAsk({ toolName: 'Bash' })
    expect(alwaysButton().textContent).toBe('Always allow')
  })

  it('explains a git-after-directory-change ask and offers only this approval', () => {
    renderAsk({ toolName: 'Bash', suggestedRule: 'Bash(cd sub && git diff)', reason: 'repository-config' }, false)
    expect(alwaysButton()).toBeNull()
    expect(document.querySelector('[data-slot="permission-allow-once"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="permission-reason"]')?.textContent).toContain('changes directory before running git')
    cleanup()
    renderAsk({ toolName: 'Bash', suggestedRule: 'Bash(npm test)' })
    expect(document.querySelector('[data-slot="permission-reason"]')).toBeNull()
  })
})
