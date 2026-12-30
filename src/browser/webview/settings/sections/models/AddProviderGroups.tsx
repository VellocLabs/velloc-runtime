/** Contract: the entries of the "Add provider" menu: every way to connect a model, whoever opens it, in three groups (F-17). */
import * as React from "react";

import {
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

import type { ConnectWay } from "../../../connectModel";
import type { Locale, TranslateFn } from "../../../i18n/translate";
import { ProviderIcon } from "../../../ProviderIcon";
import { isRouterMod } from "../../modRouterView";
import { modProviderName } from "../ModProviderEditor";
import { PROVIDER_GROUPS, type GroupedProviders } from "./providerGroups";

const FRAME_LASTS_MS = 3000;

/** The part of the menu a session's button asked for, framed until the time is over. */
function useFrame(asked: ConnectWay | null): ConnectWay | null {
  const [framed, setFramed] = React.useState(asked);
  React.useEffect(() => {
    setFramed(asked);
    if (!asked) return;
    const over = window.setTimeout(() => setFramed(null), FRAME_LASTS_MS);
    return () => window.clearTimeout(over);
  }, [asked]);
  return framed;
}

/** Which ends of the scrolling box around `inside` have more behind them. */
function useCutEnds(inside: React.RefObject<HTMLElement | null>): { top: boolean; bottom: boolean } {
  const [cut, setCut] = React.useState({ top: false, bottom: false });
  React.useEffect(() => {
    const box = inside.current?.closest("[data-radix-select-viewport]");
    if (!box) return;
    const read = () => {
      const top = box.scrollTop > 1;
      const bottom = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
      setCut((last) => (last.top === top && last.bottom === bottom ? last : { top, bottom }));
    };
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(box);
    if (inside.current) sizes.observe(inside.current);
    box.addEventListener("scroll", read, { passive: true });
    return () => {
      sizes.disconnect();
      box.removeEventListener("scroll", read);
    };
  }, [inside]);
  return cut;
}

/** The soft edge that shows that the list goes on. */
function CutEdge({ at, isCut }: { at: "top" | "bottom"; isCut: boolean }) {
  return (
    <div
      aria-hidden="true"
      data-testid={`models-add-cut-${at}`}
      data-cut={isCut ? "" : undefined}
      className={cn(
        "pointer-events-none sticky z-10 h-6 from-popover to-transparent transition-opacity motion-reduce:transition-none",
        at === "top" ? "top-0 -mb-6 bg-linear-to-b" : "bottom-0 -mt-6 bg-linear-to-t",
        isCut ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

export function AddProviderGroups({
  groups,
  asked,
  locale,
  t,
  children,
}: {
  groups: GroupedProviders;
  /** The group a session's button asked for: it is pointed out, and nothing else changes. */
  asked: ConnectWay | null;
  locale: Locale;
  t: TranslateFn;
  /** The entries that name no provider; they are the last group. */
  children: React.ReactNode;
}) {
  const framed = useFrame(asked);
  const root = React.useRef<HTMLDivElement>(null);
  const cut = useCutEnds(root);
  React.useEffect(() => {
    if (!asked) return;
    // Once the menu is placed it puts the focus on its very first entry; from there it goes to the group asked for.
    // Watched by frame: a window that is not in front gets no focus event.
    let frame = requestAnimationFrame(function move() {
      if (!root.current?.contains(document.activeElement)) {
        frame = requestAnimationFrame(move);
        return;
      }
      const group = root.current.querySelector<HTMLElement>(`[data-way="${asked}"]`);
      group?.scrollIntoView({ block: "nearest" });
      group?.querySelector<HTMLElement>('[role="option"]')?.focus({ preventScroll: true });
      group?.firstElementChild?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [asked]);
  const shown = PROVIDER_GROUPS.filter(({ way }) => way === "more" || groups[way].length > 0);
  return (
    // The margins keep what is scrolled to clear of the soft edges.
    <div
      ref={root}
      role="presentation"
      className="[&_[role=option]]:scroll-my-6 [&_[role=option]]:py-1"
    >
      <CutEdge at="top" isCut={cut.top} />
      {shown.map(({ way, label }, index) => (
        <React.Fragment key={way}>
          {index > 0 ? <SelectSeparator className="my-1 h-px bg-border" /> : null}
          <SelectGroup
            data-testid={`models-add-group-${way}`}
            data-way={way}
            data-framed={framed === way ? "" : undefined}
            className={cn(
              "rounded-md p-0.5 outline-2 outline-transparent -outline-offset-2 transition-[outline-color] duration-500 motion-reduce:transition-none",
              framed === way && "outline-primary",
            )}
          >
            <SelectLabel className="scroll-my-6 px-2 py-1 text-muted-foreground text-xs">{t(label)}</SelectLabel>
            {way === "more" ? children : groups[way].map((provider) => (
              <SelectItem
                key={provider.id}
                value={provider.id}
                data-testid={`models-provider-select-option-${provider.id}`}
              >
                <span className="flex items-center gap-2">
                  <ProviderIcon svg={provider.iconSvg} />
                  {provider.mod ? modProviderName(provider, locale) : provider.label}
                  {isRouterMod(provider.mod) ? (
                    <span
                      className="text-muted-foreground text-xs"
                      data-testid={`models-provider-router-mark-${provider.id}`}
                    >
                      {t("settings.models.mod.kindRouter")}
                    </span>
                  ) : null}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </React.Fragment>
      ))}
      <CutEdge at="bottom" isCut={cut.bottom} />
    </div>
  );
}
