/**
 * A chat session's file tools reach only its memory folder (read + write),
 * loaded skill roots and the uploads dir (read-only); every other path is
 * refused in every permission mode, and skill bodies run no shell.
 */
import { describe, expect, it } from 'vitest'
import type { WorkingState } from '../runtime/RuntimeTypes'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { decideToolPermission } from '../toolkit/run/toolPermissionGate'
import { getMemoryDir } from '../memory/memoryPaths'
import { confinedFileAccessDenial, uploadsDirOf } from '../permissions/chatLocalAccess'
import { expandSkillBodyShell } from '../skillLibrary/inlineShellExpansion'
import { resolveWebFetchDeps } from '../toolkit/builtin/webFetch/fetchHelpers'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const SANDBOX = '/home/u/.velloc/sandbox/chat'
const HOME = '/home/u'
const SKILL_DIR = '/home/u/.velloc/skills/notes-helper'
const PLUGIN_COMMANDS_DIR = '/home/u/.velloc/plugins/alpha/commands'
const runtimeConfig = { getEnv: () => undefined } as unknown as RuntimeConfig
const memoryDir = getMemoryDir(SANDBOX, runtimeConfig, { projectRoot: SANDBOX, homeDir: HOME })

function makeTool(name: string): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => `${name} test tool`,
    call: async () => ({ data: { ok: true } }),
    readsOnly: () => ['Read', 'Glob', 'Grep'].includes(name),
  }) as unknown as ToolContract
}

function contextFor(templateType: string, mode: WorkingState['permissionRules']['mode'], tool: ToolContract) {
  const appState: WorkingState = {
    ...createEmptyAppState(),
    permissionRules: { mode, extraWorkspaceRoots: new Map() },
  }
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: SANDBOX,
    projectRoot: SANDBOX,
    sessionId: 'sess-chat-confined',
    commands: [
      { name: 'notes-helper', baseDir: SKILL_DIR } as never,
      { name: 'alpha:deploy', baseDir: PLUGIN_COMMANDS_DIR, fromCommandFolder: true } as never,
    ],
  })
  context.readAppState = () => appState
  context.options.templateType = templateType
  context.options.homeDir = HOME
  context.options.runtimeConfig = runtimeConfig
  return context
}

async function decide(
  name: string,
  input: Record<string, unknown>,
  templateType = 'chat',
  mode: WorkingState['permissionRules']['mode'] = 'bypassPermissions',
) {
  const tool = makeTool(name)
  return decideToolPermission(tool, input, contextFor(templateType, mode, tool))
}

