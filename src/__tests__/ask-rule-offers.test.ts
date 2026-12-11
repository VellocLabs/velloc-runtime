/**
 * "Always allow" offers a rule only where a kept allow rule would stop the
 * same call asking (F-13): never on a safety ask, an ask an ask rule made, a
 * read whose path cannot be told, or under managed rules only.
 */
import { describe, expect, it } from 'vitest'
import type { WorkingState } from '../runtime/RuntimeTypes'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { decideToolPermission, type ToolPermissionVerdict } from '../toolkit/run/toolPermissionGate'
import { offerOnlySettlingRules } from '../permissions/askRuleOffers'
import { buildNativeHooks } from '../nativeFeatures'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const PROJ = 'D:\\work\\project'

function makeTool(name: string): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: {} },
    description: async () => `${name} test tool`,
    call: async () => ({ data: { ok: true } }),
    readsOnly: () => ['Read', 'Glob', 'Grep'].includes(name),
  }) as unknown as ToolContract
}

async function decide(
  name: string,
  input: Record<string, unknown>,
  rules: { allow?: string[]; ask?: string[] } = {},
): Promise<ToolPermissionVerdict> {
  const tool = makeTool(name)
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode: 'default',
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: rules.allow ?? [], deny: [], ask: rules.ask ?? [] },
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-ask-offers',
  })
  context.readAppState = () => appState
  return decideToolPermission(tool, input, Object.assign(context, { nativeHooks: buildNativeHooks() }))
}

/** The rules the dialog offers to keep for `verdict`; null when it offers none. */
function offered(verdict: ToolPermissionVerdict, managedRulesOnly = false): string[] | null {
  expect(verdict.decision).toBe('ask')
  if (verdict.decision !== 'ask') return []
  const metadata = offerOnlySettlingRules(verdict, managedRulesOnly)
  if (metadata.allowRulesOffered === false || !metadata.suggestedRule) return null
  return metadata.suggestedRules ?? [metadata.suggestedRule]
}

describe('what "Always allow" offers', () => {
  it('offers no rule on an ask an ask rule made, for a shell line or a file', async () => {
    expect(offered(await decide('Bash', { command: 'git push origin main' }, { ask: ['Bash(git push:*)'] }))).toBeNull()
    const edit = { file_path: 'D:/work/project/src/secrets/a.ts', old_string: 'a', new_string: 'b' }
    expect(offered(await decide('Edit', edit, { ask: ['Edit(src/secrets/**)'] }))).toBeNull()
    const read = { file_path: 'D:/work/project/src/secrets/a.ts' }
    expect(offered(await decide('Read', read, { ask: ['Read(src/secrets/**)'] }))).toBeNull()
  })

  it('offers no rule on a safety ask', async () => {
    const verdict = await decide('Edit', { file_path: 'D:/work/project/.git/config', old_string: 'a', new_string: 'b' })
    expect(verdict).toMatchObject({ decision: 'ask', safety: true })
    expect(offered(verdict)).toBeNull()
    // The file ask's own metadata offers none either, as a nested exec ask passes it on unfiltered.
    if (verdict.decision === 'ask') expect(verdict.metadata?.allowRulesOffered).toBe(false)
  })

  // A write outside the working directories asks by default.
  const OUTSIDE = 'rm E:/elsewhere/x'

  it('offers no rule under managed rules only', async () => {
    expect(offered(await decide('Bash', { command: OUTSIDE }), true)).toBeNull()
  })

  it('still offers the rule that settles an ordinary ask, and that rule lets the call run', async () => {
    expect(offered(await decide('Bash', { command: OUTSIDE }))).toEqual(['Bash(rm:*)'])
    expect(await decide('Bash', { command: OUTSIDE }, { allow: ['Bash(rm:*)'] })).toMatchObject({ decision: 'allow' })
  })

  it('offers no rule for a shell line only the exact line would fit', async () => {
    const verdict = await decide('Bash', { command: `./build.sh --release && ${OUTSIDE}` })
    expect(offered(verdict)).toBeNull()
  })
})
