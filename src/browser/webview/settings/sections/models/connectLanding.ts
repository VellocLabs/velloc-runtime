/**
 * How the Models page serves a session that lacks a model (F-17): it opens on
 * the way the person chose there, and reports how the connection stands, so
 * that the window returns to the session once a model is usable.
 * Contract: opening is navigation alone; it adds and changes no provider, but
 * that the form of one on this computer asks it, and adds it once it answers.
 */
import * as React from "react";

import type { BrowserLlmProvider } from "../../../../bridge/protocol/nexus_llm";
import { connectLanded, noteChecking, noteKeyRejected, noteProven, useConnectModel, type ConnectWay } from "../../../connectModel";

/** Whether the provider said the key is not one of its own. A key it knows but keeps from the check may still chat. */
export const isKeyRejection = (code: string | null | undefined): boolean => code === "auth_unauthorized";

export type ConnectLandingActions = {
  edit: (id: string) => void;
  /** Opens the add menu with the group of `way`, if any, pointed out. */
  menu: (way: ConnectWay | null) => void;
};

/** Opens the page where a session's connect request asks, once the lists are loaded. */
export function useConnectLanding(
  ready: boolean,
  providers: readonly BrowserLlmProvider[],
  actions: React.RefObject<ConnectLandingActions | null>,
): void {
  const { request } = useConnectModel();
  const latest = React.useRef(providers);
  latest.current = providers;
  React.useEffect(() => {
    const act = actions.current;
    if (!request || !ready || !act) return;
    connectLanded();
    const { way, providerId } = request;
    if (providerId !== undefined && latest.current.some((provider) => provider.id === providerId)) act.edit(providerId);
    else act.menu(way);
  }, [request, ready, actions]);
}

/** Tells the session how the open provider's connection stands. `failure`: the last check's error code. */
export function useConnectReport(providerId: string, isChecking: boolean, failure: string | null): void {
  // A provider whose check failed may be listed: only another, or its next check, ends the visit.
  const open = React.useRef(providerId);
  open.current = providerId;
  // The person may open another before the answer comes.
  const checked = React.useRef("");
  // Not run for a change of provider alone, whose first render still holds the last one's failure.
  React.useEffect(() => {
    noteChecking(isChecking);
    if (isChecking) checked.current ||= open.current;
    const answered = checked.current || open.current;
    if (!isChecking) checked.current = "";
    if (!answered) return;
    if (isChecking) {
      noteKeyRejected(null);
      noteProven(answered, true);
    } else if (failure !== null) {
      noteProven(answered, false);
      if (isKeyRejection(failure)) noteKeyRejected(answered);
    }
  }, [isChecking, failure]);
  // Left before the answer: what is listed by then is not known to work.
  React.useEffect(() => () => {
    noteChecking(false);
    if (checked.current) noteProven(checked.current, false);
  }, []);
}
