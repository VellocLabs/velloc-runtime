import { describe, expect, it } from 'vitest'
import {
  CODEX_EXTENSION_KEY,
  adaptMatcher,
  fromCodexHooks,
  fromCodexManifest,
  fromCodexMcp,
  isPortableManifest,
} from '../pluginHost/codexPluginFormat'

const SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'

describe('isPortableManifest (F-14 R1)', () => {
  it('accepts a root plugin.json that names the portable schema or carries extensions', () => {
    expect(isPortableManifest({ $schema: SCHEMA, name: 'a' })).toBe(true)
    expect(isPortableManifest({ name: 'a', extensions: {} })).toBe(true)
  })

  it('rejects any other root plugin.json', () => {
    expect(isPortableManifest({ name: 'a', version: '1.0.0' })).toBe(false)
    expect(isPortableManifest({ $schema: 'https://example.test/other.json' })).toBe(false)
    expect(isPortableManifest(undefined)).toBe(false)
    expect(isPortableManifest(['x'])).toBe(false)
  })
})

describe('fromCodexManifest (F-14 R2)', () => {
  it('keeps the shared metadata and drops the schema, interface and onboarding skill', () => {
    const { value, notices } = fromCodexManifest({
      $schema: SCHEMA,
      name: 'docs-helper',
      version: '1.2.0',
      description: 'Docs',
      author: { name: 'A' },
      license: 'MIT',
      keywords: ['docs'],
      extensions: { [CODEX_EXTENSION_KEY]: { interface: { displayName: 'Docs' }, onboardingSkill: './skills/setup/SKILL.md' } },
    }, 'portable')
    expect(value).toEqual({
      name: 'docs-helper',
      version: '1.2.0',
      description: 'Docs',
      author: { name: 'A' },
      license: 'MIT',
      keywords: ['docs'],
    })
    expect(notices).toEqual([])
  })

  it('reads the Codex fields from the extension block, and an overlay from its top level', () => {
    const portable = fromCodexManifest({ name: 'p', hooks: './ignored.json', extensions: { [CODEX_EXTENSION_KEY]: { hooks: './hooks/extra.json' } } }, 'portable')
    expect((portable.value as { hooks?: unknown }).hooks).toBe('./hooks/extra.json')
    const overlay = fromCodexManifest({ name: 'o', skills: './skills/', hooks: ['./h1.json', './h2.json'] }, 'codex-overlay')
    expect(overlay.value).toEqual({ name: 'o', skills: './skills/', hooks: ['./h1.json', './h2.json'] })
  })

  it('ignores top-level Codex fields of a portable manifest without an extension block', () => {
    const { value } = fromCodexManifest({ $schema: SCHEMA, name: 'p', hooks: './h.json' }, 'portable')
    expect(value).toEqual({ name: 'p' })
  })

  it('merges an array of inline hooks tables into one', () => {
    const { value } = fromCodexManifest({
      name: 'p',
      extensions: {
        [CODEX_EXTENSION_KEY]: {
          hooks: [
            { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'a' }] }] } },
            { SessionStart: [{ hooks: [{ type: 'command', command: 'b' }] }], Stop: [{ hooks: [{ type: 'command', command: 'c' }] }] },
          ],
        },
      },
    }, 'portable')
    expect((value as { hooks: unknown }).hooks).toEqual({
      SessionStart: [
        { hooks: [{ type: 'command', command: 'a', timeout: 600 }] },
        { hooks: [{ type: 'command', command: 'b', timeout: 600 }] },
      ],
      Stop: [{ hooks: [{ type: 'command', command: 'c', timeout: 600 }] }],
    })
  })

  it('reports apps as not supported and still keeps the rest', () => {
    const { value, notices } = fromCodexManifest({ name: 'p', apps: './.app.json', skills: './skills/' }, 'codex-overlay')
    expect(value).toEqual({ name: 'p', skills: './skills/' })
    expect(notices).toEqual([{ component: 'apps', detail: 'app connectors' }])
  })

  it('leaves a Velloc manifest untouched', () => {
    const raw = { name: 'v', apps: 'x', extensions: { [CODEX_EXTENSION_KEY]: { hooks: './h.json' } } }
    expect(fromCodexManifest(raw, 'velloc')).toEqual({ value: raw, notices: [] })
  })
})

