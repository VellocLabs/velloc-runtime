/**
 * The mods' underlay on the page (F-25 `ui.render` for `Underlay`): each
 * plugin's layer over the whole conversation, under everything the app
 * draws, the first on top. Display only: it takes no input, is hidden from
 * assistive technology, and is gone while a question or a permission ask
 * waits for the person, or they ask for less motion.
 */
import * as React from "react";
import { UNDERLAY_REQUEST_ID } from "@/mods/underlayLayers";
import { usePendingQuestionCount } from "@/browser/webview/pendingQuestionsStore";
import { isSiteHooked, useModUi } from "./mod-ui-context";
import { usePermissionAsk } from "./permission-ask-context";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import { useReducedMotion } from "./mod-theme";

/** Whether some loaded hook may draw the underlay, for a person who has not
 *  asked for less motion. */
export function useModUnderlayShown(): boolean {
  const { hooked } = useModUi();
  const isReduced = useReducedMotion();
  return !isReduced && isSiteHooked(hooked, "Underlay", UNDERLAY_REQUEST_ID);
}

function ModUnderlayBody({ isWorking }: { isWorking: boolean }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref, "node");
  const { pending } = usePermissionAsk();
  const isAsked = usePendingQuestionCount() > 0 || (pending !== undefined && pending !== null);
  const props = React.useMemo(
    () => ({ columns: viewport.columns, rows: viewport.rows, isWorking, view: {} }),
    [viewport.columns, viewport.rows, isWorking],
  );
  const drawn = useModRender("Underlay", UNDERLAY_REQUEST_ID, props, viewport);
  const layers = drawn?.kind === "tree" ? (drawn.sections ?? []) : [];
  return (
    <div
      ref={ref}
      data-slot="mod-underlay"
      data-testid="mod-underlay"
      data-mod-drawn={drawn?.kind ?? "pending"}
      hidden={isAsked}
      className="pointer-events-none absolute inset-0 -z-[5] overflow-hidden select-none"
      aria-hidden="true"
      inert
    >
      {layers.map((layer, index) => (
        <div
          key={layer.plugin}
          data-slot="mod-underlay-layer"
          data-plugin={layer.plugin}
          className="absolute inset-0 [&_[data-mod-tree]]:h-full [&_[data-mod-tree]]:w-full"
          style={{ zIndex: layers.length - index }}
        >
          <ModRenderTree tree={layer.tree} site={{ component: "Underlay", requestId: UNDERLAY_REQUEST_ID, plugin: layer.plugin }} />
        </div>
      ))}
    </div>
  );
}

/** The underlay, when some loaded hook draws it. `isWorking`: the session's
 *  turn is running. */
export function ModUnderlay({ isWorking = false }: { isWorking?: boolean }) {
  if (!useModUnderlayShown()) return null;
  return <ModUnderlayBody isWorking={isWorking} />;
}
