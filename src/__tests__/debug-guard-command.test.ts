import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserRuntimeConfig } from '../config/BrowserRuntimeConfig'
import type { BrowserHostBridge } from '../browser/bridge/BrowserHostBridge'
import type { Message } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { processUserInput } from '../input/submitUserInput'
import { describeGuardSettings, parseDebugGuardSubcommand } from '../input/debugGuardCommand'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import { configureGuardEnvironment } from '../shellGuard/guardEnvironmentHolder'
import { GUARD_ECOSYSTEMS } from '../shellGuard/guardDefaults'
import { GUARD_MAX_RULES } from '../shellGuard/guardRuleForm'
import { installProcessFs, resetProcessFs, type RuntimeFs } from '../utils/fs/runtimeFs'
import { en } from '../browser/webview/i18n/messages/en'

/** `/debug guard` (F-45 G21, G22, G31): the write guard's user settings, from the runtime. */

const HOME = '/home/u'
const SETTINGS_PATH = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
const runtimeConfig = new BrowserRuntimeConfig()

function context(): ToolCallContext {
  const ctx = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState: createEmptyAppState(),
    setAppState: () => {},
    sessionId: 'sess',
    cwd: '/w',
    projectRoot: '/proj/root',
    commands: [],
  })
  ctx.messages = []
  return ctx
}

function run(input: string, settingsHomeDir: string | null = HOME) {
  return processUserInput(
    { input, context: context() },
    {
      hostBridge: {} as unknown as BrowserHostBridge,
      runtimeConfig,
      supportedSlashCommands: ['help'],
      settingsHomeDir: settingsHomeDir ?? undefined,
    },
  )
}

function reportOf(out: { messages: Message[] }): string {
  return (out.messages[1] as unknown as { message: string }).message
}

/** An in-memory settings file the process fs serves. */
function settingsFile(initial?: Record<string, unknown>) {
  const files = new Map<string, string>()
  if (initial) files.set(SETTINGS_PATH, JSON.stringify({ version: 1, ...initial }))
  const writeFile = vi.fn(async (path: string, data: string) => {
    files.set(path, data)
  })
  installProcessFs({
    async readFile(path: string) {
      const content = files.get(path)
      if (content === undefined) {
        const err = new Error(`ENOENT: ${path}`) as Error & { code?: string }
        err.code = 'ENOENT'
        throw err
      }
      return content
    },
    async mkdir() {},
    writeFile,
  } as unknown as RuntimeFs)
  return {
    writeFile,
    section: () => (JSON.parse(files.get(SETTINGS_PATH) ?? '{}') as { shellGuard?: unknown }).shellGuard,
  }
}

beforeEach(() => {
  wipeSettingsMemos()
  configureGuardEnvironment(() => ({
    USERPROFILE: 'C:\\Users\\ada',
    LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local',
    APPDATA: 'C:\\Users\\ada\\AppData\\Roaming',
    TEMP: 'C:\\Users\\ada\\AppData\\Local\\Temp',
  }))
})

afterEach(() => {
  resetProcessFs()
  configureGuardEnvironment(null)
})

describe('parseDebugGuardSubcommand', () => {
  it('parses its subcommands and leaves anything else to the debug skill', () => {
    expect(parseDebugGuardSubcommand('')).toEqual({ kind: 'status' })
    expect(parseDebugGuardSubcommand(' on ')).toEqual({ kind: 'set', enabled: true })
    expect(parseDebugGuardSubcommand('off')).toEqual({ kind: 'set', enabled: false })
    expect(parseDebugGuardSubcommand('allow "D:\\my builds"')).toEqual({ kind: 'allow', folder: 'D:\\my builds' })
    expect(parseDebugGuardSubcommand('disallow \\\\server\\share\\out')).toEqual({
      kind: 'disallow',
      folder: '\\\\server\\share\\out',
    })
    expect(parseDebugGuardSubcommand('defaults node off')).toEqual({ kind: 'defaults', group: 'node', on: false })
    expect(parseDebugGuardSubcommand('defaults node')).toBeUndefined()
    expect(parseDebugGuardSubcommand('allow ""')).toBeUndefined()
    expect(parseDebugGuardSubcommand('blocks my build')).toBeUndefined()
  })
})

describe('describeGuardSettings', () => {
  it('lists the switch, the allowed folders and every group with its state and folders', () => {
    const parts = describeGuardSettings({
      enabled: false,
      allowWrite: ['D:\\builds'],
      defaults: [
        { ecosystem: 'node', on: false, folders: ['C:\\npm-cache'] },
        { ecosystem: 'go', on: true, folders: [] },
      ],
    })
    const keys = parts.flatMap(part => ('key' in part && part.key ? [part.key] : []))
    expect(keys).toEqual([
      'slash.out.debug.guard.title',
      'slash.out.debug.guard.switchOff',
      'slash.out.debug.guard.allowedHeading',
      'slash.out.debug.guard.defaultsHeading',
      'slash.out.debug.guard.groupOff',
      'slash.out.debug.guard.groupOn',
      'slash.out.debug.guard.groupNoFolders',
      'slash.out.debug.guard.hint',
    ])
    const texts = parts.flatMap(part => ('text' in part && typeof part.text === 'string' ? [part.text] : []))
    expect(texts.join('')).toContain('`D:\\builds`')
    expect(texts.join('')).toContain('`node`')
    expect(texts.join('')).toContain('`C:\\npm-cache`')
  })
})