describe('fromCodexMcp (F-14 R3)', () => {
  it('reads streamable-http as http and drops the extension block', () => {
    const { value, notices } = fromCodexMcp({
      mcpServers: {
        docs: { type: 'streamable-http', url: 'https://docs.test/mcp', extensions: { [CODEX_EXTENSION_KEY]: { auth: { type: 'oauth' } } } },
        local: { command: 'node', args: ['server.js'] },
      },
    })
    expect(value).toEqual({
      mcpServers: {
        docs: { type: 'http', url: 'https://docs.test/mcp' },
        local: { command: 'node', args: ['server.js'] },
      },
    })
    expect(notices).toEqual([])
  })

  it('keeps an api_key server and reports its authentication as not supported', () => {
    const { value, notices } = fromCodexMcp({
      search: { type: 'streamable-http', url: 'https://s.test', extensions: { [CODEX_EXTENSION_KEY]: { auth: { type: 'api_key', headerScheme: 'bearer' } } } },
    })
    expect(value).toEqual({ search: { type: 'http', url: 'https://s.test' } })
    expect(notices).toEqual([{ component: 'mcp', detail: 'api_key authentication on server "search"' }])
  })
})

describe('fromCodexHooks (F-14 R4)', () => {
  it('runs commandWindows in place of command, in PowerShell', () => {
    const { value } = fromCodexHooks({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'python3 x.py', commandWindows: 'py x.py', statusMessage: 'Starting' }] }],
      },
    })
    expect(value).toEqual({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'py x.py', shell: 'powershell', statusMessage: 'Starting', timeout: 600 }] }] },
    })
  })

  it('runs command on a host that is not Windows', () => {
    const { value } = fromCodexHooks(
      { Stop: [{ hooks: [{ type: 'command', command: 'python3 x.py', commandWindows: 'py x.py' }] }] },
      false,
    )
    expect(value).toEqual({ Stop: [{ hooks: [{ type: 'command', command: 'python3 x.py', timeout: 600 }] }] })
  })

  it('skips prompt and agent handlers silently and mcp_tool handlers with a notice', () => {
    const { value, notices } = fromCodexHooks({
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [
          { type: 'prompt', prompt: 'p' },
          { type: 'agent', prompt: 'a' },
          { type: 'mcp_tool', server: 's', tool: 't' },
          { type: 'mcp_tool', server: 's', tool: 'u' },
          { type: 'command', command: 'check' },
        ],
      }],
    })
    expect(value).toEqual({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check', timeout: 600 }] }] })
    expect(notices).toEqual([{ component: 'hooks', detail: 'mcp_tool handlers' }])
  })

  it('skips the events Velloc does not fire and reports each', () => {
    const { value, notices } = fromCodexHooks({
      hooks: {
        PreModelRequest: [{ hooks: [{ type: 'command', command: 'a' }] }],
        Interrupt: [{ hooks: [{ type: 'command', command: 'b' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'c' }] }],
      },
      description: 'kept',
    })
    expect(value).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'c', timeout: 600 }] }] }, description: 'kept' })
    expect(notices).toEqual([
      { component: 'hooks', detail: 'event PreModelRequest' },
      { component: 'hooks', detail: 'event Interrupt' },
    ])
  })

  it("gives a command hook Codex's default timeout: 600 s, SessionEnd 1 s, an explicit one kept", () => {
    const { value } = fromCodexHooks({
      SessionStart: [{ hooks: [{ type: 'command', command: 'a' }, { type: 'command', command: 'b', timeout: 5 }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'c' }] }],
    })
    expect(value).toEqual({
      SessionStart: [{ hooks: [{ type: 'command', command: 'a', timeout: 600 }, { type: 'command', command: 'b', timeout: 5 }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'c', timeout: 1 }] }],
    })
  })

  it('rewrites Codex tool names in a matcher to the Velloc tools they stand for', () => {
    const { value } = fromCodexHooks({
      PostToolUse: [{ matcher: '^apply_patch$', hooks: [{ type: 'command', command: 'fmt', timeout: 1 }] }],
    })
    expect(value).toEqual({
      PostToolUse: [{ matcher: '^(?:Edit|Write|SuperEdit)$', hooks: [{ type: 'command', command: 'fmt', timeout: 1 }] }],
    })
  })
})

describe('adaptMatcher (F-14 R4)', () => {
  it('expands names in a | list and keeps the rest', () => {
    expect(adaptMatcher('Bash|apply_patch')).toBe('Bash|Edit|Write|SuperEdit')
    expect(adaptMatcher('spawn_agent')).toBe('Agent')
    expect(adaptMatcher('Bash')).toBe('Bash')
    expect(adaptMatcher('Edit|Write')).toBe('Edit|Write')
  })

  it('groups the names in a regex', () => {
    expect(adaptMatcher('^(Bash|apply_patch)$')).toBe('^(Bash|(?:Edit|Write|SuperEdit))$')
    expect(adaptMatcher('mcp__fs__.*')).toBe('mcp__fs__.*')
  })
})
