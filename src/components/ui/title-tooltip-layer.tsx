import * as React from "react";
import { createPortal } from "react-dom";

/**
 * Draws every native `title=` tooltip in the shared tooltip style (F-22).
 *
 * Contract: mount once near the app root. While an element with a non-empty
 * `title` is hovered or keyboard-focused, its title moves to `data-nexus-title`
 * so the native tooltip never shows, and one portaled tooltip shows the text.
 * The attribute is restored on leave, blur, a press, Escape, a scroll of the
 * document or a container holding the element, unmount, and when the element
 * leaves the document. `<webview>` and `<iframe>` are skipped.
 */

export const TITLE_TOOLTIP_DELAY_MS = 300;
/** A second tooltip within this window of the last one opens at once. */
const WARM_WINDOW_MS = 300;
const GAP_PX = 6;
const EDGE_PX = 4;
const PARKED_ATTR = "data-nexus-title";
/** Marks an aria-label the layer added so the parked title still names the element. */
const LABEL_MARK_ATTR = "data-nexus-title-label";

type Shown = { el: Element; text: string };

function titledAncestor(start: EventTarget | null): Element | null {
  let el = start instanceof Element ? start : null;
  while (el) {
    const tag = el.tagName;
    if (tag === "WEBVIEW" || tag === "IFRAME") return null;
    if (el.hasAttribute(PARKED_ATTR)) return el;
    const t = el.getAttribute("title");
    if (t && t.trim()) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Moves the title to PARKED_ATTR; a title set again while parked replaces the
 * parked text. An element named only by its title keeps that name through a
 * temporary aria-label.
 */
function park(el: Element): string {
  const fresh = el.getAttribute("title");
  if (fresh === null) return el.getAttribute(PARKED_ATTR) ?? "";
  el.setAttribute(PARKED_ATTR, fresh);
  el.removeAttribute("title");
  const marked = el.hasAttribute(LABEL_MARK_ATTR);
  const named =
    (el.hasAttribute("aria-label") && !marked) ||
    el.hasAttribute("aria-labelledby") ||
    (el.textContent ?? "").trim() !== "";
  if (!named) {
    el.setAttribute("aria-label", fresh);
    el.setAttribute(LABEL_MARK_ATTR, "");
  }
  return fresh;
}

function restore(el: Element) {
  const parked = el.getAttribute(PARKED_ATTR);
  if (parked === null) return;
  el.removeAttribute(PARKED_ATTR);
  if (el.hasAttribute(LABEL_MARK_ATTR)) {
    el.removeAttribute(LABEL_MARK_ATTR);
    el.removeAttribute("aria-label");
  }
  // A title the app set while parked wins over the parked copy.
  if (!el.hasAttribute("title")) el.setAttribute("title", parked);
}

export function TitleTooltipLayer() {
  const [shown, setShown] = React.useState<Shown | null>(null);
  const activeRef = React.useRef<Element | null>(null);
  const timerRef = React.useRef<number | undefined>(undefined);
  const lastHideRef = React.useRef(0);
  /** True between a pointer press and the next key press: focus then came from the pointer. */
  const pointerFocusRef = React.useRef(false);
  const shownTextRef = React.useRef("");

  React.useEffect(() => {
    const doc = document;
    let observer: MutationObserver | null = null;

    const clearTimer = () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    };

    const release = () => {
      clearTimer();
      observer?.disconnect();
      observer = null;
      const el = activeRef.current;
      activeRef.current = null;
      if (el) {
        restore(el);
        lastHideRef.current = Date.now();
      }
      setShown(null);
    };

    const engage = (el: Element) => {
      if (activeRef.current === el) return;
      release();
      activeRef.current = el;
      const text = park(el);
      observer = new MutationObserver(() => {
        const active = activeRef.current;
        if (!active) return;
        if (!active.isConnected) {
          release();
          return;
        }
        if (active.hasAttribute("title")) {
          const next = park(active);
          setShown((cur) => (cur && cur.el === active ? { el: active, text: next } : cur));
          shownTextRef.current = next;
        }
      });
      observer.observe(doc.body, { childList: true, subtree: true });
      observer.observe(el, { attributes: true, attributeFilter: ["title"] });
      const warm = Date.now() - lastHideRef.current < WARM_WINDOW_MS;
      shownTextRef.current = text;
      const show = () => {
        timerRef.current = undefined;
        if (activeRef.current === el) setShown({ el, text: shownTextRef.current });
      };
      if (warm) show();
      else timerRef.current = window.setTimeout(show, TITLE_TOOLTIP_DELAY_MS);
    };

    const onOver = (e: Event) => {
      const el = titledAncestor(e.target);
      if (el) engage(el);
      else if (activeRef.current) release();
    };
    const onOut = (e: Event) => {
      const active = activeRef.current;
      if (!active) return;
      const to = (e as MouseEvent).relatedTarget;
      if (to instanceof Node && active.contains(to)) {
        // Moving onto a nested titled child is handled by its pointerover.
        return;
      }
      release();
    };
    const onFocusIn = (e: Event) => {
      if (pointerFocusRef.current) return;
      const t = e.target;
      if (t instanceof Element && (t.hasAttribute("title") || t.hasAttribute(PARKED_ATTR))) {
        const el = titledAncestor(t);
        if (el === t) engage(el);
      }
    };
    const onFocusOut = (e: Event) => {
      if (activeRef.current && e.target === activeRef.current) release();
    };
    const onKey = (e: KeyboardEvent) => {
      pointerFocusRef.current = false;
      if (e.key === "Escape" && activeRef.current) release();
    };
    const onPointerDown = () => {
      pointerFocusRef.current = true;
      release();
    };
    const onScroll = (e: Event) => {
      const active = activeRef.current;
      if (!active) return;
      const t = e.target;
      if (t instanceof Node && t !== doc && !t.contains(active)) return;
      release();
    };

    doc.addEventListener("pointerover", onOver, true);
    doc.addEventListener("pointerout", onOut, true);
    doc.addEventListener("focusin", onFocusIn, true);
    doc.addEventListener("focusout", onFocusOut, true);
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", release);
    return () => {
      doc.removeEventListener("pointerover", onOver, true);
      doc.removeEventListener("pointerout", onOut, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("focusout", onFocusOut, true);
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", release);
      release();
    };
  }, []);

  if (!shown) return null;
  return createPortal(<TitleTooltipBubble anchor={shown.el} text={shown.text} />, document.body);
}

function TitleTooltipBubble({ anchor, text }: { anchor: Element; text: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ left: number; top: number; side: "top" | "bottom"; arrowX: number } | null>(null);

  React.useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const a = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const side: "top" | "bottom" = a.top - h - GAP_PX >= EDGE_PX || a.bottom + h + GAP_PX > vh ? "top" : "bottom";
    const center = a.left + a.width / 2;
    const left = Math.max(EDGE_PX, Math.min(center - w / 2, vw - w - EDGE_PX));
    const top = side === "top" ? a.top - h - GAP_PX : a.bottom + GAP_PX;
    setPos({ left, top, side, arrowX: Math.max(8, Math.min(center - left, w - 8)) });
  }, [anchor, text]);

  return (
    <div
      ref={ref}
      role="tooltip"
      data-slot="tooltip-content"
      data-side={pos?.side ?? "top"}
      style={{
        position: "fixed",
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? "visible" : "hidden",
        pointerEvents: "none",
      }}
      className="fade-in-0 zoom-in-95 z-50 w-fit max-w-80 animate-in whitespace-pre-line text-balance break-words rounded-md bg-tooltip px-3 py-1.5 text-tooltip-foreground text-xs [--muted-foreground:var(--tooltip-muted-foreground)]"
    >
      {text}
      <span
        aria-hidden
        className="absolute z-50 size-2.5 rotate-45 rounded-[2px] bg-tooltip"
        style={{
          left: (pos?.arrowX ?? 0) - 5,
          ...(pos?.side === "bottom" ? { top: -4 } : { bottom: -4 }),
        }}
      />
    </div>
  );
}
