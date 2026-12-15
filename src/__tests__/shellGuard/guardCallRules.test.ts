/**
 * One guarded call's allowed folders (F-45 G21) and the host's form and
 * limits on them (G1).
 */
import { describe, expect, it } from 'vitest'
import { guardDefaults, type GuardEnvironment } from '../../shellGuard/guardDefaults'
import { guardRulesForCall } from '../../shellGuard/guardCallRules'
import { GUARD_MAX_RULE_BYTES, GUARD_MAX_RULES, guardRuleBytes } from '../../shellGuard/guardRuleForm'

const ROOT = 'D:\\work\\project'
const ENV: GuardEnvironment = {
  USERPROFILE: 'C:\\Users\\max',
  LOCALAPPDATA: 'C:\\Users\\max\\AppData\\Local',
  APPDATA: 'C:\\Users\\max\\AppData\\Roaming',
  TEMP: 'C:\\Users\\max\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\max\\AppData\\Local\\Temp',
}

describe('the allowed folders of one call', () => {
  it('lists the project root, additional directories, always-allow, settings, then the defaults', () => {
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      additionalDirectories: ['D:\\work\\shared'],
      alwaysAllow: ['E:\\scratch'],
      userSettings: { allowWrite: ['F:\\builds'] },
      environment: ENV,
    })
    expect(allow.slice(0, 4)).toEqual([ROOT, 'D:\\work\\shared', 'E:\\scratch', 'F:\\builds'])
    expect(allow).toContain('C:\\Users\\max\\AppData\\Local\\npm-cache')
    expect(allow.indexOf('C:\\Users\\max\\AppData\\Local\\Temp')).toBeGreaterThan(3)
    expect(omitted).toEqual([])
  })

  it('ignores a relocation the host process has but the shell does not get', () => {
    const { allow } = guardRulesForCall({
      projectRoot: ROOT,
      environment: { ...ENV, npm_config_cache: 'C:\\npm\\cache' },
    })
    expect(allow).toContain('C:\\Users\\max\\AppData\\Local\\npm-cache')
    expect(allow).not.toContain('C:\\npm\\cache')
  })

  it('follows a relocation the call passes to the shell', () => {
    const { allow } = guardRulesForCall({
      projectRoot: ROOT,
      environment: ENV,
      shellEnvironment: { npm_config_cache: 'D:\\npm-cache' },
    })
    expect(allow).toContain('D:\\npm-cache')
    expect(allow).not.toContain('C:\\Users\\max\\AppData\\Local\\npm-cache')
  })

  it('leaves out the defaults of an ecosystem switched off, and only those', () => {
    const { allow } = guardRulesForCall({
      projectRoot: ROOT,
      userSettings: { defaults: { node: false } },
      environment: ENV,
    })
    expect(allow).not.toContain('C:\\Users\\max\\AppData\\Local\\npm-cache')
    expect(allow).toContain('C:\\Users\\max\\.cargo\\registry')
    const stillOn = guardRulesForCall({
      projectRoot: ROOT,
      userSettings: { defaults: { node: true } as unknown as Record<string, false> },
      environment: ENV,
    })
    expect(stillOn.allow).toContain('C:\\Users\\max\\AppData\\Local\\npm-cache')
  })

  it('takes the allowed folders from the settings it is given and nothing else', () => {
    const { allow } = guardRulesForCall({ projectRoot: ROOT, environment: {} })
    expect(allow).toEqual([ROOT])
  })

  it('keeps one rule per folder, ignoring case, separators and trailing separators', () => {
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      additionalDirectories: ['d:/WORK/project/', 'D:\\work\\other', 'D:\\work\\other\\'],
      userSettings: { allowWrite: ['D:\\WORK\\OTHER'] },
      environment: {},
    })
    expect(allow).toEqual([ROOT, 'D:\\work\\other'])
    expect(omitted).toEqual([])
  })

  it('leaves out a rule the host would refuse, names it, and keeps the rest', () => {
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      additionalDirectories: ['relative\\dir', 'D:\\a\\..\\b'],
      alwaysAllow: ['*:\\x'],
      userSettings: { allowWrite: ['\\\\ser*\\share\\x', 'D:\\nul\0byte', 'E:\\ok\\*.cache'] },
      environment: {},
    })
    expect(allow).toEqual([ROOT, 'E:\\ok\\*.cache'])
    expect(omitted).toEqual([
      { path: 'relative\\dir', source: 'additionalDirectory', reason: 'form' },
      { path: 'D:\\a\\..\\b', source: 'additionalDirectory', reason: 'form' },
      { path: '*:\\x', source: 'alwaysAllow', reason: 'form' },
      { path: '\\\\ser*\\share\\x', source: 'settings', reason: 'form' },
      { path: 'D:\\nul\0byte', source: 'settings', reason: 'form' },
    ])
  })

  it('gives no rules without a usable project root', () => {
    expect(guardRulesForCall({ projectRoot: undefined, environment: ENV })).toEqual({ allow: [], omitted: [] })
    expect(guardRulesForCall({ projectRoot: 'project', additionalDirectories: ['D:\\x'], environment: ENV })).toEqual({
      allow: [],
      omitted: [{ path: 'project', source: 'projectRoot', reason: 'form' }],
    })
  })
})

