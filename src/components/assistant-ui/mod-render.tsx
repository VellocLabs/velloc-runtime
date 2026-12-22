/**
 * The mapper from a mod render tree to React, and the hooks a mod site draws
 * with (F-25). A site pulls its tree (`mods.render`) on mount, on a
 * props/viewport change and when the runtime marks it stale. Units are
 * character cells; input goes back as `mods.uiInput`. The text is the mod's
 * own, drawn as is. The sites are `mod-transcript-sites.tsx`,
 * `mod-above-prompt.tsx` and `mod-panes.tsx`.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { useT } from "@/browser/webview/i18n";
import { ACTION_WORDS } from "@/mods/modEngineActions";
import { drawsContent } from "@/mods/modRender";
import { isCardButton } from "@/mods/modRenderParts";
import { ModSvgStillContext, stillSvgOf, svgImageUrl } from "./mod-svg-image";
import { ModPicture } from "./mod-picture";
import { ModShader } from "./mod-shader";
import { StaticMarkdown } from "./static-markdown";
import { boxStyle, colorOf, ROW, textStyle } from "./mod-node-style";
import {
  isSiteHooked,
  staleKeyOf,
  useModUi,
  type ModUiRenderResult,
  type ModUiRenderSite,
  type ModUiViewport,
} from "./mod-ui-context";

/** How a tree's `{ type: "engine", ref }` node is drawn: the site's own
 *  drawing, with the props that node's `next` carried. Nothing, where the
 *  site has no engine drawing (a Pane, the band). */
type EngineDraw = (ref: number) => React.ReactNode;
const EngineDrawContext = React.createContext<EngineDraw | null>(null);

/** True inside a Box that scrolls sideways: lines there keep their full width. */
const FullLinesContext = React.createContext(false);

export type Node = string | Element;
type Element = {
  type: string;
  props?: Record<string, unknown>;
  children?: Node[];
  press?: { plugin: string; handle: number };
  ref?: number;
};

type SiteRef = { component: ModUiRenderSite | string; requestId: string; plugin?: string };

/**
 * A Button's words. A terminal surface answers a Button that carries an
 * engine keybinding `action` and no label of its own through the action's
 * chord alone (the diff mod's base switch: an empty Button on
 * `app:cycleDiffBase`, `ctrl+x b`); Velloc binds no chord, so such a Button
 * is drawn with the action's words (`mods/modEngineActions.ts`), else the
 * action's name, and answers a click — never an invisible control.
 */
function ModButtonLabel({ label, action }: { label: string; action: unknown }) {
  const t = useT();
  if (label !== "" || typeof action !== "string") return <>{label}</>;
  const key = Object.hasOwn(ACTION_WORDS, action) ? ACTION_WORDS[action] : undefined;
  return <>{key ? t(key) : action}</>;
}

/** An `Svg` node. Drawn as an image: the markup never reaches the page, no
 *  script runs. A still copy where the site asks for none that moves;
 *  nothing where that copy is too long to draw. */
function ModSvg({ props }: { props: Record<string, unknown> }) {
  const isStill = React.useContext(ModSvgStillContext);
  const source = String(props.source ?? "");
  const style: React.CSSProperties = {};
  if (typeof props.width === "number") style.width = props.width;
  if (typeof props.height === "number") style.height = props.height;
  const shown = isStill ? stillSvgOf(source) : source;
  if (shown === "") return null;
  return <img alt={String(props.alt ?? "")} style={style} src={svgImageUrl(shown)} />;
}

