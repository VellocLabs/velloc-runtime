import { createContext, useContext, useEffect, useMemo, useRef, type FC, type ReactNode } from "react";
import { useAssistantState } from "@assistant-ui/react";
import { ArrowDownIcon } from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { firstMessageAfter, useUnseenSince } from "@/browser/webview/sessionReadMarks";
import { cn } from "@/lib/utils";

/**
 * The "New" marker of a session opened with text this client had not seen
 * (F-17): a divider before the first unseen message, and a jump control while
 * that divider is below the viewport.
 */

export type NewMessagesMarker = { dividerId: string; index: number; count: number };

type DividerSlot = {
  /** The first unseen message's id, read by each message slot. */
  dividerId: string | null;
  /** The divider reports whether it sits below the viewport's visible area. */
  onBelowChange: (below: boolean) => void;
};

const NO_DIVIDER: DividerSlot = { dividerId: null, onBelowChange: () => {} };
const NewMessagesDividerContext = createContext<DividerSlot>(NO_DIVIDER);

export const NewMessagesDividerProvider: FC<{
  dividerId: string | null;
  onBelowChange: (below: boolean) => void;
  children: ReactNode;
}> = ({ dividerId, onBelowChange, children }) => {
  const value = useMemo(() => ({ dividerId, onBelowChange }), [dividerId, onBelowChange]);
  return <NewMessagesDividerContext.Provider value={value}>{children}</NewMessagesDividerContext.Provider>;
};

export function useNewMessagesDividerId(): string | null {
  return useContext(NewMessagesDividerContext).dividerId;
}

/** Where the open session's unseen messages start, and how many there are. */
export function useNewMessagesMarker(sessionId: string | undefined): NewMessagesMarker | null {
  const since = useUnseenSince(sessionId);
  const index = useAssistantState((s) =>
    since === null ? -1 : firstMessageAfter(s.thread.messages, since),
  );
  const dividerId = useAssistantState((s) =>
    index < 0 ? null : (s.thread.messages[index]?.id ?? null),
  );
  const total = useAssistantState((s) => s.thread.messages.length);
  return useMemo(
    () => (dividerId === null ? null : { dividerId, index, count: total - index }),
    [dividerId, index, total],
  );
}

const DIVIDER_SELECTOR = '[data-slot="new-messages-divider"]';
const VIEWPORT_SELECTOR = ".aui-thread-viewport";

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
  const { onBelowChange } = useContext(NewMessagesDividerContext);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = ref.current;
    const root = element?.closest<HTMLElement>(VIEWPORT_SELECTOR) ?? null;
    if (!element || !root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const bottom = entry.rootBounds?.bottom ?? root.getBoundingClientRect().bottom;
        onBelowChange(!entry.isIntersecting && entry.boundingClientRect.top >= bottom);
      },
      { root },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      onBelowChange(false);
    };
  }, [onBelowChange]);
  return (
    <div
      ref={ref}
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
