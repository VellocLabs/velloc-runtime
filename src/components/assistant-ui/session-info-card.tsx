import * as React from "react";
import { ChevronRightIcon, GripVerticalIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SessionCardId } from "@/browser/webview/layout/sessionCards";

/** The session card stack's shared card shell (F-9): a header row with label,
 *  chevron and summary, a drag grip, and the card's body. */

// Sizes are CSS px: an 8px card inset around a 26px header row.
const CARD_CLASS =
  "group/card pointer-events-auto flex flex-col rounded-[10px] border border-border bg-background p-2 text-foreground";
const HEADER_CLASS = "relative flex min-h-[26px] items-center";
const HEADER_BUTTON_CLASS =
  "flex min-h-[26px] min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-start outline-none focus-visible:focus-ring disabled:cursor-default";
const TITLE_CLASS = "shrink-0 truncate font-medium text-[12px] leading-[15px]";
const CHEVRON_CLASS = "size-3 shrink-0 text-muted-foreground transition-transform";
const SUMMARY_CLASS =
  "ms-auto min-w-0 truncate ps-1.5 font-normal text-[12px] text-muted-foreground leading-[15px]";
/** Card style in the popover: one card, the information cards in it divided by rules. */
const FLAT_CARD_CLASS = "group/card flex flex-col p-2 text-foreground";

export type HandleProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { "data-testid"?: string };

export function InfoCard({
  id,
  flat,
  label,
  summary,
  handle,
  expanded,
  onActivate,
  activateLabel,
  children,
}: {
  id: SessionCardId;
  flat?: boolean;
  label: string;
  summary: React.ReactNode;
  handle: HandleProps;
  /** Set on a card that unfolds in place; absent on one that opens a view. */
  expanded?: boolean;
  onActivate?: () => void;
  activateLabel?: string;
  children?: React.ReactNode;
}) {
  return (
    <section data-testid={`session-card-${id}`} className={flat ? FLAT_CARD_CLASS : CARD_CLASS}>
      <div className={HEADER_CLASS}>
        <button
          type="button"
          data-testid={`session-card-${id}-header`}
          aria-expanded={expanded}
          title={activateLabel}
          disabled={!onActivate}
          onClick={onActivate}
          className={HEADER_BUTTON_CLASS}
        >
          <span className={TITLE_CLASS}>{label}</span>
          {expanded === undefined ? null : (
            <ChevronRightIcon aria-hidden strokeWidth={1.75} className={cn(CHEVRON_CLASS, expanded && "rotate-90")} />
          )}
          <span
            data-testid={`session-card-${id}-summary`}
            className={cn(SUMMARY_CLASS, "group-hover/card:invisible group-has-[[data-grip]:focus-visible]/card:invisible")}
          >
            {summary}
          </span>
        </button>
        <button
          type="button"
          data-grip=""
          {...handle}
          className="absolute inset-y-0 right-0 flex w-12 cursor-grab touch-none items-center justify-end pe-0.5 text-muted-foreground opacity-0 outline-none transition-opacity hover:text-foreground focus-visible:opacity-100 active:cursor-grabbing group-hover/card:opacity-100 [&:focus-visible>span]:focus-ring"
        >
          <span className="flex size-5 items-center justify-center rounded">
            <GripVerticalIcon aria-hidden strokeWidth={2} className="size-3.5" />
          </span>
        </button>
      </div>
      {children}
    </section>
  );
}