function ModNode({ node, site }: { node: Node; site: SiteRef }): React.ReactElement | null {
  const { uiInput } = useModUi();
  const keepsLines = React.useContext(FullLinesContext);
  if (typeof node === "string") return <span style={{ whiteSpace: keepsLines ? "pre" : "pre-wrap" }}>{node}</span>;
  const props = node.props ?? {};
  const press = node.press;
  const owner = press?.plugin ?? site.plugin ?? "";
  const send = (input: Omit<Parameters<NonNullable<typeof uiInput>>[0], "plugin" | "component" | "requestId" | "handle">) => {
    if (!uiInput || !press) return;
    void uiInput({ ...input, plugin: owner, component: site.component, requestId: site.requestId, handle: press.handle });
  };
  switch (node.type) {
    case "Box": {
      // A scroller starts full-width lines; a Box with a width of its own ends them.
      const holdsLines = props.overflowX === "scroll" || (keepsLines && props.width === undefined);
      const isBlurred = typeof props.blur === "number" && props.blur > 0;
      const children = (node.children ?? []).map((child, i) => <ModNode key={i} node={child} site={site} />);
      return (
        <div
          style={boxStyle(props, node.children, keepsLines)}
          className={isBlurred ? "mod-blur" : undefined}
          data-mod-key={typeof props.key === "string" ? props.key : undefined}
          data-mod-plugin={typeof props.key === "string" ? owner : undefined}
        >
          {holdsLines === keepsLines ? children : <FullLinesContext.Provider value={holdsLines}>{children}</FullLinesContext.Provider>}
        </div>
      );
    }
    case "Text":
      return (
        <span style={textStyle(props, keepsLines)} dir={props.dir === "rtl" || props.dir === "ltr" ? props.dir : undefined}>
          {(node.children ?? []).map((child, i) =>
            typeof child === "string" ? <React.Fragment key={i}>{child}</React.Fragment> : <ModNode key={i} node={child} site={site} />,
          )}
        </span>
      );
    case "Button": {
      const key = String(props.key ?? "");
      const plain = props.plain === true;
      // Children that draw nothing leave the label (or the action's words) drawn.
      const children = (node.children ?? []).some(drawsContent) ? (node.children ?? []) : [];
      // Drawn children: the `label`, when given, names the control.
      const isCard = isCardButton(children);
      const named = props.role === "dismiss" || (children.length > 0 && typeof props.label === "string");
      return (
        <button
          type="button"
          data-testid={`mod-button-${key}`}
          data-mod-key={key}
          data-mod-plugin={owner}
          data-mod-hotkey={typeof props.hotkey === "string" ? props.hotkey : undefined}
          aria-label={named ? String(props.label ?? "") : undefined}
          className={cn(
            "inline-flex items-center rounded-md text-xs leading-5",
            isCard && "max-w-full text-left",
            isCard && !plain && "py-1",
            plain
              ? cn("px-0", !isCard && "hover:underline")
              : props.variant === "primary"
                ? "bg-primary px-2 text-primary-foreground hover:bg-primary/90"
                : "border border-border/70 bg-background px-2 hover:surface-highlight",
            props.dimColor === true && "opacity-60 hover:opacity-100",
          )}
          onClick={() => send({ kind: "press", element: key })}
        >
          {plain && typeof props.hotkey === "string" ? <span className="mr-1 text-primary">{props.hotkey}:</span> : null}
          {children.length > 0 ? (
            children.map((child, i) => <ModNode key={i} node={child} site={site} />)
          ) : (
            <ModButtonLabel label={String(props.label ?? "")} action={props.action} />
          )}
        </button>
      );
    }
    case "Input":
      return <ModInput props={props} owner={owner} send={send} />;
    case "Select": {
      const key = String(props.key ?? "");
      const options = Array.isArray(props.options) ? (props.options as Array<{ value: string; label?: string }>) : [];
      return (
        <label className="inline-flex items-center gap-1 text-xs">
          {typeof props.label === "string" ? <span>{props.label}</span> : null}
          <select
            data-testid={`mod-select-${key}`}
            data-mod-key={key}
            data-mod-plugin={owner}
            className="rounded-md border border-border/70 bg-background px-1 py-0.5 text-xs"
            defaultValue={typeof props.value === "string" ? props.value : undefined}
            onChange={(event) => send({ kind: "select", element: key, value: event.currentTarget.value })}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label ?? option.value}
              </option>
            ))}
          </select>
        </label>
      );
    }
    case "Link": {
      const href = String(props.href ?? "");
      const children = node.children ?? [];
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" className="underline">
          {children.length > 0
            ? children.map((child, i) => <ModNode key={i} node={child} site={site} />)
            : String(props.label ?? href)}
        </a>
      );
    }
    case "Code": {
      const source = String(props.source ?? "");
      const startLine = typeof props.startLine === "number" ? props.startLine : undefined;
      const lines = source.split("\n");
      return (
        <pre
          className={cn("rounded-md bg-muted/60 px-2 py-1 font-mono text-xs", props.wrap === "truncate-end" ? "overflow-hidden" : "whitespace-pre-wrap")}
          data-mod-language={typeof props.language === "string" ? props.language : undefined}
        >
          {startLine === undefined
            ? source
            : lines.map((line, i) => (
                <div key={i} className="flex gap-2">
                  <span className="w-8 shrink-0 select-none text-right opacity-50">{startLine + i}</span>
                  <span>{line}</span>
                </div>
              ))}
        </pre>
      );
    }
    case "Markdown":
      return (
        <div className={cn("text-sm", props.dimColor === true && "opacity-60")}>
          <StaticMarkdown content={String(props.text ?? "")} />
        </div>
      );
    case "Svg":
      return <ModSvg props={props} />;
    case "Image":
      return <ModPicture props={props} />;
    case "Progress":
      return <ModProgress props={props} />;
    case "Shader":
      return <ModShader node={node} renderChild={(child) => <ModNode node={child as Node} site={site} />} />;
    case "engine":
      return <EngineNode nodeRef={node.ref} />;
    default:
      return null;
  }
}

