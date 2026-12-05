/**
 * The cells beside the prompt (F-25 `ui.render` for `BesidePrompt`): each
 * plugin's small cell in the free gutter right of the composer, standing on
 * the foot of the row under it, in the order the runtime settled. A cell's
 * floating Box reaches over the transcript; one anchored `"above"` stays
 * clear of the prompt and what is stacked on it. Display only: no keys, no
 * presses, skipped by selection, gone while a question or a permission ask
 * waits for the person.
 */
import * as React from "react";
import { BESIDE_PROMPT_REQUEST_ID, besideClipPath } from "@/mods/besidePromptCells";
import { usePendingQuestionCount } from "@/browser/webview/pendingQuestionsStore";
import { isSiteHooked, useModUi } from "./mod-ui-context";
import { usePermissionAsk } from "./permission-ask-context";
import { ModRenderTree, useModCellWidth, useModRender } from "./mod-render";

/** The gutter's measures, in character cells: its own width, how far a
 *  floating Box may reach above the footer and in from the pane's right
 *  edge, and the px from the cells' foot up to the footer's top. */
export type BesideMeasures = { maxColumns: number; floatRows: number; floatColumns: number; anchorLift: number; clip: string | null };

const NO_ROOM: BesideMeasures = { maxColumns: 0, floatRows: 0, floatColumns: 0, anchorLift: 0, clip: null };

/** The gutter's measures from its node, the composer footer and the thread
 *  root around it, re-read as any of them resizes. */
export function useBesideMeasures(ref: React.RefObject<HTMLElement | null>): BesideMeasures {
  const cellWidth = useModCellWidth();
  const [measures, setMeasures] = React.useState<BesideMeasures>(NO_ROOM);
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const footer = node.closest<HTMLElement>(".aui-thread-viewport-footer") ?? node.parentElement ?? node;
    const root = node.closest<HTMLElement>(".aui-thread-root") ?? footer;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight) || 18;
      const box = node.getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      const rootBox = root.getBoundingClientRect();
      const next: BesideMeasures = {
        maxColumns: Math.max(0, Math.floor(node.clientWidth / cellWidth)),
        floatRows: Math.max(0, Math.floor((footerBox.top - rootBox.top) / lineHeight)),
        floatColumns: Math.max(0, Math.floor(rootBox.width / cellWidth)),
        anchorLift: Math.max(0, Math.round(box.bottom - footerBox.top)),
        clip: box.width > 0 && rootBox.width > 0
          ? besideClipPath(
              { left: box.left, top: box.top, width: box.width, height: box.height },
              footerBox.top,
              { left: rootBox.left, top: rootBox.top, right: rootBox.right },
            )
          : null,
      };
      setMeasures((prev) =>
        prev.maxColumns === next.maxColumns &&
        prev.floatRows === next.floatRows &&
        prev.floatColumns === next.floatColumns &&
        prev.anchorLift === next.anchorLift &&
        prev.clip === next.clip
          ? prev
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    observer.observe(footer);
    if (root !== footer) observer.observe(root);
    return () => observer.disconnect();
  }, [ref, cellWidth]);
  return measures;
}

function ModBesidePromptBody({ isWorking }: { isWorking: boolean }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const measures = useBesideMeasures(ref);
  const { pending } = usePermissionAsk();
  const isAsked = usePendingQuestionCount() > 0 || (pending !== undefined && pending !== null);
  const props = React.useMemo(
    () => ({
      maxColumns: measures.maxColumns,
      floatRows: measures.floatRows,
      floatColumns: measures.floatColumns,
      isWorking,
      view: {},
    }),
    [measures.maxColumns, measures.floatRows, measures.floatColumns, isWorking],
  );
  const drawn = useModRender("BesidePrompt", BESIDE_PROMPT_REQUEST_ID, props, undefined);
  const cells = drawn?.kind === "tree" ? (drawn.sections ?? []) : [];
  return (
    <div
      ref={ref}
      data-slot="mod-beside-prompt"
      data-testid="mod-beside-prompt"
      data-mod-drawn={drawn?.kind ?? "pending"}
      hidden={isAsked}
      // The gutter right of the composer: from its right edge to the thread's.
      className="pointer-events-none absolute bottom-4 left-full flex w-[max(0px,calc((100cqw-100%)/2-1rem))] select-none items-end gap-[1ch] ps-2 font-mono text-xs md:bottom-6"
      style={{ lineHeight: "1.5em", clipPath: measures.clip ?? undefined, ["--mod-anchor-lift" as string]: `${measures.anchorLift}px` }}
      aria-hidden="true"
      inert
    >
      {cells.map((cell) => (
        <div key={cell.plugin} data-slot="mod-beside-prompt-cell" data-plugin={cell.plugin} className="relative shrink-0">
          <ModRenderTree
            tree={cell.tree}
            site={{ component: "BesidePrompt", requestId: BESIDE_PROMPT_REQUEST_ID, plugin: cell.plugin }}
            floats
          />
        </div>
      ))}
    </div>
  );
}

/** The cells beside the prompt, when some loaded hook may draw them. Seat it
 *  inside the composer footer, whose right edge the gutter starts at.
 *  `isWorking`: the session's turn is running. */
export function ModBesidePrompt({ isWorking = false }: { isWorking?: boolean }) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "BesidePrompt", BESIDE_PROMPT_REQUEST_ID)) return null;
  return <ModBesidePromptBody isWorking={isWorking} />;
}
