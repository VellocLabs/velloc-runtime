/**
 * The style vocabulary of a mod render tree (F-25): cell and row measures,
 * the spacing steps, text sizes and weights, palette words and theme colours,
 * and the CSS a `Box` or `Text` node draws with.
 */
import type * as React from "react";
import type { Node } from "./mod-render";

/** One drawn cell down: the line height the container draws with. */
export const ROW = "1.5em";
function cells(value: unknown): string | undefined {
  if (typeof value === "number") return `${value}ch`;
  if (typeof value === "string") return value;
  return undefined;
}
function rows(value: unknown): string | undefined {
  if (typeof value === "number") return `calc(${value} * ${ROW})`;
  if (typeof value === "string") return value;
  return undefined;
}

/** A Box's spacing steps on this surface's own scale, the same across and down. */
const SPACE_STEPS: Record<string, string> = { xs: "0.25rem", sm: "0.5rem", md: "0.75rem", lg: "1rem", xl: "1.5rem" };
function isSpaceStep(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(SPACE_STEPS, value);
}
/** A spacing prop: a step, or a count measured by `measure`. */
function space(value: unknown, measure: (value: unknown) => string | undefined): string | undefined {
  return isSpaceStep(value) ? SPACE_STEPS[value] : measure(value);
}

/** A Text's `size` steps. `body` is the tree container's own size (`text-xs`). */
const TEXT_SIZES: Record<string, string> = {
  caption: "0.625rem",
  footnote: "0.6875rem",
  body: "0.75rem",
  heading: "0.9375rem",
  title: "1.125rem",
};
const TEXT_WEIGHTS: Record<string, number> = { regular: 400, medium: 500, semibold: 600, bold: 700 };

/** The terminal's named colors, as Ink takes them, on Velloc's token layer
 *  (`styles/globals.css`), so a mod's `color="red"` follows the theme; a raw
 *  color the mod wrote (a hex or functional notation) is its own palette,
 *  passed through. */
const MOD_PALETTE_WORDS: Record<string, string> = {
  black: "var(--background)",
  red: "var(--destructive)",
  green: "var(--success)",
  yellow: "var(--warning)",
  blue: "var(--info)",
  magenta: "var(--primary)",
  cyan: "var(--info-emphasis)",
  white: "var(--foreground)",
  gray: "var(--muted-foreground)",
  grey: "var(--muted-foreground)",
  redBright: "var(--destructive)",
  greenBright: "var(--success-emphasis)",
  yellowBright: "var(--warning-emphasis)",
  blueBright: "var(--info-emphasis)",
  magentaBright: "var(--primary)",
  cyanBright: "var(--info-emphasis)",
  whiteBright: "var(--foreground)",
};
/** "Colors are a theme key or a raw color": the plugin API's theme keys
 *  on the same token layer, by what each one means — the
 *  external diff mod draws its todo bar in `success` / `inactive` and its word
 *  marks in `diffAddedWord` / `diffRemovedWord`. A key not listed draws in the
 *  text's own color, as an unknown name does. */
const THEME_COLORS: Record<string, string> = {
  text: "var(--foreground)",
  inverseText: "var(--background)",
  background: "var(--background)",
  inactive: "var(--muted-foreground)",
  subtle: "var(--muted-foreground)",
  promptBorder: "var(--muted-foreground)",
  success: "var(--success)",
  error: "var(--destructive)",
  warning: "var(--warning)",
  diffAdded: "var(--success)",
  diffRemoved: "var(--destructive)",
  diffAddedWord: "var(--success-emphasis)",
  diffRemovedWord: "var(--destructive)",
  claude: "var(--primary)",
  permission: "var(--info)",
  suggestion: "var(--info)",
  remember: "var(--info)",
  ide: "var(--info)",
  professionalBlue: "var(--info)",
  planMode: "var(--info-emphasis)",
  autoAccept: "var(--primary)",
  merged: "var(--primary)",
  fastMode: "var(--warning-emphasis)",
};
export function colorOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  if (Object.hasOwn(MOD_PALETTE_WORDS, value)) return MOD_PALETTE_WORDS[value];
  if (Object.hasOwn(THEME_COLORS, value)) return THEME_COLORS[value];
  if (/^#[0-9a-fA-F]{3,8}$/.test(value) || /^(rgb|hsl)a?\([^)]*\)$/.test(value)) return value;
  return undefined;
}