describe('the limits of one call (G1)', () => {
  it('stops at 256 rules, keeping the higher sources and omitting the rest as over the limit', () => {
    const many = Array.from({ length: 300 }, (_, i) => `E:\\many\\folder${i}`)
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      userSettings: { allowWrite: many },
      environment: ENV,
    })
    expect(allow).toHaveLength(GUARD_MAX_RULES)
    expect(allow[0]).toBe(ROOT)
    expect(allow[GUARD_MAX_RULES - 1]).toBe(`E:\\many\\folder${GUARD_MAX_RULES - 2}`)
    const defaults = guardDefaults(ENV)
    expect(omitted.filter(entry => entry.source === 'default').length).toBeGreaterThan(0)
    expect(omitted.every(entry => entry.reason === 'limit')).toBe(true)
    expect(omitted.length).toBe(300 - (GUARD_MAX_RULES - 1) + new Set(defaults.map(d => d.path.toLowerCase())).size)
  })

  it('stays within 32 KiB, counted as UTF-8, and never drops the project root', () => {
    const long = (i: number) => `E:\\${'é'.repeat(200)}\\${i}`
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      userSettings: { allowWrite: Array.from({ length: 100 }, (_, i) => long(i)) },
      environment: {},
    })
    const total = allow.reduce((sum, rule) => sum + guardRuleBytes(rule), 0)
    expect(total).toBeLessThanOrEqual(GUARD_MAX_RULE_BYTES)
    expect(allow[0]).toBe(ROOT)
    expect(omitted.length).toBeGreaterThan(0)
    expect(omitted.every(entry => entry.source === 'settings' && entry.reason === 'limit')).toBe(true)
    expect(guardRuleBytes(long(1))).toBeGreaterThan(long(1).length)
  })

  it('cuts the list at the first rule over a limit: a shorter later rule is left out too', () => {
    const huge = `E:\\${'x'.repeat(GUARD_MAX_RULE_BYTES - 40)}`
    const tooBig = `F:\\${'y'.repeat(100)}`
    const { allow, omitted } = guardRulesForCall({
      projectRoot: ROOT,
      userSettings: { allowWrite: [huge, tooBig, 'G:\\short'] },
      environment: ENV,
    })
    expect(allow).toEqual([ROOT, huge])
    expect(omitted.map(entry => entry.path).slice(0, 2)).toEqual([tooBig, 'G:\\short'])
    expect(omitted.some(entry => entry.source === 'default')).toBe(true)
    expect(omitted.every(entry => entry.reason === 'limit')).toBe(true)
  })
})
