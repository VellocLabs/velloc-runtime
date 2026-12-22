/**
 * A mod pane seated in the whole window (`$.ui.open` with `placement:
 * 'full'`, F-25), drawn over the session's area.
 */
import { ArrowLeftIcon } from "lucide-react";
import * as React from "react";
import { useT } from "@/browser/webview/i18n";
import { pressModHotkey } from "./mod-hotkey";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import { paneBackgroundStyle, useModPaneProps } from "./mod-panes";
import { useModUi, type ModUiPaneRow } from "./mod-ui-context";

/**
 * A pane seated in the whole window (`placement: 'full'`): drawn over the
 * session's area, one row naming the plugin kept above its body, the keys
 * its own. The person leaves it with Escape or the back mark; anything
 * asking them (`isAsking`) leaves it too, and only the person re-enters.
 */
export function ModFullPane({ isAsking: engineAsking }: { isAsking: boolean }) {
  const { panes, setPaneFull, asks } = useModUi();
  const isAsking = engineAsking || asks.length > 0;
  const pane = panes.find((row) => row.isFull === true);
  const plugin = pane?.plugin;
  const id = pane?.id;
  React.useEffect(() => {
    if (plugin !== undefined && id !== undefined && isAsking) void setPaneFull?.(plugin, id, false);
  }, [plugin, id, isAsking, setPaneFull]);
  if (!pane || isAsking) return null;
  return <ModFullPaneBody key={`${pane.plugin}\u0000${pane.id}`} pane={pane} />;
}

function ModFullPaneBody({ pane }: { pane: ModUiPaneRow }) {
  const t = useT();
  const { setPaneFull } = useModUi();
  const ref = React.useRef<HTMLDivElement | null>(null);
  const cellsRef = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref, "node", cellsRef);
  const props = useModPaneProps(pane, "full", viewport.columns, viewport.rows);
  const drawn = useModRender("Pane", pane.id, props, viewport, pane.plugin);
  const leave = () => void setPaneFull?.(pane.plugin, pane.id, false);
  // A full pane takes the keys.
  React.useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div
      role="dialog"
      aria-label={pane.title}
      data-slot="mod-full-pane"
      data-testid={`mod-full-pane-${pane.plugin}-${pane.id}`}
      className="absolute inset-0 z-30 flex flex-col bg-background"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        leave();
      }}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-xs">
        <button
          type="button"
          aria-label={t("mods.pane.leaveFull")}
          title={t("mods.pane.leaveFull")}
          data-testid={`mod-full-pane-leave-${pane.plugin}-${pane.id}`}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          onClick={leave}
        >
          <ArrowLeftIcon className="size-3.5" />
        </button>
        <span className="font-mono text-[11px] text-muted-foreground">{pane.plugin}</span>
        <span className="min-w-0 truncate">{pane.title}</span>
      </div>
      <div
        ref={ref}
        tabIndex={-1}
        onKeyDown={pressModHotkey}
        style={paneBackgroundStyle(pane.backgroundColor)}
        data-testid={`mod-pane-${pane.plugin}-${pane.id}`}
        data-mod-component="Pane"
        data-mod-site={pane.id}
        data-mod-owner={pane.plugin}
        data-mod-placement="full"
        className="min-h-0 flex-1 overflow-auto outline-none [scrollbar-gutter:stable]"
      >
        <div ref={cellsRef} className="px-3 py-2">
          {drawn?.kind === "tree" ? <ModRenderTree tree={drawn.tree} site={{ component: "Pane", requestId: pane.id, plugin: drawn.plugin ?? pane.plugin }} /> : null}
        </div>
      </div>
    </div>
  );
}