/** The fraction `Progress` draws, 0 to 1; `undefined` while the task runs
 *  with no known end (no finite `value`, or no positive finite `max`). */
export function progressFraction(value: unknown, max: unknown): number | undefined {
  const end = max === undefined ? 1 : max;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (typeof end !== "number" || !Number.isFinite(end) || end <= 0) return undefined;
  return Math.min(1, Math.max(0, value / end));
}

function ModProgress({ props }: { props: Record<string, unknown> }) {
  const t = useT();
  const label = String(props.label ?? "");
  const fraction = progressFraction(props.value, props.max);
  const figure =
    typeof props.valueText === "string"
      ? props.valueText
      : fraction === undefined
        ? t("mods.progress.running")
        : t("mods.progress.percent", { pct: Math.floor(fraction * 100) });
  const fill = colorOf(props.color) ?? "var(--primary)";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={fraction === undefined ? undefined : 0}
      aria-valuemax={fraction === undefined ? undefined : 100}
      aria-valuenow={fraction === undefined ? undefined : Math.floor(fraction * 100)}
      aria-valuetext={figure}
      data-mod-progress={fraction === undefined ? "running" : String(fraction)}
      className="flex min-w-0 flex-1 flex-col"
    >
      <div className="flex min-w-0 justify-between gap-2">
        <span className="truncate">{label}</span>
        <span className="shrink-0 tabular-nums opacity-70">{figure}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", fraction === undefined && "w-1/3 animate-pulse")}
          style={{ backgroundColor: fill, ...(fraction === undefined ? {} : { width: `${fraction * 100}%` }) }}
        />
      </div>
    </div>
  );
}

function EngineNode({ nodeRef }: { nodeRef: number | undefined }) {
  const draw = React.useContext(EngineDrawContext);
  if (!draw || typeof nodeRef !== "number") return null;
  // The engine's drawing in its own type, not the tree's monospace cells.
  return <div className="font-sans text-prose" style={{ lineHeight: "normal" }}>{draw(nodeRef)}</div>;
}

