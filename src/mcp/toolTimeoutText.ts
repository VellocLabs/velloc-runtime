/**
 * The model-facing error of an MCP tool call that ran past its silence bound
 * (F-10), and its reader: the tool card recognizes the text and shows the
 * person the `mcp.toolTimedOut` catalog entry instead. The two stay in step:
 * a change to one is a change to both.
 */

export type McpToolTimeout = {
  server: string
  tool: string
  /** The silence bound, in seconds (fractions allowed). */
  seconds: number
}

/** English for the model; never shown to the person as is. */
export function mcpToolTimeoutText({ server, tool, seconds }: McpToolTimeout): string {
  return `MCP server "${server}" did not answer tool "${tool}": no reply or progress for ${seconds} s.`
}

const TIMEOUT_TEXT = /MCP server "(.+)" did not answer tool "(.+)": no reply or progress for (\d+(?:\.\d+)?) s\.$/

/** The parts of `mcpToolTimeoutText`'s output ending `text` (after any prefix
 *  the tool runner adds), or null for any other text. */
export function readMcpToolTimeout(text: string): McpToolTimeout | null {
  const match = TIMEOUT_TEXT.exec(text.trim())
  if (!match) return null
  return { server: match[1]!, tool: match[2]!, seconds: Number(match[3]) }
}
