import { type RefObject, useLayoutEffect } from "react";

/** Space kept between an upward menu and the top of the viewport, in px. */
export const MENU_VIEWPORT_MARGIN = 8;

/**
 * Caps an upward-opening (`bottom-full`) menu to the room between its
 * positioned parent's top edge and the viewport top, so a long menu scrolls
 * instead of being clipped. Contract: `menuRef` is the menu element, its
 * `offsetParent` is the anchor; `cap` (px) is an optional upper bound.
 * Writes `style.maxHeight` and `overflowY`; recomputes on window resize and
 * whenever the anchor or the page body changes size.
 */
export function useMenuRoomAbove(
  menuRef: RefObject<HTMLElement | null>,
  open: boolean,
  cap?: number,
): void {
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const menu = menuRef.current;
      if (!menu) return;
      const anchor = (menu.offsetParent as HTMLElement | null) ?? menu.parentElement;
      if (!anchor) return;
      const gap = parseFloat(getComputedStyle(menu).marginBottom) || 0;
      const room = Math.max(0, anchor.getBoundingClientRect().top - gap - MENU_VIEWPORT_MARGIN);
      menu.style.maxHeight = `${cap === undefined ? room : Math.min(cap, room)}px`;
      menu.style.overflowY = "auto";
    };
    fit();
    window.addEventListener("resize", fit);
    const anchor = menuRef.current?.offsetParent ?? menuRef.current?.parentElement;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (anchor) observer?.observe(anchor);
    observer?.observe(document.body);
    return () => {
      window.removeEventListener("resize", fit);
      observer?.disconnect();
    };
  }, [menuRef, open, cap]);
}
