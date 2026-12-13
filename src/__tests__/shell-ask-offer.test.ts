import { describe, expect, it } from 'vitest'
import { shellDontAskOffer, shellRuleFromText } from '../permissions/shellAskOffer'

describe('the "don\'t ask again" offer of a shell ask', () => {
  it('offers one edited prefix, pre-filled with the rule content', () => {
    expect(shellDontAskOffer('Bash', ['Bash(npm run:*)'], true)).toEqual({
      kind: 'editable',
      prefill: 'npm run:*',
    })
  })

  it('offers an apply-all choice when the line needs several rules', () => {
    expect(
      shellDontAskOffer('PowerShell', ['PowerShell(git add:*)', 'PowerShell(Get-ChildItem:*)'], true),
    ).toEqual({
      kind: 'apply-all',
      rules: ['PowerShell(git add:*)', 'PowerShell(Get-ChildItem:*)'],
    })
  })

  it('offers nothing when no kept rule would settle the ask', () => {
    expect(shellDontAskOffer('Bash', ['Bash(npm test:*)'], false)).toEqual({ kind: 'none' })
    expect(shellDontAskOffer('Bash', [], true)).toEqual({ kind: 'none' })
    expect(shellDontAskOffer('Bash', ['Read(.)'], true)).toEqual({ kind: 'none' })
  })
})

describe('the rule an edited shell prefix keeps', () => {
  it('wraps a bare prefix in the tool rule', () => {
    expect(shellRuleFromText('Bash', 'npm run:*')).toBe('Bash(npm run:*)')
  })

  it('keeps text already written as the tool rule', () => {
    expect(shellRuleFromText('Bash', 'Bash(git push:*)')).toBe('Bash(git push:*)')
    expect(shellRuleFromText('Bash', 'Bash')).toBe('Bash')
  })
})
