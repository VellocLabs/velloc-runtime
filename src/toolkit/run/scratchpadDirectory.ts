/**
 * Contract: the session scratchpad is created on the first call that may write
 * into it, never at session start (F-17). A call qualifies when its tool is not
 * read-only for that input and one of the input's strings names the scratchpad
 * directory (either separator, any case). The directory is created through the
 * call's file system before the tool runs; a failure is left for the tool to
 * report, as it would on any missing folder.
 */
import { fsForContext } from '../../utils/fs/runtimeFs'
import type { ToolCallContext } from '../toolCallContext'
import type { ToolContract } from '../toolContract'
import type { AdmittedRun, DeferredMessageUpdate, StageStep } from './executeToolCall'
import { runInputOf } from './toolResultShaping'

function comparable(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function stringsOf(value: unknown, out: string[], depth = 0): string[] {
  if (typeof value === 'string') out.push(value)
  else if (depth < 8 && Array.isArray(value)) for (const item of value) stringsOf(item, out, depth + 1)
  else if (depth < 8 && value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsOf(item, out, depth + 1)
  }
  return out
}

/** Does `input` name `scratchpadDir` in any of its strings? */
export function inputNamesScratchpad(input: unknown, scratchpadDir: string): boolean {
  const dir = comparable(scratchpadDir)
  if (!dir) return false
  return stringsOf(input, []).some(text => comparable(text).includes(dir))
}

function mayWrite(tool: ToolContract, input: Record<string, unknown>): boolean {
  try {
    return tool.readsOnly(input as never) !== true
  } catch {
    return true
  }
}

/** Creates the scratchpad when this call may write into it. Never throws. */
export async function ensureScratchpadForCall(
  tool: ToolContract,
  input: Record<string, unknown>,
  callContext: ToolCallContext,
): Promise<void> {
  const dir = callContext.options.sessionScratchpadDir
  if (!dir || !mayWrite(tool, input) || !inputNamesScratchpad(input, dir)) return
  try {
    await fsForContext(callContext).mkdir(dir)
  } catch {
    // The tool meets the missing folder and reports it in its own words.
  }
}

export async function* scratchpadStage(run: AdmittedRun): AsyncGenerator<DeferredMessageUpdate, StageStep> {
  await ensureScratchpadForCall(run.tool, runInputOf(run.gateVerdict, run.rawInput), run.callContext)
  return 'continue'
}
