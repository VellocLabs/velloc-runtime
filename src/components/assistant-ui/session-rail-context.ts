import * as React from "react";
import type { ContextPanelFigures } from "@/engine/contextPanel";
import type { RuntimeConnection } from "@/browser/runtimeClient/RuntimeConnection";
import type { InAppSettingsSection } from "@/browser/webview/AssistantUiThreadProps";

/**
 * What the session rail's Environment card (F-9) and the composer context
 * popover's breakdown (F-3) read for one thread. `started` gates both: they
 * appear once the first message is sent.
 */
export type SessionRail = {
  sessionId: string | null;
  started: boolean;
  projectRoot?: string;
  branch?: string;
  /** Changes whenever the window may have changed (a turn ended, the model or threshold moved). */
  refreshKey: string;
  loadContextPanel?: () => Promise<ContextPanelFigures | null>;
  openSettings?: (section: InAppSettingsSection) => void;
  runtimeConnection?: () => Promise<RuntimeConnection>;
  /** The host's folder picker; absent where the page may not raise it. */
  pickFolder?: () => Promise<string | null>;
};

export const SessionRailContext = React.createContext<SessionRail | null>(null);

export function useSessionRail(): SessionRail | null {
  return React.useContext(SessionRailContext);
}

/** Security: true on a remote client page. Remote access manages the desktop's
 *  own listener, so a remote page never offers its switch (F-24). */
export const RemoteClientPageContext = React.createContext(false);