function ModInput({
  props,
  owner,
  send,
}: {
  props: Record<string, unknown>;
  owner: string;
  send: (input: { kind: "input"; element: string; inputKind: "change" | "submit"; value: string }) => void;
}) {
  const key = String(props.key ?? "");
  const drawn = typeof props.value === "string" ? props.value : "";
  const [value, setValue] = React.useState(drawn);
  // "The person's typing replaces it until the hook draws another."
  React.useEffect(() => setValue(drawn), [drawn]);
  const change = (next: string) => {
    setValue(next);
    send({ kind: "input", element: key, inputKind: "change", value: next });
  };
  const field = {
    "data-testid": `mod-input-${key}`,
    "data-mod-key": key,
    "data-mod-plugin": owner,
    className: "rounded-md border border-border/70 bg-background px-1.5 py-0.5 font-mono text-xs",
    placeholder: typeof props.placeholder === "string" ? props.placeholder : undefined,
    value,
    autoFocus: props.autoFocus === true,
  };
  const rows = typeof props.rows === "number" && props.rows >= 1 ? props.rows : undefined;
  return (
    <label className={cn("inline-flex gap-1 text-xs", rows === undefined ? "items-center" : "items-start")}>
      {typeof props.label === "string" ? <span>{props.label}</span> : null}
      {rows === undefined ? (
        <input
          {...field}
          onChange={(event) => change(event.currentTarget.value)}
          onKeyDown={(event) => {
            // The Enter that commits an input method's candidate is not a submit.
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send({ kind: "input", element: key, inputKind: "submit", value });
          }}
        />
      ) : (
        // Several lines: Enter submits; Shift+Enter, or a backslash before Enter, starts a new line.
        <textarea
          {...field}
          rows={rows}
          className={cn(field.className, "resize-none")}
          onChange={(event) => change(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const area = event.currentTarget;
            const at = area.selectionStart;
            if (at === area.selectionEnd && at > 0 && value[at - 1] === "\\") {
              change(`${value.slice(0, at - 1)}\n${value.slice(at)}`);
              setTimeout(() => area.setSelectionRange(at, at), 0);
              return;
            }
            send({ kind: "input", element: key, inputKind: "submit", value });
          }}
        />
      )}
      {typeof props.submitLabel === "string" ? <span className="opacity-60">⏎ {props.submitLabel}</span> : null}
    </label>
  );
}

/** A render tree as React: a monospace, cell-metric container. `engine`
 *  draws the site's own drawing where the tree holds an engine node. */
export function ModRenderTree({
  tree,
  site,
  engine,
  floats = false,
}: {
  tree: unknown;
  site: SiteRef;
  engine?: EngineDraw;
  /** A `BesidePrompt` cell: its floating Boxes reach past it, cut by the
   *  region the caller seats it in. */
  floats?: boolean;
}) {
  if (!tree || typeof tree !== "object") return null;
  return (
    // Clipped to its own box, unless the caller seats it where floats may
    // reach past it (the gutter clips them to the transcript).
    <div data-mod-tree="" className={cn("relative font-mono text-xs leading-6", !floats && "overflow-hidden")} style={{ lineHeight: ROW }}>
      <EngineDrawContext.Provider value={engine ?? null}>
        <ModNode node={tree as Element} site={site} />
      </EngineDrawContext.Provider>
    </div>
  );
}

/** A box's padding across and down, in px. */
function paddingOf(node: HTMLElement): { across: number; down: number } {
  const style = getComputedStyle(node);
  const px = (value: string) => parseFloat(value) || 0;
  return {
    across: px(style.paddingLeft) + px(style.paddingRight),
    down: px(style.paddingTop) + px(style.paddingBottom),
  };
}

/** The site's width in character cells and height in rows, from the window or the
 *  site's own box (`node`), measured inside the tree box's padding; a default where
 *  nothing measures. `isFullscreen`: the page docks panes beside the transcript. */
