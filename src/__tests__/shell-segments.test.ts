/**
 * Shell allow rules one command at a time (F-13): splitting a line, which rule
 * "Always allow" offers, and when a prefix rule may match the whole line.
 */
import { describe, expect, it } from 'vitest'
import {
  allowRuleBySegments,
  isNeutralSegment,
  lineWithoutCoveredCommands,
  ruleMayMatchWholeLine,
  shellSegments,
  suggestShellRules,
} from '../permissions/shellSegments'
import { permissionSuggestionsOf } from '../lifecycleHooks/permissionRequestHooks'

const texts = (command: string, tool = 'Bash') => shellSegments(command, tool)?.map(s => s.text) ?? null

describe('shellSegments', () => {
  it('splits a line at && || ; | & and keeps each command as written', () => {
    expect(texts('cd /d/x && node a.ts --grep "@F 1" > out.log 2>&1; echo exit $?')).toEqual([
      'cd /d/x',
      'node a.ts --grep "@F 1" > out.log 2>&1',
      'echo exit $?',
    ])
    expect(texts('a || b | c & d &')).toEqual(['a', 'b', 'c', 'd'])
    expect(texts('Get-Date; node a.js *> out.log', 'PowerShell')).toEqual(['Get-Date', 'node a.js *> out.log'])
  })

  it('does not split a line with a nested line, a subshell, a line break or an empty command', () => {
    expect(texts('ls $(pwd) | wc -l')).toBeNull()
    expect(texts('a; (b)')).toBeNull()
    expect(texts('a\nb')).toBeNull()
    expect(texts('a;; b')).toBeNull()
    expect(texts('ls', 'Read')).toBeNull()
  })

  it('takes a plain directory change and a read-only command as neutral, a wrapper not', () => {
    const neutral = (command: string) => isNeutralSegment(shellSegments(command, 'Bash')![0]!, 'Bash')
    expect(neutral('cd ./src')).toBe(true)
    expect(neutral('echo exit $?')).toBe(true)
    expect(neutral('git status')).toBe(true)
    expect(neutral('env rm -rf x')).toBe(false)
    expect(neutral('rm x')).toBe(false)
    expect(neutral('cat a > b')).toBe(false)
  })
})

describe('suggestShellRules', () => {
  it('offers <launcher> <target>:* for a launcher and the command it runs', () => {
    const line = 'cd /d/work/app && node scripts/run.ts --ref main --grep "@tag one" --verify > logs/a.log 2>&1; echo exit $?'
    expect(suggestShellRules('Bash', line)).toEqual(['Bash(node scripts/run.ts:*)'])
    expect(suggestShellRules('Bash', 'git push origin main')).toEqual(['Bash(git push:*)'])
  })

  it('offers the exact command otherwise', () => {
    expect(suggestShellRules('Bash', 'rm -rf build')).toEqual(['Bash(rm -rf build)'])
    expect(suggestShellRules('Bash', 'node -e "1"')).toEqual(['Bash(node -e "1")'])
    expect(suggestShellRules('Bash', 'ls $(pwd)')).toEqual(['Bash(ls $\\(pwd\\))'])
    expect(suggestShellRules('Bash', 'cd ./src && ls')).toEqual(['Bash(cd ./src && ls)'])
    expect(suggestShellRules('Bash', 'git status')).toEqual(['Bash(git status:*)'])
  })

  it('offers one rule per command that needs one, without repeats', () => {
    expect(suggestShellRules('Bash', 'npm test && rm -rf dist && npm test --watch')).toEqual([
      'Bash(npm test:*)',
      'Bash(rm -rf dist)',
    ])
  })

  it('hands every rule to PermissionRequest hooks as one addRules', () => {
    expect(
      permissionSuggestionsOf({ suggestedRule: 'Bash(a b:*)', suggestedRules: ['Bash(a b:*)', 'Bash(rm x)'] }),
    ).toEqual([
      {
        type: 'addRules',
        rules: [
          { toolName: 'Bash', ruleContent: 'a b:*' },
          { toolName: 'Bash', ruleContent: 'rm x' },
        ],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ])
  })
})

describe('allow rules one command at a time', () => {
  const allow = ['Bash(node tool.js:*)']

  it('lets a prefix or wildcard rule match the whole line only when it is one command', () => {
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x', 'Bash')).toBe(true)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x; rm -rf y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x | tee y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine(allow[0]!, 'node tool.js --x\nrm y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine('Bash(node *)', 'node a && rm y', 'Bash')).toBe(false)
    expect(ruleMayMatchWholeLine('Bash(node a && rm y)', 'node a && rm y', 'Bash')).toBe(true)
  })

  it('allows a line whose commands are each covered or neutral, at least one covered', () => {
    expect(allowRuleBySegments('Bash', 'cd ./src && node tool.js --x; echo $?', allow, [])).toBe(allow[0])
    expect(allowRuleBySegments('Bash', 'cd ./src && ls', allow, [])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; rm y', allow, [])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; rm y', allow, ['Bash(rm y)'])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js; echo hi', allow, ['Bash(echo:*)'])).toBeUndefined()
    expect(allowRuleBySegments('Bash', 'node tool.js', allow, [])).toBeUndefined()
  })

  it('leaves the uncovered commands of a line for the path check', () => {
    expect(lineWithoutCoveredCommands('Bash', 'cd ./src && node tool.js > x.log; rm y', allow)).toBe(
      'cd ./src && echo; rm y',
    )
  })
})
