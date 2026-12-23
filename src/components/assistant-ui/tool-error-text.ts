import type { TranslateFn } from "@/browser/webview/i18n/translate";
import { readMcpToolTimeout } from "../../mcp/toolTimeoutText";

/**
 * A tool error as the person reads it: an error the runtime writes in
 * English for the model and the card knows (an MCP tool call that timed out,
 * F-10) becomes its catalog entry; any other text is shown as it came.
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
  return text;
}

/** A tool result as the card draws it: the result of a call that failed
 *  (`isError`) goes through `toolErrorDisplayText` when it is text. */
export function toolResultDisplayValue(t: TranslateFn, value: unknown, isError: boolean | undefined): unknown {
  return isError === true && typeof value === "string" ? toolErrorDisplayText(t, value) : value;
}