export function useCellViewport(
  ref: React.RefObject<HTMLElement | null>,
  rowsFrom: "window" | "node" = "window",
  cellsRef?: React.RefObject<HTMLElement | null>,
): ModUiViewport {
  const isFullscreen = useModUi().panesDocked === true;
  const [viewport, setViewport] = React.useState<ModUiViewport>({ columns: 80, rows: 24, isFullscreen });
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const box = cellsRef?.current ?? node;
    const measure = () => {
      const probe = document.createElement("div");
      probe.textContent = "0000000000";
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      probe.style.whiteSpace = "pre";
      probe.style.width = "max-content";
      probe.style.lineHeight = ROW;
      probe.className = "font-mono text-xs";
      box.appendChild(probe);
      const rect = probe.getBoundingClientRect();
      const ch = rect.width / 10 || 7;
      const lineHeight = rect.height || 18;
      box.removeChild(probe);
      const columns = Math.max(20, Math.floor((box.clientWidth - paddingOf(box).across) / ch));
      const bodyHeight = node.clientHeight - paddingOf(node).down - (box === node ? 0 : paddingOf(box).down);
      const screenRows =
        rowsFrom === "node"
          ? Math.max(1, Math.floor(bodyHeight / lineHeight))
          : Math.max(10, Math.floor((typeof window !== "undefined" ? window.innerHeight : 600) / lineHeight));
      setViewport((prev) =>
        prev.columns === columns && prev.rows === screenRows && prev.isFullscreen === isFullscreen
          ? prev
          : { columns, rows: screenRows, isFullscreen },
      );
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    if (box !== node) observer.observe(box);
    return () => observer.disconnect();
  }, [ref, rowsFrom, cellsRef, isFullscreen]);
  return viewport;
}

/** The width in px of one character cell a mod's tree is drawn in; 7 until
 *  measured. */
export function useModCellWidth(): number {
  const [width, setWidth] = React.useState(7);
  React.useLayoutEffect(() => {
    if (typeof document === "undefined" || !document.body) return;
    const probe = document.createElement("div");
    probe.textContent = "0000000000";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.whiteSpace = "pre";
    probe.style.width = "max-content";
    probe.className = "font-mono text-xs";
    document.body.appendChild(probe);
    const measured = probe.getBoundingClientRect().width / 10;
    document.body.removeChild(probe);
    if (measured > 0) setWidth(measured);
  }, []);
  return width;
}

const subscribeToNothing = (): (() => void) => () => {};

/**
 * One site's drawing: asked for when hooked, and again when its props, the
 * viewport's width, or the runtime's stale counter for it change. A result
 * that arrives after a newer ask is dropped.
 */
export function useModRender(
  component: ModUiRenderSite,
  requestId: string,
  props: Record<string, unknown>,
  viewport: ModUiViewport | undefined,
  plugin?: string,
): ModUiRenderResult | undefined {
  const { hooked, stale: viewStale, staleSource, render } = useModUi();
  // Numbers, not the counters object: a bump of another site leaves this one unrendered.
  const subscribe = staleSource?.subscribe ?? subscribeToNothing;
  const readStale = staleSource?.read ?? (() => viewStale);
  const staleKey = staleKeyOf(component, requestId);
  const staleCount = React.useSyncExternalStore(subscribe, () => readStale().sites[staleKey] ?? 0);
  const staleAll = React.useSyncExternalStore(subscribe, () => readStale().all);
  const isHooked = isSiteHooked(hooked, component, requestId);
  const propsDigest = JSON.stringify(props);
  const [result, setResult] = React.useState<ModUiRenderResult | undefined>(undefined);
  const askRef = React.useRef(0);
  React.useEffect(() => {
    if (!isHooked || !render) {
      setResult(undefined);
      return;
    }
    const ask = ++askRef.current;
    void render({
      component,
      requestId,
      props: JSON.parse(propsDigest) as Record<string, unknown>,
      ...(viewport ? { viewport: { ...viewport } } : {}),
      ...(plugin !== undefined ? { plugin } : {}),
    }).then(
      (drawn) => {
        if (askRef.current === ask) setResult(drawn);
      },
      () => {
        if (askRef.current === ask) setResult({ kind: "engine" });
      },
    );
    // `viewport.rows`: "a change of height alone re-draws nothing".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHooked, render, component, requestId, plugin, propsDigest, viewport?.columns, staleCount, staleAll]);
  return result;
}
