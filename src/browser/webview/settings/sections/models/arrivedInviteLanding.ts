/**
 * Contract: where the Models page goes for an invite link that was opened
 * (F-47): once per invite, when the page's lists are loaded. Unsaved edits of
 * a provider are asked about first; the invite is shown once they are saved or
 * gone. The title of the page it goes to gets the focus, so that a press of
 * Enter uses nothing up.
 */
import * as React from "react";

import { inviteDestination, type ArrivedInvite, type InviteDestination } from "../../../sharedProviders/arrivingInvite";

export type ShownInvite = { invite: ArrivedInvite; to: InviteDestination };

export function useArrivedInviteLanding(args: {
  invite: ArrivedInvite | null;
  ready: boolean;
  unsavedEdits: boolean;
  isListed: (id: string) => boolean;
  askToLeave: () => void;
  go: (to: InviteDestination) => void;
}) {
  const [shown, setShown] = React.useState<ShownInvite | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const handled = React.useRef<ArrivedInvite | null>(null);
  const asked = React.useRef<ArrivedInvite | null>(null);
  const latest = React.useRef(args);
  latest.current = args;
  const { invite, ready, unsavedEdits } = args;
  React.useEffect(() => {
    if (!invite || !ready || handled.current === invite) return;
    if (unsavedEdits) {
      if (asked.current !== invite) latest.current.askToLeave();
      asked.current = invite;
      return;
    }
    handled.current = invite;
    const to = inviteDestination(invite.preview, latest.current.isListed);
    latest.current.go(to);
    setShown({ invite, to });
  }, [invite, ready, unsavedEdits]);
  React.useEffect(() => {
    if (shown && !(shown.to.page === "provider" && shown.to.replace)) titleRef.current?.focus();
  }, [shown]);
  const clear = React.useCallback(() => setShown(null), []);
  /** The same invite, on the page that adds it as a provider of its own. */
  const addSeparately = React.useCallback(
    () => setShown((before) => before && { ...before, to: { page: "add" } }),
    [],
  );
  return { shown, titleRef, clear, addSeparately };
}
