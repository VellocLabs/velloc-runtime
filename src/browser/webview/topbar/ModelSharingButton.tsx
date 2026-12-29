/**
 * Contract: the top bar's way to the sharing screen (F-47): shown while sharing
 * is on, or while its screen is open. The badge counts the people using the
 * models now, or first what needs the person; its ground breathes.
 */
import * as React from "react";
import { Share2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { useT } from "../i18n";
import { sharingButtonLook, type SharingButtonLook } from "../modelSharing/sharingStatus";
import { ModelSharingContext, useModelSharingPart, type ModelSharingSource } from "../modelSharing/useModelSharing";
import { appBadgeText } from "./PluginTopbarItems";
import { FOLD_ATTR } from "./useTopbarFit";

export type ModelSharingButtonState = SharingButtonLook & { source: ModelSharingSource; toggle: () => void };

/** Null while there is no button. */
export function useModelSharingButton(): ModelSharingButtonState | null {
  const t = useT();
  const source = React.useContext(ModelSharingContext);
  const shown = source?.shown ?? false;
  const look = useModelSharingPart(source?.conn, state => sharingButtonLook(state, shown, t));
  if (!source || !look) return null;
  return { ...look, source, toggle: source.shown ? source.close : source.open };
}

export function ModelSharingButton({ state }: { state: ModelSharingButtonState }) {
  const t = useT();
  const { shown } = state.source;
  const badge = appBadgeText(state.badge?.count);
  const ref = React.useRef<HTMLButtonElement>(null);
  const wasShown = React.useRef(shown);
  React.useEffect(() => {
    // Closing the screen leaves the focus nowhere; it goes back to where the screen opens from.
    if (wasShown.current && !shown && document.activeElement === document.body) ref.current?.focus();
    wasShown.current = shown;
  }, [shown]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="icon-sm"
          className="relative"
          data-testid="topbar-model-sharing"
          {...{ [FOLD_ATTR]: "sharing" }}
          aria-label={t("topbar.modelSharing.open")}
          aria-description={state.text}
          aria-pressed={shown}
          onClick={state.toggle}
        >
          <Share2Icon className="size-4" />
          {badge ? (
            <span
              aria-hidden="true"
              data-testid="topbar-model-sharing-badge"
              data-kind={state.badge?.kind}
              className={cn(
                "pointer-events-none absolute right-0 top-px isolate flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-[3px] text-[10px] font-semibold leading-none",
                state.badge?.kind === "attention"
                  ? "bg-[color-mix(in_oklab,var(--destructive)_18%,var(--background))] text-destructive"
                  : "bg-[color-mix(in_oklab,var(--success)_20%,var(--background))] text-success",
              )}
            >
              <span className="absolute inset-0 -z-10 animate-sharing-breathe rounded-full bg-inherit motion-reduce:hidden" />
              {badge}
            </span>
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <div>{t("topbar.modelSharing.title")}</div>
        <div className="opacity-80">{state.text}</div>
      </TooltipContent>
    </Tooltip>
  );
}
