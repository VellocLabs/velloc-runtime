/**
 * The setting and the model's shell tools (F-44): `shellSandbox.enabled` is
 * read from the user settings file only and is on unless that file says
 * false, and with the sandbox in effect a shell the backend cannot confine
 * has no tool while the others carry the escalation arguments.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserHostManifest, HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../../settings/settingsStore'
import { normalizeSettings } from '../../settings/settingsNormalize'
import { readShellSandboxEnabled } from '../../shellSandbox/runtimeShellSandbox'
import {
  hostToolsUnderSandbox,
  sandboxDescription,
  sandboxedShellTool,
} from '../../toolkit/builtin/host/shellSandboxTools'
import { getToolsForHostManifest } from '../../toolkit/toolRegistry'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const tool = (name: string, strict = false): HostedToolDefinition => ({
  type: 'function',
  name,
  description: `${name} runs things.`,
  parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  ...(strict
    ? {
        parametersStrict: {
          type: 'object',
          properties: { command: { type: 'string' }, timeout: { type: ['number', 'null'] } },
          required: ['command', 'timeout'],
          additionalProperties: false,
        },
      }
    : {}),
})

const HOSTED = [tool('Bash'), tool('PowerShell', true), tool('Read')]
const BACKEND = WINDOWS_NATIVE_BACKEND

describe('the setting', () => {
  it('keeps a boolean and drops anything else', () => {
    expect(normalizeSettings({ shellSandbox: { enabled: true } } as never).shellSandbox).toEqual({ enabled: true })
    expect(normalizeSettings({ shellSandbox: { enabled: false, extra: 1 } } as never).shellSandbox).toEqual({
      enabled: false,
    })
    expect(normalizeSettings({ shellSandbox: { enabled: 'yes' } } as never).shellSandbox).toBeUndefined()
    expect(normalizeSettings({ shellSandbox: true } as never).shellSandbox).toBeUndefined()
    expect(normalizeSettings({} as never).shellSandbox).toBeUndefined()
  })

  describe('read from disk', () => {
    const HOME = '/home/test'
    const fsOf = (files: Record<string, string>): RuntimeFs =>
      ({
        readFile: vi.fn(async (path: string) => {
          const content = files[path]
          if (content === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
          return content
        }),
      }) as unknown as RuntimeFs

    beforeEach(() => wipeSettingsMemos())

    it('is off unless the user settings file says true', async () => {
      const user = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
      expect(await readShellSandboxEnabled(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"enabled":true}}' }))).toBe(true)
      expect(await readShellSandboxEnabled(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"enabled":false}}' }))).toBe(false)
      expect(await readShellSandboxEnabled(HOME, fsOf({ [user]: '{"version":1}' }))).toBe(false)
      expect(await readShellSandboxEnabled(HOME, fsOf({ [user]: '{"version":1,"shellSandbox":{"enabled":"yes"}}' }))).toBe(false)
      expect(await readShellSandboxEnabled(HOME, fsOf({}))).toBe(false)
    })

    it('reads no other file than the user settings file', async () => {
      const fs = fsOf({
        [`/work/project/.velloc/${NEXUS_SETTINGS_FILE_NAME}`]: '{"version":1,"shellSandbox":{"enabled":true}}',
      })
      expect(await readShellSandboxEnabled(HOME, fs)).toBe(false)
      const read = (fs.readFile as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(call => String(call[0]))
      expect(read.every(path => path.startsWith(`${HOME}/`))).toBe(true)
    })
  })
})

describe('hostToolsUnderSandbox', () => {
  it('returns the same array while the sandbox is not in effect or no view is given', () => {
    expect(hostToolsUnderSandbox(HOSTED, undefined)).toBe(HOSTED)
    expect(hostToolsUnderSandbox(HOSTED, { inEffect: false, backend: BACKEND })).toBe(HOSTED)
  })

  it('withdraws the shell the backend cannot confine and leaves other tools untouched', () => {
    const out = hostToolsUnderSandbox(HOSTED, { inEffect: true, backend: BACKEND })
    expect(out.map(definition => definition.name)).toEqual(['PowerShell', 'Read'])
    expect(out[1]).toBe(HOSTED[2])
  })

  it('withdraws nothing when the backend is missing or unavailable', () => {
    const names = (backend: ConfinementBackend | undefined) =>
      hostToolsUnderSandbox(HOSTED, { inEffect: true, backend }).map(definition => definition.name)
    expect(names(undefined)).toEqual(['Bash', 'PowerShell', 'Read'])
    expect(names({ ...BACKEND, available: false })).toEqual(['Bash', 'PowerShell', 'Read'])
  })

  it('decides from the description, not from a shell name', () => {
    const other: ConfinementBackend = { ...BACKEND, unsupportedShells: ['powershell'] }
    expect(hostToolsUnderSandbox(HOSTED, { inEffect: true, backend: other }).map(d => d.name)).toEqual(['Bash', 'Read'])
  })
})

describe('sandboxedShellTool', () => {
  const sandboxed = sandboxedShellTool(HOSTED[1]!, BACKEND)

  it('keeps the description and adds the sandbox paragraph after it', () => {
    expect(sandboxed.description.startsWith('PowerShell runs things.\n\nSandbox:\n')).toBe(true)
    expect(sandboxed.description).toContain('`unconfined` set to true')
    expect(sandboxed.description).toContain('(TMP, TEMP point there)')
    expect(sandboxed.description).toContain('read any file the user can read and use the network')
  })

  it('adds both arguments as optional ones', () => {
    expect(Object.keys(sandboxed.parameters.properties ?? {})).toEqual(['command', 'unconfined', 'unconfined_reason'])
    expect(sandboxed.parameters.required).toEqual(['command'])
    expect((sandboxed.parameters.properties?.unconfined as { type: unknown }).type).toBe('boolean')
  })

  it('lists both as required and nullable in the strict schema', () => {
    expect(sandboxed.parametersStrict?.required).toEqual(['command', 'timeout', 'unconfined', 'unconfined_reason'])
    expect((sandboxed.parametersStrict?.properties?.unconfined as { type: unknown }).type).toEqual(['boolean', 'null'])
    expect((sandboxed.parametersStrict?.properties?.unconfined_reason as { type: unknown }).type).toEqual([
      'string',
      'null',
    ])
    expect(sandboxed.parametersStrict?.additionalProperties).toBe(false)
  })

  it('adds no strict schema to a tool that has none, and leaves the definition it was given alone', () => {
    expect(sandboxedShellTool(HOSTED[0]!, BACKEND).parametersStrict).toBeUndefined()
    expect(HOSTED[1]!.parameters.properties).toEqual({ command: { type: 'string' } })
  })
})

describe('sandboxDescription', () => {
  it('names only what the backend leaves open', () => {
    const tight: ConfinementBackend = { ...BACKEND, confines: { writes: true, reads: true, network: true } }
    expect(sandboxDescription(tight)).not.toContain('does not stop')
    expect(sandboxDescription({ ...BACKEND, confines: { writes: true, reads: true, network: false } })).toContain(
      'it can still use the network.',
    )
  })

  it('words a limit the backend lists and says so for one it has no words for', () => {
    const noted: ConfinementBackend = { ...BACKEND, modelNotes: ['no-system-management-queries', 'new-limit'] }
    const text = sandboxDescription(noted)
    expect(text).toContain('WMI and CIM')
    expect(text).toContain('(new-limit)')
  })

  it('still describes the sandbox without a backend', () => {
    const text = sandboxDescription(undefined)
    expect(text).toContain('Sandbox:')
    expect(text).not.toContain('point there')
  })
})

describe('the session tool pool', () => {
  const manifest = { hostedTools: HOSTED, toolNames: [] } as unknown as BrowserHostManifest
  const names = (options?: Parameters<typeof getToolsForHostManifest>[1]) =>
    getToolsForHostManifest(manifest, options).map(entry => entry.name)

  it('is the same with the sandbox not in effect as without the option', () => {
    expect(names({ shellSandbox: undefined })).toEqual(names())
    expect(names()).toContain('Bash')
    expect(names()).toContain('PowerShell')
  })

  it('has no Bash tool with the sandbox in effect, nor the script tool that runs through it', () => {
    const on = names({ shellSandbox: { inEffect: true, backend: BACKEND } })
    expect(on).not.toContain('Bash')
    expect(on).not.toContain('SuperShell')
    expect(on).toEqual(names().filter(name => name !== 'Bash' && name !== 'SuperShell'))
  })

  it('keeps the script tool while its shell tool is offered', () => {
    const offered = { ...BACKEND, unsupportedShells: [] }
    expect(names({ shellSandbox: { inEffect: true, backend: offered } })).toEqual(names())
    expect(names({ shellSandbox: { inEffect: true, backend: { ...BACKEND, available: false } } })).toEqual(names())
  })

  it('gives the remaining shell tool the escalation arguments only with the sandbox in effect', () => {
    const schemaOf = (options?: Parameters<typeof getToolsForHostManifest>[1]) =>
      JSON.stringify(
        (getToolsForHostManifest(manifest, options).find(entry => entry.name === 'PowerShell') as
          | { argsSchema?: unknown }
          | undefined)?.argsSchema ?? null,
      )
    expect(schemaOf({ shellSandbox: { inEffect: true, backend: BACKEND } })).toContain('unconfined_reason')
    expect(schemaOf()).not.toContain('unconfined_reason')
  })
})
