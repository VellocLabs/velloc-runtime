/**
 * Stage 1 (F-26). Refused with a recoverable error: an unknown name; a deferred-and-inactive or sealed owner (same inputs as
 * the schema serializer); an interrupted turn. Also decides whether `tool.call` is
 * raised.
 */
import type { QueryToolUseBlock } from '../../runtime/interfaces/QueryRuntimeDeps'
import { resolveToolByName, type ToolContract } from '../toolContract'
import type { ToolCallContext } from '../toolCallContext'
import { traceLine } from '../../utils/debugLog'
import {
  augmentedAppStateForDeferral,
  deferralKeyFromContext,
  hiddenToolCallMessage,
  isExtensionToolUnit,
  shouldHideToolFromModel,
} from './deferredTools'
import { toolOutcomeMessage } from './toolResultShaping'
import { isCallOffered } from './toolOfferLists'
import { SKILL_TOOL_NAME } from '../../prompting/skillToolName'
import type { AdmittedRun, DeferredMessageUpdate, StageStep, ToolCallRun } from './executeToolCall'

export type ToolCallAdmission =
  | { tool: ToolContract; refusal?: undefined }
  | { tool?: ToolContract; refusal: { content: string; data: string } }

/** Whether `tool` is one the model can call now (a deferred tool is not). */
export function isToolOffered(tool: ToolContract, callContext: ToolCallContext): boolean {
  return !shouldHideToolFromModel(
    tool,
    augmentedAppStateForDeferral(callContext),
    deferralKeyFromContext(callContext),
  )
}

/** A server's own notes name its tools by their short names: the refusal for
 *  such a name gives the full names behind it and how to load each. */
function mcpShortNameHint(shortName: string, callContext: ToolCallContext): string | undefined {
  const matches = callContext.options.tools.filter(tool => tool.mcpInfo?.toolName === shortName)
  if (matches.length === 0) return undefined
  const named = matches.map(tool => {
    const server = `server "${tool.mcpInfo!.serverName}"`
    const skill = typeof tool.skill === 'string' ? tool.skill : undefined
    return isToolOffered(tool, callContext) || !skill
      ? `"${tool.name}" (${server})`
      : `"${tool.name}" (${server}; not loaded yet: call Skill "${skill}" or ToolSearch "select:${tool.name}" first)`
  })
  return `Unknown tool: ${shortName}. MCP tools are called by their full name: ${named.join('; ')}.`
}

/** A skill's name called as a tool (the skill listing names skills next to
 *  tools): the refusal says to run it through the Skill tool. */
function skillNameHint(name: string, callContext: ToolCallContext): string | undefined {
  const wanted = name.trim().replace(/^\/+/, '')
  const skill = callContext.options.commands.find(
    command => command.type === 'prompt' && command.name === wanted,
  )
  if (!skill || skill.hiddenFromModel) return undefined
  return `Unknown tool: ${name}. "${skill.name}" is a skill, not a tool: call ${SKILL_TOOL_NAME} with skill "${skill.name}".`
}

/** `fromExtension`: an extension's own `$.tool.call` / `$.tool.check`, which
 *  reaches a registered tool still waiting behind ToolSearch — the wait hides
 *  it from the model only. */
export function admitToolCall(
  block: QueryToolUseBlock,
  callContext: ToolCallContext,
  options: { fromExtension?: boolean } = {},
): ToolCallAdmission {
  const tool = resolveToolByName(callContext.options.tools, block.toolName)
  if (!tool) {
    traceLine(`[tool] model called unknown tool "${block.toolName}"`, { level: 'warn' })
    return {
      refusal: {
        content:
          mcpShortNameHint(block.toolName, callContext) ??
          skillNameHint(block.toolName, callContext) ??
          `Unknown tool: ${block.toolName}. Available browser tools: ${callContext.options.tools.map(t => t.name).join(', ')}`,
        data: `Unknown tool: ${block.toolName}`,
      },
    }
  }
  if (
    !(options.fromExtension && isExtensionToolUnit(tool.name, deferralKeyFromContext(callContext))) &&
    shouldHideToolFromModel(
      tool,
      augmentedAppStateForDeferral(callContext),
      deferralKeyFromContext(callContext),
    )
  ) {
    const notLoaded = hiddenToolCallMessage(tool, deferralKeyFromContext(callContext))
    return { tool, refusal: { content: notLoaded, data: notLoaded } }
  }
  if (callContext.cancelSource.signal.aborted) {
    return { tool, refusal: { content: 'Interrupted by user', data: 'Interrupted by user' } }
  }
  return { tool }
}

/** Stage 1. */
export async function* admitStage(run: ToolCallRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  const admission = admitToolCall(run.block, run.callContext)
  if (admission.refusal) {
    yield {
      message: toolOutcomeMessage({
        content: admission.refusal.content,
        callRef: run.block.toolCallId,
        modelReply: run.modelReply,
        deps: run.deps,
        toolName: admission.tool?.name ?? run.block.toolName,
        toolArgs: run.rawInput,
        toolResultData: admission.refusal.data,
        isError: true,
      }),
    }
    return 'stop'
  }
  run.tool = admission.tool
  return 'continue'
}

/** The model-facing error of a call `tool.offer` refused. */
export function notOfferedCallMessage(tool: string): string {
  return `The tool "${tool}" is not offered to you here. Continue without it.`
}

/**
 * `tool.offer` (F-25) for one model call, ahead of `tool.call`: a refusal is
 * the call's error, whoever would have served it. Yields the error row and
 * resolves false when refused; a name no tool has is left to admission.
 */
export async function* offerModelCall(
  block: QueryToolUseBlock,
  modelReply: ToolCallRun['modelReply'],
  callContext: ToolCallContext,
  deps: ToolCallRun['deps'],
): AsyncGenerator<DeferredMessageUpdate, boolean> {
  const tool = resolveToolByName(callContext.options.tools, block.toolName)
  if (!tool || (await isCallOffered(callContext, tool.name))) return true
  const refused = notOfferedCallMessage(tool.name)
  yield {
    message: toolOutcomeMessage({
      content: refused,
      callRef: block.toolCallId,
      modelReply,
      deps,
      toolName: tool.name,
      toolArgs: (block.args ?? {}) as Record<string, unknown>,
      toolResultData: refused,
      isError: true,
    }),
  }
  return false
}

/** Stage 2: the tool's own input check. */
export async function* checkInputStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  const { tool } = run
  if (!tool.checkInput) return 'continue'
  const check = await tool.checkInput(run.rawInput, run.callContext)
  if (check.result) return 'continue'
  traceLine(`[tool] ${tool.name} rejected invalid input: ${check.message}`, { level: 'info' })
  yield {
    message: toolOutcomeMessage({
      content: `Invalid input: ${check.message}`,
      callRef: run.block.toolCallId,
      modelReply: run.modelReply,
      deps: run.deps,
      toolName: tool.name,
      toolArgs: run.rawInput,
      toolResultData: `Invalid input: ${check.message}`,
      isError: true,
    }),
  }
  return 'stop'
}
