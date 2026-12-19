import { useRef, type FC } from "react";
import type { NexusTaskSummaryRow } from "@/browser/bridge/protocol/ui";
import { countRunning } from "@/browser/webview/backgroundSubAgents";
import { useAssistantState, useThreadRuntime } from "@assistant-ui/react";
import { Check, CircleDashed, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useT } from "@/browser/webview/i18n";
import type { MessageKey } from "@/browser/webview/i18n/messages/en";
import { resolveRunningIndicatorVisibility } from "@/components/assistant-ui/running-indicator";
import { useSessionBusy } from "@/components/assistant-ui/session-busy-context";
import type { TurnStep, TurnStepStatus } from "@/sessions/turnBoard";
import type { TurnTopicState } from "@/sessions/turnProtocol";
import { useBackgroundTasksContext } from "./background-tasks-context";
import { useTurnBoardContext } from "./turn-board-context";

const STATUS_LABEL: Record<TurnStepStatus, MessageKey> = {
  pending: "turnBoard.stepPending",
  in_progress: "turnBoard.stepInProgress",
  completed: "turnBoard.stepCompleted",
};

/** A step's status mark. */
const StepMark: FC<{ status: TurnStepStatus }> = ({ status }) => {
  if (status === "completed") {
    return (
      <span
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted-foreground"
        aria-hidden="true"
      >
        <Check className="size-3 text-background" strokeWidth={3} />
      </span>
    );
  }
  if (status === "in_progress") {
    return <Loader2 data-testid="turn-step-spinner" className="size-4 shrink-0 animate-spin text-foreground" aria-hidden="true" />;
  }
  return (
    <CircleDashed className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  );
};

/** Which step carries the running-tasks chip after its text: the step in progress, else the last step. */
export function runningTasksAnchor(steps: readonly TurnStep[]): number {
  const current = steps.findIndex((step) => step.status === "in_progress");
  return current >= 0 ? current : steps.length - 1;
}

