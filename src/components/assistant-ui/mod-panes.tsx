/**
 * Mod panes (F-25): docked in the Plugins side pane or inline above the
 * prompt, and the props a pane's `ui.render` carries.
 */
import { Maximize2Icon, XIcon } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";
import { useT } from "@/browser/webview/i18n";
import { pressModHotkey } from "./mod-hotkey";
import { ModPluginFrame } from "./mod-ui";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import { colorOf, ROW } from "./mod-node-style";
import { useModUi, type ModUiPaneRow } from "./mod-ui-context";

/** What a pane's `backgroundColor` paints under its body: `transparent`
 *  paints nothing, so what lies behind shows through; a key this page has
 *  no counterpart for keeps its own look. */
export function paneBackgroundStyle(background: string | undefined): React.CSSProperties | undefined {
  if (background === undefined) return undefined;
  if (background === "transparent") return { backgroundColor: "transparent" };
  const color = colorOf(background);
  return color ? { backgroundColor: color } : undefined;
}

/** A pane's `ui.render` props: "Where the surface seated the pane: `dock`
 *  beside the transcript … or `inline` above the prompt." */
export function useModPaneProps(pane: ModUiPaneRow, placement: "dock" | "inline" | "full", bodyColumns: number, bodyRows: number) {
  return React.useMemo(
    () => ({
      title: pane.title,
      isFocused: false,
      bodyColumns,
      placement,
      scroll: { offset: 0, bodyRows },
      view: {},
    }),
    [pane.title, placement, bodyColumns, bodyRows],
  );
}

/**
 * A pane docked in the Plugins side pane (`placement: 'dock'`, "beside the
 * transcript"): the side pane's whole body, sized by it — the columns and
 * the rows are its own, `rows` asked at open is ignored ("the dock ignores
 * it"). Mounted only for the tab in front, so a pane behind a tab is never
 * asked for.
 */
export function ModDockedPane({ plugin, id }: { plugin: string; id: string }) {
  const { panes } = useModUi();
  const pane = panes.find((row) => row.plugin === plugin && row.id === id);
  // Seated in the whole window (`ModFullPane`), it is drawn there alone.
  if (!pane || pane.isFull) return null;
  return <ModDockedPaneBody pane={pane} />;
}

/** The person's way back into a pane's whole window after leaving it:
 *  shown while its latest open asked for that seat. */
function ModPaneEnterFull({ pane, className }: { pane: ModUiPaneRow; className?: string }) {
  const t = useT();
  const { setPaneFull } = useModUi();
  if (!pane.wantsFull || pane.isFull || !setPaneFull) return null;
  return (
    <button
      type="button"
      data-slot="mod-pane-enter-full"
      aria-label={t("mods.pane.enterFull")}
      title={t("mods.pane.enterFull")}
      data-testid={`mod-pane-enter-full-${pane.plugin}-${pane.id}`}
      className={cn("rounded p-0.5 text-muted-foreground hover:text-foreground", className)}
      onClick={() => void setPaneFull(pane.plugin, pane.id, true)}
    >
      <Maximize2Icon className="size-3.5" />
    </button>
  );
}

function ModDockedPaneBody({ pane }: { pane: ModUiPaneRow }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  // Rows down the tab's body; cells across the inset the tree is drawn in,
  // inside the plugin icon's gutter. The scrollbar's room is kept whether it
  // shows or not: a tree drawn past the foot (the diff pane's scroll margin)
  // would otherwise narrow the cells it was drawn for.
  const cellsRef = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref, "node", cellsRef);
  const props = useModPaneProps(pane, "dock", viewport.columns, viewport.rows);
  const drawn = useModRender("Pane", pane.id, props, viewport, pane.plugin);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      onKeyDown={pressModHotkey}
      style={paneBackgroundStyle(pane.backgroundColor)}
      data-testid={`mod-pane-${pane.plugin}-${pane.id}`}
      data-mod-component="Pane"
      data-mod-site={pane.id}
      data-mod-owner={pane.plugin}
      data-mod-placement="dock"
      className="relative min-h-0 flex-1 overflow-auto outline-none [scrollbar-gutter:stable]"
    >
      <ModPaneEnterFull pane={pane} className="absolute top-1 right-1 z-10" />
      {/* The plugin icon on the frame is a Tooltip; the body carries its own
          provider so it draws wherever it is mounted. */}
      <TooltipProvider>
        <ModPluginFrame slot="mod-pane-body" frameClassName="" plugins={[pane.plugin]}>
          <div ref={cellsRef} className="px-2 py-1.5">
            {drawn?.kind === "tree" ? <ModRenderTree tree={drawn.tree} site={{ component: "Pane", requestId: pane.id, plugin: drawn.plugin ?? pane.plugin }} /> : null}
          </div>
        </ModPluginFrame>
      </TooltipProvider>
    </div>
  );
}

