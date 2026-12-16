/**
 * The gate's verdict on one shell call across mode, rules, fences, shell,
 * guard and sandbox (F-45 G20, G22, G24; F-44). The rows cover every pair of
 * values from any two dimensions at least once; the last test fails if an
 * edit drops a pair. Only the host edges are stubbed: the host's primitives,
 * the sandbox backend and the user settings read.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { isGuardedAdmission } from '../../shellGuard/guardCallPlan'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import type { ToolPermissionVerdict } from '../../toolkit/run/toolPermissionGate'
import {
  GUARD_OFF,
  PROJ,
  SESSION,
  decide,
  setUserSettings,
  useGuardHost,
  type Lists,
  type ShellName,
} from './guardGateFixture'

useGuardHost()
afterEach(() => configureShellSandboxService(null))

const DIMENSIONS = {
  mode: ['acceptEdits', 'default', 'bypassPermissions', 'plan'],
  rules: ['none', 'allow', 'ask', 'deny', 'readDeny'],
  fence: ['none', 'writes', 'reads', 'both'],
  shell: ['Bash', 'PowerShell'],
  guard: ['on', 'off', 'unavailable'],
  sandbox: ['off', 'on'],
} as const

type Dim = keyof typeof DIMENSIONS
type Value<D extends Dim> = (typeof DIMENSIONS)[D][number]
/**
 * `guarded`: allowed as `guardAutoRun`; `confined`: allowed as
 * `sandboxAutoRun`; `runs`: allowed with an admission the guard does not
 * hold; `asks`, `denied`.
 */
type Outcome = 'guarded' | 'confined' | 'runs' | 'asks' | 'denied'
type Row = [Value<'mode'>, Value<'rules'>, Value<'fence'>, Value<'shell'>, Value<'guard'>, Value<'sandbox'>, Outcome]

const ORDER: Dim[] = ['mode', 'rules', 'fence', 'shell', 'guard', 'sandbox']

/**
 * Rows for one command per shell that reads a path known only at run time
 * and writes inside the project, so each fence must judge it. A fence asks
 * over an allow rule and in bypassPermissions; plan mode refuses the call
 * whatever the rules allow or ask.
 */
const ROWS: Row[] = [
  ['acceptEdits', 'none', 'none', 'Bash', 'on', 'off', 'guarded'],
  ['acceptEdits', 'allow', 'writes', 'PowerShell', 'off', 'on', 'asks'],
  ['default', 'ask', 'reads', 'Bash', 'unavailable', 'on', 'asks'],
  ['bypassPermissions', 'deny', 'both', 'PowerShell', 'unavailable', 'off', 'denied'],
  ['plan', 'readDeny', 'none', 'PowerShell', 'on', 'on', 'denied'],
  ['default', 'readDeny', 'writes', 'Bash', 'off', 'off', 'asks'],
  ['bypassPermissions', 'none', 'reads', 'PowerShell', 'off', 'on', 'asks'],
  ['plan', 'allow', 'reads', 'Bash', 'on', 'off', 'denied'],
  ['default', 'deny', 'both', 'Bash', 'on', 'on', 'denied'],
  ['bypassPermissions', 'ask', 'writes', 'Bash', 'on', 'off', 'asks'],
  ['plan', 'ask', 'both', 'PowerShell', 'off', 'off', 'denied'],
  ['default', 'allow', 'none', 'PowerShell', 'unavailable', 'off', 'runs'],
  ['plan', 'none', 'writes', 'Bash', 'unavailable', 'off', 'denied'],
  ['acceptEdits', 'readDeny', 'reads', 'Bash', 'unavailable', 'off', 'asks'],
  ['acceptEdits', 'deny', 'none', 'Bash', 'off', 'off', 'denied'],
  ['acceptEdits', 'none', 'both', 'Bash', 'on', 'off', 'guarded'],
  ['acceptEdits', 'ask', 'none', 'Bash', 'on', 'off', 'asks'],
  ['bypassPermissions', 'allow', 'none', 'Bash', 'on', 'off', 'runs'],
  ['bypassPermissions', 'readDeny', 'both', 'Bash', 'on', 'off', 'asks'],
  ['plan', 'deny', 'writes', 'Bash', 'on', 'off', 'denied'],
  ['acceptEdits', 'allow', 'both', 'Bash', 'on', 'off', 'guarded'],
  ['acceptEdits', 'deny', 'reads', 'Bash', 'on', 'off', 'denied'],
  ['default', 'none', 'none', 'Bash', 'on', 'off', 'asks'],
  // Beyond the pairs: the auto-runs' own outcomes in acceptEdits.
  ['acceptEdits', 'none', 'none', 'PowerShell', 'on', 'on', 'confined'],
  ['acceptEdits', 'none', 'writes', 'PowerShell', 'on', 'off', 'guarded'],
  ['acceptEdits', 'none', 'none', 'PowerShell', 'off', 'off', 'asks'],
]

