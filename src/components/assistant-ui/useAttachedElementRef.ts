import { useCallback, useRef, type RefCallback, type RefObject } from "react";

/**
 * An element for the effects of its descendants. `attach` goes to the element's
 * `ref`; `elementRef` is the element last attached, and keeps it on detach.
 *
 * The viewport primitive hands React a new ref callback on every render, so each
 * of its commits detaches the element and attaches it again, and the layout
 * effects below it run in between: they must still find the element.
 */
export function useAttachedElementRef<T extends HTMLElement>(): {
  elementRef: RefObject<T | null>;
  attach: RefCallback<T>;
} {
  const elementRef = useRef<T | null>(null);
  const attach = useCallback((element: T | null) => {
    if (element) elementRef.current = element;
  }, []);
  return { elementRef, attach };
}
