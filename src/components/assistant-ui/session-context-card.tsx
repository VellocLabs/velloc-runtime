import * as React from "react";
import { useCardExpanded, useCardOpen } from "./session-card-view";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useLocale, useT } from "@/browser/webview/i18n";
import type { MessageKey } from "@/browser/webview/i18n/messages/en";
import { useTokenUsageContext } from "@/browser/webview/TokenUsageIndicator";
import { baseName } from "@/utils/paths";
import type { ContextPanelFigures } from "@/engine/contextPanel";
import {
  contextFill,
  contextRowViews,
  contextThresholdOptions,
  formatPercent,
  formatTokens,
  type ContextFill,
  type ContextRowView,
  type ContextSwatch,
} from "@/browser/webview/layout/contextCardModel";
import { InfoCard, type HandleProps } from "./session-info-card";
import { useSessionRail } from "./session-rail-context";

/**
 * The rail's Context card (F-9): how full the window is against the
 * auto-compact threshold, by category, with the threshold picker and the
 * lists behind the categories. Measured by the runtime on open and after each
 * change of `refreshKey`.
 */

const SWATCH_CLASS: Record<ContextSwatch, string> = {
  c1: "bg-context-1",
  c2: "bg-context-2",
  c3: "bg-context-3",
  c4: "bg-context-4",
  other: "bg-context-other",
  buffer: "bg-muted-foreground/35",
  free: "bg-muted",
};

const FILL_CLASS: Record<ContextFill, string> = {
  normal: "bg-context-1",
  high: "bg-context-2",
  critical: "bg-destructive",
};

const ROW_LABEL: Record<ContextRowView["key"], MessageKey> = {
  mcpTools: "sessionRail.context.mcpTools",
  systemTools: "sessionRail.context.systemTools",
  messages: "sessionRail.context.messages",
  memoryFiles: "sessionRail.context.memoryFiles",
  systemPrompt: "sessionRail.context.systemPrompt",
  skills: "sessionRail.context.skills",
  mcpInstructions: "sessionRail.context.mcpInstructions",
  buffer: "sessionRail.context.buffer",
  free: "sessionRail.context.free",
};

/** Rows whose label carries an explanation on hover. */
const ROW_HINT: Partial<Record<ContextRowView["key"], MessageKey>> = {
  mcpTools: "sessionRail.context.mcpToolsHint",
  memoryFiles: "sessionRail.context.memoryFilesHint",
  skills: "sessionRail.context.skillsHint",
  mcpInstructions: "sessionRail.context.mcpInstructionsHint",
};

const LINE_CLASS = "flex h-7 min-w-0 items-center gap-2 px-1 text-[13px]";
const MENU_ITEM_CLASS =
  "flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[highlighted]:bg-highlight";

