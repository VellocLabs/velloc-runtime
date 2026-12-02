/**
 * In a session that started with a settings file it could not read, only the
 * person allows a call that is not read-only: a PermissionRequest hook's
 * allow does not stand in for them, and its deny still counts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelReplyRow, WorkingState } from '../runtime/RuntimeTypes'
import type { QueryRuntimeDeps, QueryToolUseBlock } from '../runtime/interfaces/QueryRuntimeDeps'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { confirmWithPermissionRequestHooks } from '../lifecycleHooks/permissionRequestHooks'
import { askStage, verdictStage } from '../toolkit/run/toolPermissionGate'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const hook = vi.hoisted(() => ({ answer: 'allow' as 'allow' | 'deny' }))

vi.mock('../lifecycleHooks/classicThroughMods', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runClassicHooks: async () => ({
    blocked: false,
    errors: [],
    additionalContext: [],
    systemMessages: [],
    permissionRequest: { behavior: hook.answer },
  }),
}))

const PROJ = '/work/project'
const UNREAD = [{ path: '/home/u/.velloc/settings.json', reason: 'malformed' as const }]

const shell = declareTool({
  name: 'Shell',
  argsSchema: { type: 'object' as const, properties: {} },
  description: async () => 'runs',
  call: async () => ({ data: null }),
  readsOnly: () => false,
}) as unknown as ToolContract

function contextFor(rules: Partial<WorkingState['permissionRules']>) {
  const appState: WorkingState = {
    ...createEmptyAppState(),
    permissionRules: { mode: 'default', extraWorkspaceRoots: new Map(), ...rules },
  }
  const context = createNoopToolUseContext({
    tools: [shell],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-unread-hook',
  })
  context.readAppState = () => appState
  return context
}

/** Runs the verdict and the ask for one Shell call; true when the call may go on. */
async function settles(
  rules: Partial<WorkingState['permissionRules']>,
  context = contextFor(rules),
): Promise<boolean> {
  const run = {
    tool: shell,
    rawInput: {},
    callContext: context,
    block: { type: 'tool-call', toolCallId: 'c1', toolName: 'Shell', args: {} } as unknown as QueryToolUseBlock,
    modelReply: { type: 'assistant', uuid: 'a', message: { content: [] } } as unknown as ModelReplyRow,
    deps: { uuid: () => 'u' } as QueryRuntimeDeps,
  } as never
  await verdictStage(run).next()
  const stage = askStage(run)
  let step = await stage.next()
  while (!step.done) step = await stage.next()
  return step.value === 'continue'
}

afterEach(() => {
  hook.answer = 'allow'
})

describe('a hook that allows', () => {
  it('lets a call go on in a session that cannot ask and whose settings all read', async () => {
    const asked = { suppressAsks: true, ruleLists: { allow: [], deny: [], ask: ['Shell'] } }
    expect(await settles(asked)).toBe(true)
  })

  it('does not let it go on when a settings file is unread', async () => {
    expect(await settles({ suppressAsks: true, unreadSettings: UNREAD })).toBe(false)
    const asked = { suppressAsks: true, unreadSettings: UNREAD, ruleLists: { allow: [], deny: [], ask: ['Shell'] } }
    expect(await settles(asked)).toBe(false)
  })

  it('does not answer the dialog of a session with an unread settings file', async () => {
    const heard: unknown[] = []
    const dialog = (rules: Partial<WorkingState['permissionRules']>) => {
      const context = contextFor(rules)
      context.requestToolUseConfirm = (async (_item: unknown, options?: { decided?: Promise<unknown> }) => {
        heard.push(await options?.decided)
        return { behavior: 'reject' as const }
      }) as never
      return context
    }

    const unread = { unreadSettings: UNREAD }
    expect(await settles(unread, dialog(unread))).toBe(false)
    expect(heard[0]).toBeNull()

    const asked = { ruleLists: { allow: [], deny: [], ask: ['Shell'] } }
    await settles(asked, dialog(asked))
    expect(heard[1]).toMatchObject({ behavior: 'allow' })
  })

  it('is not passed to the dialog as an answer, while a deny is', async () => {
    const item = { toolName: 'Shell', input: {} } as never
    const heard: unknown[] = []
    const confirm = (async (_item: unknown, options?: { decided?: Promise<unknown> }) => {
      heard.push(await options?.decided)
      return { behavior: 'reject' as const }
    }) as never
    const context = contextFor({ unreadSettings: UNREAD })

    await confirmWithPermissionRequestHooks(confirm, item, context, [], { allowFromHooks: false })
    hook.answer = 'deny'
    await confirmWithPermissionRequestHooks(confirm, item, context, [], { allowFromHooks: false })
    hook.answer = 'allow'
    await confirmWithPermissionRequestHooks(confirm, item, context, [])

    expect(heard[0]).toBeNull()
    expect(heard[1]).toMatchObject({ behavior: 'reject' })
    expect(heard[2]).toMatchObject({ behavior: 'allow' })
  })
})
