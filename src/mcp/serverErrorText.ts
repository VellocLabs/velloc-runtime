/**
 * The model-facing errors of an MCP server that did not connect (F-10), and
 * their reader: the server list and the tool card recognize the text and show
 * the person its catalog entry instead. The two stay in step: a change to one
 * is a change to both.
 */

/** What a connect was doing when its time ran out. */
export type McpConnectStage =
  | 'asking the host for its working directory'
  | 'loading the MCP client'
  | 'starting the server and initializing'

export type McpServerError = (
  | { kind: 'connect-timeout'; server: string; seconds: number; stage?: McpConnectStage }
  | { kind: 'no-launch-config'; server: string }
  | { kind: 'not-connected'; server: string }
) & {
  /** What follows the known text, such as the server's stderr. */
  rest: string
}

/** Starts every error of a call that no live connection took. */
export const MCP_NOT_CONNECTED = 'MCP server is not connected'

export function mcpConnectTimeoutText(server: string, timeoutMs: number, stage?: McpConnectStage): string {
  return `MCP server "${server}" connection timed out after ${timeoutMs}ms${stage ? ` (${stage})` : ''}`
}

export function mcpNoLaunchConfigText(server: string): string {
  return `MCP server "${server}" has no launch config.`
}

export function mcpNotConnectedText(server: string, status: string): string {
  return `MCP server "${server}" is not connected (status: ${status}).`
}

const PREFIX = '^(?:Tool execution error: )?'
const TIMED_OUT = new RegExp(
  `${PREFIX}MCP server "(.+?)" connection timed out after (\\d+)ms(?: \\((asking the host for its working directory|loading the MCP client|starting the server and initializing)\\))?`,
)
const NO_LAUNCH_CONFIG = new RegExp(`${PREFIX}MCP server "(.+?)" has no launch config\\.`)
const NOT_CONNECTED = new RegExp(`${PREFIX}MCP server "(.+?)" is not connected \\(status: [\\w-]+\\)\\.`)
const CALL_NOT_CONNECTED = new RegExp(`${PREFIX}${MCP_NOT_CONNECTED}: "(.+?)"`)

/** The parts of an error the functions above wrote at the start of `text`
 *  (after the prefix the tool runner adds), or null for any other text. */
export function readMcpServerError(text: string): McpServerError | null {
  const rest = (match: RegExpExecArray) => text.slice(match[0].length)
  const timedOut = TIMED_OUT.exec(text)
  if (timedOut) {
    const stage = timedOut[3] as McpConnectStage | undefined
    return {
      kind: 'connect-timeout',
      server: timedOut[1]!,
      seconds: Number(timedOut[2]) / 1000,
      ...(stage ? { stage } : {}),
      rest: rest(timedOut),
    }
  }
  const noConfig = NO_LAUNCH_CONFIG.exec(text)
  if (noConfig) return { kind: 'no-launch-config', server: noConfig[1]!, rest: rest(noConfig) }
  const notConnected = NOT_CONNECTED.exec(text) ?? CALL_NOT_CONNECTED.exec(text)
  if (notConnected) {
    return {
      kind: 'not-connected',
      server: notConnected[1]!,
      // The reason a call gives repeats the text itself.
      rest: rest(notConnected).replace(`(${MCP_NOT_CONNECTED}: `, '('),
    }
  }
  return null
}
