import type { TranslateFn } from "@/browser/webview/i18n/translate";
import { readMcpServerError, type McpConnectStage } from "../../mcp/serverErrorText";
import { readMcpToolTimeout } from "../../mcp/toolTimeoutText";

const TIMED_OUT_KEYS = {
  "asking the host for its working directory": "mcp.connectTimedOutFolder",
  "loading the MCP client": "mcp.connectTimedOutClient",
  "starting the server and initializing": "mcp.connectTimedOutStart",
} as const satisfies Record<McpConnectStage, string>;

/** Why an MCP server did not connect (F-10) as the person reads it: an error
 *  the runtime writes in English becomes its catalog entry, with what the
 *  server wrote behind it; any other text is shown as it came. */
export function mcpServerErrorDisplayText(t: TranslateFn, text: string): string {
  const error = readMcpServerError(text);
  if (!error) return text;
  const { server, rest } = error;
  switch (error.kind) {
    case "connect-timeout":
      return t(error.stage ? TIMED_OUT_KEYS[error.stage] : "mcp.connectTimedOut", { server, seconds: error.seconds }) + rest;
    case "no-launch-config":
      return t("mcp.noLaunchConfig", { server }) + rest;
    case "not-connected":
      return t("mcp.notConnected", { server }) + rest;
  }
}

/**
 * A tool error as the person reads it: an error the runtime writes in
 * English for the model and the card knows (an MCP tool call that timed out,
 * or whose server did not connect, F-10) becomes its catalog entry; any other text is shown as it came.
 */
export function toolErrorDisplayText(t: TranslateFn, text: string): string {
  const timeout = readMcpToolTimeout(text);
  if (timeout) {
    return t("mcp.toolTimedOut", {
      server: timeout.server,
      tool: timeout.tool,
      seconds: timeout.seconds,
    });
  }
  return mcpServerErrorDisplayText(t, text);
}

/** A tool result as the card draws it: the result of a call that failed
 *  (`isError`) goes through `toolErrorDisplayText` when it is text. */
export function toolResultDisplayValue(t: TranslateFn, value: unknown, isError: boolean | undefined): unknown {
  return isError === true && typeof value === "string" ? toolErrorDisplayText(t, value) : value;
}
