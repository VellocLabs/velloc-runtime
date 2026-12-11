import * as React from "react";
import { useCardExpanded } from "./session-card-view";
import { CheckCheckIcon, Loader2Icon, SquareIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { durationLabel } from "@/utils/humanize/durationLabel";
import { useT } from "@/browser/webview/i18n";
import { loopTimerCountdown } from "@/browser/webview/loopTimers";
import type { NexusTaskSummaryRow } from "@/browser/bridge/protocol/ui";
import {
  SESSION_TASKS_RUNNING_LIMIT,
  TASK_KIND_ICON,
  sessionTaskCardRows,
  shellTaskTitle,
  taskRowLabelKey,
  taskRowOriginName,
} from "@/browser/webview/backgroundSubAgents";
import { useBackgroundTasksContext } from "./background-tasks-context";
import { useModAgentRow } from "./mod-agent-row";
import { isSiteHooked, useModUi } from "./mod-ui-context";

/**
 * The Background tasks card's unfolded body (F-9): the session's running
 * shells and subagents — at most five until Show more — each with its
 * elapsed time and a stop button, then how many finished. A running row opens
 * its detail in the side panel's Tasks view; the finished row opens the list.
 * A loop timer (F-15) shows the countdown to its next fire in place of an
 * elapsed time.
 */

const ROW_CLASS =
  "flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent";

export function SessionTasksList() {
  const t = useT();
  const { taskRows, openTasksList } = useBackgroundTasksContext();
  const { running, finished } = React.useMemo(() => sessionTaskCardRows(taskRows), [taskRows]);
  const [showAll, setShowAll] = useCardExpanded("tasks.all");
  const [stopping, setStopping] = React.useState<ReadonlySet<string>>(() => new Set());
  // A row a hook hides keeps its place in the tree (so it can come back) but
  // not one of the five places, nor a Show more.
  const [hiddenRows, setHiddenRows] = React.useState<ReadonlySet<string>>(() => new Set());
  const onHiddenChange = React.useCallback((sessionId: string, hidden: boolean) => {
    setHiddenRows((prev) => {
      if (prev.has(sessionId) === hidden) return prev;
      const next = new Set(prev);
      if (hidden) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);
  const now = useSecondClock(running.length > 0);

  // A stop or a hide is pending only while its row is running.
  React.useEffect(() => {
    setStopping((prev) => {
      if (prev.size === 0) return prev;
      const still = new Set([...prev].filter((id) => running.some((row) => row.sessionId === id)));
      return still.size === prev.size ? prev : still;
    });
    setHiddenRows((prev) => {
      if (prev.size === 0) return prev;
      const still = new Set([...prev].filter((id) => running.some((row) => row.sessionId === id)));
      return still.size === prev.size ? prev : still;
    });
  }, [running]);

  const isAgent = (row: NexusTaskSummaryRow): boolean => (row.type ?? "local_agent") === "local_agent";
  const shown = running.filter((row) => (isAgent(row) ? !hiddenRows.has(row.sessionId) : true));
  const overflow = shown.length > SESSION_TASKS_RUNNING_LIMIT;
  const visible = showAll || !overflow ? shown : shown.slice(0, SESSION_TASKS_RUNNING_LIMIT);
  const hid = running.filter((row) => isAgent(row) && hiddenRows.has(row.sessionId));

  const labelOf = (row: NexusTaskSummaryRow): string => {
    if (row.type === "local_bash") return shellTaskTitle(row).text;
    const key = taskRowLabelKey(row);
    return key ? t(key) : row.description;
  };
  const propsOf = (row: NexusTaskSummaryRow): TaskRowProps => ({
    row,
    label: labelOf(row),
    now,
    isStopping: stopping.has(row.sessionId),
    onStop: () => setStopping((prev) => new Set(prev).add(row.sessionId)),
  });

  return (
    <div className="mt-1 flex flex-col" data-testid="session-card-tasks-list">
      {hid.map((row) => (
        <ModAgentTaskRow key={row.sessionId} {...propsOf(row)} mountOnly onHiddenChange={onHiddenChange} />
      ))}
      {visible.map((row) => {
        const rowProps = propsOf(row);
        return isAgent(row) ? (
          <ModAgentTaskRow key={row.sessionId} {...rowProps} onHiddenChange={onHiddenChange} />
        ) : (
          <TaskRow key={row.sessionId} {...rowProps} />
        );
      })}
      {overflow ? (
        <button
          type="button"
          data-testid="session-card-tasks-more"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
          className={cn(ROW_CLASS, "text-muted-foreground")}
        >
          {showAll ? t("sessionCards.tasksShowLess") : t("sessionCards.tasksShowMore")}
        </button>
      ) : null}
      {finished > 0 ? (
        <button
          type="button"
          disabled={!openTasksList}
          data-testid="session-card-tasks-finished"
          onClick={() => openTasksList?.()}
          className={ROW_CLASS}
        >
          <CheckCheckIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {finished === 1
              ? t("sessionCards.tasksFinishedOne")
              : t("sessionCards.tasksFinished", { count: finished })}
          </span>
        </button>
      ) : null}
    </div>
  );
}

type TaskRowProps = {
  row: NexusTaskSummaryRow;
  label: string;
  now: number;
  isStopping: boolean;
  /** Marks the row stopping; the stop itself is the context's. */
  onStop: () => void;
};

/** One running task's row: its words (a mod's, for an agent, where one drew
 *  them), elapsed time or countdown, and a stop button. */
function TaskRow({ row, label, now, isStopping, onStop, words, title }: TaskRowProps & { words?: React.ReactNode; title?: string }) {
  const t = useT();
  const { stopTask, openTasksDrawer } = useBackgroundTasksContext();
  const kind = row.type ?? "local_agent";
  const Icon = TASK_KIND_ICON[kind];
  const shown = title ?? label;
  const originName = taskRowOriginName(row);
  const origin = originName ? t("backgroundTasks.viaAgent", { name: originName }) : null;
  // A fast call is one in-flight request: nothing to stop.
  const canStop = stopTask !== undefined && kind !== "local_fast";
  return (
    <div className="flex min-w-0 items-center" data-testid="session-card-task" data-task-kind={kind}>
      <button
        type="button"
        title={origin ? `${shown} · ${origin}` : shown}
        disabled={!openTasksDrawer}
        data-testid="session-card-task-open"
        onClick={() => openTasksDrawer?.(row.sessionId)}
        className={cn(ROW_CLASS, "flex-1")}
      >
        <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
        <span
          data-testid="session-card-task-label"
          className={cn("min-w-0 flex-1 truncate", kind === "local_bash" && shellTaskTitle(row).isCommand && "font-mono text-[12px]")}
        >
          {words ?? label}
        </span>
        {origin ? (
          <span data-testid="session-card-task-origin" className="min-w-0 max-w-[40%] shrink truncate text-muted-foreground text-[12px]">
            {origin}
          </span>
        ) : null}
        {kind === "local_timer" ? (
          <span data-testid="session-card-task-countdown" className="shrink-0 text-muted-foreground text-[12px] tabular-nums">
            {loopTimerCountdown(row.nextFireAt, now, t)}
          </span>
        ) : row.startedAt !== undefined ? (
          <span data-testid="session-card-task-elapsed" className="shrink-0 text-muted-foreground text-[12px] tabular-nums">
            {durationLabel(Math.max(0, now - row.startedAt))}
          </span>
        ) : null}
      </button>
      {canStop ? (
        <button
          type="button"
          aria-label={t("sessionCards.stopTask", { task: shown })}
          title={t("sessionCards.stopTaskHint")}
          disabled={isStopping}
          data-testid="session-card-task-stop"
          onClick={() => {
            onStop();
            stopTask(row.sessionId);
          }}
          className="ms-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring disabled:opacity-60"
        >
          {isStopping ? (
            <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
          ) : (
            <SquareIcon aria-hidden strokeWidth={1.75} className="size-3" />
          )}
        </button>
      ) : null}
    </div>
  );
}

/** A subagent's row, drawn by a mod where one hooks `AgentRow` (F-25): its
 *  words stand for the row's, and a hidden row is left out. */
function ModAgentTaskRow(props: TaskRowProps & {
  mountOnly?: boolean;
  onHiddenChange?: (sessionId: string, hidden: boolean) => void;
}) {
  const { row, label, mountOnly, onHiddenChange } = props;
  const { hooked } = useModUi();
  const isHooked = isSiteHooked(hooked, "AgentRow", row.sessionId);
  const drawing = useModAgentRow(row.sessionId, label, `${row.status}\u0000${row.description}\u0000${row.agentType ?? ""}`);
  // The first answer alone speaks for the row; before it, the card's own words stand.
  const answered = drawing !== undefined;
  const hidden = drawing?.hidden === true;
  React.useEffect(() => {
    if (answered) onHiddenChange?.(row.sessionId, hidden);
    else if (!isHooked) onHiddenChange?.(row.sessionId, false);
  }, [answered, hidden, isHooked, onHiddenChange, row.sessionId]);
  if (mountOnly || hidden) return null;
  return <TaskRow {...props} {...(drawing && drawing.drawn ? { words: drawing.words, title: drawing.title } : {})} />;
}

/** `Date.now()`, re-read every second while `active`. */
function useSecondClock(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}