describe('chat session local-file confinement', () => {
  it('refuses reads and writes of the user files, even under bypassPermissions', async () => {
    for (const [name, input] of [
      ['Read', { file_path: '/home/u/projects/app/src/main.ts' }],
      ['Glob', { pattern: '**/*.ts', path: '/home/u/projects/app' }],
      ['Grep', { pattern: 'secret', path: 'C:/Users/u/Documents' }],
      ['Write', { file_path: '/home/u/projects/app/notes.md', content: 'x' }],
      ['Edit', { file_path: '/home/u/.bashrc', old_string: 'a', new_string: 'b' }],
      ['NotebookEdit', { notebook_path: '/home/u/n.ipynb', new_source: 'x' }],
    ] as const) {
      const verdict = await decide(name, input)
      expect(verdict.decision, `${name} ${JSON.stringify(input)}`).toBe('deny')
      expect(verdict.decision === 'deny' && verdict.message).toContain('Code session')
    }
  })

  it('refuses a Glob or Grep without a path, which would search the sandbox cwd', async () => {
    expect((await decide('Glob', { pattern: '**/*' })).decision).toBe('deny')
    expect((await decide('Grep', { pattern: 'x' })).decision).toBe('deny')
  })

  it('refuses a traversal out of the memory folder', async () => {
    const verdict = await decide('Write', { file_path: `${memoryDir}/../../escape.md`, content: 'x' })
    expect(verdict.decision).toBe('deny')
  })

  it('lets memory be read and written', async () => {
    expect((await decide('Write', { file_path: `${memoryDir}/user-prefers-tabs.md`, content: 'x' })).decision).toBe('allow')
    expect((await decide('Edit', { file_path: `${memoryDir}/MEMORY.md`, old_string: 'a', new_string: 'b' })).decision).toBe('allow')
    expect((await decide('Read', { file_path: `${memoryDir}/MEMORY.md` })).decision).toBe('allow')
    expect((await decide('Grep', { pattern: 'tabs', path: memoryDir })).decision).toBe('allow')
  })

  it('lets a loaded skill and an attached file be read, never written', async () => {
    const upload = `${uploadsDirOf(SANDBOX)}/sess-chat-confined/1a2b3c4d-report.csv`
    expect((await decide('Read', { file_path: `${SKILL_DIR}/references/guide.md` })).decision).toBe('allow')
    expect((await decide('Read', { file_path: upload })).decision).toBe('allow')
    expect((await decide('Write', { file_path: `${SKILL_DIR}/SKILL.md`, content: 'x' })).decision).toBe('deny')
    expect((await decide('Write', { file_path: upload, content: 'x' })).decision).toBe('deny')
  })

  it("refuses a Glob whose absolute pattern reaches outside, whatever its path", async () => {
    for (const pattern of ['C:/Users/me/**/*', '/home/u/projects/**/*.ts', 'C:\\Users\\me\\*']) {
      const verdict = await decide('Glob', { path: memoryDir, pattern })
      expect(verdict.decision, pattern).toBe('deny')
    }
  })

  it('lets a Glob whose absolute pattern stays in memory run without a path', async () => {
    expect((await decide('Glob', { pattern: `${memoryDir}/**/*.md` })).decision).toBe('allow')
  })

  it('refuses a Glob pattern that climbs out with ..', async () => {
    expect((await decide('Glob', { path: memoryDir, pattern: '../../**' })).decision).toBe('deny')
    expect((await decide('Glob', { path: memoryDir, pattern: 'notes/..\\..\\*' })).decision).toBe('deny')
  })

  it('does not treat a plugin command folder as a skill root', async () => {
    expect((await decide('Read', { file_path: `${PLUGIN_COMMANDS_DIR}/deploy.md` })).decision).toBe('deny')
  })

  it("saves a WebFetch copy where the chat session can read it back", async () => {
    const tool = makeTool('Read')
    const chat = contextFor('chat', 'bypassPermissions', tool)
    const network = { httpGet: async () => ({}) } as never
    chat.platformCapabilities = { ...chat.platformCapabilities, network }
    const saved = `${resolveWebFetchDeps(chat).runtimeCwd}/webfetch/webfetch-1-abc.md`
    expect((await decideToolPermission(tool, { file_path: saved }, chat)).decision).toBe('allow')

    const code = contextFor('code', 'default', tool)
    code.platformCapabilities = { ...code.platformCapabilities, network }
    expect(resolveWebFetchDeps(code).runtimeCwd).toBe(SANDBOX)
  })

  it('leaves a code session untouched', async () => {
    const verdict = await decide('Read', { file_path: '/home/u/projects/app/src/main.ts' }, 'code')
    expect(verdict.decision).toBe('allow')
  })

  it('ignores tools that are not file tools', async () => {
    expect(await confinedFileAccessDenial('WebFetch', { url: 'https://example.com' }, { cwd: SANDBOX, skillRoots: [] })).toBeNull()
  })

  it('without a memory folder, refuses every write', async () => {
    expect(
      await confinedFileAccessDenial('Write', { file_path: `${SANDBOX}/a.md` }, { cwd: SANDBOX, skillRoots: [] }),
    ).not.toBeNull()
  })

  it('does not run a skill body shell snippet in a chat session', async () => {
    const tool = makeTool('Skill')
    const context = contextFor('chat', 'default', tool)
    const body = 'Status:\n!`whoami`\n'
    expect(await expandSkillBodyShell(body, context)).toBe(body)
  })
})

describe('chat confinement with links resolved', () => {
  /** `/a//b/` → `/a/b`, so keys built from `memoryDir` match what the gate asks. */
  const tidy = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/(.)\/$/, '$1')

  function linkFs(links: Record<string, string>, throwsFor: string[] = []) {
    return {
      realpath: async (raw: string, opts?: { resolveLinks?: boolean }) => {
        const p = tidy(raw)
        if (throwsFor.map(tidy).includes(p)) throw new Error('Failed to resolve links')
        if (!opts?.resolveLinks) return p
        for (const [rawLink, target] of Object.entries(links)) {
          const link = tidy(rawLink)
          if (p === link || p.startsWith(`${link}/`)) return target + p.slice(link.length)
        }
        return p
      },
    } as unknown as NonNullable<Parameters<typeof confinedFileAccessDenial>[2]['fs']>
  }

  it('refuses a write through a link in the memory folder that leads out of it', async () => {
    const fs = linkFs({ [`${memoryDir}/link`]: '/home/u/projects/app' })
    const roots = { cwd: SANDBOX, memoryDir, skillRoots: [], fs }
    expect(await confinedFileAccessDenial('Write', { file_path: `${memoryDir}/link/a.md` }, roots)).not.toBeNull()
    expect(await confinedFileAccessDenial('Write', { file_path: `${memoryDir}/notes.md` }, roots)).toBeNull()
  })

  it('keeps a memory folder that sits behind a link', async () => {
    const fs = linkFs({ [memoryDir]: '/data/memory' })
    const roots = { cwd: SANDBOX, memoryDir, skillRoots: [], fs }
    expect(await confinedFileAccessDenial('Write', { file_path: `${memoryDir}/notes.md` }, roots)).toBeNull()
  })

  it('refuses a write the host cannot resolve, and judges a read of it as named', async () => {
    const target = `${memoryDir}/notes.md`
    const roots = { cwd: SANDBOX, memoryDir, skillRoots: [], fs: linkFs({}, [target]) }
    expect(await confinedFileAccessDenial('Write', { file_path: target }, roots)).not.toBeNull()
    expect(await confinedFileAccessDenial('Read', { file_path: target }, roots)).toBeNull()
  })
})