export function boxStyle(props: Record<string, unknown> = {}, children: readonly Node[] = [], keepsLines = false): React.CSSProperties {
  const style: React.CSSProperties = {
    display: props.display === "none" ? "none" : "flex",
    flexDirection: (props.flexDirection as React.CSSProperties["flexDirection"]) ?? "row",
    minWidth: 0,
  };
  if (props.position === "absolute") style.position = "absolute";
  for (const side of ["top", "left", "right", "bottom"] as const) {
    const value = props[side];
    if (typeof value === "number") style[side] = side === "top" || side === "bottom" ? rows(value) : cells(value);
  }
  // A cell's floating Box anchored above the prompt: its bottom counts from a
  // line clear of the prompt and what is stacked on it (`--mod-anchor-lift`,
  // set by the cell's seat), kept as the layout moves.
  if (props.anchor === "above") style.bottom = `calc(var(--mod-anchor-lift, 0px) + ${rows(typeof props.bottom === "number" ? props.bottom : 0)})`;
  if (typeof props.flexGrow === "number") style.flexGrow = props.flexGrow;
  if (typeof props.flexShrink === "number") style.flexShrink = props.flexShrink;
  if (typeof props.flexWrap === "string") style.flexWrap = props.flexWrap as React.CSSProperties["flexWrap"];
  if (typeof props.alignItems === "string") style.alignItems = props.alignItems as React.CSSProperties["alignItems"];
  if (typeof props.alignSelf === "string") style.alignSelf = props.alignSelf as React.CSSProperties["alignSelf"];
  if (typeof props.justifyContent === "string") style.justifyContent = props.justifyContent as React.CSSProperties["justifyContent"];
  const gap = space(props.gap, cells);
  if (gap) style.gap = gap;
  const columnGap = space(props.columnGap, cells);
  if (columnGap) style.columnGap = columnGap;
  const rowGap = space(props.rowGap, rows);
  if (rowGap) style.rowGap = rowGap;
  // A row of Buttons with no gap of its own is drawn `xs` apart.
  const isRow = style.flexDirection === "row" || style.flexDirection === "row-reverse";
  if (isRow && !gap && !columnGap && children.some((child) => typeof child !== "string" && child.type === "Button")) {
    style.columnGap = SPACE_STEPS.xs;
  }
  const width = cells(props.width);
  if (width) style.width = width;
  const height = rows(props.height);
  if (height) style.height = height;
  const minWidth = cells(props.minWidth);
  if (minWidth) style.minWidth = minWidth;
  // Inside a sideways scroller a Box is as wide as its longest line.
  if (keepsLines && !width) {
    style.minWidth = minWidth ? `max(${minWidth}, max-content)` : "max-content";
    style.flexShrink = 0;
  }
  const minHeight = rows(props.minHeight);
  if (minHeight) style.minHeight = minHeight;
  const spacing = (name: "margin" | "padding") => {
    const all = props[name];
    const x = props[`${name}X`];
    const y = props[`${name}Y`];
    const top = props[`${name}Top`] ?? y ?? all;
    const bottom = props[`${name}Bottom`] ?? y ?? all;
    const left = props[`${name}Left`] ?? x ?? all;
    const right = props[`${name}Right`] ?? x ?? all;
    const counted = (value: unknown) => typeof value === "number" || isSpaceStep(value);
    if (counted(top)) style[`${name}Top`] = space(top, rows);
    if (counted(bottom)) style[`${name}Bottom`] = space(bottom, rows);
    if (counted(left)) style[`${name}Left`] = space(left, cells);
    if (counted(right)) style[`${name}Right`] = space(right, cells);
  };
  spacing("margin");
  spacing("padding");
  if (typeof props.borderStyle === "string" && props.borderStyle !== "") {
    style.border = `1px ${props.borderStyle === "double" ? "double" : "solid"} ${colorOf(props.borderColor) ?? "currentColor"}`;
    style.borderRadius = props.borderStyle === "round" ? "0.375rem" : undefined;
    if (props.borderDimColor === true) style.opacity = 0.7;
  }
  const background = colorOf(props.backgroundColor);
  if (background) style.backgroundColor = background;
  if (props.overflow === "hidden") style.overflow = "hidden";
  if (props.overflowX === "scroll") {
    style.overflowX = "auto";
    // Rows past a height of its own stay reachable.
    style.overflowY = height && props.overflow !== "hidden" ? "auto" : "hidden";
    style.minWidth = minWidth ?? 0;
    style.maxWidth = "100%";
  }
  if (typeof props.blur === "number" && props.blur > 0) (style as Record<string, unknown>)["--mod-blur"] = cells(props.blur);
  return style;
}

/** The `wrap` values that keep a line on one row and cut it. */
function isCut(wrap: unknown): wrap is string {
  return typeof wrap === "string" && (wrap.startsWith("truncate") || wrap === "end" || wrap === "middle" || wrap === "clip");
}

/** A Text's style; `keepsLines` in a sideways scroller, where no line wraps or is cut. */
export function textStyle(props: Record<string, unknown> = {}, keepsLines = false): React.CSSProperties {
  const style: React.CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
  const color = colorOf(props.color);
  if (color) style.color = color;
  const background = colorOf(props.backgroundColor);
  if (background) style.backgroundColor = background;
  if (props.dimColor === true) style.opacity = 0.6;
  if (typeof props.size === "string" && Object.hasOwn(TEXT_SIZES, props.size)) style.fontSize = TEXT_SIZES[props.size];
  // `bold` is the older spelling of `semibold`; an explicit `weight` outranks it.
  if (typeof props.weight === "string" && Object.hasOwn(TEXT_WEIGHTS, props.weight)) style.fontWeight = TEXT_WEIGHTS[props.weight];
  else if (props.bold === true) style.fontWeight = TEXT_WEIGHTS.semibold;
  if (props.mono === true) style.fontFamily = "var(--font-mono)";
  if (props.tabular === true) style.fontVariantNumeric = "tabular-nums";
  // Right-to-left text reads in that direction and sits flush right.
  if (props.dir === "rtl") {
    style.display = "block";
    style.textAlign = "right";
  }
  if (props.italic === true) style.fontStyle = "italic";
  const decorations = [props.underline === true ? "underline" : "", props.strikethrough === true ? "line-through" : ""]
    .filter(Boolean)
    .join(" ");
  if (decorations) style.textDecoration = decorations;
  if (props.inverse === true) style.filter = "invert(1)";
  if (keepsLines) {
    style.whiteSpace = "pre";
    style.overflowWrap = "normal";
    style.flexShrink = 0;
  } else if (isCut(props.wrap)) {
    style.whiteSpace = "nowrap";
    style.overflow = "hidden";
    style.textOverflow = props.wrap === "clip" ? "clip" : "ellipsis";
    style.display = "block";
  } else if (typeof props.maxLines === "number") {
    style.display = "-webkit-box";
    style.WebkitBoxOrient = "vertical";
    style.WebkitLineClamp = props.maxLines;
    style.overflow = "hidden";
  }
  return style;
}