const COMMAND: Record<ShellName, string> = {
  Bash: 'cat "$f" > out.txt',
  PowerShell: 'Get-Content $f | Set-Content out.txt',
}

function lists(rules: Value<'rules'>, fence: Value<'fence'>, shell: ShellName): Lists {
  const rule = `${shell}(${COMMAND[shell]})`
  const out: Lists = {}
  if (rules === 'allow') out.allow = [rule]
  if (rules === 'ask') out.ask = [rule]
  if (rules === 'deny') out.deny = [rule]
  if (rules === 'readDeny') out.deny = ['Read(**/.env)']
  if (fence === 'writes' || fence === 'both') out.fences = { ...out.fences, blockWritesOutside: true }
  if (fence === 'reads' || fence === 'both') out.fences = { ...out.fences, blockReadsOutside: true }
  return out
}

/** A sandbox in effect for the project: a backend that confines both shells, its preparation pending. */
async function installSandbox(): Promise<void> {
  const service = new ShellSandboxService({
    host: {
      backend: async () =>
        ({
          id: 'test-backend',
          available: true,
          unavailableReason: '',
          levels: ['workspace-write'],
          unsupportedShells: [],
          enforcement: 'partial',
          confines: { writes: true, reads: false, network: false },
          preparation: 'instant',
          gaps: [],
          denialSignatures: ['Access is denied'],
          modelNotes: [],
          tempVariables: ['TMP', 'TEMP'],
        }) as never,
      readiness: async () => ({ prepared: false }),
      prepare: () => new Promise<never>(() => {}),
      revoke: () => new Promise<never>(() => {}),
      cancelPrepare: async () => {},
    },
    readEnabled: async () => true,
    writeEnabled: async () => {},
  })
  await service.load()
  configureShellSandboxService(service)
  service.projectOpened(PROJ, SESSION)
  await service.settledSoon(PROJ, 20)
}

async function verdictFor(row: Row): Promise<ToolPermissionVerdict> {
  const [mode, rules, fence, shell, guard, sandbox] = row
  const primitives = guard === 'unavailable' ? [] : [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE]
  if (sandbox === 'on') {
    await installSandbox()
    primitives.push(EXEC_CONFINEMENT_PRIMITIVE)
  }
  setHostPrimitives(primitives)
  if (guard === 'off') setUserSettings(GUARD_OFF)
  return decide({ name: shell, command: COMMAND[shell], mode, ...lists(rules, fence, shell) })
}

function expectOutcome(verdict: ToolPermissionVerdict, outcome: Outcome): void {
  const admission = verdict.decision === 'allow' ? verdict.admission : undefined
  switch (outcome) {
    case 'guarded':
      return expect(verdict).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    case 'confined':
      return expect(verdict).toMatchObject({ decision: 'allow', admission: 'sandboxAutoRun' })
    case 'runs':
      expect(verdict.decision).toBe('allow')
      return expect(isGuardedAdmission('acceptEdits', admission)).toBe(false)
    case 'asks':
      return expect(verdict.decision).toBe('ask')
    case 'denied':
      return expect(verdict.decision).toBe('deny')
  }
}

describe('a shell call across mode, rules, fences, shell, guard and sandbox', () => {
  it.each(ROWS)('%s, rules %s, fence %s, %s, guard %s, sandbox %s: %s', async (...row) => {
    expectOutcome(await verdictFor(row as Row), row[6] as Outcome)
  })

  it('covers every pair of values from any two dimensions', () => {
    const missing: string[] = []
    for (let i = 0; i < ORDER.length; i++) {
      for (let j = i + 1; j < ORDER.length; j++) {
        for (const a of DIMENSIONS[ORDER[i]]) {
          for (const b of DIMENSIONS[ORDER[j]]) {
            if (!ROWS.some(row => row[i] === a && row[j] === b)) missing.push(`${ORDER[i]}=${a} ${ORDER[j]}=${b}`)
          }
        }
      }
    }
    expect(missing).toEqual([])
  })
})
