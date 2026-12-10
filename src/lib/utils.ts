import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The type-scale utilities `globals.css` declares in `@theme`, registered so
 * tailwind-merge files `text-<x>` as a font size, not a colour. Must list every
 * `@theme` size name.
 */
export const CUSTOM_FONT_SIZE_NAMES = [
  "prose",
  "body",
  "caption",
  "code",
  "composer",
  "sidebar-row",
  "sidebar-label",
] as const;

const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: [...CUSTOM_FONT_SIZE_NAMES] },
    // `globals.css` `@utility` fills that replace a `bg-*` colour.
    classGroups: { "bg-color": ["surface-highlight", "surface-highlight-40"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
