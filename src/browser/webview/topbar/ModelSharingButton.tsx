/**
 * Contract: the top bar's way to the sharing screen (F-47): shown while sharing
 * is on, or while its screen is open. A ring turns while someone's reply runs;
 * the badge counts what waits for the person.
 */
import * as React from "react";
import { Share2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { useLocale, useT } from "../i18n";
import { sharingButtonLook, type SharingButtonLook } from "../modelSharing/sharingStatus";
import { ModelSharingContext, useModelSharingPart, type ModelSharingSource } from "../modelSharing/useModelSharing";
import { appBadgeText } from "./PluginTopbarItems";
import { FOLD_ATTR } from "./useTopbarFit";

/** The ring outlives a reply by this much, so a run of short requests does not flicker. */
const RING_LINGER_MS = 2_000;

export type ModelSharingButtonState = SharingButtonLook & { source: ModelSharingSource; toggle: () => void };

/** Null while there is no button. */
export function useModelSharingButton(): ModelSharingButtonState | null {
  const t = useT();
  const locale = useLocale();
  const source = React.useContext(ModelSharingContext);
  const shown = source?.shown ?? false;
  const look = useModelSharingPart(source?.conn, state => sharingButtonLook(state, shown, t, locale));
  if (!source || !look) return null;
  return { ...look, source, toggle: source.shown ? source.close : source.open };
}

function useLinger(on: boolean): boolean {
  const [held, setHeld] = React.useState(on);
  React.useEffect(() => {
    if (on) {
      setHeld(true);
      return;
    }
    const timer = setTimeout(() => setHeld(false), RING_LINGER_MS);
    return () => clearTimeout(timer);
  }, [on]);
  return on || held;
}

export function ModelSharingButton({ state }: { state: ModelSharingButtonState }) {
  const t = useT();
  const { shown } = state.source;
  const busy = useLinger(state.busy);
  const badge = appBadgeText(state.badge);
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
          aria-busy={busy || undefined}
          onClick={state.toggle}
        >
          <Share2Icon className={busy ? "size-4 opacity-50" : "size-4"} />
          {busy ? (
            <span
              aria-hidden="true"
              data-testid="topbar-model-sharing-busy"
              className="pointer-events-none absolute inset-0.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground motion-reduce:animate-none"
            />
          ) : null}
          {badge ? (
            <span
              aria-hidden="true"
              data-testid="topbar-model-sharing-badge"
              className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--destructive)_16%,var(--background))] px-1 text-[10px] font-semibold leading-none text-destructive ring-1 ring-background"
            >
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
