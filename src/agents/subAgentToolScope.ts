import { toolAnswersTo } from '../toolkit/toolContract'
import { getAllAgentDisallowedTools } from '../toolkit/builtin/toolGroups'
import { EDIT_TOOL_ID, WRITE_TOOL_ID } from '../prompting/fileToolNames'
import { NOTEBOOK_TOOL_ID } from '../toolkit/builtin/notebookEdit'
import { SUPER_EDIT_TOOL_NAME } from '../browser/runJs/runJsProtocol'

/** File-changing tool names an agent definition may list; SuperEdit answers to them. */
const FILE_CHANGE_NAMES: ReadonlySet<string> = new Set([WRITE_TOOL_ID, EDIT_TOOL_ID, NOTEBOOK_TOOL_ID])

/** `tool` is what a definition's list entry `name` means: its own name, an alias, or SuperEdit for a file-changing tool. */
function listEntryNames(tool: { name: string; aliases?: string[] }, name: string): boolean {
  return toolAnswersTo(tool, name) || (tool.name === SUPER_EDIT_TOOL_NAME && FILE_CHANGE_NAMES.has(name))
}

/**
 * Security: filter a tool set down to what a SUBAGENT may use, at both fork
 * sites. First strip `getAllAgentDisallowedTools()` (main-thread-only tools,
 * resolved per call) regardless of the agent's own lists, then apply its
 * `tools` allowlist, then its `disallowedTools`. Matching includes aliases,
 * and a listed Write, Edit or NotebookEdit also names SuperEdit, so a
 * definition that allows or refuses file changes does so in every session type.
 */
export function filterSubAgentTools<
  T extends { name: string; aliases?: string[] },
>(
  tools: readonly T[],
  allow: readonly string[] | undefined,
  disallow: readonly string[] | undefined,
): T[] {
  const disallowed = getAllAgentDisallowedTools()
  let out = tools.filter(
    tool => !disallowed.some(name => toolAnswersTo(tool, name)),
  )
  if (allow && allow.length > 0) {
    out = out.filter(tool => allow.some(name => listEntryNames(tool, name)))
  }
  if (disallow && disallow.length > 0) {
    out = out.filter(tool => !disallow.some(name => listEntryNames(tool, name)))
  }
  return out
}
