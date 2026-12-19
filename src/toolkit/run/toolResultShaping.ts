/**
 * Stages 9-10 (F-26): `invokeStage` runs the tool and streams progress, beneath
 * the `tool.run` hooks when an extension names the event (F-25); `shapeStage`
 * builds the tool_result the model reads. Nothing is truncated here.
 */
import type { QueryRuntimeDeps } from '../../runtime/interfaces/QueryRuntimeDeps'
import type { ModelReplyRow, Message } from '../../runtime/RuntimeTypes'
import type { ToolOutcome } from '../toolContract'
import type { FileChangeDiff } from '../../utils/fileChangeHunks'
import { SHELL_WRITES_BLOCKED_KEY, type ShellGuardRefusals } from '../../shellGuard/guardRefusals'
import {
  MSG_TYPE_USER,
  ROLE_USER,
  PART_IMAGE,
  PART_TOOL_RESULT_CANONICAL,
  MSG_TYPE_STREAM_EVENT,
  STREAM_TOOL_PROGRESS,
} from '../../runtime/VercelModelConstants'
import { traceLine } from '../../utils/debugLog'
import { shrinkToolResultImage } from '../../utils/images/inlineImage'
import { toolResultIndicatesSoftFailure } from '../../utils/toolResultStatus'
import {
  modelContentText,
  toolResultParts,
  toolResultText,
  type ToolResultContentPart,
} from '../../utils/toolResultParts'
import { createGeneratedUserMessage } from '../../messages/messageFactories'
import { createProgressQueue, drainWithProgress } from './progressQueue'
import { raisesToolRun, runToolThroughRunHooks } from './toolRunThroughMods'
import type { ToolCallContext } from '../toolCallContext'
import type { AdmittedRun, DeferredMessageUpdate, StageStep } from './executeToolCall'

/** The input a call runs with: the gate's amended input, else the model's. */
export function runInputOf(gateVerdict: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  return (
    (typeof gateVerdict === 'object' &&
    gateVerdict !== null &&
    'updatedInput' in gateVerdict &&
    gateVerdict.updatedInput &&
    typeof gateVerdict.updatedInput === 'object'
      ? (gateVerdict.updatedInput as Record<string, unknown>)
      : undefined) ?? fallback
  )
}


/** The tool_result message for one call, with its detail record. */
export function toolOutcomeMessage(params: {
  content: string | ToolResultContentPart[]
  /** The text form kept for the transcript when `content` is multimodal. */
  toolUseResultText?: string
  callRef: string
  modelReply: ModelReplyRow
  deps: QueryRuntimeDeps
  toolName?: string
  toolArgs?: unknown
  toolResultData?: unknown
  /** UI-only diff for file edits; kept on the detail record, never sent. */
  editDiff?: FileChangeDiff
  /** UI-only refused writes of a guarded shell call (F-45 G26): the count
   *  rides the result part for the collapsed card, the paths the detail
   *  record. Never sent. */
  guardRefusals?: ShellGuardRefusals
  /** Files the call wrote (`ToolOutcome.writtenPaths`); kept on the detail record, never sent. */
  writtenPaths?: string[]
  /** `content` when an answer supplied it in place of the result: kept on
   *  the detail record so a reloaded row reads the same. */
  modelContent?: ToolResultContentPart[]
  isError?: boolean
}): Message {
  const toolUseResultText =
    params.toolUseResultText ?? (typeof params.content === 'string' ? params.content : '')
  return {
    type: MSG_TYPE_USER,
    uuid: params.deps.uuid(),
    message: {
      role: ROLE_USER,
      content: [
        {
          type: PART_TOOL_RESULT_CANONICAL,
          result: params.content,
          ...(params.isError ? { isError: true } : {}),
          toolCallId: params.callRef,
          ...(params.guardRefusals
            ? { [SHELL_WRITES_BLOCKED_KEY]: params.guardRefusals.count }
            : {}),
        },
      ],
    },
    toolUseResult: toolUseResultText,
    sourceToolAssistantUUID: params.modelReply.uuid,
    ...(params.toolName
      ? {
          toolCallDetailRef: { toolCallId: params.callRef, toolName: params.toolName },
          toolCallDetail: {
            toolCallId: params.callRef,
            toolName: params.toolName,
            args: params.toolArgs,
            result: params.toolResultData,
            ...(params.editDiff ? { editDiff: params.editDiff } : {}),
            ...(params.guardRefusals ? { guardRefusals: params.guardRefusals } : {}),
            ...(params.writtenPaths ? { writtenPaths: params.writtenPaths } : {}),
            ...(params.modelContent ? { modelContent: params.modelContent } : {}),
            ...(params.isError ? { isError: true } : {}),
          },
        }
      : {}),
  }
}

