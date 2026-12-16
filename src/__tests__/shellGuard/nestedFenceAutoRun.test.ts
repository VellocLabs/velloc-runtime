/**
 * A shell step a script tool runs, under a fence, in acceptEdits (F-45 G20):
 * the fence's ask runs guarded while the guard is available, as on a direct
 * call; a named path outside the fence is still refused.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { shellToolSelfVerdict } from '../../permissions/shellDirectoryGuard'
import type { ModelReplyRow, WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { runNestedTool } from '../../toolkit/builtin/exec'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import { declareTool, type ToolInvocation } from '../../toolkit/toolContract'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const PROJ = 'D:\\work\\project'
const HOME = '/home/u'
const SETTINGS = `${HOME}/.velloc/settings.json`
const ENV = { TEMP: 'C:\\Users\\max\\AppData\\Local\\Temp', USERPROFILE: 'C:\\Users\\max' }
const PARENT = {
  type: 'assistant',
  uuid: 'assistant-outer',
  message: { role: 'assistant', content: [] },
} as unknown as ModelReplyRow

let settingsFile: string | 'missing' = 'missing'
const fs = {
  async readFile(path: string) {
    if (path.replace(/\\/g, '/') !== SETTINGS || settingsFile === 'missing') {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return settingsFile
  },
} as unknown as RuntimeFs

type Fences = { blockReadsOutside?: true; blockWritesOutside?: true }

function world(mode: string, fences: Fences) {
  const base = createEmptyAppState()
  const appState = {
    ...base,
    permissionRules: { ...base.permissionRules, mode, extraWorkspaceRoots: new Map(), ...fences },
  } as WorkingState
  const invocations: (ToolInvocation | undefined)[] = []
  const tool = declareTool({
    name: 'Bash',
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' } } },
    description: async () => 'runs',
    selfVerdict: (input: Record<string, unknown>, context: ToolCallContext) => shellToolSelfVerdict('Bash', input, context),
    readsOnly: (input: Record<string, unknown>) => isHostedToolReadOnly('Bash', false, input),
    call: async (_args: unknown, _context: unknown, _decide: unknown, _row: unknown, _update: unknown, invocation?: ToolInvocation) => {
      invocations.push(invocation)
      return { data: { output: 'ok', exit_code: 0 } }
    },
  } as never)
  const context: ToolCallContext = createNoopToolUseContext({
    tools: [tool as never],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-nested-fence',
  })
  context.readAppState = () => appState
  Object.assign(context.options, { homeDir: HOME, fsOperations: fs })
  return { context, invocations }
}

const refuse = async () => ({ behavior: 'deny' as const, message: 'not asked' })

beforeEach(() => {
  wipeSettingsMemos()
  settingsFile = 'missing'
  setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
  configureGuardEnvironment(() => ENV)
})

afterEach(() => {
  wipeSettingsMemos()
  setHostPrimitives(undefined)
  configureGuardEnvironment(null)
})

describe('a nested shell step under a fence, in acceptEdits', () => {
  it('runs guarded without an ask while the guard is available', async () => {
    const { context, invocations } = world('acceptEdits', { blockWritesOutside: true })
    const outcome = await runNestedTool('Bash', { command: 'bash -c "echo hi"' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations[0]?.shellAdmission).toBe('guardAutoRun')
  })

  it('runs the read fence\'s ask guarded too', async () => {
    const { context, invocations } = world('acceptEdits', { blockReadsOutside: true })
    const outcome = await runNestedTool('Bash', { command: 'cat "$file"' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(true)
    expect(invocations[0]?.shellAdmission).toBe('guardAutoRun')
  })

  it('still asks with the guard switched off', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    const { context, invocations } = world('acceptEdits', { blockWritesOutside: true })
    const outcome = await runNestedTool('Bash', { command: 'bash -c "echo hi"' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(false)
    expect(invocations).toEqual([])
  })

  it('still asks on a host without the guard, and in the default mode', async () => {
    setHostPrimitives([])
    const off = world('acceptEdits', { blockWritesOutside: true })
    expect((await runNestedTool('Bash', { command: 'bash -c "echo hi"' }, off.context, refuse, PARENT)).ok).toBe(false)
    expect(off.invocations).toEqual([])
    setHostPrimitives([EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE])
    const inDefault = world('default', { blockWritesOutside: true })
    expect((await runNestedTool('Bash', { command: 'bash -c "echo hi"' }, inDefault.context, refuse, PARENT)).ok).toBe(false)
    expect(inDefault.invocations).toEqual([])
  })

  it('still refuses a named write outside the write fence', async () => {
    const { context, invocations } = world('acceptEdits', { blockWritesOutside: true })
    const outcome = await runNestedTool('Bash', { command: 'touch E:/data/x.txt' }, context, refuse, PARENT)
    expect(outcome.ok).toBe(false)
    expect(String(outcome.data)).toContain('outside the working directories')
    expect(invocations).toEqual([])
  })
})
