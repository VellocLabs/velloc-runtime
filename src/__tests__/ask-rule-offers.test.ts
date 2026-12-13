/**
 * "Always allow" offers a rule only where a kept allow rule would stop the
 * same call asking (F-13): never on a safety ask, an ask an ask rule made, a
 * read whose path cannot be told, or under managed rules only.
 */
import { describe, expect, it } from 'vitest'
import type { WorkingState } from '../runtime/RuntimeTypes'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import {
  buildFilePermissionContext,
  decideToolPermission,
  fileAskMetadata,
  type ToolPermissionVerdict,
} from '../toolkit/run/toolPermissionGate'
import { verdictOfToolCheck } from '../toolkit/run/toolCheckThroughMods'
import type { ToolCallContext } from '../toolkit/toolCallContext'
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

function contextFor(
  tool: ToolContract,
  rules: { allow?: string[]; ask?: string[]; managedAsk?: string[] } = {},
): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode: 'default',
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: rules.allow ?? [], deny: [], ask: rules.ask ?? [] },
      ...(rules.managedAsk ? { askRuleBook: { policySettings: rules.managedAsk } } : {}),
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
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

async function decide(
  name: string,
  input: Record<string, unknown>,
  rules: { allow?: string[]; ask?: string[]; managedAsk?: string[] } = {},
): Promise<ToolPermissionVerdict> {
  const tool = makeTool(name)
  return decideToolPermission(tool, input, contextFor(tool, rules))
}

/** `fileAskMetadata` for a file ask the pipeline made for the reason given. */
function fileOffer(
  name: string,
  input: Record<string, unknown>,
  verdictReason: { type: string; reason?: string; rule?: string; source?: string },
) {
  const context = contextFor(makeTool(name))
  const fileContext = buildFilePermissionContext(context, context.readAppState().permissionRules)
  return fileAskMetadata(name, input, { message: 'asked', verdictReason }, context, fileContext)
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

  it('names the ask rule as the cause, for a shell line or a file', async () => {
    const causes = async (name: string, input: Record<string, unknown>, ask: string[]) => {
      const verdict = await decide(name, input, { ask })
      return verdict.decision === 'ask' ? verdict.metadata?.causes : 'not an ask'
    }
    expect(await causes('Bash', { command: 'git push origin main' }, ['Bash(git push:*)'])).toEqual([
      { kind: 'rule', rule: 'Bash(git push:*)', managed: false },
    ])
    const edit = { file_path: 'D:/work/project/src/secrets/a.ts', old_string: 'a', new_string: 'b' }
    expect(await causes('Edit', edit, ['Edit(src/secrets/**)'])).toEqual([
      { kind: 'rule', rule: 'Edit(src/secrets/**)', managed: false },
    ])
  })

  it('marks a managed ask rule that the rule gate matched', async () => {
    const verdict = await decide('Bash', { command: 'git push origin main' }, { managedAsk: ['Bash(git push:*)'] })
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.metadata?.causes).toEqual([{ kind: 'rule', rule: 'Bash(git push:*)', managed: true }])
  })

  it('marks an ask rule from managed settings', () => {
    const edit = { file_path: 'D:/work/project/a.ts', old_string: 'a', new_string: 'b' }
    const reason = { type: 'rule', rule: 'Edit', source: 'policySettings' }
    expect(fileOffer('Edit', edit, reason).causes).toEqual([{ kind: 'rule', rule: 'Edit', managed: true }])
    expect(fileOffer('Edit', edit, { type: 'safetyCheck', reason: 'sensitive-path' }).causes).toBeUndefined()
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

  it('a file ask offers its tool-wide rule only where that rule settles it', () => {
    const outside = { file_path: 'E:/elsewhere/a.txt' }
    expect(fileOffer('Read', outside, { type: 'workingDir' })).toMatchObject({ suggestedRule: 'Read' })
    for (const reason of [{ type: 'rule' }, { type: 'safetyCheck', reason: 'sensitive-path' }]) {
      const metadata = fileOffer('Edit', { file_path: 'D:/work/project/.git/config' }, reason)
      expect(metadata.allowRulesOffered, reason.type).toBe(false)
      expect(metadata.suggestedRule, reason.type).toBeUndefined()
    }
    // A search whose folder cannot be told asks before any allow rule.
    expect(fileOffer('Glob', { pattern: '../other/**/*.ts' }, { type: 'workingDir' }).allowRulesOffered).toBe(false)
  })

  it("a mod's ask over core's allow offers no rule; over core's ask, core's settling offer stands", () => {
    const tool = makeTool('Bash')
    const input = { command: 'git push origin main' }
    const allowed: ToolPermissionVerdict = { decision: 'allow', updatedInput: input, permissionResult: undefined }
    const overAllow = verdictOfToolCheck(allowed, { decision: 'ask' }, tool, input, () => {})
    expect(overAllow).toMatchObject({ decision: 'ask', metadata: { allowRulesOffered: false } })
    if (overAllow.decision === 'ask') expect(overAllow.metadata?.suggestedRule).toBeUndefined()
  })
})
