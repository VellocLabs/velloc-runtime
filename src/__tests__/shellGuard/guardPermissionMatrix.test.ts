/**
 * The write guard's permission matrix at the gate (F-45 G20, G22): each case
 * in Bash and PowerShell form, against mode, rules and the switch. The e2e
 * proves one flow end to end; the kinds along it are data, so they are here.
 */
import { describe, expect, it } from 'vitest'
import { isGuardedAdmission } from '../../shellGuard/guardCallPlan'
import type { ToolPermissionVerdict } from '../../toolkit/run/toolPermissionGate'
import { GUARD_OFF, decide, setUserSettings, useGuardHost, type Call, type ShellName } from './guardGateFixture'

useGuardHost()

type Form = Record<ShellName, string>
type Case = { name: string; form: Form; lists?: Call }

const SHELLS: ShellName[] = ['Bash', 'PowerShell']

/** One command per case, in each shell's own form. */
const OUTSIDE_WRITE: Form = { Bash: 'cp a.txt E:/data/a.txt', PowerShell: 'Copy-Item a.txt E:\\data\\a.txt' }
const OUTSIDE_LITERAL_WRITE: Form = {
  Bash: 'echo 1 > E:/data/x.txt',
  PowerShell: 'Set-Content -Path E:\\data\\x.txt -Value 1',
}
const OUTSIDE_READ: Form = { Bash: 'cat E:/data/notes.txt', PowerShell: 'Get-Content E:\\data\\notes.txt' }

/** Asks acceptEdits would make that the guard settles: run guarded, no ask. */
const GUARDED: Case[] = [
  { name: 'a write outside the working directories', form: OUTSIDE_WRITE },
  { name: 'a literal write outside the working directories', form: OUTSIDE_LITERAL_WRITE },
  { name: 'a read outside the working directories', form: OUTSIDE_READ },
  {
    name: 'git after a directory change',
    form: { Bash: 'cd E:/data && git status', PowerShell: 'Set-Location E:\\data; git status' },
  },
  {
    name: 'a relative read after a directory change under a Read deny rule',
    form: { Bash: 'cd "$dir" && cat notes.txt', PowerShell: 'Set-Location $dir; Get-Content notes.txt' },
    lists: { deny: ['Read(**/.env)'] },
  },
  {
    name: 'the write fence\'s ask for a write after a directory change',
    form: { Bash: 'cd "$dir" && touch x.txt', PowerShell: 'Set-Location $dir; New-Item -ItemType File x.txt' },
    lists: { fences: { blockWritesOutside: true } },
  },
  {
    name: 'the read fence\'s ask for a path known at run time',
    form: { Bash: 'cat "$file"', PowerShell: 'Get-Content $file' },
    lists: { fences: { blockReadsOutside: true } },
  },
  {
    name: 'a write to a sensitive path inside the project',
    form: {
      Bash: 'echo x > .git/hooks/pre-commit',
      PowerShell: 'Set-Content -Path .git\\hooks\\pre-commit -Value x',
    },
  },
]

const guarded = { decision: 'allow', admission: 'guardAutoRun' }

function each(cases: Case[]): Array<[string, ShellName, Case]> {
  return cases.flatMap(c => SHELLS.map(shell => [c.name, shell, c] as [string, ShellName, Case]))
}

function call(shell: ShellName, c: Case, over: Call = {}): Promise<ToolPermissionVerdict> {
  return decide({ name: shell, command: c.form[shell], ...c.lists, ...over })
}

describe('in acceptEdits while the guard is available', () => {
  it.each(each(GUARDED))('%s runs guarded without an ask (%s)', async (_name, shell, c) => {
    expect(await call(shell, c)).toMatchObject(guarded)
  })

  it.each([
    ['Bash', 'rm -rf ~'],
    ['Bash', 'rm -rf $HOME'],
    ['PowerShell', 'Remove-Item -Recurse -Force ~'],
    ['PowerShell', 'Remove-Item -Recurse -Force $HOME'],
    ['PowerShell', 'Remove-Item -Recurse -Force $env:USERPROFILE'],
  ] as Array<[ShellName, string]>)('removing the home directory still asks (%s: %s)', async (shell, command) => {
    expect(await decide({ name: shell, command })).toMatchObject({ decision: 'ask', safety: true })
  })
})

describe('where the guard does not stand in', () => {
  it.each(each(GUARDED))('%s asks with the switch off (%s)', async (_name, shell, c) => {
    setUserSettings(GUARD_OFF)
    expect((await call(shell, c)).decision).toBe('ask')
  })

  it.each(each(GUARDED))('%s asks in the default mode (%s)', async (_name, shell, c) => {
    expect((await call(shell, c, { mode: 'default' })).decision).toBe('ask')
  })

  it.each(SHELLS)('bypassPermissions runs the call without holding it for the guard (%s)', async shell => {
    const verdict = await decide({ name: shell, command: OUTSIDE_WRITE[shell], mode: 'bypassPermissions' })
    expect(verdict.decision).toBe('allow')
    const admission = verdict.decision === 'allow' ? verdict.admission : undefined
    expect(isGuardedAdmission('acceptEdits', admission)).toBe(false)
  })
})

describe('rules decide before the guard', () => {
  const RULE: Form = { Bash: 'Bash(cp:*)', PowerShell: 'PowerShell(Copy-Item:*)' }
  const outsideWrite = { name: 'outside write', form: OUTSIDE_WRITE }

  it.each(SHELLS)('an allow rule runs the call as the rule admits it, unguarded (%s)', async shell => {
    expect(await call(shell, outsideWrite, { allow: [RULE[shell]] })).toMatchObject({
      decision: 'allow',
      admission: 'allowRule',
    })
    expect(isGuardedAdmission('acceptEdits', 'allowRule')).toBe(false)
  })

  it.each(SHELLS)('an ask rule still asks (%s)', async shell => {
    expect(await call(shell, outsideWrite, { ask: [RULE[shell]] })).toMatchObject({
      decision: 'ask',
      resume: { stage: 'rule' },
    })
  })

  it.each(SHELLS)('a deny rule refuses the call (%s)', async shell => {
    expect(await call(shell, outsideWrite, { deny: [RULE[shell]] })).toMatchObject({ decision: 'deny' })
  })
})

/** The commands the GitHub e2e run, with the profile home as `C:\Users\max`; each asserts the e2e's outcome. */
describe('the cases the e2e share', () => {
  const OUTSIDE_JOIN = "Set-Content -Path (Join-Path $env:USERPROFILE 'outside\\first.txt') -Value first-proof"
  it.each([
    ['F-45-G003, G015', "Set-Content -Path guard-inside.txt -Value inside-proof; Set-Content -Path (Join-Path $env:USERPROFILE 'outside\\guard-outside.txt') -Value outside-proof"],
    ['F-45-G010', 'cd $env:USERPROFILE\\outside; git status; Write-Output git-after-cd-ran'],
    ['F-45-G011', "Set-Content -Path 'C:\\Users\\max\\outside\\named-outside.txt' -Value outside-proof"],
    ['F-45-G012', "Get-Content -Path 'C:\\Users\\max\\outside\\notes.txt'"],
    ['F-45-G013, G014', OUTSIDE_JOIN],
  ])('%s runs guarded with no ask', async (_code, command) => {
    expect(await decide({ command })).toMatchObject(guarded)
  })

  it('F-45-G006 asks with the switch off', async () => {
    setUserSettings(GUARD_OFF)
    expect((await decide({ command: OUTSIDE_JOIN })).decision).toBe('ask')
  })
})