describe('/debug guard', () => {
  it('reports the defaults with no settings file', async () => {
    settingsFile()
    const out = await run('/debug guard')
    expect(out.shouldQuery).toBe(false)
    const report = reportOf(out)
    expect(report).toContain(en['slash.out.debug.guard.switchOn'])
    expect(report).toContain(en['slash.out.debug.guard.allowedHeading'])
    for (const ecosystem of GUARD_ECOSYSTEMS) expect(report).toContain(`\`${ecosystem}\``)
    expect(report).toContain('`C:\\Users\\ada\\AppData\\Local\\npm-cache`')
  })

  it('reports the stored switch, folders and a switched-off group', async () => {
    settingsFile({ shellGuard: { enabled: false, allowWrite: ['D:\\builds'], defaults: { node: false } } })
    const report = reportOf(await run('/debug guard'))
    expect(report).toContain(en['slash.out.debug.guard.switchOff'])
    expect(report).toContain('`D:\\builds`')
    expect(report).toMatch(/`node`: off/)
    expect(report).toMatch(/`python`: on/)
  })

  it('switches the guard off and on in the user settings file', async () => {
    const file = settingsFile({ profile: { callName: 'Ada' } })
    expect(reportOf(await run('/debug guard off'))).toBe(en['slash.out.debug.guard.switchedOff'])
    expect(file.section()).toEqual({ enabled: false })
    expect(reportOf(await run('/debug guard on'))).toBe(en['slash.out.debug.guard.switchedOn'])
    expect(file.section()).toBeUndefined()
  })

  it('allows and disallows a folder, matching it the way a call does', async () => {
    const file = settingsFile({ shellGuard: { allowWrite: ['E:\\keep'] } })
    expect(reportOf(await run('/debug guard allow D:\\builds'))).toContain('D:\\builds')
    expect(file.section()).toEqual({ allowWrite: ['E:\\keep', 'D:\\builds'] })
    expect(reportOf(await run('/debug guard allow d:/Builds/'))).toBe(
      en['slash.out.debug.guard.alreadyAllowed'].replace('{folder}', 'd:/Builds/'),
    )
    expect(reportOf(await run('/debug guard disallow d:/BUILDS'))).toBe(
      en['slash.out.debug.guard.disallowed'].replace('{folder}', 'd:/BUILDS'),
    )
    expect(file.section()).toEqual({ allowWrite: ['E:\\keep'] })
    expect(reportOf(await run('/debug guard disallow D:\\other'))).toBe(
      en['slash.out.debug.guard.notListed'].replace('{folder}', 'D:\\other'),
    )
    expect(file.section()).toEqual({ allowWrite: ['E:\\keep'] })
  })

  it('refuses an allow past the folder limit and writes nothing', async () => {
    const full = Array.from({ length: GUARD_MAX_RULES }, (_, i) => `D:\\f${i}`)
    const file = settingsFile({ shellGuard: { allowWrite: full } })
    expect(reportOf(await run('/debug guard allow E:\\one-more'))).toBe(
      en['slash.out.debug.guard.tooMany'].replace('{max}', String(GUARD_MAX_RULES)),
    )
    expect(file.writeFile).not.toHaveBeenCalled()
  })

  it('keeps a folder another writer added between two allows', async () => {
    const file = settingsFile()
    await Promise.all([run('/debug guard allow D:\\a'), run('/debug guard allow D:\\b')])
    const section = file.section() as { allowWrite: string[] }
    expect([...section.allowWrite].sort()).toEqual(['D:\\a', 'D:\\b'])
  })

  it('allows a UNC folder', async () => {
    const file = settingsFile()
    await run('/debug guard allow \\\\server\\share\\out')
    expect(file.section()).toEqual({ allowWrite: ['\\\\server\\share\\out'] })
  })

  it('refuses a folder that is not a full path and writes nothing', async () => {
    const file = settingsFile()
    for (const folder of ['builds', '.', 'C:\\work\\..\\Windows']) {
      expect(reportOf(await run(`/debug guard allow ${folder}`))).toBe(
        en['slash.out.debug.guard.notAbsolute'].replace('{folder}', folder),
      )
    }
    expect(reportOf(await run('/debug guard disallow builds'))).toContain('is not a full folder path')
    expect(file.writeFile).not.toHaveBeenCalled()
  })

  it('switches a default group off and on, and refuses an unknown group', async () => {
    const file = settingsFile()
    expect(reportOf(await run('/debug guard defaults node off'))).toBe(
      en['slash.out.debug.guard.groupSwitchedOff'].replace('{group}', 'node'),
    )
    expect(file.section()).toEqual({ defaults: { node: false } })
    expect(reportOf(await run('/debug guard defaults node on'))).toBe(
      en['slash.out.debug.guard.groupSwitchedOn'].replace('{group}', 'node'),
    )
    expect(file.section()).toBeUndefined()
    expect(reportOf(await run('/debug guard defaults cobol off'))).toContain('Unknown group cobol')
    expect(file.writeFile).toHaveBeenCalledTimes(2)
  })

  it('says so when the runtime has no settings folder', async () => {
    settingsFile()
    expect(reportOf(await run('/debug guard off', null))).toBe(en['slash.out.debug.guard.unavailable'])
  })

  it('reports a failed write', async () => {
    installProcessFs({
      async readFile() {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      async mkdir() {},
      async writeFile() {
        throw new Error('disk full')
      },
    } as unknown as RuntimeFs)
    expect(reportOf(await run('/debug guard off'))).toContain('/debug guard failed')
  })

  it('shows the switch in /debug status', async () => {
    settingsFile({ shellGuard: { enabled: false } })
    expect(reportOf(await run('/debug status'))).toContain('**shell write guard:** off')
  })
})
