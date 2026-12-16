import * as React from "react";
import type { SavedEnvironmentRow } from "@/browser/bridge/protocol/memory";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memoryEnvironments, memorySessionEnvironmentName } from "@/browser/webview/settings/clients";
import { mayIssue, useCapabilities } from "@/browser/webview/useCan";
import { onEnvironmentSaved } from "./environment-saved-signal";

/** `folders` are those added to the session's project folder. */
export type SessionEnvironmentSummary = { name: string | null; environmentId: string | null; folders: string[] };

/** Shown until the session's own has been read. */
export const NONE: SessionEnvironmentSummary = { name: null, environmentId: null, folders: [] };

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
    let settled = false;
    const take = (next: { name: string | null; environmentId?: string | null; folders?: string[] }) =>
      setSummary({ name: next.name, environmentId: next.environmentId ?? null, folders: next.folders ?? [] });
    // The early answer shows at once; the settled one, which waits for the session's start, has the last word.
    void memorySessionEnvironmentName(bridge, { sessionId, early: true }).then(
      (next) => {
        if (live && !settled) take(next);
      },
      () => {},
    );
    void memorySessionEnvironmentName(bridge, { sessionId }).then(
      (next) => {
        settled = true;
        if (live) take(next);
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

/** The saved environments, read each time `active` turns on or `readAgain` changes; empty without the grant or on a failed read. */
export function useSavedEnvironments(active: boolean, readAgain?: unknown): SavedEnvironmentRow[] {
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
  }, [active, mayRead, bridge, readAgain]);
  return rows;
}
