import { useCallback, useEffect, useState } from "react";
import { MessagePrimitive } from "@assistant-ui/react";
import { cn } from "@/lib/utils";
import { rememberBounded } from "@/components/assistant-ui/boundedUiMemory";
import { PlanListItem } from "../tool-ui/plan/parts/ListItem";
import {
  useIsPartRevealTarget,
  usePartLineAttrs,
  useRevealSelf,
} from "./part-line-context";
import { Reasoning } from "./reasoning";
import { useT } from "@/browser/webview/i18n";
import { toolPlanRowOpenState } from "./tool-plan-row-open-state";

/** Component map for a reasoning row's expanded body. */
const REASONING_COMPONENTS = {
  Reasoning,
} as const;

type ReasoningPlanRowProps = {
  absoluteIndex: number;
  openKey: string;
  streaming: boolean;
  preview: string;
  isLast: boolean;
  isNew: boolean;
};

/**
 * A reasoning part as a row of the run, parallel to the tool rows: collapsed
 * it reads "Reasoning  <first line>", expanded it shows the whole thought.
 * The card header carries the LATEST thought while the run is live, so the
 * row stays closed by default like every other row. Its open state lives in
 * `toolPlanRowOpenState` like the tool rows', so a card remount (the live →
 * persisted swap, a regroup) does not close it.
 */
export function ReasoningPlanRow({
  absoluteIndex,
  openKey,
  streaming,
  preview,
  isLast,
  isNew,
}: ReasoningPlanRowProps) {
  const t = useT();
  const lineAttrs = usePartLineAttrs();
  const revealRef = useRevealSelf<HTMLLIElement>();
  const isRevealTarget = useIsPartRevealTarget();
  const [open, setOpen] = useState<boolean>(
    () => toolPlanRowOpenState.get(openKey) ?? false,
  );
  useEffect(() => {
    if (isRevealTarget) setOpen(true);
  }, [isRevealTarget]);
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      rememberBounded(toolPlanRowOpenState, openKey, next);
    },
    [openKey],
  );
  // A trailing thought is re-keyed once the call it leads into streams in;
  // an open row carries over to the new key.
  useEffect(() => {
    if (open) rememberBounded(toolPlanRowOpenState, openKey, true);
  }, [open, openKey]);

  const label = (
    <span className="flex min-w-0 gap-2" data-slot="plan-reasoning-row-label">
      <span className="shrink-0">{t("reasoning.label")}</span>
      {preview ? (
        <span className="min-w-0 truncate font-normal text-muted-foreground">
          {preview}
        </span>
      ) : null}
    </span>
  );

  return (
    <PlanListItem
      rowRef={revealRef}
      {...lineAttrs}
      status={streaming ? "in_progress" : "completed"}
      label={label}
      showConnector={!isLast}
      open={open}
      onOpenChange={handleOpenChange}
      className={cn(
        isNew &&
          "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300 motion-safe:ease-out",
      )}
    >
      <div
        data-slot="plan-reasoning-row-body"
        className="max-h-64 overflow-y-auto text-muted-foreground text-sm"
      >
        <MessagePrimitive.PartByIndex
          index={absoluteIndex}
          components={REASONING_COMPONENTS}
        />
      </div>
    </PlanListItem>
  );
}
