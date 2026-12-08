import { createContext, useContext, useMemo, type FC, type ReactNode } from "react";
import { useAssistantState } from "@assistant-ui/react";
import { ArrowDownIcon } from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { HistoryContentWindowContext } from "@/browser/webview/historyContentWindow";
import { firstMessageAfter, useUnseenSince } from "@/browser/webview/sessionReadMarks";
import { cn } from "@/lib/utils";

/**
 * The "New" marker of a session opened with text this client had not seen
 * (F-17): a divider before the first unseen message, and a jump control while
 * the person has not used it yet.
 */

export type NewMessagesMarker = { dividerId: string; index: number; count: number };

/** The first unseen message's id, read by each message slot. */
const NewMessagesDividerContext = createContext<string | null>(null);

export const NewMessagesDividerProvider: FC<{
  dividerId: string | null;
  children: ReactNode;
}> = ({ dividerId, children }) => (
  <NewMessagesDividerContext.Provider value={dividerId}>{children}</NewMessagesDividerContext.Provider>
);

export function useNewMessagesDividerId(): string | null {
  return useContext(NewMessagesDividerContext);
}

/** Where the open session's unseen messages start, and how many there are. */
export function useNewMessagesMarker(sessionId: string | undefined): NewMessagesMarker | null {
  const since = useUnseenSince(sessionId);
  // Counted against the whole conversation where the thread windows what
  // assistant-ui holds; `index` is then a row of that conversation.
  const conversation = useContext(HistoryContentWindowContext)?.messages;
  const index = useAssistantState((s) =>
    since === null ? -1 : firstMessageAfter(conversation ?? s.thread.messages, since),
  );
  const dividerId = useAssistantState((s) =>
    index < 0 ? null : ((conversation ?? s.thread.messages)[index]?.id ?? null),
  );
  const total = useAssistantState((s) => (conversation ?? s.thread.messages).length);
  return useMemo(
    () => (dividerId === null ? null : { dividerId, index, count: total - index }),
    [dividerId, index, total],
  );
}

/** The marker while its pill is shown: until the person jumps to that divider. */
export function pendingNewMessages(
  marker: NewMessagesMarker | null,
  jumpedDividerId: string | null,
): NewMessagesMarker | null {
  return marker && marker.dividerId !== jumpedDividerId ? marker : null;
}

const DIVIDER_SELECTOR = '[data-slot="new-messages-divider"]';

/** Scroll the divider to the top of the viewport. */
export function revealNewMessagesDivider(viewport: HTMLElement | null): void {
  viewport
    ?.querySelector<HTMLElement>(DIVIDER_SELECTOR)
    ?.scrollIntoView({ block: "start", behavior: "instant" });
}

// One wave period, tiled along each rule; drawn in `currentColor` via the mask.
const WAVE_MASK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='6'%3E%3Cpath d='M0 3 Q3 0 6 3 T12 3' fill='none' stroke='black' stroke-width='1.2'/%3E%3C/svg%3E\") repeat-x center / 12px 6px";

const WaveRule: FC = () => (
  <span
    aria-hidden
    className="h-1.5 flex-1 bg-current"
    style={{ mask: WAVE_MASK, WebkitMask: WAVE_MASK }}
  />
);

/** The "New" divider, rendered before the first unseen message. */
export const NewMessagesDivider: FC = () => {
  const t = useT();
  return (
    <div
      role="separator"
      aria-label={t("statusBar.newMessagesDivider")}
      data-slot="new-messages-divider"
      className="mx-auto flex w-full max-w-(--thread-max-width) items-center gap-3 px-2 py-3 text-destructive/50"
    >
      <WaveRule />
      <span className="shrink-0 text-sm text-muted-foreground">{t("statusBar.newMessagesDivider")}</span>
      <WaveRule />
    </div>
  );
};

/** The floating "N new" pill: jumps to the divider. `icon` defaults to a down arrow. */
export const NewMessagesJumpButton: FC<{
  count: number;
  icon?: ReactNode;
  className?: string;
  onJump: () => void;
}> = ({ count, icon, className, onJump }) => {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={t("statusBar.jumpToNewMessages")}
      data-testid="thread-jump-to-new"
      onClick={onJump}
      className={cn(
        "flex items-center gap-2 rounded-full border border-destructive/40 bg-background px-4 py-2 text-sm shadow-sm hover:surface-highlight",
        className,
      )}
    >
      <span aria-hidden className="flex size-4 items-center justify-center text-destructive/70">
        {icon ?? <ArrowDownIcon className="size-4" />}
      </span>
      <span>{t("statusBar.newMessagesCount", { count })}</span>
    </button>
  );
};
