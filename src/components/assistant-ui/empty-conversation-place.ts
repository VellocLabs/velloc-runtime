/**
 * Where the greeting, the message box and what stands under them are while the
 * conversation is empty (F-17): as one group in the middle of the view.
 */
import { type RefCallback, type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/** The least room over the group, which also shows when it is taller than the view. */
const TOP_ROOM = 16;
/** How long the group waits, unseen, for what will stand under it. */
const WAIT_MS = 5000;
/** The id a thread without state goes by. */
const NO_SESSION = "pending";

/** The group's distance from the top of the view: centred, or at the top when it is too tall. */
export const groupTop = (viewHeight: number, groupHeight: number): number =>
  Math.max(TOP_ROOM, Math.round((viewHeight - groupHeight) / 2));

/** The bottom of the last thing drawn in the group's own flow; the footer's padding is no part of it. */
function drawnBottom(group: HTMLElement): number {
  for (const child of [...group.children].reverse()) {
    const box = child.getBoundingClientRect();
    if (box.height > 0 && getComputedStyle(child).position !== "absolute") return box.bottom;
  }
  return group.getBoundingClientRect().bottom;
}

type Seat = {
  /** The view's size the place was taken for. */
  view: string;
  /** The message box at its smallest there: text and files let it grow downwards, and the greeting stays. */
  box: number;
  top: number;
  /** All that belongs to the group was known at some time. */
  wasKnown: boolean;
  /** Held because the group was seen before that. */
  heldTop: number | null;
};

/**
 * Seats the footer of an empty conversation. While `isKnown` is false the group
 * is not drawn, for five seconds at most; seen after that, it keeps its place, and
 * what comes later is added under it. Once seen it is not hidden again, and
 * stays where it is while something is read anew.
 */
export function useEmptyConversationPlace({ viewportRef, isEmpty, isKnown, sessionId }: {
  viewportRef: RefObject<HTMLElement | null>;
  isEmpty: boolean;
  isKnown: boolean;
  sessionId: string | undefined;
}): { attach: RefCallback<HTMLDivElement>; isHidden: boolean } {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element) groupRef.current = element;
  }, []);
  const seat = useRef<Seat | null>(null);
  const [seenFor, setSeenFor] = useState<string | null>(null);
  // The session has no state, and so no id, for a moment while it is opened anew.
  const named = useRef("");
  if (sessionId && sessionId !== NO_SESSION) named.current = sessionId;
  const key = named.current;
  const isHidden = isEmpty && !isKnown && seenFor !== key;

  // Kept while the session is opened anew, as for a chosen folder: its conversation is not on the page then.
  useLayoutEffect(() => {
    seat.current = null;
  }, [key]);
  useLayoutEffect(() => {
    if (!isHidden) return;
    const timer = setTimeout(() => setSeenFor(key), WAIT_MS);
    return () => clearTimeout(timer);
  }, [isHidden, key]);

  const place = useCallback(() => {
    const viewport = viewportRef.current;
    const group = groupRef.current;
    if (!group) return;
    if (!isEmpty) {
      group.style.marginTop = "";
      if (seat.current) seat.current.heldTop = null;
      return;
    }
    // Not on screen: it is placed when it comes back.
    if (!viewport || viewport.clientHeight === 0) return;
    if (!isHidden) setSeenFor(key);
    const box = group.querySelector<HTMLElement>(".aui-composer-root")?.offsetHeight ?? 0;
    // The outer size: a scrollbar that comes with a long message is no change of the view.
    const view = `${viewport.offsetWidth}x${viewport.offsetHeight}`;
    const last = seat.current?.view === view ? seat.current : null;
    const now: Seat = {
      view,
      box: Math.min(last?.box ?? box, box),
      top: last?.top ?? 0,
      wasKnown: isKnown || (seat.current?.wasKnown ?? false),
      heldTop: last?.heldTop ?? null,
    };
    seat.current = now;
    const height = drawnBottom(group) - group.getBoundingClientRect().top - (box - now.box);
    const isReadAnew = !isKnown && now.wasKnown && last !== null;
    const top = now.heldTop ?? (isReadAnew ? last.top : groupTop(viewport.clientHeight, height));
    now.top = top;
    if (!isKnown && !isHidden && !now.wasKnown) now.heldTop = top;
    const above = group.offsetTop - (parseFloat(group.style.marginTop) || 0);
    group.style.marginTop = `${top - above}px`;
    // A soft keyboard or a small window takes room from under the box that is typed in.
    const input = document.activeElement;
    if (!last && input instanceof HTMLElement && group.contains(input)) {
      const seen = viewport.getBoundingClientRect();
      const typed = (input.closest(".aui-composer-root") ?? input).getBoundingClientRect();
      if (typed.bottom > seen.bottom) viewport.scrollTop += Math.min(typed.bottom - seen.bottom, typed.top - seen.top);
    }
  }, [viewportRef, isEmpty, isKnown, isHidden, key]);

  useLayoutEffect(place);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const group = groupRef.current;
    if (!isEmpty || !viewport || !group || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(place);
    sizes.observe(viewport);
    sizes.observe(group);
    return () => sizes.disconnect();
  }, [viewportRef, isEmpty, place]);

  return { attach, isHidden };
}
