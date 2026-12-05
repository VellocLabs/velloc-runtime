/**
 * A click on the bare backdrop of a mod theme's scene (F-25 `ui.pointer`):
 * whether a click landed where nothing of the app covers the backdrop, and
 * where on it. Pure but for reading the page's computed styles.
 */

/** What a person presses, types in or reads as a drawing: it covers the backdrop. */
const COVERING =
  "a,button,input,textarea,select,summary,label,img,svg,canvas,video,iframe,[contenteditable]," +
  "[role=button],[role=link],[role=menuitem],[role=tab],[role=dialog],[data-mod-tree]";

/** A color with no alpha written after a slash or as a fourth number. */
const ZERO_ALPHA = /(?:\/|^(?:rgba|hsla)\([^,]*,[^,]*,[^,]*,)\s*0(?:\.0+)?%?\s*\)$/;

function paintsNothing(color: string): boolean {
  return color === "" || color === "transparent" || ZERO_ALPHA.test(color);
}

/** Whether `element` paints over what lies behind it: a fill, a picture or a frost. */
function covers(element: HTMLElement): boolean {
  if (element.matches(COVERING)) return true;
  const style = getComputedStyle(element);
  if (!paintsNothing(style.backgroundColor)) return true;
  if (style.backgroundImage !== "" && style.backgroundImage !== "none") return true;
  const frost = style.getPropertyValue("backdrop-filter");
  return frost !== "" && frost !== "none";
}

function holdsWords(element: HTMLElement): boolean {
  return Array.from(element.childNodes).some((child) => child.nodeType === 3 && (child.textContent ?? "").trim() !== "");
}

/** A place from one edge (0) to the other (1), in steps of 1/64. */
function step(value: number): number {
  return Math.round(value * 64) / 64;
}

/**
 * Whether what `target` is on is the bare backdrop: neither a control nor a
 * fill nor the words it holds, all the way up to `carrier`. `ui.pointer`'s
 * test and a Shader pointer's `over`.
 */
export function overBareBackdrop(target: EventTarget | null, carrier: HTMLElement): boolean {
  if (!(target instanceof HTMLElement) || !carrier.contains(target)) return false;
  if (target !== carrier && holdsWords(target)) return false;
  for (let element: HTMLElement | null = target; element && element !== carrier; element = element.parentElement) {
    if (covers(element)) return false;
  }
  return true;
}

/**
 * Where on `backdrop` a click landed, from its left and top edge (0) to its
 * right and bottom (1); undefined when the click is not one on the bare
 * backdrop. `carrier` is the element the backdrop lies behind. A click counts
 * when it is the main button's, selected no text, and neither its target nor
 * anything between the target and the carrier is a control, holds the words
 * clicked, or paints over the backdrop.
 */
export function backdropClickPlace(
  event: Pick<MouseEvent, "button" | "defaultPrevented" | "target" | "clientX" | "clientY">,
  backdrop: HTMLElement,
  carrier: HTMLElement,
): { x: number; y: number } | undefined {
  if (event.button !== 0 || event.defaultPrevented) return undefined;
  const target = event.target;
  if (typeof window.getSelection === "function" && window.getSelection()?.isCollapsed === false) return undefined;
  if (!overBareBackdrop(target, carrier)) return undefined;
  const box = backdrop.getBoundingClientRect();
  if (!(box.width > 0) || !(box.height > 0)) return undefined;
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return undefined;
  return { x: step(x), y: step(y) };
}
