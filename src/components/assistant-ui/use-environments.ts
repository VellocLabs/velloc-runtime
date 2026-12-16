import * as React from "react";
import type { SavedEnvironmentRow } from "@/browser/bridge/protocol/memory";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memoryEnvironments, memorySessionEnvironmentName } from "@/browser/webview/settings/clients";
import { mayIssue, useCapabilities } from "@/browser/webview/useCan";
import { onEnvironmentSaved } from "./environment-saved-signal";

export type SessionEnvironmentSummary = { name: string | null; environmentId: string | null };

const NONE: SessionEnvironmentSummary = { name: null, environmentId: null };

/**
 * The name and saved environment of a session's environment (F-9), read again
 * when its folder changes or a save names it. Nothing is read without the
 * grant, or while it is pending.
 */
export function useSessionEnvironmentSummary(
  sessionId: string | null,
  projectRoot: string | undefined,
  /** A change of this value reads the summary again. */
  readAgain?: unknown,
): SessionEnvironmentSummary {
  const bridge = useSettingsBridge();
  const mayRead = mayIssue(useCapabilities(), "memory", "sessionEnvironmentName");
  const [summary, setSummary] = React.useState(NONE);
  const [generation, setGeneration] = React.useState(0);

  React.useEffect(() => {
    setSummary(NONE);
  }, [sessionId, projectRoot]);

  React.useEffect(() => {
    if (!mayRead || !bridge || !sessionId || !projectRoot) return;
    let live = true;
    void memorySessionEnvironmentName(bridge, { sessionId }).then(
      (next) => {
        if (live) setSummary({ name: next.name, environmentId: next.environmentId ?? null });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [mayRead, bridge, sessionId, projectRoot, generation, readAgain]);

  React.useEffect(() => {
    if (!sessionId) return;
    return onEnvironmentSaved((saved) => {
      if (saved === sessionId) setGeneration((n) => n + 1);
    });
  }, [sessionId]);

  return summary;
}

/** The saved environments, read each time `active` turns on; empty without the grant or on a failed read. */
export function useSavedEnvironments(active: boolean): SavedEnvironmentRow[] {
  const bridge = useSettingsBridge();
  const mayRead = mayIssue(useCapabilities(), "memory", "environments");
  const [rows, setRows] = React.useState<SavedEnvironmentRow[]>([]);
  React.useEffect(() => {
    if (!active || !mayRead || !bridge) return;
    let live = true;
    void memoryEnvironments(bridge).then(
      (next) => {
        if (live) setRows(next.environments ?? []);
      },
      () => {
        if (live) setRows([]);
      },
    );
    return () => {
      live = false;
    };
  }, [active, mayRead, bridge]);
  return rows;
}