function Label({ text, hint }: { text: string; hint?: string }) {
  if (!hint) return <span className="min-w-0 flex-1 truncate">{text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="min-w-0 flex-1 truncate">
          <span className="underline decoration-dotted underline-offset-4">{text}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-64">
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

function Figures({ tokens, percent, locale }: { tokens: number; percent: string; locale: string }) {
  return (
    <>
      <span className="w-14 shrink-0 text-end text-muted-foreground tabular-nums">{formatTokens(tokens, locale)}</span>
      <span className="w-14 shrink-0 text-end tabular-nums">{percent}</span>
    </>
  );
}

function ListSection({
  testId,
  label,
  items,
  locale,
}: {
  testId: string;
  label: string;
  items: { name: string; detail?: string; tokens: number }[];
  locale: string;
}) {
  const [open, setOpen] = useCardExpanded(`context.${testId}`);
  return (
    <div data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        disabled={items.length === 0}
        onClick={() => setOpen(!open)}
        className={cn(LINE_CLASS, "w-full rounded-lg text-start outline-none hover:bg-highlight focus-visible:focus-ring disabled:hover:bg-transparent")}
      >
        <ChevronRightIcon aria-hidden strokeWidth={1.75} className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{items.length}</span>
      </button>
      {open ? (
        <ul className="ms-5 flex flex-col">
          {items.map((item) => (
            <li key={`${item.detail ?? ""}/${item.name}`} className="flex h-6 min-w-0 items-center gap-2 px-1 text-[12px]" title={item.detail}>
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{formatTokens(item.tokens, locale)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ThresholdPicker({ modelWindow, autoThreshold, locale }: { modelWindow: number; autoThreshold: number; locale: string }) {
  const t = useT();
  const usage = useTokenUsageContext();
  const autoCompact = usage?.autoCompact;
  const choose = usage?.onSetAutoCompactWindow;
  const current = autoCompact?.windowTokens ?? "auto";
  const options = contextThresholdOptions(modelWindow);
  const editable = !!choose && autoCompact?.enabled !== false && !autoCompact?.lockedBy && autoCompact?.canSave !== false;
  const autoLabel = t("sessionRail.context.thresholdAuto", { value: formatTokens(autoThreshold, locale) });
  const currentLabel = current === "auto" ? autoLabel : formatTokens(current, locale);
  if (autoCompact?.enabled === false) {
    return (
      <div className="flex items-center gap-2 px-1 text-[13px]">
        <span className="min-w-0 flex-1 truncate">{t("sessionRail.context.threshold")}</span>
        <span className="text-muted-foreground">{t("tokenUsage.autoCompactOff")}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 px-1 text-[13px]">
        <span className="min-w-0 flex-1 truncate">{t("sessionRail.context.threshold")}</span>
        <DropdownMenuPrimitive.Root>
          <DropdownMenuPrimitive.Trigger asChild disabled={!editable}>
            <button
              type="button"
              data-testid="session-context-threshold"
              className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 outline-none hover:bg-highlight focus-visible:focus-ring disabled:opacity-60 disabled:hover:bg-transparent"
            >
              {currentLabel}
              <ChevronDownIcon aria-hidden strokeWidth={1.75} className="size-3.5 text-muted-foreground" />
            </button>
          </DropdownMenuPrimitive.Trigger>
          <DropdownMenuPrimitive.Portal>
            <DropdownMenuPrimitive.Content
              align="end"
              sideOffset={4}
              data-testid="session-context-threshold-menu"
              className="z-50 min-w-[11rem] rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
            >
              {(["auto", ...options] as const).map((value) => (
                <DropdownMenuPrimitive.Item
                  key={String(value)}
                  data-testid={`session-context-threshold-${value}`}
                  onSelect={() => choose?.(value)}
                  className={MENU_ITEM_CLASS}
                >
                  <span className="flex-1">{value === "auto" ? autoLabel : formatTokens(value, locale)}</span>
                  {value === "auto" ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {t("sessionRail.context.recommended")}
                    </span>
                  ) : null}
                  <CheckIcon aria-hidden className={cn("size-4 text-primary", value === current ? "visible" : "invisible")} />
                </DropdownMenuPrimitive.Item>
              ))}
            </DropdownMenuPrimitive.Content>
          </DropdownMenuPrimitive.Portal>
        </DropdownMenuPrimitive.Root>
      </div>
      <p className="px-1 text-[12px] text-muted-foreground leading-[16px]">{t("sessionRail.context.thresholdHint")}</p>
    </div>
  );
}

export function ContextCard({ flat, label, handle }: { flat: boolean; label: string; handle: HandleProps }) {
  const t = useT();
  const locale = useLocale();
  const rail = useSessionRail();
  const usage = useTokenUsageContext();
  const [open, toggleOpen] = useCardOpen("context", false);
  const [figures, setFigures] = React.useState<ContextPanelFigures | null>(null);
  const [unavailable, setUnavailable] = React.useState(false);
  const load = rail?.loadContextPanel;
  const windowChoice = usage?.autoCompact?.windowTokens ?? "auto";
  const refreshKey = `${rail?.refreshKey ?? ""}|${windowChoice}|${usage?.modelId ?? ""}`;

  React.useEffect(() => {
    if (!load) return;
    let live = true;
    void load().then(
      (next) => {
        if (!live) return;
        if (next) setFigures(next);
        setUnavailable(next === null);
      },
      () => {
        if (live) setUnavailable(true);
      },
    );
    return () => {
      live = false;
    };
  }, [load, refreshKey]);

  const percent = figures && figures.windowTokens > 0 ? (figures.usedTokens / figures.windowTokens) * 100 : 0;
  const views = figures ? contextRowViews(figures) : null;
  return (
    <InfoCard
      id="context"
      flat={flat}
      label={label}
      handle={handle}
      expanded={open}
      onActivate={toggleOpen}
      summary={
        open || !figures ? null : (
          <span data-testid="session-context-summary" className="inline-flex items-center gap-2">
            <span>{t("sessionRail.context.percent", { percent: Math.round(percent) })}</span>
            <span aria-hidden className="h-1.5 w-10 overflow-hidden rounded-full bg-muted">
              <span
                className={cn("block h-full rounded-full", FILL_CLASS[contextFill(percent)])}
                style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
              />
            </span>
          </span>
        )
      }
    >
      {open && figures && views ? (
        <TooltipProvider delayDuration={400}>
        <div data-testid="session-card-context-body" className="mt-1 flex flex-col gap-2">
          <div className="flex items-baseline gap-2 px-1 text-[13px]">
            <span data-testid="session-context-used" className="min-w-0 flex-1 truncate font-medium">
              {t("sessionRail.context.usedPercent", { percent: Math.round(percent) })}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatTokens(figures.usedTokens, locale)} / {formatTokens(figures.windowTokens, locale)}
            </span>
          </div>
          <div aria-hidden className="mx-1 flex h-1.5 gap-px overflow-hidden rounded-full bg-muted">
            {[...views.used, ...views.reserve.filter((row) => row.key === "buffer")].map((row) => (
              <span key={row.key} className={SWATCH_CLASS[row.swatch]} style={{ width: `${row.percent}%`, minWidth: row.tokens > 0 ? 2 : 0 }} />
            ))}
          </div>
          <ThresholdPicker modelWindow={figures.modelWindowTokens} autoThreshold={figures.autoThresholdTokens} locale={locale} />
          <div className="flex flex-col">
            {views.used.map((row) => (
              <div key={row.key} data-testid={`session-context-row-${row.key}`} className={LINE_CLASS}>
                <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[3px]", SWATCH_CLASS[row.swatch])} />
                <Label text={t(ROW_LABEL[row.key])} hint={ROW_HINT[row.key] ? t(ROW_HINT[row.key]!) : undefined} />
                <Figures tokens={row.tokens} percent={formatPercent(row.percent)} locale={locale} />
              </div>
            ))}
          </div>
          <div className="flex flex-col">
            {views.reserve.map((row) => (
              <div key={row.key} data-testid={`session-context-row-${row.key}`} className={LINE_CLASS}>
                <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[3px] border border-border", SWATCH_CLASS[row.swatch])} />
                <Label text={t(ROW_LABEL[row.key])} />
                <Figures tokens={row.tokens} percent={formatPercent(row.percent)} locale={locale} />
              </div>
            ))}
            {figures.deferredMcpTokens > 0 ? (
              <div data-testid="session-context-row-deferredMcp" className={LINE_CLASS}>
                <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-muted-foreground/35" />
                <Label text={t("sessionRail.context.deferredMcp")} hint={t("sessionRail.context.deferredHint")} />
                <Figures tokens={figures.deferredMcpTokens} percent="—" locale={locale} />
              </div>
            ) : null}
            {figures.deferredSystemTokens > 0 ? (
              <div data-testid="session-context-row-deferredSystem" className={LINE_CLASS}>
                <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-muted-foreground/35" />
                <Label text={t("sessionRail.context.deferredSystem")} hint={t("sessionRail.context.deferredHint")} />
                <Figures tokens={figures.deferredSystemTokens} percent="—" locale={locale} />
              </div>
            ) : null}
          </div>
          <div className="flex flex-col border-border border-t pt-1">
            <ListSection
              testId="session-context-list-mcp"
              label={t("sessionRail.context.mcpTools")}
              items={figures.mcpTools.map((tool) => ({ name: tool.name, detail: tool.serverName, tokens: tool.tokens }))}
              locale={locale}
            />
            <ListSection
              testId="session-context-list-memory"
              label={t("sessionRail.context.memoryFiles")}
              items={figures.memoryFiles.map((file) => ({ name: baseName(file.path), detail: file.path, tokens: file.tokens }))}
              locale={locale}
            />
            <ListSection
              testId="session-context-list-skills"
              label={t("sessionRail.context.skills")}
              items={figures.skills.map((skill) => ({ name: skill.name, tokens: skill.tokens }))}
              locale={locale}
            />
            {figures.deferredMcpTools.length > 0 ? (
              <ListSection
                testId="session-context-list-deferred"
                label={t("sessionRail.context.deferredMcp")}
                items={figures.deferredMcpTools.map((tool) => ({ name: tool.name, detail: tool.serverName, tokens: tool.tokens }))}
                locale={locale}
              />
            ) : null}
          </div>
        </div>
        </TooltipProvider>
      ) : open ? (
        <p className="px-1 py-1 text-[12px] text-muted-foreground">
          {t(unavailable ? "sessionRail.context.unavailable" : "sessionRail.context.measuring")}
        </p>
      ) : null}
    </InfoCard>
  );
}