function ModPaneBody({ pane }: { pane: ModUiPaneRow }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref);
  const bodyRows = pane.rows ?? 12;
  const props = useModPaneProps(pane, "inline", viewport.columns, bodyRows);
  const drawn = useModRender("Pane", pane.id, props, viewport, pane.plugin);
  // The pane carries its own frame; its body takes the plugin icons the band
  // and the ask cards take, clear of the header's close mark.
  return (
    <ModPluginFrame slot="mod-pane-body" frameClassName="" plugins={[pane.plugin]}>
      <div
        ref={ref}
        tabIndex={-1}
        onKeyDown={pressModHotkey}
        data-testid={`mod-pane-${pane.plugin}-${pane.id}`}
        data-mod-component="Pane"
        data-mod-site={pane.id}
        data-mod-owner={pane.plugin}
        className="max-h-[40vh] overflow-auto px-2 py-1.5 outline-none [scrollbar-gutter:stable]"
        style={{ maxHeight: `calc(${bodyRows} * ${ROW} + 0.75rem)`, ...paneBackgroundStyle(pane.backgroundColor) }}
      >
        {drawn?.kind === "tree" ? <ModRenderTree tree={drawn.tree} site={{ component: "Pane", requestId: pane.id, plugin: drawn.plugin ?? pane.plugin }} /> : null}
      </div>
    </ModPluginFrame>
  );
}

/** "The framed region a plugin opened … one instance per id, its body the
 *  hook's tree, one shown, the rest tabs." Seated inline above the prompt;
 *  the person's close mark raises `ui.close` with origin `person`. */
export function ModPanes() {
  const t = useT();
  const { panes: open, closePane, showPane, panesDocked } = useModUi();
  // A pane seated in the whole window is drawn there alone (`ModFullPane`).
  const panes = open.filter((pane) => !pane.isFull);
  // Docked in the Plugins side pane instead (`ModDockedPane`).
  if (panesDocked || panes.length === 0) return null;
  const shown = panes.find((pane) => pane.isShown) ?? panes[panes.length - 1]!;
  return (
    <div data-slot="mod-panes" className="w-full rounded-lg border border-border/70 bg-card text-sm shadow-sm">
      <div className="flex items-center gap-1 border-b border-border/60 px-2 py-1" role={panes.length > 1 ? "tablist" : undefined} aria-label={panes.length > 1 ? t("mods.pane.tabs") : undefined}>
        {panes.length > 1 ? (
          panes.map((pane) => (
            <button
              key={`${pane.plugin}\u0000${pane.id}`}
              type="button"
              role="tab"
              aria-selected={pane === shown}
              data-testid={`mod-pane-tab-${pane.plugin}-${pane.id}`}
              className={cn(
                "rounded px-2 py-0.5 text-xs",
                pane === shown ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => void showPane?.(pane.plugin, pane.id)}
            >
              {pane.title}
            </button>
          ))
        ) : (
          <span className="px-1 text-xs text-muted-foreground" data-testid={`mod-pane-title-${shown.plugin}-${shown.id}`}>
            <span className="mr-1.5 font-mono text-[11px] opacity-80">{shown.plugin}</span>
            {shown.title}
          </span>
        )}
        <ModPaneEnterFull pane={shown} className="ml-auto" />
        <button
          type="button"
          aria-label={t("mods.pane.close")}
          data-testid={`mod-pane-close-${shown.plugin}-${shown.id}`}
          className="ml-auto rounded p-0.5 text-muted-foreground hover:text-foreground [[data-slot=mod-pane-enter-full]+&]:ml-0"
          onClick={() => void closePane?.(shown.plugin, shown.id)}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      <ModPaneBody key={`${shown.plugin}\u0000${shown.id}`} pane={shown} />
    </div>
  );
}
