import { describe, expect, it } from 'vitest'
import {
  autoRejectMessage,
  dontAskRejectMessage,
  ruleDenialMessage,
  userRejectMessage,
} from '../permissions/denialMessages'

// The texts the model reads after a refused call (F-13): each says the call
// did not run, and none invites a retry.

describe('user rejection', () => {
  it('says the call did not run and not to retry it', () => {
    expect(userRejectMessage('Bash')).toBe('Permission denied by the user: Bash did not run. Do not retry this call.')
  })

  it('keeps the refusal and quotes the reason the user typed after it', () => {
    expect(userRejectMessage('Bash', { feedback: '  use the test script instead \n' })).toBe(
      'Permission denied by the user: Bash did not run. Do not retry this call. The user said: use the test script instead',
    )
  })

  it('reads a blank reason as no reason', () => {
    expect(userRejectMessage('Bash', { feedback: '   ' })).toBe(userRejectMessage('Bash'))
  })

  it('says a rejected edit wrote nothing', () => {
    expect(userRejectMessage('Edit', { edit: true, feedback: 'wrong file' })).toBe(
      'Permission denied by the user: Edit did not run. No changes were written. Do not retry this call. The user said: wrong file',
    )
    expect(userRejectMessage('Bash')).not.toContain('No changes were written')
  })
})

describe('deny rule', () => {
  it('names the rule, the tool and the command', () => {
    expect(ruleDenialMessage('Bash', { command: 'rm -rf build' }, 'Bash(rm:*)')).toBe(
      'Permission denied by rule "Bash(rm:*)": Bash did not run. Command: rm -rf build',
    )
  })

  it('names the tool alone when the call has no command, and a nameless rule as a deny rule', () => {
    expect(ruleDenialMessage('WebFetch', { url: 'https://example.test' }, 'WebFetch')).toBe(
      'Permission denied by rule "WebFetch": WebFetch did not run.',
    )
    expect(ruleDenialMessage('Bash', { command: '  ' }, undefined)).toBe(
      'Permission denied by a deny rule: Bash did not run.',
    )
  })

  it('keeps a multi-line command on one clipped line', () => {
    const text = ruleDenialMessage('Bash', { command: `echo a\n${'x'.repeat(300)}` }, 'Bash(echo:*)')
    expect(text).not.toContain('\n')
    expect(text).toContain('Command: echo a x')
    expect(text.endsWith('…')).toBe(true)
  })

  it('never splits a character outside the BMP when clipping', () => {
    const text = ruleDenialMessage('Bash', { command: '😀'.repeat(201) }, 'Bash(echo:*)')
    expect(text.isWellFormed()).toBe(true)
  })
})

describe('no approval prompt can be shown', () => {
  it('says the call did not run, not to claim success, not to retry, and offers no other route', () => {
    const text = autoRejectMessage('Bash')
    expect(text).toContain('Permission to use Bash has been denied.')
    expect(text).toContain('so it did not run')
    expect(text).toContain('Do not claim it succeeded')
    expect(text).toContain('do not retry it in this session')
    expect(text).toContain('tell the user what you were trying to do')
    expect(text).not.toMatch(/other tools/i)
  })
})

describe("don't ask mode", () => {
  it('names the tool and the mode, then the guidance', () => {
    const text = dontAskRejectMessage('Bash')
    expect(text).toContain("Permission to use Bash has been denied because prompts are disabled (don't ask mode).")
    expect(text).toContain('STOP and explain to the user')
  })
})

describe('an ask the dialog settled without an allow', () => {
  it('is the person\'s rejection, with their reason', async () => {
    const { dialogRefusalMessage } = await import('../toolkit/run/toolPermissionGate')
    expect(dialogRefusalMessage('Write', { behavior: 'reject', feedback: 'not that file' })).toBe(
      userRejectMessage('Write', { edit: true, feedback: 'not that file' }),
    )
  })

  it('is the hook\'s own text when a PermissionRequest hook denied it, never the user\'s words', async () => {
    const { dialogRefusalMessage } = await import('../toolkit/run/toolPermissionGate')
    const { PERMISSION_REQUEST_DENIED } = await import('../lifecycleHooks/permissionRequestHooks')
    expect(dialogRefusalMessage('Bash', { behavior: 'reject', feedback: 'blocked by policy', decidedBy: 'hook' })).toBe(
      'blocked by policy',
    )
    expect(dialogRefusalMessage('Bash', { behavior: 'reject', decidedBy: 'hook' })).toBe(PERMISSION_REQUEST_DENIED)
  })

  it('is the interruption when the turn was stopped', async () => {
    const { dialogRefusalMessage } = await import('../toolkit/run/toolPermissionGate')
    expect(dialogRefusalMessage('Bash', { behavior: 'abort' })).toBe('Interrupted by user')
    expect(dialogRefusalMessage('Bash', { behavior: 'abort', feedback: 'User aborted' })).toBe('User aborted')
  })
})
