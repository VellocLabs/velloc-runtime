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
import { parseDebugHintSubcommand } from '../input/debugHintCommand'
import { COMPOSER_HINT_FLAG, readComposerHintEnabled, writeComposerHintEnabled } from '../composerHint/hintSwitch'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import { installProcessFs, resetProcessFs, type RuntimeFs } from '../utils/fs/runtimeFs'
import { en } from '../browser/webview/i18n/messages/en'

/** `/debug hint` (F-46): the composer hint switch in the user settings, on unless set to false. */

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
  const fs = {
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
    writeFile: vi.fn(async (path: string, data: string) => {
      files.set(path, data)
    }),
  } as unknown as RuntimeFs
  installProcessFs(fs)
  return {
    fs,
    stored: () => JSON.parse(files.get(SETTINGS_PATH) ?? '{}') as { features?: Record<string, unknown>; profile?: unknown },
  }
}

beforeEach(() => {
  wipeSettingsMemos()
})

afterEach(() => {
  resetProcessFs()
})

describe('the composer hint switch', () => {
  it('is on with no settings file, with no flag, and with any value but false', async () => {
    expect(await readComposerHintEnabled(HOME, settingsFile().fs)).toBe(true)
    expect(await readComposerHintEnabled(HOME, settingsFile({ features: {} }).fs)).toBe(true)
    expect(await readComposerHintEnabled(HOME, settingsFile({ features: { [COMPOSER_HINT_FLAG]: 'yes' } }).fs)).toBe(true)
    expect(await readComposerHintEnabled(HOME, settingsFile({ features: { [COMPOSER_HINT_FLAG]: false } }).fs)).toBe(false)
  })

  it('is off only when the flag is false, and is read from the file each time', async () => {
    const file = settingsFile({ features: { [COMPOSER_HINT_FLAG]: true } })
    expect(await readComposerHintEnabled(HOME, file.fs)).toBe(true)
    await writeComposerHintEnabled(HOME, file.fs, false)
    expect(await readComposerHintEnabled(HOME, file.fs)).toBe(false)
  })

  it('writes the flag and keeps every other feature and section', async () => {
    const file = settingsFile({ profile: { callName: 'Ada' }, features: { 'other.flag': true } })
    await writeComposerHintEnabled(HOME, file.fs, true)
    expect(file.stored().features).toEqual({ 'other.flag': true, [COMPOSER_HINT_FLAG]: true })
    expect(file.stored().profile).toEqual({ callName: 'Ada' })
  })
})

describe('parseDebugHintSubcommand', () => {
  it('parses its subcommands and leaves anything else to the debug skill', () => {
    expect(parseDebugHintSubcommand('')).toEqual({ kind: 'status' })
    expect(parseDebugHintSubcommand(' on ')).toEqual({ kind: 'set', enabled: true })
    expect(parseDebugHintSubcommand('off')).toEqual({ kind: 'set', enabled: false })
    expect(parseDebugHintSubcommand('never shows up')).toBeUndefined()
  })
})

describe('/debug hint', () => {
  it('reports on with no settings file', async () => {
    settingsFile()
    const out = await run('/debug hint')
    expect(out.shouldQuery).toBe(false)
    expect(reportOf(out)).toBe(en['slash.out.debug.hint.on'])
  })

  it('switches the hint on and off in the user settings file', async () => {
    const file = settingsFile({ profile: { callName: 'Ada' } })
    expect(reportOf(await run('/debug hint on'))).toBe(en['slash.out.debug.hint.switchedOn'])
    expect(file.stored().features?.[COMPOSER_HINT_FLAG]).toBe(true)
    expect(file.stored().profile).toEqual({ callName: 'Ada' })
    expect(reportOf(await run('/debug hint'))).toBe(en['slash.out.debug.hint.on'])
    expect(reportOf(await run('/debug hint off'))).toBe(en['slash.out.debug.hint.switchedOff'])
    expect(file.stored().features?.[COMPOSER_HINT_FLAG]).toBe(false)
    expect(reportOf(await run('/debug hint'))).toBe(en['slash.out.debug.hint.off'])
  })

  it('says so when the runtime has no settings folder', async () => {
    settingsFile()
    expect(reportOf(await run('/debug hint on', null))).toBe(en['slash.out.debug.hint.unavailable'])
  })

  it('reports a failed write', async () => {
    const file = settingsFile()
    ;(file.fs.writeFile as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('disk full'))
    expect(reportOf(await run('/debug hint on'))).toContain('/debug hint failed')
    expect(file.stored().features).toBeUndefined()
  })
})
