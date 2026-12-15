/**
 * Which allowed shell calls run under the write guard (F-45 G20, G22, G24,
 * G4) and the `guard` input they carry.
 */
import { describe, expect, it } from 'vitest'
import type { ShellAdmission } from '../../permissions/confinementPolicy'
import type { GuardEnvironment } from '../../shellGuard/guardDefaults'
import {
  guardUnavailable,
  isGuardedAdmission,
  planGuardCall,
  withGuard,
  type GuardCallQuery,
} from '../../shellGuard/guardCallPlan'

const ROOT = 'D:\\work\\project'
const ENV: GuardEnvironment = {
  USERPROFILE: 'C:\\Users\\max',
  LOCALAPPDATA: 'C:\\Users\\max\\AppData\\Local',
  APPDATA: 'C:\\Users\\max\\AppData\\Roaming',
  TEMP: 'C:\\Users\\max\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\max\\AppData\\Local\\Temp',
}

const query = (over: Partial<GuardCallQuery> = {}): GuardCallQuery => ({
  mode: 'acceptEdits',
  admission: 'acceptEditsWrite',
  sandboxInEffect: false,
  settings: { kind: 'read', section: undefined },
  environment: ENV,
  hostGuards: true,
  sessionId: 'sess-1',
  projectRoot: ROOT,
  ...over,
})

describe('which calls the guard holds', () => {
  it('holds a call acceptEdits ran without an ask, also after a switch out of acceptEdits', () => {
    for (const admission of ['acceptEditsWrite', 'sandboxAutoRun', 'guardAutoRun'] as const) {
      for (const mode of ['acceptEdits', 'default', 'plan', undefined]) {
        expect(isGuardedAdmission(mode, admission), `${admission} in ${mode}`).toBe(true)
      }
    }
  })

  it('leaves every call unguarded in bypassPermissions and dontAsk', () => {
    for (const admission of ['acceptEditsWrite', 'sandboxAutoRun', 'guardAutoRun'] as const) {
      for (const mode of ['bypassPermissions', 'dontAsk']) {
        expect(isGuardedAdmission(mode, admission), `${admission} in ${mode}`).toBe(false)
        expect(planGuardCall(query({ mode, admission }))).toMatchObject({ kind: 'unguarded', reason: 'not-admitted' })
      }
    }
  })

  it('leaves a person\'s approval, an allow rule, a read-only line and an unknown admission unguarded', () => {
    for (const admission of ['personApproved', 'allowRule', 'readOnly', 'other', undefined] as Array<ShellAdmission | undefined>) {
      expect(isGuardedAdmission('acceptEdits', admission), String(admission)).toBe(false)
      expect(planGuardCall(query({ admission }))).toEqual({ kind: 'unguarded', reason: 'not-admitted', omitted: [] })
    }
  })
})

describe('when the guard is unavailable', () => {
  it('is available with the switch on, a read file, an environment and a host that lists it', () => {
    expect(guardUnavailable(query())).toBeUndefined()
    expect(guardUnavailable(query({ settings: { kind: 'read', section: { enabled: true } } }))).toBeUndefined()
  })

  it('names each reason, the sandbox first', () => {
    expect(guardUnavailable(query({ sandboxInEffect: true, hostGuards: false }))).toBe('sandbox')
    expect(guardUnavailable(query({ settings: { kind: 'unreadable' } }))).toBe('settings-unreadable')
    expect(guardUnavailable(query({ settings: { kind: 'read', section: { enabled: false } } }))).toBe('off')
    expect(guardUnavailable(query({ environment: {} }))).toBe('no-environment')
    expect(guardUnavailable(query({ environment: { TEMP: '' } }))).toBe('no-environment')
    expect(guardUnavailable(query({ hostGuards: false }))).toBe('host')
  })

  it('runs the call unguarded, never refused, for each reason', () => {
    const cases: Array<[Partial<GuardCallQuery>, string]> = [
      [{ sandboxInEffect: true }, 'sandbox'],
      [{ settings: { kind: 'unreadable' } }, 'settings-unreadable'],
      [{ settings: { kind: 'read', section: { enabled: false } } }, 'off'],
      [{ environment: {} }, 'no-environment'],
      [{ hostGuards: false }, 'host'],
    ]
    for (const [over, reason] of cases) {
      expect(planGuardCall(query(over)), reason).toEqual({ kind: 'unguarded', reason, omitted: [] })
    }
  })
})

describe('the guard a held call carries', () => {
  it('carries the session id and the call\'s allowed folders, the project root first', () => {
    const plan = planGuardCall(
      query({
        additionalDirectories: ['D:\\work\\shared'],
        settings: { kind: 'read', section: { allowWrite: ['F:\\builds'] } },
      }),
    )
    expect(plan.kind).toBe('guarded')
    if (plan.kind !== 'guarded') return
    expect(plan.guard.session_id).toBe('sess-1')
    expect(plan.guard.allow.slice(0, 3)).toEqual([ROOT, 'D:\\work\\shared', 'F:\\builds'])
    expect(plan.guard.allow).toContain('C:\\Users\\max\\AppData\\Local\\Temp')
    expect(Object.keys(plan.guard).sort()).toEqual(['allow', 'session_id'])
  })

  it('runs the call unguarded without a session id within the host\'s 256 bytes', () => {
    expect(planGuardCall(query({ sessionId: undefined }))).toMatchObject({ kind: 'unguarded', reason: 'no-session' })
    expect(planGuardCall(query({ sessionId: '' }))).toMatchObject({ kind: 'unguarded', reason: 'no-session' })
    expect(planGuardCall(query({ sessionId: 'é'.repeat(129) }))).toMatchObject({ kind: 'unguarded', reason: 'no-session' })
    expect(planGuardCall(query({ sessionId: 'é'.repeat(128) }))).toMatchObject({ kind: 'guarded' })
  })

  it('runs the call unguarded without a usable project root', () => {
    expect(planGuardCall(query({ projectRoot: undefined }))).toMatchObject({ kind: 'unguarded', reason: 'no-rules' })
    expect(planGuardCall(query({ projectRoot: 'relative\\dir' }))).toMatchObject({ kind: 'unguarded', reason: 'no-rules' })
  })

  it('returns the rules it left out for the caller to log', () => {
    const plan = planGuardCall(query({ settings: { kind: 'read', section: { allowWrite: ['not\\absolute'] } } }))
    expect(plan.kind).toBe('guarded')
    expect(plan.omitted).toEqual([expect.objectContaining({ path: 'not\\absolute', reason: 'form' })])
  })
})

describe('the host args of a shell call', () => {
  const guard = { session_id: 'sess-1', allow: [ROOT] }

  it('adds the plan\'s guard', () => {
    expect(withGuard({ command: 'npm test' }, guard)).toEqual({ command: 'npm test', guard })
  })

  it('drops a guard the model wrote, with or without one from the plan', () => {
    const fromModel = { command: 'npm test', guard: { session_id: 'x', allow: ['C:\\'] } }
    expect(withGuard(fromModel, undefined)).toEqual({ command: 'npm test' })
    expect(withGuard(fromModel, guard)).toEqual({ command: 'npm test', guard })
  })

  it('returns args that name no guard and get none as they came', () => {
    const args = { command: 'npm test' }
    expect(withGuard(args, undefined)).toBe(args)
  })
})