/** Stamp rows a tool added with the assistant message they answer. */
function stampedWithReply(
  messages: readonly Message[] | undefined,
  modelReply: ModelReplyRow,
): Message[] {
  if (!messages || messages.length === 0) return []
  return messages.map(message =>
    message.sourceToolAssistantUUID
      ? message
      : { ...message, sourceToolAssistantUUID: modelReply.uuid },
  )
}

/** Shrink every image part at ingest; a part that cannot or need not shrink
 *  is returned as it was. */
async function shrinkImageParts(parts: ToolResultContentPart[]): Promise<ToolResultContentPart[]> {
  return Promise.all(
    parts.map(async part => {
      if (part.type !== PART_IMAGE || typeof part.image !== 'string') return part
      const smaller = await shrinkToolResultImage(
        part.image,
        typeof part.mimeType === 'string' ? part.mimeType : 'image/png',
      )
      return smaller ? { ...part, ...smaller } : part
    }),
  )
}

/** What the model reads for a result: a string, or content parts. */
export async function toolResultContent(
  result: ToolOutcome<unknown>,
): Promise<string | ToolResultContentPart[]> {
  const content = toolResultParts(result.data)
  return typeof content === 'string' ? content : shrinkImageParts(content)
}

/** The text form of a tool's result. */
export function serializeToolResult(result: ToolOutcome<unknown>): string {
  return toolResultText(result.data)
}

/** This call's tool_result, read back from a message: the stored data, the
 *  text the model reads, and whether it is an error. */
export function readToolResultMessage(
  message: Message,
  callRef: string,
): { data: unknown; text: string; isError: boolean } | undefined {
  const candidate = message as {
    type?: unknown
    message?: { content?: unknown }
    toolUseResult?: unknown
    toolCallDetail?: { result?: unknown }
  }
  if (candidate.type !== MSG_TYPE_USER) return undefined
  const content = candidate.message?.content
  if (!Array.isArray(content)) return undefined
  const block = content.find(
    (part): part is { type: string; toolCallId: string; result?: unknown; isError?: boolean } =>
      typeof part === 'object' &&
      part !== null &&
      (part as { type?: unknown }).type === PART_TOOL_RESULT_CANONICAL &&
      (part as { toolCallId?: unknown }).toolCallId === callRef,
  )
  if (!block) return undefined
  const text =
    typeof candidate.toolUseResult === 'string' && candidate.toolUseResult !== ''
      ? candidate.toolUseResult
      : typeof block.result === 'string'
        ? block.result
        : ''
  return { data: candidate.toolCallDetail?.result, text, isError: block.isError === true }
}

