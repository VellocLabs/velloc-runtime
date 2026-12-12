/**
 * The session rail's Context card figures (F-9): the live window by category
 * against the auto-compact window that applies, plus the tools held back from
 * the model (deferred) and what each list row holds. Estimated locally at four
 * characters a token, like `$.session.usage({ breakdown })`. Stores nothing.
 */
import { contextWindowOf } from './contextWindow'
import { foldTriggerTokens } from '../context/compaction/triggerThreshold'
import { measureSessionWindow } from './windowBreakdownInput'
import { tokensOfChars, WINDOW_ROW_LABEL, type WindowBreakdown } from '../mods/windowBreakdown'
import { augmentedAppStateForDeferral, deferralKeyFromContext, shouldHideToolFromModel } from '../toolkit/run/deferredTools'
import { isToolSealed } from '../toolkit/builtin/toolSearch/catalog'
import type { SessionLedger } from './sessionLedger'

export type ContextPanelCategory =
  | 'mcpTools'
  | 'systemTools'
  | 'messages'
  | 'memoryFiles'
  | 'systemPrompt'
  | 'skills'
  | 'mcpInstructions'

export type ContextPanelTool = { name: string; serverName?: string; tokens: number }

export type ContextPanelFigures = {
  /** The window usage is measured against: the auto-compact threshold while compaction is on (auto or a
   *  chosen window), else the model's own window. */
  windowTokens: number
  /** The model's own context window. */
  modelWindowTokens: number
  /** Where `auto` compacts on this model: the picker's *Auto* figure. */
  autoThresholdTokens: number
  usedTokens: number
  /** Used categories, largest first; empty ones left out. */
  rows: { category: ContextPanelCategory; tokens: number }[]
  /** Reserved below the window for the summary auto-compaction writes; 0 when it is off. */
  bufferTokens: number
  freeTokens: number
  deferredMcpTokens: number
  deferredSystemTokens: number
  mcpTools: ContextPanelTool[]
  deferredMcpTools: ContextPanelTool[]
  memoryFiles: { path: string; tokens: number }[]
  skills: { name: string; tokens: number }[]
}

const LABEL_CATEGORY: Record<string, ContextPanelCategory> = {
  [WINDOW_ROW_LABEL.system]: 'systemPrompt',
  [WINDOW_ROW_LABEL.tools]: 'systemTools',
  [WINDOW_ROW_LABEL.mcp]: 'mcpTools',
  [WINDOW_ROW_LABEL.memory]: 'memoryFiles',
  [WINDOW_ROW_LABEL.skills]: 'skills',
  [WINDOW_ROW_LABEL.messages]: 'messages',
}

/** Pure: the panel figures from a breakdown measured against `windowTokens`. */
export function contextPanelFigures(
  breakdown: WindowBreakdown,
  extra: {
    modelWindowTokens: number
    /** Defaults to the model window. */
    autoThresholdTokens?: number
    mcpInstructionChars: number
    deferred: readonly ContextPanelTool[]
  },
): ContextPanelFigures {
  const instructionTokens = tokensOfChars(extra.mcpInstructionChars)
  const rows: ContextPanelFigures['rows'] = []
  let bufferTokens = 0
  for (const row of breakdown.categories) {
    if (row.kind === 'buffer') bufferTokens = row.tokens
    const category = row.kind === 'used' ? LABEL_CATEGORY[row.name] : undefined
    if (!category) continue
    // MCP server instructions are part of the system prompt render; shown apart.
    const tokens = category === 'systemPrompt' ? Math.max(0, row.tokens - instructionTokens) : row.tokens
    if (tokens > 0) rows.push({ category, tokens })
  }
  const systemRow = breakdown.categories.find(row => row.kind === 'used' && row.name === WINDOW_ROW_LABEL.system)
  const shownInstructions = Math.min(instructionTokens, systemRow?.tokens ?? 0)
  if (shownInstructions > 0) rows.push({ category: 'mcpInstructions', tokens: shownInstructions })
  rows.sort((a, b) => b.tokens - a.tokens)
  const usedTokens = rows.reduce((sum, row) => sum + row.tokens, 0)
  const windowTokens = breakdown.maxTokens
  const deferredMcpTools = extra.deferred.filter(tool => tool.serverName !== undefined)
  const deferredSystem = extra.deferred.filter(tool => tool.serverName === undefined)
  return {
    windowTokens,
    modelWindowTokens: extra.modelWindowTokens,
    autoThresholdTokens: extra.autoThresholdTokens ?? extra.modelWindowTokens,
    usedTokens,
    rows,
    bufferTokens,
    freeTokens: Math.max(0, windowTokens - usedTokens - bufferTokens),
    deferredMcpTokens: deferredMcpTools.reduce((sum, tool) => sum + tool.tokens, 0),
    deferredSystemTokens: deferredSystem.reduce((sum, tool) => sum + tool.tokens, 0),
    mcpTools: breakdown.mcpTools.map(tool => ({ name: tool.name, serverName: tool.serverName, tokens: tool.tokens })),
    deferredMcpTools,
    memoryFiles: breakdown.memoryFiles.map(file => ({ path: file.path, tokens: file.tokens })),
    skills: (breakdown.skills?.skillFrontmatter ?? []).map(skill => ({ name: skill.name, tokens: skill.tokens })),
  }
}

/**
 * The window the Context card measures against, the same as the composer's context ring: the point
 * auto-compaction fires (for `auto` too), or the model's window while compaction is off.
 */
export function contextPanelWindow(
  model: string,
  providerId: string | undefined,
  choice: { enabled: boolean; windowTokens?: number },
): number {
  const modelWindowTokens = contextWindowOf(model, providerId)
  return choice.enabled
    ? Math.min(foldTriggerTokens(model, providerId, choice.windowTokens), modelWindowTokens)
    : modelWindowTokens
}

/** The session's Context card figures, measured against the auto-compact threshold that applies. */
export async function measureContextPanel(ledger: SessionLedger, model: string): Promise<ContextPanelFigures> {
  const { config } = ledger
  const providerId = config.userSpecifiedProviderId
  const modelWindowTokens = contextWindowOf(model, providerId)
  const choice = config.queryRuntimeDeps?.autoCompactWindows?.current(model, providerId) ?? { enabled: true }
  const window = contextPanelWindow(model, providerId, choice)
  const breakdown = await measureSessionWindow(ledger, { model, window })

  const context = ledger.callContext(model)
  const key = deferralKeyFromContext(context)
  const appState = augmentedAppStateForDeferral({ ...context, messages: ledger.rows })
  const deferred = context.options.tools
    .filter(tool => shouldHideToolFromModel(tool, appState, key) && !isToolSealed(tool, key))
    .map(tool => ({
      name: tool.name,
      ...(tool.mcpInfo ? { serverName: tool.mcpInfo.serverName } : {}),
      // The definition is not rendered while deferred: name and input schema only.
      tokens: tokensOfChars(tool.name.length + JSON.stringify(tool.argsSchema ?? {}).length),
    }))
  const mcpInstructionChars = (config.mcpServerInstructions?.() ?? []).reduce(
    (sum, entry) => sum + entry.name.length + entry.instructions.length,
    0,
  )
  const autoThresholdTokens = contextPanelWindow(model, providerId, { enabled: true })
  return contextPanelFigures(breakdown, { modelWindowTokens, autoThresholdTokens, mcpInstructionChars, deferred })
}
