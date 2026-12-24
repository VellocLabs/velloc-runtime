import { describe, expect, it } from 'vitest'
import { assemblePluginAt, describeInstalledPlugin } from '../pluginHost/loadPlugins'
import { CODEX_EXTENSION_KEY } from '../pluginHost/codexPluginFormat'
import { PLUGIN_MANIFEST_DIR_NAME } from '../pluginHost/pluginDirs'
import { memoryFs } from './engine-replay/harness/fs'

const ROOT = '/proj/.velloc/plugins/docs'
const SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const SOURCE = 'project:/proj'

const json = (value: unknown) => JSON.stringify(value)

function load(files: Record<string, string>, root = ROOT) {
  return assemblePluginAt(root, SOURCE, true, 'docs-folder', memoryFs(undefined, files))
}

describe('Codex-format plugin folders (F-14)', () => {
  it('loads a portable plugin: metadata, extension hooks, both MCP files, and notices for what it leaves out', async () => {
    const { plugin, errors } = await load({
      [`${ROOT}/plugin.json`]: json({
        $schema: SCHEMA,
        name: 'docs-helper',
        version: '1.0.0',
        description: 'Docs tools',
        extensions: {
          [CODEX_EXTENSION_KEY]: {
            apps: './.app.json',
            hooks: {
              hooks: {
                SessionStart: [{ hooks: [{ type: 'command', command: 'python3 s.py', commandWindows: 'py s.py' }] }],
                PreModelRequest: [{ hooks: [{ type: 'command', command: 'x' }] }],
              },
            },
          },
        },
      }),
      [`${ROOT}/mcp.json`]: json({ mcpServers: { docs: { type: 'streamable-http', url: 'https://docs.test/mcp' } } }),
      [`${ROOT}/.mcp.json`]: json({ mcpServers: { extra: { type: 'http', url: 'https://extra.test' } } }),
      [`${ROOT}/skills/lookup/SKILL.md`]: '---\nname: lookup\ndescription: Look up docs\n---\nLook it up.\n',
    })

    expect(plugin.name).toBe('docs-helper')
    expect(plugin.manifest.version).toBe('1.0.0')
    expect(plugin.skillsPath).toBe(`${ROOT}/skills`)
    expect(plugin.hooksConfig?.SessionStart?.[0]?.hooks).toEqual([{ type: 'command', command: 'python3 s.py', timeout: 600 }])
    expect(Object.keys(plugin.hooksConfig ?? {})).toEqual(['SessionStart'])
    expect(plugin.mcpServers?.docs).toMatchObject({ type: 'http', url: 'https://docs.test/mcp' })
    expect(plugin.mcpServers?.extra).toMatchObject({ type: 'http', url: 'https://extra.test' })
    expect(errors).toEqual([
      { type: 'component-unsupported', source: SOURCE, plugin: 'docs-helper', component: 'hooks', detail: 'event PreModelRequest' },
      { type: 'component-unsupported', source: SOURCE, plugin: 'docs-helper', component: 'apps', detail: 'app connectors' },
    ])
  })

  it('runs the Windows command of a hook in a folder on a Windows host', async () => {
    for (const root of ['C:\\proj\\docs', '\\\\server\\share\\docs']) {
      const { plugin } = await load({
        [`${root}\\plugin.json`]: json({
          $schema: SCHEMA,
          name: 'docs-helper',
          version: '1.0.0',
          description: 'Docs tools',
          extensions: {
            [CODEX_EXTENSION_KEY]: {
              hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'python3 s.py', commandWindows: 'py s.py' }] }] },
            },
          },
        }),
      }, root)
      expect(plugin.hooksConfig?.SessionStart?.[0]?.hooks).toEqual([{ type: 'command', command: 'py s.py', shell: 'powershell', timeout: 600 }])
    }
  })

  it('loads an overlay plugin from .codex-plugin/plugin.json and adapts its hooks file', async () => {
    const { plugin, errors } = await load({
      [`${ROOT}/.codex-plugin/plugin.json`]: json({ name: 'overlay', skills: './skills', mcpServers: './.mcp.json' }),
      [`${ROOT}/skills/a/SKILL.md`]: '---\nname: a\ndescription: A\n---\nA.\n',
      [`${ROOT}/.mcp.json`]: json({ mcpServers: { srv: { type: 'streamable-http', url: 'https://srv.test' } } }),
      [`${ROOT}/hooks/hooks.json`]: json({
        hooks: {
          PreToolUse: [{
            matcher: 'Bash',
            hooks: [
              { type: 'mcp_tool', server: 'srv', tool: 'check' },
              { type: 'prompt', prompt: 'judge it' },
              { type: 'command', command: 'check.sh' },
            ],
          }],
        },
      }),
    })

    expect(plugin.name).toBe('overlay')
    expect(plugin.skillsPaths).toEqual([`${ROOT}/skills`])
    expect(plugin.mcpServers?.srv).toMatchObject({ type: 'http', url: 'https://srv.test' })
    expect(plugin.hooksConfig?.PreToolUse).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check.sh', timeout: 600 }] }])
    expect(errors).toEqual([
      { type: 'component-unsupported', source: SOURCE, plugin: 'overlay', component: 'hooks', detail: 'mcp_tool handlers' },
    ])
  })

  it('reads a standard MCP file the overlay manifest names again only once', async () => {
    const { plugin, errors } = await load({
      [`${ROOT}/.codex-plugin/plugin.json`]: json({ name: 'overlay', mcpServers: './.mcp.json' }),
      [`${ROOT}/.mcp.json`]: json({
        mcpServers: {
          keyed: {
            type: 'http',
            url: 'https://keyed.test',
            extensions: { [CODEX_EXTENSION_KEY]: { auth: { type: 'api_key' } } },
          },
        },
      }),
    })

    expect(plugin.mcpServers?.keyed).toMatchObject({ type: 'http', url: 'https://keyed.test' })
    expect(errors).toEqual([
      { type: 'component-unsupported', source: SOURCE, plugin: 'overlay', component: 'mcp', detail: 'api_key authentication on server "keyed"' },
    ])
  })

  it('lets a standard MCP file win over the files the manifest names before it, not after it', async () => {
    const mcp = (url: string) => json({ mcpServers: { x: { type: 'http', url } } })
    const urlOf = async (mcpServers: string[]) => {
      const { plugin, errors } = await load({
        [`${ROOT}/${PLUGIN_MANIFEST_DIR_NAME}/plugin.json`]: json({ name: 'own', mcpServers }),
        [`${ROOT}/a.json`]: mcp('https://a.test'),
        [`${ROOT}/.mcp.json`]: mcp('https://standard.test'),
      })
      expect(errors).toEqual([])
      return (plugin.mcpServers?.x as { url?: string } | undefined)?.url
    }
    expect(await urlOf(['./a.json', './.mcp.json'])).toBe('https://standard.test')
    expect(await urlOf(['./.mcp.json', './a.json'])).toBe('https://a.test')
  })

  it('reports a missing MCP file the manifest names as an MCP one', async () => {
    const { errors } = await load({
      [`${ROOT}/${PLUGIN_MANIFEST_DIR_NAME}/plugin.json`]: json({ name: 'own', mcpServers: './missing.json' }),
    })
    expect(errors).toEqual([
      { type: 'path-not-found', source: SOURCE, plugin: 'own', path: `${ROOT}/missing.json`, component: 'mcpServers' },
    ])
  })

  it("prefers Velloc's own manifest and reads the folder exactly as before", async () => {
    const { plugin, errors } = await load({
      [`${ROOT}/${PLUGIN_MANIFEST_DIR_NAME}/plugin.json`]: json({ name: 'own' }),
      [`${ROOT}/plugin.json`]: json({ $schema: SCHEMA, name: 'portable', extensions: { [CODEX_EXTENSION_KEY]: { apps: './.app.json' } } }),
      [`${ROOT}/.codex-plugin/plugin.json`]: json({ name: 'overlay' }),
      [`${ROOT}/mcp.json`]: json({ mcpServers: { portableOnly: { type: 'http', url: 'https://p.test' } } }),
      [`${ROOT}/hooks/hooks.json`]: json({
        hooks: { Stop: [{ hooks: [{ type: 'prompt', prompt: 'done?' }, { type: 'command', command: 'a', commandWindows: 'b' }] }] },
      }),
    })

    expect(plugin.name).toBe('own')
    expect(errors).toEqual([])
    expect(plugin.mcpServers).toBeUndefined()
    expect(plugin.hooksConfig?.Stop?.[0]?.hooks).toEqual([
      { type: 'prompt', prompt: 'done?' },
      { type: 'command', command: 'a' },
    ])
  })

  it("lets a Codex manifest's hooks replace hooks/hooks.json rather than add to it", async () => {
    const hooksFile = json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'once' }] }] } })
    const named = await load({
      [`${ROOT}/plugin.json`]: json({ $schema: SCHEMA, name: 'p', extensions: { [CODEX_EXTENSION_KEY]: { hooks: './hooks/hooks.json' } } }),
      [`${ROOT}/hooks/hooks.json`]: hooksFile,
    })
    expect(named.plugin.hooksConfig?.Stop).toEqual([{ hooks: [{ type: 'command', command: 'once', timeout: 600 }] }])
    const other = await load({
      [`${ROOT}/plugin.json`]: json({ $schema: SCHEMA, name: 'p', extensions: { [CODEX_EXTENSION_KEY]: { hooks: './extra.json' } } }),
      [`${ROOT}/hooks/hooks.json`]: hooksFile,
      [`${ROOT}/extra.json`]: json({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'extra' }] }] } }),
    })
    expect(Object.keys(other.plugin.hooksConfig ?? {})).toEqual(['SessionStart'])
  })

  it('does not take a root plugin.json that is not a portable manifest', async () => {
    const { plugin, errors } = await load({
      [`${ROOT}/plugin.json`]: json({ name: 'something-else', version: '9.9.9' }),
      [`${ROOT}/skills/a/SKILL.md`]: '---\nname: a\ndescription: A\n---\nA.\n',
    })
    expect(plugin.name).toBe('docs-folder')
    expect(plugin.manifest.version).toBeUndefined()
    expect(errors).toEqual([])
  })

  it("lists a portable plugin with its manifest's description", async () => {
    const fs = memoryFs(undefined, {
      [`${ROOT}/plugin.json`]: json({ $schema: SCHEMA, name: 'docs-helper', description: 'Docs tools' }),
    })
    expect(await describeInstalledPlugin(fs, ROOT)).toEqual({ description: 'Docs tools', hasModules: false })
  })
})
