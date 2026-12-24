/**
 * Where the call bar stands (F-24): right of the message box on screen, against
 * the bottom edge; above the box when that side has no room; and in the
 * page's bottom corner on a screen with no message box.
 */
import { type CSSProperties, useLayoutEffect, useState } from "react";

export type Box = { left: number; top: number; right: number; bottom: number };

export type CallBarPlace = {
  at: "beside" | "above" | "corner";
  /** From the page's right and bottom edges; "above", from the footer's right and top edges. */
  right: number;
  bottom: number;
  maxWidth: number;
};

/** The room right of the message box that the bar needs to stand there. */
export const CALL_BAR_ROOM = 340;
const BAR_HEIGHT = 40;
const EDGE = 12;
const LIFT = 8;
const MAX_WIDTH = 576;
/** How far the scroll button, or the new-messages one in its place, reaches over the message box. */
const BUTTON_REACH = 48;

/**
 * `thread` is the view of the conversation on screen and `footer` the message box with all
 * that is stacked on it, both in the coordinates of `page`; `greeting`, the
 * line over the box of an empty session.
 */
export function callBarPlace(page: Box, thread: Box | null, footer: Box | null, greeting: Box | null = null): CallBarPlace {
  if (!thread || !footer) {
    return {
      at: "corner",
      right: EDGE,
      bottom: EDGE,
      maxWidth: Math.min(MAX_WIDTH, page.right - page.left - 2 * EDGE),
    };
  }
  const room = thread.right - footer.right - 2 * EDGE;
  if (room >= CALL_BAR_ROOM) {
    return {
      at: "beside",
      right: page.right - thread.right + EDGE,
      bottom: page.bottom - thread.bottom + EDGE,
      maxWidth: Math.min(MAX_WIDTH, room),
    };
  }
  const reach = Math.max(BUTTON_REACH, greeting ? footer.top - greeting.top : 0);
  return {
    at: "above",
    right: 0,
    // Over a message box as tall as the view, the bar stays in the view.
    bottom: Math.min(reach + LIFT, footer.top - thread.top - BAR_HEIGHT - LIFT),
    maxWidth: Math.min(MAX_WIDTH, footer.right - footer.left),
  };
}

// A message box can come and go with no resize to hear of.
const LOOK_AGAIN_MS = 400;

/** The element's box, or null while it is not drawn. */
function drawnBox(element: Element | null | undefined): Box | null {
  const box = element?.getBoundingClientRect();
  return box && box.width > 0 && box.height > 0 ? box : null;
}

type Conversation = { thread: Element; footer: Element; free: Box };

/**
 * The conversation whose message box is in view: the main column's, else a side
 * chat's; `free` is the thread less what a pane over its end covers.
 */
function conversationInView(): Conversation | null {
  const main = document.querySelectorAll('[data-slot="pane-chat-content"] .aui-thread-root');
  const panes = [...document.querySelectorAll("[data-pane-slot]")];
  for (const thread of new Set([...main, ...document.querySelectorAll(".aui-thread-root")])) {
    const box = drawnBox(thread);
    const footer = thread.querySelector(".aui-thread-viewport-footer");
    const prompt = drawnBox(footer);
    if (!box || !footer || !prompt) continue;
    let end = box.right;
    for (const pane of panes) {
      const over = pane.contains(thread) ? null : drawnBox(pane);
      if (over && over.right > prompt.right && over.bottom > prompt.top) end = Math.min(end, over.left);
    }
    if (end < prompt.right) continue;
    return { thread, footer, free: { left: box.left, top: box.top, right: end, bottom: box.bottom } };
  }
  return null;
}

type Seated = CallBarPlace & {
  /** The footer the bar is drawn in while it stands above the message box, so that the box's menus open over it. */
  seat: Element | null;
};

/** The bar's place, kept up while it is `shown`. */
export function useCallBarPlace(shown: boolean): Pick<Seated, "at" | "seat"> & { style: CSSProperties } {
  const [place, setPlace] = useState<Seated>({ at: "corner", right: EDGE, bottom: EDGE, maxWidth: MAX_WIDTH, seat: null });
  useLayoutEffect(() => {
    if (!shown) return;
    let watched: Element[] = [];
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => settle());
    const settle = () => {
      const page = drawnBox(document.querySelector("main[data-mod-shell]") ?? document.documentElement);
      if (!page) return;
      const chat = conversationInView();
      const greeting = chat?.footer.querySelector(".aui-new-session-greeting");
      const stands = callBarPlace(page, chat?.free ?? null, drawnBox(chat?.footer), drawnBox(greeting));
      const next: Seated = { ...stands, seat: stands.at === "above" && chat ? chat.footer : null };
      setPlace((prev) => (Object.entries(next).every(([key, value]) => prev[key as keyof Seated] === value) ? prev : next));
      const now = chat ? [chat.thread, chat.footer] : [];
      if (now.length === watched.length && now.every((element, i) => element === watched[i])) return;
      observer?.disconnect();
      for (const element of now) observer?.observe(element);
      watched = now;
    };
    settle();
    const timer = setInterval(settle, LOOK_AGAIN_MS);
    window.addEventListener("resize", settle);
    return () => {
      observer?.disconnect();
      clearInterval(timer);
      window.removeEventListener("resize", settle);
    };
  }, [shown]);
  const { at, seat, right, bottom, maxWidth } = place;
  return { at, seat, style: { right, bottom: at === "above" ? `calc(100% + ${bottom}px)` : bottom, maxWidth } };
}
