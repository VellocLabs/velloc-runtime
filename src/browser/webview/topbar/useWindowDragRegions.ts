import * as React from "react";

import type { WindowDragRect } from "../../bridge/protocol/ui";

/**
 * Reports the topbar's window-drag map to the host (`ui.setWindowDragRegions`): the
 * whole header drags, minus every `data-app-region="no-drag"` element and every open
 * dialog, which may lie over it. Coords are guest-viewport CSS px. Recomputes on
 * relayout, coalesced and de-duped; clears on unmount.
 */

const NO_DRAG_SELECTOR = '[data-app-region="no-drag"]';
const DIALOG_SELECTOR = '[data-slot="dialog-content"]';

function toRect(el: Element, draggable: boolean): WindowDragRect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
    draggable,
  };
}

/**
 * Builds the window-drag map from the header element: the whole bar is one
 * `draggable: true` rect; every `data-app-region="no-drag"` descendant is a
 * `draggable: false` rect the host subtracts, and so is each of `dialogs` that
 * reaches over the bar. Zero-size elements are skipped.
 * Exported for unit testing. */
export function computeRegions(
  header: HTMLElement,
  dialogs: Iterable<Element> = [],
): WindowDragRect[] {
  const bar = toRect(header, true);
  if (!bar) return [];
  const regions: WindowDragRect[] = [bar];
  for (const el of header.querySelectorAll(NO_DRAG_SELECTOR)) {
    const hole = toRect(el, false);
    if (hole) regions.push(hole);
  }
  for (const el of dialogs) {
    const hole = toRect(el, false);
    if (hole && hole.y < bar.y + bar.height && hole.y + hole.height > bar.y) regions.push(hole);
  }
  return regions;
}

/** Dialogs are portaled to the body, outside the header. */
function openDialogs(): Iterable<Element> {
  return document.querySelectorAll(DIALOG_SELECTOR);
}

export function useWindowDragRegions(
  ref: React.RefObject<HTMLElement | null>,
  onChange: ((regions: WindowDragRect[]) => void) | undefined,
): void {
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  // Dropping `onChange` (a hidden bar) clears the host map; restoring it reports afresh.
  const active = onChange !== undefined;

  React.useEffect(() => {
    const header = ref.current;
    const reportedTo = onChangeRef.current;
    if (!header || !reportedTo) return;

    let rafId: number | null = null;
    let lastJson = "";

    const flush = () => {
      rafId = null;
      const regions = computeRegions(header, openDialogs());
      const json = JSON.stringify(regions);
      if (json === lastJson) return;
      lastJson = json;
      onChangeRef.current?.(regions);
    };
    const schedule = () => {
      if (rafId === null) rafId = requestAnimationFrame(flush);
    };

    const ro = new ResizeObserver(schedule);
    const observeAll = () => {
      ro.disconnect();
      ro.observe(header);
      for (const el of header.querySelectorAll(NO_DRAG_SELECTOR)) ro.observe(el);
      for (const el of openDialogs()) ro.observe(el);
    };
    observeAll();

    // Controls appearing/disappearing (e.g. the agent-zone globe) or the model
    // name changing width: re-bind RO targets and recompute.
    const remeasure = () => {
      observeAll();
      schedule();
    };
    const mo = new MutationObserver(remeasure);
    mo.observe(header, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });

    // Dialogs coming and going.
    const portals = new MutationObserver(remeasure);
    portals.observe(document.body, { childList: true });
    // A dialog zooms in, and a ResizeObserver does not see a transform end.
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target instanceof Element && event.target.matches(DIALOG_SELECTOR)) schedule();
    };
    document.addEventListener("animationend", onAnimationEnd);

    window.addEventListener("resize", schedule);
    schedule();

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      portals.disconnect();
      document.removeEventListener("animationend", onAnimationEnd);
      window.removeEventListener("resize", schedule);
      // Clear the host map so a stale region can't keep eating clicks.
      (onChangeRef.current ?? reportedTo)([]);
    };
  }, [ref, active]);
}