/** Stage 9: run the tool, streaming progress as it arrives. */
export async function* invokeStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  const { tool, block, callContext, deps } = run
  const runInput = runInputOf(run.gateVerdict, run.rawInput)
  run.runInput = runInput
  traceLine(`[tool] ${tool.name} start (${block.toolCallId})`)
  run.startedAtMs = Date.now()
  const progress = createProgressQueue()
  const callTool = (context: ToolCallContext): Promise<ToolOutcome<unknown>> =>
    tool.call(runInput, context, run.decidePermission, run.modelReply, update => {
      const event = update as { toolUseID?: unknown; data?: unknown }
      progress.push({
        type: MSG_TYPE_STREAM_EVENT,
        uuid: deps.uuid(),
        event: {
          type: STREAM_TOOL_PROGRESS,
          toolUseID: typeof event.toolUseID === 'string' ? event.toolUseID : `${block.toolCallId}-progress`,
          toolName: tool.name,
          parentToolUseID: block.toolCallId,
          data: event.data,
        },
      } as Message)
    }, {
      toolCallId: block.toolCallId,
      ...(run.verdict?.decision === 'allow' && run.verdict.admission ? { shellAdmission: run.verdict.admission } : {}),
    })
  const mods = callContext.options.mods
  if (!raisesToolRun(mods, tool)) {
    run.outcome = yield* drainWithProgress(callTool(callContext), progress)
    return 'continue'
  }
  const parent = callContext.cancelSource
  const settled = yield* drainWithProgress(
    runToolThroughRunHooks<ToolOutcome<unknown>>({
      mods,
      tool,
      callRef: block.toolCallId,
      input: runInput,
      agentId: callContext.agentId,
      signal: parent.signal,
      context: callContext.modCallContext,
      cannotEndTurn: callContext.modCallContext !== undefined,
      invoke: async signal => {
        // A run of its own can be stopped without stopping the turn.
        const child = new AbortController()
        const stop = (): void => child.abort()
        if (parent.signal.aborted || signal.aborted) child.abort()
        parent.signal.addEventListener('abort', stop)
        signal.addEventListener('abort', stop)
        try {
          return await callTool({ ...callContext, cancelSource: child })
        } finally {
          parent.signal.removeEventListener('abort', stop)
          signal.removeEventListener('abort', stop)
        }
      },
      read: outcome => ({
        data: outcome.data,
        text: serializeToolResult(outcome),
        isError: toolResultIndicatesSoftFailure(outcome.data) || outcome.isError === true,
      }),
    }),
    progress,
  )
  if (settled.kind === 'denied') {
    run.outcome = { data: settled.text, isError: true }
    return 'continue'
  }
  run.outcome = settled.ran ?? { data: settled.own?.data, ...(settled.own?.isError ? { isError: true } : {}) }
  if (settled.content) run.modelContent = await shrinkImageParts(settled.content)
  if (settled.endsTurn) run.endsTurn = true
  // A plugin's own call reads the result alone.
  if (settled.context.length > 0 && callContext.modCallContext === undefined) run.modelNotes = settled.context
  return 'continue'
}

/** Stage 10: the tool_result, then the rows the tool added. A soft failure
 *  (an `ok:false` envelope, or the tool's own `isError`) is flagged. */
export async function* shapeStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  const { tool, block, modelReply, deps } = run
  const result = run.outcome!
  const softFailure = toolResultIndicatesSoftFailure(result.data) || result.isError === true
  traceLine(
    `[tool] ${tool.name} ${softFailure ? 'soft-failed' : 'ok'} in ${
      Date.now() - (run.startedAtMs ?? Date.now())
    }ms (${block.toolCallId})`,
    { level: softFailure ? 'info' : 'debug' },
  )
  yield {
    message: toolOutcomeMessage({
      content: run.modelContent ?? (await toolResultContent(result)),
      toolUseResultText: run.modelContent ? modelContentText(run.modelContent) : serializeToolResult(result),
      modelContent: run.modelContent,
      callRef: block.toolCallId,
      modelReply,
      deps,
      toolName: tool.name,
      toolArgs: run.runInput,
      toolResultData: result.data,
      editDiff: result.uiEditDiff,
      guardRefusals: result.uiGuardRefusals,
      writtenPaths: result.writtenPaths,
      isError: softFailure,
    }),
    contextPatch: result.contextPatch
      ? { toolUseID: block.toolCallId, modifyContext: result.contextPatch }
      : undefined,
    agentMeta: result.agentMeta,
    ...(run.endsTurn ? { endsTurn: true as const } : {}),
  }
  for (const message of stampedWithReply(result.extraRows, modelReply)) {
    yield { message }
  }
  if (run.modelNotes && run.modelNotes.length > 0) {
    yield { message: createGeneratedUserMessage(run.modelNotes.join('\n\n'), { isMeta: true }) }
  }
  return 'continue'
}