/** The step list belongs to the running turn: it draws nothing once the turn has ended (F-41). */
export const TurnPlanCardView: FC<{
  goal?: string;
  steps: readonly TurnStep[];
  running: boolean;
  runningTaskCount: number;
  onOpenTasks?: () => void;
}> = ({ goal, steps, running, runningTaskCount, onOpenTasks }) => {
  const t = useT();
  if (!running || steps.length === 0) return null;
  const anchor = runningTaskCount > 0 ? runningTasksAnchor(steps) : -1;
  const tasksLabel =
    runningTaskCount === 1
      ? t("turnBoard.tasksRunningOne")
      : t("turnBoard.tasksRunning", { count: runningTaskCount });
  return (
    // No top margin: the last row's action line, kept while the turn runs, is the gap.
    <div data-testid="turn-plan-card-frame" className="mx-auto w-full max-w-(--thread-max-width) shrink-0 px-2">
      <div className="flex flex-col gap-2 rounded-[10px] border border-border bg-background px-4 py-3 text-sm text-foreground">
        {goal ? (
          <p data-testid="turn-plan-goal" className="font-medium">
            {goal}
          </p>
        ) : null}
        <ol data-testid="turn-plan-card" aria-label={goal || t("turnBoard.planLabel")} className="flex flex-col gap-2">
          {steps.map((step, index) => {
            const withChip = index === anchor;
            const chipClass = "shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-foreground";
            return (
              <li key={index} data-status={step.status} className="flex items-start gap-2">
                <span className="flex h-5 shrink-0 items-center">
                  <StepMark status={step.status} />
                </span>
                <span
                  data-testid="turn-step-text"
                  className={[
                    step.status === "completed" ? "text-muted-foreground" : "",
                    withChip ? "min-w-0 truncate" : "",
                  ].join(" ").trim() || undefined}
                >
                  <span className="sr-only">{t(STATUS_LABEL[step.status])} </span>
                  {step.text}
                </span>
                {withChip ? (
                  onOpenTasks ? (
                    <button
                      type="button"
                      data-testid="turn-plan-running-tasks"
                      onClick={onOpenTasks}
                      className={`${chipClass} hover:bg-highlight`}
                    >
                      {tasksLabel}
                    </button>
                  ) : (
                    <span data-testid="turn-plan-running-tasks" className={chipClass}>
                      {tasksLabel}
                    </span>
                  )
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
};

export const TurnClosingBoxView: FC<{
  closing: NonNullable<TurnTopicState["closing"]>;
  onReply?: (text: string) => void;
}> = ({ closing, onReply }) => {
  const t = useT();
  if (!closing.question) return null;
  return (
    <div className="mx-auto mt-4 w-full max-w-(--thread-max-width) shrink-0 px-2">
      <section
        data-testid="turn-closing-box"
        data-waiting={closing.waiting ? "true" : undefined}
        aria-label={t("turnBoard.closingLabel")}
        className="flex flex-col gap-2 rounded-[10px] border border-border bg-background px-4 py-3 text-sm text-foreground"
      >
        <p className="text-muted-foreground">{closing.summary}</p>
        <p className="font-medium">{closing.question}</p>
        {onReply && closing.replies.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {closing.replies.map((reply, index) => (
              <Button
                key={index}
                type="button"
                size="sm"
                variant={index === 0 ? "default" : "outline"}
                data-testid="turn-closing-reply"
                onClick={() => onReply(reply)}
              >
                {reply}
              </Button>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
};

function useTurnRunning(): boolean {
  const isRunning = useAssistantState((s) => s.thread.isRunning);
  const sessionBusy = useSessionBusy();
  return resolveRunningIndicatorVisibility({ isRunning, sessionBusy });
}

/** The run of each running task, by task id: the baseline `countRunningSince` compares against. */
export type RunningBaseline = ReadonlyMap<string, number | undefined>;

export function runningBaseline(rows: readonly NexusTaskSummaryRow[]): RunningBaseline {
  const runs = new Map<string, number | undefined>();
  for (const row of rows) if (row.status === "running") runs.set(row.sessionId, row.startedAt);
  return runs;
}

/** Running tasks whose run is not in `baseline`: started after it was taken, a resumed run included. */
export function countRunningSince(rows: readonly NexusTaskSummaryRow[], baseline: RunningBaseline): number {
  return countRunning(
    rows.filter((row) => !baseline.has(row.sessionId) || baseline.get(row.sessionId) !== row.startedAt),
  );
}

/** The chip counts only tasks started since the anchored step became the anchor (F-41). */
export function useStepRunningTaskCount(
  steps: readonly TurnStep[],
  rows: readonly NexusTaskSummaryRow[],
): number {
  const anchor = steps.length ? runningTasksAnchor(steps) : -1;
  const key = anchor >= 0 ? JSON.stringify([anchor, steps[anchor]!.text]) : "";
  const baseline = useRef<{ key: string; runs: RunningBaseline } | null>(null);
  if (baseline.current?.key !== key) baseline.current = { key, runs: runningBaseline(rows) };
  return countRunningSince(rows, baseline.current.runs);
}

const NO_STEPS: readonly TurnStep[] = [];
const NO_ROWS: readonly NexusTaskSummaryRow[] = [];

/** The session's step list, as the row above the run status. */
export const TurnPlanCard: FC = () => {
  const { state } = useTurnBoardContext();
  const { taskRows, openTasksList } = useBackgroundTasksContext();
  const running = useTurnRunning();
  const stepTaskCount = useStepRunningTaskCount(state?.steps ?? NO_STEPS, taskRows ?? NO_ROWS);
  if (!state) return null;
  return (
    <TurnPlanCardView
      goal={state.goal}
      steps={state.steps}
      running={running}
      runningTaskCount={stepTaskCount}
      onOpenTasks={openTasksList}
    />
  );
};

/** The turn's closing question and its reply buttons, once the turn has ended. */
export const TurnClosingBox: FC = () => {
  const { state, canReply } = useTurnBoardContext();
  const thread = useThreadRuntime();
  const running = useTurnRunning();
  if (running || !state?.closing) return null;
  return (
    <TurnClosingBoxView
      closing={state.closing}
      onReply={canReply ? (text) => thread.append(text) : undefined}
    />
  );
};
