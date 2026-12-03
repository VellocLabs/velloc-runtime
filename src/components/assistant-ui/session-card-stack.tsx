import * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import {
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  FileDiffIcon,
  FileIcon,
  GripVerticalIcon,
  PlugIcon,
  ImageIcon,
  StickyNoteIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { baseName } from "@/utils/paths";
import type { TurnDiffMeta } from "@/utils/turnDiffs";
import { useT, type TranslateFn } from "@/browser/webview/i18n";
import type { MessageKey } from "@/browser/webview/i18n/messages/en";
import {
  defaultSessionCardPrefs,
  moveShownSessionCard,
  outputFileKind,
  CARD_LIST_FOLDED_LIMIT,
  sessionChangeFigures,
  setSessionCardHidden,
  SESSION_CARD_IDS,
  type OutputFileKind,
  type SessionCardId,
  type SessionCardPrefs,
  type SessionChangeFigures,
} from "@/browser/webview/layout/sessionCards";
import {
  loadSessionCardPrefs,
  saveSessionCardPrefs,
} from "@/browser/webview/layout/layoutStorage";
import { useBackgroundTasksContext } from "./background-tasks-context";
import { useSessionConnectors } from "./session-connectors-context";
import { McpServerDetailDialog } from "./mcp-server-detail-dialog";
import { SessionTasksList } from "./session-tasks-card";
import { useRightPanelContent } from "./right-panel-content-context";
import type { NexusAgentChangeSection } from "@/browser/bridge/protocol/ui";

/**
 * The session card stack (F-9) at the transcript's top right: information
 * cards (Outputs, Changes, Connectors, Background tasks), each drawn only while it has
 * something to show, in the person's order and Show choices. Docked only
 * while the chat is wide enough; otherwise the cards open as a popover from
 * the topbar toggle.
 */

/** The stack's form for this thread: docked, or the popover — open, and how it closes itself. */
export type SessionCardsPopover = { docked?: boolean; open: boolean; onClose: () => void };
export const SessionCardsPopoverContext = React.createContext<SessionCardsPopover | null>(null);

/** The session's stored change figures (F-9): what the Outputs and Changes
 *  cards draw until the computed history arrives. */
export const SessionChangeFiguresContext = React.createContext<SessionChangeFigures | null>(null);

/** The session's background sub-agents that changed files (F-2): the Changes
 *  card lists each under the session's own figures. */
export const AgentChangesContext = React.createContext<readonly NexusAgentChangeSection[]>([]);

/** A sub-agent's line in the Changes card: its name and summed counts. */
export type AgentChangeLine = { taskId: string; name: string; plusLines: number; minusLines: number };

/** One line per sub-agent section with changed lines, in section order. */
export function agentChangeLines(sections: readonly NexusAgentChangeSection[]): AgentChangeLine[] {
  const lines: AgentChangeLine[] = [];
  for (const section of sections) {
    let plusLines = 0;
    let minusLines = 0;
    for (const turn of section.turns) {
      plusLines += turn.stats.plusLines;
      minusLines += turn.stats.minusLines;
    }
    if (plusLines === 0 && minusLines === 0) continue;
    const name = section.description.trim() || section.agentType || section.taskId;
    lines.push({ taskId: section.taskId, name, plusLines, minusLines });
  }
  return lines;
}

const OUTPUT_ICON: Record<OutputFileKind, LucideIcon> = {
  code: CodeXmlIcon,
  image: ImageIcon,
  note: StickyNoteIcon,
  file: FileIcon,
};

const CARD_LABEL_KEY: Record<SessionCardId, MessageKey> = {
  outputs: "sessionCards.outputs",
  changes: "sessionCards.changes",
  connectors: "sessionCards.connectors",
  tasks: "sessionCards.tasks",
};

// Every stack on the page shows the same choices: a change in one is heard by
// the others (another session's thread, mounted but hidden).
const prefsListeners = new Set<(prefs: SessionCardPrefs) => void>();

export function useSessionCardPrefs(): [SessionCardPrefs, (next: SessionCardPrefs) => void] {
  const [prefs, setPrefs] = React.useState(loadSessionCardPrefs);
  React.useEffect(() => {
    prefsListeners.add(setPrefs);
    return () => {
      prefsListeners.delete(setPrefs);
    };
  }, []);
  const write = React.useCallback((next: SessionCardPrefs) => {
    saveSessionCardPrefs(next);
    for (const listener of Array.from(prefsListeners)) listener(next);
  }, []);
  return [prefs, write];
}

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
const SHOW_MORE_CLASS =
  "mt-0.5 flex h-8 w-full items-center rounded-lg px-1 text-start text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring";
const CHANGES_ROW_CLASS =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent";
const MENU_ROW_CLASS =
  "flex h-6 w-full cursor-default select-none items-center gap-2 rounded-md px-1.5 text-start text-[13px] outline-none data-[highlighted]:bg-highlight";

export function SessionCardStack({ history }: { history: TurnDiffMeta[] | null }) {
  const popover = React.useContext(SessionCardsPopoverContext);
  if (popover?.docked) return <CardStack history={history} placement="docked" />;
  if (popover?.open) return <CardStack history={history} placement="popover" onClose={popover.onClose} />;
  return null;
}

/** Card style in the popover: one card, the information cards in it divided by rules. */
const FLAT_CARD_CLASS = "group/card flex flex-col p-2 text-foreground";

function CardStack({
  history,
  placement,
  onClose,
}: {
  history: TurnDiffMeta[] | null;
  placement: "docked" | "popover";
  onClose?: () => void;
}) {
  const t = useT();
  const flat = placement === "popover";
  // Set by a press in the popover or in its Show menu (portaled, so it marks
  // the press itself) before the document listener reads it.
  const pressInsideRef = React.useRef(false);
  const markPressInside = React.useCallback(() => {
    pressInsideRef.current = true;
  }, []);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  // The server detail is a dialog over the popover: while it is open, presses
  // and keys belong to it.
  const [detailName, setDetailName] = React.useState<string | null>(null);
  const serversDialogOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (placement !== "popover") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !serversDialogOpenRef.current) onCloseRef.current?.();
    };
    const onPress = (event: PointerEvent) => {
      const inside = pressInsideRef.current;
      pressInsideRef.current = false;
      if (serversDialogOpenRef.current) return;
      const target = event.target instanceof Element ? event.target : null;
      // The topbar toggle closes it through its own click.
      if (inside || target?.closest('[data-testid="topbar-session-cards"]')) return;
      onCloseRef.current?.();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [placement]);
  const { openFile, openDiff } = useRightPanelContent();
  const { runningTaskCount } = useBackgroundTasksContext();
  const [prefs, writePrefs] = useSessionCardPrefs();
  const [connectorsOpen, setConnectorsOpen] = React.useState(false);
  const { servers, openMcpSettings, auth } = useSessionConnectors();
  // The detail is open exactly while its server is listed.
  const detailServer =
    detailName === null ? null : (servers.find((server) => server.name === detailName) ?? null);
  serversDialogOpenRef.current = detailServer !== null;
  // A server that leaves the list closes its detail; it does not reopen when
  // the server comes back.
  React.useEffect(() => {
    if (detailName !== null && detailServer === null) setDetailName(null);
  }, [detailName, detailServer]);
  const connected = React.useMemo(
    () => servers.filter((server) => server.status === "connected").map((server) => server.name),
    [servers],
  );
  // Servers waiting for a sign-in (F-10) are listed too, after the connected ones.
  const waiting = React.useMemo(
    () => servers.filter((server) => server.status === "needs-auth").map((server) => server.name),
    [servers],
  );
  // Servers that could not connect are listed last, so a missing connector is never silent.
  const failed = React.useMemo(
    () => servers.filter((server) => server.status === "failed").map((server) => server.name),
    [servers],
  );
  const [outputsOpen, setOutputsOpen] = React.useState(true);
  const [outputsAll, setOutputsAll] = React.useState(false);
  const [tasksOpen, setTasksOpen] = React.useState(false);
  const [changesOpen, setChangesOpen] = React.useState(true);
  const [changesAll, setChangesAll] = React.useState(false);
  const storedFigures = React.useContext(SessionChangeFiguresContext);
  const figures = React.useMemo(
    () => (history ? sessionChangeFigures(history) : (storedFigures ?? sessionChangeFigures(null))),
    [history, storedFigures],
  );
  const runningTasks = runningTaskCount ?? 0;
  const agentSections = React.useContext(AgentChangesContext);
  const agentLines = React.useMemo(() => agentChangeLines(agentSections), [agentSections]);

  const hasContent: Record<SessionCardId, boolean> = {
    outputs: figures.createdFiles.length > 0,
    changes: figures.plusLines > 0 || figures.minusLines > 0 || agentLines.length > 0,
    connectors: connected.length > 0 || waiting.length > 0 || failed.length > 0,
    tasks: runningTasks > 0,
  };
  const shown = prefs.order.filter((id) => hasContent[id] && !prefs.hidden.includes(id));
  const drag = useCardDrag(shown, (from, to) =>
    writePrefs(moveShownSessionCard(prefs, shown, from, to)),
  );

  const drawsNothing = placement === "docked" && shown.length === 0;
  // The server detail closes with the stack, so it never reopens on its own.
  React.useEffect(() => {
    if (drawsNothing) setDetailName(null);
  }, [drawsNothing]);

  if (drawsNothing) return null;

  const renderCard = (id: SessionCardId): React.ReactNode => {
    const label = t(CARD_LABEL_KEY[id]);
    const handle = drag.handleProps(id, label, t);
    if (id === "outputs") {
      const files = figures.createdFiles;
      const count = files.length;
      const listed = outputsAll ? files : files.slice(0, CARD_LIST_FOLDED_LIMIT);
      return (
        <InfoCard
          id={id}
          flat={flat}
          label={label}
          handle={handle}
          expanded={outputsOpen}
          onActivate={() => setOutputsOpen((open) => !open)}
          summary={
            outputsOpen ? null : count === 1 ? t("sessionCards.outputsOne") : t("sessionCards.outputsMany", { count })
          }
        >
          {outputsOpen ? (
            <TooltipProvider delayDuration={400}>
              <ul className="mt-1 flex flex-col" data-testid="session-card-outputs-list">
                {listed.map((path) => {
                  const Icon = OUTPUT_ICON[outputFileKind(path)];
                  return (
                    <li key={path}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            disabled={!openFile}
                            data-testid="session-card-output"
                            data-path={path}
                            onClick={() => openFile?.({ path })}
                            className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            <Icon
                              aria-hidden
                              data-kind={outputFileKind(path)}
                              strokeWidth={1.5}
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                            <span className="truncate">{baseName(path)}</span>
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="left" className="max-w-96 break-all font-mono">
                          {path}
                        </TooltipContent>
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
              {count > CARD_LIST_FOLDED_LIMIT ? (
                <button
                  type="button"
                  data-testid="session-card-outputs-more"
                  aria-expanded={outputsAll}
                  onClick={() => setOutputsAll((all) => !all)}
                  className={SHOW_MORE_CLASS}
                >
                  {outputsAll ? t("sessionCards.showLess") : t("sessionCards.showMore")}
                </button>
              ) : null}
            </TooltipProvider>
          ) : null}
        </InfoCard>
      );
    }
    if (id === "changes") {
      const openHistory = openDiff ? () => openDiff({ kind: "turnHistory" }) : undefined;
      const totals = <LineCounts plusLines={figures.plusLines} minusLines={figures.minusLines} />;
      // With sub-agent lines the header folds the list; without, it opens the Diff view.
      if (agentLines.length === 0) {
        return (
          <InfoCard
            id={id}
            flat={flat}
            label={label}
            handle={handle}
            onActivate={openHistory}
            activateLabel={t("diff.showSessionChangesAria")}
            summary={totals}
          />
        );
      }
      const ownLines = figures.plusLines > 0 || figures.minusLines > 0;
      // Folded with no lines of its own, the header sums the sub-agents' lines.
      const foldedSummary =
        changesOpen || ownLines ? totals : (
          <LineCounts
            plusLines={agentLines.reduce((sum, line) => sum + line.plusLines, 0)}
            minusLines={agentLines.reduce((sum, line) => sum + line.minusLines, 0)}
          />
        );
      const listedAgents = changesAll ? agentLines : agentLines.slice(0, CARD_LIST_FOLDED_LIMIT);
      return (
        <InfoCard
          id={id}
          flat={flat}
          label={label}
          handle={handle}
          expanded={changesOpen}
          onActivate={() => setChangesOpen((open) => !open)}
          summary={foldedSummary}
        >
          {changesOpen ? (
            <>
              <ul className="mt-1 flex flex-col" data-testid="session-card-changes-agents">
                {ownLines ? (
                  <li>
                    <button
                      type="button"
                      disabled={!openHistory}
                      data-testid="session-card-changes-session"
                      title={t("diff.showSessionChangesAria")}
                      onClick={openHistory}
                      className={CHANGES_ROW_CLASS}
                    >
                      <FileDiffIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{t("diff.thisSession")}</span>
                      <span className="shrink-0 text-[12px]">{totals}</span>
                    </button>
                  </li>
                ) : null}
                {listedAgents.map((line) => (
                  <li key={line.taskId}>
                    <button
                      type="button"
                      title={line.name}
                      disabled={!openHistory}
                      data-testid="session-card-changes-agent"
                      aria-label={t("diff.agentSectionAria", { name: line.name })}
                      onClick={openHistory}
                      className={CHANGES_ROW_CLASS}
                    >
                      <BotIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{line.name}</span>
                      <span className="shrink-0 text-[12px]">
                        <LineCounts plusLines={line.plusLines} minusLines={line.minusLines} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {agentLines.length > CARD_LIST_FOLDED_LIMIT ? (
                <button
                  type="button"
                  data-testid="session-card-changes-more"
                  aria-expanded={changesAll}
                  onClick={() => setChangesAll((all) => !all)}
                  className={SHOW_MORE_CLASS}
                >
                  {changesAll ? t("sessionCards.showLess") : t("sessionCards.showMore")}
                </button>
              ) : null}
            </>
          ) : null}
        </InfoCard>
      );
    }
    if (id === "connectors") {
      return (
        <InfoCard
          id={id}
          flat={flat}
          label={label}
          handle={handle}
          expanded={connectorsOpen}
          onActivate={() => setConnectorsOpen((open) => !open)}
          summary={
            connected.length === 0
              ? waiting.length > 0
                ? t("sessionCards.connectorsNeedSignIn", { count: waiting.length })
                : t("sessionCards.connectorsFailed", { count: failed.length })
              : connected.length === 1
                ? t("sessionCards.connectorsConnectedOne")
                : t("sessionCards.connectorsConnected", { count: connected.length })
          }
        >
          {connectorsOpen ? (
            <ul className="mt-1 flex flex-col" data-testid="session-card-connectors-list">
              {[...connected, ...waiting, ...failed].map((name) => {
                const needsAuth = waiting.includes(name);
                const notConnected = failed.includes(name);
                const signInUrl = servers.find((server) => server.name === name)?.signInUrl;
                const wantsCredentials = needsAuth && auth?.serverState(signInUrl)?.needsCredentials === true;
                return (
                  <li key={name}>
                    <button
                      type="button"
                      title={name}
                      data-testid="session-card-connector"
                      data-status={needsAuth ? "needs-auth" : notConnected ? "failed" : "connected"}
                      onClick={() => setDetailName(name)}
                      className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring"
                    >
                      <PlugIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{name}</span>
                      {needsAuth ? (
                        <span className="ms-auto shrink-0 text-warning text-xs">
                          {t(wantsCredentials ? "mcpServers.needsCredentials" : "mcpServers.needsAuth")}
                        </span>
                      ) : notConnected ? (
                        <span className="ms-auto shrink-0 text-destructive text-xs">
                          {t("sessionCards.connectorFailed")}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </InfoCard>
      );
    }
    return (
      <InfoCard
        id={id}
        flat={flat}
        label={label}
        handle={handle}
        expanded={tasksOpen}
        onActivate={() => setTasksOpen((open) => !open)}
        summary={
          tasksOpen
            ? null
            : runningTasks === 1
              ? t("sessionCards.tasksRunningOne")
              : t("sessionCards.tasksRunning", { count: runningTasks })
        }
      >
        {tasksOpen ? <SessionTasksList /> : null}
      </InfoCard>
    );
  };

  return (
    <>
    <ContextMenuPrimitive.Root>
      <ContextMenuPrimitive.Trigger asChild>
        <div
          role="region"
          aria-label={t("sessionCards.aria")}
          data-slot={flat ? "session-card-popover" : "session-card-stack"}
          data-testid={flat ? "session-card-popover" : "session-card-stack"}
          onPointerDownCapture={markPressInside}
          className={cn(
            "pointer-events-auto flex min-h-0 flex-col overflow-y-auto",
            flat ? "rounded-[10px] border border-border bg-background shadow-lg" : "gap-2.5",
          )}
        >
          {drag.order.map((id) => (
            <div
              key={id}
              ref={drag.refOf(id)}
              className={cn(flat && "border-border not-first:border-t", drag.dragging === id && "opacity-60")}
            >
              {renderCard(id)}
            </div>
          ))}
          {flat && drag.order.length === 0 ? (
            <p data-testid="session-card-popover-empty" className="px-3 py-2.5 text-[12px] text-muted-foreground">
              {t("sessionCards.empty")}
            </p>
          ) : null}
        </div>
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          data-testid="session-card-menu"
          onPointerDownCapture={markPressInside}
          className="z-50 min-w-[9rem] overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <ContextMenuPrimitive.Label className="px-1.5 py-1 font-medium text-[12px] text-muted-foreground">
            {t("sessionCards.show")}
          </ContextMenuPrimitive.Label>
          {SESSION_CARD_IDS.map((id) => (
            <ContextMenuPrimitive.CheckboxItem
              key={id}
              data-testid={`session-card-menu-${id}`}
              checked={!prefs.hidden.includes(id)}
              onCheckedChange={(checked) => writePrefs(setSessionCardHidden(prefs, id, checked !== true))}
              onSelect={(event) => event.preventDefault()}
              className={MENU_ROW_CLASS}
            >
              <span
                className={cn(
                  "flex size-3.5 items-center justify-center rounded-[3px] border",
                  prefs.hidden.includes(id) ? "border-border" : "border-primary bg-primary",
                )}
              >
                <ContextMenuPrimitive.ItemIndicator>
                  <CheckIcon aria-hidden strokeWidth={3} className="size-2.5 text-primary-foreground" />
                </ContextMenuPrimitive.ItemIndicator>
              </span>
              <span className="flex-1">{t(CARD_LABEL_KEY[id])}</span>
            </ContextMenuPrimitive.CheckboxItem>
          ))}
          <ContextMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-border" />
          <ContextMenuPrimitive.Item
            data-testid="session-card-menu-reset"
            onSelect={() => writePrefs(defaultSessionCardPrefs())}
            className={MENU_ROW_CLASS}
          >
            {t("sessionCards.reset")}
          </ContextMenuPrimitive.Item>
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
    <McpServerDetailDialog
      open={detailServer !== null}
      onOpenChange={(open) => {
        if (!open) setDetailName(null);
      }}
      server={detailServer}
      auth={auth}
      onManage={
        openMcpSettings
          ? () => {
              openMcpSettings();
              onCloseRef.current?.();
            }
          : undefined
      }
    />
    </>
  );
}

/** *+added −removed*, a zero side left out. */
function LineCounts({ plusLines, minusLines }: { plusLines: number; minusLines: number }) {
  return (
    <span className="tabular-nums">
      {plusLines > 0 ? <span className="text-diff-added">+{plusLines}</span> : null}
      {plusLines > 0 && minusLines > 0 ? " " : null}
      {minusLines > 0 ? <span className="text-diff-removed">−{minusLines}</span> : null}
    </span>
  );
}

type HandleProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { "data-testid"?: string };

function InfoCard({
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


/**
 * Reordering the information cards: a press on a card's grip drags it among
 * the shown cards (they make room as it passes), and the arrow keys on a
 * focused grip move it one place. `order` is `shown` as drawn mid-drag.
 */
function useCardDrag(
  shown: readonly SessionCardId[],
  onMove: (from: number, to: number) => void,
) {
  const nodes = React.useRef(new Map<SessionCardId, HTMLDivElement>());
  const [state, setState] = React.useState<{
    id: SessionCardId;
    from: number;
    to: number;
    centers: number[];
  } | null>(null);
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const onMoveRef = React.useRef(onMove);
  onMoveRef.current = onMove;
  const dragging = state !== null;

  // Move / release / cancel are heard on the window: a card moved down is
  // re-inserted, which releases the grip's pointer capture.
  React.useEffect(() => {
    if (!dragging) return;
    const onPointerMove = (event: PointerEvent) => {
      const now = stateRef.current;
      if (!now) return;
      const y = event.clientY;
      const to = now.centers.filter((center, index) => index !== now.from && center < y).length;
      if (to !== now.to) setState({ ...now, to });
    };
    const onPointerUp = () => {
      const now = stateRef.current;
      if (!now) return;
      setState(null);
      onMoveRef.current(now.from, now.to);
    };
    const onPointerCancel = () => setState(null);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [dragging]);

  const refOf = React.useCallback(
    (id: SessionCardId) => (node: HTMLDivElement | null) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    },
    [],
  );

  let order: readonly SessionCardId[] = shown;
  if (state && state.from !== state.to && state.from < shown.length) {
    const moved = [...shown];
    const [card] = moved.splice(state.from, 1);
    moved.splice(state.to, 0, card);
    order = moved;
  }

  const handleProps = (id: SessionCardId, label: string, t: TranslateFn): HandleProps => ({
    "aria-label": t("sessionCards.moveAria", { card: label }),
    title: t("sessionCards.moveHint"),
    "data-testid": `session-card-${id}-grip`,
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      const from = shown.indexOf(id);
      if (from < 0) return;
      event.preventDefault();
      const centers = shown.map((each) => {
        const rect = nodes.current.get(each)?.getBoundingClientRect();
        return rect ? rect.top + rect.height / 2 : 0;
      });
      setState({ id, from, to: from, centers });
    },
    onKeyDown: (event) => {
      const from = shown.indexOf(id);
      if (event.key === "ArrowUp" && from > 0) {
        event.preventDefault();
        onMove(from, from - 1);
      } else if (event.key === "ArrowDown" && from >= 0 && from < shown.length - 1) {
        event.preventDefault();
        onMove(from, from + 1);
      }
    },
  });

  return { order, dragging: state?.id ?? null, refOf, handleProps };
}
