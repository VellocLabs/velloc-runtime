/**
 * Contract: the session scratchpad is created on the first call that may write
 * into it, never at session start (F-17). A call qualifies when its tool is not
 * read-only for that input and one of the input's strings names the scratchpad
 * directory as a whole path (either separator, any case; a longer name starting
 * the same way does not count). A path written through an environment variable
 * or relative to the cwd is not recognized. The directory is created through
 * the call's file system before the tool runs; a failure is left for the tool to
 * report, as it would on any missing folder.
 */
import { fsForContext } from '../../utils/fs/runtimeFs'
import type { ToolCallContext } from '../toolCallContext'
import type { ToolContract } from '../toolContract'
import type { AdmittedRun, DeferredMessageUpdate, StageStep } from './executeToolCall'
import { runInputOf } from './toolResultShaping'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * `dir` as a whole path: either separator, any case, not followed by more of
 * a path name (also through one space or tab, so `scratchpad (1)` is another
 * entry). Built once so a large input (a Write payload) is matched without
 * being copied and lower-cased.
 */
function scratchpadPattern(dir: string): RegExp | null {
  const normalized = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized) return null
  const body = normalized.split('/').map(escapeRegExp).join('[\\\\/]+')
  // More of a path name right after it (a space or tab then one counts too) is
  // a longer entry: `scratchpad-old`, `scratchpad (1)`, `scratchpadé`.
  return new RegExp(`${body}(?![ \\t]?[\\p{L}\\p{N}_.(-])`, 'iu')
}

function stringsOf(value: unknown, out: string[], depth = 0): string[] {
  if (typeof value === 'string') out.push(value)
  else if (depth < 8 && Array.isArray(value)) for (const item of value) stringsOf(item, out, depth + 1)
  else if (depth < 8 && value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsOf(item, out, depth + 1)
  }
  return out
}

/** Does `input` name `scratchpadDir` as a path in any of its strings? */
export function inputNamesScratchpad(input: unknown, scratchpadDir: string): boolean {
  const pattern = scratchpadPattern(scratchpadDir)
  return pattern ? stringsOf(input, []).some(text => pattern.test(text)) : false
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
