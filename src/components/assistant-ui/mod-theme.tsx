/**
 * The session's mod theme on the page (F-25 `$.theme.set`): the palette as
 * Velloc's CSS tokens on the thread, a scene or a still ground behind the
 * conversation, and the app's own look kept where it must stand (permission
 * prompts). Display only: presses pass through the backdrop, and a click
 * on a scene's bare backdrop is told to the theme's plugin (`ui.pointer`).
 */
import * as React from "react";
import type { ModsUiTheme } from "@/browser/runtimeProtocol";
import { BACKDROP_REQUEST_ID } from "@/mods/modTheme";
import { showColorScheme } from "@/lib/shownColorScheme";
import { useModUi } from "./mod-ui-context";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import { ModSvgStillContext } from "./mod-svg-image";
import { ModShaderPlayContext } from "./mod-shader";
import { backdropClickPlace } from "./mod-backdrop-pointer";
import {
  CONTROL_TOKENS,
  THEME_TOKENS,
  glassTokensOf,
  groundStyleOf,
  groundVectorOf,
  paletteTokensOf,
  sceneGlassOf,
  type GroundVector,
  type ThemeMode,
} from "./mod-theme-paint";

function subscribeRoot(listener: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-host-theme"] });
  return () => observer.disconnect();
}

function pageModeNow(): ThemeMode {
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** The page's own light/dark mode, live. */
export function usePageMode(): ThemeMode {
  return React.useSyncExternalStore(subscribeRoot, pageModeNow, () => "light");
}

let ownTokensKey = "";
let ownTokens: Record<string, string> = {};

function ownTokensNow(): Record<string, string> {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return ownTokens;
  const style = getComputedStyle(document.documentElement);
  const next: Record<string, string> = {};
  for (const token of THEME_TOKENS) {
    const value = style.getPropertyValue(token).trim();
    if (value) next[token] = value;
  }
  const key = JSON.stringify(next);
  if (key !== ownTokensKey) {
    ownTokensKey = key;
    ownTokens = next;
  }
  return ownTokens;
}

const EMPTY_TOKENS: Record<string, string> = {};

function noTokens(): Record<string, string> {
  return EMPTY_TOKENS;
}

const schemeProbes = new Map<ThemeMode, HTMLElement>();
const schemeTokens = new Map<ThemeMode, { key: string; tokens: Record<string, string> }>();

/** The app's own token values in `mode`, whatever the page's mode: read off a
 *  hidden element that carries the mode's class. */
function schemeTokensNow(mode: ThemeMode): Record<string, string> {
  const held = schemeTokens.get(mode)?.tokens ?? EMPTY_TOKENS;
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined" || !document.body) return held;
  let probe = schemeProbes.get(mode);
  if (!probe || !probe.isConnected) {
    probe = document.createElement("div");
    probe.className = mode;
    probe.hidden = true;
    probe.setAttribute("aria-hidden", "true");
    probe.setAttribute("data-slot", "mod-scheme-probe");
    document.body.appendChild(probe);
    schemeProbes.set(mode, probe);
  }
  const style = getComputedStyle(probe);
  const next: Record<string, string> = {};
  for (const token of THEME_TOKENS) {
    const value = style.getPropertyValue(token).trim();
    if (value) next[token] = value;
  }
  const key = JSON.stringify(next);
  if (schemeTokens.get(mode)?.key === key) return held;
  schemeTokens.set(mode, { key, tokens: next });
  return next;
}

const lightTokensNow = () => schemeTokensNow("light");
const darkTokensNow = () => schemeTokensNow("dark");

/** The app's own token values, live; read only while `enabled`. As the page
 *  root holds them, or as the app paints `scheme` where one is given. */
function useOwnTokens(enabled: boolean, scheme?: ThemeMode): Record<string, string> {
  const subscribe = React.useCallback((listener: () => void) => (enabled ? subscribeRoot(listener) : () => {}), [enabled]);
  const read = !enabled ? noTokens : scheme === "light" ? lightTokensNow : scheme === "dark" ? darkTokensNow : ownTokensNow;
  return React.useSyncExternalStore(subscribe, read, enabled && scheme === undefined ? () => ownTokens : noTokens);
}

/** What the thread root carries for the standing theme. */
export type ModThemeLook = {
  theme: ModsUiTheme | undefined;
  /** CSS custom properties for the thread root. */
  style: Record<string, string>;
  /** Data attributes for the thread root. */
  attributes: Record<string, string>;
  /** The mode's class where the theme overrides the page's light or dark
   *  mode; empty otherwise. */
  className: string;
};

/** The standing theme as the thread root paints it. */
export function useModThemeLook(): ModThemeLook {
  return useThemeLookOf(useModUi().theme);
}

/** Shows the theme's mode on the whole window, popovers and what reads the
 *  shown mode included; the shell's to call, for the session on screen. */
export function useWindowColorScheme(look: ModThemeLook): void {
  const scheme = look.className === "dark" || look.className === "light" ? look.className : undefined;
  React.useEffect(() => showColorScheme(scheme), [scheme]);
}

/** The mode `theme` turns its carrier to: the one it is made for, where that
 *  is not the page's own; undefined otherwise. */
function useShownOverride(theme: ModsUiTheme | undefined): ThemeMode | undefined {
  const pageMode = usePageMode();
  return theme?.overrideColorScheme !== undefined && theme.overrideColorScheme !== pageMode ? theme.overrideColorScheme : undefined;
}

/** True where the app shell paints the theme's backdrop for the whole window,
 *  so a thread inside it draws none of its own. */
export const ModShellPaintsThemeContext = React.createContext(false);

/** The theme the app shell carries for the whole window; undefined with none.
 *  It may be another session's than the thread reading it. */
export const ModWindowThemeContext = React.createContext<ModsUiTheme | undefined>(undefined);

/** A theme as the element that carries it paints it: the thread root, or the
 *  shell around the whole window. `backdropBehind: false` is a carrier with no
 *  backdrop behind it: its surfaces are the theme's colours, opaque — a
 *  glass's tint where it names one. */
export function useThemeLookOf(theme: ModsUiTheme | undefined, backdropBehind = true): ModThemeLook {
  const pageMode = usePageMode();
  const override = useShownOverride(theme);
  const mode = override ?? pageMode;
  const glass = theme ? sceneGlassOf(theme.backdrop) : undefined;
  const own = useOwnTokens(glass !== undefined || theme?.colors !== undefined, override);
  return React.useMemo(() => {
    if (!theme) return { theme, style: {}, attributes: {}, className: "" };
    const palette = theme.colors ? paletteTokensOf(theme.colors, mode, own) : ({ kind: "none" } as const);
    const painted = palette.kind === "painted" ? palette.tokens : {};
    const style: Record<string, string> = { ...painted };
    const attributes: Record<string, string> = {
      "data-mod-theme": theme.plugin,
      "data-mod-theme-palette": palette.kind,
    };
    if (theme.backdrop && backdropBehind) {
      style.isolation = "isolate";
      attributes["data-mod-backdrop"] = typeof theme.backdrop.scene === "string" ? "scene" : "ground";
    }
    if (glass && !backdropBehind) {
      Object.assign(style, glassTokensOf({ ...glass, opacity: 1 }, painted, own));
    } else if (glass) {
      Object.assign(style, glassTokensOf(glass, painted, own));
      style["--mod-glass-blur"] = `${glass.blur}px`;
      attributes["data-mod-glass"] = "";
    }
    if (style["--control-hover"] !== undefined) attributes["data-mod-control-fills"] = "";
    if (override) {
      // Text inherits a resolved color, so the carrier states its own.
      style.color = "var(--foreground)";
      style.colorScheme = override;
      attributes["data-mod-scheme"] = override;
    }
    return { theme, style, attributes, className: override ?? "" };
  }, [theme, mode, override, glass?.blur, glass?.tint, glass?.opacity, own, backdropBehind]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The control fill tokens unset, so the app's own accent fill stands. */
const APP_CONTROL_FILLS: Record<string, string> = Object.fromEntries(CONTROL_TOKENS.map(token => [token, "initial"]));

/** Keeps the app's own look for what it wraps (permission prompts), under
 *  any theme. Security: the wrap is opaque in the app's own background, so no
 *  scene, glass or ground shows through what a person must be able to trust;
 *  the window's theme counts where the thread has none of its own. */
export function ModAppLook({ children }: { children: React.ReactNode }) {
  const threadTheme = useModUi().theme;
  const windowTheme = React.useContext(ModWindowThemeContext);
  const theme = threadTheme ?? windowTheme;
  // The app's own look in the mode the window shows.
  const shown = useShownOverride(theme);
  const own = useOwnTokens(theme !== undefined, shown);
  if (!theme) return <>{children}</>;
  return (
    <div
      data-slot="mod-app-look"
      className="w-full rounded-lg empty:hidden"
      style={{ ...APP_CONTROL_FILLS, ...own, backgroundColor: own["--background"] ?? "Canvas", color: own["--foreground"] ?? "CanvasText" } as React.CSSProperties}
    >
      {children}
    </div>
  );
}

function VectorGround({ vector }: { vector: GroundVector }) {
  const patternId = React.useId();
  const paths = vector.paths.map((path, index) =>
    path.strokeWidth !== undefined ? (
      <path key={index} d={path.d} style={{ fill: "none", stroke: path.color, strokeWidth: path.strokeWidth }} vectorEffect="non-scaling-stroke" />
    ) : (
      <path key={index} d={path.d} fillRule="evenodd" style={{ fill: path.color }} />
    ),
  );
  if (vector.repeat) {
    const [width, height] = vector.size ?? [vector.width, vector.height];
    return (
      <svg width="100%" height="100%" aria-hidden="true">
        <defs>
          <pattern id={patternId} width={width} height={height} patternUnits="userSpaceOnUse">
            <svg width={width} height={height} viewBox={`0 0 ${vector.width} ${vector.height}`} preserveAspectRatio="none">
              {paths}
            </svg>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </svg>
    );
  }
  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${vector.width} ${vector.height}`} preserveAspectRatio="none" aria-hidden="true">
      {paths}
    </svg>
  );
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

let reducedMotion: { of: typeof window.matchMedia; query: MediaQueryList } | undefined;

/** One query per `matchMedia`, read on every render as the store's snapshot. */
function reducedMotionQuery(): MediaQueryList | undefined {
  const matchMedia = window.matchMedia;
  if (typeof matchMedia !== "function") return undefined;
  if (reducedMotion?.of !== matchMedia) reducedMotion = { of: matchMedia, query: matchMedia.call(window, REDUCED_MOTION) };
  return reducedMotion.query;
}

function subscribeWatched(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  const query = reducedMotionQuery();
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  document.addEventListener("visibilitychange", listener);
  query?.addEventListener("change", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
    document.removeEventListener("visibilitychange", listener);
    query?.removeEventListener("change", listener);
  };
}

function isUnwatchedNow(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (document.visibilityState === "hidden" || !document.hasFocus()) return true;
  return reducedMotionQuery()?.matches ?? false;
}

function subscribeReducedMotion(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const query = reducedMotionQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

function isReducedMotionNow(): boolean {
  return typeof window !== "undefined" && (reducedMotionQuery()?.matches ?? false);
}

/** Whether the person asks for less motion, live. */
export function useReducedMotion(): boolean {
  return React.useSyncExternalStore(subscribeReducedMotion, isReducedMotionNow, () => false);
}

/** Whether a scene stands still: while the session works, while the window is
 *  hidden or another has the focus, and for a person who asks for less
 *  motion. It moves again when none of these holds. */
export function useSceneStill(isWorking: boolean): boolean {
  const isUnwatched = React.useSyncExternalStore(subscribeWatched, isUnwatchedNow, () => false);
  return isWorking || isUnwatched;
}

function SceneBackdrop({ theme, isWorking }: { theme: ModsUiTheme; isWorking: boolean }) {
  const isStill = useSceneStill(isWorking);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref, "node");
  const backdrop = theme.backdrop ?? {};
  const props = React.useMemo(
    () => ({
      scene: String(backdrop.scene),
      plugin: theme.plugin,
      glass: backdrop.glass === false ? false : (sceneGlassOf(backdrop) ?? false),
      ...(theme.overrideColorScheme ? { overrideColorScheme: theme.overrideColorScheme } : {}),
    }),
    [backdrop, theme.plugin, theme.overrideColorScheme],
  );
  const drawn = useModRender("Backdrop", BACKDROP_REQUEST_ID, props, viewport);
  const isReducedMotion = useReducedMotion();
  const shaderProgram = drawn?.kind === "tree" ? drawn.shaderProgram : undefined;
  const play = React.useMemo(() => ({ program: shaderProgram, isReducedMotion }), [shaderProgram, isReducedMotion]);
  const { uiPointer } = useModUi();
  // The backdrop takes no press itself: a click is read off what carries it.
  React.useEffect(() => {
    const node = ref.current;
    const carrier = node?.parentElement;
    if (!node || !carrier || !uiPointer) return;
    const onClick = (event: MouseEvent) => {
      const place = backdropClickPlace(event, node, carrier);
      if (place) void uiPointer(place).catch(() => {});
    };
    carrier.addEventListener("click", onClick);
    return () => carrier.removeEventListener("click", onClick);
  }, [uiPointer]);
  return (
    <div
      ref={ref}
      data-slot="mod-backdrop"
      data-testid="mod-backdrop"
      data-mod-backdrop-kind="scene"
      data-mod-drawn={drawn?.kind ?? "pending"}
      data-mod-still={isStill ? "" : undefined}
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden [&_[data-mod-tree]]:h-full [&_[data-mod-tree]]:w-full [&_img]:h-full [&_img]:w-full [&_img]:object-cover"
      aria-hidden="true"
      inert
    >
      {drawn?.kind === "tree" ? (
        <ModSvgStillContext.Provider value={isStill}>
          <ModShaderPlayContext.Provider value={play}>
            <ModRenderTree tree={drawn.tree} site={{ component: "Backdrop", requestId: BACKDROP_REQUEST_ID, plugin: drawn.plugin ?? theme.plugin }} />
          </ModShaderPlayContext.Provider>
        </ModSvgStillContext.Provider>
      ) : null}
    </div>
  );
}

/** What stands behind the conversation: the theme's scene, drawn by the
 *  `ui.render` hooks on `Backdrop`, or its still ground. A scene stands still
 *  while `isWorking`, the session's turn running. */
export function ModBackdrop({ isWorking = false }: { isWorking?: boolean }) {
  const { theme } = useModUi();
  const paintedByShell = React.useContext(ModShellPaintsThemeContext);
  const backdrop = theme?.backdrop;
  if (!theme || !backdrop || paintedByShell) return null;
  if (typeof backdrop.scene === "string") return <SceneBackdrop theme={theme} isWorking={isWorking} />;
  const style = groundStyleOf(backdrop);
  const vector = style ? undefined : groundVectorOf(backdrop);
  if (!style && !vector) return null;
  return (
    <div
      data-slot="mod-backdrop"
      data-testid="mod-backdrop"
      data-mod-backdrop-kind={vector ? "vector" : backdrop.color !== undefined ? "color" : "gradient"}
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      style={style}
      aria-hidden="true"
      inert
    >
      {vector ? <VectorGround vector={vector} /> : null}
    </div>
  );
}
